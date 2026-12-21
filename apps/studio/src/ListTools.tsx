import {useEffect,useState} from 'react'
import {Search} from 'lucide-react'
import {Choice} from './Choice'
import {platforms} from './data'
import {isTarget} from './deliveryTargets'

export function Icon({id}:{id:string}) {
  const p=platforms.find(([key])=>key===id)
  return p?<img className="brand-icon" alt={p[1]} src={'/assets/platforms/'+p[2]}/>:null
}

const defaults={query:'',target:'all',status:'all',page:1}
const statuses=[['all','全部状态'],['attention','需要处理'],['login','需登录'],['verify','待核对'],['resume','待继续'],['unfinished','未完成'],['created','已建稿'],['cancelled','已取消']]
const targets=platforms.map(([id,name])=>[id,name])
const libraryOptions=[['all','全部平台'],['none','未选平台'],...targets]
const historyOptions=[['all','全部平台'],...targets.filter(([id])=>isTarget(id))]

// Remember each list only in the current tab. Searching never changes
// the address, the browser's back stack or another tab's selection.
export function useListState(list:'history'|'library'|'cleanup'){
  const key='linkgo.list.'+list
  const options=list==='history'?historyOptions:libraryOptions
  const [state,setState]=useState(()=>{
    try{
      const saved=JSON.parse(sessionStorage.getItem(key)??'null')
      if(saved&&typeof saved.query==='string'&&options.some(([id])=>id===saved.target)&&
        statuses.some(([id])=>id===saved.status)&&Number.isSafeInteger(saved.page)&&saved.page>0)
        return {query:String(saved.query),target:String(saved.target),status:String(saved.status),page:Number(saved.page)}
    }catch{ /* Storage is optional in private windows. */ }
    return defaults
  })
  useEffect(()=>{
    try{sessionStorage.setItem(key,JSON.stringify(state))}catch{ /* Keep in-memory filters. */ }
  },[key,state])
  return {state,setState,options,list}
}

export function ListTools({filters,children}:{filters:ReturnType<typeof useListState>,children?:React.ReactNode}){
  const {state,setState,options,list}=filters
  const {query,target,status}=state
  const searchLabel=list==='library'?'搜索标题或简介':'搜索标题'
  function change(patch:Partial<typeof state>){
    setState(current=>({...current,...patch,page:1}))
  }
  return <div className="library-tools">
    <Choice label="按目标平台筛选" value={target} options={options} onChange={target=>change({target})}/>
    {list==='history'&&<Choice label="按分发状态筛选" value={status} options={statuses} onChange={status=>change({status})}/>}
    <label className="search"><Search/><input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={e=>change({query:e.target.value})}/></label>
    {(query||target!=='all'||status!=='all')&&<button className="text-action" onClick={()=>setState(defaults)}>重置筛选</button>}
    {children}
  </div>
}

export function Pagination({current,last,total,unit,change}:{current:number,last:number,total:number,unit:string,change:(page:number)=>void}){
  // Keep direct jumps bounded even for very large libraries.
  const start=Math.max(2,Math.min(current-1,last-3))
  const pages=[1,start,start+1,start+2,last]
  return <footer className="pagination"><span>共 {total} {unit}</span><div>
    <button disabled={current===1} onClick={()=>change(current-1)}>上一页</button>
    {last>5&&<div className="page-links">{pages.map((page,i)=><span key={page}>
      {i>0&&page>pages[i-1]+1&&<span aria-hidden="true">…</span>}
      <button aria-label={'第 '+page+' 页'} aria-current={current===page?'page':undefined} disabled={page===current} onClick={()=>change(page)}>{page}</button>
    </span>)}</div>}
    <span className="page-count" aria-live="polite">{current} / {last}</span>
    <button disabled={current===last} onClick={()=>change(current+1)}>下一页</button>
  </div></footer>
}

export const dateFormat = new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
