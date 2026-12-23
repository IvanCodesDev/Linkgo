import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {ArrowDown,ArrowUp,CaseSensitive,ChevronDown,ChevronRight,X} from 'lucide-react'
import {isolateHistory} from '@codemirror/commands'
import {EditorView} from '@codemirror/view'
import {findPositions,lowerBound,showHits,type navigationIndex,type Section} from './editorSearch'

export type FindRequest={replace:boolean,seed:string}
type Index=ReturnType<typeof navigationIndex>

export function FindBar({view,index,request,close}:{view:EditorView,index:Index,request:FindRequest,close:()=>void}){
  const [query,setQuery]=useState(request.seed)
  const [replacement,setReplacement]=useState('')
  const [exact,setExact]=useState(false)
  const [expanded,setExpanded]=useState(request.replace)
  const field=useRef<HTMLInputElement>(null)
  const locate=useRef(true)
  const positions=useMemo(()=>findPositions(index,query,exact),[index,query,exact])
  const size=query.length
  const selection=view.state.selection.main
  const at=lowerBound(positions,selection.from)
  const active=positions[at]===selection.from&&selection.to===selection.from+size
  const total=positions.length
  function jump(i:number){
    if(!total)return
    const from=positions[(i+total)%total]
    view.dispatch({selection:{anchor:from,head:from+size},effects:EditorView.scrollIntoView(from,{y:'center'})})
  }
  useLayoutEffect(()=>{
    setExpanded(request.replace)
    if(request.seed)setQuery(request.seed)
    field.current?.focus()
    field.current?.select()
  },[request])
  useLayoutEffect(()=>{
    view.dispatch({effects:showHits.of(total?{positions,size}:null)})
    if(locate.current&&total)jump(at)
    locate.current=false
  },[positions,size])
  useLayoutEffect(()=>()=>{if(view.dom.isConnected)view.dispatch({effects:showHits.of(null)})},[view])
  function replace(all:boolean){
    if(!total)return
    if(!all&&!active){jump(at);return}
    const changes=(all?positions:[positions[at]]).map(from=>({from,to:from+size,insert:replacement}))
    const next=all?positions[0]:positions[at]+replacement.length
    locate.current=!all
    view.dispatch({changes,selection:{anchor:next},annotations:isolateHistory.of('full'),scrollIntoView:true})
  }
  return <div className="md-find" role="search" aria-label="查找与替换" onKeyDown={e=>{
    if(e.nativeEvent.isComposing)return
    const key=e.key.toLowerCase()
    if((e.ctrlKey||e.metaKey)&&((key==='f'&&!e.shiftKey)||(e.ctrlKey&&key==='h'))){
      e.preventDefault()
      if(key==='h'||e.altKey)setExpanded(true)
      field.current?.focus()
      field.current?.select()
      return
    }
    if(e.key==='Escape'){e.preventDefault();close()}
    if(e.key==='Enter'&&e.target instanceof window.HTMLInputElement){
      e.preventDefault()
      if(e.target===field.current)jump(at+(e.shiftKey?-1:active?1:0))
      else replace(false)
    }
  }}>
    <div className="md-find-row">
      <button aria-label="展开替换" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?<ChevronDown/>:<ChevronRight/>}</button>
      <input ref={field} aria-label="查找内容" placeholder="查找正文" value={query} onChange={e=>{locate.current=true;setQuery(e.target.value)}}/>
      <span role="status">{query?total?(active?at+1:0)+' / '+total:'无匹配':''}</span>
      <button aria-label="区分大小写" aria-pressed={exact} onClick={()=>{locate.current=true;setExact(!exact)}}><CaseSensitive/></button>
      <button aria-label="上一个匹配" disabled={!total} onClick={()=>jump(at-1)}><ArrowUp/></button>
      <button aria-label="下一个匹配" disabled={!total} onClick={()=>jump(at+(active?1:0))}><ArrowDown/></button>
      <button aria-label="关闭查找" onClick={close}><X/></button>
    </div>
    {expanded&&<div className="md-find-row md-replace">
      <input aria-label="替换为" placeholder="替换为" value={replacement} onChange={e=>setReplacement(e.target.value)}/>
      <button disabled={!total} onClick={()=>replace(false)}>替换</button>
      <button disabled={!total} onClick={()=>replace(true)}>全部替换</button>
    </div>}
  </div>
}

export function EditorOutline({view,sections:source,preview,close}:{view:EditorView,sections:Section[],preview:boolean,close:()=>void}){
  const [filter,setFilter]=useState('')
  const [current,setCurrent]=useState(-1)
  const list=useRef<HTMLDivElement>(null)
  // HTML imports can contain headings that have no Markdown heading token.
  const [rendered,setRendered]=useState<Section[]>([])
  const previewElement=()=>view.dom.closest('.md-panes')?.querySelector<HTMLElement>('.md-preview')
  useLayoutEffect(()=>{
    if(!preview)return
    const body=previewElement()
    if(!body)return
    const nodes=body.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')
    setRendered(Array.from(nodes,(node,from)=>({from,level:Number(node.tagName[1]),title:node.textContent?.trim()||'未命名小节'})))
    setCurrent(-1)
  },[preview,view,source])
  const sections=preview?rendered:source
  const needle=filter.trim().toLowerCase()
  const base=sections.reduce((min,s)=>Math.min(min,s.level),6)
  const shown=sections.map((s,i)=>({...s,i})).filter(s=>s.title.toLowerCase().includes(needle))
  const position=view.state.selection.main.head
  const active=preview?current:lowerBound(sections.map(s=>s.from),position+1)-1
  useLayoutEffect(()=>{
    const row=list.current?.querySelector<HTMLElement>('[aria-current]')
    if(!row||!list.current)return
    const box=list.current
    if(row.offsetTop<box.scrollTop||row.offsetTop+row.offsetHeight>box.scrollTop+box.clientHeight)
      box.scrollTop=row.offsetTop-box.clientHeight/2
  },[active,filter])
  function jump(i:number){
    const behavior=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'
    if(preview){
      const body=previewElement()
      const node=body?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')[i]
      if(!node||!body)return
      setCurrent(i)
      body.scrollTo({top:body.scrollTop+node.getBoundingClientRect().top-body.getBoundingClientRect().top-8,behavior})
    }else{
      const from=sections[i].from
      view.dispatch({selection:{anchor:from}})
      view.focus()
      view.scrollDOM.scrollTo({top:view.lineBlockAt(from).top-12,behavior})
    }
  }
  return <div className="md-outline" role="navigation" aria-label="文章大纲">
    <div className="md-outline-head"><strong>文章大纲</strong><button aria-label="关闭大纲" onClick={close}><X/></button></div>
    {(sections.length>6||filter)&&<input aria-label="筛选标题" placeholder="筛选标题" value={filter} onChange={e=>setFilter(e.target.value)}/>}
    <div className="md-outline-items" ref={list}>
      {shown.map(s=><button key={s.from} aria-current={active===s.i?'location':undefined} onClick={()=>jump(s.i)}
        style={{paddingLeft:6+(s.level-base)*11}}>{s.title}</button>)}
      {!shown.length&&<p>{needle?'没有匹配的标题':'添加标题后会显示在这里'}</p>}
    </div>
  </div>
}
