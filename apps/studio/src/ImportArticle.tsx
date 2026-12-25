import {useEffect,useRef,useState} from 'react'
import type {Draft} from './data'
import {DraftConflict,importQuotaError,type openWorkspace} from './workspace'
import {finishImport,readSourceArticle} from './extensionClient'
import {prepareImport} from './sourceArticle'
import {notionRelay} from './notionRelay'
import {useDistribution} from './useDistribution'
import type {ObsidianPackage} from './obsidianTransfer'
import {isTarget} from './deliveryTargets'
import type {Target} from './tasks'

type Relay=ReturnType<typeof notionRelay>
type EditTargets=(id:string,targets:string[])=>void
type ReviewState={article:Draft,skip:Target[],revision?:string,relay?:Relay}
// An import ticket may already have been consumed. Keep only a pointer
// to the saved revision and the selection on this history entry, never
// the note, its attachments, or temporary per-platform edits.
function rememberReview(ticket:string,{article,revision,skip}:ReviewState,task?:string){
  if(!revision||location.hash!=='#import/'+ticket)return
  try{
    const linkgoReview={ticket,id:article.id,revision,targets:article.targets,skip,task}
    window.history.replaceState({...window.history.state,linkgoReview},'')
  }catch{/* Restricted history must not interrupt a successful import. */}
}
function readReview(ticket:string){
  const entry=window.history.state?.linkgoReview
  if(!entry||entry.ticket!==ticket||typeof entry.id!=='string'||typeof entry.revision!=='string')return
  const {id,revision,targets,skip}=entry
  if(!Array.isArray(targets)||!targets.length||new Set(targets).size!==targets.length||
    targets.some(id=>typeof id!=='string'||!isTarget(id)||ticket.startsWith('obsidian-')&&id==='obsidian')||
    !Array.isArray(skip)||skip.some(id=>!targets.includes(id)))return
  const task=typeof entry.task==='string'&&/^[a-f0-9-]{36}$/.test(entry.task)?entry.task:undefined
  return {id,revision,targets,skip,task}
}
type ReviewActions={onSkip?:(skip:Target[])=>void,onTask?:(id:string)=>void,checkSource?:(signal:AbortSignal)=>Promise<boolean>}
function ImportReview({article,skip,relay,onSkip,onTask,onEditTargets,checkSource}:ReviewState&ReviewActions&{onEditTargets:EditTargets}){
  const {inspect,dialog,busy,error}=useDistribution(article,undefined,false,{checkSource,onEditTargets,onSkip,onTask:id=>{
    if(relay)relay.taskId=id
    onTask?.(id)
  }})
  const started=useRef(false)
  useEffect(()=>{
    if(!started.current){started.current=true;void inspect(article,skip)}
  },[article,skip])
  return <main><section className="sheet workflow"><h2>{article.title}</h2>
    <p role="status">{error||(busy?'正在检查稿件和图片…':'稿件已存入文章库，请核对本次分发设置。')}</p>
    <footer><a href={'#editor/'+article.id} onClick={()=>onEditTargets(article.id,article.targets.filter(id=>isTarget(id)&&!skip.includes(id)))}>返回编辑</a>
      <button className="action-btn" disabled={busy} onClick={()=>inspect(article,skip)}>分发前检查</button></footer>
    {dialog}
  </section></main>
}

export function NotionSend({article,relay,skip=[],onSkip,onTask,checkSource,onEditTargets}:{
  article:Draft,relay:Relay,skip?:Target[],onEditTargets?:EditTargets
}&ReviewActions){
  const {start,inspect,dialog,busy,error}=useDistribution(article,undefined,false,{checkSource,onTask:id=>{relay.taskId=id;onTask?.(id)},onSkip,onEditTargets})
  const started=useRef(false)
  const wasBusy=useRef(false)
  useEffect(()=>{
    if(started.current)return
    started.current=true
    relay.update({message:'正在检查稿件…'})
    void start(article)
  },[article])
  useEffect(()=>{
    // A slow picture scan can show progress in the studio. It does not
    // require a switch away from the Notion page until an action is needed.
    if(relay.taskId)return
    if(busy){
      wasBusy.current=true
      relay.update({message:'正在检查稿件…'})
    }else if(wasBusy.current||dialog||error){
      relay.update({message:error||(dialog?'分发前需要在文章编辑器确认':'检查已暂停，可在文章编辑器继续'),review:true})
    }
  },[busy,dialog,error,relay])
  return <main><section className="sheet workflow"><h2>{article.title}</h2>
    <p>{error||(busy?'正在检查稿件…':'请确认分发设置')}</p>
    {/* Only the initial handoff may start automatically. If an earlier
        blocker cleared, still show the person's last selection first. */}
    {!busy&&!dialog&&<button className="action-btn" onClick={()=>inspect(article,skip)}>分发前检查</button>}
    {dialog}
  </section></main>
}

type Props={ticket:string,workspace:Awaited<ReturnType<typeof openWorkspace>>,onSaved:(article:Draft)=>void,onEditTargets:EditTargets,onImportFiles?:()=>void,onLateSave?:(article:Draft)=>void}
export function ImportArticle({ticket,workspace,onSaved,onEditTargets,onImportFiles,onLateSave}:Props){
  const [step,setStep]=useState('正在读取原文…')
  const [title,setTitle]=useState('')
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [pending,setPending]=useState<ReviewState&{relay:Relay}>()
  const [review,setReview]=useState<ReviewState>()
  const [existing,setExisting]=useState<string>()
  const [paused,setPaused]=useState('')
  const [needsFolder,setNeedsFolder]=useState(false)
  // The local service releases the package on first read. Keep it only in
  // this import view until storage succeeds, so retry never consumes it twice.
  const obsidian=useRef<ObsidianPackage|undefined>(undefined)
  const images=useRef(new Map<string,string>())
  const saved=useRef(onSaved)
  saved.current=onSaved
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    const page=location.hash
    const leftPage=()=>signal.aborted||location.hash!==page
    let relay:Relay|undefined
    function progress(message:string){
      setStep(message)
      relay?.update({message})
    }
    async function run(){
      const entry=readReview(ticket)
      if(entry){
        const platform=ticket.startsWith('obsidian-')?'obsidian':'notion'
        // Back after a successful reservation should lead to that task,
        // not to a second confirmation for the same import.
        if(entry.task){
          const {readTasks}=await import('./tasks')
          const [task]=await readTasks(entry.task)
          signal.throwIfAborted()
          if(task?.article.id===entry.id&&task.article.source?.platform===platform){
            setTitle(task.article.title)
            setExisting(task.id)
            return
          }
          throw Error('原分发任务已不存在，请在历史记录中核对')
        }
        const note=workspace.drafts.find(d=>d.id===entry.id&&d.source?.platform===platform)
        if(!note)throw Error('这篇稿件已不在文章库中，请从原文重新发送')
        // Back navigation may reuse a workspace that predates a remote
        // edit or deletion. Verify the committed revision before review.
        await workspace.backupSnapshot([note],false,signal)
        if(leftPage())return
        if(workspace.revisionOf(note)!==entry.revision){location.replace('#editor/'+note.id);return}
        if(platform==='notion'){
          relay=notionRelay(ticket)
          relay.update({message:'已恢复本机稿件，请在文章编辑器核对',review:true})
        }
        // Always inspect on reload. Never replay a Notion direct send or
        // adopt an earlier delivery configuration from a reused draft.
        setReview({article:{...note,variants:undefined,destinations:undefined,targets:entry.targets},
          revision:entry.revision,skip:entry.skip,relay})
        return
      }
      if(ticket.startsWith('obsidian-')){
        const key=ticket.slice('obsidian-'.length)
        const previous=workspace.drafts.find(d=>d.id==='source-'+key&&d.source?.platform==='obsidian')
        if(previous){location.replace('#editor/'+previous.id);return}
        const {readObsidian,importObsidian,ObsidianFolderRequired}=await import('./obsidianTransfer')
        signal.throwIfAborted()
        if(!obsidian.current){
          progress('正在接收 Obsidian 笔记…')
          try{obsidian.current=await readObsidian(key,signal)}
          catch(reason){
            if(!signal.aborted&&reason instanceof ObsidianFolderRequired)setNeedsFolder(true)
            throw reason
          }
        }
        setTitle(obsidian.current.plan.title)
        const note=await importObsidian(key,obsidian.current,signal,progress)
        if(leftPage())return
        progress('正在保存到文章库…')
        const article=await workspace.importDraft(note,signal)
        obsidian.current=undefined
        if(leftPage())return onLateSave?.(article)
        saved.current(article)
        if(note.targets.length){
          const state={article:{...note,id:article.id},skip:[],revision:workspace.revisionOf(article)}
          rememberReview(ticket,state)
          setReview(state)
        }
        else location.replace('#editor/'+article.id)
        return
      }
      if(!/^[a-f0-9-]{36}$/.test(ticket))throw new Error('导入链接无效，请从原文重新打开 LinkGo')
      const id='source-'+ticket
      let article=workspace.drafts.find(d=>d.id===id)
      if(!article){
        const content=await readSourceArticle(ticket,signal)
        signal.throwIfAborted()
        setTitle(content.title)
        const direct=content.source.platform==='notion'&&!!content.targets?.length
        if(direct){
          relay=notionRelay(ticket)
          progress('正在读取 Notion 正文…')
        }
        const prepared=await prepareImport(content,id,images.current,progress,signal)
        if(leftPage())return
        try{article=await workspace.importDraft(prepared,signal)}
        catch(error){
          if(importQuotaError(error))throw error
          if(error instanceof DraftConflict)throw new Error('另一窗口已修改这篇文章，请刷新后重新导入')
          throw new Error('文章未存入本机，请检查浏览器存储后重试')
        }
        if(leftPage()){
          // The transaction is durable. Keep the library in sync but do
          // not replace a later editor selection or resume a direct send.
          onLateSave?.(article)
          if(!signal.aborted)relay?.update({message:'稿件已保存，本次未分发。',review:true})
          void finishImport(ticket).catch(()=>{})
          return
        }
        if(relay){
          const state={article:{...prepared,id:article.id},skip:[],revision:workspace.revisionOf(article),relay}
          rememberReview(ticket,state)
          saved.current(article)
          // A lost acknowledgement does not undo the local commit. Allow
          // explicit review, but never auto-send without a positive reply.
          try{await finishImport(ticket,signal)}
          catch{
            signal.throwIfAborted()
            relay.update({message:'稿件已保存，自动分发已暂停，请在文章编辑器核对',review:true})
            setReview(state)
            return
          }
          signal.throwIfAborted()
          // Hash navigation can precede React's unmount and effect cleanup.
          // A late reply must not launch a send on the next page.
          if(location.hash!=='#import/'+ticket){
            const message='已离开导入页，稿件已保存，本次未分发。'
            relay.update({message,review:true})
            setStep(message)
            return
          }
          setPending(state)
          return
        }
      }
      void finishImport(ticket).catch(()=>{})
      if(!signal.aborted){
        saved.current(article)
        const fromPopup=article.source?.platform==='csdn'||article.source?.platform==='wechat'
        location.replace((fromPopup?'#editor/':'#content/')+article.id)
      }
    }
    setError('')
    void run().catch(reason=>{
      if(!signal.aborted){
        const message=importQuotaError(reason)??(reason instanceof Error?reason.message:'导入失败，请重试')
        setError(message)
        relay?.update({message,review:true})
      }
    })
    return ()=>{controller.abort();if(!relay?.taskId)relay?.close()}
  },[attempt,ticket,workspace])
  async function checkSource(signal:AbortSignal){
    const state=pending??review
    if(!state||location.hash!=='#import/'+ticket)return false
    // The reviewed copy can have different targets or one-off overrides.
    // Compare the original local revision, never the transformed copy.
    try{
      const note=workspace.drafts.find(d=>d.id===state.article.id)
      if(!note||!state.revision||workspace.revisionOf(note)!==state.revision)throw new DraftConflict()
      await workspace.backupSnapshot([note],false,signal)
      if(workspace.revisionOf(note)!==state.revision)throw new DraftConflict()
      return true
    }catch(reason){
      if(signal.aborted||location.hash!=='#import/'+ticket)return false
      const message=reason instanceof DraftConflict?'稿件已修改或删除，本次未分发。请刷新后核对。':'无法核对本机稿件，本次未分发。请刷新后重试。'
      state.relay?.update({message,review:true})
      setPaused(message)
      return false
    }
  }
  if(paused)return <main><section className="sheet workflow"><h2>{title||'导入文章'}</h2>
    <p role="alert">{paused}</p>
    <footer><a href="#library">返回文章库</a>
      {readReview(ticket)&&<button className="action-btn" onClick={()=>location.reload()}>刷新核对</button>}</footer>
  </section></main>
  if(existing)return <main><section className="sheet workflow"><h2>{title}</h2>
    <p role="status">这次导入已创建分发任务。</p>
    <footer><a href="#library">返回文章库</a><a className="action-btn" href={'#task/'+existing}>查看任务详情</a></footer>
  </section></main>
  if(pending)return <NotionSend {...pending} checkSource={checkSource} onTask={id=>rememberReview(ticket,pending,id)}
    onEditTargets={onEditTargets} onSkip={skip=>{
      const state={...pending,skip}
      rememberReview(ticket,state)
      setPending(state)
    }}/>
  if(review)return <ImportReview {...review} checkSource={checkSource} onTask={id=>rememberReview(ticket,review,id)} onEditTargets={onEditTargets} onSkip={skip=>{
    const state={...review,skip}
    rememberReview(ticket,state)
    setReview(state)
  }}/>
  return <main><div className="workspace-head"><h1>导入文章</h1></div>
    <section className="sheet workflow">
      <h2>{title||'读取文章'}</h2>
      {error?<p role="alert" className="subline">{error}</p>:<p role="status" className="subline">{step}</p>}
      <footer><a href="#library">{error?'返回文章库':'取消导入'}</a>
        {error&&needsFolder&&onImportFiles&&<button className="action-btn" onClick={onImportFiles}>导入文件夹或 ZIP</button>}
        {error&&(!ticket.startsWith('obsidian-')||obsidian.current)&&
          <button className="action-btn" onClick={()=>setAttempt(n=>n+1)}>{obsidian.current?'重试保存':'重新读取'}</button>}
      </footer>
    </section>
  </main>
}
