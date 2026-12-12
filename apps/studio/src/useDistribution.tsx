import {useEffect,useRef,useState} from 'react'
import {X} from 'lucide-react'
import type {Draft} from './data'
import type {ExistingTarget} from './tasks'
import {isTarget,sendDraft,targets} from './sendDraft'
import {checkPictures,imageProblems,inspectArticle,type BodyInfo,type Preflight} from './preflight'

export function useDistribution(current:Draft,checkedBody?:BodyInfo){
  const checking=useRef<AbortController|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [review,setReview]=useState<{article:Draft,report:Preflight}>()
  const [duplicate,setDuplicate]=useState<{article:Draft,existing:ExistingTarget[]}>()
  const modal=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(duplicate||review)modal.current?.showModal()},[duplicate,review])
  useEffect(()=>{
    setError('')
    setReview(undefined)
    setDuplicate(undefined)
    return ()=>{checking.current?.abort()}
  },[current])
  async function start(article:Draft,another?:ExistingTarget[],approved=false){
    if(checking.current)return
    const controller=new AbortController()
    checking.current=controller
    setReview(undefined)
    setDuplicate(undefined)
    setError('')
    setBusy(true)
    const path=location.hash
    function release(){
      if(checking.current===controller){checking.current=null;setBusy(false)}
    }
    try{
      const checked=article.body===current.body&&article.cover===current.cover?checkedBody:undefined
      const report=inspectArticle(article,article.targets.filter(isTarget),checked)
      if(report.blocked.length||(!approved&&report.changes.length)){
        setReview({article,report})
        return
      }
      if(!checked){
        const sources=article.cover?[...report.pictures,article.cover]:report.pictures
        const failed=await checkPictures(sources,controller.signal)
        if(controller.signal.aborted||location.hash!==path)return
        if(failed.length){
          const blocked=imageProblems(report.pictures,article.cover,failed).map(message=>({message}))
          setReview({article,report:{...report,blocked,changes:[],allowed:[]}})
          return
        }
      }
      const existing=await sendDraft(article,id=>{
        release()
        if(location.hash===path)location.hash='task/'+id
      },another)
      if(existing&&location.hash===path&&!controller.signal.aborted)setDuplicate({article,existing})
    }catch{
      if(!controller.signal.aborted&&location.hash===path)setError('任务记录保存失败，请检查本地存储和平台草稿箱')
    }finally{release()}
  }
  const remaining=duplicate?.article.targets.filter(id=>isTarget(id)&&!duplicate.existing.some(e=>e.platform===id))??[]
  const ids=[...new Set(duplicate?.existing.map(e=>e.id))]
  const dialog=review?<dialog ref={modal} className="duplicate review" aria-labelledby="review-heading" onCancel={()=>setReview(undefined)}>
    <div className="modal-head"><h2 id="review-heading">分发前检查</h2><button aria-label="关闭" onClick={()=>setReview(undefined)}><X size={18}/></button></div>
    {[...review.report.blocked,...review.report.changes].map(({platform,message})=>
      <p key={(platform||'')+message}>{platform&&<strong>{targets[platform].name}</strong>}{message}</p>)}
    {review.report.allowed.length>0&&<button className="primary" onClick={()=>start({...review.article,targets:review.report.allowed},undefined,true)}>
      {!review.report.blocked.length?'确认转换并分发':review.report.allowed.length===1?'仅分发到 '+targets[review.report.allowed[0]].name:'仅分发到其余 '+review.report.allowed.length+' 个平台'}
    </button>}
    <button className="text-action" onClick={()=>{setReview(undefined);location.hash='editor/'+review.article.id}}>返回编辑</button>
  </dialog>:duplicate&&<dialog ref={modal} className="duplicate" aria-labelledby="duplicate-heading" onCancel={()=>setDuplicate(undefined)}>
    <div className="modal-head"><h2 id="duplicate-heading">这份稿件已有分发记录</h2><button aria-label="关闭" onClick={()=>setDuplicate(undefined)}><X size={18}/></button></div>
    {ids.map(id=><div className="previous-task" key={id}>
      <span>{duplicate.existing.filter(e=>e.id===id).map(e=>targets[e.platform].name).join('、')}</span>
      <a href={'#task/'+id} onClick={()=>setDuplicate(undefined)}>查看任务</a>
    </div>)}
    {remaining.length?<button className="primary" onClick={()=>start({...duplicate.article,targets:remaining},undefined,true)}>仅分发新增的 {remaining.length} 个平台</button>
      :duplicate.existing.every(e=>e.state==='created')?<button className="text-action" onClick={()=>start(duplicate.article,duplicate.existing,true)}>仍要另建草稿</button>
      :<p className="muted">请在已有任务中查看进度或重试。</p>}
  </dialog>
  return {start,busy,error,dialog}
}
