import type { Draft } from './data'

export type Target='oschina'|'douyin'|'x'|'juejin'|'wechat'|'csdn'|'tencent'|'51cto'|'infoq'|'xiaohongshu'|'zhihu'|'aliyun'|'huawei'|'volcengine'|'primebot'|'toutiao'|'baijiahao'
export type DeliveryOptions={mode?:'send',confirmedNoDraft?:boolean}|{mode:'verify',openOnly?:boolean}|{mode:'repair'}
export type Sending={state:'sending',attempt?:string,preparing?:DeliveryOptions}
export type DeliveryResult=Sending|{state:'waitingEditor',message:string,lookupOnly?:boolean}|{state:'error',message:string,reason?:'extension'}|{state:'created',url?:string,mediaId?:string,editorError?:string,verificationWarning?:string,coverWarning?:string,coverPlacement?:'native'|'firstImage'|'pending'|'editor'}
export function preparingDelivery(options:DeliveryOptions={}):Sending{
  return {state:'sending',attempt:crypto.randomUUID(),preparing:options}
}
export type LocalTask = {
  id: string
  created: number
  article: Draft
  snapshot?: string
  cancelledAt?: number
} & Partial<Record<Target, DeliveryResult>>

export type TaskSummary=Omit<LocalTask,'article'> & {
  article:Pick<Draft,'id'|'title'|'targets'>
  hasCover:boolean
}

function summaryOf(task:LocalTask):TaskSummary{
  const {id,title,targets}=task.article
  return {...task,article:{id,title,targets},hasCover:!!task.article.cover}
}

function insertTask(tx:IDBTransaction,task:LocalTask){
  tx.objectStore('articles').add(task.article,task.id)
  tx.objectStore('tasks').add(summaryOf(task))
}

// Older versions included the successful save receipt in the readback error.
export function baijiahaoReceipt(message:string,hasCover:boolean):DeliveryResult|undefined{
  const match=message.match(/^百家号未确认保存，请先核对平台草稿箱。草稿编号 ([1-9]\d{0,24})。(.*)$/s)
  if(!match)return
  return {state:'created',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+match[1],
    verificationWarning:match[2]||'尚未完成内容核对',coverPlacement:hasCover?'firstImage':undefined}
}

export function openTasks(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('linkgo.studio.tasks', 3)
    request.onupgradeneeded = event => {
      const tasks=event.oldVersion===0 ? request.result.createObjectStore('tasks',{keyPath:'id'}) : request.transaction!.objectStore('tasks')
      if(event.oldVersion<2){
        tasks.createIndex('snapshot','snapshot')
        tasks.createIndex('article','article.id')
      }
      tasks.createIndex('created','created')
      tasks.createIndex('cancelledAt','cancelledAt')
      const articles=request.result.createObjectStore('articles')
      // Move one snapshot at a time. If anything fails the version change
      // rolls back both stores, leaving the old articles and receipts intact.
      const scan=tasks.openCursor()
      scan.onsuccess=()=>{
        const cursor=scan.result
        if(!cursor)return
        const task:LocalTask=cursor.value
        articles.add(task.article,task.id)
        cursor.update(summaryOf(task))
        cursor.continue()
      }
    }
    request.onsuccess = () => {
      request.result.onversionchange=()=>request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
}

export type ExistingTarget={platform:Target,id:string,state:DeliveryResult['state']}
export type Reservation={task:LocalTask}|{existing:ExistingTarget[]}
function snapshotText(article:Draft){
  return JSON.stringify([article.title,article.body,article.markdown??null,article.excerpt??'',article.cover??''])
}

// One transaction across tabs. The body stays frozen, even when the user
// chooses to send only the remaining destinations in a new task.
export async function reserveDelivery(article:Draft,targets:Target[],another?:ExistingTarget[]):Promise<Reservation>{
  const selected=[...new Set(targets)]
  if(!selected.length)throw new Error('请先选择已接入的平台')
  const text=snapshotText(article)
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  const snapshot=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
  const db=await openTasks()
  try{
    return await new Promise<Reservation>((resolve,reject)=>{
      const tx=db.transaction(['tasks','articles'],'readwrite')
      const store=tx.objectStore('tasks')
      let reservation:Reservation
      tx.oncomplete=()=>{
        if('task' in reservation)notifyTasks([reservation.task.id])
        resolve(reservation)
      }
      tx.onabort=()=>reject(tx.error)
      const current=store.index('snapshot').getAll(snapshot)
      // Pre-upgrade tasks have no digest. Only compare the same local article.
      const history=store.index('article').getAll(article.id)
      history.onsuccess=()=>{
        const previous:TaskSummary[]=current.result
        const legacy:TaskSummary[]=history.result.filter((row:TaskSummary)=>!row.snapshot)
        if(!legacy.length){reserve(previous);return}
        let remaining=legacy.length
        for(const row of legacy){
          const get=tx.objectStore('articles').get(row.id)
          get.onsuccess=()=>{
            if(snapshotText(get.result)===text)previous.push(row)
            if(--remaining===0)reserve(previous)
          }
        }
      }
      function reserve(previous:TaskSummary[]){
        previous.sort((a,b)=>b.created-a.created)
        const existing:ExistingTarget[]=[]
        for(const platform of selected){
          const match=previous.find(row=>!row.cancelledAt&&row[platform])
          if(match)existing.push({platform,id:match.id,state:match[platform]!.state})
        }
        // Two windows may both have confirmed a duplicate of the same draft.
        // Never grant that confirmation to a newer task or a pending save.
        if(existing.length&&!existing.every(e=>e.state==='created'&&another?.some(a=>a.id===e.id&&a.platform===e.platform))){
          reservation={existing}
          return
        }
        const task:LocalTask={id:crypto.randomUUID(),snapshot,created:Math.max(Date.now(),(previous[0]?.created??0)+1),article:{...article,targets:selected}}
        for(const platform of selected)task[platform]=preparingDelivery()
        insertTask(tx,task)
        reservation={task}
      }
    })
  }finally{db.close()}
}

export async function saveTask(task: LocalTask) {
  const db = await openTasks()
  try {
    await new Promise<void>((resolve,reject) => {
      const tx = db.transaction(['tasks','articles'],'readwrite')
      tx.oncomplete = () => {notifyTasks([task.id]);resolve()}
      tx.onabort = () => reject(tx.error)
      insertTask(tx,task)
    })
  } finally { db.close() }
}

export async function saveTaskResult(task:LocalTask|TaskSummary,platform:Target,expected?:DeliveryResult['state']|Sending|null){
  const db=await openTasks()
  let displayResult=task[platform]
  let applied=false
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('tasks','readwrite')
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error)
      const store=tx.objectStore('tasks')
      const get=store.get(task.id)
      get.onsuccess=()=>{
        if(!get.result){tx.abort();return}
        // A delayed error or a second tab's stale Retry must never clear a
        // completed draft. Metadata updates to the saved receipt are allowed.
        const current:DeliveryResult|undefined=get.result[platform]
        // The transition out of preparation is also the exclusive right to
        // hand this attempt to the extension, even across two open windows.
        const matches=expected&&typeof expected==='object'
          ?current?.state==='sending'&&current.attempt===expected.attempt&&!!current.preparing===!!expected.preparing
          :expected===undefined||(current?.state??null)===expected
        if(!matches||get.result.cancelledAt||
           (current?.state==='created'&&task[platform]?.state!=='created')){
          displayResult=current
          return
        }
        applied=true
        store.put({...get.result,[platform]:task[platform]})
      }
    })
    window.dispatchEvent(new CustomEvent('linkgo-task-updated',{detail:{id:task.id,platform,result:displayResult}}))
    notifyTasks([task.id],true)
    return applied
  }finally{db.close()}
}

type TaskChange={ids:string[],receiptOnly:boolean}
const changes='linkgo-task-receipts'
function notifyTasks(ids:string[],receiptOnly=false){
  const detail={ids,receiptOnly}
  // The transaction has already committed. Cross-tab notifications may be
  // unavailable in restricted contexts and must not stall its caller.
  if(typeof BroadcastChannel!=='undefined'){
    try{
      const channel=new BroadcastChannel(changes)
      channel.postMessage(detail)
      channel.close()
      return
    }catch{ /* Notify local listeners below. */ }
  }
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(changes,{detail}))
}

export function watchTasks(onChange:(change:TaskChange)=>void){
  const listener=(e:Event)=>onChange((e as CustomEvent<TaskChange>).detail)
  window.addEventListener(changes,listener)
  let channel:BroadcastChannel|undefined
  if(typeof BroadcastChannel!=='undefined'){
    try{channel=new BroadcastChannel(changes)}catch{ /* Local events still work. */ }
  }
  if(channel)channel.onmessage=({data})=>onChange(typeof data==='string'?{ids:[data],receiptOnly:true}:data)
  return ()=>{channel?.close();window.removeEventListener(changes,listener)}
}

function restoreReceipt(row:TaskSummary){
  const saved=row.baijiahao
  if(saved?.state==='error')row.baijiahao=baijiahaoReceipt(saved.message,row.hasCover)??saved
  return row
}

export type HistoryPage={rows:TaskSummary[],total:number,page:number,last:number}
export async function readHistoryPage(requested:number|'cleanup'):Promise<HistoryPage>{
  const db=await openTasks()
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('tasks')
      const tasks=tx.objectStore('tasks')
      const total=tasks.count()
      let rows:TaskSummary[]=[]
      const size=6
      let page=1,last=1
      tx.oncomplete=()=>resolve({rows,total:total.result,page,last})
      tx.onabort=()=>reject(tx.error)
      if(requested==='cleanup'){
        const cancelled=tasks.index('cancelledAt').getAll()
        cancelled.onsuccess=()=>{rows=cancelled.result.sort((a,b)=>b.created-a.created)}
        return
      }
      total.onsuccess=()=>{
        last=Math.max(1,Math.ceil(total.result/size))
        page=Number.isSafeInteger(requested)?Math.min(last,Math.max(1,requested)):1
        let offset=(page-1)*size
        const scan=tasks.index('created').openCursor(null,'prev')
        scan.onsuccess=()=>{
          const cursor=scan.result
          if(!cursor)return
          if(offset){cursor.advance(offset);offset=0;return}
          rows.push(restoreReceipt(cursor.value))
          if(rows.length<size)cursor.continue()
        }
      }
    })
  }finally{db.close()}
}

function fullTask(row:TaskSummary,article:Draft):LocalTask{
  const {hasCover,...task}=row
  return {...task,article}
}

export async function readTasks(onlyId?:string,cached?:LocalTask): Promise<LocalTask[]> {
  const db = await openTasks()
  try {
    return await new Promise<LocalTask[]>((resolve,reject) => {
      const tx=db.transaction(['tasks','articles'])
      const request = tx.objectStore('tasks').getAll(onlyId)
      const tasks:LocalTask[]=[]
      tx.oncomplete=()=>resolve(tasks.sort((a,b)=>b.created-a.created))
      tx.onabort=()=>reject(tx.error)
      request.onsuccess = () => {
        for(const row of request.result as TaskSummary[]){
          restoreReceipt(row)
          if(cached&&cached.id===row.id&&cached.created===row.created&&cached.snapshot===row.snapshot){
            tasks.push(fullTask(row,cached.article))
            continue
          }
          const article=tx.objectStore('articles').get(row.id)
          article.onsuccess=()=>{
            if(!article.result){tx.abort();return}
            tasks.push(fullTask(row,article.result))
          }
        }
      }
    })
  } finally { db.close() }
}

export async function cancelTask(id:string) {
  const db=await openTasks()
  try {
    return await new Promise<LocalTask>((resolve,reject)=>{
      const tx=db.transaction(['tasks','articles'],'readwrite')
      const store=tx.objectStore('tasks')
      const request=store.get(id)
      const article=tx.objectStore('articles').get(id)
      let updated:TaskSummary
      request.onsuccess=()=>{
        if(!request.result){tx.abort();return}
        updated={...request.result,cancelledAt:request.result.cancelledAt||Date.now()}
        store.put(updated)
      }
      tx.oncomplete=()=>{notifyTasks([id]);resolve(fullTask(updated,article.result))}
      tx.onabort=()=>reject(tx.error)
    })
  } finally {db.close()}
}

export async function deleteCancelledTasks(ids:string[]) {
  const db=await openTasks()
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['tasks','articles'],'readwrite')
      const store=tx.objectStore('tasks')
      for(const id of ids){
        const request=store.get(id)
        request.onsuccess=()=>{
          if(!request.result?.cancelledAt)return
          store.delete(id)
          tx.objectStore('articles').delete(id)
        }
      }
      tx.oncomplete=()=>{notifyTasks(ids);resolve()}
      tx.onabort=()=>reject(tx.error)
    })
  } finally {db.close()}
}
