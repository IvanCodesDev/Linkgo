import {startDelivery,deliveryStatus} from './deliveryJobs.js'
import {importNotionImage} from './notionImage.js'
import {openLinkedDraft} from './openLinkedDraft.js'
import {wechatDraft,openWechatEditor} from './wechat.js'
import {startWechatJob,wechatJobStatus} from './wechatJobs.js'
import {socialDraft,openRedDraft,openZhihuRequirement} from './socialDraft.js'
import {communityDraft} from './communityDraft.js'
import {onCtoPageLoaded,clearCtoWindow} from './ctoWait.js'
import {distributeJuejin} from './juejinUpload.js'
import {csdnDraft} from './csdn.js'
import {aliyunDraft} from './aliyunDraft.js'
import {baijiahaoDraft} from './baijiahaoDraft.js'
import {toutiaoDraft} from './toutiaoDraft.js'
import {volcengineDraft} from './volcengineDraft.js'
import {primebotDraft} from './primebotDraft.js'
import {huaweiDraft} from './huaweiDraft.js'
import {yuqueDraft,yuqueFolders,addYuqueEntry} from './yuque.js'
import {personalDraft,personalFolders} from './feishuWeb.js'
import {feishuDraft,feishuFolders} from './feishu.js'
import {columnDraft} from './columnDraft.js'
import {oschinaDraft} from './oschinaDraft.js'
import {creatorDraft,openCreatorDraft} from './creatorDraft.js'
import {enqueueDelivery} from './deliveryQueue.js'
import {pruneUploadCache} from './uploadCache.js'
import {discardSource,importMessage,pruneSources} from './sourceTransfer.js'
pruneUploadCache().catch(()=>{})
pruneSources().catch(()=>{})
chrome.tabs.onRemoved.addListener(id=>{discardSource(id).catch(()=>{})})
const studio = new Set(['http://127.0.0.1:5176', 'http://localhost:5176'])

function deliverArticle(message,report=()=>{},checkpoint){
  if(message.repair&&message.type!=='deliveryStart')return Promise.reject(new Error('请从原任务修复草稿'))
  return enqueueDelivery(message.platform??'juejin',report,()=>runArticle(message,report,checkpoint))
}

async function runArticle(message,report,checkpoint){
  switch(message.platform??'juejin'){
    case 'yuque':return yuqueDraft(message,report,checkpoint)
    case 'feishu':return (message.destination?.id==='personal-drive'?personalDraft:feishuDraft)(message,report,checkpoint)
    case 'weibo':
    case 'bilibili':return columnDraft(message,report,checkpoint)
    case 'oschina':return oschinaDraft(message,report)
    case 'x':
    case 'douyin':return creatorDraft(message,report)
    case 'wechat':return wechatDraft(message,report)
    case 'infoq':
    case 'zhihu':
    case 'xiaohongshu':return socialDraft(message,report)
    case 'tencent':return communityDraft(message,report,undefined,checkpoint)
    case '51cto':return communityDraft(message,report)
    case 'csdn':return csdnDraft(message,report)
    case 'aliyun':return aliyunDraft(message,report)
    case 'baijiahao':return baijiahaoDraft(message,report,checkpoint)
    case 'toutiao':return toutiaoDraft(message,report,checkpoint)
    case 'volcengine':return volcengineDraft(message,report)
    case 'primebot':return primebotDraft(message,report,checkpoint)
    case 'huawei':return huaweiDraft(message,report)
    case 'juejin':{
      const result={}
      result.url=await distributeJuejin(message,report,checkpoint,()=>{result.coverPlacement='firstImage'})
      return result
    }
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
  if(message.type==='studioReady'){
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
  if(message.type==='documentFolders'&&['yuque','feishu'].includes(message.platform)){
    const list=message.platform==='yuque'?yuqueFolders(message.parent):message.personal?personalFolders():feishuFolders(message.access,message.parent)
    list.then(reply,error=>reply({error:error.message}))
    return true
  }
  if(message.type==='capabilities'){reply({version:chrome.runtime.getManifest().version,platforms:['yuque','feishu','weibo','bilibili','oschina','douyin','x','wechat','csdn','juejin','tencent','51cto','infoq','xiaohongshu','zhihu','aliyun','huawei','volcengine','primebot','toutiao','baijiahao'],baijiahaoHint:true,baijiahaoReadback:true,deliveryJobs:true,infoqReadback:true,redReadback:true,infoqImageRepair:true,socialRepair:true,xBlankDraft:true,yuqueResume:true,zhihuCover:false,quietDelivery:true,backgroundDelivery:true,progressStream:true,wechatJobs:true,wechatEditor:true,wechatPageSave:true});return}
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
  if(message.type==='openCreatorDraft'){
    openCreatorDraft(message.platform,message.mediaId,sender.tab?.windowId).then(reply,error=>reply({error:error.message}))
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
