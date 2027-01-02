// Restore access to existing local URLs before opening the workspace.
// Keep hashing, media inspection and repair out of the startup bundle.
export const cacheName='linkgo-article-files-v1'
// Cache.put accepts only HTTP(S) keys, even inside an extension. This
// reserved origin is a key namespace only. It is never sent to fetch().
const cacheOrigin='https://linkgo.invalid'
export function fileCacheKey(path:string){
  return globalThis.location?.protocol==='chrome-extension:'?cacheOrigin+path:path
}
function reader(cache:Cache){
  if(globalThis.location?.protocol!=='chrome-extension:')return cache
  return {
    match:(request:string|Request)=>cache.match(fileCacheKey(typeof request==='string'?request:new URL(request.url).pathname)),
    keys:async()=>(await cache.keys()).filter(key=>key.url.startsWith(cacheOrigin+'/_linkgo/files/'))
      .map(key=>new Request(location.origin+key.url.slice(cacheOrigin.length)))
  }
}
// Inventory must work without installing a worker or creating an empty cache.
export async function existingFileCache(){
  if(!globalThis.caches)throw new Error('当前浏览器无法访问本地文件缓存。')
  if(await caches.has(cacheName))return reader(await caches.open(cacheName))
}
const workerPath='/article-files.js'
let starting:Promise<void>|undefined
function controlled(service:ServiceWorkerContainer){
  const path=location.protocol==='chrome-extension:'?'/bundledWorker.js':workerPath
  return service.controller?.scriptURL===new URL(path,location.origin).href
}

// A registration alone doesn't guarantee this tab can resolve local URLs.
// Wait for control, bounding registration and activation by one deadline.
export async function ensureFileService(){
  const service=navigator.serviceWorker
  if(!service)throw new Error('当前浏览器无法保存本地媒体，请使用 HTTPS 或本机预览地址。')
  if(controlled(service))return
  if(!starting)starting=new Promise<void>((resolve,reject)=>{
    const check=()=>{if(controlled(service))finish()}
    const finish=(error?:Error)=>{
      clearTimeout(timer)
      service.removeEventListener('controllerchange',check)
      if(error)reject(error)
      else resolve()
    }
    const timer=setTimeout(()=>finish(new Error('本地文件服务未就绪，请重试。')),8000)
    service.addEventListener('controllerchange',check)
    // Manifest V3 already owns the root scope. Never replace its background worker.
    Promise.resolve().then(()=>location.protocol==='chrome-extension:'?service.ready:service.register(workerPath)).then(registration=>{
      // An already active registration won't fire "activate" again on reload.
      if(controlled(service))finish()
      else registration.active?.postMessage('linkgo:claim-files')
    }).catch(()=>finish(new Error('本地文件服务启动失败，请检查浏览器设置。')))
  }).finally(()=>{starting=undefined})
  await starting
}

export async function resumeFileService(){
  if(!globalThis.caches||!navigator.serviceWorker||controlled(navigator.serviceWorker))return
  if(await caches.has(cacheName))await ensureFileService()
}

export async function openFileCache(){
  await ensureFileService()
  return reader(await caches.open(cacheName))
}

export function cacheInterrupted(error:unknown){
  return (error instanceof Error||error instanceof DOMException)&&
    ['TypeError','AbortError','NetworkError','NotReadableError','TimeoutError','UnknownError'].includes(error.name)
}

// One reader per scan or export. A cold open can reject every concurrent
// lookup. Share the replacement as well, even when the first handle breaks
// while reading a response body. Only read operations may run in consume.
export function localFileReader(open:typeof existingFileCache=openFileCache){
  let first:ReturnType<typeof open>|undefined
  let replacement:ReturnType<typeof open>|undefined
  return async function read<T>(path:string,signal:AbortSignal,consume:(stored:Response|undefined)=>Promise<T>){
    signal.throwIfAborted()
    const handle=replacement??(first??=open())
    async function inspect(pending:typeof handle){
      const cache=await pending
      signal.throwIfAborted()
      const stored=await cache?.match(path)
      signal.throwIfAborted()
      const result=await consume(stored)
      signal.throwIfAborted()
      return result
    }
    try{return await inspect(handle)}
    catch(error){
      signal.throwIfAborted()
      if(handle!==first||!cacheInterrupted(error))throw error
      if(!replacement)await new Promise(resolve=>setTimeout(resolve,150))
      signal.throwIfAborted()
      return inspect(replacement??=open())
    }
  }
}
