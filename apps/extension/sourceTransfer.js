// Temporary, per-tab handoff. Never put the document or its URL in browser history.
const studioOrigin='http://127.0.0.1:5176'
export async function lastStudio(){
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

export async function openImport(article,origin=studioOrigin,notion){
  if(origin!==studioOrigin&&origin!=='http://localhost:5176')throw new Error('文章编辑器地址无效')
  await pruneSources()
  const ticket=crypto.randomUUID()
  // Bind the ticket before the first studio request; do not navigate an
  // existing workbench where the user may still be editing another draft.
  const tab=await chrome.tabs.create({active:false,url:'about:blank'})
  try{
    const binding=notion?{['notion-link:'+tab.id]:{...notion,ticket,origin}}:{}
    await chrome.storage.session.set({[key(tab.id)]:{article,ticket,origin,expires:Date.now()+lifetime},...binding})
    await chrome.tabs.update(tab.id,{active:!notion,url:origin+'/#import/'+ticket})
    return ticket
  }catch{
    await discardSource(tab.id)
    await chrome.tabs.remove(tab.id).catch(()=>{})
    throw new Error('导入暂存失败，请关闭不用的导入页后重试')
  }
}

export async function discardSource(tabId){
  await chrome.storage.session.remove(key(tabId))
}
export async function importMessage(message,sender){
  const id=sender.tab?.id
  const expired={error:'导入已过期，请回到原文章重新打开 LinkGo'}
  if(!Number.isInteger(id)||sender.frameId!==0||!message.ticket)return expired
  const row=(await chrome.storage.session.get(key(id)))[key(id)]
  if(!row||row.ticket!==message.ticket||row.origin!==sender.origin)return expired
  if(row.expires<=Date.now()){await discardSource(id);return expired}
  if(message.type==='articleImported'){await discardSource(id);return {ok:true}}
  if(message.type==='readArticle')return {article:row.article}
  return expired
}
