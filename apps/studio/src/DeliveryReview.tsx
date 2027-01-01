import {useEffect,useMemo,useRef,useState} from 'react'
import {ChevronDown,X} from 'lucide-react'
import type {Draft} from './data'
import type {Target} from './tasks'
import {isTarget,targets} from './deliveryTargets'
import {articleExcerpt,excerptCounter,excerptGroup} from './articleExcerpt'
import {forTarget,type Variant} from './variants'
import {titleMeasure,type Preflight} from './preflight'
import {AccountDialog} from './AccountDialog'
import {ImageRepair} from './ArticleOptions'
import {ImageHostAccess} from './ImageHostAccess'
import './deliveryReview.css'

type Review={article:Draft,report:Preflight,skip?:Target[],checks?:Map<string,boolean>}
type Props={
  review:Review
  original:Draft
  close:()=>void
  onRepair?:(checks:Map<string,boolean>)=>void
  onEditTargets?:(id:string,targets:string[])=>void
  onSkip?:(skip:Target[])=>void
  recheck:(article:Draft,skip:Target[])=>void
  confirm:(article:Draft)=>void
}

const categories=['需处理','需补图','有调整','格式通过'] as const
type Category=typeof categories[number]
// Show one short status in the list. Only differences and problems belong
// inside a platform's disclosure. Counts and routine details stay in the report.
function reviewRow(report:Preflight,id:Target){
  const blocked=!report.allowed.includes(id)
  const notes=report.compatibility?.platforms[id]??[]
  const issues=(blocked?report.blocked:report.changes).filter(item=>item.platform===id).map(item=>item.message)
  if(!blocked)for(const note of notes){
    if(note.tone==='info')continue
    // The excerpt field and the existing table warning already cover these.
    if(note.label==='简介')continue
    if(note.label==='表格'&&(id==='douyin'||id==='x'))continue
    const text=note.label+' · '+note.value
    if(!issues.includes(text))issues.push(text)
  }
  const status:Category=blocked?'需处理':notes.some(note=>note.tone==='repair')?'需补图'
    :issues.length||notes.some(note=>note.tone==='change')?'有调整':'格式通过'
  return {id,status,issues}
}

function Destination({id,article,original,issues,status,change,reset,edited}:{
  original:Draft,reset:()=>void,
  id:Target,article:Draft,issues:string[],status:Category,change:(patch:Variant)=>void,edited:boolean
}){
  const name=targets[id].name
  const outgoing=forTarget(article,id)
  const item=article.variants?.[id]
  const measure=titleMeasure(id,outgoing.title,outgoing.destinations?.feishu?.id==='personal-drive')
  const intro=articleExcerpt(id,outgoing.excerpt)
  const hasIntro=excerptGroup(id)!=='none'
  const baseline=original.variants?.[id]
  const modified=item?.title!==baseline?.title||item?.excerpt!==baseline?.excerpt||item?.cover!==baseline?.cover
  const hasCover=id!=='baijiahao'&&(item?.cover||article.cover||baseline?.cover)
  return <details className="review-target">
    <summary>
      <span>{name}</span>
      <small className={!edited&&(status==='需处理'||status==='需补图')?'review-blocked':''}>{edited?'待检查':status}</small>
      <ChevronDown size={16}/>
    </summary>
    {!edited&&issues.map(issue=><div className="review-message" key={issue}>{issue}</div>)}
    <div className="review-fields">
      <label>本次标题 {measure&&<small className={measure.invalid?'review-blocked':''}>{measure.size} / {measure.max}</small>}
        <input aria-label={name+'本次标题'} value={item?.title??article.title} placeholder={article.title}
          onChange={e=>change({title:e.target.value})}/>
      </label>
      {hasIntro?<label>本次简介 <small role="status">{excerptCounter(id,outgoing.excerpt)}</small>
        <textarea aria-label={name+'本次简介'} rows={3} value={outgoing.excerpt??''} placeholder="留空则不发送简介"
          onChange={e=>change({excerpt:e.target.value})}/>
      </label>:<small>不单独发送简介</small>}
      {intro.truncated&&intro.value&&<div className="review-preview">将发送的简介<br/>{intro.value}</div>}
      {hasCover&&<label className="review-cover">
        <input type="checkbox" checked={!!outgoing.cover} onChange={e=>change({cover:e.target.checked?undefined:''})}/>
        本次带上封面
        {outgoing.cover&&outgoing.coverCrop&&<span className="review-crop" aria-hidden="true">
          <img src={outgoing.cover} loading="lazy" alt=""/>{outgoing.coverCrop.ratio}
        </span>}
      </label>}
      {modified&&<button type="button" className="text-action" aria-label={'恢复'+name+'原设置'} onClick={reset}>恢复原设置</button>}
    </div>
  </details>
}

export function DeliveryReview({review,original,close,recheck,confirm,onRepair,onEditTargets,onSkip}:Props){
  const {article,report,checks}=review
  const modal=useRef<HTMLDialogElement>(null)
  useEffect(()=>{modal.current?.showModal()},[])
  // Keep changes in a private copy until rechecked. The underlying article
  // and the user's reusable platform settings remain untouched on Cancel.
  const [edits,setEdits]=useState<NonNullable<Draft['variants']>>({})
  const [accounts,setAccounts]=useState(false)
  const [repairing,setRepairing]=useState(false)
  const [skip,setSkip]=useState(()=>new Set(review.skip))
  const dirty=Object.keys(edits).length>0
  const copy=dirty?{...article,variants:{...article.variants,...edits}}:article
  const selected=[...new Set(article.targets.filter(isTarget))]
  const global=report.blocked.filter(issue=>!issue.platform)
  const rows=selected.map(id=>reviewRow(report,id))
    .sort((a,b)=>categories.indexOf(a.status)-categories.indexOf(b.status))
  const recipients=report.allowed.filter(id=>!skip.has(id))
  const scope=useMemo(()=>article.targets.filter(id=>isTarget(id)&&!skip.has(id)),[article.targets,skip])
  const ready=recipients.length
  const selection=ready?'已选 '+ready+' / '+selected.length:report.allowed.length?'请勾选平台':'请先处理下方问题'
  const action=ready<selected.length?(ready===1?'仅分发到 '+targets[recipients[0]].name:'仅分发到其余 '+ready+' 个平台')
    :report.changes.length?'确认转换并分发':'分发到 '+ready+' 个平台'
  return <dialog ref={modal} className="duplicate review" aria-labelledby="review-heading" onCancel={e=>{if(e.target===e.currentTarget)close()}}>
    <div className="modal-head"><h2 id="review-heading">分发前检查</h2><button aria-label="关闭" onClick={close}><X size={18}/></button></div>
    {!global.length&&<div className="review-note" role="status">
      <span>{dirty?'本次设置已更改':selection}</span>
      {scope.some(id=>id!=='obsidian')&&<button onClick={()=>setAccounts(true)}>检查已选账号</button>}
    </div>}
    <div className="review-list">
      {report.remoteIssue&&<div className="review-fields" role="status">{report.remoteIssue}
        {report.imageHosts&&<ImageHostAccess hosts={report.imageHosts} disabled={repairing}
          finish={granted=>{if(granted.length)recheck(copy,[...skip])}}/>}
        <button className="text-action" disabled={repairing} onClick={()=>recheck(copy,[...skip])}>重新检查原图</button>
      </div>}
      {global.map(({message})=><p key={message}>{message}</p>)}
      {report.restoreImages&&<ImageRepair allowBackup failed={report.restoreImages} onBusy={setRepairing}
        showRetry={!dirty} retry={()=>recheck(copy,[...skip])}/>}
      {!global.length&&rows.map(({id,status,issues})=><div className="review-row" key={id} data-platform={id} inert={repairing}>
        {selected.length>1&&report.allowed.includes(id)&&<input type="checkbox" aria-label={'本次分发到'+targets[id].name}
          checked={!skip.has(id)} onChange={e=>{
            const next=new Set(skip)
            if(e.target.checked)next.delete(id)
            else next.add(id)
            setSkip(next)
            onSkip?.([...next])
          }}/>}
        <Destination article={copy} id={id} original={original}
        reset={()=>setEdits(previous=>({...previous,[id]:original.variants?.[id]??{}}))}
        status={status} issues={issues} edited={!!edits[id]}
        change={patch=>setEdits(previous=>{
          const next={...(previous[id]??article.variants?.[id]),...patch}
          // A disabled cover can come from a previous round of review.
          if('cover' in patch){
            if(patch.cover===undefined)next.cover=original.variants?.[id]?.cover||undefined
            next.coverCrop=next.cover?original.variants?.[id]?.coverCrop:undefined
          }
          return {...previous,[id]:next}
        })}/></div>)}
    </div>
    {dirty?<button disabled={repairing} className="primary" onClick={()=>recheck(copy,[...skip])}>重新检查</button>:
      ready>0&&<button disabled={repairing} className="primary" onClick={()=>confirm({...article,targets:recipients})}>{action}</button>}
    {checks&&onRepair&&<button disabled={repairing} className="primary" onClick={()=>{close();onRepair(checks)}}>处理正文图片</button>}
    <button className="text-action" onClick={()=>{
      onEditTargets?.(article.id,scope)
      close()
      location.hash='editor/'+article.id
    }}>返回编辑</button>
    {accounts&&<AccountDialog scope={scope} close={()=>setAccounts(false)}/>}
  </dialog>
}
