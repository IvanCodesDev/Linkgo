import {useState,useEffect} from 'react'
import {ArrowLeft,ChevronRight} from 'lucide-react'
import {isTarget} from './deliveryTargets'
import {awaitingReceipt,historyAction,historyTargets,needsAttention,readHistoryPage,watchTasks,type Target,type HistoryPage,type TaskSummary} from './tasks'
import {dateFormat,Icon,ListTools,Pagination,useListState} from './ListTools'
import {progressPercent,useTaskActivity} from './taskActivity'
import {titles} from './routes'
import {deferredView} from './deferredView'

const HistoryCleanup=deferredView('历史清理',async()=>(await import('./HistoryCleanup')).HistoryCleanup)

export function History({cleanup}:{cleanup:boolean}){
  const page=cleanup?'cleanup':'history'
  return <main className={cleanup?undefined:'wide-main'}><div className="workspace-head">
    {cleanup&&<a className="back-link" href="#history" aria-label="返回上一级"><ArrowLeft/></a>}
    <h1>{titles[page]}</h1>
  </div>
    <HistoryList key={page} cleanup={cleanup}/>
  </main>
}

function historyLabel(task:TaskSummary,selected:Target[]){
  if(task.cancelledAt)return '已取消'
  const results=selected.map(id=>task[id])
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
function HistoryList({cleanup}:{cleanup:boolean}){
  const filters=useListState(cleanup?'cleanup':'history')
  const {state,setState}=filters
  const {query,target,status}=state
  const page=cleanup?'cleanup':state.page
  const changePage=(page:number)=>setState(current=>({...current,page}))
  const [data,setData]=useState<HistoryPage&{target:string,query:string,status:string}>()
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
      readHistoryPage(page,state,signal).then(result=>{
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
  },[page,state,setState,cleanup,query,status,attempt])
  if(failed)return <section className="sheet" role="alert">无法读取本地任务记录。<button className="text-action" onClick={()=>{setFailed(false);setAttempt(n=>n+1)}}>重新读取</button></section>
  if(!data)return <section className="sheet">正在读取记录…</section>
  const {rows,total,page:current,last,target:scope}=data
  if(page==='cleanup')return <HistoryCleanup data={data} pending={data.query!==query||current!==state.page}
    query={query} search={query=>setState(current=>({...current,query,page:1}))} changePage={changePage}/>
  return <section className="sheet list-card history-card"><div className="list-top"><h2>分发记录 <small aria-live="polite">{total}</small></h2><ListTools filters={filters}/><a className="text-action" href="#cleanup">清理记录</a></div>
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
