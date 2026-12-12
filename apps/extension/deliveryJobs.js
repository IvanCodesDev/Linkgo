import {ctoLookupBlocked} from './ctoAccess.mjs'
import {queueCto,isCtoQueued,dequeueCto} from './ctoWait.js'
import {setBaijiahaoCover} from './baijiahaoDraft.js'

const active = new Map()
const interrupted = '分发已中断，尚未确认保存结果，请先核对平台草稿箱'

function jobKey(origin, platform, taskId) {
  if (!['oschina','douyin','x','juejin','tencent','51cto','zhihu','xiaohongshu','infoq','csdn','aliyun','huawei','volcengine','primebot','toutiao','baijiahao'].includes(platform) ||
      typeof taskId !== 'string' || !/^[\w-]{1,80}$/.test(taskId)) throw new Error('分发任务编号无效')
  return ['delivery', origin, platform, taskId].join(':')
}

export async function repairBaijiahaoCover(message,origin,windowId){
  const key=jobKey(origin,'baijiahao',message.taskId)
  if(active.has(key))throw new Error('请等待当前任务完成')
  active.set(key,{progress:{percent:100,label:'正在核对独立封面'}})
  try{
    const saved=(await chrome.storage.local.get(key))[key]
    const legacy=saved?.result?.error?.match(/^百家号未确认保存，请先核对平台草稿箱。草稿编号 ([1-9]\d{0,24})。(.*)$/s)
    const receipt=legacy?{
      url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+legacy[1],
      verificationWarning:legacy[2]||'尚未完成内容核对'
    }:saved?.result
    const id=receipt?.url?.match(/^https:\/\/baijiahao\.baidu\.com\/builder\/rc\/edit\?type=news&article_id=([1-9]\d{0,24})$/)?.[1]
    if(!id||receipt.url!==message.url||(saved.receiptId&&saved.receiptId!==id))throw new Error('请先核对这篇百家号草稿')
    if(receipt.coverPlacement==='native')return receipt
    const updated=await setBaijiahaoCover(id,message.title,message.source,!!message.openOnly,windowId)
    const result={...receipt,...updated}
    if(!updated.coverWarning)delete result.coverWarning
    await chrome.storage.local.set({[key]:{receiptId:id,needsCheck:false,result}})
    return result
  }finally{active.delete(key)}
}

export async function startDelivery(message, origin, deliver, context={}) {
  const key = jobKey(origin, message.platform, message.taskId)
  if (active.has(key)) {
    if(context.cancelWait)throw new Error('本次任务已开始处理，请查看分发结果')
    return
  }
  const job = {progress:{percent:30,label:'准备分发'}}
  active.set(key, job)
  try {
    const saved = (await chrome.storage.local.get(key))[key]
    if(context.cancelWait){
      if(message.platform!=='51cto')throw new Error('该任务没有待恢复的 51CTO 草稿')
      if(saved?.result?.waitForEditor){
        await dequeueCto(key)
        await chrome.storage.local.set({[key]:{result:{error:saved.result.error},needsCheck:!!saved.needsCheck}})
      }
      active.delete(key)
      return
    }
    if(context.resume && !(saved?.result?.waitForEditor && await isCtoQueued(key))){
      active.delete(key)
      return
    }
    if(!context.resume && saved?.result?.waitForEditor && await isCtoQueued(key)){
      active.delete(key)
      return
    }
    const recheck=message.platform==='baijiahao' && message.verifyOnly && saved?.result?.verificationWarning
    // A repair is an explicit write to an existing draft. Read-only checks
    // and retries must never turn into repairs, or vice versa.
    if(message.repair && (!['infoq','xiaohongshu','douyin','x'].includes(message.platform)||message.verifyOnly||
        message.confirmedNoDraft||message.openOnly||!saved?.result?.error||!saved.needsCheck)){
      throw new Error('尚无可修复的分发回执，请先核对草稿箱')
    }
    if(message.platform==='baijiahao' && saved?.receiptId)message={...message,verifyOnly:true}
    const verifyReceipt=message.verifyOnly && ['primebot','toutiao','baijiahao'].includes(message.platform)
    const readOnly = verifyReceipt || message.verifyOnly && ['oschina','douyin','x','juejin','volcengine','xiaohongshu','infoq','tencent','51cto'].includes(message.platform)
    if (verifyReceipt) {
      const id=saved?.receiptId || saved?.result?.error?.match(/草稿编号 ([a-zA-Z0-9_-]{1,80})(?:\s|。|$)/)?.[1]
      if (saved?.result?.url && !recheck) { active.delete(key);return }
      if (!id) throw new Error('没有可核对的草稿编号，请先核对平台草稿箱')
      message={...message,receiptId:id,coverUri:saved?.coverUri}
      if(message.platform==='baijiahao')message={...message,numbered:saved.result?.numbered,savedCoverPlacement:saved.result?.coverPlacement,savedCoverWarning:saved.result?.coverWarning}
    }
    if (message.verifyOnly && !readOnly) throw new Error('当前平台不支持从草稿箱核对稿件')
    const blockedLookup = message.platform === '51cto' && ctoLookupBlocked(saved?.result?.error)
    if(!context.resume && message.platform==='51cto' && (
      (readOnly && blockedLookup && /草稿箱.*HTTP 567/.test(saved.result.error)) ||
      (saved?.result?.waitForEditor && !!saved.result.lookupOnly===!!message.verifyOnly)
    )){
      if(await queueCto(key,origin,context.windowId,message)){
        await chrome.storage.local.set({[key]:{result:{error:saved.result.error,waitForEditor:true,lookupOnly:!!readOnly},needsCheck:!!readOnly}})
        active.delete(key)
        return
      }
    }
    if ((saved?.result && !saved.result.error && !recheck) || (blockedLookup && !readOnly) || ((saved?.pending || saved?.needsCheck) && !message.confirmedNoDraft && !readOnly && !message.repair)) {
      active.delete(key)
      return
    }
    if (!verifyReceipt) await chrome.storage.local.set({[key]:{pending:true}})
    if(context.resume)await dequeueCto(key)
  } catch (error) {
    active.delete(key)
    throw error
  }
  async function run() {
    let result
    let receiptId
    let coverUri
    try {
      const checkpoint=message.platform==='baijiahao'?async(id,receipt)=>{
        receiptId=id
        await chrome.storage.local.set({[key]:{receiptId:id,result:receipt}})
      }:undefined
      result = await deliver(message, (percent,label) => { job.progress = {percent,label} },checkpoint)
      if(message.platform==='baijiahao' && result?.verificationWarning)receiptId=receiptId||message.receiptId
    } catch (error) {
      result = {error:error.message || '分发失败'}
      if (['primebot','toutiao','baijiahao'].includes(message.platform)) {
        receiptId=error.receiptId || (message.verifyOnly && message.receiptId)
        coverUri=error.coverUri || (message.verifyOnly && message.coverUri)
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
    const loginRequired=['oschina','x','douyin'].includes(message.platform)&&/^请登录/.test(result?.error||'')
    const needsCheck=Boolean(!loginRequired&&result?.error && (message.verifyOnly || message.repair || /核对.*草稿箱|尚未确认|未确认保存|未收到.*草稿编号/.test(result.error)))
    await chrome.storage.local.set({[key]:{result,needsCheck,...(receiptId?{receiptId}:{}),...(coverUri?{coverUri}:{})}})
    active.delete(key)
  }
  const done=run().catch(() => {job.result={error:'无法保存分发回执，请先核对平台草稿箱'}})
  if(context.resume)await done
}

export async function deliveryStatus(message, origin) {
  const key = jobKey(origin, message.platform, message.taskId)
  const job = active.get(key)
  if (job) return job.result ? {result:job.result} : {progress:job.progress}
  const saved = (await chrome.storage.local.get(key))[key]
  if (saved?.pending) return {result:{error:interrupted}}
  if(saved?.result?.waitForEditor && !await isCtoQueued(key))return {result:{error:saved.result.error}}
  return saved?.result ? {result:saved.result} : {unknown:true}
}
