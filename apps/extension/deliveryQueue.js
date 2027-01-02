// Keep the extension responsible for the queue even if Studio is refreshed.
// The same platform must not race itself in a shared editor session.
export function createDeliveryQueue(limit){
  const waiting=[], running=new Set()
  function next(){
    while(running.size<limit){
      const i=waiting.findIndex(item=>!running.has(item.platform))
      if(i<0)return
      const [item]=waiting.splice(i,1)
      running.add(item.platform)
      item.start()
    }
  }
  return async (platform,report,work)=>{
    await new Promise(start=>{
      waiting.push({platform,start})
      next()
      if(waiting.some(item=>item.start===start)){
        // A disconnected progress port must not reject the promise while
        // its resolver is still queued. That would leak a running slot.
        try{report(30,'等待可用的编辑器')}catch{/* Delivery is independent of the observer. */}
      }
    })
    try{return await work()}
    finally{running.delete(platform);next()}
  }
}

export const enqueueDelivery=createDeliveryQueue(3)

// Attempts distinguish a retry from a previous failure for the same immutable
// task. Old clients and receipts without this field keep their original shape.
export function attemptOf(message){
  const attempt=message?.attempt
  return typeof attempt==='string'&&/^[\w-]{1,80}$/.test(attempt)?{attempt}:{}
}

// A platform-issued ID can be recoverable without confirming the body yet.
// A pre-submit marker must still be durable before contacting the platform.
const volatileReceipts=new Map()
// A read may now restore a temporary receipt to disk. Serialize only the
// storage operations for that key so a slow restore cannot undo a later save.
const operations=new Map()
async function accessReceipt(key,work){
  const previous=operations.get(key)
  const current=previous?previous.then(work,work):work()
  operations.set(key,current)
  try{return await current}
  finally{if(operations.get(key)===current)operations.delete(key)}
}
export function saveConfirmed(key,record){
  const result=record.result??record
  return accessReceipt(key,()=>storeReceipt(key,record,!result.error&&!!(result.url||result.mediaId)))
}

export function saveCheckpoint(key,record,{durable=false}={}){
  return accessReceipt(key,()=>storeReceipt(key,record,!durable&&!!record.receiptId&&!!record.result?.error))
}

async function storeReceipt(key,record,allowFallback){
  try{
    await chrome.storage.local.set({[key]:record})
    volatileReceipts.delete(key)
    // A later successful verification supersedes an earlier fallback
    // (including a draft that still carried a verification warning).
    const session=chrome.storage.session
    if(session?.remove)try{await session.remove(key)}
    catch{
      // Removing an old fallback can fail independently of a disk write.
      // Prevent that older checkpoint from taking precedence on the next read.
      try{await session.set({[key]:null})}catch{/* Check IDs again when reading. */}
    }
    return
  }catch{
    if(!allowFallback)throw new Error('无法保存分发回执，请核对草稿箱')
  }
  // Keep the actual platform receipt if quota is exhausted. A session copy
  // survives a worker restart. No article, title or image payload is copied.
  try{
    await chrome.storage.session.set({[key]:record})
    volatileReceipts.delete(key)
  }catch{volatileReceipts.set(key,record)}
}

export function readJobRecord(key){
  return accessReceipt(key,()=>readReceipt(key))
}

async function readReceipt(key){
  let saved,unavailable=false
  try{saved=(await chrome.storage.local.get(key))[key]}
  catch{unavailable=true}
  if(saved?.mediaId||saved?.result?.mediaId||saved?.result?.url&&!saved.result.verificationWarning)return saved
  // A missing pre-submit marker does not prove that a completed session
  // receipt has disappeared too. Check it before permitting another write.
  let backup=volatileReceipts.get(key)
  if(!backup)try{
    backup=chrome.storage.session&&(await chrome.storage.session.get(key))[key]
  }catch{unavailable=true}
  if(backup){
    // An interrupted cleanup must never redirect a pinned lookup to a
    // different document, even if that stale record reports a success.
    if(saved?.receiptId&&backup.receiptId&&saved.receiptId!==backup.receiptId)return saved
    // The document exists before media replacement. An earlier, failed
    // same-ID checkpoint must not erase a later durable image-order proof.
    if(saved?.receiptId&&saved.mediaDigest&&/:(?:feishu|yuque|notion):[\w-]+$/.test(key)&&
      backup.mediaDigest!==saved.mediaDigest&&!backup.result?.url)return saved
    // A stale session entry must not make a possibly written document
    // writable again. A confirmed pre-write failure restores the hash on disk.
    if(backup.uploadHash){
      if(unavailable)throw new Error('无法读取文档续传记录，请稍后核对原文档')
      if(saved?.receiptId&&!saved.uploadHash)return saved
    }
    // Only promote when we know a newer local success is not being hidden
    // by a read error. Reuse the existing fallback if the quota is still full.
    if(!unavailable)await storeReceipt(key,backup,false).catch(()=>{})
    return backup
  }
  // A failed read never proves that a previous draft is absent.
  if(unavailable)throw new Error('无法读取分发回执，请核对草稿箱')
  return saved
}
