import type { Draft } from './data'

export type Target='juejin'|'wechat'|'csdn'|'tencent'|'51cto'|'infoq'|'xiaohongshu'|'zhihu'|'aliyun'|'huawei'|'primebot'|'toutiao'|'baijiahao'
export type DeliveryResult={state:'sending'}|{state:'waitingEditor',message:string,lookupOnly?:boolean}|{state:'error',message:string,reason?:'extension'}|{state:'created',url?:string,mediaId?:string,editorError?:string,verificationWarning?:string,coverWarning?:string,coverPlacement?:'native'|'firstImage'|'pending'|'editor'}
export type LocalTask = {
  id: string
  created: number
  article: Draft
  cancelledAt?: number
} & Partial<Record<Target, DeliveryResult>>

// Older versions included the successful save receipt in the readback error.
export function baijiahaoReceipt(message:string,cover?:string):DeliveryResult|undefined{
  const match=message.match(/^百家号未确认保存，请先核对平台草稿箱。草稿编号 ([1-9]\d{0,24})。(.*)$/s)
  if(!match)return
  return {state:'created',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+match[1],
    verificationWarning:match[2]||'尚未完成内容核对',coverPlacement:cover?'firstImage':undefined}
}

function openTasks(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('linkgo.studio.tasks', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('tasks', {keyPath:'id'})
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function saveTask(task: LocalTask) {
  const db = await openTasks()
  try {
    await new Promise<void>((resolve,reject) => {
      const tx = db.transaction('tasks','readwrite')
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      tx.objectStore('tasks').add(task)
    })
  } finally { db.close() }
}

export async function saveTaskResult(task:LocalTask,platform:Target,expectedState?:DeliveryResult['state']){
  const db=await openTasks()
  let displayResult=task[platform]
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('tasks','readwrite')
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error)
      const store=tx.objectStore('tasks')
      const get=store.get(task.id)
      get.onsuccess=()=>{
        if(!get.result){tx.abort();return}
        if(expectedState&&get.result[platform]?.state!==expectedState){
          displayResult=get.result[platform]
          return
        }
        store.put({...get.result,[platform]:task[platform]})
      }
    })
    window.dispatchEvent(new CustomEvent('linkgo-task-updated',{detail:{id:task.id,platform,result:displayResult}}))
  }finally{db.close()}
}

export async function readTasks(): Promise<LocalTask[]> {
  const db = await openTasks()
  try {
    return await new Promise<LocalTask[]>((resolve,reject) => {
      const request = db.transaction('tasks').objectStore('tasks').getAll()
      request.onsuccess = () => {
        for(const task of request.result as LocalTask[]){
          const saved=task.baijiahao
          if(saved?.state==='error')task.baijiahao=baijiahaoReceipt(saved.message,task.article.cover)??saved
        }
        resolve(request.result.sort((a,b)=>b.created-a.created))
      }
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}

export async function cancelTask(id:string) {
  const db=await openTasks()
  try {
    return await new Promise<LocalTask>((resolve,reject)=>{
      const tx=db.transaction('tasks','readwrite')
      const store=tx.objectStore('tasks')
      const request=store.get(id)
      let updated:LocalTask
      request.onsuccess=()=>{
        if(!request.result){tx.abort();return}
        updated={...request.result,cancelledAt:request.result.cancelledAt||Date.now()}
        store.put(updated)
      }
      tx.oncomplete=()=>resolve(updated)
      tx.onabort=()=>reject(tx.error)
    })
  } finally {db.close()}
}

export async function deleteCancelledTasks(ids:string[]) {
  const db=await openTasks()
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('tasks','readwrite')
      const store=tx.objectStore('tasks')
      for(const id of ids){
        const request=store.get(id)
        request.onsuccess=()=>{if(request.result?.cancelledAt)store.delete(id)}
      }
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error)
    })
  } finally {db.close()}
}
