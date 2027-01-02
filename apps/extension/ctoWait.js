import {saveCtoDraft} from './save51cto.js'
import {attemptOf,enqueueDelivery} from './deliveryQueue.js'

// Only a newly loaded first-party editor can resume a job whose first attempt
// stopped before submitting. Browsing other sites and selecting an old tab
// never trigger a lookup or a submission.
const prefix='cto-wait:'

// Removing a window is a read followed by a remove. Serialize just the
// session edits so that it cannot remove a new wait under the same task key.
let edits=Promise.resolve()
function editQueue(work){
  const next=edits.then(work)
  edits=next.catch(()=>{})
  return next
}

export async function queueCto(key,origin,windowId,message){
  if(!Number.isInteger(windowId)||windowId<0)return false
  const {platform,taskId,title,markdown,excerpt,images}=message
  try{
    const job={origin,windowId,since:Date.now(),ticket:crypto.randomUUID(),
      message:{...attemptOf(message),platform,taskId,title,markdown,excerpt:excerpt??'',images,verifyOnly:message.verifyOnly===true}}
    await editQueue(()=>chrome.storage.session.set({[prefix+key]:job}))
    return true
  }catch{return false}
}

export async function isCtoQueued(key){
  return (await chrome.storage.session.getBytesInUse(prefix+key))>0
}

export function dequeueCto(key){
  return editQueue(()=>chrome.storage.session.remove(prefix+key))
}

async function jobsInWindow(windowId){
  return Object.entries(await chrome.storage.session.get(null))
    .filter(([key,job])=>key.startsWith(prefix)&&job?.windowId===windowId)
}

export function clearCtoWindow(windowId){
  return editQueue(async()=>{
    const jobs=await jobsInWindow(windowId)
    if(jobs.length)await chrome.storage.session.remove(jobs.map(([key])=>key))
  })
}

function handoffMode(tab){
  if(!tab?.active||!tab.url||tab.pendingUrl)return
  const url=new URL(tab.url)
  if(url.origin!=='https://blog.51cto.com'||url.searchParams.has('did')||url.searchParams.has('blog_id'))return
  if(/^\/creative-center\/draft\/?$/.test(url.pathname))return 'listReady'
  if(/^\/blogger\/publish\/?$/.test(url.pathname))return 'resumeReady'
}

export async function onCtoPageLoaded(tab, resume){
  const mode=handoffMode(tab)
  if(!mode)return
  const jobs=(await jobsInWindow(tab.windowId)).filter(([,job])=>job.message?.platform==='51cto'&&
    !!job.message.verifyOnly===(mode==='listReady'))
  const stillEligible=async()=>{
    const live=await chrome.tabs.get(tab.id)
    return live.windowId===tab.windowId&&handoffMode(live)===mode
  }
  for(const [key,job] of jobs){
    // Resume uses the existing tab directly, so acquire the same platform
    // slot as a normal delivery before claiming any waiting manuscript.
    await enqueueDelivery('51cto',()=>{},async()=>{
      if(!await stillEligible()||!await isCtoQueued(key.slice(prefix.length)))return
      const [page]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:saveCtoDraft,args:[mode,'']})
      if(!page?.documentId||!page.result?.loadedAt||!(job.since<=page.result.loadedAt))return
      const queued=(await chrome.storage.session.get(key))[key]
      if(queued?.windowId!==tab.windowId||queued.ticket!==job.ticket||queued.since!==job.since)return
      if(await stillEligible())await resume(job,{id:tab.id,documentId:page.documentId,windowId:tab.windowId})
    }).catch(()=>{/* A closed tab or a failed claim must not strand the other tasks. */})
  }
}
