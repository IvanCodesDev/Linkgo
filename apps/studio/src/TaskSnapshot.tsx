import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import type {Draft} from './data'
import type {TaskArticle} from './tasks'
import {articleExcerpt,excerptGroup} from './articleExcerpt'
import {forTarget} from './variants'
import {isTarget,targets} from './deliveryTargets'
import {renderDraftBody} from './markdown'
import {ArticleOutline,useOutlinedBody} from './ArticleOutline'
import {followArticleLink} from './articleAnchors'
import {ImageRepair} from './ArticleOptions'
import {canRestoreImage,filePath} from './articleFiles'
import {createTaskPictureCheck,pictureReport,type TaskPictureResult} from './taskPictures'

export function useTaskPictures(article?:TaskArticle){
  const scan=useMemo(()=>article&&createTaskPictureCheck(article),[article])
  const controller=useRef<AbortController|null>(null)
  const [result,setResult]=useState<TaskPictureResult>()
  const [version,setVersion]=useState(0)
  const [rechecked,setRechecked]=useState(false)
  const [error,setError]=useState('')
  const panel=useRef<HTMLDivElement>(null)
  const reveal=useRef(false)
  useLayoutEffect(()=>()=>{
    controller.current?.abort()
    controller.current=null
  },[scan])
  useEffect(()=>{
    if(reveal.current&&panel.current){
      panel.current.scrollIntoView({block:'nearest'})
      reveal.current=false
    }
  },[result,error])
  const check=useCallback(async(beforeSend=false,targets=article?.targets,manual=false)=>{
    if(!scan||!article)return false
    if(beforeSend||manual)setRechecked(false)
    const {signal}=controller.current??=new AbortController()
    try{
      const next=await scan(signal,targets)
      if(signal.aborted)return false
      if(beforeSend&&next.failed.length)reveal.current=true
      setResult(current=>pictureReport(article,targets,next,current))
      if(manual)setRechecked(!next.failed.length)
      setError('')
      return !next.failed.length
    }catch{
      if(!signal.aborted)setError('暂时无法检查稿件图片，请重试。')
      return false
    }
  },[scan,article])
  const failed=[...new Set(result?.failed.map(src=>filePath(src)??src))]
  const report=(failed.length||error)?<div className="image-report" ref={panel} aria-live="polite">
    {error||<ul>{result?.problems.map(message=><li key={message}>{message}</li>)}</ul>}
    {failed.some(src=>!canRestoreImage(src))&&<p>旧版图片无法自动匹配，请在原稿中更换后重新分发。</p>}
    <ImageRepair allowBackup failed={failed} retry={()=>{setVersion(n=>n+1);void check(false,article?.targets,true)}}/>
  </div>:null
  return {check,report,version,rechecked:rechecked&&!error&&!failed.length}
}

export function CopyExcerpt({value,visible=false}:{value:string,visible?:boolean}){
  const [status,setStatus]=useState<'idle'|'copied'|'manual'>('idle')
  async function copy(){
    try{
      await navigator.clipboard.writeText(value)
      setStatus('copied')
    }catch{setStatus('manual')}
  }
  return <>
    <button type="button" className="text-action" onClick={copy}>复制本次简介</button>
    <span role="status">{status==='copied'?' 已复制':status==='manual'?' 无法自动复制，请手动选取下方文字':''}</span>
    {(visible||status==='manual')&&<p className="excerpt-value">{value}</p>}
  </>
}

// This is the local handoff, not evidence of what a third-party editor saved.
// Group equal outgoing strings so a long article sent to many targets stays readable.
function PlannedExcerpts({article}:{article:Draft}){
  const groups=new Map<string,string[]>()
  const omitted:string[]=[],unsupported:string[]=[]
  let requested=false
  for(const id of new Set(article.targets.filter(isTarget))){
    const outgoing=forTarget(article,id)
    const {value,truncated}=articleExcerpt(id,outgoing.excerpt)
    const name=targets[id].name
    if(outgoing.excerpt?.trim())requested=true
    if(excerptGroup(id)==='none'){unsupported.push(name);continue}
    if(!value){omitted.push(name);continue}
    const names=groups.get(value)??[]
    names.push(name+(truncated?'（已截短）':''))
    groups.set(value,names)
  }
  if(!requested&&!article.excerpt?.trim())return null
  return <details className="snapshot-intros">
    <summary>查看各平台简介</summary>
    <small>按本次稿件和平台限制展示，保存结果以平台编辑页为准。</small>
    {[...groups].map(([value,names],index)=><div key={index}>
      <strong>{names.join('、')}</strong>　<CopyExcerpt value={value} visible/>
    </div>)}
    {!!omitted.length&&<p>{omitted.join('、')} · 本次不发送简介</p>}
    {!!unsupported.length&&<p>{unsupported.join('、')} · 不单独发送简介</p>}
  </details>
}

export function TaskSnapshot({article,children,footer,pictures,editCopy}:{article:TaskArticle,children:ReactNode,footer:ReactNode,pictures:ReturnType<typeof useTaskPictures>,editCopy:(article:Draft)=>void}){
  const [open,setOpen]=useState(false)
  const source=useMemo(()=>open?renderDraftBody(article):'',[open,article.body,article.markdown])
  const {body,headings,markup}=useOutlinedBody(source,'snapshot',article.savedPictures)
  const preview=(src:string)=>article.savedPictures?.get(src)??src
  function copy(){
    const {savedPictures,...draft}=article
    editCopy(draft)
  }
  const hasOutline=open&&headings.length>0
  const generalCover=article.cover&&article.targets.some(id=>id!=='baijiahao'&&article.variants?.[id]?.cover===undefined)
  return <div className={'task-layout'+(hasOutline?' with-outline':'')}>
    <section className="sheet workflow">{children}
      {pictures.report}
      <details className="article-options" onToggle={e=>{
        setOpen(e.currentTarget.open)
        if(e.currentTarget.open)void pictures.check()
      }}><summary>查看本次稿件</summary>
        {open&&<div key={pictures.version} className="snapshot">
          <button className="text-action snapshot-copy" onClick={copy}>另存为副本并编辑</button>
          {generalCover&&<img className="cover-swatch" src={preview(article.cover!)} alt="稿件封面"/>}
          {article.excerpt&&<p className="snapshot-excerpt">{article.excerpt}</p>}
          <PlannedExcerpts article={article}/>
          {article.targets.filter(isTarget).map(id=>{
            const variant=article.variants?.[id]
            if(!variant||!variant.title&&(id==='baijiahao'||variant.cover===undefined))return null
            return <details key={id} className="snapshot-excerpt">
              <summary>{targets[id].name} · 单独设置</summary>
              {variant.title&&<p>标题　{variant.title}</p>}
              {id!=='baijiahao'&&variant.cover!==undefined&&(variant.cover?<img className="cover-swatch" src={preview(variant.cover)} alt={targets[id].name+'封面'}/>:<p>不使用封面</p>)}
            </details>
          })}
          <div className="article-body" ref={body} onClick={followArticleLink} dangerouslySetInnerHTML={markup}/>
        </div>}
      </details>
      {footer}
    </section>
    {hasOutline&&<ArticleOutline body={body} headings={headings} label="稿件大纲" version={pictures.version}/>}
  </div>
}
