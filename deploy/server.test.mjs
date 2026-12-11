import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'

const originalConfig = 'window.__APP_CONFIG__ = "{\\"firstTime\\":false,\\"enableSharing\\":true}"'
const backend = http.createServer((req, res) => {
  if (req.url === '/app/') { res.writeHead(200, { 'Content-Type': 'text/html', ETag: 'old', 'Cache-Control': 'public' }); res.end(`<html><head><script>${originalConfig}</script><script type="module" src="./assets/old.js"></script><link rel="stylesheet" href="./assets/old.css"></head></html>`); return }
  if (req.url === '/rest/stream?id=test') { res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 0-3/20' }); res.end('song'); return }
  if (req.url === '/api/album') { res.writeHead(401, {'Content-Type':'application/json'}); res.end('{"error":"Unauthorized"}'); return }
  if (req.url === '/api/events') { res.writeHead(200, {'Content-Type':'text/event-stream'}); res.write('data: first\n\n'); setTimeout(() => res.end('data: second\n\n'), 20); return }
  if (req.url === '/auth/login') { let body='';req.on('data', c => body+=c);req.on('end',()=>{res.writeHead(200, {'Content-Type':'application/json','X-ND-Authorization':'Bearer refreshed-test-token'});res.end(JSON.stringify({body:JSON.parse(body), authorization:req.headers['x-nd-authorization']}))});return }
  res.writeHead(404);res.end('upstream not found')
})
await new Promise(resolve => backend.listen(0,'127.0.0.1',resolve))
process.env.STUDIO_UPSTREAM = `http://127.0.0.1:${backend.address().port}`
process.env.STUDIO_NO_LISTEN = '1'
const { server, transformIndex } = await import('./server.mjs')
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
const base = `http://127.0.0.1:${server.address().port}`
after(() => { server.closeAllConnections(); server.close(); backend.closeAllConnections(); backend.close() })

test('new UI keeps dynamic server configuration and only replaces UI entrypoints', async () => {
  const response = await fetch(base+'/app/');const html=await response.text()
  assert.equal(response.status,200);assert.ok(html.includes(originalConfig));assert.ok(!html.includes('old.js'));assert.ok(!html.includes('old.css'));assert.match(html,/assets\/index-[^" ]+\.js/)
  assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(response.headers.get('etag'),null)
})
test('backend authentication remains required', async () => {const response=await fetch(base+'/api/album');assert.equal(response.status,401);assert.deepEqual(await response.json(),{error:'Unauthorized'})})
test('login body and auth refresh pass through unchanged', async () => {
  const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-ND-Authorization':'Bearer test-token'},body:JSON.stringify({username:'test-user',password:'test-only'})})
  assert.equal(response.headers.get('x-nd-authorization'),'Bearer refreshed-test-token');assert.deepEqual(await response.json(),{body:{username:'test-user',password:'test-only'},authorization:'Bearer test-token'})
})
test('audio ranges retain partial-content headers and bytes', async () => {const r=await fetch(base+'/rest/stream?id=test',{headers:{Range:'bytes=0-3'}});assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 0-3/20');assert.equal(await r.text(),'song')})
test('server events are streamed without buffering', async () => {const r=await fetch(base+'/api/events');assert.equal(r.headers.get('content-type'),'text/event-stream');const reader=r.body.getReader();const first=await reader.read();assert.ok(new TextDecoder().decode(first.value).startsWith('data: first'));let all='';for(;;){const {done,value}=await reader.read();if(done)break;all+=new TextDecoder().decode(value)}assert.ok(all.includes('data: second'))})

const playbackHeaders = {
  Host: 'music.example.test',
  Origin: 'https://music.example.test',
  'X-Forwarded-Proto': 'https',
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Version': '13',
  'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
}

test('playback upgrades preserve LAN origin, base path and traffic in both directions', { timeout: 5000 }, async t => {
  const path = '/music/api/playback/ws?ticket=single-use-test'
  const pong = Buffer.from([0x8a, 0x00])
  const ping = Buffer.from([0x89, 0x80, 1, 2, 3, 4])
  const upstreamUpgrade = once(backend, 'upgrade')
  const req = http.request(base + path, { headers: playbackHeaders })
  const browserUpgrade = once(req, 'upgrade')
  req.end()
  const [forwarded, peer] = await upstreamUpgrade
  t.after(() => peer.destroy())
  assert.equal(forwarded.url, path)
  for (const [name, value] of Object.entries(playbackHeaders)) {
    assert.equal(forwarded.headers[name.toLowerCase()], value)
  }
  const headers = 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n'
  peer.write(Buffer.concat([Buffer.from(headers), pong]))
  const [handshake, browser, head] = await browserUpgrade
  t.after(() => browser.destroy())
  assert.equal(handshake.statusCode, 101)
  assert.equal(handshake.headers['sec-websocket-accept'], 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
  const firstFrame = head.length >= pong.length ? head : Buffer.concat([head, ...(await once(browser, 'data'))])
  assert.deepEqual(firstFrame, pong)
  const received = once(peer, 'data')
  browser.write(ping)
  assert.deepEqual((await received)[0], ping)
})

test('playback upgrade returns the upstream ticket rejection', { timeout: 5000 }, async () => {
  backend.once('upgrade', (_req, peer) => peer.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'))
  const req = http.request(base + '/api/playback/ws?ticket=expired', { headers: playbackHeaders })
  const result = once(req, 'response')
  req.end()
  const [response] = await result
  response.resume()
  assert.equal(response.statusCode, 401)
})
test('PWA assets have correct MIME, scope and refresh headers', async () => {const r=await fetch(base+'/app/sw.js');assert.equal(r.headers.get('content-type'),'text/javascript');assert.equal(r.headers.get('service-worker-allowed'),'/app/');assert.equal(r.headers.get('cache-control'),'no-cache');const manifest=await (await fetch(base+'/app/manifest.webmanifest')).json();assert.equal(manifest.scope,'/app/');assert.equal(manifest.start_url,'./')})
test('missing and traversal paths never return an HTML success fallback', async () => {for(const p of ['/app/assets/absent.js','/app/%2e%2e%2fpackage.json']){const r=await fetch(base+p);assert.equal(r.status,404)}})

test('repeated shell transformation retains one build marker and dark theme', () => {
  const html = transformIndex(transformIndex('<html><head><meta name="theme-color" content="#000000"><meta name="studio-build" content="1.0.0"></head></html>'))
  assert.equal((html.match(/name="studio-build"/g) || []).length, 1)
  assert.match(html, /name="studio-build" content="33.0.0"/)
  assert.match(html, /name="theme-color" content="#1c1c1e"/)
  assert.equal((html.match(/<script type="module"/g) || []).length, 1)
})
