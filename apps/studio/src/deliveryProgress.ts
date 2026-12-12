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

// Each platform has its own timer. A slow or unavailable extension response
// must not block the other platforms or cause overlapping status requests.
export function pollReceipt(read:(signal:AbortSignal)=>Promise<DeliveryProgress|undefined>,
  report:(progress?:DeliveryProgress)=>void,delay:number){
  const controller=new AbortController()
  const {signal}=controller
  let failures=0
  let reading=false
  let timer=setTimeout(refresh,delay)
  async function refresh(){
    if(reading||signal.aborted)return
    clearTimeout(timer)
    reading=true
    try{
      const value=await read(signal)
      if(!signal.aborted)report(value)
      failures=0
    }catch{
      // Keep the last reported percentage through a brief interruption.
      if(!signal.aborted&&++failures===3)report()
    }finally{
      reading=false
      if(!signal.aborted)timer=setTimeout(refresh,failures>=3?15000:3500)
    }
  }
  window.addEventListener('focus',refresh)
  return ()=>{
    controller.abort()
    clearTimeout(timer)
    window.removeEventListener('focus',refresh)
  }
}
