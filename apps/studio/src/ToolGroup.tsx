import {useEffect,useId,useRef,useState} from 'react'
import {ChevronDown,type LucideIcon} from 'lucide-react'

type Action={name:string,icon:LucideIcon,run:()=>void}
export function ToolGroup({name,icon:Icon,actions}:{name:string,icon:LucideIcon,actions:Action[]}){
  const [open,setOpen]=useState(false)
  const root=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const id=useId()
  useEffect(()=>{
    if(!open)return
    const close=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false)}
    document.addEventListener('pointerdown',close)
    return ()=>document.removeEventListener('pointerdown',close)
  },[open])
  return <div className="tool-group" ref={root} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false)}}
    onKeyDown={e=>{if(e.key==='Escape'){setOpen(false);trigger.current?.focus()}}}>
    <button ref={trigger} aria-label={name} aria-expanded={open} aria-controls={open?id:undefined} onClick={()=>setOpen(!open)}><Icon/><ChevronDown className="tool-chevron"/></button>
    {open&&<div className="group-palette" id={id} role="group" aria-label={name}>{actions.map(({name:label,icon:Glyph,run})=><button key={label} onClick={()=>{setOpen(false);trigger.current?.focus();run()}}><Glyph/>{label}</button>)}</div>}
  </div>
}
