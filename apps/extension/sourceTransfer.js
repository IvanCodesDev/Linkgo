// Temporary, per-tab handoff. Never put the document or its URL in browser history.
const studioOrigin='http://127.0.0.1:5176'
// Only the self-contained download has an editor. Source checkouts and
// the local server kit keep their existing localhost workspace.
export function bundledOrigin(){
  if(globalThis.chrome?.runtime?.getManifest?.()?.options_page==='index.html')
    return chrome.runtime.getURL('').replace(/\/$/,'')
}
export function studioPage(origin){
  if(origin&&origin===bundledOrigin())return origin+'/index.html'
  if(origin===studioOrigin||origin==='http://localhost:5176')return origin+'/'
  throw new Error('文章编辑器地址无效')
}
export async function lastStudio(){
  const bundled=bundledOrigin()
  if(bundled)return bundled
  const {studioOrigin:origin}=await chrome.storage.local.get('studioOrigin')
  return origin==='http://localhost:5176'?origin:studioOrigin
}
const prefix='source-import:'
const key=id=>prefix+id
const lifetime=10*60*1000

export async function pruneSources(){
  const session=chrome.storage.session
  const all=await session.get(null)
  const expired=Object.keys(all).filter(k=>k.startsWith(prefix)&&!(all[k]?.expires>Date.now()))
  if(expired.length)await session.remove(expired)
}

export async function openImport(article,origin=bundledOrigin()||studioOrigin,notion){
  const editor=studioPage(origin)
  await pruneSources()
  const ticket=crypto.randomUUID()
  // Bind the ticket before the first studio request; do not navigate an
  // existing workbench where the user may still be editing another draft.
  const tab=await chrome.tabs.create({active:false,url:'about:blank'})
  try{
    const binding=notion?{['notion-link:'+tab.id]:{...notion,ticket,origin}}:{}
    await chrome.storage.session.set({[key(tab.id)]:{article,ticket,origin,expires:Date.now()+lifetime},...binding})
    await chrome.tabs.update(tab.id,{active:!notion,url:editor+'#import/'+ticket})
    return ticket
  }catch{
    // Navigation may fail after both entries were saved. Don't leave a
    // progress channel for a handoff that never reached the studio.
    await chrome.storage.session.remove([key(tab.id),'notion-link:'+tab.id]).catch(()=>{})
    await chrome.tabs.remove(tab.id).catch(()=>{})
    throw new Error('导入暂存失败，请关闭不用的导入页后重试')
  }
}

export async function discardSource(tabId){
  await chrome.storage.session.remove(key(tabId))
}
// Session storage has no atomic get-and-remove. Serialize a tab's reads
// and acknowledgements, including those racing a reload. Never retain the
// article in the queue or block an unrelated tab on a slow removal.
const transfers=new Map()
export async function importMessage(message,sender){
  const id=sender.tab?.id
  const expired={error:'导入已过期，请回到原文章重新打开 LinkGo'}
  if(!Number.isInteger(id)||sender.frameId!==0||!message.ticket)return expired
  const previous=transfers.get(id)
  let release
  const done=new Promise(resolve=>{release=resolve})
  transfers.set(id,done)
  try{
    await previous
    const row=(await chrome.storage.session.get(key(id)))[key(id)]
    if(!row||row.ticket!==message.ticket||row.origin!==sender.origin)return expired
    if(!(row.expires>Date.now())){await discardSource(id);return expired}
    if(message.type==='articleImported'){await discardSource(id);return {ok:true}}
    if(message.type==='readArticle')return {article:row.article}
    return expired
  }finally{
    release()
    if(transfers.get(id)===done)transfers.delete(id)
  }
}
