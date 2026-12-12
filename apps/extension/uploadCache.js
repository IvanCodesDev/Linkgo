// A draft's markers change on every attempt. Hash the prepared image instead
// and keep only the platform's confirmed media reference, never source files.
export async function imageDigest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

const lifetime=30*60*1000
const prefix='linkgo:uploads:v1:'
function reusable(image){
  try{
    const url=new URL(image.url)
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.href.length>4096)return false
    // Never persist signed upload requests or private session parameters.
    for(const name of url.searchParams.keys()){
      if(/token|credential|signature|authorization|accesskey|secret|^sign$|^auth_key$/i.test(name))return false
      if(/^(?:expires|x-expires)$/i.test(name)&&!(Number(url.searchParams.get(name))*1000>Date.now()+60000))return false
    }
    return true
  }catch{return false}
}

export async function uploadCache(platform,taskId,account){
  // Some legacy requests and editors don't expose a stable account ID.
  if(!account||!taskId||!globalThis.chrome?.storage?.local){
    return {use:(_data,upload)=>upload(),clear:async()=>{}}
  }
  const storage=chrome.storage.local
  const key=prefix+platform+':'+taskId
  const owner=await imageDigest(platform+':'+account)
  const saved=(await storage.get(key))[key]
  const fresh=saved&&saved.startedAt<=Date.now()&&Date.now()-saved.startedAt<lifetime
  if(fresh&&saved.owner!==owner)throw new Error('当前账号已切换，请切回原账号后重试')
  const record=fresh?saved:{owner,startedAt:Date.now(),entries:{}}
  return {
    async use(data,upload,role='body',onHit){
      const id=role+':'+await imageDigest(data)
      const found=record.entries[id]
      if(found&&reusable(found)){
        onHit?.()
        return found
      }
      const result=await upload()
      if(reusable(result)){
        const {url,uri,width,height,fileId}=result
        record.entries[id]={url,uri,width,height,fileId}
        // A full cache must not turn a confirmed upload into a failed one.
        await storage.set({[key]:record}).catch(()=>{})
      }
      return result
    },
    async clear(){
      if(storage.remove)await storage.remove(key).catch(()=>{})
    }
  }
}

// Only inspect upload records. Draft receipts remain available for readback.
export async function pruneUploadCache(){
  const storage=chrome.storage.local
  if(!storage.getKeys)return
  const keys=(await storage.getKeys()).filter(key=>key.startsWith(prefix))
  if(!keys.length)return
  const records=await storage.get(keys)
  const stale=keys.filter(key=>Date.now()-records[key]?.startedAt>=lifetime)
  if(stale.length)await storage.remove(stale)
}
