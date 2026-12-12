import {cleanBody, type Draft} from './data'
import {checkHeadingStructure,distributionMarkdown,renderDraftBody} from './markdown'
import {reportProgress,type DeliveryProgress} from './deliveryProgress'
import {baijiahaoReceipt,saveTask, saveTaskResult, type DeliveryResult,type Target,type LocalTask} from './tasks'

type Reply = {coverWarning?:string,baijiahaoCoverTab?:boolean,baijiahaoCover?:boolean,verificationWarning?:string,baijiahaoReadback?:boolean,lookupOnly?:boolean,waitForEditor?:boolean,deliveryJobs?:boolean,zhihuCover?:boolean,coverPlacement?:"native"|"firstImage"|"pending"|"editor",data?:string,mediaId?:string,platforms?:string[],quietDelivery?:boolean,backgroundDelivery?:boolean,progressStream?:boolean,wechatJobs?:boolean,wechatEditor?:boolean,wechatPageSave?:boolean,opened?:boolean,url?:string,error?:string,progress?:DeliveryProgress,result?:Reply,unknown?:boolean}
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
  if(platform==='wechat' && src.startsWith('data:image/svg+xml')){
    const {imageFile}=await import('./sendWechat')
    const blob=await imageFile(src,isFormula?1:2)
    if(typeof blob!=='string')return readImage(blob)
  }
  const url=new URL(src,location.href)
  if(url.origin!==location.origin)return url.href
  const response=await fetch(url)
  if(!response.ok)throw new Error('无法读取稿件图片')
  const blob=await response.blob()
  if(!blob.type.startsWith('image/'))throw new Error('稿件包含无法读取的图片')
  return readImage(blob)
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
type ExtensionStatus={state:'connected',baijiahaoCoverTab:boolean,baijiahaoCover:boolean,baijiahaoReadback:boolean,platforms:string[],deliveryJobs:boolean,zhihuCover:boolean,quietDelivery:boolean,backgroundDelivery:boolean,progressStream:boolean,wechatJobs:boolean,wechatEditor:boolean,wechatPageSave:boolean}|{state:'unreachable'}|{state:'wrongPage'}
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
export async function readNotionImage(url:string,blockId:string,spaceId:string){
  const reply=await sendExtensionMessage({type:'importNotionImage',url,blockId,spaceId},'读取受限图片需要 LinkGo 扩展')
  if(!reply.data?.startsWith('data:image/'))throw new Error('未收到 Notion 原图')
  return reply.data
}
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
async function readReceipt(taskId:string,platform:Target,onProgress:(value:DeliveryProgress)=>void):Promise<Reply|null>{
  let interruptions=0
  for(;;){
    let status:Reply
    try{
      status=await sendExtensionMessage({type:platform==='wechat'?'wechatStatus':'deliveryStatus',taskId,platform},'暂时无法读取任务回执')
      interruptions=0
    }catch{
      if(++interruptions>=3)throw new Error('分发回执暂时不可用，请恢复扩展连接后核对结果')
      await pause(1000)
      continue
    }
    if(status.result)return status.result
    if(status.unknown)return null
    if(!status.progress)throw new Error('分发任务回执格式无效')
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
export async function syncWaitingCto(task:LocalTask){
  if(task['51cto']?.state!=='waitingEditor')return
  const id=task.id
  const status=await sendExtensionMessage({type:'deliveryStatus',platform:'51cto',taskId:id},'暂时无法读取 51CTO 任务状态')
  if(status.progress){reportProgress(id,'51cto',status.progress);return}
  reportProgress(id,'51cto')
  if(status.result?.waitForEditor)return
  let result:DeliveryResult
  if(status.result?.url){
    result=savedDraft(status.result,'51cto')
    if(task.article.cover)result.coverPlacement='firstImage'
  }else result={state:'error',message:status.result?.error||'未收到草稿回执，请核对平台草稿箱'}
  await saveTaskResult({...task,'51cto':result},'51cto','waitingEditor')
}
export async function stopWaitingCto(task:LocalTask){
  await sendExtensionMessage({type:'ctoCancelWait',platform:'51cto',taskId:task.id},'无法停止等待，请检查扩展连接')
  await syncWaitingCto(task)
}
export async function recoverWechatTask(task:LocalTask){
  const extension=await checkExtension()
  if(extension.state==='wrongPage')throw new Error('请在独立标签页打开本机 5176 端口的工作台')
  if(extension.state==='unreachable')throw new Error('工作台尚未连上扩展，请刷新当前标签页后重试')
  if(!extension.wechatJobs||!extension.wechatEditor)throw new Error('当前加载的扩展不支持公众号回执和编辑页，请加载 LinkGo 0.3.5 或更高版本')
  try{
    const reply=await readReceipt(task.id,'wechat',value=>reportProgress(task.id,'wechat',value))
    if(reply?.error){
      await saveTaskResult({...task,wechat:{state:'error',message:reply.error}},'wechat')
      return
    }
    if(!reply?.mediaId)throw new Error('扩展没有这条任务的回执，请先核对公众号草稿箱')
    const recovered:LocalTask={...task,wechat:{state:'created',mediaId:reply.mediaId,coverPlacement:task.article.cover?'native':undefined}}
    await saveTaskResult(recovered,'wechat')
  }finally{reportProgress(task.id,'wechat')}
}
function savedDraft(reply:Reply,platform:Target):Extract<DeliveryResult,{state:'created'}>{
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
  if(platform==='wechat')return recoverWechatTask(task)
  const extension=await checkExtension()
  if(openOnly&&(extension.state!=='connected'||!extension.baijiahaoReadback))return
  if(extension.state!=='connected'||!extension.deliveryJobs)throw new Error('读取平台回执需要连接新版 LinkGo 扩展')
  try{
    const receipt=await readReceipt(task.id,platform,value=>reportProgress(task.id,platform,value))
    if(!receipt&&platform==='zhihu'&&task.zhihu?.state==='error')throw new Error('当前没有可核对的知乎分发回执，已保留上次结果')
    if(['xiaohongshu','tencent','51cto','primebot','toutiao','baijiahao'].includes(platform)&&(!receipt||receipt.error||platform==='baijiahao'&&receipt.verificationWarning)&&task.article.targets.includes(platform)){
      return await deliver({...task},platform,false,true,openOnly)
    }
    const result:DeliveryResult=!receipt||receipt.error?
      {state:'error',message:receipt?.error||'扩展没有这条任务的回执，请先核对平台草稿箱'}:savedDraft(receipt,platform)
    if(result.state==='created'&&task.article.cover)result.coverPlacement=receipt?.coverPlacement??(platform==='juejin'?'native':'firstImage')
    await saveTaskResult({...task,[platform]:result},platform)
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
export async function checkExtension():Promise<ExtensionStatus>{
  if(!['http://127.0.0.1:5176','http://localhost:5176'].includes(location.origin)||window.top!==window)return {state:'wrongPage'}
  let timeout:number|undefined
  try{
    const reply=await Promise.race([
      sendExtensionMessage({type:'capabilities'},'扩展未响应'),
      new Promise<never>((_,reject)=>{timeout=window.setTimeout(()=>reject(new Error('扩展未响应')),5000)})
    ])
    return Array.isArray(reply.platforms)?{state:'connected',baijiahaoCoverTab:reply.baijiahaoCoverTab===true,baijiahaoCover:reply.baijiahaoCover===true,baijiahaoReadback:reply.baijiahaoReadback===true,platforms:reply.platforms,deliveryJobs:reply.deliveryJobs===true,zhihuCover:reply.zhihuCover===true,quietDelivery:reply.quietDelivery===true,backgroundDelivery:reply.backgroundDelivery===true,progressStream:reply.progressStream===true,wechatJobs:reply.wechatJobs===true,wechatEditor:reply.wechatEditor===true,wechatPageSave:reply.wechatPageSave===true}:{state:'unreachable'}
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
  if(/HTTP (?:403|451|567)\b|拒绝访问|拒绝操作|拒绝(?:保存|创建|上传|草稿请求)|没有.*权限|尚未开通.*权限/.test(message))return 'denied'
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
export async function deliver(task:LocalTask,platform:Target,confirmedNoDraft=false,verifyOnly=false,openOnly=false){
  const article=task.article
  let result:DeliveryResult
  let finished=false
  const prior=verifyOnly&&platform==='baijiahao'&&task.baijiahao?.state==='created'?task.baijiahao:undefined
  const progress=(value:DeliveryProgress)=>{if(!finished&&!prior)reportProgress(task.id,platform,value)}
  progress({percent:0,label:'连接扩展'})
  if(!prior&&task[platform]?.state!=='sending'){
    try{
      task[platform]={state:'sending'}
      await saveTaskResult(task,platform)
    }catch(error){finished=true;reportProgress(task.id,platform);throw error}
  }
  const extension=await checkExtension()
  if(extension.state!=='connected'||!extension.platforms.includes(platform)){
    result={state:'error',reason:'extension',message:extension.state==='connected'?'当前扩展未支持该平台':'工作台尚未连接扩展'}
  }else if(verifyOnly&&!extension.deliveryJobs){
    result={state:'error',reason:'extension',message:'核对平台草稿需要支持任务回执的 LinkGo 扩展'}
  }else if(!extension.quietDelivery){
    result={state:'error',reason:'extension',message:'后台分发需要 LinkGo 扩展 0.5.2 或更高版本'}
  }else if(platform==='wechat'&&!extension.wechatPageSave){
    result={state:'error',reason:'extension',message:'保存公众号草稿需要 LinkGo 扩展 0.3.6 或更高版本'}
  }else try{
    const fragment=document.createElement('template')
    progress({percent:8,label:'准备正文'})
    const body=renderDraftBody(article)
    fragment.innerHTML=platform==='wechat'?(await import('./formulaBody')).formulaBody(body,'wechat'):body
    if(platform==='wechat'){
      for(const el of fragment.content.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')){
        el.style.cssText='display:block;font-weight:600;line-height:1.45;margin:1.4em 0 .6em;font-size:'+['1.65em','1.4em','1.2em','1.12em','1.06em','1em'][Number(el.tagName.slice(1))-1]
      }
      for(const el of fragment.content.querySelectorAll<HTMLElement>('p'))el.style.cssText='margin:0 0 1em;line-height:1.8'
    }
    if(platform!=='juejin' && fragment.content.querySelector('video,audio,a[download]'))throw new Error('当前平台暂不支持此稿件中的音视频或附件')
    const markers=new Map<string,string>()
    function marker(src:string){
      if(!src)throw new Error('正文含空图片地址')
      if(!markers.has(src))markers.set(src,'linkgoasset'+crypto.randomUUID().replaceAll('-',''))
      return markers.get(src)!
    }
    const formulas=new Set<string>()
    for(const image of fragment.content.querySelectorAll('img')){
      const src=image.getAttribute('src')||''
      if(platform==='wechat' && image.matches('.math-inline[width],.math-display[width]'))formulas.add(src)
      image.setAttribute('src',marker(src))
    }
    const cover=article.cover?marker(article.cover):undefined
    let markdown=platform==='wechat'?'':distributionMarkdown(article.markdown,fragment.innerHTML)
    const nativeCover=platform==='baijiahao'&&extension.baijiahaoCover&&(!prior||prior.coverPlacement!=='firstImage')||platform==='wechat'||platform==='juejin'||platform==='huawei'||platform==='primebot'||platform==='toutiao'||platform==='zhihu'&&extension.zhihuCover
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
      // 51CTO verification uses the stored upload mapping, including when the original image has expired.
      const source=verifyOnly&&['51cto','primebot','toutiao','baijiahao'].includes(platform)?'':await imageSource(src,platform,formulas.has(src))
      progress({percent:10+Math.floor(15*++prepared/markers.size),label:'准备图片 '+prepared+'/'+markers.size})
      return {marker,source}
    }))
    const message={type:'distribute',taskId:task.id,platform,verifyOnly,openOnly,html:fragment.innerHTML,title:article.title,markdown,images,cover,coverFirst,excerpt:article.excerpt}
    if(platform!=='wechat'&&message.markdown!==article.markdown)checkHeadingStructure(fragment.content,message.markdown)
    if(platform==='primebot'){
      // The draft service strips h4–h6 elements. Its editor converts each p
      // back to Markdown on load, so these headings retain their real level.
      for(const heading of fragment.content.querySelectorAll('h4,h5,h6')){
        const paragraph=document.createElement('p')
        paragraph.append('#'.repeat(Number(heading.tagName[1]))+' ',...heading.childNodes)
        heading.replaceWith(paragraph)
      }
      message.html=fragment.innerHTML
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
  if(platform==='baijiahao'&&result.state==='error'){
    result=baijiahaoReceipt(result.message,!!article.cover)??(prior?{...prior,verificationWarning:result.message}:result)
  }
  finished=true
  task[platform]=result
  try{await saveTaskResult(task,platform)}
  finally{reportProgress(task.id,platform)}
  return result
}

export async function sendDraft(article:Draft,onCreated?:(id:string)=>void){
  const task:LocalTask={id:crypto.randomUUID(),created:Date.now(),article:{...article,body:cleanBody(article.body)}}
  const selected=[...new Set(article.targets.filter(isTarget))]
  for(const platform of selected)task[platform]={state:'sending'}
  await saveTask(task)
  onCreated?.(task.id)
  const results=await Promise.allSettled(selected.map(platform=>deliver(task,platform)))
  for(const result of results)if(result.status==='rejected')throw result.reason
  return task.id
}
