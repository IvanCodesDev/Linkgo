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
      if(waiting.some(item=>item.start===start))report(30,'等待可用的编辑器')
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
export function saveConfirmed(key,record){
  const result=record.result??record
  return storeReceipt(key,record,!result.error&&!!(result.url||result.mediaId))
}

export function saveCheckpoint(key,record){
  return storeReceipt(key,record,!!record.receiptId&&!!record.result?.error)
}

async function storeReceipt(key,record,allowFallback){
  try{
    await chrome.storage.local.set({[key]:record})
    volatileReceipts.delete(key)
    // A later successful verification supersedes an earlier fallback
    // (including a draft that still carried a verification warning).
    try{await chrome.storage.session?.remove?.(key)}catch{/* Durable copy is authoritative. */}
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

export async function readJobRecord(key){
  let saved,unavailable=false
  try{saved=(await chrome.storage.local.get(key))[key]}
  catch{unavailable=true}
  if(saved?.mediaId||saved?.result?.mediaId||saved?.result?.url&&!saved.result.verificationWarning)return saved
  // A missing pre-submit marker does not prove that a completed session
  // receipt has disappeared too. Check it before permitting another write.
  if(volatileReceipts.has(key))return volatileReceipts.get(key)
  try{
    const backup=chrome.storage.session&&(await chrome.storage.session.get(key))[key]
    if(backup)return backup
  }catch{unavailable=true}
  // A failed read never proves that a previous draft is absent.
  if(unavailable)throw new Error('无法读取分发回执，请核对草稿箱')
  return saved
}
