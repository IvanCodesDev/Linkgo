import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {deferredView} from './deferredView'
import {X} from 'lucide-react'
import type {Draft} from './data'
import {DraftConflict,type BackupSnapshot} from './workspace'
import type {ExistingTarget,Target} from './tasks'
import {isTarget,targets} from './deliveryTargets'
import type {BodyInfo,Preflight} from './preflight'
import type {Inspection} from './deliveryCompatibility'
import {prepareOriginals} from './distributionImages'

const DeliveryReview=deferredView('分发前检查',async()=>(await import('./DeliveryReview')).DeliveryReview)
const DocumentDestinations=deferredView('保存位置',async()=>(await import('./DocumentDestinations')).DocumentDestinations)
const previousStatus:Record<ExistingTarget['state'],string>={
  created:'已建稿',waitingEditor:'等待平台恢复',error:'需要处理',sending:'分发待确认'
}

type Scan={format:boolean,done:number,total:number,cancel:()=>void}
function DistributionScan({format,done,total,cancel}:Scan){
  const modal=useRef<HTMLDialogElement>(null)
  useEffect(()=>{modal.current?.showModal()},[])
  return <dialog ref={modal} className="duplicate picture-scan" aria-labelledby="scan-heading" onCancel={cancel}>
    <div className="modal-head"><h2 id="scan-heading">{format?'正在检查格式':'正在检查图片'}</h2><span>{done} / {total}</span></div>
    <progress aria-label={format?'检查格式进度':'检查图片进度'} value={done} max={total}/>
    <p className="muted">尚未分发，取消检查不会创建任务。</p>
    <button className="text-action" onClick={cancel}>取消检查</button>
  </dialog>
}

type StartOptions={
  another?:ExistingTarget[]
  approved?:Preflight['changes']
  locationApproved?:boolean
  inspect?:{skip:Target[]}
}
type DistributionOptions={
  saved?:{snapshot:BackupSnapshot,draft:Draft}
  checkSource?:(signal:AbortSignal)=>Promise<boolean>
  onTask?:(id:string)=>void
  onRepair?:(checks:Map<string,boolean>)=>void
  onEditTargets?:(id:string,targets:string[])=>void
  onSkip?:(skip:Target[])=>void
}
export function useDistribution(current:Draft,preview?:{info:BodyInfo,reportFailure:(failed:string[])=>void},blocked=false,{saved,checkSource,onTask,onRepair,onEditTargets,onSkip}:DistributionOptions={}){
  const checking=useRef<AbortController|null>(null)
  const [locationRequest,setLocationRequest]=useState<{session:Inspection,article:Draft,approved:Preflight['changes']}>()
  const [busy,setBusy]=useState(false)
  const [scan,setScan]=useState<Scan>()
  const [error,setError]=useState('')
  const [review,setReview]=useState<{session:Inspection,article:Draft,report:Preflight,locationApproved?:boolean,skip?:Target[],checks?:Map<string,boolean>}>()
  const [duplicate,setDuplicate]=useState<{session:Inspection,article:Draft,existing:ExistingTarget[],canRepeat:boolean,approved:Preflight['changes']}>()
  const modal=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(duplicate)modal.current?.showModal()},[duplicate])
  useLayoutEffect(()=>{
    setScan(undefined)
    setError('')
    setLocationRequest(undefined)
    setReview(undefined)
    setDuplicate(undefined)
    return ()=>{checking.current?.abort()}
  },[current,blocked])
  // The import history entry always refers to the original set of targets.
  // A second review can contain only the subset confirmed in the first one.
  function rememberSelection(scope:readonly string[],unchecked?:Target[]){
    if(!onSkip)return
    const omitted=current.targets.filter(isTarget).filter(id=>!scope.includes(id)||unchecked?.includes(id))
    if(unchecked||omitted.length)onSkip(omitted)
  }
  async function start(article:Draft,{another,approved=[],locationApproved,inspect}:StartOptions={}){
    if(blocked||checking.current)return
    if(!inspect)rememberSelection(article.targets)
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
    // Keep cancellation scoped to read-only preflight. Late clicks must
    // never interrupt a task reservation or a platform write.
    let scanning=true,visible=false,format=false,done=0,total=0
    const cancel=()=>{
      if(!scanning||checking.current!==controller)return
      controller.abort()
      finishScan()
      release()
    }
    const display=()=>{
      if(!controller.signal.aborted&&scanning&&total&&location.hash===path)setScan({format,done,total,cancel})
    }
    const delay=setTimeout(()=>{visible=true;display()},650)
    function finishScan(){
      if(!scanning)return
      scanning=false
      clearTimeout(delay)
      if(visible&&checking.current===controller)setScan(undefined)
    }
    let loading=true
    try{
      const [{checkDistributionPictures,distributionCover,imageProblems,inspectArticle,pictureResults,plannedCovers},{sendDraft,taskBodies},{canCreateAnother},{inspectConversions,inspectionFor},notion]=
        await Promise.all([import('./preflight'),import('./sendDraft'),import('./tasks'),import('./deliveryCompatibility'),
          article.source?.platform==='notion'?import('./notionParagraphs'):undefined])
      // The user may have changed articles while the first click loaded the writers.
      if(controller.signal.aborted||location.hash!==path)return
      loading=false
      if(notion)article=notion.readableNotionDraft(article)
      const checked=article.body===current.body&&article.markdown===current.markdown&&article.cover===current.cover&&article.variants===current.variants?preview:undefined
      // Closing the last dialog releases its cached formula bodies. A
      // changed source never inherits another article's conversions.
      const session=inspectionFor(article,taskBodies(article),review?.session??locationRequest?.session??duplicate?.session)
      const {prepare}=session
      const body=await prepare()
      if(controller.signal.aborted||location.hash!==path)return
      const plan=inspectArticle(article,article.targets.filter(isTarget),checked?.info,body)
      if(!plan.allowed.length&&plan.blocked.length){
        setReview({session,article,locationApproved,skip:inspect?.skip,report:plan,checks:plan.missingPictures?new Map():undefined})
        return
      }
      const progress=(count:number,size:number)=>{
        done=count
        total=size
        if(visible)display()
      }
      const files=session.originals??=new Map()
      let prepared=await prepareOriginals(plan,article.cover,files,controller.signal,progress)
      if(controller.signal.aborted||location.hash!==path)return
      if(!prepared.allowed.length){
        const failed=prepared.failedRemote??[]
        const checks=failed.some(src=>plan.pictures.includes(src))?pictureResults(plan.pictures,failed):undefined
        setReview({session,article,locationApproved,skip:inspect?.skip,report:prepared,checks})
        return
      }
      if(article.cover||Object.values(prepared.covers??{}).some(Boolean)){
        const {automaticCovers}=await import('./coverImage')
        const fallback='自动调整封面未完成，本次将使用原封面'
        const unchanged=approved.filter(issue=>issue.message===fallback).map(issue=>issue.platform)
        const {copies,failed}=await automaticCovers(article,prepared.allowed.filter(id=>!unchanged.includes(id)),files,controller.signal)
        if(controller.signal.aborted||location.hash!==path)return
        if(failed.length){
          prepared={...prepared,changes:prepared.changes.concat(failed.map(platform=>({platform,message:fallback})))}
        }
        if(Object.keys(copies).length){
          const variants={...article.variants}
          const defaults={...session.coverDefaults}
          for(const [id,item] of Object.entries(copies)){
            variants[id]={...variants[id],...item}
            defaults[id]={...current.variants?.[id],...item}
          }
          session.coverDefaults=defaults
          article={...article,variants}
          prepared={...prepared,covers:plannedCovers(article,prepared.allowed)}
        }
      }
      const {failed,report:ready}=await checkDistributionPictures(prepared,article.cover,!!checked,controller.signal,progress,files)
      if(controller.signal.aborted||location.hash!==path)return
      if(failed.length){
        const report=ready
        if(failed.length===1&&failed[0]===article.cover&&!report.pictures.includes(article.cover)){
          const blocked=report.allowed.map(platform=>({platform,message:'封面图片无法读取，可取消本次封面或返回编辑'}))
          setReview({session,article,locationApproved,skip:inspect?.skip,
            report:{...report,blocked:[...report.blocked,...blocked],changes:[],allowed:[]}})
          return
        }
        if(checked)return checked.reportFailure(failed)
        const blocked=imageProblems(report.pictures,distributionCover(article.cover,plan.allowed),failed).map(message=>({message}))
        const checks=pictureResults(report.pictures,failed)
        setReview({session,article,locationApproved,skip:inspect?.skip,checks:failed.some(src=>checks.has(src))?checks:undefined,report:{...report,blocked,changes:[],allowed:[]}})
        return
      }
      format=true
      done=0
      total=ready.allowed.length
      if(visible)display()
      const report=await inspectConversions(article,ready,session,controller.signal,count=>{
        done=count
        if(visible)display()
      })
      finishScan()
      if(controller.signal.aborted||location.hash!==path)return
      // Approval is scoped to the transformations actually shown. A later
      // image probe may discover another resize even with the same URL.
      const changed=report.changes.some(item=>!approved.some(old=>old.platform===item.platform&&old.message===item.message))
      if(inspect||report.blocked.length||changed){
        const checks=report.failedRemote?.some(src=>report.pictures.includes(src))?pictureResults(report.pictures,report.failedRemote):undefined
        setReview({session,article,locationApproved,skip:inspect?.skip,report,checks})
        return
      }
      if(article.targets.some(id=>(id==='dingtalk'||id==='tencentdocs'||id==='yuque'||id==='feishu'||id==='notion'||id==='obsidian'||id==='microsoft'||id==='reddit')&&(!locationApproved||!article.destinations?.[id]))){
        setLocationRequest({session,article,approved})
        return
      }
      if(controller.signal.aborted||location.hash!==path)return
      const existing=await sendDraft(article,id=>{
        release()
        if(!controller.signal.aborted&&location.hash===path){
          onTask?.(id)
          location.hash='task/'+id
        }
      },another,controller.signal,async()=>{
        // Check the persisted import after hashing, including on duplicate
        // confirmation. A different tab may have saved a newer revision.
        if(location.hash!==path)return controller.abort()
        if(saved){
          try{
            await saved.snapshot([saved.draft],false,controller.signal)
          }catch(reason){
            if(!controller.signal.aborted&&location.hash===path)setError(reason instanceof DraftConflict
              ?'稿件已在其他窗口修改或删除，本次未分发。请刷新后核对。'
              :'无法确认当前稿件已保存，本次未分发。请检查本机保存状态。')
            return controller.abort()
          }
        }
        const valid=!checkSource||await checkSource(controller.signal)
        if(!valid||location.hash!==path)controller.abort()
      },prepare,session.originals)
      if(existing&&location.hash===path&&!controller.signal.aborted){
        setDuplicate({session,article,existing,approved,canRepeat:existing.every(canCreateAnother)})
      }
    }catch{
      if(!controller.signal.aborted&&location.hash===path)setError(loading?'分发模块加载失败，请检查连接后重试。':scanning?'分发前检查未完成，请重新检查。':'任务记录保存失败，请检查本地存储和平台草稿箱')
    }finally{finishScan();release()}
  }
  const remaining=duplicate?.article.targets.filter(id=>isTarget(id)&&!duplicate.existing.some(e=>e.platform===id))??[]
  const ids=[...new Set(duplicate?.existing.map(e=>e.id))]
  const dialog=scan?<DistributionScan {...scan}/>:locationRequest?<DocumentDestinations article={locationRequest.article} close={()=>setLocationRequest(undefined)} confirm={article=>start(article,{approved:locationRequest.approved,locationApproved:true})}/>:review?
    <DeliveryReview original={review.session.coverDefaults?{...current,variants:{...current.variants,...review.session.coverDefaults}}:current}
      review={review} close={()=>setReview(undefined)} onRepair={onRepair} onEditTargets={onEditTargets}
      onSkip={unchecked=>rememberSelection(review.article.targets,unchecked)}
      recheck={(article,skip)=>start(article,{inspect:{skip},locationApproved:review.locationApproved})}
      confirm={article=>start(article,{approved:review.report.changes,locationApproved:review.locationApproved})}/>:duplicate&&<dialog ref={modal} className="duplicate" aria-labelledby="duplicate-heading" onCancel={()=>setDuplicate(undefined)}>
    <div className="modal-head"><h2 id="duplicate-heading">这份稿件已有分发记录</h2><button aria-label="关闭" onClick={()=>setDuplicate(undefined)}><X size={18}/></button></div>
    {ids.map(id=><div className="previous-task" key={id}>
      <span>{duplicate.existing.filter(e=>e.id===id).map(e=><span className="previous-platform" key={e.platform}>
        {targets[e.platform].name}<small>{e.needsCheck?'内容待核对':previousStatus[e.state]}</small>
      </span>)}</span>
      <a href={'#task/'+id} onClick={()=>setDuplicate(undefined)}>查看任务</a>
    </div>)}
    {remaining.length?<button className="primary" onClick={()=>start({...duplicate.article,targets:remaining},{approved:duplicate.approved,locationApproved:true})}>仅分发新增的 {remaining.length} 个平台</button>
      :duplicate.canRepeat?<button className="text-action" onClick={()=>start(duplicate.article,{another:duplicate.existing,approved:duplicate.approved,locationApproved:true})}>仍要另建草稿</button>
      :<p className="muted">请在已有任务中查看进度或重试。</p>}
  </dialog>
  function inspect(article:Draft,skip:Target[]=[]){return start(article,{inspect:{skip}})}
  return {start,inspect,busy,error,dialog}
}
