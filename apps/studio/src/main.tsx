import {Settings2,History as RevisionHistory,UserRound} from 'lucide-react'
import './options.css'
import {useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {SquarePen, Layers, Plus, History, FileInput} from 'lucide-react'
import {freshDraft, legacyWorkspace, cleanBody, type Draft} from './data'
import {applyRecoveries,openWorkspace,DraftConflict} from './workspace'
import {isTarget} from './deliveryTargets'
import {rememberStudio} from './extensionClient'
import {startAutosave} from './autosave'
import {useDistribution} from './useDistribution'
import {resumeFileService} from './fileService'
import './style.css'
import './markdown.css'
import './workflow.css'
import {readRoute} from './routes'
import {deferredView} from './deferredView'

const PlatformPicker=deferredView('目标平台',async()=>(await import('./PlatformPicker')).PlatformPicker)
const CoverUpload=deferredView('文章封面',async()=>(await import('./CoverUpload')).CoverUpload)
const MarkdownEditor=deferredView('编辑器',async()=>(await import('./MarkdownEditor')).MarkdownEditor)
const Library=deferredView('文章库',async()=>(await import('./Library')).Library)
const HistoryView=deferredView('历史记录',async()=>(await import('./History')).History)
const Workflow=deferredView('页面',async()=>(await import('./Workflow')).Workflow)
const PlatformOptions=deferredView('平台设置',async()=>(await import('./PlatformOptions')).PlatformOptions)
const AccountDialog=deferredView('账号状态',async()=>(await import('./AccountDialog')).AccountDialog)
const VersionDialog=deferredView('版本历史',async()=>(await import('./VersionDialog')).VersionDialog)
const ImportArticle=deferredView('文章导入页',async()=>(await import('./ImportArticle')).ImportArticle)
const MarkdownImportDialog=deferredView('导入窗口',async()=>(await import('./MarkdownImportDialog')).MarkdownImportDialog)

function warnBeforeLeaving(event:BeforeUnloadEvent){
  event.preventDefault()
  event.returnValue=true
}

function App({initial}:{initial:Awaited<ReturnType<typeof openWorkspace>>}){
  const [drafts,setDrafts] = useState(()=>initial.drafts)
  const [active,setActive] = useState(initial.active)
  const [view,setView] = useState(readRoute)
  const editing = view.page==='editor'
  const [coverBusy,setCoverBusy]=useState(false)
  const [importBusy,setImportBusy]=useState(false)
  const [libraryWrite,setLibraryWrite]=useState<'恢复'|'删除'|''>('')
  const mediaBusy=coverBusy||importBusy
  const navigationBusy=mediaBusy||!!libraryWrite
  const waitMessage=libraryWrite?'正在'+libraryWrite+'文章，请稍后再切换。':
    coverBusy?'正在保存封面，请稍后再切换。':'正文正在导入，请等待完成或取消导入后再切换。'
  const [emptyDraft,setEmptyDraft]=useState(freshDraft)
  // Keep the blank editor mounted if a different tab adds the first article.
  // Its temporary ID only becomes a stored active key after the first edit.
  const activeDraft=drafts.find(d=>d.id===active)
  const savedActive=activeDraft?.id??drafts[0]?.id??''
  const draft = (editing && drafts.find(d=>d.id===view.id)) || activeDraft ||
    (editing&&active===emptyDraft.id?emptyDraft:drafts[0]) || emptyDraft
  const receiveAdded=useEffectEvent((added:Draft[])=>{
    if(editing&&draft===emptyDraft)setNotice('其他窗口新增的文章已放入文章库。')
    setDrafts(all=>{
      const existing=new Set(all.map(d=>d.id))
      return [...added.filter(d=>!existing.has(d.id)),...all]
    })
  })
  useEffect(()=>initial.watchAdded(receiveAdded,()=>setNotice('有新文章导入，请刷新查看。')),[initial])
  useLayoutEffect(()=>{
    const navigate=(event:HashChangeEvent)=>{
      if(navigationBusy){
        history.replaceState(history.state,'',event.oldURL)
        setNotice(waitMessage)
        return
      }
      setView(readRoute());setPanel(undefined);setImportOpen(false);setNotice('');window.scrollTo(0,0)
    }
    window.addEventListener('hashchange',navigate)
    if(navigationBusy)window.addEventListener('beforeunload',warnBeforeLeaving)
    return ()=>{
      window.removeEventListener('hashchange',navigate)
      window.removeEventListener('beforeunload',warnBeforeLeaving)
    }
  },[navigationBusy,waitMessage])
  useEffect(()=>{if(editing)setActive(draft.id)},[draft.id,editing])
  const [panel,setPanel]=useState<'versions'|'platforms'|'accounts'>()
  const [importOpen,setImportOpen] = useState(false)
  function openArticle(d:Draft){
    if(navigationBusy){setNotice(waitMessage);return}
    location.hash='editor/'+d.id
    setView(readRoute())
    setActive(d.id)
    setImportOpen(false)
  }
  const [saveError,setSaveError] = useState('')
  const [retry,setRetry]=useState(0)
  const [editorKeys]=useState(()=>new Map<string,string>())
  const editorKey=editorKeys.get(draft.id)??draft.id
  const [notice,setNotice] = useState('')
  const title = useRef<HTMLInputElement>(null)
  const updateDraft = useCallback((id:string, change: Partial<Draft>) => {
    const patch={...change,modified:Date.now()}
    setDrafts(all=>id===emptyDraft.id&&!all.some(d=>d.id===id) ? [{...emptyDraft,...patch},...all]
      : all.map(d=>d.id===id?{...d,...patch}:d))
  },[emptyDraft])
  const update = useCallback((change:Partial<Draft>)=>updateDraft(draft.id,change),[draft.id,updateDraft])
  async function restoreDrafts(copies:Draft[]){
    setLibraryWrite('恢复')
    try{await initial.restoreCopies(copies,savedActive||copies[0].id)}
    finally{setLibraryWrite('')}
    setDrafts(all=>[...copies,...all])
    setActive(current=>current===active?savedActive||copies[0].id:current)
  }
  async function removeDraft(id:string){
    const next=drafts.filter(d=>d.id!==id)
    const nextActive=savedActive===id?(next[0]?.id||''):savedActive
    setLibraryWrite('删除')
    try {
      await initial.commit([],nextActive,id)
    } catch(error) {
      setNotice(error instanceof DraftConflict?'另一窗口已修改此稿，请刷新后再删除。':'删除失败，请检查浏览器存储。')
      return false
    }finally{setLibraryWrite('')}
    // A deleted ID stays retired in the workspace to reject late autosaves.
    // The next blank editor must not reuse it for a new article.
    if(id===emptyDraft.id)setEmptyDraft(freshDraft)
    setDrafts(all=>all.filter(d=>d.id!==id))
    setActive(current=>current===id?nextActive:current)
    return true
  }
  useLayoutEffect(()=>{
    const guard=(event:BeforeUnloadEvent)=>warnBeforeLeaving(event)
    window.addEventListener('beforeunload',guard)
    const cancel=startAutosave(()=>initial.autosave(drafts,savedActive),recoveries=>{
      window.removeEventListener('beforeunload',guard)
      setSaveError('')
      if(!recoveries.length)return
      const route=readRoute()
      for(const {local,copy} of recoveries){
        // Preserve the mounted editor, selection and undo stack on an ID change.
        editorKeys.set(copy.id,editorKeys.get(local.id)??local.id)
        editorKeys.set(local.id,crypto.randomUUID())
        if(route.id===local.id&&['editor','content','targets'].includes(route.page)){
          history.replaceState(history.state,'','#'+route.page+'/'+copy.id)
          setView(readRoute())
        }
      }
      setDrafts(all=>applyRecoveries(all,recoveries))
      setActive(id=>recoveries.find(item=>item.local.id===id)?.copy.id??id)
      setNotice('另一窗口已修改或删除原稿，本窗口的修改已另存为副本。')
    },setSaveError)
    return ()=>{cancel();window.removeEventListener('beforeunload',guard)}
  },[savedActive,drafts,initial,retry,editorKeys])
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),3400);return ()=>clearTimeout(timer)},[notice])
  function create(){
    const next={...freshDraft(),modified:Date.now()}
    setDrafts(all=>[next,...all]);openArticle(next);requestAnimationFrame(()=>title.current?.focus())
  }
  function editCopy(article:Draft){
    const copy={...article,destinations:undefined,id:crypto.randomUUID(),body:cleanBody(article.body),targets:article.targets.filter(isTarget),modified:Date.now(),recovered:true}
    setDrafts(all=>[copy,...all])
    openArticle(copy)
  }
  const actions=<div className="article-actions">
    <button className="new" onClick={()=>mediaBusy?setNotice(waitMessage):create()}><Plus/>新建文章</button>
    <button className="new" aria-label="导入文章" onClick={()=>mediaBusy?setNotice(waitMessage):setImportOpen(true)}><FileInput/>导入</button>
    {editing&&<button className="new" aria-label="版本历史" disabled={mediaBusy||draft===emptyDraft} onClick={()=>setPanel('versions')}><RevisionHistory/>版本</button>}
  </div>
  function imported(article:Draft){
    setDrafts(all=>all.some(d=>d.id===article.id)?all:[article,...all])
    setActive(article.id)
  }
  function lateImport(article:Draft){
    // The local workspace already knows the committed ID, so its cross-tab
    // watcher will not add it. Keep the active editor and any newer edits.
    setDrafts(all=>all.some(d=>d.id===article.id)?[...all]:[article,...all])
    setNotice('稿件已保存在文章库中，本次未分发。')
  }
  const [repair,setRepair]=useState<{key:string,checks:Map<string,boolean>,resume:boolean}>()
  useLayoutEffect(()=>{
    if(!editing||repair?.key!==editorKey)setRepair(undefined)
  },[editing,editorKey,repair])
  const {start,inspect,busy,error,dialog:duplicateDialog}=useDistribution(draft,undefined,mediaBusy||!editing,{
    saved:{snapshot:initial.backupSnapshot,draft},
    onRepair:checks=>setRepair({key:editorKey,checks,resume:true})
  })
  async function distribute(){
    if(!draft.title.trim()){setNotice('请先填写文章标题');title.current?.focus();return}
    if(!draft.body.replace(/<[^>]+>/g,'').trim() && !/<img\b/i.test(draft.body)){setNotice('请先填写文章正文');return}
    if(draft.targets.some(isTarget)){
      return start(draft)
    }
    location.hash='content/'+draft.id
  }
  return <div className={editing?'studio':'studio flow-view'}>
    <header><div className="brand"><img src="/assets/linkgo-wordmark.svg" alt="LinkGo"/></div></header>
    <nav aria-label="文章编辑器导航">
      <button className={editing?'current':''} aria-label="编辑文章" onClick={()=>editing?title.current?.focus():openArticle(draft)}><SquarePen/></button>
      <button className={['library','content','targets'].includes(view.page)?'current':''} aria-label="我的文章" onClick={()=>navigationBusy?setNotice(waitMessage):location.hash='library'}><Layers/></button>
      <button className={['history','task','cleanup'].includes(view.page)?'current':''} aria-label="历史记录" onClick={()=>navigationBusy?setNotice(waitMessage):location.hash='history'}><History/></button>
    </nav>
    {saveError&&<div className="save-warning" role="alert">{saveError}<button onClick={()=>setRetry(n=>n+1)}>重新保存</button></div>}
    {editing ? <main><div className="workspace-head"><h1>文章编辑器</h1>{actions}</div>
    <div className="columns"><section className="sheet">
    <input className="title" ref={title} aria-label="文章标题" placeholder="输入文章标题" value={draft.title} onChange={e=>update({title:e.target.value})}/>
    <CoverUpload key={'cover-'+editorKey} cover={draft.cover} onChange={cover=>update({cover})} onBusy={setCoverBusy}/>
    <MarkdownEditor key={editorKey} saveFailed={!!saveError} draft={draft} update={update} notify={setNotice} onBusy={setImportBusy} coverBusy={coverBusy}
      repair={repair?.key===editorKey?{checks:repair.checks,close:()=>setRepair(undefined),
        resume:repair.resume?()=>{setRepair(undefined);void distribute()}:undefined}:undefined}/>
    </section>
    <aside><div className="platform-title"><h2>目标平台</h2>
      <div className="platform-tools">
        <button aria-label="检测账号状态" onClick={()=>setPanel('accounts')}><UserRound/>账号</button>
        <button aria-label="平台组合与单独设置" disabled={mediaBusy||busy} onClick={()=>setPanel('platforms')}><Settings2/>设置</button>
      </div></div>
      <PlatformPicker key={editorKey} targets={draft.targets} update={update}/>
      {draft.targets.some(isTarget)&&<button className="inspect-delivery" disabled={busy||mediaBusy}
        onClick={()=>inspect(draft)}>分发前检查 · 已选 {draft.targets.filter(isTarget).length} 个平台</button>}
      {error&&<p role="alert">{error}</p>}
      <button className="primary" disabled={busy||mediaBusy} onClick={distribute}>{importBusy?'正在导入正文…':coverBusy?'正在保存封面…':busy?'正在检查稿件…':'一键分发'}</button>
    </aside></div></main> : view.page==='import' ?
      <ImportArticle key={view.id} ticket={view.id||''} workspace={initial} onSaved={imported} onLateSave={lateImport}
        onImportFiles={()=>setImportOpen(true)}
        onEditTargets={(id,targets)=>{
          // A matching note can reuse a draft with a different platform selection.
          // Only carry the explicit selection back, never temporary review edits.
          const previous=drafts.find(d=>d.id===id)?.targets
          if(previous&&(previous.length!==targets.length||targets.some((t,i)=>t!==previous[i])))
            updateDraft(id,{targets})
        }}/> :
      view.page==='library'?<Library restore={restoreDrafts} remove={removeDraft} drafts={drafts} snapshot={initial.backupSnapshot}/>:
      view.page==='history'||view.page==='cleanup'?<HistoryView
        obsidianNote={view.page==='history'?/^obsidian-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(view.id)?.[1]:undefined}
        cleanup={view.page==='cleanup'} notionPage={view.page==='history'&&/^[a-f0-9]{32}$/.test(view.id)?view.id:undefined}/>:
      <Workflow view={view} snapshot={initial.backupSnapshot} articleKey={view.id?editorKeys.get(view.id):undefined} drafts={drafts} update={updateDraft} repairPictures={(article,checks)=>{
        if(mediaBusy)return
        setRepair({key:editorKeys.get(article.id)??article.id,checks,resume:view.page==='targets'&&article.targets.some(isTarget)})
        openArticle(article)
      }} editCopy={editCopy} cover={{busy:coverBusy,setBusy:setCoverBusy}}/>}
    {editing&&panel==='accounts'&&<AccountDialog close={()=>setPanel(undefined)}/>}
    {editing&&panel==='platforms'&&<PlatformOptions article={draft} update={update} close={()=>setPanel(undefined)}/>}
    {editing&&panel==='versions'&&<VersionDialog key={draft.id} workspace={initial} draft={draft} restore={copy=>{setPanel(undefined);editCopy(copy)}} close={()=>setPanel(undefined)}/>}
    {importOpen&&<MarkdownImportDialog workspace={initial} onClose={()=>setImportOpen(false)} onLateSave={lateImport} onSaved={article=>{
      imported(article)
      setImportOpen(false)
      if(view.page==='import')location.replace('#content/'+article.id)
      else location.hash='content/'+article.id
    }}/>}
    {editing&&duplicateDialog}
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>
}
const root=createRoot(document.getElementById('root')!)
rememberStudio()
// Warm the editor while a desktop note is being received and stored.
const {page:firstPage,id:firstId}=readRoute()
if(firstPage==='editor'||(firstPage==='import'&&firstId?.startsWith('obsidian-'))){
  MarkdownEditor.preload()
  PlatformPicker.preload()
  CoverUpload.preload()
}
if(firstPage==='import')ImportArticle.preload()
else if(firstPage==='library')Library.preload()
else if(firstPage==='history'||firstPage==='cleanup')HistoryView.preload()
else if(firstPage!=='editor')Workflow.preload()
Promise.all([openWorkspace(legacyWorkspace,cleanBody),resumeFileService().catch(()=>{})]).then(([initial])=>root.render(<App initial={initial}/>)).catch(()=>{
  root.render(<main><section className="sheet" role="alert">本地草稿暂时无法读取，原有数据已保留。<button className="text-action" onClick={()=>location.reload()}>重新加载</button></section></main>)
})
