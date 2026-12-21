import {articleExcerpt,excerptGroup} from './articleExcerpt.ts'
import type { Draft } from './data'
import {forTarget} from './variants.ts'
import type { DeliveryProgress } from './deliveryProgress'
import {numberedReceipt} from '../../extension/draftLinks.mjs'

export type Target='yuque'|'feishu'|'weibo'|'bilibili'|'oschina'|'douyin'|'x'|'juejin'|'wechat'|'csdn'|'tencent'|'51cto'|'infoq'|'xiaohongshu'|'zhihu'|'aliyun'|'huawei'|'huaweidev'|'netease'|'sohu'|'googledev'|'microsoft'|'volcengine'|'primebot'|'toutiao'|'baijiahao'
export type DeliveryOptions={mode?:'send',confirmedNoDraft?:boolean,xBlankId?:string}|{mode:'verify',openOnly?:boolean,waitForCandidate?:boolean,requireDraftId?:boolean,candidateId?:string}|{mode:'repair',imagesOnly?:true,resumeYuque?:true}
export type Sending={state:'sending',candidateId?:string,attempt?:string,preparing?:DeliveryOptions,notSubmitted?:boolean,requireDraftId?:boolean}
type Failure={state:'error',canResumeYuque?:boolean,candidateId?:string,message:string,reason?:'extension'|'receipt'|'draftId',receiptAttempt?:string,stalled?:DeliveryProgress,failureId?:string,resume?:DeliveryOptions,notSubmitted?:boolean,requireDraftId?:boolean}
type WaitingEditor={state:'waitingEditor',message:string,lookupOnly?:boolean,attempt?:string}
export type DeliveryResult={state:'cancelled'}|Sending|WaitingEditor|Failure|{state:'created',url?:string,mediaId?:string,cataloged?:boolean,editorError?:string,excerptMismatch?:boolean,verificationWarning?:string,coverPlacement?:'native'|'firstImage'}
// The receipt of a check may be lost even after the original draft ID
// is known. Track that constraint independently of the latest error.
export function requiresDraftId(result?:DeliveryResult){
  return result?.state==='error'?result.reason==='draftId'||!!result.requireDraftId:
    result?.state==='sending'&&!!result.requireDraftId
}
export function resumableYuque(result?:DeliveryResult){
  return result?.state==='error'&&requiresDraftId(result)&&
    (result.canResumeYuque===true||result.message==='语雀未确认保存，请核对知识库。语雀转换后正文或配图位置不符')
}
export function preparingDelivery(options:DeliveryOptions={},previous?:DeliveryResult):Sending{
  if(options.mode==='repair'&&options.resumeYuque&&resumableYuque(previous))
    return {state:'sending',attempt:crypto.randomUUID(),preparing:options,requireDraftId:true,notSubmitted:false}
  if(requiresDraftId(previous)||options.mode==='verify'&&options.requireDraftId){
    return {state:'sending',attempt:crypto.randomUUID(),preparing:{mode:'verify',requireDraftId:true},
      requireDraftId:true,notSubmitted:false}
  }
  // A retry can be interrupted while preparing, even if a prior attempt
  // already reached the platform. Only a proven first send may be cancelled.
  const first=(!options.mode||options.mode==='send')&&!options.confirmedNoDraft&&
    (!previous||previous.state==='error'&&previous.notSubmitted===true)
  return {state:'sending',attempt:crypto.randomUUID(),preparing:options,notSubmitted:first}
}
export type LocalTask = {
  id: string
  created: number
  article: Draft
  snapshot?: string
  baijiahaoSnapshot?: string
  contentSnapshot?: string
  excerptHashes?: Record<string,string>
  variantKeys?:string[]
  cancelledAt?: number
} & Partial<Record<Target, DeliveryResult>>

export type TaskSummary=Omit<LocalTask,'article'> & {
  article:Pick<Draft,'id'|'title'|'targets'|'destinations'>
  hasCover:boolean
  notionPage?:string
  coverTargets?:string[]
  alternateTitles?:string[]
}

function summaryOf(task:LocalTask):TaskSummary{
  const {id,title,targets,destinations}=task.article
  const extra=task.article.variants?{
    coverTargets:targets.filter(id=>id!=='baijiahao'&&forTarget(task.article,id).cover),
    alternateTitles:targets.flatMap(id=>task.article.variants?.[id]?.title||[])
  }:{}
  const page=task.article.source?.platform==='notion'?task.article.source.url.split('/').pop():undefined
  return {...task,article:{id,title,targets,...(destinations?{destinations}:{})},hasCover:!!task.article.cover,...(page?{notionPage:page}:{}),...extra}
}

function insertTask(tx:IDBTransaction,task:LocalTask){
  tx.objectStore('articles').add(task.article,task.id)
  tx.objectStore('tasks').add(summaryOf(task))
}

// Older versions included the successful save receipt in the readback error.
export function baijiahaoReceipt(message:string):DeliveryResult|undefined{
  const match=numberedReceipt('baijiahao',message)
  if(!match)return
  return {state:'created',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+match.id,
    verificationWarning:match.detail}
}

export function openTasks(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('linkgo.studio.tasks', 6)
    request.onupgradeneeded = event => {
      const tasks=event.oldVersion===0 ? request.result.createObjectStore('tasks',{keyPath:'id'}) : request.transaction!.objectStore('tasks')
      if(event.oldVersion<2){
        tasks.createIndex('snapshot','snapshot')
        tasks.createIndex('article','article.id')
      }
      if(event.oldVersion<4)tasks.createIndex('baijiahaoSnapshot','baijiahaoSnapshot')
      if(event.oldVersion<5)tasks.createIndex('contentSnapshot','contentSnapshot')
      tasks.createIndex('variantKeys','variantKeys',{multiEntry:true})
      if(event.oldVersion>=3)return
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

export type ExistingTarget={platform:Target,id:string,state:Exclude<DeliveryResult['state'],'cancelled'>,needsCheck?:boolean}
export type Reservation={task:LocalTask}|{existing:ExistingTarget[]}

export function canCreateAnother(entry:ExistingTarget){
  return entry.state==='created'&&!entry.needsCheck
}

function snapshotText(article:Draft,excerpt=article.excerpt??''){
  return JSON.stringify([article.title,article.body,article.markdown??null,excerpt,article.cover??''])
}

// Baijiahao receives the title and body only. Keep the full snapshot and
// index the second digest only for tasks that actually include Baijiahao.
function baijiahaoText(article:Draft){
  return JSON.stringify([article.title.trim(),article.body,article.markdown??null])
}

async function digest(text:string){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

// Only compare the introduction that a destination actually receives. A
// shared content index keeps long bodies out of normal duplicate checks.
async function excerptHashes(article:Draft,selected:Target[]){
  const groups=new Map(selected.map(platform=>[excerptGroup(platform),platform]))
  const keys:Record<string,string>={}
  await Promise.all([...groups].map(async ([group,platform])=>{
    const {value}=articleExcerpt(platform,article.excerpt)
    if(value)keys[group]=await digest(value)
  }))
  return keys
}

// One transaction across tabs. The body stays frozen, even when the user
// chooses to send only the remaining destinations in a new task.
export async function reserveDelivery(article:Draft,targets:Target[],another?:ExistingTarget[],signal?:AbortSignal):Promise<Reservation>{
  signal?.throwIfAborted()
  const selected=[...new Set(targets)]
  if(!selected.length)throw new Error('请先选择已接入的平台')
  const text=snapshotText(article)
  const body=selected.includes('baijiahao')?baijiahaoText(article):undefined
  const content=selected.some(platform=>platform!=='baijiahao')?(article.excerpt?snapshotText(article,''):text):undefined
  const rawHash=digest(text)
  const [snapshot,baijiahaoSnapshot,contentSnapshot,hashes]=await Promise.all([
    rawHash,body&&digest(body),content===text?rawHash:content&&digest(content),excerptHashes(article,selected)
  ])
  // Only customized outputs need their own index entry. A change to one
  // destination must never authorize a repeat of its unchanged siblings.
  const variants=new Map<Target,{key:string,content:string,intro?:string}>()
  const keys=new Map<Target,string>()
  await Promise.all(selected.map(async id=>{
    const news=id==='baijiahao'
    const effective=forTarget(article,id)
    const value=articleExcerpt(id,effective.excerpt).value
    const custom=effective.title!==article.title||!news&&(effective.cover!==article.cover||
      value!==articleExcerpt(id,article.excerpt).value)
    const content=custom?await digest(news?baijiahaoText(effective):snapshotText(effective,'')):
      (news?baijiahaoSnapshot!:contentSnapshot!)
    const intro=custom?(value?await digest(value):undefined):hashes[excerptGroup(id)]
    const key=id+':'+content+':'+(intro??'')
    if(custom)variants.set(id,{key,content,intro})
    keys.set(id,key)
  }))
  const db=await openTasks()
  try{
    signal?.throwIfAborted()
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
      const sameBody=baijiahaoSnapshot?store.index('baijiahaoSnapshot').getAll(baijiahaoSnapshot):undefined
      const sameContent=contentSnapshot?store.index('contentSnapshot').getAll(contentSnapshot):undefined
      // Pre-index tasks have no body digest. Only open old snapshots from
      // this local article, never unrelated manuscripts or modern receipts.
      const variantRows=[...keys.values()].map(key=>store.index('variantKeys').getAll(key))
      const standardRows=[...variants].map(([id,v])=>store.index(id==='baijiahao'?'baijiahaoSnapshot':'contentSnapshot').getAll(v.content))
      const history=store.index('article').getAll(article.id)
      const olderMatches=new Map<string,Set<Target>>()
      history.onsuccess=()=>{
        const exact:TaskSummary[]=current.result
        const bodyOnly:TaskSummary[]=sameBody?.result??[]
        const candidates:TaskSummary[]=sameContent?.result??[]
        const legacy:TaskSummary[]=history.result.filter((row:TaskSummary)=>!row.cancelledAt&&row.snapshot!==snapshot&&
          (!row.snapshot||body&&row.baijiahao&&!row.baijiahaoSnapshot||
            content&&!row.contentSnapshot&&row.article.title===article.title&&
            selected.some(id=>id!=='baijiahao'&&row[id]&&row[id].state!=='cancelled')))
        if(!legacy.length){reserve(exact,bodyOnly,candidates);return}
        let remaining=legacy.length
        for(const row of legacy){
          const get=tx.objectStore('articles').get(row.id)
          get.onsuccess=()=>{
            if(!get.result){tx.abort();return}
            if(!row.snapshot&&snapshotText(get.result)===text)exact.push(row)
            else{
              if(body&&row.baijiahao&&baijiahaoText(get.result)===body)bodyOnly.push(row)
              if(content&&snapshotText(get.result,'')===content){
                const matches=selected.filter(id=>row[id]&&id!=='baijiahao'&&
                  articleExcerpt(id,get.result.excerpt).value===articleExcerpt(id,article.excerpt).value)
                olderMatches.set(row.id,new Set(matches))
                candidates.push(row)
              }
            }
            if(--remaining===0)reserve(exact,bodyOnly,candidates)
          }
        }
      }
      function reserve(exact:TaskSummary[],bodyOnly:TaskSummary[],candidates:TaskSummary[]){
        // The user may have started an import while we hashed the old body
        // or looked up previous receipts. Do not queue that stale snapshot.
        if(signal?.aborted){
          tx.abort()
          reject(signal.reason)
          return
        }
        const latest=(a:TaskSummary,b:TaskSummary)=>b.created-a.created
        const extra:TaskSummary[]=[...variantRows,...standardRows].flatMap(r=>r.result)
        const rows=[...new Map([...exact,...bodyOnly,...candidates,...extra].map(row=>[row.id,row])).values()].sort(latest)
        const exactIds=new Set(exact.map(row=>row.id))
        const newsIds=new Set(bodyOnly.map(row=>row.id))
        const existing:ExistingTarget[]=[]
        for(const platform of selected){
          const group=excerptGroup(platform)
          const match=rows.find(row=>{
            if(row.cancelledAt||!row[platform]||row[platform].state==='cancelled')return false
            const custom=variants.get(platform)
            const priorKey=row.variantKeys?.find(key=>key.startsWith(platform+':'))
            if(priorKey){
              if(priorKey!==keys.get(platform))return false
            }else if(custom){
              if(platform==='baijiahao')return row.baijiahaoSnapshot===custom.content
              const prior=row.excerptHashes?.[group]??(platform==='huawei'?row.excerptHashes?.full:undefined)
              if(row.contentSnapshot!==custom.content||prior!==custom.intro)return false
            }else if(!exactIds.has(row.id)){
              if(platform==='baijiahao')return newsIds.has(row.id)
              if(row.contentSnapshot!==contentSnapshot){
                if(!olderMatches.get(row.id)?.has(platform))return false
              }else{
                // Earlier releases sent Huawei's full summary when it fit.
                // Preserve duplicate detection without reopening old articles.
                const prior=row.excerptHashes?.[group]??(platform==='huawei'?row.excerptHashes?.full:undefined)
                if(prior!==hashes[group])return false
              }
            }
            if(platform!=='feishu'&&platform!=='yuque'&&platform!=='microsoft')return true
            const old=row.article.destinations?.[platform],current=article.destinations?.[platform]
            return old?.account===current?.account&&old?.id===current?.id&&old?.parent===current?.parent
          })
          if(!match)continue
          const result=restoreReceipt(match)[platform]
          if(!result||result.state==='cancelled')continue
          const entry:ExistingTarget={platform,id:match.id,state:result.state}
          if(result.state==='created'&&(result.verificationWarning||result.excerptMismatch))entry.needsCheck=true
          existing.push(entry)
        }
        // Two windows may both have confirmed a duplicate of the same draft.
        // Never grant that confirmation to a newer task or a pending save.
        const approved=existing.every(e=>canCreateAnother(e)&&another?.some(a=>
          canCreateAnother(a)&&a.id===e.id&&a.platform===e.platform))
        if(existing.length&&!approved){
          reservation={existing}
          return
        }
        const task:LocalTask={id:crypto.randomUUID(),snapshot,baijiahaoSnapshot,contentSnapshot,excerptHashes:hashes,created:Math.max(Date.now(),(rows[0]?.created??0)+1),article:{...article,targets:selected}}
        if(variants.size)task.variantKeys=selected.flatMap(id=>variants.get(id)?.key||[])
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

type ExpectedResult=DeliveryResult['state']|Sending|WaitingEditor|Failure|Extract<DeliveryResult,{state:'created'}>|null
function matchesResult(current:DeliveryResult|undefined,expected?:ExpectedResult){
  if(!expected||typeof expected==='string')return expected===undefined||(current?.state??null)===expected
  // Identical errors may belong to different attempts. A stale confirmation
  // applies only to the failure the author actually saw in that window.
  if(expected.state==='error')return current?.state==='error'&&current.failureId===expected.failureId&&current.message===expected.message
  if(expected.state==='waitingEditor')return current?.state==='waitingEditor'&&current.attempt===expected.attempt&&
    !!current.lookupOnly===!!expected.lookupOnly
  if(expected.state==='created')return current?.state==='created'&&current.url===expected.url&&current.mediaId===expected.mediaId&&
    current.coverPlacement===expected.coverPlacement&&current.cataloged===expected.cataloged&&
    current.excerptMismatch===expected.excerptMismatch&&current.verificationWarning===expected.verificationWarning&&current.editorError===expected.editorError
  return current?.state==='sending'&&current.attempt===expected.attempt&&!!current.preparing===!!expected.preparing
}

export async function saveTaskResult(task:LocalTask|TaskSummary,platform:Target,expected?:ExpectedResult){
  const db=await openTasks()
  let displayResult=task[platform]
  if(displayResult?.state==='error')displayResult={...displayResult,failureId:crypto.randomUUID()}
  let applied=false
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('tasks','readwrite')
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error)
      const store=tx.objectStore('tasks')
      const get=store.get(task.id)
      get.onsuccess=()=>{
        // Cleanup may remove a cancelled task while image preparation is
        // finishing in a different window. Never re-create it or send it.
        if(!get.result){
          if(expected&&typeof expected==='object'&&expected.state==='sending'&&expected.notSubmitted){
            displayResult=undefined
            return
          }
          tx.abort()
          return
        }
        // A delayed error or a second tab's stale Retry must never clear a
        // completed draft. Metadata updates to the saved receipt are allowed.
        // Use the same migrated receipt seen by the task detail page.
        const current=restoreReceipt(get.result)[platform]
        // The transition out of preparation is also the exclusive right to
        // hand this attempt to the extension, even across two open windows.
        // Another window may have reported a lost receipt during this exact
        // handoff. Accept its real editor link, never a different attempt.
        const lateLink=displayResult?.state==='created'&&current?.state==='error'&&current.reason==='receipt'&&
          current.receiptAttempt&&typeof expected==='object'&&expected?.state==='sending'&&
          !expected.preparing&&expected.attempt===current.receiptAttempt
        if((!lateLink&&!matchesResult(current,expected))||get.result.cancelledAt||current?.state==='cancelled'||
           (current?.state==='created'&&displayResult?.state!=='created')){
          displayResult=current
          return
        }
        // Preserve only a numeric lookup hint across the handoff and any
        // detached error. Never promote it to a confirmed receipt.
        if(platform==='baijiahao'&&current?.state==='sending'&&
          (displayResult?.state==='error'||displayResult?.state==='sending'&&!displayResult.preparing)&&
          !requiresDraftId(displayResult)){
          const hint=current.preparing?.mode==='verify'?current.preparing.candidateId:current.candidateId
          if(!displayResult.candidateId&&hint&&/^[1-9]\d{0,24}$/.test(hint))displayResult={...displayResult,candidateId:hint}
        }
        applied=true
        store.put({...get.result,[platform]:displayResult})
      }
    })
    if(applied&&displayResult?.state==='error')task[platform]=displayResult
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
    let channel:BroadcastChannel|undefined
    try{
      channel=new BroadcastChannel(changes)
      channel.postMessage(detail)
      return
    }catch{ /* Notify local listeners below. */ }
    finally{channel?.close()}
  }
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(changes,{detail}))
}

export function watchTasks(onChange:(change:TaskChange)=>void){
  // Hidden views will read the latest committed state on visibilitychange.
  // Keep neither a backlog of notifications nor a list of old task IDs.
  const notify=(change:TaskChange)=>{
    if(typeof document==='undefined'||document.visibilityState!=='hidden')onChange(change)
  }
  const listener=(e:Event)=>notify((e as CustomEvent<TaskChange>).detail)
  window.addEventListener(changes,listener)
  let channel:BroadcastChannel|undefined
  if(typeof BroadcastChannel!=='undefined'){
    try{channel=new BroadcastChannel(changes)}catch{ /* Local events still work. */ }
  }
  if(channel)channel.onmessage=({data})=>{
    if(typeof data==='string')notify({ids:[data],receiptOnly:true})
    else if(Array.isArray(data?.ids)&&data.ids.length&&data.ids.every((id:unknown)=>typeof id==='string')){
      notify({ids:data.ids,receiptOnly:data.receiptOnly===true})
    }
  }
  // A sleeping tab can miss notifications, especially when channels are
  // unavailable. An empty ID list requests a local reread, never a retry.
  const wake=()=>notify({ids:[],receiptOnly:false})
  const visible=()=>{if(document.visibilityState==='visible')wake()}
  const restored=(event:Event)=>{if((event as PageTransitionEvent).persisted)wake()}
  if(!channel)window.addEventListener('focus',wake)
  window.addEventListener('pageshow',restored)
  if(typeof document!=='undefined')document.addEventListener('visibilitychange',visible)
  return ()=>{
    channel?.close()
    window.removeEventListener(changes,listener)
    window.removeEventListener('focus',wake)
    window.removeEventListener('pageshow',restored)
    if(typeof document!=='undefined')document.removeEventListener('visibilitychange',visible)
  }
}

function restoreReceipt(row:TaskSummary){
  for(const platform of ['primebot','toutiao'] as const){
    const result=row[platform]
    if(result?.state!=='error'||result.resume||result.notSubmitted)continue
    const receipt=numberedReceipt(platform,result.message)
    if(receipt)row[platform]={...result,reason:'draftId',message:receipt.detail}
  }
  const saved=row.baijiahao
  if(saved?.state==='error')row.baijiahao=baijiahaoReceipt(saved.message)??saved
  if(saved?.state==='created'){
    // Retire only legacy cover metadata. Body verification remains independent.
    delete saved.coverPlacement
    if('coverWarning' in saved)delete saved.coverWarning
  }
  return row
}

export const receiptMessages={
  missingStart:'扩展没有确认接收分发任务，请先核对平台草稿箱',
  missingResult:'未收到任务回执，请先核对平台草稿箱',
  lostConnection:'分发回执暂时不可用，请恢复扩展连接后核对结果',
  stalled:'平台长时间未返回保存结果，请核对草稿箱',
  invalidStatus:'分发任务回执格式无效',
  missingStored:'扩展没有这条任务的回执，请先核对平台草稿箱',
  missingWechat:'扩展没有这条任务的回执，请先核对公众号草稿箱',
}
const legacyInterruptions=new Set([...Object.values(receiptMessages),'未收到草稿回执，请核对平台草稿箱'])
// Only transport interruptions after handoff are eligible. Errors returned
// by a writer (login, missing files, rejected save) remain user actions.
export function awaitingReceipt(result?:DeliveryResult){
  return result?.state==='error'&&!result.resume&&
    (result.reason==='receipt'||(!result.reason&&legacyInterruptions.has(result.message)))
}

export function needsLogin(message:string){
  return /^(?:请(?:先|重新)?(?:在当前浏览器)?登录|尚未登录|未登[录陆]|会话(?:已)?过期)|(?:请重新登录|请先登[录陆]|登录(?:已)?失效|未登[录陆])|(?:not logged in|login required|HTTP 401\b)/i.test(message)
}

export function failureKind(message:string){
  if(/知乎要求绑定手机号/.test(message))return 'phone'
  if(needsLogin(message))return 'login'
  if(/^掘金保存请求失败.*核对草稿箱/.test(message))return 'unconfirmed'
  if(/HTTP (?:403|451|567)\b|拒绝访问|拒绝操作|拒绝(?:保存|创建|上传|草稿请求)|没有.*权限|未开通.*权限|尚未开通.*权限/.test(message))return 'denied'
  if(/回执暂时不可用|未确认保存|未确认.*结果|核对.*草稿箱|未收到.*草稿编号|回执中断/.test(message))return 'unconfirmed'
  if(/编辑器未就绪|写作页未就绪|未能打开文章编辑器/.test(message))return 'editor'
  return 'other'
}

export function extensionIssue(result:DeliveryResult|undefined){
  // Older saved tasks only recorded a description of the previous attempt.
  return result?.state==='error' && (result.reason==='extension'||/请安装或更新 LinkGo 浏览器扩展|请在工作台所在浏览器加载 LinkGo|WECHAT_APP_(ID|SECRET)/i.test(result.message))
}

export function canVerifyResult(platform:Target,result?:DeliveryResult){
  if(result?.state==='created')return platform==='baijiahao'&&!!result.verificationWarning
  if(result?.state!=='error'||result.notSubmitted||result.resume||extensionIssue(result))return false
  if(requiresDraftId(result))return !needsLogin(result.message)
  return awaitingReceipt(result)||failureKind(result.message)==='unconfirmed'
}

export function historyAction(platform:Target,result?:DeliveryResult){
  if(result?.state==='sending'&&result.preparing||result?.state==='error'&&result.resume)return 'resume'
  if(canVerifyResult(platform,result))return 'verify'
  if(result?.state==='created'&&result.editorError&&needsLogin(result.editorError))return 'login'
  if(result?.state==='error'&&!extensionIssue(result)&&failureKind(result.message)==='login')return 'login'
  return undefined
}

export function needsAttention(result?:DeliveryResult){
  return result?.state==='error'||result?.state==='waitingEditor'||
    (result?.state==='created'&&!!(result.editorError||result.verificationWarning||result.excerptMismatch))
}

export function confirmedDraft(result?:DeliveryResult){
  return result?.state==='created'&&!needsAttention(result)
}

export type HistoryFilter={query?:string,target?:string,status?:string,page?:number,notionPage?:string}
// Use the same platform scope for the query, badges and progress label.
export function historyTargets(task:TaskSummary,target:string,status:string){
  const ids=(target==='all'?task.article.targets:[target]) as Target[]
  return status==='verify'||status==='login'||status==='resume'
    ?ids.filter(id=>historyAction(id,task[id])===status):ids
}

export function historyMatcher({query='',target='all',status='all',notionPage}:HistoryFilter){
  const needle=query.trim().normalize('NFKC').toLowerCase()
  if(!notionPage&&!needle&&target==='all'&&status==='all')return
  return (task:TaskSummary)=>{
    if(notionPage&&task.notionPage!==notionPage)return false
    if(needle&&![task.article.title,...task.alternateTitles??[]].some(title=>title.normalize('NFKC').toLowerCase().includes(needle)))return false
    if(target!=='all'&&!task.article.targets.includes(target))return false
    if(status==='all')return true
    if(task.cancelledAt)return status==='cancelled'
    // A successful destination must not match a failure on a different one.
    const ids=historyTargets(task,target,status)
    if(status==='verify'||status==='login'||status==='resume')return ids.length>0
    const results=ids.map(id=>task[id])
    if(status==='cancelled')return results.some(result=>result?.state==='cancelled')
    if(status==='attention')return results.some(needsAttention)
    if(status==='unfinished')return results.some(result=>result?.state!=='cancelled'&&!confirmedDraft(result))
    return results.length>0&&results.every(confirmedDraft)
  }
}

export type HistoryPage={rows:TaskSummary[],total:number,page:number,last:number,cleanup?:{eligible:number,matched:number}}

// Filter large histories in bounded batches in the same transaction. Older
// browsers still use a reverse cursor, as do unusually large timestamp ties.
function scanHistory(index:IDBIndex,visit:(row:TaskSummary)=>void,finish:()=>void){
  function byCursor(range?:IDBKeyRange){
    const request=index.openCursor(range,'prev')
    request.onsuccess=()=>{
      const cursor=request.result
      if(!cursor){finish();return}
      visit(cursor.value)
      cursor.continue()
    }
  }
  const source=index as IDBIndex&{
    getAllRecords?:(options:{query?:IDBKeyRange,count:number,direction:'prev'})=>IDBRequest<{key:number,value:TaskSummary}[]>
  }
  if(typeof source.getAllRecords!=='function'||typeof IDBKeyRange==='undefined')return byCursor()
  const records=source.getAllRecords.bind(source)
  const count=128
  function batch(query?:IDBKeyRange){
    const request=records({query,count,direction:'prev'})
    request.onsuccess=()=>{
      const items=request.result
      if(items.length<count){
        for(const item of items)visit(item.value)
        finish()
        return
      }
      // created and cancelledAt aren't unique. Leave the entire last group
      // for the next read so equal times keep their reverse primary-key order.
      const boundary=items[count-1].key
      let end=count-1
      while(end>0&&items[end-1].key===boundary)end--
      if(!end)return byCursor(query)
      for(let i=0;i<end;i++)visit(items[i].value)
      batch(IDBKeyRange.upperBound(boundary))
    }
  }
  batch()
}

export async function readHistoryPage(requested:number|'cleanup',filter:HistoryFilter={},signal?:AbortSignal):Promise<HistoryPage>{
  signal?.throwIfAborted()
  const db=await openTasks()
  try{
    signal?.throwIfAborted()
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('tasks')
      const cancel=()=>{
        try{tx.abort()}catch{ /* The final cursor callback already ran. */ }
      }
      signal?.addEventListener('abort',cancel,{once:true})
      const tasks=tx.objectStore('tasks')
      let total=0
      let records=0,eligible=0
      const cleanup=requested==='cleanup'
      const index=tasks.index(cleanup?'cancelledAt':'created')
      let rows:TaskSummary[]=[]
      const size=6
      let page=1,last=1
      tx.oncomplete=()=>{
        signal?.removeEventListener('abort',cancel)
        if(signal?.aborted)reject(signal.reason)
        else if(cleanup)resolve({rows,total:records,page,last,cleanup:{eligible,matched:total}})
        else resolve({rows,total,page,last})
      }
      tx.onabort=()=>{
        signal?.removeEventListener('abort',cancel)
        reject(signal?.reason??tx.error)
      }
      if(cleanup){
        const count=tasks.count()
        count.onsuccess=()=>{records=count.result}
      }
      const desired=cleanup?filter.page??1:requested
      page=Number.isSafeInteger(desired)?Math.max(1,desired):1
      const matches=historyMatcher(cleanup?{query:filter.query}:filter)
      if(matches){
        // Scan summaries only. Keep the requested page and the last page
        // in case a concurrent update removed the last matching record.
        let tail:TaskSummary[]=[]
        scanHistory(index,value=>{
          eligible++
          const row=restoreReceipt(value)
          if(matches(row)){
            if(total%size===0)tail=[]
            tail.push(row)
            if(Math.floor(total/size)+1===page)rows=tail
            total++
          }
        },()=>{
          last=Math.max(1,Math.ceil(total/size))
          if(page>last){page=last;rows=tail}
        })
        return
      }
      const count=index.count()
      count.onsuccess=()=>{
        total=eligible=count.result
        last=Math.max(1,Math.ceil(total/size))
        page=Math.min(last,page)
        let offset=(page-1)*size
        const scan=index.openCursor(null,'prev')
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

// An interrupted verification or retry may refer to a real remote draft.
// Only cancel a first attempt we can prove has not reached the extension.
export function isUnsubmitted(result?:DeliveryResult){
  if(result?.state==='error')return result.notSubmitted===true&&!result.resume&&result.reason!=='receipt'
  if(result?.state!=='sending'||!result.notSubmitted||!result.preparing)return false
  const options=result.preparing
  return (!options.mode||options.mode==='send')&&!options.confirmedNoDraft
}

export function canCancelTask(task:LocalTask|TaskSummary){
  return !task.cancelledAt&&task.article.targets.every(id=>{
    const result=task[id as Target]
    return !result||result.state==='cancelled'||isUnsubmitted(result)
  })
}

export async function cancelTask(id:string,scope?:{platform:Target,expected:DeliveryResult}) {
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
        const current:TaskSummary=request.result
        if(current.cancelledAt){updated=current;return}
        // Serialize with the final handoff in saveTaskResult. If a platform
        // won that race, keep listening for its receipt in every window.
        if(scope){
          const {platform,expected}=scope
          const result=current[platform]
          if(result?.state==='cancelled'){updated=current;return}
          if(!current.article.targets.includes(platform)||!isUnsubmitted(result)||
            (expected.state!=='sending'&&expected.state!=='error')||!matchesResult(result,expected)){
            reject(new Error('该平台进度已更新，请查看最新结果'))
            tx.abort()
            return
          }
          updated={...current,[platform]:{state:'cancelled'}}
          // Only whole-task cancellations can be removed by history cleanup.
          if(current.article.targets.every(key=>updated[key as Target]?.state==='cancelled'))updated.cancelledAt=Date.now()
        }else{
          if(!canCancelTask(current)){
            reject(new Error('已有平台开始处理，任务已保留，请查看分发进度'))
            tx.abort()
            return
          }
          updated={...current,cancelledAt:Date.now()}
        }
        store.put(updated)
      }
      tx.oncomplete=()=>{notifyTasks([id]);resolve(fullTask(updated,article.result))}
      tx.onabort=()=>reject(tx.error)
    })
  } finally {db.close()}
}

export class CleanupConflict extends Error {}
export async function deleteCancelledTasks(ids:string[],expected?:ReadonlyMap<string,number>) {
  const db=await openTasks()
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['tasks','articles'],'readwrite')
      const store=tx.objectStore('tasks')
      for(const id of ids){
        const request=store.get(id)
        request.onsuccess=()=>{
          // Revalidate the entire selection in the write transaction. A
          // concurrent deletion must not silently change the confirmed batch.
          if(expected&&(!request.result?.cancelledAt||request.result.cancelledAt!==expected.get(id))){
            tx.abort()
            return
          }
          if(!request.result?.cancelledAt)return
          store.delete(id)
          tx.objectStore('articles').delete(id)
        }
      }
      tx.oncomplete=()=>{notifyTasks(ids);resolve()}
      tx.onabort=()=>reject(tx.error??new CleanupConflict('清理列表已变化，请重新选择。'))
    })
  } finally {db.close()}
}
