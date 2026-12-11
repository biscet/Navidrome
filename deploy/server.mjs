import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createDiscovery } from './discovery.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const assets = path.resolve(process.env.STUDIO_ASSETS || path.join(here, '../ui/build'))
const upstream = new URL(process.env.STUDIO_UPSTREAM || 'http://127.0.0.1:4533')
const port = Number(process.env.STUDIO_PORT || 4534)
const template = fs.readFileSync(path.join(assets, 'index.html'), 'utf8')
const entries = template.match(/<script type="module"[^>]*><\/script>|<link rel="stylesheet"[^>]*>/g)
if (!entries?.length) throw new Error('Built UI entrypoints are missing')
const entryHtml = entries.join('\n')
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain' }
const hopHeaders = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']
function cleanHeaders(headers) {
  const result = { ...headers }
  for (const key of [...hopHeaders, ...(headers.connection || '').split(',').map(h => h.trim().toLowerCase())]) delete result[key]
  return result
}

export function transformIndex(html) {
  return html.replace(/<meta name="studio-build"[^>]*>/g, '').replace(/<script type="module"[^>]*><\/script>/g, '').replace(/<link rel="stylesheet"[^>]*>/g, '').replace('</head>', entryHtml + '\n<meta name="studio-build" content="34.0.0">\n</head>').replace(/<meta name="theme-color" content="[^"]*">/g, '<meta name="theme-color" content="#1c1c1e">')
}

const discovery = createDiscovery({ upstream })
export const server = http.createServer(async (req, res) => {
  if (await discovery(req, res)) return
  let pathname
  try { pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname) }
  catch { res.writeHead(400); res.end('Invalid path'); return }
  const index = /^\/app\/(index\.html)?$/.test(pathname)
  if (!index && pathname.startsWith('/app/') && ['GET', 'HEAD'].includes(req.method)) {
    const localPath = path.resolve(assets, pathname.slice(5))
    if (localPath.startsWith(assets + path.sep) && fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
      const headers = { 'Content-Type': mime[path.extname(localPath)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': pathname.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' }
      if (pathname.endsWith('/sw.js')) headers['Service-Worker-Allowed'] = '/app/'
      res.writeHead(200, headers)
      if (req.method === 'HEAD') res.end()
      else pipeline(fs.createReadStream(localPath), res, () => {})
      return
    }
  }
  const headers = cleanHeaders(req.headers)
  if (index) headers['accept-encoding'] = 'identity'
  const proxy = http.request({ hostname: upstream.hostname, port: upstream.port, path: req.url, method: req.method, headers }, response => {
    const outgoing = cleanHeaders(response.headers)
    if (index && req.method === 'GET' && response.statusCode === 200 && response.headers['content-type']?.includes('text/html')) {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        delete outgoing['content-length']; delete outgoing['content-encoding']; delete outgoing.etag
        outgoing['cache-control'] = 'no-store'
        outgoing['x-navidrome-ui'] = 'Studio/34.0.0'
        res.writeHead(200, outgoing)
        res.end(transformIndex(Buffer.concat(chunks).toString('utf8')))
      })
      response.on('error', () => res.destroy())
    } else {
      res.writeHead(response.statusCode, outgoing)
      pipeline(response, res, () => {})
    }
  })
  proxy.on('error', () => {
    if (res.headersSent) { res.destroy(); return }
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('Navidrome запускается. Обновите страницу через несколько секунд.')
  })
  req.on('aborted', () => proxy.destroy())
  res.on('close', () => proxy.destroy())
  pipeline(req, proxy, () => {})
})

// Upgrades bypass the HTTP request listener. The Go playback hub validates
// the browser Origin and consumes the ticket before accepting the socket.
server.on('upgrade', (req, socket, head) => {
  const reject = status => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  const pathname = req.url.split('?', 1)[0]
  if (req.method !== 'GET' || !pathname.endsWith('/api/playback/ws') || req.headers.upgrade?.toLowerCase() !== 'websocket') {
    reject(404)
    return
  }
  const proxy = http.request({
    hostname: upstream.hostname, port: upstream.port, path: req.url, agent: false,
    headers: { ...cleanHeaders(req.headers), connection: 'Upgrade', upgrade: 'websocket' },
  })
  socket.on('error', () => socket.destroy())
  socket.once('close', () => proxy.destroy())
  proxy.once('error', () => { if (!socket.destroyed) reject(502) })
  proxy.once('response', response => {
    response.resume()
    reject(response.statusCode)
  })
  proxy.once('upgrade', (response, peer, peerHead) => {
    if (socket.destroyed) { peer.destroy(); return }
    socket.once('close', () => peer.destroy())
    peer.once('error', () => peer.destroy())
    peer.once('close', () => socket.destroy())
    const lines = ['HTTP/1.1 101 Switching Protocols']
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      lines.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1])
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n')
    if (peerHead.length) socket.write(peerHead)
    if (head.length) peer.write(head)
    peer.pipe(socket)
    socket.pipe(peer)
  })
  proxy.end()
})

if (process.env.STUDIO_NO_LISTEN !== '1') {
  let backend
  if (process.env.STUDIO_SUPERVISE === '1') {
    backend = spawn('/app/navidrome', process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, ND_PORT: upstream.port, ND_ADDRESS: '127.0.0.1' } })
    backend.on('error', () => process.exit(1))
    backend.on('exit', (code, signal) => { server.close(); process.exit(signal === 'SIGTERM' ? 0 : (code || 0)) })
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    server.close()
    if (backend) backend.kill(signal)
    else process.exit(0)
  })
  server.listen(port, process.env.STUDIO_HOST || '127.0.0.1', () => console.log(`Navidrome Studio listening on port ${port}`))
}
