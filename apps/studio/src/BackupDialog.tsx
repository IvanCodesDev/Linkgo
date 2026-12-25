import {useEffect,useRef,useState} from 'react'
import type {Draft} from './data'
import type {inspectLibrary} from './libraryBackup'
import type {BackupSnapshot} from './workspace'

type Plan=Awaited<ReturnType<typeof inspectLibrary>>
type Props={drafts:Draft[],page:Draft[],filtered?:Draft[],snapshot:BackupSnapshot,restore:(copies:Draft[])=>Promise<void>}

export function BackupDialog({drafts,page,filtered,snapshot,restore}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  const picker=useRef<HTMLInputElement>(null)
  const job=useRef<AbortController|null>(null)
  const [busy,setBusy]=useState(false)
  const [committing,setCommitting]=useState(false)
  const [plan,setPlan]=useState<Plan>()
  const [status,setStatus]=useState('')
  const [error,setError]=useState('')
  useEffect(()=>()=>job.current?.abort(),[])
  function close(){
    if(committing)return
    job.current?.abort()
    job.current=null
    setBusy(false)
    setPlan(undefined)
    setError('')
    setStatus('')
    dialog.current?.close()
  }
  async function run(action:(signal:AbortSignal,progress:(text:string)=>void)=>Promise<void>){
    if(job.current)return
    const controller=new AbortController()
    job.current=controller
    const {signal}=controller
    setBusy(true)
    setError('')
    setStatus('正在准备…')
    try{
      await action(signal,text=>{if(!signal.aborted)setStatus(text)})
    }catch(reason){
      if(!signal.aborted){
        setStatus('')
        setError(reason instanceof Error?reason.message:'操作失败，请检查浏览器存储空间。')
      }
    }finally{
      if(job.current===controller){
        job.current=null
        setBusy(false)
        setCommitting(false)
      }
    }
  }
  function backup(selection?:Draft[]){
    return run(async(signal,progress)=>{
      const [{backupLibrary},{downloadMarkdown},{formatBytes}]=await Promise.all([
        import('./libraryBackup'),import('./markdownExport'),import('./articleFiles')
      ])
      const items=await snapshot(selection??drafts,!selection,signal)
      const archive=await backupLibrary(items,signal,progress)
      signal.throwIfAborted()
      downloadMarkdown(archive)
      progress('已生成 '+items.length+' 篇文章的备份，共 '+formatBytes(archive.blob.size)+'。')
    })
  }
  function inspect(file:File){
    return run(async(signal,progress)=>{
      const {inspectLibrary}=await import('./libraryBackup')
      const result=await inspectLibrary(file,signal,progress)
      signal.throwIfAborted()
      setPlan(result)
      progress('')
    })
  }
  function confirm(plan:Plan){
    return run(async(signal,progress)=>{
      const {restoreLibrary}=await import('./libraryBackup')
      const copies=await restoreLibrary(plan,signal,progress)
      signal.throwIfAborted()
      setCommitting(true)
      progress('正在保存文章…')
      try{await restore(copies)}catch{throw new Error('未能写入文章，请检查浏览器存储空间后重试。')}
      setPlan(undefined)
      progress('已恢复 '+copies.length+' 篇文章，可在列表中查看副本。')
    })
  }
  return <>
    <button className="text-action" onClick={()=>dialog.current?.showModal()}>备份与恢复</button>
    <dialog className="library-backup" ref={dialog} aria-labelledby="backup-heading" onCancel={e=>{e.preventDefault();close()}}
      onDragOver={e=>e.preventDefault()} onDrop={e=>{
        e.preventDefault()
        if(plan||job.current)return
        const files=e.dataTransfer.files
        if(files.length===1)inspect(files[0])
        else {setStatus('');setError('请一次选择一份文章库备份。')}
      }}>
      <h2 id="backup-heading">{plan?'确认恢复':'备份与恢复'}</h2>
      {plan?<><p>备份中有 {plan.articles.length} 篇文章和 {plan.files.size} 个本地文件。文章将另存为副本，保留现有文章和分发记录。</p>
        <p className="muted">{plan.articles.slice(0,3).map(article=>'《'+(article.title.trim()||'未命名文章').slice(0,36)+'》').join('、')}{plan.articles.length>3?'等':''}</p></>:<>
        <p>备份包含文章、封面和本地附件。外部图片只保留链接，不含分发记录。</p>
        {!busy&&<div className="backup-options">
          {drafts.length>0&&<button className="action-btn" onClick={()=>backup()}>备份全部（{drafts.length} 篇）</button>}
          {filtered&&filtered.length>0&&filtered.length<drafts.length&&<button className="text-action" onClick={()=>backup(filtered)}>备份筛选结果（{filtered.length} 篇）</button>}
          {page.length>0&&page.length<(filtered??drafts).length&&<button className="text-action" onClick={()=>backup(page)}>仅备份本页（{page.length} 篇）</button>}
          {!drafts.length&&<span className="muted">当前文章库为空，可选择或拖入文章库 ZIP。</span>}
        </div>}
      </>}
      <input ref={picker} type="file" hidden accept=".zip" aria-label="选择文章库备份" onChange={e=>{
        const file=e.currentTarget.files?.[0]
        e.currentTarget.value=''
        if(file)inspect(file)
      }}/>
      {status&&<p role="status">{status}</p>}
      {error&&<p role="alert">{error}</p>}
      <div className="backup-actions">
        {!plan&&!busy&&<button className="text-action" onClick={()=>picker.current?.click()}>从备份恢复</button>}
        <button disabled={committing} onClick={close}>{busy||plan?'取消':'关闭'}</button>
        {plan&&!busy&&<button className="action-btn" onClick={()=>confirm(plan)}>恢复为副本</button>}
      </div>
    </dialog>
  </>
}
