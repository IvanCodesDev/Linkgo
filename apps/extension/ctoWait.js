import {saveCtoDraft} from './save51cto.js'
import {attemptOf} from './deliveryQueue.js'

// Only a newly loaded first-party editor can resume a job whose first attempt
// stopped before submitting. Browsing other sites and selecting an old tab
// never trigger a lookup or a submission.
const prefix='cto-wait:'

export async function queueCto(key,origin,windowId,message){
  if(!Number.isInteger(windowId)||windowId<0)return false
  const {platform,taskId,title,markdown,excerpt,images}=message
  try{
    await chrome.storage.session.set({[prefix+key]:{
      origin,windowId,since:Date.now(),message:{...attemptOf(message),platform,taskId,title,markdown,excerpt:excerpt??'',images,verifyOnly:message.verifyOnly===true},
    }})
    return true
  }catch{return false}
}

export async function isCtoQueued(key){
  return (await chrome.storage.session.getBytesInUse(prefix+key))>0
}

export function dequeueCto(key){
  return chrome.storage.session.remove(prefix+key)
}

async function jobsInWindow(windowId){
  return Object.entries(await chrome.storage.session.get(null))
    .filter(([key,job])=>key.startsWith(prefix)&&job.windowId===windowId)
}

export async function clearCtoWindow(windowId){
  const jobs=await jobsInWindow(windowId)
  if(jobs.length)await chrome.storage.session.remove(jobs.map(([key])=>key))
}

export async function onCtoPageLoaded(tab, resume){
  if(!tab.active||!tab.url)return
  const url=new URL(tab.url)
  if(url.origin!=='https://blog.51cto.com')return
  const list=/^\/creative-center\/draft\/?$/.test(url.pathname)
  const editor=/^\/blogger\/publish\/?$/.test(url.pathname)&&!url.searchParams.has('did')&&!url.searchParams.has('blog_id')
  if(!list&&!editor)return
  const jobs=(await jobsInWindow(tab.windowId)).filter(([,job])=>!!job.message.verifyOnly===list)
  if(!jobs.length)return
  const [page]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:saveCtoDraft,args:[list?'listReady':'resumeReady','']})
  if(!page?.documentId||!page.result?.loadedAt)return
  const writer={id:tab.id,documentId:page.documentId}
  for(const [,job] of jobs){
    if(job.since<=page.result.loadedAt)await resume(job,writer)
  }
}
