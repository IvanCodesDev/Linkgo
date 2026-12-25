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

function Destination({id,article,original,issues,blocked,change,reset,edited}:{
  original:Draft,reset:()=>void,
  id:Target,article:Draft,issues:string[],blocked:boolean,change:(patch:Variant)=>void,edited:boolean
}){
  const name=targets[id].name
  const outgoing=forTarget(article,id)
  const item=article.variants?.[id]
  const measure=titleMeasure(id,outgoing.title)
  const intro=articleExcerpt(id,outgoing.excerpt)
  const hasIntro=excerptGroup(id)!=='none'
  const baseline=original.variants?.[id]
  const modified=item?.title!==baseline?.title||item?.excerpt!==baseline?.excerpt||item?.cover!==baseline?.cover
  const hasCover=id!=='baijiahao'&&(item?.cover||article.cover||baseline?.cover)
  return <details className="review-target">
    <summary>
      <span>{name}</span>
      <small className={blocked&&!edited?'review-blocked':''}>{edited?'待检查':blocked?'需处理':issues.length?'有调整':'格式通过'}</small>
      <ChevronDown size={16}/>
      {issues.map(issue=><span className="review-message" key={issue}>{issue}</span>)}
    </summary>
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
  const issues=[...report.blocked,...report.changes]
  const affected=selected.filter(id=>issues.some(issue=>issue.platform===id))
  const ordered=[...affected,...selected.filter(id=>!affected.includes(id))]
  const recipients=report.allowed.filter(id=>!skip.has(id))
  const scope=useMemo(()=>article.targets.filter(id=>isTarget(id)&&!skip.has(id)),[article.targets,skip])
  const ready=recipients.length
  const action=ready<selected.length?(ready===1?'仅分发到 '+targets[recipients[0]].name:'仅分发到其余 '+ready+' 个平台')
    :report.changes.length?'确认转换并分发':'分发到 '+ready+' 个平台'
  return <dialog ref={modal} className="duplicate review" aria-labelledby="review-heading" onCancel={e=>{if(e.target===e.currentTarget)close()}}>
    <div className="modal-head"><h2 id="review-heading">分发前检查</h2><button aria-label="关闭" onClick={close}><X size={18}/></button></div>
    {!global.length&&<div className="review-note" role="status">
      {scope.some(id=>id!=='obsidian')&&<button onClick={()=>setAccounts(true)}>检查已选账号</button>}
      {dirty?'本次设置已更改，请重新检查':ready+' / '+selected.length+' 个平台已选且格式通过 · 正文图片 '+report.pictures.length+' 张'}
      <small>展开平台可调整本次分发，不改原稿。</small></div>}
    <div className="review-list">
      {global.map(({message})=><p key={message}>{message}</p>)}
      {report.restoreImages&&<ImageRepair allowBackup failed={report.restoreImages} onBusy={setRepairing}
        showRetry={!dirty} retry={()=>recheck(copy,[...skip])}/>}
      {!global.length&&ordered.map(id=><div className="review-row" key={id} inert={repairing}>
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
        blocked={!report.allowed.includes(id)} edited={!!edits[id]}
        issues={edits[id]?[]:issues.filter(issue=>issue.platform===id).map(issue=>issue.message)}
        change={patch=>setEdits(previous=>{
          const next={...(previous[id]??article.variants?.[id]),...patch}
          // A disabled cover can come from a previous round of review.
          if(patch.cover===undefined&&'cover' in patch)next.cover=original.variants?.[id]?.cover||undefined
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
