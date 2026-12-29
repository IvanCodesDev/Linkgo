import {memo,useEffect,useRef,useState} from 'react'
import {Check,Search} from 'lucide-react'
import {platforms,type Draft} from './data'
import {isTarget} from './deliveryTargets'
import {useLoginHints} from './platformAccounts'

const entries=platforms.map(([id,name,icon])=>({
  id,name,icon,available:isTarget(id),
  search:(name+id+(id==='aistudio'?'飞浆 百度飞桨 PaddlePaddle':id==='reddit'?'帖子草稿':id==='stackoverflow'?'提问草稿':id==='tencentdocs'?'qqdocs 腾讯在线文档':id==='obsidian'?'本地笔记仓库':id==='bilibili'?'B站专栏':id==='weibo'?'头条文章':id==='googledev'?'google developer forums讨论草稿':id==='microsoft'?'microsoft tech community讨论草稿':'')).toLowerCase()
}))

// The editor changes on every keystroke. The picker only needs selections
// and its own filter, so typing in either pane leaves the other pane alone.
export const PlatformPicker=memo(function PlatformPicker({targets,update}:{
  targets:string[],update:(change:Pick<Draft,'targets'>)=>void
}){
  const [query,setQuery]=useState('')
  const loggedOut=useLoginHints()
  const list=useRef<HTMLDivElement>(null)
  const term=query.trim().toLowerCase()
  const shown=entries.filter(item=>item.search.includes(term))
  useEffect(()=>{
    const root=list.current!
    // Native lazy loading uses a margin larger than this entire scrolling list.
    const icons=root.querySelectorAll<HTMLImageElement>('img[data-icon]:not([src])')
    if(!icons.length)return
    if(!window.IntersectionObserver){
      icons.forEach(icon=>{icon.src=icon.dataset.icon!})
      return
    }
    const observer=new window.IntersectionObserver(records=>{
      for(const {target,isIntersecting} of records){
        if(!isIntersecting)continue
        const icon=target as HTMLImageElement
        icon.src=icon.dataset.icon!
        observer.unobserve(icon)
      }
    },{root,rootMargin:'80px 0px'})
    icons.forEach(icon=>observer.observe(icon))
    return ()=>observer.disconnect()
  },[term])
  return <>
    <label className="search"><Search/><input type="search" placeholder="搜索平台" aria-label="搜索平台" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <div className="platforms" ref={list}>{shown.map(({id,name,icon,available})=><label className="platform" key={id}>
      <input type="checkbox" disabled={!available} checked={available&&targets.includes(id)}
        onChange={e=>update({targets:e.target.checked?[...targets,id]:targets.filter(t=>t!==id)})}/>
      <span className="box"><Check/></span><img alt="" width="18" height="18" decoding="async" data-icon={'/assets/platforms/'+icon}/><span>{name}</span>
      {!available&&<small>待接入</small>}
      {id==='obsidian'&&<small className="forum-kind">本地笔记</small>}
      {loggedOut.has(id)?<small className="platform-login">未登录</small>:
        id==='reddit'?<small className="forum-kind">帖子草稿</small>:
        id==='stackoverflow'?<small className="forum-kind">提问草稿</small>:
        (id==='googledev'||id==='microsoft')&&<small className="forum-kind">讨论草稿</small>}
    </label>)}{!shown.length && <p className="muted">未找到匹配的平台</p>}</div>
  </>
})
