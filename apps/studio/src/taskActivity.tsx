import {useState,useLayoutEffect,type Dispatch,type SetStateAction} from 'react'
import {isTarget} from './deliveryTargets'
import {awaitingReceipt,type LocalTask,type TaskSummary,type Target} from './tasks'
import {pollReceipt,updateProgress,useDeliveryProgress,type TaskProgress} from './deliveryProgress'

export function progressPercent(task:LocalTask|TaskSummary,selected:Target[],running:TaskProgress){
  const included=selected.filter(id=>task[id]?.state!=='cancelled')
  if(!included.length)return 0
  return Math.floor(included.reduce((sum,id)=>{
    const result=task[id]
    const done=result?.state==='created'||result?.state==='error'&&!awaitingReceipt(result)
    return sum+(running[id]?.percent??(done?100:0))
  },0)/included.length)
}

export function useTaskActivity(id:string,task?:LocalTask|TaskSummary,pending?:ReadonlySet<string>){
  const live=useDeliveryProgress(id,task)
  const [restored,setRestored]=useState<TaskProgress>({})
  const selected=task?.article.targets.filter(isTarget)??[]
  const running:TaskProgress={}
  const monitors=selected.map(platform=>{
    if(!task||task.cancelledAt)return null
    const result=task[platform]
    // A final receipt takes precedence over the last progress tick. Another
    // platform's retry must never hide this draft's editor button.
    if(result?.state==='created'||result?.state==='cancelled')return null
    if(live[platform]){
      running[platform]=live[platform]
      return null
    }
    if(pending?.has(id+'/'+platform))return null
    if((result?.state==='sending'&&!result.preparing)||awaitingReceipt(result)||(platform==='51cto'&&result?.state==='waitingEditor')){
      running[platform]=restored[platform]
      return <ReceiptMonitor key={platform} task={task} platform={platform} restore={setRestored}/>
    }
    return null
  })
  return {selected,running,monitors,active:selected.some(platform=>running[platform])}
}

function ReceiptMonitor({task,platform,restore}:{task:LocalTask|TaskSummary,platform:Target,restore:Dispatch<SetStateAction<TaskProgress>>}){
  const result=task[platform]
  const waiting=result?.state==='waitingEditor'
  const attempt=result?.state==='sending'||result?.state==='waitingEditor'?result.attempt:result?.state==='error'?result.failureId:undefined
  useLayoutEffect(()=>{
    // Completed history rows never need the receipt handlers. Keep one reader
    // per active attempt so its missed polls and expiry survive refreshes.
    let read:Parameters<typeof pollReceipt>[0]|undefined
    const stop=pollReceipt(async signal=>{
      if(!read){
        const {syncWaitingCto,detachedReceiptReader}=await import('./deliveryReceipts')
        signal.throwIfAborted()
        read=waiting?signal=>syncWaitingCto(task,signal):detachedReceiptReader(task,platform)
      }
      return read(signal)
    },value=>restore(current=>updateProgress(current,platform,value)),waiting?0:650,platform,
      result?.state==='sending'?attempt:undefined)
    return ()=>{
      stop()
      restore(current=>updateProgress(current,platform))
    }
  },[task.id,platform,result?.state,attempt,restore])
  return null
}
