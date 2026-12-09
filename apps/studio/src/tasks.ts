import type { Draft } from './data'

export type LocalTask = {
  id: string
  created: number
  article: Draft
  juejin?: {state:'sending'} | {state:'error',message:string} | {state:'created',url:string}
  cancelledAt?: number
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

export async function saveJuejinResult(task:LocalTask,juejin:NonNullable<LocalTask['juejin']>){
  const db=await openTasks()
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('tasks','readwrite')
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error)
      tx.objectStore('tasks').put({...task,juejin})
    })
  }finally{db.close()}
}

export async function readTasks(): Promise<LocalTask[]> {
  const db = await openTasks()
  try {
    return await new Promise<LocalTask[]>((resolve,reject) => {
      const request = db.transaction('tasks').objectStore('tasks').getAll()
      request.onsuccess = () => resolve(request.result.sort((a,b)=>b.created-a.created))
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
