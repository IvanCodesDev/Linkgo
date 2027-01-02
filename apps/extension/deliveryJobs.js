import {techSites,preparationInterrupted} from './techSites.mjs'
import {htmlPictureCount} from './imageData.js'
import {browserErrorPage,numberedReceipt,readPicturePlan} from './deliveryIntegrity.mjs'
import {ctoLookupBlocked,ctoReceiptKey} from './ctoAccess.mjs'
import {queueCto,isCtoQueued,dequeueCto} from './ctoWait.js'
import {attemptOf,readJobRecord,saveCheckpoint,saveConfirmed} from './deliveryQueue.js'
import {columnLink} from './columnLinks.mjs'
import {documentLink,checkedDocumentLink} from './documentLinks.mjs'
import {redditBoard,validDigestId,baijiahaoEditor,aliyunConflictEditor,draftLink,mediaManagement,tracksDraftId,usesBodyDigest} from './draftLinks.mjs'

const active = new Map()
const mediaProofNames={primebot:'启元',weibo:'微博',bilibili:'哔哩哔哩',toutiao:'头条号',baijiahao:'百家号',sohu:'搜狐号',netease:'网易号',yuque:'语雀',feishu:'飞书',notion:'Notion'}
const interrupted = '分发已中断，尚未确认保存结果，请先核对平台草稿箱'

function storedIdFor(platform,saved){
  if(!tracksDraftId(platform))return
  return saved?.receiptId||numberedReceipt(platform,saved?.result?.error)?.id
}

function sameDraft(platform,id,url){
  try{
    if(platform==='weibo'||platform==='bilibili')return columnLink(platform,id)===url
    // A personal Feishu import uses a task-bound lookup tag until the
    // document becomes visible. The adapter verifies that tag and account.
    if(platform==='feishu'&&id.startsWith('web_'))return checkedDocumentLink(platform,url)===url
    if(platform==='dingtalk'||platform==='tencentdocs'||platform==='yuque'||platform==='feishu'||platform==='notion')return documentLink(platform,id)===url
    return draftLink(platform,url).id===id
  }catch{return false}
}

function jobKey(origin, platform, taskId) {
  if (!['dingtalk','tencentdocs','reddit','stackoverflow','yuque','feishu','notion','weibo','bilibili','cnblogs','modelscope','aistudio','oschina','douyin','x','juejin','tencent','51cto','zhihu','xiaohongshu','infoq','csdn','aliyun','huawei','huaweidev','googledev','microsoft','sohu','netease','volcengine','primebot','toutiao','baijiahao'].includes(platform) ||
      typeof taskId !== 'string' || !/^[\w-]{1,80}$/.test(taskId)) throw new Error('分发任务编号无效')
  return ['delivery', origin, platform, taskId].join(':')
}

function readStored(platform,saved){
  // Only an explicit local pre-save record is safe to replay. Older workers,
  // an interrupted save and a conflicting receipt remain check-only.
  if(Object.hasOwn(techSites,platform)&&saved?.pending===true&&saved.stage==='preparing'&&
    !saved.result&&!saved.receiptId&&!saved.needsCheck&&!saved.bodyDigest)
    return {...attemptOf(saved),result:{error:techSites[platform].name+preparationInterrupted,
      ...(attemptOf(saved).attempt?{beforeSaveAttempt:saved.attempt}:{})}}
  // Only migrate an actual failed job from this origin. Caller-supplied
  // errors and draft IDs must never authorize a list lookup.
  if(mediaManagement(platform)&&browserErrorPage(saved?.result?.error))
    return {...saved,needsCheck:true}
  // Older Baijiahao receipts may include a pending cover. The editor owns it now.
  if(platform!=='baijiahao'||!saved?.result?.url)return saved
  const {coverWarning,coverPlacement,...result}=saved.result
  return {...saved,result}
}

export async function startDelivery(message, origin, deliver, context={}) {
  const key = jobKey(origin, message.platform, message.taskId)
  // A failed write of an error receipt leaves a terminal diagnostic in
  // memory. An explicit check or confirmed retry can revisit the durable
  // marker once storage recovers. A running writer must never be replaced.
  const existing=active.get(key)
  if (existing && !(existing.result?.error&&(message.verifyOnly||message.confirmedNoDraft))) {
    if(context.cancelWait)throw new Error('本次任务已开始处理，请查看分发结果')
    return
  }
  const attempt=attemptOf(message)
  const documentTarget=message.platform==='dingtalk'||message.platform==='tencentdocs'||message.platform==='yuque'||message.platform==='feishu'||message.platform==='notion'
  const column=documentTarget||message.platform==='weibo'||message.platform==='bilibili'
  const job = {...attempt,progress:{percent:30,label:message.verifyOnly?'准备核对原稿':'准备分发'}}
  let savedDraft,uploadHash,bodyDigest,postBoard,picturePlan,tableDigest,mediaDigest
  const redditDigest=value=>message.platform==='reddit'&&typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:undefined
  const draftProof=()=>({...(bodyDigest?{bodyDigest}:{}),...(picturePlan?{picturePlan}:{}),...(tableDigest?{tableDigest}:{}),...(mediaDigest?{mediaDigest}:{})})
  const digestOnly=usesBodyDigest(message.platform)
  const retainBeforeId=message.platform==='baijiahao'||!!mediaManagement(message.platform)
  let preparing=false
  active.set(key, job)
  try {
    const saved = readStored(message.platform,await readJobRecord(key))
    const sameWait=attempt.attempt===attemptOf(saved).attempt
    if(context.cancelWait){
      if(message.platform!=='51cto')throw new Error('该任务没有待恢复的 51CTO 草稿')
      if(saved?.result?.waitForEditor){
        if(!sameWait||
          message.lookupOnly!==undefined&&message.lookupOnly!==!!saved.result.lookupOnly)
          throw new Error('等待任务已更新，请刷新后再操作')
        await dequeueCto(key)
        await chrome.storage.local.set({[key]:{...attempt,result:{error:saved.result.error},needsCheck:!!saved.needsCheck}})
      }
      active.delete(key)
      return
    }
    // A previous page-load callback can finish after a cancellation and
    // requeue. Never let that old tab consume a newer job or change its mode.
    if(context.resume && !(saved?.result?.waitForEditor &&
      sameWait &&
      !!saved.result.lookupOnly===!!message.verifyOnly && await isCtoQueued(key))){
      active.delete(key)
      return
    }
    if(!context.resume && saved?.result?.waitForEditor && await isCtoQueued(key)){
      active.delete(key)
      return
    }
    if(message.platform==='aliyun'&&aliyunConflictEditor(saved?.result?.error)){
      active.delete(key)
      return
    }
    const prior=message.platform==='baijiahao'&&saved?.result?.url?saved.result:null
    const recheck=message.verifyOnly&&prior?.verificationWarning
    if(message.xBlankId!==undefined&&(message.platform!=='x'||message.repair||message.verifyOnly||message.openOnly||
      message.confirmedNoDraft||saved?.needsCheck||!/^X (?:未进入长文编辑器|未找到长文创建入口|长文编辑器未就绪)$/.test(saved?.result?.error||''))){
      throw Error('仅能在 X 尚未进入编辑器时指定空白稿，请核对草稿箱')
    }
    // A repair is an explicit write to an existing draft. Read-only checks
    // and retries must never turn into repairs, or vice versa.
    if(message.headingsOnly&&(message.platform!=='infoq'||!message.repair||message.imagesOnly||
      !/标题数量不符|标题修复|六级标题/.test(saved?.result?.error||'')))
      throw new Error('InfoQ 标题修复回执已变化，请重新核对草稿箱')
    if(message.imagesOnly){
      const missing=saved?.result?.error?.match(/图片数量不符（0\/([1-9]\d*)）/)
      const partial=saved?.result?.error?.match(/^重开草稿后已确认尾部配图（([1-9]\d*)\/([1-9]\d*)），请核对草稿箱$/)
      const suffix=Number(partial?.[1]||0)
      const total=Number(partial?.[2]||missing?.[1])
      message={...message,suffix}
      if(!message.repair||message.platform!=='infoq'||suffix>=total||
        message.expectedSuffix!==undefined&&message.expectedSuffix!==suffix||
        typeof message.html!=='string'||total!==htmlPictureCount(message.html))
        throw new Error('InfoQ 配图回执已变化，请重新核对草稿箱')
    }
    if(message.resumeReddit&&(message.platform!=='reddit'||message.repair!==true||message.resumeReddit!==true))
      throw Error('请从 Reddit 原任务核对草稿')
    if(message.repair && (!['reddit','infoq','xiaohongshu','douyin','x','yuque'].includes(message.platform)||message.verifyOnly||
        message.confirmedNoDraft||message.openOnly||!saved?.result?.error||!saved.needsCheck)){
      throw new Error('尚无可修复的分发回执，请先核对草稿箱')
    }
    // A retry may come from a stale window that never saw the issued ID.
    // Only the extension's own record can direct a lookup.
    const storedReceiptId=storedIdFor(message.platform,saved)
    if(Object.hasOwn(mediaProofNames,message.platform)){
      // Only the extension's original draft checkpoint can identify these
      // media. Never accept a replacement digest from a verification request.
      if((storedReceiptId||retainBeforeId)&&saved?.mediaDigest!=null){
        if(typeof saved.mediaDigest!=='string'||!/^[a-f0-9]{64}$/.test(saved.mediaDigest))
          throw Error(mediaProofNames[message.platform]+'配图校验记录不完整，请核对平台草稿箱')
        mediaDigest=saved.mediaDigest
      }
      message={...message,mediaDigest}
    }
    if(digestOnly){
      // The worker owns both the draft ID and the submitted Markdown hash.
      // A stale Studio tab may only request a check of this exact record.
      if(storedReceiptId&&!saved?.result?.url){
        if(!validDigestId(message.platform,storedReceiptId)||!/^[a-f0-9]{64}$/.test(saved.bodyDigest))
          throw Error('缺少原稿校验记录，请核对平台草稿箱')
        bodyDigest=saved.bodyDigest
        picturePlan=readPicturePlan(saved.picturePlan,message.platform)
        tableDigest=redditDigest(saved.tableDigest)
      }
      message={...message,receiptId:undefined,bodyDigest,picturePlan,tableDigest,tablePlan:undefined}
    }
    if(message.platform==='infoq')message={...message,emptyOnly:!!(message.repair&&!message.imagesOnly&&saved?.result?.error==='InfoQ 原稿仅有标题，正文为空，请核对草稿箱')}
    // A repaired Reddit post can move to a different board. The original
    // article snapshot must never redirect a read-only retry to a stale one.
    const board=id=>id==='@me'?id:redditBoard(id)
    if(message.platform==='reddit'){
      postBoard=board(saved?.postBoard)
      if(postBoard&&storedReceiptId&&!message.repair)message={...message,destination:{id:postBoard}}
    }
    const resumeReddit=message.platform==='reddit'&&message.repair
    if(resumeReddit){
      // A post fingerprint alone cannot authorize writing another draft.
      // This explicit action also requires a live, empty Drafts drawer.
      if(!message.resumeReddit||!message.requireDraftId||!storedReceiptId||bodyDigest!==storedReceiptId)
        throw Error('缺少 Reddit 原稿校验记录，请先核对草稿箱')
    }
    const resumeYuque=message.platform==='yuque'&&message.repair
    if(message.platform==='yuque'){
      uploadHash=saved?.uploadHash
      // 0.6.45 retired the upload cursor before validating the preview.
      // This exact pre-write rejection can only resume into a verified blank.
      const rejectedPreview=!!(resumeYuque&&!uploadHash&&saved?.result?.error==='语雀未确认保存，请核对知识库。语雀转换后正文或配图位置不符')
      if(resumeYuque&&(!message.requireDraftId||!storedReceiptId||!uploadHash&&!rejectedPreview||message.receiptId))
        throw Error('没有可续传的语雀文档，请先核对知识库')
      // Never trust caller-supplied upload checkpoints or destination IDs.
      message={...message,rejectedPreview,uploadHash:resumeYuque?uploadHash:undefined,receiptId:undefined}
    }
    if(message.candidateId!==undefined){
      if(message.platform!=='baijiahao'||message.verifyOnly!==true||message.openOnly||message.confirmedNoDraft||
        message.repair||message.requireDraftId||!baijiahaoEditor(message.candidateId)){
        throw Error('仅支持只读核对百家号草稿编号')
      }
      // A delayed receipt always outranks an unverified hint. Do not
      // accept arbitrary IDs for tasks that never reached the platform.
      if(prior||storedReceiptId)message={...message,candidateId:undefined}
      else if(!saved?.needsCheck&&!saved?.pending)throw Error('没有待确认的百家号分发记录')
    }
    // A timed-out Baijiahao save may already be in the draft box even
    // though it never returned an article_id. A login retry stays read-only.
    const searchBjh=message.platform==='baijiahao'&&!prior&&!storedReceiptId&&
      !message.openOnly&&!message.requireDraftId&&(message.verifyOnly||saved?.pending||saved?.needsCheck)
    if(searchBjh){
      // A stale tab may still offer a retry. A lookup hint can only cause
      // another read, never authorize a second write or stand in for a receipt.
      const reset=message.resetCandidate===true&&message.verifyOnly===true&&!message.confirmedNoDraft
      const remembered=saved?.pending?saved.candidateId:saved?.result?.candidateId
      const candidate=message.candidateId??(!reset&&baijiahaoEditor(remembered)?remembered:undefined)
      const retry=!!message.confirmedNoDraft&&!candidate&&!message.verifyOnly
      message={...message,candidateId:candidate,verifyOnly:!retry,confirmedNoDraft:retry,checkBeforeRetry:retry}
    }
    if(message.requireDraftId&&!message.verifyOnly&&!resumeYuque&&!resumeReddit)throw Error('已记录草稿，请核对原稿')
    if(storedReceiptId&&!resumeYuque&&!resumeReddit)message={...message,verifyOnly:true,confirmedNoDraft:false}
    // A lookup without an ID must be tied to an interrupted handoff. Never
    // use a caller-provided ID as evidence that a draft was written.
    const interruptedLookup=['dingtalk','tencentdocs','microsoft','netease','sohu'].includes(message.platform)&&
      !!(saved?.needsCheck||saved?.pending)&&!message.requireDraftId
    if(mediaManagement(message.platform)){
      const retry=interruptedLookup&&!storedReceiptId&&message.confirmedNoDraft===true&&!message.verifyOnly
      message={...message,checkBeforeRetry:retry}
    }
    // The Volcengine adapter can also recover its own older, account-bound
    // receipt. Never trust a caller ID when neither store has a checkpoint.
    const searchable=interruptedLookup||['tencent','juejin','volcengine'].includes(message.platform)||searchBjh
    if(searchable&&!storedReceiptId&&message.receiptId)message={...message,receiptId:undefined}
    const verifyReceipt=message.verifyOnly&&tracksDraftId(message.platform)&&(!searchable||!!storedReceiptId)
    if(message.platform==='zhihu'&&message.verifyOnly&&!saved)throw new Error('未找到这次知乎分发记录，请在原浏览器核对草稿箱')
    const readOnly = verifyReceipt || message.verifyOnly && (searchable||['oschina','douyin','x','xiaohongshu','infoq','zhihu','51cto'].includes(message.platform))
    if (verifyReceipt||resumeYuque||resumeReddit) {
      // Older completed receipts kept only the exact editor URL.
      const storedId=prior?.url.match(/^https:\/\/baijiahao\.baidu\.com\/builder\/rc\/edit\?type=news&article_id=([1-9]\d{0,24})$/)?.[1]
      const id=storedReceiptId||storedId
      if (saved?.result?.url && !recheck) { active.delete(key);return }
      if(prior&&(!storedId||id!==storedId))throw new Error('百家号草稿编号不一致，已停止核对')
      savedDraft=prior
      if (!id) throw new Error('没有可核对的草稿编号，请先核对平台草稿箱')
      message={...message,receiptId:id,coverUri:saved?.coverUri}
      // A restart during a check must not leave the previous attempt's
      // failure as the only visible receipt for the new attempt.
      if(!prior&&attempt.attempt&&attempt.attempt!==saved.attempt){
        await saveCheckpoint(key,{...attempt,receiptId:id,...(postBoard?{postBoard}:{}),...draftProof(),...(uploadHash?{uploadHash}:{}),...(saved.coverUri?{coverUri:saved.coverUri}:{}),
          needsCheck:true,result:{error:'原稿核对已中断，请继续核对'}})
      }
      if(message.platform==='baijiahao')message={...message,numbered:saved.result?.numbered}
    }
    if (message.verifyOnly && !readOnly) throw new Error('当前平台不支持从草稿箱核对稿件')
    const blockedLookup = message.platform === '51cto' && ctoLookupBlocked(saved?.result?.error)
    if(!context.resume && message.platform==='51cto' && (
      (readOnly && blockedLookup && /草稿箱.*HTTP 567/.test(saved.result.error)) ||
      (saved?.result?.waitForEditor && !!saved.result.lookupOnly===!!message.verifyOnly)
    )){
      if(await queueCto(key,origin,context.windowId,message)){
        await chrome.storage.local.set({[key]:{...attempt,result:{error:saved.result.error,waitForEditor:true,lookupOnly:!!readOnly},needsCheck:!!readOnly}})
        active.delete(key)
        return
      }
    }
    if ((saved?.result && !saved.result.error && !recheck) || (blockedLookup && !readOnly) || ((saved?.pending || saved?.needsCheck) && !message.confirmedNoDraft && !readOnly && !message.repair)) {
      active.delete(key)
      return
    }
    if (!verifyReceipt&&!resumeYuque&&!resumeReddit) {
      preparing=Object.hasOwn(techSites,message.platform)
      await chrome.storage.local.set({[key]:{...attempt,pending:true,...(preparing?{stage:'preparing'}:{}),
        ...(retainBeforeId?draftProof():{}),
        ...(message.candidateId?{candidateId:message.candidateId}:{})}})
    }
    if(context.resume)await dequeueCto(key)
  } catch (error) {
    active.delete(key)
    throw error
  }
  async function run() {
    let result,unconfirmed=false
    let receiptId=(message.verifyOnly||['yuque','reddit'].includes(message.platform)&&message.repair)&&tracksDraftId(message.platform)?message.receiptId:undefined
    let coverUri=receiptId&&message.coverUri
    let suspendedUpload
    try {
      const checkpoint=tracksDraftId(message.platform)&&message.platform!=='baijiahao'?async(id,uri,hash,plan,tables)=>{
        if(receiptId&&id!==receiptId)throw new Error('草稿编号不一致，已停止核对')
        const board=message.platform==='reddit'&&!message.verifyOnly?message.destination?.id:undefined
        const nextBoard=board==='@me'?board:redditBoard(board)
        const yuque=message.platform==='yuque'
        // Document IDs exist before uploads. Bind the final image order
        // to that ID in the same durable write that retires Yuque's cursor.
        const documentProof=(yuque||message.platform==='feishu')&&plan?.mediaDigest!==undefined
        if(documentProof&&(message.verifyOnly||receiptId!==id||hash!==null||
          typeof plan.mediaDigest!=='string'||!/^[a-f0-9]{64}$/.test(plan.mediaDigest)||
          mediaDigest&&mediaDigest!==plan.mediaDigest))throw Error('文档配图校验记录不符，请核对原文档')
        if(!documentProof&&receiptId===id&&(!nextBoard||postBoard===nextBoard)&&!(yuque&&message.rejectedPreview&&!uploadHash&&!suspendedUpload&&/^[a-f0-9]{64}$/.test(hash))){
          // A failed preview conversion may restore only the very same
          // checkpoint closed by this invocation, never a prior save.
          if(message.platform!=='yuque'||hash!==null&&(!suspendedUpload||hash!==suspendedUpload))return
        }
        const nextHash=yuque?hash:undefined
        const closing=yuque&&hash===null
        receiptId=id
        coverUri=uri
        if(!yuque&&!digestOnly&&Object.hasOwn(mediaProofNames,message.platform)&&typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))mediaDigest=hash
        if(digestOnly){
          if(!/^[a-f0-9]{64}$/.test(hash))throw Error('缺少草稿校验值，请核对平台草稿箱')
          bodyDigest=hash
          picturePlan=readPicturePlan(plan,message.platform)
          tableDigest=redditDigest(tables)
        }
        const record={...attempt,receiptId:id,...(nextBoard?{postBoard:nextBoard}:{}),...draftProof(),...(nextHash?{uploadHash:nextHash}:{}),...(uri?{coverUri:uri}:{}),needsCheck:true,result:{error:interrupted}}
        // Do not allow a worker/browser restart to expose the old writable
        // checkpoint after sending the PUT. If storage fails, stop before it.
        if(documentProof)record.mediaDigest=plan.mediaDigest
        // Conversion failed before the PUT. A later, explicit resume may
        // re-upload the same bytes under new URLs in the same blank doc.
        if(nextHash)delete record.mediaDigest
        try{await saveCheckpoint(key,record,{durable:closing||documentProof})}
        catch(error){
          if(closing)throw Error('无法保存本地续传记录，尚未提交语雀正文，请释放存储空间后续传')
          if(documentProof)throw Error('无法保存飞书配图校验记录，已停止替换图片，请核对原文档')
          throw error
        }
        if(documentProof||nextHash)mediaDigest=record.mediaDigest
        if(nextBoard)postBoard=nextBoard
        if(yuque){
          suspendedUpload=closing?uploadHash:undefined
          uploadHash=nextHash
        }
      }:message.platform==='baijiahao'?async(id,receipt)=>{
        receiptId=id
        await saveConfirmed(key,{...attempt,receiptId:id,result:receipt,...draftProof()})
      }:undefined
      if(retainBeforeId&&!message.verifyOnly)checkpoint.beforeSave=async hash=>{
        // A lost save reply may leave no number. Keep the ordered media
        // digest before the POST so same-title lookups can still use it.
        if(!hash&&!mediaDigest)return
        const name=mediaProofNames[message.platform]
        if(hash!==undefined&&!/^[a-f0-9]{64}$/.test(hash))throw Error('无法校验'+name+'配图，未提交草稿')
        mediaDigest=hash
        try{await chrome.storage.local.set({[key]:{...attempt,pending:true,...draftProof()}})}
        catch{throw Error('无法保存'+name+'配图记录，未提交草稿，请释放存储空间后重试')}
      }
      // These three APIs only create a draft on the final POST. The
      // pre-save marker must be closed on disk before that request. A
      // worker restart can lose both in-memory and session-only receipts.
      if(preparing)checkpoint.beforeSave=async()=>{
        if(!preparing)throw Error(interrupted)
        try{await chrome.storage.local.set({[key]:{...attempt,pending:true}})}
        catch{throw Error('无法更新本地分发记录，未提交草稿，请释放存储空间后重试')}
        preparing=false
      }
      if(message.platform==='51cto')message={...message,[ctoReceiptKey]:key}
      result = await deliver(message, (percent,label) => { job.progress = {percent,label} },checkpoint)
      if(savedDraft&&result?.url!==savedDraft.url)throw new Error('未能核对原草稿，已保留原编辑地址')
      if(receiptId&&!sameDraft(message.platform,receiptId,result?.url))throw new Error('草稿编号与原记录不符，请核对平台草稿箱')
    } catch (error) {
      unconfirmed=error.needsCheck===true
      result = savedDraft?{...savedDraft,verificationWarning:error.message||'未能完成草稿核对'}:{error:error.message || '分发失败'}
      if(message.platform==='baijiahao'&&!savedDraft&&!receiptId){
        const candidate=message.candidateId??error.candidateId
        if(baijiahaoEditor(candidate))result.candidateId=candidate
      }
      if (tracksDraftId(message.platform)) {
        receiptId=receiptId||error.receiptId
        coverUri=coverUri||error.coverUri
      }
      if(message.platform==='51cto' && !context.resume &&
        (error.code==='CTO_ENTRY_BLOCKED'&&!message.verifyOnly || error.code==='CTO_LIST_BLOCKED'&&message.verifyOnly)){
        if(await queueCto(key,origin,context.windowId,message)){
          result.waitForEditor=true
          result.lookupOnly=!!message.verifyOnly
        }
      }
    }
    // These adapters track remote IDs independently and always verify a
    // saved ID first. A login failure during readback must allow login retry.
    const loginRequired=(column||['reddit','stackoverflow','cnblogs','modelscope','aistudio','oschina','x','douyin','huaweidev','googledev','microsoft','sohu','netease'].includes(message.platform))&&/^(?:请登录|请连接 Notion)/.test(result?.error||'')
    const needsCheck=Boolean(!loginRequired&&result?.error && (unconfirmed || message.verifyOnly || message.repair || /核对.*草稿箱|尚未确认|未确认保存|未收到.*草稿编号/.test(result.error)))
    if(preparing&&attempt.attempt&&result?.error&&!needsCheck&&!receiptId)
      result={...result,beforeSaveAttempt:attempt.attempt}
    const keepProof=result?.error||result?.verificationWarning
    const record={...attempt,result,needsCheck,...(postBoard&&result?.error?{postBoard}:{}),...(keepProof?draftProof():{}),...(uploadHash&&result?.error?{uploadHash}:{}),...(receiptId?{receiptId}:{}),...(coverUri?{coverUri}:{})}
    if(result?.url||result?.mediaId)await saveConfirmed(key,record)
    else if(receiptId)await saveCheckpoint(key,record)
    else await chrome.storage.local.set({[key]:record})
    active.delete(key)
  }
  const done=run().catch(() => {
    // A failed storage write before submission leaves a durable, retryable
    // preparation marker. Do not pin a misleading terminal error in memory.
    if(preparing)active.delete(key)
    else job.result={error:'无法保存分发回执，请先核对平台草稿箱'}
  })
  if(context.resume||context.waitForResult)await done
}

export async function deliveryStatus(message, origin) {
  const key = jobKey(origin, message.platform, message.taskId)
  const job = active.get(key)
  if (job) return {...attemptOf(job),...(job.result ? {result:job.result} : {progress:job.progress})}
  const saved = readStored(message.platform,await readJobRecord(key))
  const attempt=attemptOf(saved)
  // The writer records an accepted 51CTO ID before closing its tab. If
  // the worker stopped there, recover only that exact origin's receipt.
  if(message.platform==='51cto'&&(!saved||saved.pending===true&&!saved.result)){
    const cacheKey='community:51cto:'+message.taskId
    const copy=(await chrome.storage.local.get(cacheKey))[cacheKey]
    if(copy?.accepted===true&&copy.jobKey===key&&attemptOf(copy).attempt&&
      (!saved||copy.attempt===attempt.attempt)){
      let link
      try{link=draftLink('51cto',copy.url)}catch{/* No valid server ID. */}
      if(link&&link.url===copy.url)return {attempt:copy.attempt,result:{url:link.url}}
    }
  }
  if (saved?.pending) return {...attempt,result:{error:interrupted,
    ...(message.platform==='baijiahao'&&baijiahaoEditor(saved.candidateId)?{candidateId:saved.candidateId}:{})}}
  if(saved?.result?.error&&storedIdFor(message.platform,saved))
    return {...attempt,result:{...saved.result,hasDraftId:true,...(message.platform==='yuque'&&saved.uploadHash?{canResumeYuque:true}:{})}}
  if(saved?.result?.waitForEditor && !await isCtoQueued(key))return {...attempt,result:{error:saved.result.error}}
  return saved?.result ? {...attempt,result:saved.result} : {unknown:true}
}
