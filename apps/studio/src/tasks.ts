import {techSites,preparationInterrupted} from '../../extension/techSites.mjs'
import {browserErrorPage,numberedReceipt,readIntegrity,type IntegrityChecks} from '../../extension/deliveryIntegrity.mjs'
import type { Draft } from './data'
import {forTarget} from './variants.ts'
import {isTarget,targets} from './deliveryTargets.ts'
import type { DeliveryProgress } from './deliveryProgress'

export type Target='cnblogs'|'modelscope'|'aistudio'|'dingtalk'|'tencentdocs'|'reddit'|'stackoverflow'|'obsidian'|'yuque'|'feishu'|'notion'|'weibo'|'bilibili'|'oschina'|'douyin'|'x'|'juejin'|'wechat'|'csdn'|'tencent'|'51cto'|'infoq'|'xiaohongshu'|'zhihu'|'aliyun'|'huawei'|'huaweidev'|'netease'|'sohu'|'googledev'|'microsoft'|'volcengine'|'primebot'|'toutiao'|'baijiahao'
export type DeliveryOptions={mode?:'send',confirmedNoDraft?:boolean,xBlankId?:string}|{mode:'verify',openOnly?:boolean,waitForCandidate?:boolean,requireDraftId?:boolean,candidateId?:string}|{mode:'repair',imagesOnly?:true,resumeYuque?:true,resumeReddit?:true,redditCommunity?:string}
export type Sending={state:'sending',checkFirst?:true,candidateId?:string,attempt?:string,receiptAttempt?:string,preparing?:DeliveryOptions,notSubmitted?:boolean,requireDraftId?:boolean}
type Failure={state:'error',checkFirst?:true,canResumeYuque?:boolean,candidateId?:string,message:string,reason?:'extension'|'receipt'|'draftId',receiptAttempt?:string,stalled?:DeliveryProgress,failureId?:string,resume?:DeliveryOptions,notSubmitted?:boolean,requireDraftId?:boolean}
type WaitingEditor={state:'waitingEditor',message:string,lookupOnly?:boolean,attempt?:string}
export type DeliveryResult={state:'cancelled'}|Sending|WaitingEditor|Failure|{state:'created',integrity?:IntegrityChecks,contentReviewed?:true,url?:string,mediaId?:string,cataloged?:boolean,editorError?:string,excerptMismatch?:boolean,verificationWarning?:string,coverPlacement?:'native'|'firstImage'}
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
  if(options.mode==='repair'&&(options.resumeYuque&&resumableYuque(previous)||options.resumeReddit&&requiresDraftId(previous)))
    return {state:'sending',attempt:crypto.randomUUID(),preparing:options,requireDraftId:true,notSubmitted:false}
  if(requiresDraftId(previous)||options.mode==='verify'&&options.requireDraftId){
    return {state:'sending',attempt:crypto.randomUUID(),preparing:{mode:'verify',requireDraftId:true},
      requireDraftId:true,notSubmitted:false}
  }
  // A retry can be interrupted while preparing, even if a prior attempt
  // already reached the platform. Only a proven first send may be cancelled.
  const first=(!options.mode||options.mode==='send')&&!options.confirmedNoDraft&&
    (!previous||previous.state==='error'&&previous.notSubmitted===true)
  // A retry owns a new attempt, but until handoff only the original one
  // can have a receipt. Persist its identity through reloads during prep.
  const receiptAttempt='confirmedNoDraft' in options&&options.confirmedNoDraft&&previous?.state==='error'&&previous.receiptAttempt
  return {state:'sending',attempt:crypto.randomUUID(),preparing:options,notSubmitted:first,
    ...(receiptAttempt?{receiptAttempt}:{})}
}
// Only the immutable task manuscript owns this lookup. It is not part of
// the editable draft, duplicate key, history summary or a writer payload.
export type TaskArticle=Draft & {savedPictures?:ReadonlyMap<string,string>}
export type LocalTask = {
  id: string
  created: number
  obsidianRevision?:number
  article: TaskArticle
  snapshot?: string
  baijiahaoSnapshot?: string
  contentSnapshot?: string
  excerptHashes?: Record<string,string>
  lastProblem?:Partial<Record<Target,FailureSummary>>
  pipeTables?:Partial<Record<Target,true>>
  notionOutline?:true
  variantKeys?:string[]
  cancelledAt?: number
} & Partial<Record<Target, DeliveryResult>>

export type TaskSummary=Omit<LocalTask,'article'> & {
  article:Pick<Draft,'id'|'title'|'targets'|'destinations'>
  hasCover:boolean
  obsidianNote?:string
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
  const note=task.article.source?.platform==='obsidian'?task.article.source.noteId:undefined
  const page=task.article.source?.platform==='notion'?task.article.source.url.split('/').pop():undefined
  return {...task,article:{id,title,targets,...(destinations?{destinations}:{})},hasCover:!!task.article.cover,...(note?{obsidianNote:note}:{}),...(page?{notionPage:page}:{}),...extra}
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

// Loading history needs receipts, but not body hashing or duplicate resolution.
// Keep the transaction operations private and share them with the lazy writer.
const reservationStore={openTasks,insertTask,notifyTasks,restoreReceipt,canCreateAnother,uncertainSave,requiresDraftId,preparingDelivery}
export type ReservationStore=typeof reservationStore
export async function reserveDelivery(article:TaskArticle,targets:Target[],another?:ExistingTarget[],signal?:AbortSignal,beforeReserve?:()=>Promise<void>):Promise<Reservation>{
  signal?.throwIfAborted()
  const writer=await import('./reserveDelivery.ts')
  return writer.reserveDelivery(reservationStore,article,targets,another,signal,beforeReserve)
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
    current.contentReviewed===expected.contentReviewed&&JSON.stringify(current.integrity)===JSON.stringify(expected.integrity)&&
    current.excerptMismatch===expected.excerptMismatch&&current.verificationWarning===expected.verificationWarning&&current.editorError===expected.editorError
  return current?.state==='sending'&&current.attempt===expected.attempt&&!!current.preparing===!!expected.preparing
}

// An editor-open callback may have changed the status while the author
// reviewed an excerpt or Yuque confirmed catalog placement. Apply just that
// one decision to the same identified draft, preserving all other evidence.
function concurrentDecision(platform:Target,current:DeliveryResult|undefined,next:DeliveryResult|undefined,expected?:ExpectedResult){
  if(current?.state!=='created'||next?.state!=='created'||!expected||typeof expected!=='object'||expected.state!=='created'||
    !(current.url||current.mediaId)||current.url!==expected.url||current.mediaId!==expected.mediaId)return
  // Author decisions are independent of opening the editor or marking
  // the excerpt. A different receipt or changed evidence needs a new review.
  if(current.contentReviewed===expected.contentReviewed&&next.contentReviewed!==expected.contentReviewed&&
    current.verificationWarning===expected.verificationWarning&&JSON.stringify(current.integrity)===JSON.stringify(expected.integrity)&&
    matchesResult(next,{...expected,contentReviewed:next.contentReviewed})){
    const merged={...current}
    if(next.contentReviewed)merged.contentReviewed=true
    else delete merged.contentReviewed
    return merged
  }
  if(expected.excerptMismatch===true&&current.excerptMismatch!==false&&matchesResult(next,{...expected,excerptMismatch:false}))
    return {...current,excerptMismatch:false}
  if(platform==='yuque'&&!expected.cataloged&&!current.cataloged&&matchesResult(next,{...expected,cataloged:true}))
    return {...current,cataloged:true}
}

// A confirmed retry can spend time rendering and reading attachments after
// its first status check. Until the new handoff commits, an original sender
// or its passive observer may still provide proof of the first save.
function acceptsLateLink(current:DeliveryResult|undefined,expected?:ExpectedResult){
  if(!expected||typeof expected!=='object')return false
  if(current?.state!=='sending'&&current?.state!=='error')return false
  if(!current.receiptAttempt)return false
  const action=current.state==='sending'?current.preparing:current.resume
  const retry=!!(action&&'confirmedNoDraft' in action&&action.confirmedNoDraft)
  if(!retry&&!(current.state==='error'&&current.reason==='receipt'))return false
  if(expected.state==='sending')return !expected.preparing&&expected.attempt===current.receiptAttempt
  return retry&&expected.state==='error'&&expected.receiptAttempt===current.receiptAttempt
}

export async function saveTaskResult(task:LocalTask|TaskSummary,platform:Target,expected?:ExpectedResult,beforeSaveAttempt?:string){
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
        const lateLink=displayResult?.state==='created'&&acceptsLateLink(current,expected)
        const matches=matchesResult(current,expected)
        const decision=!matches&&get.result.created===task.created&&get.result.snapshot===task.snapshot&&
          concurrentDecision(platform,current,displayResult,expected)
        if((!lateLink&&!matches&&!decision)||get.result.cancelledAt||current?.state==='cancelled'||
           (current?.state==='created'&&displayResult?.state!=='created')){
          displayResult=current
          return
        }
        if(decision)displayResult=decision
        // Preserve only a numeric lookup hint across the handoff and any
        // detached error. Never promote it to a confirmed receipt.
        if(platform==='baijiahao'&&current?.state==='sending'&&
          (displayResult?.state==='error'||displayResult?.state==='sending'&&!displayResult.preparing)&&
          !requiresDraftId(displayResult)){
          const hint=current.preparing?.mode==='verify'?current.preparing.candidateId:current.candidateId
          if(!displayResult.candidateId&&hint&&/^[1-9]\d{0,24}$/.test(hint))displayResult={...displayResult,candidateId:hint}
        }
        // A failed readback (including a login redirect) says nothing about
        // the original save. Preserve that uncertainty across tabs and reloads.
        // A disconnected verification is classified as resumable, not as
        // an uncertain write. Earlier versions kept only its action, so
        // reconstruct the read-only guard even when checkFirst is absent.
        const checkFirst=current?.state==='error'?uncertainSave(platform,current)||current.resume?.mode==='verify':
          current?.state==='sending'&&(current.checkFirst||current.preparing?.mode==='verify')
        if(displayResult?.state==='sending'&&(
          displayResult.preparing?.mode==='verify'&&(checkFirst||current?.state==='sending'&&!current.preparing)||
          !displayResult.preparing&&current?.state==='sending'&&checkFirst)){
          displayResult={...displayResult,checkFirst:true}
        }
        // A transport timeout may precede a conclusive pre-save failure.
        // The worker must identify this same attempt. A previous check,
        // a known draft or plain error text alone can never authorize retry.
        const stoppedBeforeSave=beforeSaveAttempt&&Object.hasOwn(techSites,platform)&&
          current?.state==='error'&&current.reason==='receipt'&&current.receiptAttempt===beforeSaveAttempt&&
          !requiresDraftId(current)&&!current.checkFirst&&!current.resume
        if(displayResult?.state==='error'&&checkFirst&&!stoppedBeforeSave&&!displayResult.resume&&!requiresDraftId(displayResult)&&
           !displayResult.candidateId&&!uncertainSave(platform,displayResult)){
          displayResult={...displayResult,checkFirst:true}
        }
        // Readback can reconstruct Markdown from the immutable article. Pin
        // the table format at handoff, merging concurrent targets atomically.
        const next={...get.result,[platform]:displayResult}
        // Record the displaced failure only after winning the attempt.
        // Merge against the persisted row so parallel targets cannot erase it.
        if(current?.state==='error'&&(displayResult?.state==='sending'||displayResult?.state==='created'||displayResult?.state==='waitingEditor'))
          next.lastProblem={...next.lastProblem,[platform]:summarizeFailure(current)}
        if(displayResult?.state==='sending'&&!displayResult.preparing&&task.pipeTables?.[platform])
          next.pipeTables={...next.pipeTables,[platform]:true}
        if(platform==='notion'&&displayResult?.state==='sending'&&!displayResult.preparing&&task.notionOutline)
          next.notionOutline=true
        applied=true
        trackDesktopCommit(tx,next)
        store.put(next)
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
  return /^(?:请连接 Notion|请(?:先|重新)?(?:在当前浏览器)?登录|尚未登录|未登[录陆]|会话(?:已)?过期)|(?:请重新登录|请先登[录陆]|登录(?:已)?失效|未登[录陆])|(?:not logged in|login required|HTTP 401\b)/i.test(message)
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
  return result?.state==='error' && (result.reason==='extension'||/请安装或更新 LinkGo 浏览器扩展|请在(?:工作台|文章编辑器)所在浏览器加载 LinkGo|WECHAT_APP_(ID|SECRET)/i.test(result.message))
}

// Only these categories and bounded counts belong in a recovered task.
// Keep article text, account information and platform replies out of history.
const stages=['扩展连接','账号登录','手机号绑定','本地写入','内容校验','图片处理','编辑器加载','访问受限','等待回执','分发'] as const
const detailRules=[
  ['本机图片读取中断',/本机图片读取中断/],
  ['本机图片缺失或损坏',/本机图片缺失或已损坏/],
  ['本机图片访问受限',/无法访问本机图片/],
  ['本机原图读取失败',/本机原图读取失败/],
  ['原图读取中断',/原图读取中断/],
  ['超时',/超时|timed? ?out/i],
  ['网络异常',/网络|failed to fetch|networkerror/i],
  ['图片地址重复',/图片.*(?:地址|链接)重复|配图均?指向同一地址/],
  ['图片状态未稳定',/图片状态未稳定/],
  ['写作页已变化',/写作页已变化/],
  ['临时预览',/仍为临时预览/],
  ['传输不完整',/(?:原图|图片)未传输完整/],
  ['图片链接失效',/(?:图片|配图)(?:链接|地址)(?:已过期|即将失效|无效或已过期)/],
  ['图片未加载',/图片未加载|配图尚未载入|图片解码未完成/],
  ['图片未插入',/编辑器未插入上传的图片/],
  ['原图响应异常',/原图地址未返回图片/],
  ['图片服务限流',/图片服务请求受限|图片上传限流/]
] as const
type FailureSummary={
  stage:typeof stages[number],detail?:typeof detailRules[number][0],http?:number,image?:number,total?:number
}
export function summarizeFailure(result:Failure):FailureSummary{
  const message=result.message
  const kind=failureKind(message)
  const stage=extensionIssue(result)?'扩展连接':kind==='login'?'账号登录':kind==='phone'?'手机号绑定':
    /仓库|磁盘/.test(message)?'本地写入':/图片|原图|配图|封面/.test(message)?'图片处理':
    /表格|标题|内容块|正文|公式|图注|代码块/.test(message)?'内容校验':kind==='editor'?'编辑器加载':
    kind==='denied'?'访问受限':awaitingReceipt(result)?'等待回执':'分发'
  const detail=detailRules.find(([,pattern])=>pattern.test(message))?.[0]
  const http=/\bHTTP (4\d\d|5\d\d)\b/.exec(message)
  const position=/第\s*(\d{1,5})(?:\s*\/\s*(\d{1,5}))?\s*张(?:本机图片|图片|配图)/.exec(message)
  const summary:FailureSummary={stage}
  if(detail)summary.detail=detail
  if(http)summary.http=Number(http[1])
  if(position&&Number(position[1])>0){
    const image=Number(position[1])
    if(position[2]===undefined)summary.image=image
    else if(image<=Number(position[2]))return {...summary,image,total:Number(position[2])}
  }
  return summary
}

export function failureLabels(summary?:FailureSummary){
  // Revalidate stored values before displaying or copying a report.
  if(!summary||!stages.includes(summary.stage))return []
  const {stage,detail,http,image,total}=summary
  const labels:string[]=[stage]
  if(http&&Number.isInteger(http)&&http>=400&&http<=599)labels.push('HTTP '+http)
  if(detail&&detailRules.some(([label])=>label===detail))labels.push(detail)
  if(image&&Number.isInteger(image)&&image>0&&image<=99999){
    if(total===undefined)labels.push('图片 '+image)
    else if(Number.isInteger(total)&&image<=total&&total<=99999)labels.push('图片 '+image+'/'+total)
  }
  return labels
}

// These writers fail in the image upload phase, before their first save.
// A timeout in any other phase is not proof that a remote write failed.
export function uploadBeforeSave(platform:Target,message:string){
  if(platform==='cnblogs'||platform==='modelscope'||platform==='aistudio'){
    const name=targets[platform].name
    return message===name+preparationInterrupted||message.startsWith(name)&&
      /^(?:第 \d+\/\d+ 张图片上传失败。|图片上传失败（[^（）]{1,120}）。)/.test(message.slice(name.length).trimStart())
  }
  return platform==='juejin'?/^掘金第 \d+\/\d+ 张图片：未分配图片上传地址/.test(message):
    platform==='tencent'&&/^腾讯云第 \d+\/\d+ 张图片(?:上传失败：|链接已过期)/.test(message)
}
export function uncertainSave(platform:Target,result?:DeliveryResult){
  if(result?.state!=='error'||result.resume||platform==='obsidian')return false
  if(result.checkFirst||awaitingReceipt(result))return true
  if(result.notSubmitted||extensionIssue(result))return false
  // Older InfoQ retries reopened the task's partial draft in new-write mode.
  if(platform==='infoq'&&result.message==='编辑页已有其他内容，已停止写入')return true
  if(browserErrorPage(result.message))return true
  const kind=failureKind(result.message)
  if(kind==='unconfirmed')return true
  if(kind!=='other'||uploadBeforeSave(platform,result.message))return false
  return /signal timed out|timed? ?out|failed to fetch|^load failed$|network(?:error| request failed)|HTTP (?:408|50[0234])\b|网络(?:错误|中断|超时)|请求超时|保存超时|连接中断/i.test(result.message)
}

export function canVerifyResult(platform:Target,result?:DeliveryResult){
  if(result?.state==='created')return platform==='baijiahao'&&!!result.verificationWarning
  if(result?.state!=='error'||result.notSubmitted||result.resume||extensionIssue(result))return false
  if(requiresDraftId(result)||result.checkFirst)return !needsLogin(result.message)
  return uncertainSave(platform,result)
}

export function historyAction(platform:Target,result?:DeliveryResult){
  if(result?.state==='sending'&&result.preparing||result?.state==='error'&&result.resume)return 'resume'
  if(canVerifyResult(platform,result))return 'verify'
  if(result?.state==='created'&&result.editorError&&needsLogin(result.editorError))return 'login'
  if(result?.state==='error'&&!extensionIssue(result)&&failureKind(result.message)==='login')return 'login'
  return undefined
}

// A confirmed save can still need a correction in that same draft.
// Missing evidence alone should never make every old task actionable.
export function contentDifferences(result?:DeliveryResult,platform?:Target){
  const issues:string[]=[]
  if(result?.state!=='created'||result.verificationWarning||!result.integrity)return issues
  const id=platform??result.integrity.platform
  if(!isTarget(id))return issues
  const proof=readIntegrity(result.integrity,id)
  if(proof?.headings==='changed')issues.push('小标题')
  if(proof?.wordSpacing==='changed')issues.push('正文空格')
  if(proof?.listNumbering==='changed')issues.push('列表编号')
  if(proof?.imagePositions==='changed'||proof?.picturePlan&&/[pt]/.test(proof.picturePlan))issues.push('配图')
  if(proof?.links==='changed')issues.push('链接')
  if(proof?.tables==='changed')issues.push('表格')
  if(proof?.code==='changed')issues.push('代码')
  return issues
}

export function needsAttention(result?:DeliveryResult){
  return result?.state==='error'||result?.state==='waitingEditor'||
    (result?.state==='created'&&!!(result.editorError||result.verificationWarning||result.excerptMismatch||
      !result.contentReviewed&&contentDifferences(result).length))
}

export function confirmedDraft(result?:DeliveryResult){
  return result?.state==='created'&&!needsAttention(result)
}

export function relayLabel(task:LocalTask|TaskSummary,id:Target,tick?:DeliveryProgress){
  const state=task[id]
  if(task.cancelledAt||state?.state==='cancelled')return '已取消'
  if(state?.state==='sending')return tick?tick.percent+'%':'处理中'
  const action=historyAction(id,state)
  if(action==='login')return '需登录'
  if(action==='verify'||needsAttention(state))return '待核对'
  return state?.state==='created'?'已建稿':'需处理'
}

// Multiple windows can publish progress for one note. Assign the sequence
// number under the same write lock that accepted the platform result, and
// notify only after commit, even if the details view has already closed.
function trackDesktopCommit(tx:IDBTransaction,task:TaskSummary){
  const note=task.obsidianNote
  if(!note)return
  task.obsidianRevision=(task.obsidianRevision??0)+1
  tx.addEventListener('complete',()=>reportDesktopProgress(task,note))
}

export function reportDesktopProgress(task:LocalTask|TaskSummary,note:string,running?:Partial<Record<Target,DeliveryProgress>>){
  if(globalThis.location?.hostname!=='127.0.0.1')return
  // The local inbox is optional. Relay only display labels, never article
  // data, editor URLs, platform error messages or destination settings.
  try{
    const rows=task.article.targets.filter(isTarget).map(id=>({id,label:relayLabel(task,id,running?.[id])}))
    void fetch('/_linkgo/obsidian',{method:'POST',redirect:'error',keepalive:!running,
      headers:{'X-LinkGo-Obsidian':'progress','X-LinkGo-Note':note},
      body:JSON.stringify({id:task.id,created:task.created,revision:task.obsidianRevision,rows})
    }).catch(()=>{})
  }catch{/* The persisted task remains the source of truth. */}
}

export type HistoryFilter={query?:string,target?:string,status?:string,page?:number,notionPage?:string,obsidianNote?:string}
// Use the same platform scope for the query, badges and progress label.
export function historyTargets(task:TaskSummary,target:string,status:string){
  const ids=(target==='all'?task.article.targets:[target]) as Target[]
  if(status==='attention')return ids.filter(id=>needsAttention(task[id]))
  return status==='verify'||status==='login'||status==='resume'
    ?ids.filter(id=>historyAction(id,task[id])===status):ids
}

export function historyMatcher({query='',target='all',status='all',notionPage,obsidianNote}:HistoryFilter){
  const needle=query.trim().normalize('NFKC').toLowerCase()
  if(!obsidianNote&&!notionPage&&!needle&&target==='all'&&status==='all')return
  return (task:TaskSummary)=>{
    if(obsidianNote&&task.obsidianNote!==obsidianNote)return false
    if(notionPage&&task.notionPage!==notionPage)return false
    if(needle&&![task.article.title,...task.alternateTitles??[]].some(title=>title.normalize('NFKC').toLowerCase().includes(needle)))return false
    if(target!=='all'&&!task.article.targets.includes(target))return false
    if(status==='all')return true
    if(task.cancelledAt)return status==='cancelled'
    // A successful destination must not match a failure on a different one.
    const ids=historyTargets(task,target,status)
    if(status==='verify'||status==='login'||status==='resume'||status==='attention')return ids.length>0
    const results=ids.map(id=>task[id])
    if(status==='cancelled')return results.some(result=>result?.state==='cancelled')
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

function fullTask(row:TaskSummary,article:TaskArticle):LocalTask{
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
        trackDesktopCommit(tx,updated)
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
