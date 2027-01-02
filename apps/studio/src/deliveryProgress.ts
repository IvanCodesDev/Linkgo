import {useCallback,useEffect,useState,useSyncExternalStore} from 'react'
import type {LocalTask,TaskSummary,Target} from './tasks'
import {watchDeliverySession} from './deliverySession'

export type DeliveryProgress={percent:number,label:string}
export type TaskProgress=Partial<Record<Target,DeliveryProgress>>
const empty:TaskProgress={}
const running=new Map<string,TaskProgress>()
const listeners=new Map<string,Set<()=>void>>()

export function subscribeProgress(taskId:string,listener:()=>void){
  const group=listeners.get(taskId)??new Set()
  listeners.set(taskId,group)
  group.add(listener)
  return ()=>{
    group.delete(listener)
    if(!group.size)listeners.delete(taskId)
  }
}

export function updateProgress(current:TaskProgress,platform:Target,value?:DeliveryProgress){
  const before=current[platform]
  if(before?.percent===value?.percent&&before?.label===value?.label)return current
  const next={...current}
  if(value)next[platform]=value
  else delete next[platform]
  return next
}

export function reportProgress(taskId:string,platform:Target,progress?:DeliveryProgress){
  const current=running.get(taskId)??empty
  const next=updateProgress(current,platform,progress)
  if(next===current)return
  if(Object.keys(next).length)running.set(taskId,next)
  else running.delete(taskId)
  listeners.get(taskId)?.forEach(listener=>listener())
}

export function useDeliveryProgress(taskId:string,task?:LocalTask|TaskSummary){
  const subscribe=useCallback((listener:()=>void)=>subscribeProgress(taskId,listener),[taskId])
  const local=useSyncExternalStore(subscribe,()=>running.get(taskId)??empty)
  const [remote,setRemote]=useState<Partial<Record<Target,{attempt:string,progress:DeliveryProgress}>>>()
  const observe=!!task&&!task.cancelledAt&&task.article.targets.some(id=>task[id as Target]?.state==='sending'&&!local[id as Target])
  useEffect(()=>{
    if(!observe){setRemote(undefined);return}
    return watchDeliverySession(taskId,({platform,attempt,progress},ended)=>{
      setRemote(current=>{
        const prior=current?.[platform]
        if(ended&&prior?.attempt!==attempt)return current
        if(!ended&&prior?.attempt===attempt&&prior.progress.percent===progress.percent&&prior.progress.label===progress.label)return current
        const next={...current}
        if(ended)delete next[platform]
        else next[platform]={attempt,progress}
        return next
      })
    })
  },[taskId,observe])
  if(!observe||!remote)return local
  const combined={...local}
  for(const platform of Object.keys(remote) as Target[]){
    const state=task[platform]
    const tick=remote[platform]
    if(!combined[platform]&&tick&&state?.state==='sending'&&state.attempt===tick.attempt)combined[platform]=tick.progress
  }
  return combined
}

// A worker may alternate between the same upload and retry messages. Only
// a higher percentage or a new step can extend the deadline. Real image
// batches often share a percentage, so keep numbered steps distinct.
export function progressDeadline(platform?:Target){
  let peak=-1,since=0
  const steps=new Set<string>()
  return (tick:DeliveryProgress)=>{
    const now=Date.now()
    if(tick.percent>peak){
      peak=tick.percent
      steps.clear()
    }
    const step=tick.percent+' '+tick.label
    if(!steps.has(step)||now<since){
      since=now
      // Bound memory even if a third-party editor reports many steps.
      if(steps.size>=128)steps.delete(steps.values().next().value!)
      steps.add(step)
    }
    // InfoQ enters the 80s before its native upload queue even starts.
    // Keep the upload budget through image repair, including after an
    // earlier readback reached 94%. Each readback has its own short limit.
    const uploading=peak<80||platform==='infoq'&&tick.percent<94
    return now-since>(uploading?600000:180000)
  }
}

// Up to six historical tasks can wake together, each with many destinations.
// Limit only passive reads. Live delivery and explicit user checks bypass this
// queue, and the extension's response deadline starts when a read actually runs.
const observers=new Set<()=>void>()
const waiting=new Set<()=>Promise<void>>()
const passiveLimit=12
let readingCount=0
function drain(){
  while(readingCount<passiveLimit&&waiting.size&&document.visibilityState!=='hidden'){
    const next=waiting.values().next().value!
    waiting.delete(next)
    readingCount++
    void next().finally(()=>{readingCount--;drain()})
  }
}
function wakeObservers(){
  if(document.visibilityState==='hidden')waiting.clear()
  for(const wake of observers)wake()
}
function onRestore(event:PageTransitionEvent){
  if(event.persisted)wakeObservers()
}

// The 51CTO editor handoff can temporarily return a mixture of empty,
// disconnected and previous-attempt replies. Keep one budget across views.
export const receiptMissLimit=(platform?:Target,attempt?:string)=>platform==='51cto'&&attempt?7:3

export function pollReceipt(read:(signal:AbortSignal)=>Promise<DeliveryProgress|undefined>,
  report:(progress?:DeliveryProgress)=>void,delay:number,platform?:Target,attempt?:string){
  const controller=new AbortController()
  const {signal}=controller
  const stale=progressDeadline(platform)
  const missLimit=receiptMissLimit(platform,attempt)
  let failures=0
  let idle=0
  let reading=false
  let timer:ReturnType<typeof setTimeout>|undefined
  function schedule(ms:number){
    if(!signal.aborted&&document.visibilityState!=='hidden')timer=setTimeout(refresh,ms)
  }
  function refresh(){
    clearTimeout(timer)
    if(reading||signal.aborted||document.visibilityState==='hidden')return
    waiting.add(run)
    drain()
  }
  async function run(){
    reading=true
    let interval=3500
    try{
      const progress=await read(signal)
      const value=progress&&!stale(progress)?progress:undefined
      if(!signal.aborted)report(value)
      if(value)idle=0
      // Lost acknowledgements often arrive just after the task reopens.
      // Check promptly at first, then back off for long-lived unknown jobs.
      else if(++idle>3)interval=Math.min(60000,15000*(idle-3))
      failures=0
    }catch{
      // Keep the last reported percentage through a brief interruption.
      if(!signal.aborted&&++failures===missLimit)report()
    }finally{
      reading=false
      schedule(failures>=missLimit?15000:interval)
    }
  }
  if(!observers.size){
    window.addEventListener('focus',wakeObservers)
    window.addEventListener('online',wakeObservers)
    window.addEventListener('pageshow',onRestore)
    document.addEventListener('visibilitychange',wakeObservers)
  }
  observers.add(refresh)
  schedule(delay)
  return ()=>{
    controller.abort()
    clearTimeout(timer)
    waiting.delete(run)
    observers.delete(refresh)
    if(!observers.size){
      window.removeEventListener('focus',wakeObservers)
      window.removeEventListener('online',wakeObservers)
      window.removeEventListener('pageshow',onRestore)
      document.removeEventListener('visibilitychange',wakeObservers)
    }
  }
}
