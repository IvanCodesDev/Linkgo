import {accountPlatforms,accountStatus,checkIdentity,loginChecks,openAccountStates,reviewAccount,reviewPlatforms} from './accountStatus.js'
import {articleReceipt} from './deliveryIntegrity.mjs'
import {startDelivery,deliveryStatus} from './deliveryJobs.js'
import {usesBodyDigest,microsoftBoard} from './draftLinks.mjs'
import {importNotionImage} from './notionImage.js'
import {ImageBackoff} from './imageMetadata.mjs'
import {expandTaskPictures} from './imageData.js'
import {openLinkedDraft} from './openLinkedDraft.js'
import {wechatDraft,openWechatEditor} from './wechat.js'
import {startWechatJob,wechatJobStatus} from './wechatJobs.js'
import {socialDraft,openRedDraft,openZhihuRequirement,savedZhihuEditor} from './socialDraft.js'
import {communityDraft} from './communityDraft.js'
import {onCtoPageLoaded,clearCtoWindow} from './ctoWait.js'
import {distributeJuejin} from './juejinUpload.js'
import {csdnDraft} from './csdn.js'
import {aliyunDraft} from './aliyunDraft.js'
import {baijiahaoDraft} from './baijiahaoDraft.js'
import {toutiaoDraft} from './toutiaoDraft.js'
import {volcengineDraft} from './volcengineDraft.js'
import {primebotDraft} from './primebotDraft.js'
import {mediaDraft} from './mediaDraft.js'
import {googleForumDraft} from './googleForum.js'
import {driveFolders,driveDocument} from './driveDocument.js'
import {communityPost} from './communityPost.js'
import {microsoftForumDraft} from './microsoftForum.js'
import {huaweiDeveloperDraft} from './huaweiDeveloperDraft.js'
import {huaweiDraft} from './huaweiDraft.js'
import {notionDraft,notionFolders} from './notionDraft.js'
import {yuqueDraft,yuqueFolders,addYuqueEntry} from './yuque.js'
import {personalDraft,personalFolders} from './feishuWeb.js'
import {feishuDraft,feishuFolders} from './feishu.js'
import {columnDraft} from './columnDraft.js'
import {techDraft} from './techDraft.js'
import {oschinaDraft} from './oschinaDraft.js'
import {creatorDraft,openCreatorDraft} from './creatorDraft.js'
import {enqueueDelivery} from './deliveryQueue.js'
import {pruneUploadCache} from './uploadCache.js'
import {bundledOrigin,discardSource,importMessage,pruneSources} from './sourceTransfer.js'
import {notionRequest,connectNotion} from './notionBridge.js'
pruneUploadCache().catch(()=>{})
pruneSources().catch(()=>{})
chrome.tabs.onRemoved.addListener(id=>{discardSource(id).catch(()=>{})})
chrome.tabs.onRemoved.addListener(id=>{chrome.storage.session.remove('notion-link:'+id).catch(()=>{})})
const studio = new Set(['http://127.0.0.1:5176', 'http://localhost:5176'])
const bundled=bundledOrigin()
// Content scripts share the extension ID. Only the top-level packaged
// editor tab can use the privileged Studio handlers, never a host page.
function internalStudio(sender){
  return !!bundled&&sender?.id===chrome.runtime.id&&sender.origin===bundled&&
    sender.frameId===0&&Number.isInteger(sender.tab?.id)&&
    sender.url?.split(/[?#]/,1)[0]===bundled+'/index.html'
}

// Only a session flag is needed for editors that are already open. Keep it
// through service worker restarts without storing the title or excerpt.
function reviewKey(origin,taskId,platform){
  if(!(studio.has(origin)||bundled&&origin===bundled)||typeof taskId!=='string'||!/^[\w-]{1,80}$/.test(taskId)||
    typeof platform!=='string'||!/^[a-z0-9]{1,30}$/.test(platform))return
  return 'excerpt-reviewed:'+origin+':'+platform+':'+taskId
}

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(internalStudio(sender))return studioMessage(message,sender,reply)
  if(message?.type==='notion'&&sender.id===chrome.runtime.id&&sender.frameId===0&&sender.tab){
    notionRequest(message,sender).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message?.type!=='canFillExcerpt'||sender.id!==chrome.runtime.id||sender.frameId!==0||!sender.tab)return
  const key=message.review
  if(typeof key!=='string'||!key.startsWith('excerpt-reviewed:'))return
  chrome.storage.session.get(key).then(row=>reply(!row[key]),()=>reply(false))
  return true
})

// A still-open legacy Studio tab may send the same task via a progress
// port or a one-shot message. Use the same receipt and queue as deliveryStart.
async function deliverLegacy(message,origin,notify=()=>{}){
  if(!usesBodyDigest(message.platform))return deliverArticle(message,notify)
  if(message.verifyOnly||message.receiptId||message.bodyDigest||message.requireDraftId||message.repair)
    throw Error('请从原任务核对草稿')
  await startDelivery(message,origin,(payload,report,checkpoint)=>
    deliverArticle(payload,(percent,label)=>{
      report(percent,label)
      notify(percent,label)
    },checkpoint),{waitForResult:true})
  const status=await deliveryStatus(message,origin)
  if(!status.result)throw Error('该任务正在处理，请先核对分发结果')
  return status.result
}

function deliverArticle(message,report=()=>{},checkpoint,studio,expand=false){
  if(message.repair&&message.type!=='deliveryStart')return Promise.reject(new Error('请从原任务修复草稿'))
  return enqueueDelivery(message.platform??'juejin',report,async()=>{
    const payload=expand?await expandTaskPictures(message):message
    return articleReceipt(payload,await runArticle(payload,report,checkpoint,studio))
  })
}

async function runArticle(message,report,checkpoint,studio){
  switch(message.platform??'juejin'){
    case 'dingtalk':
    case 'tencentdocs':return driveDocument(message,report,checkpoint)
    case 'reddit':
    case 'stackoverflow':return communityPost(message,report,checkpoint)
    case 'notion':return notionDraft(message,report,checkpoint)
    case 'yuque':return yuqueDraft(message,report,checkpoint)
    case 'feishu':return (message.destination?.id==='personal-drive'?personalDraft:feishuDraft)(message,report,checkpoint)
    case 'weibo':
    case 'bilibili':return columnDraft(message,report,checkpoint)
    case 'cnblogs':
    case 'modelscope':
    case 'aistudio':return techDraft(message,report,checkpoint)
    case 'oschina':return oschinaDraft(message,report)
    case 'x':
    case 'douyin':return creatorDraft(message,report)
    case 'wechat':return wechatDraft(message,report)
    case 'infoq':return socialDraft(message,report,studio)
    case 'zhihu':
    case 'xiaohongshu':return socialDraft(message,report)
    case 'tencent':return communityDraft(message,report,undefined,checkpoint)
    case '51cto':return communityDraft(message,report)
    case 'csdn':return csdnDraft(message,report,checkpoint)
    case 'aliyun':return aliyunDraft(message,report)
    case 'baijiahao':return baijiahaoDraft(message,report,checkpoint)
    case 'toutiao':return toutiaoDraft(message,report,checkpoint)
    case 'volcengine':return volcengineDraft(message,report,checkpoint)
    case 'primebot':return primebotDraft(message,report,checkpoint)
    case 'sohu':
    case 'netease':return mediaDraft(message,report,checkpoint)
    case 'googledev':return googleForumDraft(message,report,checkpoint)
    case 'microsoft':return microsoftForumDraft(message,report,checkpoint)
    case 'huaweidev':return huaweiDeveloperDraft(message,report,checkpoint)
    case 'huawei':return huaweiDraft(message,report,checkpoint)
    case 'juejin':{
      const result={}
      result.url=await distributeJuejin(message,report,checkpoint,
        ()=>{result.coverPlacement='firstImage'},()=>{result.excerptMismatch=true})
      return result
    }
    default:throw new Error('该平台尚未接入')
  }
}
chrome.tabs.onUpdated.addListener((_id,change,tab)=>{
  if(change.status!=='complete')return
  onCtoPageLoaded(tab,(job,writer)=>startDelivery(job.message,job.origin,
    async(message,report)=>{
      const payload=bundled&&job.origin===bundled?await expandTaskPictures(message):message
      return communityDraft(payload,report,writer)
    },{resume:true})).catch(()=>{})
})
chrome.windows.onRemoved.addListener(windowId=>{clearCtoWindow(windowId).catch(()=>{})})

if(bundled)chrome.runtime.onConnect.addListener(port=>{
  if(internalStudio(port.sender))studioPort(port)
  else port.disconnect()
})
chrome.runtime.onConnectExternal.addListener(port=>{
  if(!studio.has(port.sender?.origin)||port.sender?.frameId!==0)return port.disconnect()
  studioPort(port)
})
function studioPort(port){
  if(port.name.startsWith('linkgo-notion:')){
    connectNotion(port)
    return
  }
  if(port.name!=='linkgo-delivery'){
    port.disconnect()
    return
  }
  let connected=true
  port.onDisconnect.addListener(()=>{connected=false})
  const send=message=>{
    if(!connected)return
    try{port.postMessage(message)}catch{connected=false}
  }
  const start=message=>{
    port.onMessage.removeListener(start)
    if(message.type!=='distribute'){port.disconnect();return}
    deliverLegacy(message,port.sender.origin,(percent,label)=>send({progress:{percent,label}}))
      .then(result=>send({result}),error=>send({result:{error:error.message}}))
  }
  port.onMessage.addListener(start)
}
chrome.runtime.onMessageExternal.addListener((message,sender,reply)=>{
  if (!studio.has(sender.origin) || sender.frameId!==0) return
  return studioMessage(message,sender,reply)
})
function studioMessage(message,sender,reply){
  if(Array.isArray(message?.images)&&message.images.some(row=>row?.cachedHash!==undefined)&&
      (!internalStudio(sender)||!['deliveryStart','wechatStart'].includes(message.type))){
    reply({error:'请从扩展内置编辑器读取本机图片'})
    return
  }
  if(message.type==='openAccountStates'){
    openAccountStates(message.platforms).then(states=>reply({states}),()=>reply({states:{}}))
    return true
  }
  if(message.type==='accountStatus'){
    accountStatus(message.platform,true).then(status=>reply(['verification','dynamic','blocked','conflict','timeout'].includes(status)
      ?{status:'unknown',reason:status}:{status}),()=>reply({status:'unknown'}))
    return true
  }
  if(message.type==='reviewAccount'){
    reviewAccount(message.platform,sender.tab?.windowId).then(reply,()=>reply({status:'unknown'}))
    return true
  }
  if(message.type==='checkLogin'){
    if(!loginChecks.includes(message.platform)){reply({loginRequired:false});return}
    checkIdentity(message.platform).then(state=>reply({loginRequired:state==='out'||state==='expired'}))
    return true
  }
  if(message.type==='reviewExcerpt'){
    const key=reviewKey(sender.origin,message.taskId,message.platform)
    if(!key){reply({error:'无效的简介核对记录'});return}
    chrome.storage.session.set({[key]:true}).then(()=>reply({ok:true}),()=>reply({error:'未能通知已打开的编辑页'}))
    return true
  }
  if(message.type==='studioReady'){
    if(bundled){reply({ok:true});return}
    chrome.storage.local.set({studioOrigin:sender.origin}).then(()=>reply({ok:true}),()=>reply({ok:false}))
    return true
  }
  if(message.type==='readArticle'||message.type==='articleImported'){
    importMessage(message,sender).then(reply,()=>reply({error:'无法读取导入记录，请从原文重试'}))
    return true
  }
  if(message.type==='addYuqueEntry'&&message.platform==='yuque'){
    deliveryStatus(message,sender.origin).then(({result})=>{
      const id=result?.url?.match(/^https:\/\/www\.yuque\.com\/go\/doc\/(\d+)\/edit$/)?.[1]
      if(!id||result.url!==message.url)throw Error('未找到匹配的语雀保存回执')
      return enqueueDelivery('yuque',()=>{},()=>addYuqueEntry(message.destination,message.taskId,id))
    }).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='microsoftBoards'){
    chrome.tabs.query({url:'https://techcommunity.microsoft.com/category/*/discussions/*',windowId:sender.tab?.windowId})
      .then(tabs=>reply({boards:[...new Set(tabs.map(tab=>microsoftBoard(tab.url?.replace(/\/create\/?(?:[?#].*)?$/i,''))).filter(Boolean))]}),()=>reply({boards:[]}))
    return true
  }
  if(message.type==='connectNotion'){
    chrome.tabs.create({url:chrome.runtime.getURL('notionConnect.html')}).then(()=>reply({opened:true}),()=>reply({error:'无法打开 Notion 连接页'}))
    return true
  }
  if(message.type==='documentFolders'&&['dingtalk','tencentdocs'].includes(message.platform)){
    driveFolders(message.platform,message.title,message.lookup===true).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='documentFolders'&&['yuque','feishu','notion'].includes(message.platform)){
    const list=message.platform==='notion'?notionFolders():message.platform==='yuque'?yuqueFolders(message.parent):message.personal?personalFolders():feishuFolders(message.access,message.parent)
    list.then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='capabilities'){reply({version:chrome.runtime.getManifest().version,...(internalStudio(sender)?{cachedPictures:true}:{}),loginChecks:[...loginChecks],accountPlatforms:[...accountPlatforms],reviewPlatforms:[...reviewPlatforms],platforms:['dingtalk','tencentdocs','reddit','stackoverflow','yuque','feishu','notion','weibo','bilibili','cnblogs','modelscope','aistudio','oschina','douyin','x','wechat','csdn','juejin','tencent','51cto','infoq','xiaohongshu','zhihu','aliyun','huawei','huaweidev','googledev','microsoft','sohu','netease','volcengine','primebot','toutiao','baijiahao'],articleExcerpt:true,baijiahaoHint:true,baijiahaoReadback:true,deliveryJobs:true,infoqReadback:true,redReadback:true,infoqImageRepair:true,infoqPartialImages:true,infoqHeadingOnly:true,socialRepair:true,xBlankDraft:true,yuqueResume:true,notionOutline:true,zhihuCover:false,quietDelivery:true,backgroundDelivery:true,progressStream:true,wechatJobs:true,wechatEditor:true,wechatPageSave:true});return}
  if(message.type==='ctoCancelWait'&&message.platform==='51cto'){
    startDelivery(message,sender.origin,deliverArticle,{cancelWait:true})
      .then(()=>reply({cancelled:true}),error=>reply({error:error.message}))
    return true
  }
  if(message.type==='deliveryStart'||message.type==='deliveryStatus'){
    // Only the packaged editor that actually started this job may lend
    // its foreground to a stalled InfoQ preview. Never trust message IDs.
    const internal=message.type==='deliveryStart'&&internalStudio(sender)
    const studio=internal&&message.platform==='infoq'&&sender.documentId?{tabId:sender.tab.id,documentId:sender.documentId}:undefined
    const deliver=internal?(payload,report,checkpoint)=>deliverArticle(payload,report,checkpoint,studio,true):deliverArticle
    const operation=message.type==='deliveryStart'
      ?startDelivery(message,sender.origin,deliver,{windowId:sender.tab?.windowId}).then(()=>({accepted:true}))
      :deliveryStatus(message,sender.origin).then(async status=>{
        if(message.platform==='zhihu'&&(status.unknown||status.result?.error)){
          const error=await openZhihuRequirement()
          if(error)return {result:{error}}
          if(status.result?.error){
            const canCheckZhihu=!!await savedZhihuEditor(message.taskId).catch(()=>null)
            return {...status,result:{...status.result,canCheckZhihu}}
          }
        }
        return status
      })
    operation.then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='importNotionImage'){
    importNotionImage(message.url,message.blockId,message.spaceId).then(reply,error=>
      reply(error instanceof ImageBackoff?{imageBackoff:true}:{error:error.message}))
    return true
  }
  if(message.type==='openLinkedDraft'){
    openLinkedDraft(message.platform,message.url,sender.tab?.windowId,message.title,message.excerpt,
      reviewKey(sender.origin,message.taskId,message.platform)).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='openCreatorDraft'){
    openCreatorDraft(message.platform,message.mediaId,sender.tab?.windowId,message.excerpt,
      reviewKey(sender.origin,message.taskId,message.platform)).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='openRedDraft'){
    openRedDraft(message.mediaId,message.title,sender.tab?.windowId,message.excerpt,
      reviewKey(sender.origin,message.taskId,'xiaohongshu')).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='wechatOpenEditor'){
    openWechatEditor(message.mediaId,message.title,sender.tab?.windowId,message.excerpt).then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='wechatStart'){
    try{startWechatJob(message,sender.origin,internalStudio(sender)?expandTaskPictures:undefined);reply({accepted:true})}
    catch(error){reply({error:error.message})}
    return
  }
  if(message.type==='wechatStatus'){
    wechatJobStatus(message.taskId,sender.origin).then(reply,()=>reply({error:'无法读取公众号任务回执'}))
    return true
  }
  if(message.type!=='distribute')return
  deliverLegacy(message,sender.origin).then(reply,err=>reply({error:err.message}))

  return true
}
