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
  event.respondWith(readFile(event.request))
})
async function readFile(request){
  const cache=await caches.open('linkgo-article-files-v1')
  const stored=await cache.match(request.url)
  if(!stored)return new Response('文件不存在',{status:404})
  const range=request.headers.get('range')
  if(!range)return stored
  const file=await stored.blob()
  const match=/^bytes=(\d*)-(\d*)$/.exec(range)
  const start=match?.[1]?Number(match[1]):Math.max(0,file.size-Number(match?.[2]))
  const end=match?.[1]&&match[2]?Math.min(file.size-1,Number(match[2])):file.size-1
  if(!match||(!match[1]&&!match[2])||start>end||start>=file.size)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+file.size}})
  const headers=new Headers(stored.headers)
  headers.set('Content-Range','bytes '+start+'-'+end+'/'+file.size)
  headers.set('Content-Length',String(end-start+1))
  return new Response(file.slice(start,end+1),{status:206,headers})
}
