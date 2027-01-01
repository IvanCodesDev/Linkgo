import type {CapturedArticle} from './sourceArticle'
import type {DeliveryProgress} from './deliveryProgress'
import extensionPackage from '../../extension/manifest.json' with {type:'json'}

export type Reply = {beforeSaveAttempt?:string,integrity?:unknown,reviewPlatforms?:string[],reason?:string,accountPlatforms?:string[],status?:'in'|'out'|'expired'|'unknown',boards?:string[],loginChecks?:string[],loginRequired?:boolean,candidateId?:string,hasDraftId?:boolean,cataloged?:boolean,version?:string,imageBackoff?:boolean,articleExcerpt?:boolean,excerptMismatch?:boolean,excerptMatches?:boolean,excerptLimited?:boolean,infoqReadback?:boolean,redReadback?:boolean,infoqImageRepair?:boolean,infoqPartialImages?:boolean,infoqHeadingOnly?:boolean,socialRepair?:boolean,xBlankDraft?:boolean,yuqueResume?:boolean,notionOutline?:boolean,canResumeYuque?:boolean,canCheckZhihu?:boolean,verificationWarning?:string,baijiahaoHint?:boolean,baijiahaoReadback?:boolean,lookupOnly?:boolean,waitForEditor?:boolean,cachedPictures?:boolean,deliveryJobs?:boolean,zhihuCover?:boolean,coverPlacement?:"native"|"firstImage",data?:string,mediaId?:string,platforms?:string[],quietDelivery?:boolean,backgroundDelivery?:boolean,progressStream?:boolean,wechatJobs?:boolean,wechatEditor?:boolean,wechatPageSave?:boolean,opened?:boolean,url?:string,error?:string,progress?:DeliveryProgress,result?:Reply,unknown?:boolean}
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

export const extensionId='egkcbefkcbmbenjgccnggaadcpfejplj'
export function bundledStudio(){
  return globalThis.location?.origin==='chrome-extension://'+extensionId&&location.pathname==='/index.html'
}
const downloadRoot=globalThis.location?.protocol==='chrome-extension:'?'https://ivancodesdev.github.io/Linkgo':''
export const extensionDownload=downloadRoot+'/downloads/linkgo-extension.zip?v='+extensionPackage.version
export function isStudioPage(){
  return window.top===window&&(['http://127.0.0.1:5176','http://localhost:5176'].includes(location.origin)||
    bundledStudio())
}
export const runtimeApi=()=>(window as Window & {chrome?:{runtime?:ExtensionRuntime}}).chrome?.runtime
type ResponseLimit={timeoutMs:number,timeoutMessage:string,signal?:AbortSignal}
// Stop waiting locally if a page closes or an extension reloads mid-request.
// No message is replayed. Even late callbacks must consume runtime.lastError.
export function sendExtensionMessage(message:unknown,connectionError:string,limit?:ResponseLimit){
  const runtime=runtimeApi()
  return new Promise<Reply>((resolve,reject)=>{
    const signal=limit?.signal
    signal?.throwIfAborted()
    if(!runtime?.sendMessage){reject(new Error(connectionError));return}
    let timer:ReturnType<typeof setTimeout>|undefined
    let finished=false
    const cancel=()=>{finish();reject(signal?.reason)}
    function finish(){
      finished=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
    }
    if(limit)timer=setTimeout(()=>{finish();reject(new Error(limit.timeoutMessage))},limit.timeoutMs)
    signal?.addEventListener('abort',cancel,{once:true})
    try{
      runtime.sendMessage(extensionId,message,reply=>{
        const error=runtime.lastError
        if(finished)return
        finish()
        if(error||!reply)reject(new Error(/message length|message size/i.test(error?.message||'')?'稿件超过扩展单次传输大小限制':connectionError))
        else if(reply.error)reject(new Error(reply.error))
        else resolve(reply)
      })
    }catch(error){finish();reject(error)}
  })
}
export function rememberStudio(){
  if(isStudioPage()){
    void sendExtensionMessage({type:'studioReady'},'文章编辑器未连接扩展').catch(()=>{})
  }
}
export async function readSourceArticle(ticket:string,signal?:AbortSignal){
  const response=await sendExtensionMessage({type:'readArticle',ticket},'无法连接 LinkGo 扩展，请重新打开原文导入',
    {signal,timeoutMs:20000,timeoutMessage:'读取原文超时，请检查扩展连接后重试'})
  const {article}=response as Reply & {article?:CapturedArticle}
  if(!article)throw new Error('扩展没有返回文章内容，请回到原文重新读取')
  return article
}
export async function finishImport(ticket:string,signal?:AbortSignal){
  const reply=await sendExtensionMessage({type:'articleImported',ticket},'无法清理暂存记录',
    {signal,timeoutMs:8000,timeoutMessage:'确认导入结果超时'})
  if(!('ok' in reply)||reply.ok!==true)throw Error('扩展未确认导入结果')
}
export async function readNotionImage(url:string,blockId:string,spaceId:string,signal?:AbortSignal){
  const reply=await sendExtensionMessage({type:'importNotionImage',url,blockId,spaceId},'读取受限图片需要 LinkGo 扩展',
    {signal,timeoutMs:60000,timeoutMessage:'读取 Notion 图片超时'})
  if(reply.imageBackoff){
    const {ImageBackoff}=await import('../../extension/imageMetadata.mjs')
    throw new ImageBackoff()
  }
  if(!reply.data?.startsWith('data:image/'))throw new Error('未收到 Notion 原图')
  return reply.data
}
