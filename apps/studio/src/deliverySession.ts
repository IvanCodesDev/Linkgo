import type {DeliveryProgress} from './deliveryProgress'
import type {Target} from './tasks'
import {isTarget} from './deliveryTargets'

type Tick={platform:Target,attempt:string,progress:DeliveryProgress}
const name=(id:string)=>'linkgo-progress/'+id
const lockName=(id:string,platform:Target)=>name(id)+'/'+platform

function channelFor(id:string){
  try{return new BroadcastChannel(name(id))}
  catch{return undefined}
}

function sessionLocks(){
  try{return window.navigator.locks}
  catch{return undefined}
}

// Only one window prepares a particular destination. IndexedDB arbitrates
// the final extension handoff even when Web Locks are unavailable.
export async function withDeliverySession<T>(id:string,platform:Target,attempt:string,
  work:(publish:(progress:DeliveryProgress)=>void)=>Promise<T>):Promise<T|undefined>{
  const locks=sessionLocks()
  const lockError='浏览器无法锁定 Obsidian 写入任务，请在支持本地仓库的桌面浏览器中重试。'
  if(!locks&&platform==='obsidian')throw Error(lockError)
  if(!locks)return work(()=>{})
  let entered=false
  async function run(lock:Lock|null){
    entered=true
    if(!lock)return
    const channel=channelFor(id)
    let last:DeliveryProgress|undefined
    function publish(){
      // Broadcasting is optional. An unavailable observer must never
      // interrupt a write after it has reached the extension.
      try{if(last)channel?.postMessage({platform,attempt,progress:last})}
      catch{ /* The task receipt remains authoritative. */ }
    }
    if(channel)channel.onmessage=event=>{if(event.data==='snapshot')publish()}
    try{
      return await work(value=>{
        if(last?.percent===value.percent&&last.label===value.label)return
        last={percent:value.percent,label:value.label}
        publish()
      })
    }finally{
      if(channel){channel.onmessage=null;channel.close()}
    }
  }
  try{return await locks.request(lockName(id,platform),{ifAvailable:true},run)}
  catch(error){
    // Restricted contexts may expose the API but deny the request.
    // Never replay a callback that has already started.
    if(entered)throw error
    // A local write stays resumable until its receipt commits. Without this
    // lock a second tab could miss the released filename reservation and
    // create another note. A queued fallback rechecks IndexedDB before I/O.
    if(platform==='obsidian'){
      try{return await locks.request(lockName(id,platform),run)}
      catch(reason){
        if(entered)throw reason
        throw Error(lockError)
      }
    }
    return work(()=>{})
  }
}

// A listener may arrive after the last tick. Ask for the current stage and
// use lock release to clear it, even if the sender crashed without notifying us.
export function watchDeliverySession(id:string,receive:(tick:Tick,ended:boolean)=>void){
  const locks=sessionLocks()
  if(!locks)return
  const channel=channelFor(id)
  if(!channel)return
  const controller=new AbortController()
  const {signal}=controller
  const watching=new Set<string>()
  channel.onmessage=({data})=>{
    if(signal.aborted||typeof data?.attempt!=='string'||!/^[\w-]{1,80}$/.test(data.attempt)||
      typeof data.platform!=='string'||!isTarget(data.platform)||!Number.isFinite(data.progress?.percent)||
      data.progress.percent<0||data.progress.percent>100||typeof data.progress.label!=='string')return
    const {platform,attempt,progress:{percent,label}}=data
    const tick:Tick={platform,attempt,progress:{percent,label}}
    const key=platform+'/'+attempt
    receive(tick,false)
    if(watching.has(key))return
    watching.add(key)
    const clear=()=>{
      watching.delete(key)
      if(!signal.aborted)receive(tick,true)
    }
    try{void locks.request(lockName(id,tick.platform),{mode:'shared',signal},clear).catch(clear)}
    catch{clear()}
  }
  try{channel.postMessage('snapshot')}
  catch{controller.abort();channel.close();return}
  // A restored tab may have missed every progress broadcast while frozen.
  // Only request a snapshot; never restart a delivery on page restore.
  const refresh=()=>{
    if(signal.aborted||document.visibilityState==='hidden')return
    try{channel.postMessage('snapshot')}catch{ /* Receipt polling remains available. */ }
  }
  const restored=(event:PageTransitionEvent)=>{if(event.persisted)refresh()}
  document.addEventListener('visibilitychange',refresh)
  window.addEventListener('pageshow',restored)
  return ()=>{
    document.removeEventListener('visibilitychange',refresh)
    window.removeEventListener('pageshow',restored)
    controller.abort()
    channel.close()
  }
}
