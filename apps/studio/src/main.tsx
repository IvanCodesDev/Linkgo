import {CoverUpload} from './CoverUpload'
import {lazy, Suspense, useEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {SquarePen, Layers, Search, Plus, Check, History, FileInput} from 'lucide-react'
import {freshDraft, legacyWorkspace, cleanBody, platforms, type Draft} from './data'
import {openWorkspace,DraftConflict} from './workspace'
import {isTarget,rememberStudio} from './sendDraft'
import {useDistribution} from './useDistribution'
import './style.css'
import './markdown.css'
import {Workflow, readRoute} from './Workflow'
import {ImportArticle} from './ImportArticle'
import {MarkdownImportDialog} from './MarkdownImportDialog'

const MarkdownEditor=lazy(async()=>({default:(await import('./MarkdownEditor')).MarkdownEditor}))

function App({initial}:{initial:Awaited<ReturnType<typeof openWorkspace>>}){
  const [drafts,setDrafts] = useState(initial.drafts)
  const [active,setActive] = useState(initial.active)
  const [view,setView] = useState(readRoute)
  const editing = view.page==='editor'
  useEffect(()=>{
    if(typeof BroadcastChannel==='undefined')return
    const channel=new BroadcastChannel('linkgo-imports')
    channel.onmessage=event=>{
      if(typeof event.data!=='string'||!event.data.startsWith('source-'))return
      initial.readAdded(event.data).then(added=>{
        if(added)setDrafts(all=>all.some(d=>d.id===added.id)?all:[added,...all])
      }).catch(()=>setNotice('有新文章导入，请刷新查看。'))
    }
    return ()=>channel.close()
  },[initial])
  const [emptyDraft]=useState(freshDraft)
  const draft = (editing && drafts.find(d=>d.id===view.id)) || drafts.find(d=>d.id===active) || drafts[0] || emptyDraft
  useEffect(()=>{
    const navigate=()=>{setView(readRoute());setImportOpen(false);setQuery('');setNotice('');window.scrollTo(0,0)}
    window.addEventListener('hashchange',navigate)
    return ()=>window.removeEventListener('hashchange',navigate)
  },[])
  useEffect(()=>{if(editing)setActive(draft.id)},[draft.id,editing])
  const [query,setQuery] = useState('')
  const [importOpen,setImportOpen] = useState(false)
  function openArticle(d:Draft){
    location.hash='editor/'+d.id
    setView(readRoute())
    setActive(d.id)
    setQuery('')
    setImportOpen(false)
  }
  const [saveError,setSaveError] = useState('')
  function reportSaveError(error:unknown){
    setSaveError(error instanceof DraftConflict?'另一窗口已修改或删除此稿，请保留当前内容后刷新。':'本地保存失败，请检查浏览器存储。')
  }
  const [notice,setNotice] = useState('')
  const title = useRef<HTMLInputElement>(null)
  const updateDraft = (id:string, change: Partial<Draft>) => setDrafts(all=>all.map(d=>d.id===id?{...d,...change,modified:Date.now()}:d))
  const update = (change:Partial<Draft>)=>{
    if(drafts.length)updateDraft(draft.id,change)
    else setDrafts([{...draft,...change,modified:Date.now()}])
  }
  async function removeDraft(id:string){
    const next=drafts.filter(d=>d.id!==id)
    const nextActive=active===id?(next[0]?.id||''):active
    try {
      await initial.commit(next,nextActive,id)
    } catch(error) {
      setNotice(error instanceof DraftConflict?'另一窗口已修改此稿，请刷新后再删除。':'删除失败，请检查浏览器存储。')
      return false
    }
    setDrafts(next)
    setActive(nextActive)
    return true
  }
  useEffect(()=>{
    let current=true
    initial.commit(drafts,active).then(()=>{if(current)setSaveError('')},error=>{if(current)reportSaveError(error)})
    return ()=>{current=false}
  },[active,drafts,initial])
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),3400);return ()=>clearTimeout(timer)},[notice])
  function create(){
    const next={...freshDraft(),modified:Date.now()}
    setDrafts(all=>[next,...all]);openArticle(next);requestAnimationFrame(()=>title.current?.focus())
  }
  const actions=<div className="article-actions">
    <button className="new" onClick={create}><Plus/>新建文章</button>
    <button className="new" aria-label="导入 Markdown" onClick={()=>setImportOpen(true)}><FileInput/>导入</button>
  </div>
  function imported(article:Draft){
    setDrafts(all=>all.some(d=>d.id===article.id)?all:[article,...all])
    setActive(article.id)
  }
  const [coverBusy,setCoverBusy]=useState(false)
  const [importBusy,setImportBusy]=useState(false)
  const mediaBusy=coverBusy||importBusy
  const {start,busy,error,dialog:duplicateDialog}=useDistribution(draft)
  async function distribute(){
    if(!draft.title.trim()){setNotice('请先填写文章标题');title.current?.focus();return}
    if(!draft.body.replace(/<[^>]+>/g,'').trim() && !/<img\b/i.test(draft.body)){setNotice('请先填写文章正文');return}
    if(draft.targets.some(isTarget)){
      return start(draft)
    }
    location.hash='content/'+draft.id
  }
  const shown=platforms.filter(([id,name])=>(name+id).toLowerCase().includes(query.trim().toLowerCase()))
  return <div className={editing?'studio':'studio flow-view'}>
    <header><div className="brand"><img src="/assets/linkgo-wordmark.svg" alt="LinkGo"/></div></header>
    <nav aria-label="工作台导航">
      <button className={editing?'current':''} aria-label="编辑文章" onClick={()=>editing?title.current?.focus():openArticle(draft)}><SquarePen/></button>
      <button className={['library','content','targets'].includes(view.page)?'current':''} aria-label="我的文章" onClick={()=>location.hash='library'}><Layers/></button>
      <button className={['history','task','cleanup'].includes(view.page)?'current':''} aria-label="历史记录" onClick={()=>location.hash='history'}><History/></button>
    </nav>
    {editing ? <main><div className="workspace-head"><h1>创作工作台</h1>{actions}{saveError && <span role="status">{saveError}</span>}</div>
    <div className="columns"><section className="sheet">
    <input className="title" ref={title} aria-label="文章标题" placeholder="输入文章标题" value={draft.title} onChange={e=>update({title:e.target.value})}/>
    <CoverUpload key={draft.id} cover={draft.cover} onChange={cover=>update({cover})} onBusy={setCoverBusy}/>
    <Suspense fallback={<p className="subline">正在加载编辑器…</p>}><MarkdownEditor key={draft.id} draft={draft} update={update} notify={setNotice} onBusy={setImportBusy} coverBusy={coverBusy}/></Suspense>
    </section>
    <aside><h2>目标平台</h2>
      <label className="search"><Search/><input type="search" placeholder="搜索平台" aria-label="搜索平台" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <div className="platforms">{shown.map(([id,name,icon])=><label className="platform" key={id}>
        <input type="checkbox" disabled={!isTarget(id)} checked={isTarget(id)&&draft.targets.includes(id)} onChange={e=>update({targets:e.target.checked?[...draft.targets,id]:draft.targets.filter(t=>t!==id)})}/>
        <span className="box"><Check/></span><img alt="" src={'/assets/platforms/'+icon}/><span>{name}</span>
        {!isTarget(id)&&<small>待接入</small>}
      </label>)}{!shown.length && <p className="muted">未找到匹配的平台</p>}</div>
      {error&&<p role="alert">{error}</p>}
      <button className="primary" disabled={busy||mediaBusy} onClick={distribute}>{busy?'正在检查稿件…':'一键分发'}</button>
    </aside></div></main> : view.page==='import' ?
      <ImportArticle key={view.id} ticket={view.id||''} workspace={initial} onSaved={imported}/> :
      <Workflow remove={removeDraft} saveError={saveError} view={view} drafts={drafts} update={updateDraft}/>}
    {importOpen&&<MarkdownImportDialog workspace={initial} onClose={()=>setImportOpen(false)} onSaved={article=>{
      imported(article)
      setImportOpen(false)
      location.hash='content/'+article.id
    }}/>}
    {editing&&duplicateDialog}
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>
}
const root=createRoot(document.getElementById('root')!)
rememberStudio()
openWorkspace(legacyWorkspace,cleanBody).then(initial=>root.render(<App initial={initial}/>)).catch(()=>{
  root.render(<main><section className="sheet" role="alert">本地草稿暂时无法读取，原有数据已保留。<button className="text-action" onClick={()=>location.reload()}>重新加载</button></section></main>)
})
