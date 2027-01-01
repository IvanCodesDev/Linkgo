import {useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react'
import {useFormulaPreview} from './ArticleBody'
import hljs from 'highlight.js/lib/core'

const selector='h1,h2,h3,h4,h5,h6'
type Entry={id:string,title:string,level:number}

export function useOutlinedBody(source:string,prefix:string,pictures?:ReadonlyMap<string,string>){
  const html=useFormulaPreview(source)
  const body=useRef<HTMLDivElement>(null)
  const content=useMemo(()=>{
    const template=document.createElement('template')
    template.innerHTML=html
    if(pictures?.size)for(const image of template.content.querySelectorAll('img[src]')){
      const path=pictures.get(image.getAttribute('src')!)
      if(path)image.setAttribute('src',path)
    }
    // Imported code sometimes has no language tag. Highlight the preview
    // only, leaving the source and the actual distribution payload intact.
    let budget=40000
    for(const code of template.content.querySelectorAll('pre > code:not([class])')){
      const text=code.textContent
      if(code.childElementCount||text.length>budget||!text.includes('\n'))continue
      budget-=text.length
      const result=hljs.highlightAuto(text)
      if(result.relevance>=5)code.innerHTML=result.value
    }
    const headings=Array.from(template.content.querySelectorAll(selector),(node,index)=>{
      node.id=prefix+'-section-'+index
      node.setAttribute('tabindex','-1')
      const label=node.cloneNode(true) as HTMLElement
      for(const image of label.querySelectorAll('img'))image.replaceWith(image.alt)
      return {id:node.id,title:label.textContent.trim()||'未命名小节',level:Number(node.tagName.slice(1))}
    })
    return {headings,markup:{__html:template.innerHTML}}
  },[html,prefix,pictures])
  return {body,...content}
}

type Props={body:RefObject<HTMLDivElement|null>,headings:Entry[],label:string,version:number}
export function ArticleOutline({body,headings,label,version}:Props){
  const [active,setActive]=useState('')
  const list=useRef<HTMLUListElement>(null)
  const base=headings.reduce((min,h)=>Math.min(min,h.level),6)
  useLayoutEffect(()=>{
    const article=body.current
    if(!article)return
    const nodes=Array.from(article.querySelectorAll<HTMLElement>(selector))
    let frame=0
    function sync(){
      frame=0
      const bottom=window.scrollY>0&&window.scrollY+window.innerHeight>=document.documentElement.scrollHeight-2
      let current:HTMLElement|undefined
      for(const node of nodes){
        if(!node.getClientRects().length)continue
        const top=node.getBoundingClientRect().top
        if(bottom&&node===document.activeElement&&top>=0){current=node;break}
        if(!bottom&&top>48)break
        current=node
      }
      setActive(current?.id??'')
    }
    function schedule(){frame||=requestAnimationFrame(sync)}
    sync()
    const observer=new ResizeObserver(schedule)
    observer.observe(article)
    window.addEventListener('scroll',schedule,{passive:true})
    window.addEventListener('resize',schedule)
    return ()=>{
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll',schedule)
      window.removeEventListener('resize',schedule)
    }
  },[headings,body,version])

  useLayoutEffect(()=>{
    const box=list.current
    const item=box?.querySelector<HTMLElement>('[aria-current]')
    if(!box||!item||box.scrollHeight<=box.clientHeight)return
    const row=item.getBoundingClientRect(),bounds=box.getBoundingClientRect()
    if(row.top<bounds.top)box.scrollTop+=row.top-bounds.top
    else if(row.bottom>bounds.bottom)box.scrollTop+=row.bottom-bounds.bottom
  },[active])
  function jump(id:string){
    const heading=body.current?.querySelector<HTMLElement>('#'+id)
    if(!heading)return
    for(let parent=heading.parentElement;parent&&parent!==body.current;parent=parent.parentElement){
      if(parent instanceof HTMLDetailsElement)parent.open=true
    }
    heading.focus({preventScroll:true})
    setActive(id)
    heading.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
  }
  return <aside className="task-outline" aria-label={label}>
    <h2>{label}</h2>
    <ul ref={list}>{headings.map(({id,title,level})=><li key={id}>
      <button type="button" aria-controls={id} aria-current={active===id?'location':undefined}
        style={{paddingInlineStart:12+(level-base)*12}} onClick={()=>jump(id)}>{title}</button>
    </li>)}</ul>
  </aside>
}
