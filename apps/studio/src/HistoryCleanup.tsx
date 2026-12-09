import {useState} from 'react'
import {deleteCancelledTasks, type LocalTask} from './tasks'

export function HistoryCleanup({tasks}:{tasks:LocalTask[]}) {
  const [selection,setSelection]=useState<string[]>([])
  const [confirm,setConfirm]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const eligible=tasks.filter(task=>task.cancelledAt)
  async function remove(){
    setBusy(true)
    try{
      await deleteCancelledTasks(selection)
      location.hash='history'
    }catch{
      setError('清理失败，请重试。')
      setBusy(false)
    }
  }
  return <section className="sheet workflow"><h2>清理本地记录</h2>
    <p className="subline">仅清理已取消的任务及其稿件、图片快照。文章库中的原稿会保留。</p>
    {eligible.length>0?<div className="cleanup-list">{eligible.map(task=><label key={task.id}>
      <input type="checkbox" disabled={confirm} checked={selection.includes(task.id)} onChange={e=>setSelection(e.target.checked?[...selection,task.id]:selection.filter(id=>id!==task.id))}/>
      <span>{task.article.title}</span><time>{new Date(task.created).toLocaleDateString('zh-CN')}</time>
    </label>)}</div>:<p className="empty">暂无可清理的记录</p>}
    {tasks.length>eligible.length&&<p className="muted">{tasks.length-eligible.length} 条待发送任务已保留。</p>}
    {confirm&&<p role="alert" className="cleanup-confirm">将永久删除所选的 {selection.length} 条本地记录及其快照。</p>}
    {error&&<p role="alert">{error}</p>}
    <footer>{confirm?<button disabled={busy} onClick={()=>setConfirm(false)}>返回选择</button>:<a href="#history">返回历史记录</a>}
    {eligible.length>0&&<button className="action-btn" disabled={!selection.length||busy} onClick={()=>confirm?remove():setConfirm(true)}>{confirm?'确认删除':'清理所选记录'}</button>}</footer>
  </section>
}
