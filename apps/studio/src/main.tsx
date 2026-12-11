import {CoverUpload} from './CoverUpload'
import {lazy, Suspense, useEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Bell, SquarePen, Layers, Search, Plus, Check, X, History} from 'lucide-react'
import {freshDraft, loadWorkspace, platforms, storageKey, type Draft} from './data'
import {isTarget} from './sendDraft'
import './style.css'
import './markdown.css'
import {Workflow, readRoute} from './Workflow'

const MarkdownEditor=lazy(async()=>({default:(await import('./MarkdownEditor')).MarkdownEditor}))

type Panel = '通知'
function App(){
  const [initial] = useState(loadWorkspace)
  const [drafts,setDrafts] = useState(initial.drafts)
  const [active,setActive] = useState(initial.active)
  const [view,setView] = useState(readRoute)
  const editing = view.page==='editor'
  const [emptyDraft]=useState(freshDraft)
  const draft = (editing && drafts.find(d=>d.id===view.id)) || drafts.find(d=>d.id===active) || drafts[0] || emptyDraft
  useEffect(()=>{
    const navigate=()=>{setView(readRoute());setPanel(null);setQuery('');setNotice('');window.scrollTo(0,0)}
    window.addEventListener('hashchange',navigate)
    return ()=>window.removeEventListener('hashchange',navigate)
  },[])
  useEffect(()=>{if(editing)setActive(draft.id)},[draft.id,editing])
  const [query,setQuery] = useState('')
  const [panel,setPanel] = useState<Panel|null>(null)
  function openArticle(d:Draft){
    location.hash='editor/'+d.id
    setView(readRoute())
    setActive(d.id)
    setQuery('')
    setPanel(null)
  }
  const [saved,setSaved] = useState(true)
  const [notice,setNotice] = useState('')
  const title = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const updateDraft = (id:string, change: Partial<Draft>) => setDrafts(all=>all.map(d=>d.id===id?{...d,...change,modified:Date.now()}:d))
  const update = (change:Partial<Draft>)=>{
    if(drafts.length)updateDraft(draft.id,change)
    else setDrafts([{...draft,...change,modified:Date.now()}])
  }
  function removeDraft(id:string){
    const next=drafts.filter(d=>d.id!==id)
    const nextActive=active===id?(next[0]?.id||''):active
    try {
      localStorage.setItem(storageKey,JSON.stringify({drafts:next,active:nextActive}))
    } catch {
      setNotice('删除失败，请检查浏览器存储。')
      return false
    }
    setDrafts(next)
    setActive(nextActive)
    return true
  }
  useEffect(()=>{
    try{localStorage.setItem(storageKey,JSON.stringify({active,drafts}));setSaved(true)}
    catch{setSaved(false)}
  },[active,drafts])
  useEffect(()=>{if(panel) dialog.current?.showModal();else dialog.current?.close()},[panel])
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),3400);return ()=>clearTimeout(timer)},[notice])
  function create(){
    const next={...freshDraft(),modified:Date.now()}
    setDrafts(all=>[next,...all]);openArticle(next);requestAnimationFrame(()=>title.current?.focus())
  }
  const [coverBusy,setCoverBusy]=useState(false)
  const sending=useRef(false)
  const [busy,setBusy]=useState(false)
  async function distribute(){
    if(!draft.title.trim()){setNotice('请先填写文章标题');title.current?.focus();return}
    if(!draft.body.replace(/<[^>]+>/g,'').trim() && !/<img\b/i.test(draft.body)){setNotice('请先填写文章正文');return}
    if(draft.targets.some(isTarget)){
      if(sending.current)return
      sending.current=true
      setBusy(true)
      try{
        const {sendDraft}=await import('./sendDraft')
        await sendDraft(draft,id=>{location.hash='task/'+id})
      }catch{setNotice('任务记录保存失败，请检查本地存储和目标平台草稿箱')}
      finally{sending.current=false;setBusy(false)}
      return
    }
    location.hash='content/'+draft.id
  }
  const shown=platforms.filter(([id,name])=>(name+id).toLowerCase().includes(query.trim().toLowerCase()))
  return <div className={editing?'studio':'studio flow-view'}>
    <header><div className="brand"><img src="/assets/linkgo-wordmark.svg" alt="LinkGo"/></div><div className="account"><button aria-label="通知" onClick={()=>setPanel('通知')}><Bell/></button><img src="/assets/avatar.webp" alt="用户头像"/></div></header>
    <nav aria-label="工作台导航">
      <button className={editing?'current':''} aria-label="编辑文章" onClick={()=>editing?title.current?.focus():openArticle(draft)}><SquarePen/></button>
      <button className={['library','content','targets'].includes(view.page)?'current':''} aria-label="我的文章" onClick={()=>location.hash='library'}><Layers/></button>
      <button className={['history','task','cleanup'].includes(view.page)?'current':''} aria-label="历史记录" onClick={()=>location.hash='history'}><History/></button>
    </nav>
    {editing ? <main><div className="workspace-head"><h1>创作工作台</h1><button className="new" onClick={create}><Plus/>新建文章</button>{!saved && <span role="status">本地保存失败</span>}</div>
    <div className="columns"><section className="sheet">
    <input className="title" ref={title} aria-label="文章标题" placeholder="输入文章标题" value={draft.title} onChange={e=>update({title:e.target.value})}/>
    <CoverUpload key={draft.id} cover={draft.cover} onChange={cover=>update({cover})} onBusy={setCoverBusy}/>
    <Suspense fallback={<p className="subline">正在加载编辑器…</p>}><MarkdownEditor key={draft.id} draft={draft} update={update} notify={setNotice}/></Suspense>
    </section>
    <aside><h2>目标平台</h2>
      <label className="search"><Search/><input type="search" placeholder="搜索平台" aria-label="搜索平台" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <div className="platforms">{shown.map(([id,name,icon])=><label className="platform" key={id}>
        <input type="checkbox" checked={draft.targets.includes(id)} onChange={e=>update({targets:e.target.checked?[...draft.targets,id]:draft.targets.filter(t=>t!==id)})}/>
        <span className="box"><Check/></span><img alt="" src={'/assets/platforms/'+icon}/><span>{name}</span>
      </label>)}{!shown.length && <p className="muted">未找到匹配的平台</p>}</div>
      <button className="primary" disabled={busy||coverBusy} onClick={distribute}>{busy?'正在分发…':'一键分发'}</button>
    </aside></div></main> : <Workflow remove={removeDraft} saved={saved} view={view} drafts={drafts} update={updateDraft} create={create}/>}
    <dialog ref={dialog} onCancel={()=>setPanel(null)} onClick={e=>{if(e.target===dialog.current)setPanel(null)}}><div className="modal-head"><h2>{panel}</h2><button aria-label="关闭" onClick={()=>setPanel(null)}><X size={18}/></button></div>
    {panel==='通知' && <p className="muted">暂无新通知</p>}
    </dialog>
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)

