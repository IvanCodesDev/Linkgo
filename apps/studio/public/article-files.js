// Serve only local article resources. The rest of the site stays on the network.
const prefix='/_linkgo/files/'
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()))
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()))
self.addEventListener('message',event=>{
  if(event.data==='linkgo:claim-files'&&event.source?.type==='window')event.waitUntil(self.clients.claim())
})
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url)
  if(url.origin!==self.location.origin||!url.pathname.startsWith(prefix))return
  event.respondWith(serveFile(event.request))
})
async function serveFile(request){
  // A cold Cache Storage handle or an interrupted body can fail before
  // the preview gets any bytes. Reopen it once for the original request,
  // including its Range. Never retry a missing or invalid cache entry.
  try{return await readFile(request)}
  catch(error){
    if(request.signal.aborted||!['TypeError','AbortError','NetworkError','NotReadableError','TimeoutError','UnknownError'].includes(error?.name))
      return failure(503)
    await new Promise(resolve=>setTimeout(resolve,250))
    if(request.signal.aborted)return failure(503)
    return readFile(request).catch(()=>failure(503))
  }
}
function failure(status,headers={}){
  return new Response(null,{status,headers:{...headers,'Cache-Control':'no-store'}})
}
async function readFile(request){
  if(request.method!=='GET'&&request.method!=='HEAD')return failure(405,{Allow:'GET, HEAD'})
  const cache=await caches.open('linkgo-article-files-v1')
  // Mirror fileCacheKey in fileService.ts. Never fetch this synthetic URL.
  const key=self.location.protocol==='chrome-extension:'?
    'https://linkgo.invalid'+request.url.slice(self.location.origin.length):request.url
  const stored=await cache.match(key)
  if(!stored)return failure(404)
  // Cache entries are always whole local files. Never compute seek offsets
  // against a cached fragment or mask a short read with a new Content-Length.
  if(stored.status!==200||stored.headers.has('Content-Range'))return failure(422)
  const length=stored.headers.get('Content-Length')
  const file=await stored.blob()
  if(!file.size||length!==null&&(!/^\d+$/.test(length)||Number(length)!==file.size))return failure(422)
  const headers=new Headers(stored.headers)
  headers.set('Accept-Ranges','bytes')
  headers.set('Content-Length',String(file.size))
  if(request.method==='HEAD')return new Response(null,{headers})
  const range=request.headers.get('range')
  if(!range)return new Response(file,{headers})
  const match=/^bytes=(\d*)-(\d*)$/i.exec(range)
  if(!match||(!match[1]&&!match[2]))return failure(416,{'Content-Range':'bytes */'+file.size})
  const start=match[1]?Number(match[1]):Math.max(0,file.size-Number(match[2]))
  const end=match[1]&&match[2]?Math.min(file.size-1,Number(match[2])):file.size-1
  if(start>end||start>=file.size)return failure(416,{'Content-Range':'bytes */'+file.size})
  headers.set('Content-Range','bytes '+start+'-'+end+'/'+file.size)
  headers.set('Content-Length',String(end-start+1))
  return new Response(file.slice(start,end+1),{status:206,headers})
}
