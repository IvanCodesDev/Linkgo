import {startDelivery,deliveryStatus,repairBaijiahaoCover} from './deliveryJobs.js'
import {importNotionImage} from './notionImage.js'
import {withDraftTab} from './draftTabs.js'
import {openLinkedDraft} from './openLinkedDraft.js'
import {wechatDraft,openWechatEditor} from './wechat.js'
import {startWechatJob,wechatJobStatus} from './wechatJobs.js'
import {socialDraft,openRedDraft,openZhihuRequirement} from './socialDraft.js'
import {communityDraft} from './communityDraft.js'
import {onCtoPageLoaded,clearCtoWindow} from './ctoWait.js'
import {csdnDraft} from './csdn.js'
import {aliyunDraft} from './aliyunDraft.js'
import {baijiahaoDraft} from './baijiahaoDraft.js'
import {toutiaoDraft} from './toutiaoDraft.js'
import {primebotDraft} from './primebotDraft.js'
import {huaweiDraft} from './huaweiDraft.js'
import {AwsClient} from './vendor/aws4fetch.js'

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const api = 'https://api.juejin.cn'
const studio = new Set(['http://127.0.0.1:5176', 'http://localhost:5176'])
async function request(url, options = {}) {
  const response = await fetch(url, {...options, signal: AbortSignal.timeout(45000)})
  if (!response.ok) throw new Error('请求失败 HTTP ' + response.status + ' · ' + new URL(url).hostname + new URL(url).pathname)
  return response
}
async function juejin(path, options) {
  const response=await request(api+path,{credentials:'include',...options})
  const result=await response.json()
  if(Number(result.err_no)!==0 || !result.data){
    const detail=String(result.err_msg||'未返回数据').slice(0,100)
    if(/not logged in|login required|未登[录陆]|请先登[录陆]/i.test(detail))throw new Error('请登录掘金后继续分发')
    throw new Error('掘金请求失败（'+(result.err_no??response.status)+'）：'+detail)
  }
  return result.data
}
function crc32(bytes) {
  let crc = -1
  for (const byte of bytes) {
    crc ^= byte
    for (let i=0; i<8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return ((crc ^ -1) >>> 0).toString(16).padStart(8,'0')
}
async function upload(source, client, uuid) {
  if (!/^data:image\//i.test(source) && !/^https:\/\//i.test(source)) throw new Error('图片地址无效')
  const file = await (await request(source, {credentials:'omit',referrerPolicy:'no-referrer'})).blob()
  if (!file.type.startsWith('image/')) throw new Error('图片来源没有返回图片')
  const endpoint = new URL('https://imagex.bytedanceapi.com/')
  endpoint.search = new URLSearchParams({Action:'ApplyImageUpload',Version:'2018-08-01',ServiceId:'73owjymdk6'})
  async function signed(method) {
    const req = await client.sign(endpoint.href,{method})
    return (await request(req.url,{method,headers:req.headers})).json()
  }
  const address = (await signed('GET')).Result?.UploadAddress
  const store = address?.StoreInfos?.[0]
  if (!store || !address.UploadHosts?.length) throw new Error('掘金未分配图片上传地址')
  const bytes = new Uint8Array(await file.arrayBuffer())
  await request('https://'+address.UploadHosts[0]+'/'+store.StoreUri,{
    method:'PUT',headers:{Authorization:store.Auth,'Content-Type':file.type,'Content-CRC32':crc32(bytes)},body:bytes
  })
  endpoint.searchParams.set('Action','CommitImageUpload')
  endpoint.searchParams.set('SessionKey',address.SessionKey)
  const result = (await signed('POST')).Result
  if (!result?.Results?.some(item=>item.Uri===store.StoreUri && item.UriStatus===2000)) throw new Error('图片提交未获确认')
  const query = new URLSearchParams({aid:'2608',uuid,uri:store.StoreUri,img_type:'private'})
  const data = await juejin('/imagex/v2/get_img_url?'+query)
  const url = data.main_url || data.backup_url
  if (!url?.startsWith('https://')) throw new Error('掘金未返回图片链接')
  return url
}
async function distribute({taskId,title,markdown,images,cover,excerpt},report) {
  const user=await juejin('/user_api/v1/user/get')
  if(!user.user_id || user.user_id==='0')throw new Error('请先在当前浏览器登录掘金')
  const key='juejin-draft:'+user.user_id+':'+taskId
  const saved=(await chrome.storage.local.get(key))[key]
  if(saved?.id)return verifyJuejinDraft(saved.id,title,saved.expected,report)
  report(40,images.length?'准备上传图片':'账号已确认')
  let coverUrl=''
  if (images.length) {
    const uuid=crypto.randomUUID().replaceAll('-','')
    const {token:keys}=await juejin('/imagex/v2/gen_token?aid=2608&client=web&uuid='+uuid)
    const client=new AwsClient({accessKeyId:keys.AccessKeyId,secretAccessKey:keys.SecretAccessKey,sessionToken:keys.SessionToken,service:'imagex',region:'cn-north-1'})
    for (const [index,{marker,source}] of images.entries()) {
      const url=await upload(source,client,uuid)
      markdown=markdown.replaceAll(marker,()=>url)
      if (cover===marker) coverUrl=url
      report(40+Math.floor(40*(index+1)/images.length),'已上传图片 '+(index+1)+'/'+images.length)
    }
  }
  return withDraftTab('https://juejin.cn/editor/drafts/new',async tab=>{
    report(82,'打开掘金草稿编辑器')
    let ready=false
    for(let i=0;i<100;i++){
      const page=await chrome.tabs.get(tab.id)
      if(page.status==='complete' && page.url && /^https:\/\/juejin\.cn\/editor\/drafts\/(?:new|\d+)\/?(?:[?#]|$)/.test(page.url)){ready=true;break}
      if(page.url&&/^https:\/\/juejin\.cn\/login(?:[/?#]|$)/.test(page.url))throw new Error('请登录掘金后继续分发')
      await pause(300)
    }
    if(!ready)throw new Error('掘金写作页未就绪')
    report(88,'写入正文并等待自动保存')
    const [filled]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:fillOfficialEditor,args:[title,markdown,coverUrl,excerpt||'']})
    if(filled?.result?.error)throw new Error(filled.result.error)
    const page=await chrome.tabs.get(tab.id)
    const id=(filled?.result?.url||page.url||'').match(/^https:\/\/juejin\.cn\/editor\/drafts\/(\d+)\/?(?:[?#]|$)/)?.[1]
    if(!id)throw new Error('未确认掘金草稿编号，请核对草稿箱')
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(markdown.replace(/\r\n?/g,'\n')))
    const expected=Array.from(new Uint8Array(digest)).join(',')
    await chrome.storage.local.set({[key]:{id,expected}})
    return verifyJuejinDraft(id,title,expected,report)
  })
}
async function verifyJuejinDraft(id,title,expected,report){
  const url='https://juejin.cn/editor/drafts/'+id
  report(96,'重开并核对掘金草稿')
  return withDraftTab(url,async check=>{
    for(let i=0;i<55;i++){
      await pause(500)
      const page=await chrome.tabs.get(check.id)
      if(page.status!=='complete'||page.url!==url)continue
      const [checked]=await chrome.scripting.executeScript({target:{tabId:check.id},world:'MAIN',args:[title,expected],func:async(t,expected)=>{
        if(document.querySelector('input.title-input')?.value!==t)return false
        const body=document.querySelector('.CodeMirror')?.CodeMirror?.getValue()
        if(!body)return false
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.replace(/\r\n?/g,'\n')))
        return Array.from(new Uint8Array(digest)).join(',')===expected
      }})
      if(checked?.result)return url
    }
    throw new Error('掘金已返回草稿编号，但重开后尚未确认完整正文')
  })
}
// Runs in the newly opened editor tab so the normal autosave uses the author's session.
async function fillOfficialEditor(title,markdown,coverUrl,excerpt){
  try{
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
    let cm,input
    for(let i=0;i<120;i++){
      cm=document.querySelector('.CodeMirror')?.CodeMirror
      input=document.querySelector('input.title-input')
      if(cm && input)break
      await wait(250)
    }
    if(!cm || !input)throw new Error('掘金编辑器未就绪，未找到标题栏或正文输入区')
    if(!/^\/editor\/drafts\/(?:new|\d+)\/?$/.test(location.pathname)||input.value||cm.getValue().trim())throw new Error('当前不是空白新稿，已停止填写')
    if(input.maxLength>0 && title.length>input.maxLength)throw new Error('标题超过掘金长度限制')
    const summary=document.querySelector('.summary textarea')
    if(excerpt && (!summary || (summary.maxLength>0 && excerpt.length>summary.maxLength)))throw new Error('摘要无法完整写入掘金编辑器')
    const coverInput=document.querySelector('.form-item-content input[type=file]')
    if(coverUrl){
      if(!coverInput)throw new Error('未找到掘金封面上传入口')
      const response=await fetch(coverUrl)
      if(!response.ok)throw new Error('无法读取所选封面')
      const blob=await response.blob()
      const files=new DataTransfer()
      files.items.add(new File([blob],'cover.'+(blob.type.split('/')[1]||'png'),{type:blob.type}))
      coverInput.files=files.files
      coverInput.dispatchEvent(new Event('change',{bubbles:true}))
    }
    input.value=title
    input.dispatchEvent(new Event('input',{bubbles:true}))
    cm.replaceRange(markdown,{line:0,ch:0},{line:cm.lastLine(),ch:Infinity},'+input')
    if(excerpt){summary.value=excerpt;summary.dispatchEvent(new Event('input',{bubbles:true}))}
    for(let i=0;i<60;i++){
      await wait(1000)
      if(!/^\/editor\/drafts\/\d+$/.test(location.pathname))continue
      const id=location.pathname.split('/').pop()
      if(input.value===title && cm.getValue().replace(/\r\n?/g,'\n')===markdown.replace(/\r\n?/g,'\n') && (!excerpt||summary.value===excerpt)){
        return {url:'https://juejin.cn/editor/drafts/'+id}
      }
      await wait(1000)
    }
    throw new Error('掘金未确认保存完整稿件，请检查已打开的编辑器')
  }catch(error){return {error:error.message}}
}
async function deliverArticle(message,report=()=>{},checkpoint){
  switch(message.platform??'juejin'){
    case 'wechat':return wechatDraft(message,report)
    case 'infoq':
    case 'zhihu':
    case 'xiaohongshu':return socialDraft(message,report)
    case 'tencent':
    case '51cto':return communityDraft(message,report)
    case 'csdn':return csdnDraft(message,report)
    case 'aliyun':return aliyunDraft(message,report)
    case 'baijiahao':return baijiahaoDraft(message,report,checkpoint)
    case 'toutiao':return toutiaoDraft(message,report)
    case 'primebot':return primebotDraft(message,report)
    case 'huawei':return huaweiDraft(message,report)
    case 'juejin':return {url:await distribute(message,report)}
    default:throw new Error('该平台尚未接入')
  }
}
chrome.tabs.onUpdated.addListener((_id,change,tab)=>{
  if(change.status!=='complete')return
  onCtoPageLoaded(tab,(job,writer)=>startDelivery(job.message,job.origin,
    (message,report)=>communityDraft(message,report,writer),{resume:true})).catch(()=>{})
})
chrome.windows.onRemoved.addListener(windowId=>{clearCtoWindow(windowId).catch(()=>{})})

chrome.runtime.onConnectExternal.addListener(port=>{
  if(port.name!=='linkgo-delivery'||!studio.has(port.sender?.origin)||port.sender?.frameId!==0){
    port.disconnect()
    return
  }
  let connected=true
  port.onDisconnect.addListener(()=>{connected=false})
  const send=message=>{if(connected)port.postMessage(message)}
  const start=message=>{
    port.onMessage.removeListener(start)
    if(message.type!=='distribute'){port.disconnect();return}
    deliverArticle(message,(percent,label)=>send({progress:{percent,label}}))
      .then(result=>send({result}),error=>send({result:{error:error.message}}))
  }
  port.onMessage.addListener(start)
})
chrome.runtime.onMessageExternal.addListener((message,sender,reply)=>{
  if (!studio.has(sender.origin) || sender.frameId!==0) return
  if(message.type==='capabilities'){reply({platforms:['wechat','csdn','juejin','tencent','51cto','infoq','xiaohongshu','zhihu','aliyun','huawei','primebot','toutiao','baijiahao'],baijiahaoCover:true,baijiahaoCoverTab:true,baijiahaoReadback:true,deliveryJobs:true,zhihuCover:false,quietDelivery:true,backgroundDelivery:true,progressStream:true,wechatJobs:true,wechatEditor:true,wechatPageSave:true});return}
  if(message.type==='baijiahaoCover'){
    repairBaijiahaoCover(message,sender.origin,sender.tab?.windowId).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='ctoCancelWait'&&message.platform==='51cto'){
    startDelivery(message,sender.origin,deliverArticle,{cancelWait:true})
      .then(()=>reply({cancelled:true}),error=>reply({error:error.message}))
    return true
  }
  if(message.type==='deliveryStart'||message.type==='deliveryStatus'){
    const operation=message.type==='deliveryStart'
      ?startDelivery(message,sender.origin,deliverArticle,{windowId:sender.tab?.windowId}).then(()=>({accepted:true}))
      :deliveryStatus(message,sender.origin).then(async status=>{
        if(message.platform==='zhihu'&&(status.unknown||status.result?.error)){
          const error=await openZhihuRequirement()
          if(error)return {result:{error}}
        }
        return status
      })
    operation.then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='importNotionImage'){
    importNotionImage(message.url,message.blockId,message.spaceId).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='openLinkedDraft'){
    openLinkedDraft(message.platform,message.url,sender.tab?.windowId).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='openRedDraft'){
    openRedDraft(message.mediaId,message.title,sender.tab?.windowId).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='wechatOpenEditor'){
    openWechatEditor(message.mediaId,message.title,sender.tab?.windowId).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='wechatStart'){
    try{startWechatJob(message,sender.origin);reply({accepted:true})}
    catch(error){reply({error:error.message})}
    return
  }
  if(message.type==='wechatStatus'){
    wechatJobStatus(message.taskId,sender.origin).then(reply,()=>reply({error:'无法读取公众号任务回执'}))
    return true
  }
  if(message.type!=='distribute')return
  deliverArticle(message).then(reply,err=>reply({error:err.message}))

  return true
})
