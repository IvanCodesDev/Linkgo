import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import type {Draft} from './data'
import {renderDraftBody} from './markdown'
import {useFormulaPreview} from './ArticleBody'
import {distributionCover} from './preflight'
import {ImageRepair} from './ArticleOptions'
import {canRestoreImage} from './articleFiles'
import {createTaskPictureCheck,pictureReport,type TaskPictureResult} from './taskPictures'

export function useTaskPictures(article?:Draft){
  const scan=useMemo(()=>article&&createTaskPictureCheck(article),[article])
  const controller=useRef<AbortController|null>(null)
  const [result,setResult]=useState<TaskPictureResult>()
  const [version,setVersion]=useState(0)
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
  const check=useCallback(async(beforeSend=false,targets=article?.targets)=>{
    if(!scan||!article)return false
    const {signal}=controller.current??=new AbortController()
    try{
      const next=await scan(signal,targets)
      if(signal.aborted)return false
      if(beforeSend&&next.failed.length)reveal.current=true
      setResult(current=>pictureReport(article,targets,next,current))
      setError('')
      return !next.failed.length
    }catch{
      if(!signal.aborted)setError('暂时无法检查稿件图片，请重试。')
      return false
    }
  },[scan,article])
  const failed=result?.failed??[]
  const report=(failed.length||error)?<div className="image-report" ref={panel} aria-live="polite">
    {error||<ul>{result?.problems.map(message=><li key={message}>{message}</li>)}</ul>}
    {failed.some(src=>!canRestoreImage(src))&&<p>旧版图片无法自动匹配，请在原稿中更换后重新分发。</p>}
    <ImageRepair failed={failed} retry={()=>{setVersion(n=>n+1);void check()}}/>
  </div>:null
  return {check,report,version}
}

export function TaskSnapshot({article,children,footer,pictures,editCopy}:{article:Draft,children:ReactNode,footer:ReactNode,pictures:ReturnType<typeof useTaskPictures>,editCopy:(article:Draft)=>void}){
  const [open,setOpen]=useState(false)
  const body=useRef<HTMLDivElement>(null)
  const source=useMemo(()=>open?renderDraftBody(article):'',[open,article.body,article.markdown])
  const html=useFormulaPreview(source)
  const manuscript=useMemo(()=>{
    if(!open)return null
    const template=document.createElement('template')
    template.innerHTML=html
    const headings=Array.from(template.content.querySelectorAll('h1,h2,h3,h4,h5,h6'),(node,index)=>{
      node.id='snapshot-section-'+index
      node.setAttribute('tabindex','-1')
      const label=node.cloneNode(true) as HTMLElement
      for(const image of label.querySelectorAll('img'))image.replaceWith(image.alt)
      return {id:node.id,title:label.textContent?.trim()||'未命名小节',level:Number(node.tagName.slice(1))}
    })
    return {headings,markup:{__html:template.innerHTML}}
  },[html,open])
  const hasOutline=Boolean(manuscript?.headings.length)
  function jump(id:string){
    const heading=body.current?.querySelector<HTMLElement>('#'+id)
    heading?.focus({preventScroll:true})
    heading?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
  }
  return <div className={'task-layout'+(hasOutline?' with-outline':'')}>
    <section className="sheet workflow">{children}
      {pictures.report}
      <details className="article-options" onToggle={e=>{
        setOpen(e.currentTarget.open)
        if(e.currentTarget.open)void pictures.check()
      }}><summary>查看本次稿件</summary>
        {manuscript&&<div key={pictures.version} className="snapshot">
          <button className="text-action snapshot-copy" onClick={()=>editCopy(article)}>另存为副本并编辑</button>
          {distributionCover(article.cover,article.targets)&&<img className="cover-swatch" src={article.cover} alt="稿件封面"/>}
          {article.excerpt&&<p className="snapshot-excerpt">{article.excerpt}</p>}
          <div className="article-body" ref={body} dangerouslySetInnerHTML={manuscript.markup}/>
        </div>}
      </details>
      {footer}
    </section>
    {hasOutline&&<aside className="task-outline" aria-label="稿件大纲"><h2>稿件大纲</h2>
      <ul>{manuscript!.headings.map(({id,title,level})=><li key={id}><button style={{paddingInlineStart:(level-1)*10}} onClick={()=>jump(id)}>{title}</button></li>)}</ul>
    </aside>}
  </div>
}
