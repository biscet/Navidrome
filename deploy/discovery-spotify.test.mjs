import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createSpotifyCatalog} from './discovery-spotify.mjs'
const response = x=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}})
const tracks=[{title:'Teardrop',artist:'Massive Attack',score:0.75,matchType:'audio'}]
test('Spotify resolves exact links with server credentials and preserves acoustic results',async()=>{
 const calls=[]
 const api=createSpotifyCatalog({clientId:'client',clientSecret:'secret',fetchImpl:async(url,init)=>{
  calls.push({url,init})
  if(url.includes('/api/token')) return response({access_token:'server-token',expires_in:3600})
  assert.equal(init.headers.Authorization,'Bearer server-token')
  return response({tracks:{items:[{name:'Teardrop',artists:[{name:'Massive Attack'}],external_urls:{spotify:'https://open.spotify.com/track/abc123'}}]}})
 }})
 const one=await api.enrich(tracks,new AbortController().signal)
 assert.equal(one.tracks[0].spotifyUrl,'https://open.spotify.com/track/abc123')
 assert.equal(one.tracks[0].score,0.75)
 await api.enrich(tracks,new AbortController().signal)
 assert.equal(calls.filter(c=>c.url.includes('/api/token')).length,1)
 assert.ok(!JSON.stringify(one).includes('server-token'))
 assert.ok(calls.every(c=>c.init.redirect==='error'))
})
test('Spotify never links a cover or another artist and outages preserve results',async()=>{
 const api=createSpotifyCatalog({clientId:'c',clientSecret:'s',fetchImpl:async(url)=>url.includes('/api/token')?response({access_token:'t',expires_in:3600}):response({tracks:{items:[{name:'Teardrop',artists:[{name:'Cover artist'}],external_urls:{spotify:'https://open.spotify.com/track/abc'}}]}})})
 assert.equal((await api.enrich(tracks)).tracks[0].spotifyUrl,undefined)
 const failed=createSpotifyCatalog({clientId:'c',clientSecret:'s',fetchImpl:async()=>new Response('',{status:429})})
 const result=await failed.enrich(tracks)
 assert.deepEqual(result.tracks,tracks)
 assert.equal(result.warnings.length,1)
})
test('Spotify is optional and cancellation is not converted to successful enrichment',async()=>{
 const disabled=createSpotifyCatalog({clientId:'',clientSecret:'',fetchImpl:()=>assert.fail()})
 assert.equal(disabled.enabled,false)
 assert.deepEqual((await disabled.enrich(tracks)).tracks,tracks)
 const signal=AbortSignal.abort()
 const api=createSpotifyCatalog({clientId:'c',clientSecret:'s',fetchImpl:async()=>{throw new Error('cancel')}})
 await assert.rejects(api.enrich(tracks,signal))
})
