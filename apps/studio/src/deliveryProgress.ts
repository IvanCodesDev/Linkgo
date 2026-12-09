import {useSyncExternalStore} from 'react'
import type {Target} from './tasks'

export type DeliveryProgress={percent:number,label:string}
let running:Record<string,DeliveryProgress>={}
const listeners=new Set<()=>void>()
const subscribe=(listener:()=>void)=>{
  listeners.add(listener)
  return ()=>{listeners.delete(listener)}
}
export function reportProgress(taskId:string,platform:Target,progress?:DeliveryProgress){
  const key=taskId+'/'+platform
  running={...running}
  if(progress)running[key]=progress
  else delete running[key]
  for(const listener of listeners)listener()
}
export function useDeliveryProgress(){
  return useSyncExternalStore(subscribe,()=>running)
}
