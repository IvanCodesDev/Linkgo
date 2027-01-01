import {techSites} from '../../extension/techSites.mjs'
import {baijiahaoEditor,draftLink,tracksDraftId} from '../../extension/draftLinks.mjs'
import {readIntegrity} from '../../extension/deliveryIntegrity.mjs'
import {usesNativeCover} from './deliveryFormats'
import {checkedObsidianLink} from './obsidianLink'
import {checkedDocumentLink} from '../../extension/documentLinks.mjs'
import {columnId,columnLink} from '../../extension/columnLinks.mjs'
import {sendExtensionMessage,type Reply} from './extensionClient'
import {progressDeadline,type DeliveryProgress} from './deliveryProgress'
import {awaitingReceipt,receiptMessages,requiresDraftId,saveTaskResult,type DeliveryResult,type Target,type LocalTask,type TaskSummary} from './tasks'

const {missingResult,lostConnection,stalled,invalidStatus}=receiptMessages

// During the handoff to a newly loaded 51CTO tab, a known attempt can
// briefly be missing from storage. Both views must allow the same gap.
export const receiptMissLimit=(platform:Target,attempt?:string)=>platform==='51cto'&&attempt?7:3

export class PendingReceipt extends Error {
  lastProgress?:DeliveryProgress
  constructor(message:string,lastProgress?:DeliveryProgress){
    super(message)
    this.lastProgress=lastProgress
  }
}

// A slow draft write must never be repeated just because the workbench
// stopped receiving progress.
export async function readJobStatus(taskId:string,platform:Target,signal?:AbortSignal,attempt?:string){
  signal?.throwIfAborted()
  const message={type:platform==='wechat'?'wechatStatus':'deliveryStatus',taskId,platform}
  const status:Reply & {attempt?:string}=await sendExtensionMessage(message,'暂时无法读取任务回执',
    {signal,timeoutMs:8000,timeoutMessage:'读取任务回执超时'})
  signal?.throwIfAborted()
  // A mixed reply would otherwise be treated differently by the live
  // sender, a reopened task and a manual check.
  if(status.attempt!==undefined&&(typeof status.attempt!=='string'||!/^[\w-]{1,80}$/.test(status.attempt))||
    Number(!!status.progress)+Number(!!status.result)+Number(status.unknown===true)!==1||
    status.unknown!==undefined&&typeof status.unknown!=='boolean')throw new PendingReceipt(invalidStatus)
  // Another tab can see our IndexedDB handoff before the extension receives
  // it. Only a real draft link for this same snapshot survives a retry.
  if(attempt&&status.attempt&&status.attempt!==attempt&&
    (status.progress||status.result?.error||status.result?.waitForEditor))throw new PendingReceipt(missingResult)
  if(status.result){
    const result=status.result
    if(result.waitForEditor!==undefined&&(typeof result.waitForEditor!=='boolean'||result.waitForEditor&&platform!=='51cto')||
      result.lookupOnly!==undefined&&(typeof result.lookupOnly!=='boolean'||!result.waitForEditor)||
      result.error!==undefined&&(typeof result.error!=='string'||!result.error.trim())||
      result.beforeSaveAttempt!==undefined&&(!Object.hasOwn(techSites,platform)||!result.error||
        !status.attempt||result.beforeSaveAttempt!==status.attempt||result.hasDraftId||result.candidateId)||
      result.hasDraftId!==undefined&&(result.hasDraftId!==true||!result.error||!tracksDraftId(platform))||
      result.canCheckZhihu!==undefined&&(platform!=='zhihu'||typeof result.canCheckZhihu!=='boolean'||!result.error)||
      result.canResumeYuque!==undefined&&(platform!=='yuque'||result.canResumeYuque!==true||!result.hasDraftId)||
      result.candidateId!==undefined&&(platform!=='baijiahao'||!result.error||result.hasDraftId||!baijiahaoEditor(result.candidateId))||
      (result.error||result.waitForEditor)&&(result.url||result.mediaId)||
      result.excerptMismatch!==undefined&&(result.excerptMismatch!==true||!(result.url||result.mediaId))||
      result.coverPlacement!==undefined&&!['native','firstImage'].includes(result.coverPlacement)||
      result.verificationWarning!==undefined&&typeof result.verificationWarning!=='string')throw new PendingReceipt(invalidStatus)
    if(!result.error&&!result.waitForEditor){
      try{savedDraft(result,platform,taskId)}catch{throw new PendingReceipt(invalidStatus)}
    }
  }
  if(!status.result&&!status.unknown){
    const tick=status.progress
    if(!tick||!Number.isFinite(tick.percent)||tick.percent<0||tick.percent>100||typeof tick.label!=='string'){
      throw new PendingReceipt(invalidStatus)
    }
  }
  return status
}

export function fallbackCover(platform:Target){
  return usesNativeCover(platform)?'native':'firstImage'
}

export function savedDraft(reply:Reply,platform:Target,taskId:string):Extract<DeliveryResult,{state:'created'}>{
  const result=savedLink(reply,platform,taskId)
  // A malformed or older optional report must never invalidate a saved ID.
  const integrity=readIntegrity(reply.integrity,platform)
  if(integrity&&!result.verificationWarning)result.integrity=integrity
  return result
}

function savedLink(reply:Reply,platform:Target,taskId:string):Extract<DeliveryResult,{state:'created'}>{
  const intro=reply.excerptMismatch===true?{excerptMismatch:true}:{}
  if(platform==='douyin'||platform==='x'||platform==='wechat'||platform==='xiaohongshu'){
    const id=reply.mediaId
    // Local creator receipts are keys into this task's private editor state.
    // Older Xiaohongshu receipts used the platform ID directly.
    if(typeof id!=='string'||!id.trim()||id.length>160||
      platform==='wechat'&&!/^[1-9]\d*$/.test(id)||
      (platform==='douyin'||platform==='x')&&id!==platform+'-'+taskId||
      platform==='xiaohongshu'&&id.startsWith('local-')&&id!=='local-'+taskId){
      throw new Error('未收到草稿编号，请核对平台草稿箱')
    }
    return {state:'created',mediaId:id,...intro}
  }
  if(reply.url){
    if(platform==='obsidian')return {state:'created',url:checkedObsidianLink(reply.url)}
    if(platform==='dingtalk'||platform==='tencentdocs'||platform==='yuque'||platform==='feishu'||platform==='notion')return {state:'created',url:checkedDocumentLink(platform,reply.url),...(platform==='yuque'&&reply.cataloged===true?{cataloged:true}:{})}
    if(platform==='weibo'||platform==='bilibili'){
      return {state:'created',url:columnLink(platform,columnId(platform,reply.url)),...intro}
    }
    const {url}=draftLink(platform,reply.url)
    return {state:'created',url,...intro,...(platform==='baijiahao'?{verificationWarning:reply.verificationWarning}:{})}
  }
  throw new Error('未收到草稿编号，请核对平台草稿箱')
}

// Keep one reader per mounted task, platform and attempt. The first status
// check can race the extension's start acknowledgement. A single empty reply
// must never be treated as proof that the platform did not save the draft.
export function detachedReceiptReader(task:LocalTask|TaskSummary,platform:Target){
  const pending=task[platform]
  const stale=progressDeadline(platform)
  let misses=0
  let firstMiss=0
  let lastTick:DeliveryProgress|undefined
  let settled=false
  return async (signal?:AbortSignal)=>{
    if(settled||task.cancelledAt||(pending?.state!=='sending'&&pending?.state!=='error'))return
    if(pending.state==='sending'?pending.preparing:!awaitingReceipt(pending))return
    const waitForReceipt=async(message:string,tick?:DeliveryProgress):Promise<undefined>=>{
      signal?.throwIfAborted()
      if(pending.state!=='sending')return
      // This transition never grants a resend. Keep polling for a late link.
      const result:DeliveryResult={state:'error',reason:'receipt',message,receiptAttempt:pending.attempt,stalled:tick}
      if(requiresDraftId(pending))result.requireDraftId=true
      await saveTaskResult({...task,[platform]:result},platform,pending)
    }
    let status:Awaited<ReturnType<typeof readJobStatus>>
    try{
      status=await readJobStatus(task.id,platform,signal,pending.state==='sending'?pending.attempt:pending.receiptAttempt)
      if(status.unknown){
        if(pending.state==='error')return
        throw new PendingReceipt(missingResult)
      }
    }catch(error){
      signal?.throwIfAborted()
      if(pending.state==='sending'){
        if(!misses)firstMiss=Date.now()
        if(++misses>=3&&Date.now()-firstMiss>=10000){
          const message=error instanceof PendingReceipt||error instanceof Error&&error.message===invalidStatus
            ?error.message:lostConnection
          return waitForReceipt(message,lastTick)
        }
      }
      // Let the monitor retain the last tick and retry transient errors.
      throw error
    }
    misses=0
    if(status.result){
      // Focus can fire again after the commit but before the history view
      // has reread its page and detached this particular attempt.
      const saved=await saveDetachedResult(task,platform,pending,status.result,status.attempt)
      settled=saved?.state==='created'
      return
    }
    const tick=status.progress
    if(!tick)return
    lastTick=tick
    const last=pending.state==='error'?pending.stalled:undefined
    if(last&&last.percent===tick.percent&&last.label===tick.label)return
    if(stale(tick))return waitForReceipt(stalled,tick)
    return tick
  }
}

export function syncDetachedDelivery(task:LocalTask|TaskSummary,platform:Target,signal?:AbortSignal){
  return detachedReceiptReader(task,platform)(signal)
}

export async function saveDetachedResult(task:LocalTask|TaskSummary,platform:Target,
  pending:Extract<DeliveryResult,{state:'sending'|'error'}>,receipt:Reply,receiptAttempt?:string){
  let result:DeliveryResult
  if(platform==='51cto'&&receipt.waitForEditor){
    result={state:'waitingEditor',attempt:receiptAttempt??(pending.state==='sending'&&!pending.preparing?pending.attempt:pending.receiptAttempt),
      lookupOnly:receipt.lookupOnly,message:receipt.error||'等待写作页恢复'}
  }else if(receipt.error){
    if(pending.state==='error'&&pending.message===receipt.error&&!receipt.hasDraftId&&pending.candidateId===receipt.candidateId)return
    result={state:'error',message:receipt.error}
    if(platform==='yuque'&&receipt.canResumeYuque&&receipt.hasDraftId)result.canResumeYuque=true
    if(receipt.hasDraftId||requiresDraftId(pending))result.reason='draftId'
    else if(platform==='baijiahao'&&baijiahaoEditor(receipt.candidateId))result.candidateId=receipt.candidateId
  }else{
    result=savedDraft(receipt,platform,task.id)
    if(platform!=='baijiahao'&&('hasCover' in task?task.coverTargets?.includes(platform)??task.hasCover:task.article.variants?.[platform]?.cover??task.article.cover))result.coverPlacement=receipt.coverPlacement??fallbackCover(platform)
  }
  if(await saveTaskResult({...task,[platform]:result},platform,pending,receipt.beforeSaveAttempt))return result
}

export async function syncWaitingCto(task:LocalTask|TaskSummary,signal?:AbortSignal){
  const waiting=task['51cto']
  if(task.cancelledAt||waiting?.state!=='waitingEditor')return
  const read=()=>readJobStatus(task.id,'51cto',signal,waiting.attempt)
  let status=await read()
  for(let reads=1;waiting.attempt&&status.unknown&&reads<receiptMissLimit('51cto',waiting.attempt);reads++){
    await new Promise(resolve=>setTimeout(resolve,1000))
    signal?.throwIfAborted()
    status=await read()
  }
  if(status.progress)return status.progress
  if(status.result?.waitForEditor){
    // Upgrade old waiting rows once from the durable extension receipt.
    if(!waiting.attempt&&status.attempt){
      const updated={...waiting,attempt:status.attempt,lookupOnly:status.result.lookupOnly??waiting.lookupOnly}
      await saveTaskResult({...task,'51cto':updated},'51cto',waiting)
    }
    return
  }
  let result:DeliveryResult
  if(status.result?.url){
    result=savedDraft(status.result,'51cto',task.id)
    if('hasCover' in task?task.coverTargets?.includes('51cto')??task.hasCover:task.article.variants?.['51cto']?.cover??task.article.cover)result.coverPlacement='firstImage'
  }else if(status.result?.error)result={state:'error',message:status.result.error}
  else result={state:'error',reason:'receipt',receiptAttempt:waiting.attempt,message:missingResult}
  await saveTaskResult({...task,'51cto':result},'51cto',waiting)
}
