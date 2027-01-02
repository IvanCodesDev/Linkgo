import {forTarget} from './variants'
import {completeImageBlob} from '../../extension/imageMetadata.mjs'
import {canRestoreImage,ChangedImage,checkedLocalImage,filePath} from './articleFiles'
import {inlineRaster} from './embeddedPicture'
import {articleAnchorId} from './articleAnchors'
import {prepareDriveReadback} from './driveReadback'
import {documentAccess} from './documentAccess'
import {isTarget,targets} from './deliveryTargets'
import {bundledStudio,extensionId,isStudioPage,runtimeApi,sendExtensionMessage,type Reply} from './extensionClient'
import type {Draft} from './data'
import {fetchSourceImage,needsSourceReader} from './sourceArticle'
import {ImageDenied} from '../scripts/clipboardCdn.mjs'
import {pinOriginals} from './distributionImages'
import {readIntegrity} from '../../extension/deliveryIntegrity.mjs'
import {deliveryFormat} from './deliveryFormats'
import {usesBodyDigest,postImageLink} from '../../extension/draftLinks.mjs'
import {techSites} from '../../extension/techSites.mjs'
import {renderDraftBody} from './markdown'
import {prepareContent} from './deliveryContent'
import {missingImageMarkers} from './preflight'
import {GlyphsRequired} from './formulaGlyphs'
import {hasFormula} from './formulaSyntax'
import {progressDeadline,receiptMissLimit,reportProgress,type DeliveryProgress} from './deliveryProgress'
import {withDeliverySession} from './deliverySession'
import {PendingReceipt,readJobStatus,savedDraft,fallbackCover,saveDetachedResult,syncWaitingCto} from './deliveryReceipts'
import {articleExcerpt} from './articleExcerpt'
import {failureKind,extensionIssue,uploadBeforeSave,uncertainSave,awaitingReceipt,canVerifyResult,receiptMessages,baijiahaoReceipt,confirmedDraft,isUnsubmitted,preparingDelivery,requiresDraftId,resumableYuque,reserveDelivery,readTasks,saveTaskResult,type DeliveryOptions,type ExistingTarget,type DeliveryResult,type Target,type LocalTask} from './tasks'

export {detachedReceiptReader,syncDetachedDelivery,syncWaitingCto} from './deliveryReceipts'
export {awaitingReceipt,failureKind,needsLogin,extensionIssue} from './tasks'
const {missingStart,missingResult,lostConnection,stalled,invalidStatus,missingStored,missingWechat}=receiptMessages

const pngTargets=new Set<Target>(['cnblogs','modelscope','aistudio','dingtalk','tencentdocs','yuque','feishu','notion','weibo','bilibili','oschina','douyin','x','wechat','volcengine','huaweidev','googledev','microsoft','sohu','netease','primebot','tencent','csdn','toutiao','baijiahao','infoq','xiaohongshu'])
type ImageScale=0|1|2
const imageConcurrency=4
function imageScale(src:string,platform:Target,formula:boolean):ImageScale{
  if(!/^data:image\/svg\+xml[;,]/i.test(src)||!formula&&!pngTargets.has(platform))return 0
  return formula&&platform!=='douyin'&&platform!=='x'?1:2
}

async function imageSource(src:string,scale:ImageScale){
  const raster=inlineRaster(src)
  if(raster)return 'data:'+raster.type+';base64,'+raster.payload
  if(scale){
    const {imageFile}=await import('./sendWechat')
    const blob=await imageFile(src,scale)
    if(typeof blob!=='string')return readImage(blob)
  }
  const url=new URL(src,location.href)
  if(needsSourceReader(url)){
    // The source reader owns its retry budget and deadline. Never start a
    // second pair of reads in taskImages or expose a signed URL in an error.
    const file=await fetchSourceImage(url.href,AbortSignal.timeout(22000),true).catch(error=>{
      if(error?.name==='TimeoutError')throw new Error('原图读取超时，请稍后重试')
      if(error instanceof TypeError)throw new Error('原图读取中断，请稍后重试')
      throw error
    })
    return readImage(file)
  }
  if(url.origin!==location.origin)return url.href
  const signal=AbortSignal.timeout(22000)
  const response=await fetch(url,{signal,redirect:'error'})
  // A cached preview can outlive the original bytes. Check the exact Blob
  // handed to the writer once per task, including shared covers.
  const path=filePath(src)
  const blob=path?await checkedLocalImage(response,path,signal):await completeImageBlob(response)
  if(!blob.type.startsWith('image/')||!blob.size)throw new Error('稿件包含无法读取的图片')
  // The worker validates the same key and bytes. Keep the verified Blob
  // available for Word export without eagerly building a Base64 copy here.
  if(!scale&&path&&canRestoreImage(path)&&blob.size<=24*1024*1024&&
    /^image\/(?:png|jpeg|webp|gif|avif|bmp)$/.test(blob.type))return {path,blob}
  return readImage(blob)
}
// Share only byte-identical outputs within one immutable task. Keep original
// SVGs, natural-size formulas and double-size PNGs in separate caches.
export function taskImages(read=imageSource,originals?:ReadonlyMap<string,Blob>,saved?:ReadonlyMap<string,string>){
  const variants=Array.from({length:3},()=>new Map<string,ReturnType<typeof imageSource>>())
  const encoded=new WeakMap<Blob,Promise<string>>()
  // One limit for the whole task, including platform-specific SVG canvases.
  const waiting:Array<()=>void>=[]
  let active=0
  async function limited<T>(work:()=>Promise<T>){
    if(active===imageConcurrency)await new Promise<void>(resume=>waiting.push(resume))
    else active++
    try{return await work()}
    finally{
      const next=waiting.shift()
      if(next)next()
      else active--
    }
  }
  function prepare(src:string,scale:ImageScale){
    return limited(async()=>{
      // Only retry a read, before the extension receives the article. Keep
      // the same queue slot and promise for all platforms sharing the image.
      const original=!scale&&originals?.get(src)
      if(original)return await readImage(original)
      try{return await read(src,scale)}
      catch(error){
        if(scale||!(error instanceof Error)||error instanceof ChangedImage||
          !(error.name==='TimeoutError'||/^(?:Failed to fetch|NetworkError|network request failed|signal timed out)$/i.test(error.message)))throw error
        await new Promise(resolve=>setTimeout(resolve,400))
        return await read(src,scale)
      }
    })
  }
  async function cached(src:string,scale:ImageScale,compact=false){
    const files=variants[scale]
    // Only the built-in reader returns the same bytes for all fragments
    // of a local file. Preserve the original references in the manuscript.
    const key=read===imageSource&&!scale?filePath(src)??src:src
    let pending=files.get(key)
    if(!pending){
      pending=prepare(src,scale).catch(error=>{
        files.delete(key)
        throw error
      })
      files.set(key,pending)
    }
    const result=await pending
    if(typeof result==='string')return result
    if(compact)return result.path
    let data=encoded.get(result.blob)
    if(!data){
      data=limited(()=>readImage(result.blob)).catch(error=>{
        encoded.delete(result.blob)
        throw error
      })
      encoded.set(result.blob,data)
    }
    return data
  }
  return async (src:string,platform:Target,formula:boolean,compact=false)=>{
    const scale=imageScale(src,platform,formula)
    const pinned=saved?.get(src)
    if(compact&&pinned&&canRestoreImage(pinned)&&!scale)return pinned
    const path=originals?.has(src)?undefined:pinned
    const source=await cached(path??src,scale,compact)
    // Local image URLs are content hashes without an extension. The real
    // MIME type is known only after reading the file. Release the original
    // read slot before queueing a conversion, even with four SVGs in flight.
    if(!scale&&source!==src){
      const actual=imageScale(source,platform,formula)
      if(actual)return cached(source,actual)
    }
    return source
  }
}

// Claim work incrementally. If a target fails, stop scheduling its remaining
// images without cancelling shared reads still needed by other destinations.
async function preparePictures<T>(markers:Map<string,string>,prepare:(entry:[string,string])=>Promise<T>){
  const entries=markers.entries()
  const results:T[]=[]
  let index=0,stopped=false
  async function consume(){
    while(!stopped){
      const entry=entries.next()
      if(entry.done)return
      const position=index++
      try{results[position]=await prepare(entry.value)}
      catch(error){stopped=true;throw error}
    }
  }
  await Promise.all(Array.from({length:Math.min(markers.size,imageConcurrency)},consume))
  return results
}
function readImage(blob:Blob){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(String(reader.result))
    reader.onerror=()=>reject(reader.error)
    reader.onabort=()=>reject(new DOMException('图片读取已取消','AbortError'))
    reader.readAsDataURL(blob)
  })
}

type ExtensionStatus={state:'connected',loginChecks?:string[],version?:string,articleExcerpt:boolean,infoqReadback:boolean,redReadback:boolean,infoqImageRepair?:boolean,infoqPartialImages?:boolean,infoqHeadingOnly?:boolean,socialRepair:boolean,xBlankDraft?:boolean,yuqueResume?:boolean,notionOutline?:boolean,baijiahaoHint:boolean,baijiahaoReadback:boolean,platforms:string[],cachedPictures?:boolean,deliveryJobs:boolean,zhihuCover:boolean,quietDelivery:boolean,backgroundDelivery:boolean,progressStream:boolean,wechatJobs:boolean,wechatEditor:boolean,wechatPageSave:boolean}|{state:'unreachable'}|{state:'wrongPage'}
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
async function readReceipt(taskId:string,platform:Target,onProgress:(value:DeliveryProgress)=>void,attempt?:string):Promise<Reply|null>{
  let interruptions=0,started=0
  let last:DeliveryProgress|undefined
  const stale=progressDeadline(platform)
  const missLimit=receiptMissLimit(platform,attempt)
  // Give quick misses the entire handoff window. After three full
  // eight-second timeouts return control and continue passive checks.
  const exhausted=()=>++interruptions>=missLimit||interruptions>=3&&Date.now()-started>=24000
  for(;;){
    if(!interruptions)started=Date.now()
    let status:Reply
    try{
      status=await readJobStatus(taskId,platform,undefined,attempt)
    }catch(error){
      if(exhausted())throw new PendingReceipt(error instanceof PendingReceipt?error.message:lostConnection,last)
      await pause(1000)
      continue
    }
    if(status.result)return status.result
    // On handoff the worker may briefly have no visible record. Only poll
    // status, and share the retry limit with transport errors so alternating
    // failures cannot keep the controls locked. Manual checks stay immediate.
    if(status.unknown){
      if(!attempt||exhausted()){
        // An observed progress tick proves the worker accepted this attempt.
        // A lost status must not turn an earlier start error into a fresh send.
        if(last)throw new PendingReceipt(missingResult,last)
        return null
      }
      await pause(1000)
      continue
    }
    interruptions=0
    if(!status.progress)throw new PendingReceipt(invalidStatus,last)
    last=status.progress
    // Never re-submit on timeout. A later Check can still read the result.
    if(stale(status.progress))throw new PendingReceipt(stalled,status.progress)
    onProgress(status.progress)
    await pause(750)
  }
}
async function sendJob(message:{taskId:string,platform:Target,attempt?:string,confirmedNoDraft:boolean},onProgress:(value:DeliveryProgress)=>void){
  let startError:unknown
  const {taskId,platform}=message
  // The worker may accept a job even when its acknowledgement is lost.
  // After the deadline only query its receipt, never post the body again.
  try{
    await sendExtensionMessage({...message,type:platform==='wechat'?'wechatStart':'deliveryStart'},missingStart,
      {timeoutMs:10000,timeoutMessage:missingStart})
  }catch(error){startError=error}
  const result=await readReceipt(taskId,platform,onProgress,message.attempt)
  if(!result){
    if(startError instanceof Error&&startError.message!==missingStart)throw startError
    throw new PendingReceipt(startError?missingStart:missingResult)
  }
  if(result.error&&!result.waitForEditor&&!result.hasDraftId&&!result.candidateId)throw new Error(result.error)
  return result
}
export async function stopWaitingCto(task:LocalTask){
  const waiting=task['51cto']
  if(task.cancelledAt||waiting?.state!=='waitingEditor')return
  await sendExtensionMessage({type:'ctoCancelWait',platform:'51cto',taskId:task.id,attempt:waiting.attempt,lookupOnly:!!waiting.lookupOnly},'无法停止等待，请检查扩展连接',
    {timeoutMs:15000,timeoutMessage:'未收到停止等待的确认，请先核对任务状态'})
  await syncWaitingCto(task)
}
function expectedReceipt(previous?:DeliveryResult){
  return previous?.state==='cancelled'?previous.state:previous??null
}
type CreatedDraft=Extract<DeliveryResult,{state:'created'}>
function keepExcerptReview(recovered:CreatedDraft,previous:CreatedDraft){
  // A cached delivery receipt predates any editor readback, including
  // a later match that removed the warning without a manual acknowledgement.
  if(previous.integrity&&!recovered.verificationWarning)
    recovered.integrity={...recovered.integrity,...previous.integrity}
  if(previous.contentReviewed&&!recovered.verificationWarning&&JSON.stringify(recovered.integrity)===JSON.stringify(previous.integrity))
    recovered.contentReviewed=true
  if(previous.excerptMismatch===undefined)delete recovered.excerptMismatch
  else recovered.excerptMismatch=previous.excerptMismatch
}
// A detached job already has a passive monitor. A manual check should not
// hold its action buttons for another full upload timeout.
async function checkReceipt(task:LocalTask,platform:Target){
  const previous=task[platform]
  if(previous?.state==='sending'||awaitingReceipt(previous)){
    // XHS keeps a separate task-bound document receipt. A retry refused by
    // the worker has no new attempt. On an explicit check of a stopped job,
    // read the current task status, then verify the saved document only.
    const attempt=previous?.state==='sending'?previous.attempt:
      previous?.state==='error'&&platform!=='xiaohongshu'?previous.receiptAttempt:undefined
    const status=await readJobStatus(task.id,platform,undefined,attempt)
    if(status.progress)throw new Error('平台仍在处理，文章编辑器会继续核对结果')
    return status.result??null
  }
  return readReceipt(task.id,platform,value=>reportProgress(task.id,platform,value))
}

export async function recoverWechatTask(task:LocalTask){
  const previous=task.wechat
  if(task.cancelledAt||previous?.state==='cancelled'||previous?.state==='sending'&&previous.preparing)return
  const expected=expectedReceipt(previous)
  const extension=await checkExtension()
  if(extension.state==='wrongPage')throw new Error('请在独立标签页打开本机 5176 端口的文章编辑器')
  if(extension.state==='unreachable')throw new Error('文章编辑器尚未连上扩展，请刷新当前标签页后重试')
  if(!extension.wechatJobs||!extension.wechatEditor)throw new Error('当前加载的扩展不支持公众号回执和编辑页，请加载最新版 LinkGo 扩展')
  try{
    const reply=await checkReceipt(task,'wechat')
    if(reply?.error){
      await saveTaskResult({...task,wechat:{state:'error',message:reply.error}},'wechat',expected)
      return
    }
    if(!reply?.mediaId){
      const message=missingWechat
      if(task.wechat?.state!=='sending')throw new Error(message)
      await saveTaskResult({...task,wechat:{state:'error',message,reason:'receipt',receiptAttempt:task.wechat.attempt}},'wechat',task.wechat)
      return
    }
    const saved=savedDraft(reply,'wechat',task.id)
    if(previous?.state==='created'){
      if(previous.mediaId!==saved.mediaId)throw new Error('公众号草稿编号已变化，已保留原编辑地址')
      keepExcerptReview(saved,previous)
    }
    if(forTarget(task.article,'wechat').cover)saved.coverPlacement='native'
    await saveTaskResult({...task,wechat:saved},'wechat',expected)
  }finally{reportProgress(task.id,'wechat')}
}
export function checkableTargets(task:LocalTask){
  if(task.cancelledAt)return []
  return [...new Set(task.article.targets.filter(isTarget))].filter(platform=>{
    return canVerifyResult(platform,task[platform])
  })
}

// Only consult stored receipts and read-only adapters. Never replay an
// interrupted write or invoke a repair as part of a group check.
export async function verifyPending(task:LocalTask,run:(target:Target,verify:()=>Promise<unknown>)=>Promise<unknown>,scope?:readonly Target[]){
  const checks=checkableTargets(task).filter(id=>!scope||scope.includes(id)).map(platform=>run(platform,()=>recoverDelivery(task,platform)))
  const results=await Promise.allSettled(checks)
  for(const result of results)if(result.status==='rejected')throw result.reason
}

export async function recoverDelivery(task:LocalTask,platform:Target,openOnly=false,candidateId?:string,waitForCandidate=false){
  const previous=task[platform]
  if(task.cancelledAt||previous?.state==='cancelled'||previous?.state==='sending'&&previous.preparing)return
  if(platform==='baijiahao'&&!openOnly&&(previous?.state==='error'||previous?.state==='sending')){
    candidateId??=previous.candidateId
  }
  if(platform==='wechat')return recoverWechatTask(task)
  const extension=await checkExtension()
  if(openOnly&&(extension.state!=='connected'||!extension.baijiahaoReadback))return
  if(extension.state!=='connected'||!extension.deliveryJobs)throw new Error('读取平台回执需要连接新版 LinkGo 扩展')
  if(candidateId&&!extension.baijiahaoHint)throw Error('请重新加载最新版 LinkGo 扩展后核对')
  try{
    const receipt=await checkReceipt(task,platform)
    if(!receipt&&platform==='zhihu'&&task.zhihu?.state==='error')throw new Error('当前没有可核对的知乎分发回执，已保留上次结果')
    if(platform==='zhihu'&&receipt?.error&&receipt.canCheckZhihu===false&&canVerifyResult(platform,previous))
      throw new Error('未找到这篇文章的知乎草稿地址，请在知乎草稿箱中核对正文和配图')
    if(usesBodyDigest(platform)&&requiresDraftId(previous)&&(!receipt||receipt.error&&!receipt.hasDraftId))
      throw new Error('扩展未找到原稿编号记录，请在原浏览器核对。已保留原稿状态')
    const verifyByDigest=usesBodyDigest(platform)&&receipt?.hasDraftId
    const verifyZhihu=platform==='zhihu'&&receipt?.canCheckZhihu===true
    if((verifyByDigest||verifyZhihu||['dingtalk','tencentdocs','sohu','netease','microsoft','yuque','feishu','notion','weibo','bilibili','oschina','douyin','x','juejin','xiaohongshu','infoq','tencent','51cto','volcengine','primebot','toutiao','baijiahao'].includes(platform))&&(!receipt||receipt.error||platform==='baijiahao'&&receipt.verificationWarning)&&task.article.targets.includes(platform)){
      const hint=candidateId??receipt?.candidateId
      return await deliver({...task},platform,{mode:'verify',openOnly,...(receipt?.hasDraftId?{requireDraftId:true}:
        hint!==undefined?{candidateId:hint,waitForCandidate}:{})})
    }
    // Preserve the original handoff ID when repeated checks return no link.
    if(!receipt&&awaitingReceipt(previous))throw new Error(missingStored)
    const result:DeliveryResult=!receipt?
      {state:'error',message:missingStored,reason:'receipt',receiptAttempt:previous?.state==='sending'?previous.attempt:undefined}:
      receipt.error?{state:'error',message:receipt.error}:savedDraft(receipt,platform,task.id)
    if(result.state==='created'&&previous?.state==='created'){
      if(previous.url!==result.url||previous.mediaId!==result.mediaId)throw new Error('草稿地址已变化，已保留原编辑地址')
      keepExcerptReview(result,previous)
    }
    if(platform!=='baijiahao'&&result.state==='created'&&forTarget(task.article,platform).cover)result.coverPlacement=receipt?.coverPlacement??
      (previous?.state==='created'?previous.coverPlacement:undefined)??fallbackCover(platform)
    await saveTaskResult({...task,[platform]:result},platform,expectedReceipt(previous),receipt?.beforeSaveAttempt)
  }finally{reportProgress(task.id,platform)}
}
function sendWithProgress(message:unknown,stream:boolean,onProgress:(progress:DeliveryProgress)=>void){
  const interrupted='未收到分发结果，请先核对平台草稿箱'
  const runtime=runtimeApi()
  if(!stream||!runtime?.connect)return sendExtensionMessage(message,interrupted)
  return new Promise<Reply>((resolve,reject)=>{
    const port=runtime.connect!(extensionId,{name:'linkgo-delivery'})
    port.onDisconnect.addListener(()=>{void runtime.lastError;reject(new Error(interrupted))})
    port.onMessage.addListener(({progress,result})=>{
      if(progress)onProgress(progress)
      if(result){
        if(result.error)reject(new Error(result.error))
        else resolve(result)
        port.disconnect()
      }
    })
    port.postMessage(message)
  })
}
let probing:Promise<ExtensionStatus>|undefined
export function checkExtension(fresh=false):Promise<ExtensionStatus>{
  if(probing&&!fresh)return probing
  // Returning from the extension manager may race a response from the
  // previous worker. Let new callers share only the latest request.
  const request=probeExtension().finally(()=>{if(probing===request)probing=undefined})
  return probing=request
}
async function probeExtension():Promise<ExtensionStatus>{
  if(!isStudioPage())return {state:'wrongPage'}
  let timeout:number|undefined
  try{
    const reply=await Promise.race([
      sendExtensionMessage({type:'capabilities'},'扩展未响应'),
      new Promise<never>((_,reject)=>{timeout=window.setTimeout(()=>reject(new Error('扩展未响应')),5000)})
    ])
    return Array.isArray(reply.platforms)?{state:'connected',loginChecks:Array.isArray(reply.loginChecks)?reply.loginChecks:undefined,version:reply.version,articleExcerpt:reply.articleExcerpt===true,infoqReadback:reply.infoqReadback===true,redReadback:reply.redReadback===true,infoqImageRepair:reply.infoqImageRepair===true,infoqPartialImages:reply.infoqPartialImages===true,infoqHeadingOnly:reply.infoqHeadingOnly===true,socialRepair:reply.socialRepair===true,xBlankDraft:reply.xBlankDraft===true,yuqueResume:reply.yuqueResume===true,notionOutline:reply.notionOutline===true,baijiahaoHint:reply.baijiahaoHint===true,baijiahaoReadback:reply.baijiahaoReadback===true,platforms:reply.platforms,...(reply.cachedPictures===true&&bundledStudio()?{cachedPictures:true}:{}),deliveryJobs:reply.deliveryJobs===true,zhihuCover:reply.zhihuCover===true,quietDelivery:reply.quietDelivery===true,backgroundDelivery:reply.backgroundDelivery===true,progressStream:reply.progressStream===true,wechatJobs:reply.wechatJobs===true,wechatEditor:reply.wechatEditor===true,wechatPageSave:reply.wechatPageSave===true}:{state:'unreachable'}
  }catch{return {state:'unreachable'}}
  finally{window.clearTimeout(timeout)}
}
export function allDraftsReady(task:LocalTask){
  return !task.cancelledAt && task.article.targets.length>0 && task.article.targets.every(id=>isTarget(id)&&confirmedDraft(task[id])&&editorReceipt(task,id))
}

// Old tasks can contain a reading page or blank composer. Only consult the
// existing task receipt on an explicit Open. Never run the writer or infer
// an editor ID from an article title.
export function editorReceipt(task:LocalTask,platform:Target){
  const saved=task[platform]
  if(saved?.state!=='created')return
  try{return savedDraft(saved,platform,task.id)}catch{return}
}

// Refresh just the receipt after each slow extension round trip. Another
// window may have accepted a blank excerpt or recovered a better editor URL.
async function currentOpenReceipt(task:LocalTask,platform:Target){
  const [latest]=await readTasks(task.id,task)
  if(!latest||latest.created!==task.created||latest.snapshot!==task.snapshot||latest.cancelledAt)return
  const saved=latest[platform]
  if(saved?.state==='created')return {saved,editor:editorReceipt(latest,platform)}
}

export async function openSavedDraft(task:LocalTask,platform:Target){
  if(task[platform]?.state!=='created'||task.cancelledAt)return
  if(platform==='obsidian'){
    const url=editorReceipt(task,platform)?.url
    if(!url)throw Error('未找到本地笔记地址')
    location.href=url
    return
  }
  const extension=await checkExtension()
  const latest=await currentOpenReceipt(task,platform)
  if(!latest)return
  let {saved,editor}=latest
  let editorError:string|undefined
  let excerptMatches:boolean|undefined,excerptLimited=false
  try{
    if(extension.state!=='connected')throw new Error('请先打开文章编辑器并连接 LinkGo 扩展')
    if(platform==='wechat'&&!extension.wechatEditor)throw new Error('请更新 LinkGo 扩展后打开公众号草稿')
    if(!extension.quietDelivery)throw new Error('请重新加载最新版 LinkGo 扩展')
    if(!editor){
      const lookup=await readJobStatus(task.id,platform).catch((error:unknown)=>({error}))
      const current=await currentOpenReceipt(task,platform)
      if(!current)return
      saved=current.saved
      editor=current.editor
      if(!editor){
        if('error' in lookup)throw lookup.error
        const {result}=lookup
        if(result?.error)throw new Error(result.error)
        if(!result||result.waitForEditor)throw new Error('尚未找到这篇草稿的编辑地址，请核对平台草稿箱')
        const recovered=savedDraft(result,platform,task.id)
        keepExcerptReview(recovered,saved)
        if(platform!=='baijiahao'&&saved.coverPlacement)recovered.coverPlacement=saved.coverPlacement
        if(saved.cataloged)recovered.cataloged=true
        await saveTaskResult({...task,[platform]:recovered},platform,saved)
        const committed=await currentOpenReceipt(task,platform)
        if(!committed?.editor)return
        saved=committed.saved
        editor=committed.editor
      }
    }
    // A manual review also accepts an intentionally empty summary. Do not
    // re-arm the publish-panel filler after that decision.
    const outgoing=forTarget(task.article,platform)
    const excerpt=saved.excerptMismatch===false?'':articleExcerpt(platform,outgoing.excerpt).value
    const autoFill=excerpt?{excerpt,taskId:task.id}:{}
    const message=platform==='wechat'?{type:'wechatOpenEditor',mediaId:editor.mediaId,title:forTarget(task.article,platform).title,...(excerpt?{excerpt}:{})}
      :platform==='douyin'||platform==='x'?{type:'openCreatorDraft',platform,mediaId:editor.mediaId,...autoFill}
      :platform==='xiaohongshu'?{type:'openRedDraft',mediaId:editor.mediaId,title:forTarget(task.article,platform).title,...autoFill}
      :{type:'openLinkedDraft',platform,url:editor.url,...autoFill,...(excerpt||platform==='reddit'||platform==='stackoverflow'||platform==='sohu'||platform==='netease'?{title:forTarget(task.article,platform).title}:{})}
    // A missing callback must not lock the Open button indefinitely. Never
    // close the user's tab or repeat a navigation on timeout.
    const reply=await sendExtensionMessage(message,'未收到编辑页打开确认',
      {timeoutMs:120000,timeoutMessage:'未收到打开确认，请先查看已打开的标签页'})
    if(reply.opened!==true)throw new Error('未收到编辑页打开确认')
    if(excerpt&&typeof reply.excerptMatches==='boolean'){
      excerptMatches=reply.excerptMatches
      excerptLimited=reply.excerptLimited===true
    }
  }catch(error){editorError=error instanceof Error?error.message:'编辑页打开失败'}
  const updated={...saved}
  if(editorError)updated.editorError=editorError
  else delete updated.editorError
  // Only a manual acknowledgement sets false. A positive readback clears
  // the warning but allows a subsequent open to detect later changes.
  if(excerptMatches===true){
    delete updated.excerptMismatch
    updated.integrity={...saved.integrity,version:1,platform,excerpt:excerptLimited?'field':'match'}
  }
  if(excerptMatches===false){
    updated.excerptMismatch=true
    // A later edit invalidates only the old excerpt check.
    if(updated.integrity?.excerpt){
      const rest=readIntegrity({...updated.integrity,excerpt:undefined},platform)
      if(rest)updated.integrity=rest
      else delete updated.integrity
    }
  }
  if(editorError!==saved.editorError||updated.excerptMismatch!==saved.excerptMismatch||
    updated.integrity?.excerpt!==saved.integrity?.excerpt)
    await saveTaskResult({...task,[platform]:updated},platform,saved)
}

type FormulaTarget=NonNullable<Parameters<typeof import('./formulaBody').formulaBody>[1]>
// Share only immutable markup within a single delivery. Each destination rewrites its own DOM.
export function taskBodies(article:Draft,render=renderDraftBody,load=()=>import('./formulaBody')){
  let html:string|undefined
  let math:boolean|undefined
  let displayImages:boolean|undefined
  const variants=new Map<'wechat'|'inline'|'markdown',Promise<string>>()
  return async (target?:FormulaTarget)=>{
    const body=html??=render(article)
    if(!target)return body
    const required=target==='markdown'?(displayImages??=hasFormula(body,true)):(math??=hasFormula(body))
    if(!required)return body
    const key=target==='wechat'||target==='markdown'?target:'inline'
    let pending=variants.get(key)
    if(!pending){
      pending=load().then(async module=>{
        // One document can mix symbols, styled letters and several fonts.
        // Do not emit an incomplete SVG or loop on a broken loader.
        const loaded=new Set<GlyphsRequired['load']>()
        for(;;){
          try{return module.formulaBody(body,target)}
          catch(error){
            if(!(error instanceof GlyphsRequired)||loaded.has(error.load))throw error
            loaded.add(error.load)
            await error.load()
          }
        }
      }).catch(error=>{
        // A transient module failure must not poison later local preparations.
        variants.delete(key)
        throw error
      })
      variants.set(key,pending)
    }
    return pending
  }
}

export async function deliver(task:LocalTask,platform:Target,requested:DeliveryOptions={},read=taskImages(imageSource,undefined,task.article.savedPictures),prepare=taskBodies(task.article)){
  if(task.cancelledAt||task[platform]?.state==='cancelled')return
  const state=task[platform]
  if(state?.state==='created'&&!(platform==='baijiahao'&&requested.mode==='verify'))return state
  const resumeUpload=platform==='yuque'&&resumableYuque(state)&&
    requested.mode==='repair'&&requested.resumeYuque
  const resumePost=platform==='reddit'&&state?.state==='error'&&requiresDraftId(state)&&
    requested.mode==='repair'&&requested.resumeReddit
  const options:DeliveryOptions=resumeUpload||resumePost?requested:requiresDraftId(state)?{mode:'verify',requireDraftId:true}:
    state?.state==='error'&&state.resume&&(!requested.mode||requested.mode==='send')?state.resume:requested
  if(platform==='baijiahao'&&state?.state==='error'&&state.candidateId&&options.mode!=='verify')
    throw new Error('已有候选稿件，请先核对原稿')
  if(uncertainSave(platform,state)&&(!options.mode||options.mode==='send')&&!options.confirmedNoDraft)
    throw new Error('尚未确认保存结果，请先核对草稿箱')
  const claim=state?.state==='sending'&&state.preparing?state:preparingDelivery(options,state)
  return withDeliverySession(task.id,platform,claim.attempt??crypto.randomUUID(),
    publish=>runDelivery(task,platform,claim,read,prepare,publish))
}

async function runDelivery(task:LocalTask,platform:Target,claim:ReturnType<typeof preparingDelivery>,
  read:ReturnType<typeof taskImages>,prepare:ReturnType<typeof taskBodies>,publish:(value:DeliveryProgress)=>void){
  const previous=task[platform]
  const pending=previous?.state==='sending'?previous:undefined
  // Resume the original action exactly. A read-only check must never become
  // a new draft, and old records without a preparation marker are uncertain.
  const options=claim.preparing
  if(!options)throw new Error('缺少分发准备记录，请刷新后核对结果')
  if(pending&&!pending.preparing&&options.mode!=='verify')throw new Error('请先核对本次分发结果')
  const verifyOnly=options.mode==='verify'
  const requireDraftId=requiresDraftId(claim)
  const openOnly=verifyOnly&&!!options.openOnly
  const confirmedNoDraft='confirmedNoDraft' in options&&!!options.confirmedNoDraft
  const repair=options.mode==='repair'
  const xBlankId='xBlankId' in options?options.xBlankId:undefined
  // Recheck on every continuation too. The original job can finish while
  // we are offline or while the browser is preparing the retry's images.
  if(confirmedNoDraft&&platform!=='obsidian'&&(previous?.state==='sending'||
    previous?.state==='error'&&(uncertainSave(platform,previous)||previous.resume))){
    const status=await readJobStatus(task.id,platform,undefined,previous.receiptAttempt)
    if(status.result&&(!status.result.error||status.result.waitForEditor||status.result.hasDraftId||status.result.candidateId)){
      return saveDetachedResult(task,platform,previous,status.result,status.attempt)
    }
    if(status.progress)throw new Error('平台仍在处理这篇稿件，请稍后核对结果')
  }
  const article=forTarget(task.article,platform)
  const intro=articleExcerpt(platform,article.excerpt)
  let result:DeliveryResult
  let finished=false
  const prior=verifyOnly&&platform==='baijiahao'&&task.baijiahao?.state==='created'?task.baijiahao:undefined
  const progress=(value:DeliveryProgress)=>{
    if(finished||prior)return
    reportProgress(task.id,platform,value)
    publish(value)
  }
  progress({percent:0,label:platform==='obsidian'?'准备本地笔记':'连接扩展'})
  if(!prior&&!pending?.preparing){
    try{
      task[platform]=claim
      if(!await saveTaskResult(task,platform,expectedReceipt(previous))){
        finished=true
        reportProgress(task.id,platform)
        return
      }
    }catch(error){finished=true;reportProgress(task.id,platform);throw error}
  }
  // Local vault writes never hand off content or filesystem handles to the extension.
  if(platform==='obsidian'){
    try{
      if(verifyOnly||repair)throw Error('请在本地仓库核对这篇笔记')
      const {saveObsidian,releaseObsidianPlan}=await import('./obsidianDraft')
      const fragment=document.createElement('template')
      fragment.innerHTML=await prepare()
      const gaps=missingImageMarkers(fragment.content)
      if(gaps.missingClipboard||gaps.missingNotion)throw Error('请先在编辑器中补齐缺失图片')
      // Once claimed, a reload can resume this task with its original file
      // reservation. It cannot cancel it as a still-unsubmitted platform.
      const writing={...claim,notSubmitted:false}
      task[platform]=writing
      if(!await saveTaskResult(task,platform,claim))return
      let local:DeliveryResult
      try{
        const url=await saveObsidian(article,task.id,progress)
        local={state:'created',url,integrity:{version:1,platform,title:'match',body:'file',images:'files',code:'source',
          tables:'source',formulas:'source',...(intro.value?{excerpt:'match'}:{}),...(article.cover?{cover:'file'}:{})},
          ...(article.cover?{coverPlacement:'native' as const}:{})}
      }catch(error){
        local={state:'error',message:error instanceof Error&&error.name==='Error'?error.message:
          '无法保存笔记，请检查 Obsidian 仓库权限、文件名和磁盘空间'}
      }
      task[platform]=local
      const recorded=await saveTaskResult(task,platform,writing)
      if(recorded&&local.state==='created')await releaseObsidianPlan(article,task.id).catch(()=>{})
      return local
    }catch(error){
      if(task[platform]!==claim&&task[platform]!==pending)throw error
      const failed={state:'error' as const,message:error instanceof Error?error.message:'无法准备本地笔记'}
      task[platform]=failed
      await saveTaskResult(task,platform,claim)
      return failed
    }finally{finished=true;reportProgress(task.id,platform)}
  }
  const extension=await checkExtension()
  if(extension.state!=='connected'||!extension.platforms.includes(platform)){
    result={state:'error',reason:'extension',message:extension.state==='connected'?'当前扩展未支持该平台':'文章编辑器尚未连接扩展'}
  }else if(!verifyOnly&&!repair&&intro.needsUpdate&&!extension.articleExcerpt){
    result={state:'error',reason:'extension',message:'同步文章简介需要重新加载最新版 LinkGo 扩展'}
  }else if(xBlankId!==undefined&&(platform!=='x'||!extension.xBlankDraft||!extension.deliveryJobs||!/^[1-9]\d{0,24}$/.test(xBlankId))){
    result={state:'error',reason:'extension',message:'填写指定的 X 空白稿需要重新加载新版 LinkGo 扩展'}
  }else if(repair&&(platform==='reddit'||options.resumeReddit)&&
    (!options.resumeReddit||platform!=='reddit'||!requireDraftId||!extension.deliveryJobs)){
    result={state:'error',reason:'extension',message:'请从原任务核对 Reddit 草稿'}
  }else if(repair&&(options.resumeYuque||platform==='yuque')&&
    (!options.resumeYuque||platform!=='yuque'||!requireDraftId||!extension.yuqueResume||!extension.deliveryJobs)){
    result={state:'error',reason:'extension',message:'语雀续传需要原文档回执和最新版 LinkGo 扩展'}
  }else if(repair&&options.imagesOnly&&(platform!=='infoq'||!extension.infoqImageRepair)){
    result={state:'error',reason:'extension',message:'补齐 InfoQ 配图需要重新加载最新版 LinkGo 扩展'}
  }else if(repair&&platform!=='yuque'&&!extension.socialRepair){
    result={state:'error',reason:'extension',message:'修复原稿需要重新加载最新版 LinkGo 扩展'}
  }else if(verifyOnly&&!extension.deliveryJobs){
    result={state:'error',reason:'extension',message:'核对平台草稿需要支持任务回执的 LinkGo 扩展'}
  }else if(!extension.quietDelivery){
    result={state:'error',reason:'extension',message:'后台分发需要最新版 LinkGo 扩展'}
  }else if(platform==='wechat'&&!extension.wechatPageSave){
    result={state:'error',reason:'extension',message:'保存公众号草稿需要最新版 LinkGo 扩展'}
  }else try{
    if(!repair&&!verifyOnly&&!confirmedNoDraft&&claim.notSubmitted&&extension.loginChecks?.includes(platform)){
      progress({percent:4,label:'检查登录状态'})
      const check=await sendExtensionMessage({type:'checkLogin',platform},'扩展未响应',
        {timeoutMs:4000,timeoutMessage:'登录状态未确认'}).catch(()=>undefined)
      if(check?.loginRequired===true)throw Error('请登录'+targets[platform].name+'后继续分发')
    }
    progress({percent:8,label:'准备正文'})
    const {destination:initialDestination,personal,cloudDrive,textPost,formulaTarget}=deliveryFormat(article,platform)
    // The extension already holds a hash of the final uploaded Markdown.
    // A read-only check must also work after local images have been removed.
    // A lost response can hide an ID from Studio while the extension still
    // has it. These writers can only read a specific stored draft, so never
    // rebuild the article or access its images for a verification request.
    const driveImport=cloudDrive||personal
    const digestOnly=verifyOnly&&(driveImport||Object.hasOwn(techSites,platform)||requireDraftId&&usesBodyDigest(platform))
    // Preserve native Notion equations. Markdown writers keep editable TeX
    // except for displays vulnerable to the destination's block parser.
    // A drive can compare the rendered text after an interrupted upload.
    // Rebuild only the layout in memory. No DOCX, image download or upload
    // is necessary. A title alone cannot confirm an interrupted submission.
    const inspectDrive=verifyOnly&&driveImport
    let preparedBody=''
    if(!digestOnly)preparedBody=await prepare(formulaTarget)
    else if(inspectDrive){
      try{preparedBody=await prepare(formulaTarget)}
      catch{/* A missing renderer cannot invalidate an existing document. */}
    }
    const {fragment,markers,positions,formulas,cover,nativeCover,coverFirst,markdown,convertedTables,postPictures,publicLinks}=
      prepareContent(article,platform,preparedBody,{verifyOnly,digestOnly:digestOnly&&!preparedBody,compactTables:task.pipeTables?.[platform],zhihuCover:extension.zhihuCover})
    let prepared=0
    // A heading repair edits existing nodes. Keep all image markers for
    // structural comparison, even if their local files have since expired.
    const headingsOnly=platform==='infoq'&&extension.infoqHeadingOnly&&repair&&!options.imagesOnly&&
      previous?.state==='error'&&/标题数量不符|标题修复|六级标题/.test(previous.message)
    const readSavedImages=headingsOnly||verifyOnly&&(platform==='infoq'?extension.infoqReadback:platform==='xiaohongshu'?extension.redReadback:
      ['dingtalk','tencentdocs','sohu','netease','microsoft','yuque','feishu','notion','weibo','bilibili','oschina','douyin','x','zhihu','tencent','51cto','volcengine','primebot','toutiao','baijiahao'].includes(platform))
    // InfoQ inserts files back to front. Use final DOM order (including
    // covers and formulas), not the number of unique originals. The worker
    // checks this hint against its own receipt before touching the draft.
    let expectedSuffix:number|undefined
    let needed=markers
    if(platform==='infoq'&&repair&&options.imagesOnly&&extension.infoqPartialImages&&previous?.state==='error'){
      const receipt=/^重开草稿后已确认尾部配图（([1-9]\d*)\/([1-9]\d*)），请核对草稿箱$/.exec(previous.message)
      if(receipt){
        const slots=Array.from(fragment.content.querySelectorAll('img'))
        expectedSuffix=Number(receipt[1])
        if(slots.length!==Number(receipt[2])||expectedSuffix>=slots.length)throw Error('InfoQ 配图回执已变化，请重新核对草稿箱')
        const missing=new Set(slots.slice(0,-expectedSuffix).map(img=>img.getAttribute('src')))
        needed=new Map([...markers].filter(([,marker])=>missing.has(marker)))
      }
    }
    const documentUpload=driveImport||platform==='netease'
    // Word export consumes the bytes here. Queued 51CTO jobs keep the
    // same compact references and restore them inside the extension.
    const compact=!!extension.cachedPictures&&!verifyOnly&&!textPost&&!documentUpload&&
      (platform==='wechat'?extension.wechatJobs:extension.deliveryJobs)
    const images=digestOnly?[]:await preparePictures(needed,async ([src,marker])=>{
      if(verifyOnly&&platform==='juejin'){
        if(requireDraftId)return {marker,source:''}
        // Older interrupted uploads need to match the original image keys.
        // A missing local file must not block a saved draft ID from being read.
        const original=await read(src,platform,false).catch(()=>null)
        const hash=original?await crypto.subtle.digest('SHA-256',new TextEncoder().encode(original)):undefined
        return {marker,source:'',digest:hash?Array.from(new Uint8Array(hash)).join(','):undefined}
      }
      // Read-back uses stored upload mappings even after the original image has expired.
      const source=textPost?postImageLink(src):readSavedImages?'':await read(src,platform,formulas.has(src),compact).catch(error=>{
        const label=positions.has(src)?'正文第 '+positions.get(src)!.join('、')+' 张图片':formulas.has(src)?'公式图片':'封面'
        if(error instanceof ChangedImage)throw new Error(label+error.message)
        if(error instanceof ImageDenied)throw new Error(label+'（'+error.provider+'）'+error.message)
        throw new Error(label+'读取失败，请检查原图后重试')
      })
      progress({percent:10+Math.floor(15*++prepared/needed.size),label:(readSavedImages?'核对图片位置 ':'准备图片 ')+prepared+'/'+needed.size})
      const bodyPositions=Object.hasOwn(techSites,platform)?positions.get(src):undefined
      const file=compact&&canRestoreImage(source)?{source:'',cachedHash:source.slice(-64)}:{source}
      return {marker,...file,formula:formulas.has(src),...(bodyPositions?{bodyPositions}:{})}
    })
    const destination=platform==='reddit'&&repair&&options.redditCommunity?{id:options.redditCommunity}:initialDestination
    const access=platform==='feishu'&&!personal?await documentAccess():undefined
    const word=documentUpload&&!verifyOnly?await (await import('./feishuWord')).feishuWord(fragment.content,images):undefined
    const driveHint=driveImport?await prepareDriveReadback(fragment.content,verifyOnly):undefined
    // Browser previews use scoped markers to avoid hash routing. Restore
    // conventional IDs only in the detached HTML sent to the destination.
    for(const marker of fragment.content.querySelectorAll('span[data-lg-anchor]')){
      const id=marker.getAttribute('data-lg-anchor')!
      if(articleAnchorId.test(id))marker.id=id
      marker.removeAttribute('data-lg-anchor')
    }
    const hint=expectedSuffix?{expectedSuffix}:xBlankId?{xBlankId}:verifyOnly&&platform==='baijiahao'&&options.candidateId!==undefined
      ?options.candidateId?{candidateId:options.candidateId,waitForCandidate:options.waitForCandidate}:{resetCandidate:true}
      :{}
    // Rebuild the same list layout the original worker received. Older
    // adapters accepted flat blocks and only knew about top-level images.
    const notionOutline=platform==='notion'&&(verifyOnly?!!task.notionOutline:!!extension.notionOutline)
    if(notionOutline&&!extension.notionOutline)throw Error('请重新加载新版 LinkGo 扩展后核对 Notion 子项')
    const blocks=platform==='notion'?(await import('./notionPageBlocks')).notionBlocks(fragment.content,notionOutline):undefined
    const message={integrityVersion:1,...hint,...(driveHint?{driveHint}:{}),...(postPictures?{postPictures,publicLinks}:{}),...(blocks?{blocks}:{}),...(word?{word}:{}),...(destination?{destination}:{}),...(access?{access}:{}),type:'distribute',taskId:task.id,platform,verifyOnly,openOnly,repair,...(headingsOnly?{headingsOnly:true}:{}),...(repair&&options.resumeReddit?{resumeReddit:true}:{}),...(repair&&options.imagesOnly?{imagesOnly:true}:{}),html:fragment.innerHTML,title:article.title,markdown,images:documentUpload?[]:images,...(platform==='baijiahao'?{}:{cover,coverFirst}),...(intro.value?{excerpt:intro.value}:{})}
    if(platform==='primebot'){
      // The draft service strips h4–h6 elements. Its editor converts each p
      // back to Markdown on load, so these headings retain their real level.
      for(const divider of fragment.content.querySelectorAll('hr')){
        const paragraph=document.createElement('p')
        paragraph.textContent='---'
        divider.replaceWith(paragraph)
      }
      for(const heading of fragment.content.querySelectorAll('h4,h5,h6')){
        const paragraph=document.createElement('p')
        paragraph.append('#'.repeat(Number(heading.tagName[1]))+' ',...heading.childNodes)
        heading.replaceWith(paragraph)
      }
      message.html=fragment.innerHTML
    }
    if(!prior){
      // Commit BEFORE posting. After this point a reload may only check
      // the receipt, even if the original window never saw an acknowledgement.
      const handedOff={state:'sending' as const,attempt:claim.attempt,...(requireDraftId?{requireDraftId:true}:{})}
      task[platform]=handedOff
      if(notionOutline)task.notionOutline=true
      if(convertedTables)task.pipeTables={...task.pipeTables,[platform]:true}
      if(!await saveTaskResult(task,platform,claim)){
        finished=true
        reportProgress(task.id,platform)
        return
      }
      claim=handedOff
    }
    progress({percent:30,label:'等待平台处理'})
    const reply=(platform==='wechat'?extension.wechatJobs:extension.deliveryJobs)
      ?await sendJob({...message,confirmedNoDraft,attempt:claim.attempt,...(requireDraftId?{requireDraftId:true}:{})},progress)
      :await sendWithProgress(message,extension.progressStream,progress)
    if(platform==='51cto'&&reply.waitForEditor)result={state:'waitingEditor',attempt:claim.attempt,lookupOnly:reply.lookupOnly,message:reply.error||'写作页暂时无法访问'}
    else if(reply.error&&reply.hasDraftId)result={state:'error',reason:'draftId',message:reply.error,
      ...(platform==='yuque'&&reply.canResumeYuque?{canResumeYuque:true}:{})}
    else if(platform==='baijiahao'&&reply.error&&reply.candidateId)result={state:'error',message:reply.error,candidateId:reply.candidateId}
    else{
      try{result=savedDraft(reply,platform,task.id)}catch{throw new PendingReceipt(invalidStatus)}
      if(prior&&prior.url!==result.url)throw new Error('草稿地址已变化，已保留原编辑地址')
      if(cover)result.coverPlacement=reply.coverPlacement??(nativeCover?'native':'firstImage')
    }
  }catch(error){
    result={state:'error',message:error instanceof Error?error.message:'分发失败'}
    if(error instanceof PendingReceipt){
      result.reason='receipt'
      result.receiptAttempt=claim.attempt
      if(error.lastProgress)result.stalled=error.lastProgress
    }
  }
  if(result.state==='error'&&extension.state==='connected'&&!extension.version&&
     (platform==='juejin'&&/signal timed out/i.test(result.message)||platform==='tencent'&&result.message.includes('编辑器未返回可用的图片地址'))){
    result={...result,message:'当前仍在运行旧版扩展，请重新加载最新版 LinkGo 扩展后重试'}
  }
  if(platform==='baijiahao'&&result.state==='error'){
    result=baijiahaoReceipt(result.message)??(prior?{...prior,verificationWarning:result.message}:result)
  }
  // If preparation failed, a later retry must still check/repair the existing
  // draft. Once handed off, the platform receipt determines the next action.
  if(result.state==='error'&&requireDraftId)result.requireDraftId=true
  if(result.state==='error'&&claim.preparing&&(verifyOnly||repair||confirmedNoDraft)){
    if(platform==='yuque'&&repair)result.canResumeYuque=true
    else result.resume=options
    if(confirmedNoDraft&&claim.receiptAttempt)result.receiptAttempt=claim.receiptAttempt
  }
  // Only carry forward proof that this platform has never received this
  // snapshot. A failed explicit retry cannot erase an earlier handoff.
  if(result.state==='error'&&claim.preparing&&claim.notSubmitted){
    result.notSubmitted=true
  }
  finished=true
  task[platform]=result
  try{await saveTaskResult(task,platform,prior??claim)}
  finally{reportProgress(task.id,platform)}
  return result
}

// Only first-time sends that never crossed the extension boundary belong in
// the batch. Checks, repairs and explicitly confirmed retries stay individual.
export function unsentTargets(task:LocalTask){
  if(task.cancelledAt)return []
  return [...new Set(task.article.targets.filter(isTarget))].filter(platform=>
    isUnsubmitted(task[platform])&&!awaitingReceipt(task[platform]))
}

// An unsubmitted target is cancellable, but a batch must not keep retrying
// accounts that still require an individual action.
export function continuableTargets(task:LocalTask){
  return unsentTargets(task).filter(platform=>{
    const result=task[platform]
    if(result?.state!=='error')return true
    return !result.candidateId&&!requiresDraftId(result)&&!result.checkFirst&&
      !['login','phone','denied','unconfirmed'].includes(failureKind(result.message))
  })
}

// Never infer safe replay from a generic network or editor failure.
export function retryableTargets(task:LocalTask){
  if(task.cancelledAt)return []
  return [...new Set(task.article.targets.filter(isTarget))].filter(id=>{
    const result=task[id]
    if(id==='51cto'||result?.state!=='error'||result.resume||result.candidateId||
      result.receiptAttempt||result.checkFirst||result.canResumeYuque||requiresDraftId(result)||awaitingReceipt(result)||
      extensionIssue(result)||failureKind(result.message)!=='other')return false
    if(Object.hasOwn(techSites,id)&&/请求过于频繁|暂时不可用，请稍后再试/.test(result.message))return false
    if(isUnsubmitted(result))return true
    return uploadBeforeSave(id,result.message)
  })
}

type RunTarget=(platform:Target,send:()=>ReturnType<typeof deliver>)=>Promise<unknown>
export async function sendUnsent(task:LocalTask,run:RunTarget=(_,send)=>send(),scope?:readonly Target[],retryFailures=false){
  const selected=(retryFailures?retryableTargets(task):continuableTargets(task)).filter(id=>!scope||scope.includes(id))
  return dispatchTargets(task,selected,run,taskBodies(task.article))
}

async function dispatchTargets(task:LocalTask,selected:Target[],run:RunTarget,prepare:ReturnType<typeof taskBodies>,originals?:ReadonlyMap<string,Blob>){
  const read=taskImages(imageSource,originals,task.article.savedPictures)
  const results=await Promise.allSettled(selected.map(platform=>run(platform,()=>deliver({...task},platform,{},read,prepare))))
  for(const result of results)if(result.status==='rejected')throw result.reason
}

export async function sendDraft(article:Draft,onCreated:(id:string)=>void,another?:ExistingTarget[],signal?:AbortSignal,beforeReserve?:()=>Promise<void>,prepare=taskBodies(article),originals?:ReadonlyMap<string,Blob>){
  signal?.throwIfAborted()
  const selected=[...new Set(article.targets.filter(isTarget))]
  // The editor preview can lag behind Markdown. Freeze the same sanitized
  // body and embedded image bytes for duplicate detection and every writer.
  const body=await prepare()
  signal?.throwIfAborted()
  const paths=originals?.size?await pinOriginals(originals,signal??new AbortController().signal):undefined
  const reservation=await reserveDelivery({...article,body,...(paths?.size?{savedPictures:paths}:{})},selected,another,signal,beforeReserve)
  if('existing' in reservation)return reservation.existing
  const {task}=reservation
  onCreated(task.id)
  await dispatchTargets(task,continuableTargets(task),(_,send)=>send(),prepare,originals)
}
