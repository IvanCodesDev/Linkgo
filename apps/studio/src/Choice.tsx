import './choice.css'
import {useEffect,useId,useRef,useState} from 'react'
import {Check,ChevronDown} from 'lucide-react'

export function Choice({label,value,options,onChange,placeholder,iconFor}:{iconFor?:(key:string)=>string|undefined,placeholder?:string,label:string,value:string,options:string[][],onChange:(value:string)=>void}){
  const [open,setOpen]=useState(false)
  const root=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const id=useId()
  function icon(key:string){
    const src=iconFor?.(key)
    return src&&<img src={src} alt="" width="18" height="18"/>
  }
  useEffect(()=>{
    if(!open)return
    const dismiss=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false)}
    document.addEventListener('pointerdown',dismiss)
    const selected=root.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? root.current?.querySelector<HTMLButtonElement>('[role=option]')
    selected?.focus()
    return ()=>document.removeEventListener('pointerdown',dismiss)
  },[open])
  return <div className="choice" ref={root} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false)}} onKeyDown={e=>{
    if(e.key==='Escape'&&open){e.preventDefault();e.stopPropagation();setOpen(false);trigger.current?.focus()}
    if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
      e.preventDefault()
      if(!open){setOpen(true);return}
      const buttons=Array.from(root.current!.querySelectorAll<HTMLButtonElement>('[role=option]'))
      const index=buttons.indexOf(document.activeElement as HTMLButtonElement)
      buttons[e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus()
    }
  }}>
    <button type="button" ref={trigger} aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open?id:undefined} onClick={()=>setOpen(!open)}>{icon(value)}<span>{options.find(o=>o[0]===value)?.[1]??placeholder}</span><ChevronDown/></button>
    {open&&<div className="choice-menu" role="listbox" aria-label={label} id={id}>{options.map(([key,text])=><button type="button" role="option" key={key} aria-selected={key===value} tabIndex={-1} onClick={()=>{setOpen(false);trigger.current?.focus();onChange(key)}}>{icon(key)}<span>{text}</span>{key===value&&<Check/>}</button>)}</div>}
  </div>
}
