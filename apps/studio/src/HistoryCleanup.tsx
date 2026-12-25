import {useEffect,useState} from 'react'
import {Search} from 'lucide-react'
import {CleanupConflict,deleteCancelledTasks,type HistoryPage,type TaskSummary} from './tasks'
import {Pagination} from './ListTools'
import {ImageRepair} from './ArticleOptions'
import {formatBytes} from './articleFiles'
import {inspectStorage,type StorageReport} from './storageUsage'

type Props={data:HistoryPage,pending:boolean,query:string,search:(query:string)=>void,changePage:(page:number)=>void}
type Selected=Pick<TaskSummary,'id'|'created'|'cancelledAt'>&{title:string}
const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})

function LocalFiles(){
  const [open,setOpen]=useState(false)
  const [revision,setRevision]=useState(0)
  const [report,setReport]=useState<StorageReport>()
  const [verify,setVerify]=useState(false)
  const [progress,setProgress]=useState('')
  const [failed,setFailed]=useState(false)
  const [page,setPage]=useState(1)
  useEffect(()=>{
    if(!open)return
    const controller=new AbortController()
    const {signal}=controller
    inspectStorage(signal,verify?(i,total)=>{if(!signal.aborted)setProgress('正在校验文件 '+i+' / '+total)}:undefined).then(data=>{
      if(!signal.aborted)setReport(data)
    }).catch(()=>{if(!signal.aborted)setFailed(true)})
    return ()=>controller.abort()
  },[open,revision,verify])
  function reset(){
    setReport(undefined)
    setFailed(false)
    setPage(1)
    setProgress('')
  }
  function retry(){reset();setRevision(n=>n+1)}
  const problems=report?.problems??[]
  const size=5,last=Math.ceil(problems.length/size)
  const row=(label:string,value:StorageReport['total'])=><div key={label}>
    <dt>{label}</dt><dd>{value.count} 个</dd><dd>{value.unknown&&!value.bytes?'大小未知':(value.unknown?'≥ ':'')+formatBytes(value.bytes)}</dd>
  </div>
  return <details className="article-options local-files" onToggle={event=>{reset();setVerify(false);setOpen(event.currentTarget.open)}}>
    <summary>本地图片与附件</summary>
    {open&&(failed?<p role="alert">无法统计本地文件。 <button className="text-action" onClick={retry}>重新检查</button></p>
      :!report?<p role="status">{progress||'正在检查本地文件…'} {verify&&<button className="text-action" onClick={()=>{reset();setVerify(false)}}>取消校验</button>}</p>:<>
        {!report.total.count?<p className="muted">当前浏览器没有缓存的本地图片或附件。</p>:<dl aria-label="文件占用">
          {row('全部缓存文件',report.total)}
          {row('文章库引用',report.current)}
          {row('仅历史任务引用',report.archived)}
          {row('未发现引用',report.unused)}
        </dl>}
        {report.total.count>0&&<p className="muted">相同文件只计一次。清理任务记录不会删除这些文件。</p>}
        {report.total.unknown>0&&<p className="muted">有 {report.total.unknown} 个文件未记录大小，未计入容量。</p>}
        {report.legacy>0&&<p className="muted">{report.legacy} 个旧版文件无法与原件比对。缺失或损坏时请在原文重新添加。</p>}
        {report.unreadable>0&&<p role="alert">{report.unreadable} 个文件暂时无法读取，请重新检查。</p>}
        {report.verifiable>report.images?(verify?<p role="status">已校验 {report.verifiable} 个文件，{report.damaged?report.damaged+' 个与原文件不符。':'均与原文件一致。'}</p>:
          <button className="text-action" onClick={()=>{reset();setVerify(true)}}>校验文件内容（{report.verifiable} 个）</button>):
          report.images>0&&(verify?<p role="status">已校验 {report.images} 张图片，{report.damaged?report.damaged+' 张与原图不符。':'均与原图一致。'}</p>:
          <button className="text-action" onClick={()=>{reset();setVerify(true)}}>校验图片内容（{report.images} 张）</button>)}
        {problems.length>0&&<>
          <p role="status">{report.unreadable?'需检查':report.damaged||report.incomplete?'缺少或损坏':'缺少'} {report.missing.length} 个本地文件，涉及以下文章或任务。</p>
          <ul>{problems.slice((page-1)*size,page*size).map(({href,title,count})=>
            <li key={href}><a className="text-action" href={href}>{title}</a><span>{href.startsWith('#task/')?'任务':'文章'} · {count} 个待修复</span></li>)}</ul>
          {last>1&&<Pagination current={page} last={last} total={problems.length} unit="条" change={setPage}/>}
        </>}
        <ImageRepair failed={report.missing} retry={retry} allowBackup/>
      </>)}
  </details>
}

export function HistoryCleanup({data,pending,query,search,changePage}:Props) {
  const [selection,setSelection]=useState(()=>new Map<string,Selected>())
  const [confirm,setConfirm]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const {rows,total,page,last}=data
  const {matched,eligible}=data.cleanup!
  const full=rows.length>0&&rows.every(item=>selection.has(item.id))
  function toggle(items:TaskSummary[],add:boolean){
    setSelection(current=>{
      const next=new Map(current)
      for(const {id,article,created,cancelledAt} of items){
        if(add)next.set(id,{id,created,cancelledAt,title:article.title})
        else next.delete(id)
      }
      return next
    })
    setError('')
  }
  async function remove(){
    if(!selection.size||busy)return
    setBusy(true)
    try{
      const expected=new Map(Array.from(selection,([id,task])=>[id,task.cancelledAt!]))
      await deleteCancelledTasks([...selection.keys()],expected)
      location.hash='history'
    }catch(error){
      if(error instanceof CleanupConflict){
        setSelection(new Map())
        setConfirm(false)
        setError(error.message)
      }else setError('清理失败，请重试。')
      setBusy(false)
    }
  }
  return <section className="sheet workflow"><h2>清理本地记录</h2>
    <p className="subline">仅清理全部平台都已取消的任务及其稿件快照。文章库中的原稿会保留。</p>
    {confirm?<><p role="alert" className="cleanup-confirm">将永久删除以下 {selection.size} 条本地记录及其快照。</p>
      <ul className="cleanup-review">{Array.from(selection.values(),task=><li key={task.id}><span>{task.title}</span><time>{date.format(task.created)}</time></li>)}</ul>
    </>:<>
      {(eligible>0||query)&&<div className="cleanup-tools">
        <label className="search"><Search/><input type="search" aria-label="搜索待清理的标题" placeholder="搜索标题" value={query} onChange={e=>search(e.target.value)}/></label>
        {rows.length>0&&<button className="text-action" disabled={pending} onClick={()=>toggle(rows,!full)}>{full?'取消本页选择':'全选本页'}</button>}
        {selection.size>0&&<button className="text-action" onClick={()=>setSelection(new Map())}>清空选择</button>}
      </div>}
      {rows.length>0?<div className="cleanup-list" aria-busy={pending}>{rows.map(task=><label key={task.id}>
        <input type="checkbox" disabled={pending} checked={selection.has(task.id)} onChange={e=>toggle([task],e.target.checked)}/>
        <span>{task.article.title}</span><time>{date.format(task.created)}</time>
      </label>)}</div>:<p className="empty">{query?'没有符合条件的记录':'暂无可清理的记录'}</p>}
      {last>1&&<Pagination current={page} last={last} total={matched} unit="条" change={changePage}/>}
      <p className="muted" aria-live="polite">{selection.size>0?'已选 '+selection.size+' 条':total>eligible?(total-eligible)+' 条其他任务已保留。':''}</p>
      <LocalFiles/>
    </>}
    {error&&<p role="alert">{error}</p>}
    <footer>{confirm?<button disabled={busy} onClick={()=>{setConfirm(false);setError('')}}>返回选择</button>:<a href="#history">返回历史记录</a>}
    {(eligible>0||selection.size>0)&&<button className="action-btn" disabled={!selection.size||busy} onClick={()=>confirm?remove():setConfirm(true)}>{confirm?'确认删除':'清理所选记录'}</button>}</footer>
  </section>
}
