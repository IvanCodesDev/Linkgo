import {cleanBody, type Draft} from './data'
import {fetchSourceImage,type CapturedArticle} from './sourceArticle'
import {isArticleCdn} from '../../extension/articleCdn.mjs'
import {checkHeadingStructure,distributionMarkdown,renderDraftBody} from './markdown'
import {hasFormula} from './formulaSyntax'
import {reportProgress,type DeliveryProgress} from './deliveryProgress'
import {withDeliverySession} from './deliverySession'
import {baijiahaoReceipt,preparingDelivery,reserveDelivery,saveTaskResult,type DeliveryOptions,type ExistingTarget,type DeliveryResult,type Target,type LocalTask,type TaskSummary} from './tasks'

type Reply = {version?:string,socialRepair?:boolean,coverWarning?:string,baijiahaoCoverTab?:boolean,baijiahaoCover?:boolean,verificationWarning?:string,baijiahaoReadback?:boolean,lookupOnly?:boolean,waitForEditor?:boolean,deliveryJobs?:boolean,zhihuCover?:boolean,coverPlacement?:"native"|"firstImage"|"pending"|"editor",data?:string,mediaId?:string,platforms?:string[],quietDelivery?:boolean,backgroundDelivery?:boolean,progressStream?:boolean,wechatJobs?:boolean,wechatEditor?:boolean,wechatPageSave?:boolean,opened?:boolean,url?:string,error?:string,progress?:DeliveryProgress,result?:Reply,unknown?:boolean}
type StreamMessage={progress?:DeliveryProgress,result?:Reply}
type ExtensionPort={
  postMessage:(message:unknown)=>void
  disconnect:()=>void
  onMessage:{addListener:(listener:(message:StreamMessage)=>void)=>void}
  onDisconnect:{addListener:(listener:()=>void)=>void}
}
type ExtensionRuntime = {
  connect?:(id:string,options:{name:string})=>ExtensionPort
  sendMessage:(id:string,message:unknown,callback:(result?:Reply)=>void)=>void
  lastError?:{message?:string}
}

async function imageSource(src:string,platform:Target,isFormula:boolean){
  if(['oschina','douyin','x','wechat','volcengine','primebot','tencent','csdn','toutiao','baijiahao','infoq','xiaohongshu'].includes(platform) && src.startsWith('data:image/svg+xml')){
    const {imageFile}=await import('./sendWechat')
    const blob=await imageFile(src,isFormula&&platform!=='douyin'&&platform!=='x'?1:2)
    if(typeof blob!=='string')return readImage(blob)
  }
  const url=new URL(src,location.href)
  if(isArticleCdn(url)&&!url.hostname.endsWith('.csdnimg.cn')){
    return readImage(await fetchSourceImage(url.href,AbortSignal.timeout(22000)))
  }
  if(url.origin!==location.origin)return url.href
  const response=await fetch(url)
  if(!response.ok)throw new Error('无法读取稿件图片')
  const blob=await response.blob()
  if(!blob.type.startsWith('image/'))throw new Error('稿件包含无法读取的图片')
  return readImage(blob)
}
// Share local file reads within this one immutable snapshot. Rasterization of
// formulas depends on the target, so SVG variants must stay separate.
export function taskImages(read=imageSource){
  const files=new Map<string,Promise<string>>()
  // One limit for the whole task, including platform-specific SVG canvases.
  const waiting:Array<()=>void>=[]
  let active=0
  async function prepare(src:string,platform:Target,formula:boolean){
    if(active===4)await new Promise<void>(resume=>waiting.push(resume))
    else active++
    try{return await read(src,platform,formula)}
    finally{
      const next=waiting.shift()
      if(next)next()
      else active--
    }
  }
  return (src:string,platform:Target,formula:boolean)=>{
    if(src.startsWith('data:image/svg+xml'))return prepare(src,platform,formula)
    let pending=files.get(src)
    if(!pending){
      pending=prepare(src,platform,formula)
      files.set(src,pending)
    }
    return pending
  }
}
function readImage(blob:Blob){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(String(reader.result))
    reader.onerror=()=>reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export const targets={
  oschina:{name:'开源中国',login:'https://www.oschina.net/home/login?goto_page=https%3A%2F%2Fmy.oschina.net%2F',editor:'https://my.oschina.net'},
  douyin:{name:'抖音',login:'https://creator.douyin.com/',editor:'https://creator.douyin.com'},
  x:{name:'X',login:'https://x.com/i/flow/login',editor:'https://x.com'},
  baijiahao:{name:'百家号',login:'https://baijiahao.baidu.com/builder/theme/bjh/login',editor:'https://baijiahao.baidu.com'},
  toutiao:{name:'头条号',login:'https://mp.toutiao.com/auth/page/login',editor:'https://mp.toutiao.com'},
  volcengine:{name:'火山引擎开发者社区',login:'https://developer.volcengine.com/signin/login?redirectURI=%2Farticles%2Fdraft',editor:'https://developer.volcengine.com'},
  primebot:{name:'启元机器人开发者社区',login:'https://dev.primebot.com/api/auth/atomgit/authorize?callback=https%3A%2F%2Fdev.primebot.com%2Fsubmit%2Farticle%3Fsource%3Dlearn',editor:'https://dev.primebot.com'},
  huawei:{name:'华为云开发者社区',login:'https://huaweicloud.atomgit.com/login',editor:'https://huaweicloud.atomgit.com'},
  aliyun:{name:'阿里云开发者社区',login:'https://account.aliyun.com/login/login.htm?oauth_callback=https%3A%2F%2Fdeveloper.aliyun.com%2F',editor:'https://developer.aliyun.com'},
  wechat:{name:'微信公众号',login:'https://mp.weixin.qq.com/',editor:'https://mp.weixin.qq.com'},
  csdn:{name:'CSDN',login:'https://passport.csdn.net/login',editor:'https://editor.csdn.net'},
  juejin:{name:'掘金',login:'https://juejin.cn/login',editor:'https://juejin.cn'},
  tencent:{name:'腾讯云开发者社区',login:'https://cloud.tencent.com/login',editor:'https://cloud.tencent.com'},
  '51cto':{name:'51CTO',login:'https://home.51cto.com/index?reback=https%3A%2F%2Fblog.51cto.com%2F',editor:'https://blog.51cto.com'},
  infoq:{name:'InfoQ',login:'https://account.geekbang.org/infoq/login?redirect=https%3A%2F%2Fxie.infoq.cn%2F',editor:'https://xie.infoq.cn'},
  zhihu:{name:'知乎',login:'https://www.zhihu.com/signin',editor:'https://zhuanlan.zhihu.com'},
  xiaohongshu:{name:'小红书',login:'https://creator.xiaohongshu.com/login',editor:'https://creator.xiaohongshu.com'},
}
export function isTarget(id:string):id is Target{return Object.hasOwn(targets,id)}
type ExtensionStatus={state:'connected',version?:string,socialRepair:boolean,baijiahaoCoverTab:boolean,baijiahaoCover:boolean,baijiahaoReadback:boolean,platforms:string[],deliveryJobs:boolean,zhihuCover:boolean,quietDelivery:boolean,backgroundDelivery:boolean,progressStream:boolean,wechatJobs:boolean,wechatEditor:boolean,wechatPageSave:boolean}|{state:'unreachable'}|{state:'wrongPage'}
const extensionId='egkcbefkcbmbenjgccnggaadcpfejplj'
const runtimeApi=()=>(window as Window & {chrome?:{runtime?:ExtensionRuntime}}).chrome?.runtime
function sendExtensionMessage(message:unknown,connectionError:string){
  const runtime=runtimeApi()
  return new Promise<Reply>((resolve,reject)=>{
    if(!runtime?.sendMessage){reject(new Error(connectionError));return}
    runtime.sendMessage(extensionId,message,reply=>{
      if(runtime.lastError||!reply)reject(new Error(/message length|message size/i.test(runtime.lastError?.message||'')?'稿件超过扩展单次传输大小限制':connectionError))
      else if(reply.error)reject(new Error(reply.error))
      else resolve(reply)
    })
  })
}
export function rememberStudio(){
  if(window.top===window&&['http://127.0.0.1:5176','http://localhost:5176'].includes(location.origin)){
    void sendExtensionMessage({type:'studioReady'},'工作台未连接扩展').catch(()=>{})
  }
}
export async function readSourceArticle(ticket:string){
  const response=await sendExtensionMessage({type:'readArticle',ticket},'无法连接 LinkGo 扩展，请重新打开原文导入')
  const {article}=response as Reply & {article?:CapturedArticle}
  if(!article)throw new Error('扩展没有返回文章内容，请回到原文重新读取')
  return article
}
export function finishImport(ticket:string){
  return sendExtensionMessage({type:'articleImported',ticket},'无法清理暂存记录')
}
export async function readNotionImage(url:string,blockId:string,spaceId:string){
  const reply=await sendExtensionMessage({type:'importNotionImage',url,blockId,spaceId},'读取受限图片需要 LinkGo 扩展')
  if(!reply.data?.startsWith('data:image/'))throw new Error('未收到 Notion 原图')
  return reply.data
}
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
// Only status reads can time out here. A slow draft write must never be
// repeated just because the workbench stopped receiving progress.
async function readJobStatus(taskId:string,platform:Target,signal?:AbortSignal){
  signal?.throwIfAborted()
  const message={type:platform==='wechat'?'wechatStatus':'deliveryStatus',taskId,platform}
  let timeout:ReturnType<typeof setTimeout>|undefined
  let cancel:()=>void=()=>{}
  const deadline=new Promise<never>((_,reject)=>{
    cancel=()=>reject(signal?.reason)
    signal?.addEventListener('abort',cancel,{once:true})
    timeout=setTimeout(()=>reject(new Error('读取任务回执超时')),8000)
  })
  try{
    const status=await Promise.race([sendExtensionMessage(message,'暂时无法读取任务回执'),deadline])
    signal?.throwIfAborted()
    return status
  }finally{
    clearTimeout(timeout)
    signal?.removeEventListener('abort',cancel)
  }
}

async function readReceipt(taskId:string,platform:Target,onProgress:(value:DeliveryProgress)=>void):Promise<Reply|null>{
  let interruptions=0
  let last='',since=Date.now()
  for(;;){
    let status:Reply
    try{
      status=await readJobStatus(taskId,platform)
      interruptions=0
    }catch{
      if(++interruptions>=3)throw new Error('分发回执暂时不可用，请恢复扩展连接后核对结果')
      await pause(1000)
      continue
    }
    if(status.result)return status.result
    if(status.unknown)return null
    if(!status.progress)throw new Error('分发任务回执格式无效')
    const step=JSON.stringify(status.progress)
    if(step!==last){last=step;since=Date.now()}
    // Never re-submit on timeout. A later Check can still read the result.
    if(status.progress.percent>=80 && Date.now()-since>180000)
      throw new Error('平台长时间未返回保存结果，请核对草稿箱')
    onProgress(status.progress)
    await pause(750)
  }
}
async function sendJob(message:{taskId:string,platform:Target,confirmedNoDraft:boolean},onProgress:(value:DeliveryProgress)=>void){
  let startError:unknown
  const {taskId,platform}=message
  try{await sendExtensionMessage({...message,type:platform==='wechat'?'wechatStart':'deliveryStart'},'扩展没有确认接收分发任务')}
  catch(error){startError=error}
  const result=await readReceipt(taskId,platform,onProgress)
  if(!result)throw startError??new Error('未收到任务回执，请先核对平台草稿箱')
  if(result.error&&!result.waitForEditor)throw new Error(result.error)
  return result
}
// A reload loses the page's progress listener but the extension can still
// finish the job. Read only its existing receipt, never initiate a delivery.
export async function syncDetachedDelivery(task:LocalTask|TaskSummary,platform:Target,signal?:AbortSignal){
  const pending=task[platform]
  if(pending?.state==='sending'&&pending.preparing)return
  const reply=await readJobStatus(task.id,platform,signal)
  if(!reply.result)return reply.progress
  const receipt=reply.result
  let result:DeliveryResult
  if(platform==='51cto'&&receipt.waitForEditor){
    result={state:'waitingEditor',lookupOnly:receipt.lookupOnly,message:receipt.error||'等待写作页恢复'}
  }else if(receipt.error){
    result={state:'error',message:receipt.error}
  }else{
    result=savedDraft(receipt,platform)
    if('hasCover' in task?task.hasCover:task.article.cover)result.coverPlacement=receipt.coverPlacement??(['wechat','juejin','primebot','huawei','toutiao'].includes(platform)?'native':'firstImage')
  }
  await saveTaskResult({...task,[platform]:result},platform,pending?.state==='sending'?pending:'sending')
}

export async function syncWaitingCto(task:LocalTask|TaskSummary,signal?:AbortSignal){
  if(task['51cto']?.state!=='waitingEditor')return
  const id=task.id
  const status=await readJobStatus(id,'51cto',signal)
  if(status.progress)return status.progress
  if(status.result?.waitForEditor)return
  let result:DeliveryResult
  if(status.result?.url){
    result=savedDraft(status.result,'51cto')
    if('hasCover' in task?task.hasCover:task.article.cover)result.coverPlacement='firstImage'
  }else result={state:'error',message:status.result?.error||'未收到草稿回执，请核对平台草稿箱'}
  await saveTaskResult({...task,'51cto':result},'51cto','waitingEditor')
}
export async function stopWaitingCto(task:LocalTask){
  await sendExtensionMessage({type:'ctoCancelWait',platform:'51cto',taskId:task.id},'无法停止等待，请检查扩展连接')
  await syncWaitingCto(task)
}
export async function recoverWechatTask(task:LocalTask){
  const previous=task.wechat
  if(previous?.state==='sending'&&previous.preparing)return
  const expected=previous?.state==='sending'?previous:previous?.state??null
  const extension=await checkExtension()
  if(extension.state==='wrongPage')throw new Error('请在独立标签页打开本机 5176 端口的工作台')
  if(extension.state==='unreachable')throw new Error('工作台尚未连上扩展，请刷新当前标签页后重试')
  if(!extension.wechatJobs||!extension.wechatEditor)throw new Error('当前加载的扩展不支持公众号回执和编辑页，请加载 LinkGo 0.3.5 或更高版本')
  try{
    const reply=await readReceipt(task.id,'wechat',value=>reportProgress(task.id,'wechat',value))
    if(reply?.error){
      await saveTaskResult({...task,wechat:{state:'error',message:reply.error}},'wechat',expected)
      return
    }
    if(!reply?.mediaId){
      const message='扩展没有这条任务的回执，请先核对公众号草稿箱'
      if(task.wechat?.state!=='sending')throw new Error(message)
      await saveTaskResult({...task,wechat:{state:'error',message}},'wechat',task.wechat)
      return
    }
    const recovered:LocalTask={...task,wechat:{state:'created',mediaId:reply.mediaId,coverPlacement:task.article.cover?'native':undefined}}
    await saveTaskResult(recovered,'wechat',expected)
  }finally{reportProgress(task.id,'wechat')}
}
function savedDraft(reply:Reply,platform:Target):Extract<DeliveryResult,{state:'created'}>{
  if((platform==='douyin'||platform==='x')&&reply.mediaId?.startsWith(platform+'-'))return {state:'created',mediaId:reply.mediaId}
  if((platform==='wechat'||platform==='xiaohongshu')&&reply.mediaId)return {state:'created',mediaId:reply.mediaId}
  if(reply.url){
    if(platform==='baijiahao'){
      const url=new URL(reply.url)
      const id=url.searchParams.get('article_id')
      if(url.origin!==targets.baijiahao.editor||url.pathname!=='/builder/rc/edit'||url.searchParams.get('type')!=='news'||!id||!/^[1-9]\d{0,24}$/.test(id))throw new Error('百家号草稿编辑地址无效')
      return {state:'created',url:targets.baijiahao.editor+'/builder/rc/edit?type=news&article_id='+id,verificationWarning:reply.verificationWarning,coverWarning:reply.coverWarning}
    }
    const origin=new URL(reply.url).origin
    if(origin===targets[platform].editor||platform==='tencent'&&origin==='https://developer.cloud.tencent.com')return {state:'created',url:reply.url}
  }
  throw new Error('未收到草稿编号，请核对平台草稿箱')
}
export async function repairBaijiahaoCover(task:LocalTask,openOnly=false){
  const saved=task.baijiahao
  if(saved?.state!=='created'||!saved.url||!task.article.cover||saved.coverPlacement==='native')return
  const extension=await checkExtension()
  if(extension.state!=='connected'||!extension.baijiahaoCoverTab)throw new Error('请重新加载 LinkGo 扩展后再补封面')
  const source=await imageSource(task.article.cover,'baijiahao',false)
  const reply=await sendExtensionMessage({type:'baijiahaoCover',openOnly,taskId:task.id,url:saved.url,title:task.article.title,source},'未收到封面保存结果，请先查看原草稿')
  if(reply.url!==saved.url||reply.coverPlacement!=='native'&&reply.coverPlacement!=='editor')throw new Error('未确认独立封面已保存')
  await saveTaskResult({...task,baijiahao:{...saved,coverPlacement:reply.coverPlacement,coverWarning:reply.coverWarning}},'baijiahao','created')
}
export async function recoverDelivery(task:LocalTask,platform:Target,openOnly=false){
  const previous=task[platform]
  if(previous?.state==='sending'&&previous.preparing)return
  if(platform==='wechat')return recoverWechatTask(task)
  const extension=await checkExtension()
  if(openOnly&&(extension.state!=='connected'||!extension.baijiahaoReadback))return
  if(extension.state!=='connected'||!extension.deliveryJobs)throw new Error('读取平台回执需要连接新版 LinkGo 扩展')
  try{
    const receipt=await readReceipt(task.id,platform,value=>reportProgress(task.id,platform,value))
    if(!receipt&&platform==='zhihu'&&task.zhihu?.state==='error')throw new Error('当前没有可核对的知乎分发回执，已保留上次结果')
    if(['oschina','douyin','x','juejin','xiaohongshu','infoq','tencent','51cto','volcengine','primebot','toutiao','baijiahao'].includes(platform)&&(!receipt||receipt.error||platform==='baijiahao'&&receipt.verificationWarning)&&task.article.targets.includes(platform)){
      return await deliver({...task},platform,{mode:'verify',openOnly})
    }
    const result:DeliveryResult=!receipt||receipt.error?
      {state:'error',message:receipt?.error||'扩展没有这条任务的回执，请先核对平台草稿箱'}:savedDraft(receipt,platform)
    if(result.state==='created'&&task.article.cover)result.coverPlacement=receipt?.coverPlacement??(platform==='juejin'?'native':'firstImage')
    await saveTaskResult({...task,[platform]:result},platform,previous?.state==='sending'?previous:previous?.state??null)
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
export function checkExtension():Promise<ExtensionStatus>{
  return probing??=probeExtension().finally(()=>{probing=undefined})
}
async function probeExtension():Promise<ExtensionStatus>{
  if(!['http://127.0.0.1:5176','http://localhost:5176'].includes(location.origin)||window.top!==window)return {state:'wrongPage'}
  let timeout:number|undefined
  try{
    const reply=await Promise.race([
      sendExtensionMessage({type:'capabilities'},'扩展未响应'),
      new Promise<never>((_,reject)=>{timeout=window.setTimeout(()=>reject(new Error('扩展未响应')),5000)})
    ])
    return Array.isArray(reply.platforms)?{state:'connected',version:reply.version,socialRepair:reply.socialRepair===true,baijiahaoCoverTab:reply.baijiahaoCoverTab===true,baijiahaoCover:reply.baijiahaoCover===true,baijiahaoReadback:reply.baijiahaoReadback===true,platforms:reply.platforms,deliveryJobs:reply.deliveryJobs===true,zhihuCover:reply.zhihuCover===true,quietDelivery:reply.quietDelivery===true,backgroundDelivery:reply.backgroundDelivery===true,progressStream:reply.progressStream===true,wechatJobs:reply.wechatJobs===true,wechatEditor:reply.wechatEditor===true,wechatPageSave:reply.wechatPageSave===true}:{state:'unreachable'}
  }catch{return {state:'unreachable'}}
  finally{window.clearTimeout(timeout)}
}
export function allDraftsReady(task:LocalTask){
  return !task.cancelledAt && task.article.targets.length>0 && task.article.targets.every(id=>isTarget(id)&&task[id]?.state==='created')
}

// Older tasks only have a platform message. Match explicit session failures,
// never suggestions to check permissions, editor readiness or a draft box.
export function needsLogin(message:string){
  return /^(?:请(?:先|重新)?(?:在当前浏览器)?登录|尚未登录|未登[录陆]|会话(?:已)?过期)|(?:请重新登录|请先登[录陆]|登录(?:已)?失效|未登[录陆])|(?:not logged in|login required|HTTP 401\b)/i.test(message)
}

export function failureKind(message:string){
  if(/知乎要求绑定手机号/.test(message))return 'phone'
  if(needsLogin(message))return 'login'
  if(/HTTP (?:403|451|567)\b|拒绝访问|拒绝操作|拒绝(?:保存|创建|上传|草稿请求)|没有.*权限|未开通.*权限|尚未开通.*权限/.test(message))return 'denied'
  if(/回执暂时不可用|未确认保存|未确认.*结果|核对.*草稿箱|未收到.*草稿编号|回执中断/.test(message))return 'unconfirmed'
  if(/编辑器未就绪|写作页未就绪|未能打开文章编辑器/.test(message))return 'editor'
  return 'other'
}

export async function openSavedDraft(task:LocalTask,platform:Target){
  const saved=task[platform]
  if(saved?.state!=='created')return
  let editorError:string|undefined
  try{
    const extension=await checkExtension()
    if(extension.state!=='connected')throw new Error('请在已连接 LinkGo 扩展的工作台打开编辑页')
    if(platform==='wechat'&&!extension.wechatEditor)throw new Error('请更新 LinkGo 扩展后打开公众号草稿')
    if(!extension.quietDelivery)throw new Error('请重新加载 LinkGo 扩展 0.5.2 或更高版本')
    const message=platform==='wechat' && saved.mediaId?{type:'wechatOpenEditor',mediaId:saved.mediaId,title:task.article.title}
      :(platform==='douyin'||platform==='x') && saved.mediaId?{type:'openCreatorDraft',platform,mediaId:saved.mediaId}
      :platform==='xiaohongshu' && saved.mediaId?{type:'openRedDraft',mediaId:saved.mediaId,title:task.article.title}
      :{type:'openLinkedDraft',platform,url:saved.url}
    const reply=await sendExtensionMessage(message,'未收到编辑页打开确认')
    if(!reply.opened)throw new Error('未收到编辑页打开确认')
  }catch(error){editorError=error instanceof Error?error.message:'编辑页打开失败'}
  if(editorError!==saved.editorError)await saveTaskResult({...task,[platform]:{...saved,editorError}},platform)
}

export function extensionIssue(result:DeliveryResult|undefined){
  // Older saved tasks only recorded a description of the previous attempt.
  return result?.state==='error' && (result.reason==='extension'||/请安装或更新 LinkGo 浏览器扩展|请在工作台所在浏览器加载 LinkGo|WECHAT_APP_(ID|SECRET)/i.test(result.message))
}
type FormulaTarget=NonNullable<Parameters<typeof import('./formulaBody').formulaBody>[1]>
// Share only immutable markup within a single delivery. Each destination rewrites its own DOM.
export function taskBodies(article:Draft,render=renderDraftBody,load=()=>import('./formulaBody')){
  let html:string|undefined
  let math:boolean|undefined
  const variants=new Map<'wechat'|'inline',Promise<string>>()
  return async (target?:FormulaTarget)=>{
    const body=html??=render(article)
    if(!target||!(math??=hasFormula(body)))return body
    const key=target==='wechat'?'wechat':'inline'
    let pending=variants.get(key)
    if(!pending){
      pending=load().then(module=>module.formulaBody(body,target))
      variants.set(key,pending)
    }
    return pending
  }
}

export async function deliver(task:LocalTask,platform:Target,requested:DeliveryOptions={},read=taskImages(),prepare=taskBodies(task.article)){
  if(task.cancelledAt)return
  const state=task[platform]
  const claim=state?.state==='sending'&&state.preparing?state:preparingDelivery(requested)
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
  const openOnly=verifyOnly&&!!options.openOnly
  const confirmedNoDraft='confirmedNoDraft' in options&&!!options.confirmedNoDraft
  const repair=options.mode==='repair'
  const article=task.article
  let result:DeliveryResult
  let finished=false
  const prior=verifyOnly&&platform==='baijiahao'&&task.baijiahao?.state==='created'?task.baijiahao:undefined
  const progress=(value:DeliveryProgress)=>{
    if(finished||prior)return
    reportProgress(task.id,platform,value)
    publish(value)
  }
  progress({percent:0,label:'连接扩展'})
  if(!prior&&!pending?.preparing){
    try{
      task[platform]=claim
      if(!await saveTaskResult(task,platform,pending??previous?.state??null)){
        finished=true
        reportProgress(task.id,platform)
        return
      }
    }catch(error){finished=true;reportProgress(task.id,platform);throw error}
  }
  const extension=await checkExtension()
  if(extension.state!=='connected'||!extension.platforms.includes(platform)){
    result={state:'error',reason:'extension',message:extension.state==='connected'?'当前扩展未支持该平台':'工作台尚未连接扩展'}
  }else if(repair&&!extension.socialRepair){
    result={state:'error',reason:'extension',message:'修复原稿需要重新加载 LinkGo 0.5.36 或更新版本'}
  }else if(verifyOnly&&!extension.deliveryJobs){
    result={state:'error',reason:'extension',message:'核对平台草稿需要支持任务回执的 LinkGo 扩展'}
  }else if(!extension.quietDelivery){
    result={state:'error',reason:'extension',message:'后台分发需要 LinkGo 扩展 0.5.2 或更高版本'}
  }else if(platform==='wechat'&&!extension.wechatPageSave){
    result={state:'error',reason:'extension',message:'保存公众号草稿需要 LinkGo 扩展 0.3.6 或更高版本'}
  }else try{
    const fragment=document.createElement('template')
    progress({percent:8,label:'准备正文'})
    const renderMath=platform==='douyin'||platform==='x'||platform==='wechat'||platform==='primebot'||platform==='toutiao'||platform==='baijiahao'||platform==='infoq'||platform==='xiaohongshu'
    fragment.innerHTML=await prepare(renderMath?platform:undefined)
    if(platform==='wechat'){
      for(const el of fragment.content.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')){
        el.style.cssText='display:block;font-weight:600;line-height:1.45;margin:1.4em 0 .6em;font-size:'+['1.65em','1.4em','1.2em','1.12em','1.06em','1em'][Number(el.tagName.slice(1))-1]
      }
      for(const el of fragment.content.querySelectorAll<HTMLElement>('p'))el.style.cssText='margin:0 0 1em;line-height:1.8'
    }
    if(!verifyOnly && fragment.content.querySelector('video,audio,a[download],a[href^="/_linkgo/files/"]'))throw new Error('当前平台暂不支持此稿件中的本地音视频或附件')
    const markers=new Map<string,string>()
    function marker(src:string){
      if(!src)throw new Error('正文含空图片地址')
      if(!markers.has(src))markers.set(src,'linkgoasset'+crypto.randomUUID().replaceAll('-',''))
      return markers.get(src)!
    }
    const formulas=new Set<string>()
    const positions=new Map<string,number[]>()
    let pictureIndex=0
    for(const image of fragment.content.querySelectorAll('img')){
      const src=image.getAttribute('src')||''
      if(renderMath && image.matches('.math-inline[width],.math-display[width]'))formulas.add(src)
      else{
        if(!positions.has(src))positions.set(src,[])
        positions.get(src)!.push(++pictureIndex)
      }
      image.setAttribute('src',marker(src))
    }
    const cover=article.cover?marker(article.cover):undefined
    let markdown=renderMath?'':distributionMarkdown(article.markdown,fragment.innerHTML)
    const nativeCover=platform==='x'||platform==='douyin'||platform==='baijiahao'&&extension.baijiahaoCover&&(!prior||prior.coverPlacement!=='firstImage')||platform==='wechat'||platform==='juejin'||platform==='huawei'||platform==='primebot'||platform==='toutiao'||platform==='zhihu'&&extension.zhihuCover
    let coverFirst=false
    if(cover){
      const walker=document.createTreeWalker(fragment.content,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT)
      while(walker.nextNode()){
        const node=walker.currentNode
        if(node.nodeType===Node.TEXT_NODE && !node.textContent?.trim())continue
        if(node instanceof Element && !node.matches('img,hr,video,audio,table,pre'))continue
        coverFirst=node instanceof Element && node.tagName==='IMG' && node.getAttribute('src')===cover
        break
      }
      if(!nativeCover && !coverFirst){
        const paragraph=document.createElement('p'), image=document.createElement('img')
        image.alt='文章封面'
        image.setAttribute('src',cover)
        paragraph.append(image)
        fragment.content.prepend(paragraph)
        markdown='![文章封面]('+cover+')\n\n'+markdown
      }
    }
    let prepared=0
    const images=await Promise.all(Array.from(markers,async ([src,marker])=>{
      if(verifyOnly&&platform==='juejin'){
        // Older interrupted uploads need to match the original image keys.
        // A missing local file must not block a saved draft ID from being read.
        const original=await read(src,platform,false).catch(()=>null)
        const hash=original?await crypto.subtle.digest('SHA-256',new TextEncoder().encode(original)):undefined
        return {marker,source:'',digest:hash?Array.from(new Uint8Array(hash)).join(','):undefined}
      }
      // Read-back uses stored upload mappings even after the original image has expired.
      const source=verifyOnly&&['oschina','douyin','x','juejin','tencent','51cto','volcengine','primebot','toutiao','baijiahao'].includes(platform)?'':await read(src,platform,formulas.has(src)).catch(()=>{
        const label=positions.has(src)?'正文第 '+positions.get(src)!.join('、')+' 张图片':formulas.has(src)?'公式图片':'封面'
        throw new Error(label+'读取失败，请检查原图后重试')
      })
      progress({percent:10+Math.floor(15*++prepared/markers.size),label:'准备图片 '+prepared+'/'+markers.size})
      return {marker,source,formula:formulas.has(src)}
    }))
    const message={type:'distribute',taskId:task.id,platform,verifyOnly,openOnly,repair,html:fragment.innerHTML,title:article.title,markdown,images,cover,coverFirst,excerpt:article.excerpt}
    if(!renderMath&&message.markdown!==article.markdown)checkHeadingStructure(fragment.content,message.markdown)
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
      const handedOff={state:'sending' as const,attempt:claim.attempt}
      task[platform]=handedOff
      if(!await saveTaskResult(task,platform,claim)){
        finished=true
        reportProgress(task.id,platform)
        return
      }
      claim=handedOff
    }
    progress({percent:30,label:'等待平台处理'})
    const reply=(platform==='wechat'?extension.wechatJobs:extension.deliveryJobs)
      ?await sendJob({...message,confirmedNoDraft},progress)
      :await sendWithProgress(message,extension.progressStream,progress)
    if(platform==='51cto'&&reply.waitForEditor)result={state:'waitingEditor',lookupOnly:reply.lookupOnly,message:reply.error||'写作页暂时无法访问'}
    else{
      result=savedDraft(reply,platform)
      if(cover)result.coverPlacement=reply.coverPlacement??(nativeCover?'native':'firstImage')
    }
  }catch(error){result={state:'error',message:error instanceof Error?error.message:'分发失败'}}
  if(result.state==='error'&&extension.state==='connected'&&!extension.version&&
     (platform==='juejin'&&/signal timed out/i.test(result.message)||platform==='tencent'&&result.message.includes('编辑器未返回可用的图片地址'))){
    result={...result,message:'当前仍在运行旧版扩展，请重新加载 LinkGo 0.5.21 或更高版本后重试'}
  }
  if(platform==='baijiahao'&&result.state==='error'){
    result=baijiahaoReceipt(result.message,!!article.cover)??(prior?{...prior,verificationWarning:result.message}:result)
  }
  finished=true
  task[platform]=result
  try{await saveTaskResult(task,platform,prior?'created':claim)}
  finally{reportProgress(task.id,platform)}
  return result
}

// Only first-time sends that never crossed the extension boundary belong in
// the batch. Checks, repairs and explicitly confirmed retries stay individual.
export function unsentTargets(task:LocalTask){
  if(task.cancelledAt)return []
  return task.article.targets.filter(isTarget).filter(platform=>{
    const result=task[platform]
    const options=result?.state==='sending'?result.preparing:undefined
    return options&&(!options.mode||options.mode==='send')&&!options.confirmedNoDraft
  })
}

export async function sendUnsent(task:LocalTask){
  const selected=unsentTargets(task)
  const read=taskImages()
  const prepare=taskBodies(task.article)
  const results=await Promise.allSettled(selected.map(platform=>deliver({...task},platform,{},read,prepare)))
  for(const result of results)if(result.status==='rejected')throw result.reason
}

export async function sendDraft(article:Draft,onCreated:(id:string)=>void,another?:ExistingTarget[]){
  const selected=[...new Set(article.targets.filter(isTarget))]
  const reservation=await reserveDelivery({...article,body:cleanBody(article.body)},selected,another)
  if('existing' in reservation)return reservation.existing
  const {task}=reservation
  onCreated(task.id)
  await sendUnsent(task)
}
