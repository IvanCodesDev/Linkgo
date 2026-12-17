import {useEffect,useRef,useState} from 'react'
import type {Draft} from './data'
import {DraftConflict,type openWorkspace} from './workspace'
import {finishImport,readSourceArticle} from './extensionClient'
import {prepareImport} from './sourceArticle'

type Props={ticket:string,workspace:Awaited<ReturnType<typeof openWorkspace>>,onSaved:(article:Draft)=>void}
export function ImportArticle({ticket,workspace,onSaved}:Props){
  const [step,setStep]=useState('正在读取原文…')
  const [title,setTitle]=useState('')
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const images=useRef(new Map<string,string>())
  const saved=useRef(onSaved)
  saved.current=onSaved
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    async function run(){
      if(!/^[a-f0-9-]{36}$/.test(ticket))throw new Error('导入链接无效，请从原文重新打开 LinkGo')
      const id='source-'+ticket
      let article=workspace.drafts.find(d=>d.id===id)
      if(!article){
        const content=await readSourceArticle(ticket,signal)
        signal.throwIfAborted()
        setTitle(content.title)
        article=await prepareImport(content,id,images.current,setStep,signal)
        signal.throwIfAborted()
        try{article=await workspace.importDraft(article,signal)}
        catch(error){
          if(error instanceof DraftConflict)throw new Error('另一窗口已修改这篇文章，请刷新后重新导入')
          throw new Error('文章未存入本机，请检查浏览器存储后重试')
        }
      }
      void finishImport(ticket).catch(()=>{})
      if(!signal.aborted){
        saved.current(article)
        location.replace('#content/'+article.id)
      }
    }
    setError('')
    void run().catch(reason=>{
      if(!signal.aborted)setError(reason instanceof Error?reason.message:'导入失败，请重试')
    })
    return ()=>controller.abort()
  },[attempt,ticket,workspace])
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
