import {useState,useEffect} from 'react'
import {ArrowLeft,ChevronRight} from 'lucide-react'
import {isTarget} from './deliveryTargets'
import {contentDifferences,canVerifyResult,readTasks,awaitingReceipt,historyAction,historyTargets,needsAttention,readHistoryPage,watchTasks,type Target,type HistoryPage,type TaskSummary} from './tasks'
import {dateFormat,Icon,ListTools,Pagination,useListState} from './ListTools'
import {progressPercent,useTaskActivity} from './taskActivity'
import {titles} from './routes'
import {deferredView} from './deferredView'

const HistoryCleanup=deferredView('历史清理',async()=>(await import('./HistoryCleanup')).HistoryCleanup)

export function History({cleanup,notionPage,obsidianNote}:{cleanup:boolean,notionPage?:string,obsidianNote?:string}){
  const page=cleanup?'cleanup':'history'
  return <main className={cleanup?undefined:'wide-main'}><div className="workspace-head">
    {cleanup&&<a className="back-link" href="#history" aria-label="返回上一级"><ArrowLeft/></a>}
    <h1>{obsidianNote?'此 Obsidian 笔记的分发记录':notionPage?'此 Notion 页的分发记录':titles[page]}</h1>
    {(obsidianNote||notionPage)&&<a className="text-action" href="#history">查看全部</a>}
  </div>
    <HistoryList key={obsidianNote||notionPage||page} obsidianNote={obsidianNote} cleanup={cleanup} notionPage={notionPage}/>
  </main>
}

function historyLabel(task:TaskSummary,selected:Target[]){
  if(task.cancelledAt)return '已取消'
  const results=selected.map(id=>task[id])
  const attention=results.filter(needsAttention)
  if(attention.length&&attention.every(result=>result?.state==='created'&&!result.editorError)){
    if(attention.every(result=>result?.state==='created'&&result.excerptMismatch&&(result.contentReviewed||!contentDifferences(result).length)))return '简介待核对'
    if(attention.some(result=>result?.state==='created'&&!result.contentReviewed&&contentDifferences(result).length))return '内容待核对'
  }
  const actions=new Set(selected.map(id=>historyAction(id,task[id])).filter(Boolean))
  if(actions.size===1&&selected.every(id=>!needsAttention(task[id])||historyAction(id,task[id]))){
    if(actions.has('login'))return '需登录'
    if(actions.has('verify'))return '待核对'
    if(actions.has('resume'))return '待继续'
  }
  if(results.some(r=>needsAttention(r)&&r?.state!=='waitingEditor'&&!awaitingReceipt(r)))return '需要处理'
  if(results.some(awaitingReceipt))return '保存待确认'
  if(results.some(r=>r?.state==='waitingEditor'))return '等待平台恢复'
  if(results.some(r=>r?.state==='sending'&&r.preparing))return '待继续'
  if(results.some(r=>r?.state==='sending'))return '待确认'
  const count=results.filter(r=>r?.state==='created').length
  const cancelled=results.filter(r=>r?.state==='cancelled').length
  if(cancelled===results.length&&cancelled)return '已取消'
  if(cancelled)return '部分取消'
  return count?count+' 个平台已建稿':'未发送'
}
function HistoryStatus({task,scope}:{task:TaskSummary,scope:Target[]}){
  const {running,monitors}=useTaskActivity(task.id,task)
  return <>{monitors}{scope.some(id=>running[id])?'分发中 '+progressPercent(task,scope,running)+'%':historyLabel(task,scope)}</>
}
function HistoryList({cleanup,notionPage,obsidianNote}:{cleanup:boolean,notionPage?:string,obsidianNote?:string}){
  const filters=useListState(cleanup?'cleanup':'history')
  const {state,setState}=filters
  const {query,target,status}=state
  const page=cleanup?'cleanup':state.page
  const changePage=(page:number)=>setState(current=>({...current,page}))
  const [data,setData]=useState<HistoryPage&{target:string,query:string,status:string}>()
  const [batch,setBatch]=useState('')
  const [failed,setFailed]=useState(false)
  const [attempt,setAttempt]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    let reading=false,dirty=false
    let timer:ReturnType<typeof setTimeout>|undefined
    let visible:Set<string>|undefined
    const refresh=()=>{
      timer=undefined
      reading=true
      readHistoryPage(page,{...state,notionPage,obsidianNote},signal).then(result=>{
        if(signal.aborted)return
        visible=new Set(result.rows.map(row=>row.id))
        setFailed(false)
        setData({...result,target:state.target,query:state.query,status:state.status})
        if(state.page!==result.page)setState(current=>current===state?{...current,page:result.page}:current)
      }).catch(()=>{if(!signal.aborted&&!dirty)setFailed(true)}).finally(()=>{
        reading=false
        if(!signal.aborted&&dirty){dirty=false;timer=setTimeout(refresh,40)}
      })
    }
    timer=setTimeout(refresh,query.trim()?150:0)
    const stop=watchTasks(({receiptOnly,ids})=>{
      if(receiptOnly&&(cleanup||(status==='all'&&visible&&!ids.some(id=>visible!.has(id)))))return
      // Don't starve a filtered scan by restarting on every arrival.
      if(reading)dirty=true
      else timer??=setTimeout(refresh,40)
    })
    return ()=>{controller.abort();stop();clearTimeout(timer)}
  },[page,state,setState,cleanup,query,status,attempt,notionPage,obsidianNote])
  if(failed)return <section className="sheet" role="alert">无法读取本地任务记录。<button className="text-action" onClick={()=>{setFailed(false);setAttempt(n=>n+1)}}>重新读取</button></section>
  if(!data)return <section className="sheet">正在读取记录…</section>
  const {rows,total,page:current,last,target:scope}=data
  if(page==='cleanup')return <HistoryCleanup data={data} pending={data.query!==query||current!==state.page}
    query={query} search={query=>setState(current=>({...current,query,page:1}))} changePage={changePage}/>
  const checks=rows.flatMap(row=>{
    const ids=historyTargets(row,scope,data.status).filter(id=>id!=='51cto'&&isTarget(id)&&canVerifyResult(id,row[id]))
    return ids.length?[{id:row.id,ids}]:[]
  })
  async function checkPage(){
    if(batch)return
    let failures=0
    try{
      setBatch('核对中…')
      const {verifyPending}=await import('./sendDraft')
      // Freeze the selected page. A resolved row can disappear from the
      // current filter without bringing a new task into this operation.
      for(const [i,item] of checks.entries()){
        setBatch('核对中 '+(i+1)+'/'+checks.length)
        try{
          const [task]=await readTasks(item.id)
          if(task)await verifyPending(task,(_,verify)=>verify(),item.ids)
        }catch{failures++}
      }
    }catch{failures++}
    setBatch(failures?'部分记录未能核对，点击关闭':'')
  }
  return <section className="sheet list-card history-card"><div className="list-top"><h2>分发记录 <small aria-live="polite">{total}</small></h2><ListTools filters={filters}/>{(batch||checks.length>1)&&<button className="text-action" disabled={batch.startsWith("核对中")||query!==data.query||target!==scope||status!==data.status||state.page!==current} onClick={()=>batch?setBatch(""):void checkPage()}>{batch||"核对本页 "+checks.length+" 条记录"}</button>}<a className="text-action" href="#cleanup">清理记录</a></div>
    <div className="history-head"><span>文章</span><span>目标平台</span><span>创建时间</span><span>{scope==='all'?'状态':'平台状态'}</span><span/></div>
    {rows.map(task=>{
      const ids=historyTargets(task,scope,data.status)
      return <a className="history-row" key={task.id} href={'#task/'+task.id}>
        <strong>{task.article.title}</strong>
        <span className="icons">{ids.map(p=><Icon key={p} id={p}/>)}</span>
        <time>{dateFormat.format(task.created)}</time>
        <span className="muted"><HistoryStatus task={task} scope={ids.filter(isTarget)}/></span><ChevronRight/>
      </a>
    })}
    {last>1&&<Pagination current={current} last={last} total={total} unit="条" change={changePage}/>}
    {!total&&<p className="empty">{query||target!=='all'||status!=='all'?'没有符合条件的分发记录':'暂无分发记录'}</p>}
  </section>
}
