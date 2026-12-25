// Restore access to existing local URLs before opening the workspace.
// Keep hashing, media inspection and repair out of the startup bundle.
export const cacheName='linkgo-article-files-v1'
// Inventory must work without installing a worker or creating an empty cache.
export async function existingFileCache(){
  if(!globalThis.caches)throw new Error('当前浏览器无法访问本地文件缓存。')
  if(await caches.has(cacheName))return caches.open(cacheName)
}
const workerPath='/article-files.js'
let starting:Promise<void>|undefined
function controlled(service:ServiceWorkerContainer){
  return service.controller?.scriptURL===new URL(workerPath,location.origin).href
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
    Promise.resolve().then(()=>service.register(workerPath)).then(registration=>{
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
  return caches.open(cacheName)
}
