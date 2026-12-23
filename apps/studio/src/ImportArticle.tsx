import {useEffect,useRef,useState} from 'react'
import type {Draft} from './data'
import {DraftConflict,type openWorkspace} from './workspace'
import {finishImport,readSourceArticle} from './extensionClient'
import {prepareImport} from './sourceArticle'
import {notionRelay} from './notionRelay'
import {useDistribution} from './useDistribution'

type Relay=ReturnType<typeof notionRelay>
function ObsidianReview({article}:{article:Draft}){
  const {inspect,dialog,busy,error}=useDistribution(article)
  const started=useRef(false)
  useEffect(()=>{
    if(!started.current){started.current=true;void inspect(article)}
  },[article])
  return <main><section className="sheet workflow"><h2>{article.title}</h2>
    <p role="status">{error||(busy?'正在检查笔记和图片…':'笔记已导入，请核对本次分发设置。')}</p>
    <footer><a href={'#editor/'+article.id}>返回编辑</a>
      <button className="action-btn" disabled={busy} onClick={()=>inspect(article)}>分发前检查</button></footer>
    {dialog}
  </section></main>
}

export function NotionSend({article,relay}:{article:Draft,relay:Relay}){
  const {start,dialog,busy,error}=useDistribution(article,undefined,false,{onTask:id=>{relay.taskId=id}})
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
    {!busy&&!dialog&&<button className="action-btn" onClick={()=>start(article)}>继续分发</button>}
    {dialog}
  </section></main>
}

type Props={ticket:string,workspace:Awaited<ReturnType<typeof openWorkspace>>,onSaved:(article:Draft)=>void}
export function ImportArticle({ticket,workspace,onSaved}:Props){
  const [step,setStep]=useState('正在读取原文…')
  const [title,setTitle]=useState('')
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [pending,setPending]=useState<{article:Draft,relay:Relay}>()
  const [review,setReview]=useState<Draft>()
  const images=useRef(new Map<string,string>())
  const saved=useRef(onSaved)
  saved.current=onSaved
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    let relay:Relay|undefined
    function progress(message:string){
      setStep(message)
      relay?.update({message})
    }
    async function run(){
      if(ticket.startsWith('obsidian-')){
        const key=ticket.slice('obsidian-'.length)
        const previous=workspace.drafts.find(d=>d.id==='source-'+key&&d.source?.platform==='obsidian')
        if(previous){location.replace('#editor/'+previous.id);return}
        const {receiveObsidian}=await import('./obsidianTransfer')
        const note=await receiveObsidian(key,signal,progress)
        signal.throwIfAborted()
        setTitle(note.title)
        const article=await workspace.importDraft(note,signal)
        signal.throwIfAborted()
        saved.current(article)
        if(note.targets.length)setReview({...note,id:article.id})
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
        signal.throwIfAborted()
        try{article=await workspace.importDraft(prepared,signal)}
        catch(error){
          if(error instanceof DraftConflict)throw new Error('另一窗口已修改这篇文章，请刷新后重新导入')
          throw new Error('文章未存入本机，请检查浏览器存储后重试')
        }
        if(relay){
          // Consume the one-use handoff before starting any external writes.
          await finishImport(ticket)
          signal.throwIfAborted()
          saved.current(article)
          setPending({article:{...prepared,id:article.id},relay})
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
        const message=reason instanceof Error?reason.message:'导入失败，请重试'
        setError(message)
        relay?.update({message,review:true})
      }
    })
    return ()=>{controller.abort();if(!relay?.taskId)relay?.close()}
  },[attempt,ticket,workspace])
  if(pending)return <NotionSend {...pending}/>
  if(review)return <ObsidianReview article={review}/>
  return <main><div className="workspace-head"><h1>导入文章</h1></div>
    <section className="sheet workflow">
      <h2>{title||'读取文章'}</h2>
      {error?<p role="alert" className="subline">{error}</p>:<p role="status" className="subline">{step}</p>}
      <footer><a href="#library">{error?'返回文章库':'取消导入'}</a>
        {error&&<button className="action-btn" onClick={()=>setAttempt(n=>n+1)}>重新读取</button>}
      </footer>
    </section>
  </main>
}
