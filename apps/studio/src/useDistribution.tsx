import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {deferredView} from './deferredView'
import {X} from 'lucide-react'
import {canRestoreImage,filePath} from './articleFiles'
import type {Draft} from './data'
import type {ExistingTarget} from './tasks'
import {isTarget,targets} from './deliveryTargets'
import type {BodyInfo,Preflight} from './preflight'

const DocumentDestinations=deferredView('保存位置',async()=>(await import('./DocumentDestinations')).DocumentDestinations)
const previousStatus:Record<ExistingTarget['state'],string>={
  created:'已建稿',waitingEditor:'等待平台恢复',error:'需要处理',sending:'分发待确认'
}

export function useDistribution(current:Draft,preview?:{info:BodyInfo,reportFailure:(failed:string[])=>void},blocked=false,onTask?:(id:string)=>void){
  const checking=useRef<AbortController|null>(null)
  const [locationRequest,setLocationRequest]=useState<Draft>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [review,setReview]=useState<{article:Draft,report:Preflight,canRestore?:boolean}>()
  const [duplicate,setDuplicate]=useState<{article:Draft,existing:ExistingTarget[],canRepeat:boolean}>()
  const modal=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(duplicate||review)modal.current?.showModal()},[duplicate,review])
  useLayoutEffect(()=>{
    setError('')
    setLocationRequest(undefined)
    setReview(undefined)
    setDuplicate(undefined)
    return ()=>{checking.current?.abort()}
  },[current,blocked])
  async function start(article:Draft,another?:ExistingTarget[],approved=false,locationApproved=false){
    if(blocked||checking.current)return
    const controller=new AbortController()
    checking.current=controller
    setLocationRequest(undefined)
    setReview(undefined)
    setDuplicate(undefined)
    setError('')
    setBusy(true)
    const path=location.hash
    function release(){
      if(checking.current===controller){checking.current=null;setBusy(false)}
    }
    let loading=true
    try{
      const [{checkDistributionPictures,distributionCover,imageProblems,inspectArticle},{sendDraft},{canCreateAnother},notion]=
        await Promise.all([import('./preflight'),import('./sendDraft'),import('./tasks'),
          article.source?.platform==='notion'?import('./notionParagraphs'):undefined])
      // The user may have changed articles while the first click loaded the writers.
      if(controller.signal.aborted||location.hash!==path)return
      loading=false
      if(notion)article=notion.readableNotionDraft(article)
      const checked=article.body===current.body&&article.markdown===current.markdown&&article.cover===current.cover&&article.variants===current.variants?preview:undefined
      const plan=inspectArticle(article,article.targets.filter(isTarget),checked?.info)
      if(!plan.allowed.length&&plan.blocked.length){
        setReview({article,report:plan})
        return
      }
      const {failed,report}=await checkDistributionPictures(plan,article.cover,!!checked,controller.signal)
      if(controller.signal.aborted||location.hash!==path)return
      if(failed.length){
        if(checked)return checked.reportFailure(failed)
        const blocked=imageProblems(report.pictures,distributionCover(article.cover,plan.allowed),failed).map(message=>({message}))
        setReview({article,canRestore:failed.some(src=>canRestoreImage(filePath(src)??src)),report:{...report,blocked,changes:[],allowed:[]}})
        return
      }
      if(report.blocked.length||(!approved&&report.changes.length)){
        setReview({article,report})
        return
      }
      if(article.targets.some(id=>(id==='yuque'||id==='feishu'||id==='microsoft')&&(!locationApproved||!article.destinations?.[id]))){
        setLocationRequest(article)
        return
      }
      const existing=await sendDraft(article,id=>{
        release()
        if(!controller.signal.aborted&&location.hash===path){
          onTask?.(id)
          location.hash='task/'+id
        }
      },another,controller.signal)
      if(existing&&location.hash===path&&!controller.signal.aborted){
        setDuplicate({article,existing,canRepeat:existing.every(canCreateAnother)})
      }
    }catch{
      if(!controller.signal.aborted&&location.hash===path)setError(loading?'分发模块加载失败，请检查连接后重试。':'任务记录保存失败，请检查本地存储和平台草稿箱')
    }finally{release()}
  }
  const remaining=duplicate?.article.targets.filter(id=>isTarget(id)&&!duplicate.existing.some(e=>e.platform===id))??[]
  const ids=[...new Set(duplicate?.existing.map(e=>e.id))]
  const dialog=locationRequest?<DocumentDestinations article={locationRequest} close={()=>setLocationRequest(undefined)} confirm={article=>start(article,undefined,true,true)}/>:review?<dialog ref={modal} className="duplicate review" aria-labelledby="review-heading" onCancel={()=>setReview(undefined)}>
    <div className="modal-head"><h2 id="review-heading">分发前检查</h2><button aria-label="关闭" onClick={()=>setReview(undefined)}><X size={18}/></button></div>
    {[...review.report.blocked,...review.report.changes].map(({platform,message})=>
      <p key={(platform||'')+message}>{platform&&<strong>{targets[platform].name}</strong>}{message}</p>)}
    {review.report.allowed.length>0&&<button className="primary" onClick={()=>start({...review.article,targets:review.report.allowed},undefined,true)}>
      {!review.report.blocked.length?'确认转换并分发':review.report.allowed.length===1?'仅分发到 '+targets[review.report.allowed[0]].name:'仅分发到其余 '+review.report.allowed.length+' 个平台'}
    </button>}
    {review.canRestore&&<button className="primary" onClick={()=>{setReview(undefined);location.hash='content/'+review.article.id}}>前往补回原图</button>}
    <button className="text-action" onClick={()=>{setReview(undefined);location.hash='editor/'+review.article.id}}>返回编辑</button>
  </dialog>:duplicate&&<dialog ref={modal} className="duplicate" aria-labelledby="duplicate-heading" onCancel={()=>setDuplicate(undefined)}>
    <div className="modal-head"><h2 id="duplicate-heading">这份稿件已有分发记录</h2><button aria-label="关闭" onClick={()=>setDuplicate(undefined)}><X size={18}/></button></div>
    {ids.map(id=><div className="previous-task" key={id}>
      <span>{duplicate.existing.filter(e=>e.id===id).map(e=><span className="previous-platform" key={e.platform}>
        {targets[e.platform].name}<small>{e.needsCheck?'内容待核对':previousStatus[e.state]}</small>
      </span>)}</span>
      <a href={'#task/'+id} onClick={()=>setDuplicate(undefined)}>查看任务</a>
    </div>)}
    {remaining.length?<button className="primary" onClick={()=>start({...duplicate.article,targets:remaining},undefined,true,true)}>仅分发新增的 {remaining.length} 个平台</button>
      :duplicate.canRepeat?<button className="text-action" onClick={()=>start(duplicate.article,duplicate.existing,true,true)}>仍要另建草稿</button>
      :<p className="muted">请在已有任务中查看进度或重试。</p>}
  </dialog>
  return {start,busy,error,dialog}
}
