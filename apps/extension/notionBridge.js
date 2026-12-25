import {lastStudio,openImport,studioPage} from './sourceTransfer.js'

const ports=new Map()
let catalog
function platforms(){
  return catalog??=fetch(chrome.runtime.getURL('notionPlatforms.json')).then(r=>r.json())
}

export function notionPage(url){
  try{
    const address=new URL(url)
    if(!/^https:\/\/(?:(?:www\.)?notion\.(?:so|com)|app\.notion\.com)$/.test(address.origin))return
    const id=address.searchParams.get('p')||address.pathname.replace(/\/$/,'').split('/').pop()
    return id.replace(/-/g,'').match(/[\da-f]{32}$/i)?.[0].toLowerCase()
  }catch{return}
}

// Only the top-frame isolated script may initiate an import. Studio may report
// status for its own tab and ticket, but never choose a Notion destination.
export async function notionRequest(msg,sender){
  // Notion navigates via pushState. Chrome can retain the URL at injection
  // on MessageSender even after the visible tab has switched documents.
  const live=await chrome.tabs.get(sender.tab.id)
  const page=notionPage(live.url)
  if(!page||new URL(live.url).origin!==sender.origin)throw Error('请从 Notion 文章页打开 LinkGo')
  if(page!==msg.page)throw Error('页面已切换，请重新打开 LinkGo')
  const origin=await lastStudio()
  if(msg.action==='history'){
    await chrome.tabs.create({url:studioPage(origin)+'#history/'+page})
    return {ok:true}
  }
  if(msg.action==='catalog'){
    const {notionTargets=[]}=await chrome.storage.local.get('notionTargets')
    return {rows:await platforms(),selected:notionTargets}
  }
  if(msg.action==='import'){
    const {title,html,count,cover,excerpt,targets}=msg.article
    const ids=new Set((await platforms()).map(([id])=>id))
    if(!title?.trim()||!html||!Array.isArray(targets)||targets.some(id=>!ids.has(id)))throw Error('请检查文章和目标平台')
    const source={platform:'notion',url:'https://www.notion.so/'+page}
    const article={source,title,html,count,cover,excerpt,targets:[...new Set(targets)]}
    const binding=targets.length?{tab:sender.tab.id,page,targets:article.targets}:undefined
    const ticket=await openImport(article,origin,binding)
    if(binding)await chrome.storage.local.set({notionTargets:article.targets}).catch(()=>{})
    return {ticket}
  }
  const session=await chrome.storage.session.get(null)
  const entry=Object.entries(session).find(([key,row])=>key.startsWith('notion-link:')&&
    row.ticket===msg.ticket&&row.tab===sender.tab.id&&row.page===page)
  if(!entry)throw Error('文章编辑器标签已关闭，请从分发记录查看')
  const [key,binding]=entry
  if(msg.action==='details'){
    const tab=await chrome.tabs.update(Number(key.split(':')[1]),{active:true})
    if(tab.windowId!==sender.tab.windowId)await chrome.windows.update(tab.windowId,{focused:true})
    return {ok:true}
  }
  if(msg.action==='open'&&binding.targets.includes(msg.platform)){
    const port=ports.get(msg.ticket)
    if(!port)throw Error('请在任务详情打开草稿')
    port.postMessage({platform:msg.platform})
    return {ok:true}
  }
  throw Error('无效操作')
}

export function connectNotion(port){
  const ticket=port.name.slice('linkgo-notion:'.length)
  const key='notion-link:'+port.sender.tab?.id
  const ready=chrome.storage.session.get(key).then(data=>{
    const binding=data[key]
    if(binding?.ticket===ticket&&binding.origin===port.sender.origin)return binding
  }).catch(()=>undefined)
  let disconnected=false
  port.onDisconnect.addListener(()=>{
    disconnected=true
    if(ports.get(ticket)===port)ports.delete(ticket)
  })
  port.onMessage.addListener(async status=>{
    const binding=await ready
    if(disconnected||!binding)return
    ports.set(ticket,port)
    chrome.tabs.sendMessage(binding.tab,{type:'notionStatus',page:binding.page,ticket,status},{frameId:0}).catch(()=>{})
  })
}
