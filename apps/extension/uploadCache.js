// A draft's markers change on every attempt. Hash the prepared image instead
// and keep only the platform's confirmed media reference, never source files.
export async function imageDigest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

const lifetime=30*60*1000
const prefix='linkgo:uploads:v1:'
const owners='linkgo:owner:v1:'
const switched='当前账号已切换，请切回原账号后重试'
let pruning
const claims=new Map()
const writers=new Map()

// Only order local storage operations for the same platform and task.
// Network calls, including verification of the account, stay outside.
async function withTaskStorage(key,work){
  const previous=claims.get(key)
  const claim=previous?previous.then(work,work):work()
  claims.set(key,claim)
  try{return await claim}finally{if(claims.get(key)===claim)claims.delete(key)}
}

// Account identity belongs to the task, not to the short-lived upload cache.
// Retain only the digest. A read-only verification never claims a new owner.
export async function bindDraftAccount(platform,taskId,account,verifyOnly){
  if(!taskId)return
  if(pruning)await pruning.catch(()=>{})
  await checkOwner(platform,taskId,account?await imageDigest(platform+':'+account):null,verifyOnly)
}
async function checkOwner(platform,taskId,owner,verifyOnly,open){
  const key=owners+platform+':'+taskId
  const legacy=prefix+platform+':'+taskId
  const storage=chrome.storage.local
  return withTaskStorage(key,async()=>{
    const bound=(await storage.get(key))[key]
    if(bound&&bound!==owner)throw new Error(switched)
    // Older tasks kept their only owner in the upload record. A direct
    // readback or repair can run before startup cleanup promotes that ID.
    // Read it under the same task lock and never claim it on verification.
    const saved=open||!bound?(await storage.get(legacy))[legacy]:undefined
    if(saved?.owner&&saved.owner!==owner)throw new Error(switched)
    if(owner&&!bound&&!verifyOnly)await storage.set({[key]:owner})
    if(owner&&!verifyOnly&&open)return open(saved)
  })
}

// Older drafts have no binding. Readback must not register the current user
// as their author or trigger an extra login check in that case.
export async function verifyDraftAccount(platform,taskId,read){
  if(!taskId||!globalThis.chrome?.storage?.local)return
  if(pruning)await pruning.catch(()=>{})
  const key=owners+platform+':'+taskId
  const legacy=prefix+platform+':'+taskId
  const storage=chrome.storage.local
  const bound=await withTaskStorage(key,async()=>
    (await storage.get(key))[key]??(await storage.get(legacy))[legacy]?.owner)
  if(!bound)return
  const account=await read()
  if(!account||await imageDigest(platform+':'+account)!==bound)throw new Error(switched)
}

// A slow multi-image upload can outlive the first link. Expires can be
// a Unix timestamp in seconds or milliseconds. Compare on one clock without
// ever rewriting the URL (including the original signature).
export function mediaLinkReady(url){
  const cutoff=Date.now()+60000
  for(const [key,value] of url.searchParams){
    if(/^(?:x-(?:orig-)?)?expires$/i.test(key)){
      if(!/^\d{1,13}$/.test(value))return false
      const timestamp=Number(value)
      if((timestamp>=1e10?timestamp:timestamp*1000)<=cutoff)return false
    }else if(/^q-(?:key|sign)-time$/i.test(key)){
      if(!/^\d+;\d+$/.test(value))return false
      const [from,to]=value.split(';').map(Number)
      if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>cutoff/1000||from>=to||to<=cutoff/1000)return false
    }
  }
  return true
}

export function privateMediaParameter(name){
  return /token|credential|signature|authorization|accesskey|secret|^(?:x-(?:orig-)?)?(?:sign|authkey)$|^(?:auth_key|q-ak)$/i.test(name)
}

// WeChat and CSDN embed these URLs verbatim in a draft. A valid preview
// can still expire before publication. Inspect fragments too, without ever
// stripping a signature or changing a public resize/format parameter.
export function temporaryMediaLink(url){
  const temporary=key=>privateMediaParameter(key)||
    /^(?:sig|(?:x-(?:(?:orig|oss|amz|goog)-)?)?expires|q-(?:key|sign)-time)$/i.test(key)
  for(const key of url.searchParams.keys())if(temporary(key))return true
  if(url.hash){
    const fragment=new URLSearchParams(url.hash.slice(1).replaceAll('?','&'))
    for(const key of fragment.keys())if(temporary(key))return true
  }
  return false
}

// Within one submission a repeated image may share an upload. A delayed
// callback for a *different* file must not silently duplicate a previous
// photo. Restrict path-only comparisons to the known object CDNs.
export function articleImageBatch(name,total,objectId){
  const files=new Map(),objects=new Map(),timed=new Map()
  return {
    get:digest=>files.get(digest),
    // A slow later upload can outlive an earlier signed receipt. Check the
    // original URLs just before committing the body, without logging them.
    assertFresh({permanent=false}={}){
      for(const [position,src] of timed){
        const url=new URL(src)
        if(!mediaLinkReady(url))throw Error(name+'第 '+position+'/'+total+' 张图片地址即将失效，请重试此平台')
        if(permanent&&temporaryMediaLink(url))throw Error(name+'第 '+position+'/'+total+' 张图片仅收到临时地址，已停止写入，请稍后重试此平台')
      }
    },
    record(digest,asset,position){
      const label=name+'第 '+position+'/'+total+' 张图片'
      let url
      try{url=new URL(asset.url)}catch{}
      if(typeof asset.url!=='string'||!url||!['http:','https:'].includes(url.protocol)||
        url.username||url.password||url.pathname==='/'||!mediaLinkReady(url))
        throw Error(label+'地址无效或已过期，请重试此平台')
      const hasParameters=!!(url.search||url.hash)
      url.hash=''
      // A different expiry or temporary signature does not indicate a
      // different file. Preserve identifiers on query-based image services.
      for(const param of [...url.searchParams.keys()]){
        if(/^(?:x-(?:oss|amz)-.+|(?:x-(?:orig-)?)?(?:expires|sign|authkey)|signature|token|auth_key|q-(?:ak|signature|sign-time|key-time|sign-algorithm|header-list|url-param-list))$/i.test(param))
          url.searchParams.delete(param)
      }
      const key=/(^|\.)(csdnimg\.cn|qpic\.cn|qlogo\.cn)$/i.test(url.hostname)?
        url.host+url.pathname:url.href
      // Some APIs return both a display URL and a separate object ID.
      // Rotating the CDN host must not hide reuse of the same object.
      const keys=[key]
      if(objectId){
        const id=objectId(asset,url)
        if(typeof id!=='string'||!id)throw Error(label+'缺少图片编号，已停止写入')
        keys.push('object:'+id)
      }
      for(const value of keys){
        const prior=objects.get(value)
        if(prior&&prior.digest!==digest)
          throw Error(label+'与第 '+prior.position+' 张地址重复，已停止写入')
      }
      for(const value of keys)if(!objects.has(value))objects.set(value,{digest,position})
      if(hasParameters)timed.set(position,asset.url)
      else timed.delete(position)
      files.set(digest,asset)
    }
  }
}

// For sequential upload APIs. Check new results before uploadCache can
// persist them. Older caches can also contain two files with the same URL.
export function checkedArticleUploads(cache,name,total,objectId){
  const batch=articleImageBatch(name,total,objectId)
  const completed=new Map()
  const transfer=async (data,position,upload,role='body',onHit)=>{
    const digest=await imageDigest(data)
    const key=role+':'+digest
    const prior=completed.get(key)
    if(prior&&mediaLinkReady(new URL(prior.url))){
      batch.record(digest,prior,position)
      onHit?.()
      return prior
    }
    let uploaded=false
    const asset=await cache.use(data,async()=>{
      const result=await upload()
      batch.record(digest,result,position)
      uploaded=true
      return result
    },role,onHit,digest)
    if(!uploaded){
      try{batch.record(digest,asset,position)}
      catch(error){await cache.clear();throw error}
    }
    completed.set(key,asset)
    return asset
  }
  return Object.assign(transfer,{assertFresh:batch.assertFresh})
}

const requiresPermanentLinks=platform=>platform==='wechat'||platform==='csdn'||platform==='huawei'||platform==='aliyun'

function reusable(image,platform){
  if(platform==='notion')return typeof image?.fileId==='string'&&
    /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(image.fileId)&&
    Number.isFinite(image.expiresAt)&&image.expiresAt>Date.now()+60000
  if(platform==='googledev')return /^upload:\/\/[a-z0-9_-]+\.(?:jpe?g|gif|png|webp)$/i.test(image?.url)
  try{
    const url=new URL(image.url)
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.href.length>4096)return false
    if(requiresPermanentLinks(platform))return !temporaryMediaLink(url)&&mediaLinkReady(url)
    // Never persist signed upload requests or private session parameters.
    for(const name of url.searchParams.keys()){
      if(privateMediaParameter(name))return false
    }
    return mediaLinkReady(url)
  }catch{return false}
}

export async function uploadCache(platform,taskId,account,verifyOnly=false,{deferWrites=false}={}){
  // Some legacy requests and editors don't expose a stable account ID.
  const uncached={use:(_data,upload)=>upload(),flush:async()=>{},clear:async()=>{}}
  if(!taskId||!globalThis.chrome?.storage?.local)return uncached
  const storage=chrome.storage.local
  const key=prefix+platform+':'+taskId
  const lock=owners+platform+':'+taskId
  if(pruning)await pruning.catch(()=>{})
  const owner=account?await imageDigest(platform+':'+account):null
  const record=await checkOwner(platform,taskId,owner,verifyOnly,async saved=>{
    const last=saved?.updatedAt??saved?.startedAt
    const fresh=saved?.owner===owner&&saved?.entries&&Number.isFinite(last)&&last<=Date.now()&&Date.now()-last<lifetime
    const next=fresh?structuredClone(saved):{owner,startedAt:Date.now(),entries:{}}
    // Do not copy unsafe references from a previous version into a later
    // checkpoint, even when the next upload is for a different image.
    if(fresh&&requiresPermanentLinks(platform)){
      for(const [id,image] of Object.entries(next.entries)){
        if(reusable(image,platform))continue
        delete next.entries[id]
        if(next.times)delete next.times[id]
      }
    }
    if(!fresh&&!deferWrites)await storage.set({[key]:next})
    // A resumed writer takes over only after the owner and checkpoint are
    // ready. Never keep an interrupted writer's media alive for this guard.
    for(const [task,ref] of writers)if(!ref.deref())writers.delete(task)
    writers.set(lock,new WeakRef(next))
    return next
  })
  if(!record)return uncached
  const currentWriter=()=>writers.get(lock)?.deref()===record
  const uploading=new Map()
  let writes=Promise.resolve(),cleared=false,dirty=false
  async function flush(){
    if(cleared||!dirty||!currentWriter())return writes
    dirty=false
    // A later upload can finish before an earlier disk write settles.
    // Only the verified batch is allowed in a deferred snapshot.
    const snapshot=deferWrites?structuredClone(record):record
    writes=withTaskStorage(lock,async()=>{
      if(!cleared&&currentWriter())await storage.set({[key]:snapshot})
    }).catch(()=>{})
    await writes
  }
  async function save(id,upload){
    const result=await upload()
    if(!reusable(result,platform))return result
    const {url,uri,width,height,fileId,objectDigest}=result
    record.entries[id]=platform==='notion'?{fileId,expiresAt:result.expiresAt}:{url,uri,width,height,fileId}
    if((platform==='modelscope'||platform==='aliyun')&&typeof objectDigest==='string'&&/^[a-f0-9]{64}$/.test(objectDigest))
      record.entries[id].objectDigest=objectDigest
    if(cleared)return result
    record.times??={}
    record.times[id]=record.updatedAt=Date.now()
    for(const item in record.entries){
      const stamp=record.times[item]??record.startedAt
      if(!Number.isFinite(stamp)||stamp>record.updatedAt||record.updatedAt-stamp>=lifetime){
        delete record.entries[item]
        delete record.times[item]
      }
    }
    // Only serialize storage snapshots. Network transfers remain independent,
    // and a full cache must not turn a confirmed upload into a failed one.
    dirty=true
    if(!deferWrites)await flush()
    return result
  }
  return {
    flush,
    // Reserve earlier destinations on a resumed upload, even if the
    // references now occur in a different order.
    reservedObjects:()=>Object.values(record.entries).map(entry=>entry?.objectDigest)
      .filter(value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)),
    reservedFileIds:()=>Object.values(record.entries).filter(entry=>reusable(entry,platform)).map(entry=>entry.fileId),
    async use(data,upload,role='body',onHit,digest){
      const id=role+':'+(digest??await imageDigest(data))
      if(cleared)return upload()
      // Recheck the stored reference after the first upload. Rejections
      // propagate to all waiters, and signed URLs are never shared.
      const pending=uploading.get(id)
      if(pending)await pending
      const found=record.entries[id]
      const written=record.times?.[id]??record.startedAt
      if(found&&Number.isFinite(written)&&written<=Date.now()&&Date.now()-written<lifetime&&reusable(found,platform)){
        onHit?.()
        return found
      }
      const current=save(id,upload)
      uploading.set(id,current)
      try{return await current}finally{if(uploading.get(id)===current)uploading.delete(id)}
    },
    async clear(){
      cleared=true
      await withTaskStorage(lock,async()=>{
        if(!currentWriter())return
        writers.delete(lock)
        if(storage.remove)await storage.remove(key).catch(()=>{})
      })
    }
  }
}

// Only inspect upload records. Draft receipts remain available for readback.
export function pruneUploadCache(){
  return pruning??=prune().finally(()=>{pruning=undefined})
}

async function prune(){
  const storage=chrome.storage.local
  if(!storage.getKeys)return
  const keys=(await storage.getKeys()).filter(key=>key.startsWith(prefix))
  if(!keys.length)return
  const records=await storage.get(keys)
  const stale=keys.filter(key=>{
    const start=records[key]?.updatedAt??records[key]?.startedAt
    return !Number.isFinite(start)||start>Date.now()||Date.now()-start>=lifetime
  })
  if(!stale.length)return
  // Upgrade an interrupted task from an older extension before dropping
  // expired URLs. Do not let a stale cache replace a newer task binding.
  const bindings=stale.map(key=>owners+key.slice(prefix.length))
  const existing=await storage.get(bindings)
  const missing={}
  stale.forEach((key,i)=>{
    const digest=records[key]?.owner
    if(!existing[bindings[i]]&&/^[a-f0-9]{64}$/.test(digest))missing[bindings[i]]=digest
  })
  if(Object.keys(missing).length)await storage.set(missing)
  await storage.remove(stale)
}
