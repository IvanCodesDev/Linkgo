import {useMemo,useRef,useState,type ReactNode} from 'react'
import type {Draft} from './data'
import {renderDraftBody} from './markdown'
import {useFormulaPreview} from './ArticleBody'

export function TaskSnapshot({article,children,footer}:{article:Draft,children:ReactNode,footer:ReactNode}){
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
      <details className="article-options" onToggle={e=>setOpen(e.currentTarget.open)}><summary>查看本次稿件</summary>
        {manuscript&&<div className="snapshot">
          {article.cover&&<img className="cover-swatch" src={article.cover} alt="稿件封面"/>}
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
