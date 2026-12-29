import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {deliveryCorrection} from './correctionHints'
import {targets} from './deliveryTargets'
import type {LocalTask,Target} from './tasks'

function PictureDownload({task,id}:{task:LocalTask,id:Target}){
  const active=useRef<AbortController|null>(null)
  const [status,setStatus]=useState({busy:false,text:''})
  const result=task[id]
  const plan=result?.state==='created'?result.integrity?.picturePlan:undefined
  useLayoutEffect(()=>{
    setStatus({busy:false,text:''})
    return ()=>{active.current?.abort();active.current=null}
  },[task.id,id,plan])
  async function download(){
    if(active.current){
      active.current.abort()
      active.current=null
      setStatus({busy:false,text:''})
      return
    }
    const controller=new AbortController()
    active.current=controller
    const {signal}=controller
    setStatus({busy:true,text:'正在整理配图'})
    try{
      const [{postPictureZip},{downloadMarkdown}]=await Promise.all([import('./postPictureExport'),import('./markdownExport')])
      const {file,message}=await postPictureZip(task,id,signal,text=>setStatus({busy:true,text}))
      if(signal.aborted)return
      if(file)downloadMarkdown(file)
      setStatus({busy:false,text:message})
    }catch{
      if(!signal.aborted)setStatus({busy:false,text:'暂时无法下载，请在「查看本次稿件」核对配图。'})
    }finally{if(active.current===controller)active.current=null}
  }
  return <>
    {status.text&&<span role="status">{status.text}</span>}
    <button type="button" className="text-action" onClick={download}>
      {status.busy?'取消下载':'下载待补配图'}
    </button>
  </>
}

// Keep recovery actions on the affected draft only. A missing check is not a difference.
export function DeliveryCorrection({task,id,busy,onReview}:{
  task:LocalTask,id:Target,busy:boolean,onReview:()=>void
}){
  const correction=useMemo(()=>deliveryCorrection(task,id),[task,id])
  if(!correction)return null
  const {hint,missingPictures,review}=correction
  const action=review?.done?'撤销处理标记':'标记已处理'
  return <div className="delivery-error lookup-help">
    {hint&&<span>{hint}</span>}
    {missingPictures&&<PictureDownload task={task} id={id}/>}
    {review&&<button type="button" className="text-action" disabled={busy}
      aria-label={targets[id].name+' · '+review.label+' · '+action} onClick={onReview}>{action}</button>}
  </div>
}
