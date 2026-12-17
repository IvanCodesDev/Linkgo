import {useEffect,useRef,useState} from 'react'
import {FileText,FolderOpen,X} from 'lucide-react'
import {Choice} from './Choice'
import type {Draft} from './data'
import {DraftConflict,type openWorkspace} from './workspace'
import {importMarkdown,inspectMarkdown,isMarkdown,relativeName,type MarkdownPlan} from './markdownImport'

type Props={workspace:Awaited<ReturnType<typeof openWorkspace>>,onClose:()=>void,onSaved:(draft:Draft)=>void}
export function MarkdownImportDialog({workspace,onClose,onSaved}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  const picker=useRef<HTMLInputElement>(null)
  const folder=useRef<HTMLInputElement>(null)
  const replacement=useRef<HTMLInputElement>(null)
  const supplements=useRef(new Map<string,File>())
  const current=useRef<AbortController|null>(null)
  const [files,setFiles]=useState<File[]>([])
  const [selected,setSelected]=useState<File>()
  const [plan,setPlan]=useState<MarkdownPlan>()
  const [error,setError]=useState('')
  const [progress,setProgress]=useState('')
  const documents=files.filter(isMarkdown)
  useEffect(()=>{
    dialog.current?.showModal()
    return ()=>current.current?.abort()
  },[])

  async function inspect(selection:File[],file?:File,keepSupplements=false){
    current.current?.abort()
    if(!keepSupplements)supplements.current.clear()
    const controller=current.current=new AbortController()
    setPlan(undefined)
    setError('')
    setProgress('')
    setSelected(file)
    setFiles(selection)
    try{
      if(selection[0]?.webkitRelativePath&&selection.some(isMarkdown)){
        const {inspectBackupFolder}=await import('./markdownArchive')
        const backup=await inspectBackupFolder(selection,controller.signal,supplements.current)
        if(controller.signal.aborted)return
        if(backup){
          setSelected(selection.find(f=>isMarkdown(f)&&relativeName(f).split('/').length===2))
          setPlan(backup)
          return
        }
      }
      if(!file){
        if(!selection.some(isMarkdown))setError('没有找到 Markdown 文件，请选择文章或包含文章的文件夹')
        return
      }
      const result=await inspectMarkdown(file,selection,supplements.current,controller.signal)
      if(!controller.signal.aborted)setPlan(result)
    }catch(e){
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:'读取文件失败，请重新选择')
    }
  }
  async function inspectBackup(file:File){
    current.current?.abort()
    const controller=current.current=new AbortController()
    supplements.current.clear()
    setFiles([])
    setSelected(undefined)
    setPlan(undefined)
    setError('')
    setProgress('正在检查备份…')
    try{
      const {inspectArchive}=await import('./markdownArchive')
      const result=await inspectArchive(file,controller.signal,percent=>{
        if(!controller.signal.aborted)setProgress(percent===100?'正在读取正文…':'正在校验备份 '+percent+'%')
      })
      if(!controller.signal.aborted)setPlan(result)
    }catch(e){
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:'读取备份失败，请重新选择')
    }finally{
      if(!controller.signal.aborted)setProgress('')
    }
  }
  function choose(list:FileList|null){
    if(!list?.length||progress)return
    let selection=Array.from(list)
    if(selection.length===1&&/\.zip$/i.test(selection[0].name)){
      void inspectBackup(selection[0])
      return
    }
    const articles=selection.filter(isMarkdown)
    if(!articles.length&&selected){
      // A separately selected image directory keeps its own name, e.g. assets/1.png.
      const paths=new Set(selection.map(relativeName))
      selection=[...files.filter(f=>!paths.has(relativeName(f))),...selection]
      void inspect(selection,selected,true)
    }else void inspect(selection,articles.length===1?articles[0]:undefined)
  }
  async function save(){
    if(!plan||progress||plan.missing.length)return
    const controller=current.current=new AbortController()
    const signal=controller.signal
    setProgress('正在导入…')
    setError('')
    try{
      const draft=await importMarkdown(plan,signal,setProgress)
      const article=await workspace.importDraft(draft,signal)
      if(!signal.aborted)onSaved(article)
    }catch(e){
      if(signal.aborted)return
      setProgress('')
      setError(e instanceof DraftConflict?'另一窗口已修改文章，请刷新后重试':
        e instanceof Error&&!(e instanceof DOMException)?e.message:'本机保存失败，请检查浏览器存储空间')
    }
  }
  function close(){current.current?.abort();onClose()}
  return <dialog className="markdown-import" ref={dialog} aria-labelledby="import-heading" onCancel={close}
    onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();choose(event.dataTransfer.files)}}>
    <div className="modal-head"><h2 id="import-heading">导入 Markdown</h2><button aria-label="关闭" onClick={close}><X/></button></div>
    <p className="muted">可拖入文章和配图，或选择单篇 Markdown 备份 ZIP。图片在子目录时请选择文件夹。</p>
    <div className="import-pickers">
      <button disabled={!!progress} onClick={()=>picker.current?.click()}><FileText/>选择文件</button>
      <button disabled={!!progress} onClick={()=>folder.current?.click()}><FolderOpen/>选择文件夹</button>
    </div>
    <input hidden multiple type="file" ref={picker} accept=".md,.markdown,.zip,.bmp,.jpg,.jpeg,.png,.webp,.gif,.avif" onChange={e=>{choose(e.target.files);e.target.value=''}}/>
    <input hidden multiple type="file" ref={folder} {...{webkitdirectory:''}} onChange={e=>{choose(e.target.files);e.target.value=''}}/>
    <input hidden type="file" ref={replacement} accept=".jpg,.jpeg,.png,.webp,.gif,.avif,.bmp" onChange={e=>{
      const file=e.target.files?.[0],path=e.target.dataset.path
      e.target.value=''
      if(!file||!path)return
      supplements.current.set(path,file)
      void inspect(files,selected,true)
    }}/>
    {documents.length>1&&!plan?.archive&&!progress&&<Choice label="选择要导入的文章" placeholder="选择一篇文章"
      value={selected?relativeName(selected):''} options={documents.map(f=>[relativeName(f),relativeName(f)])}
      onChange={value=>void inspect(files,documents.find(f=>relativeName(f)===value))}/>}
    {plan&&<div className="import-summary">
      <strong>{plan.title}</strong>
      {plan.missing.length?<div role="alert"><p>缺少 {plan.missing.length} 张图片，请补选图片或重新选择文章目录</p>
        <ul>{plan.missing.map(path=><li key={path}><span>{path}</span>
          <button aria-label={'为 '+path+' 选择图片'} onClick={()=>{
            if(!replacement.current)return
            replacement.current.dataset.path=path
            replacement.current.click()
          }}>补选</button></li>)}</ul></div>:
        <p className="muted">{plan.pictures.length} 处配图 · {plan.files.length} 张本地图片{plan.pictures.some(p=>!p.file)?' · 网络图片保留原链接':''}</p>}
    </div>}
    {!plan&&progress&&<p role="status">{progress} <button className="text-action" onClick={()=>{
      current.current?.abort()
      setProgress('')
    }}>取消校验</button></p>}
    {plan?.archive&&!!(plan.archive.attachments.length||plan.archive.cover)&&<p className="muted">
      {[plan.archive.cover?'含独立封面':'',plan.archive.attachments.length?plan.archive.attachments.length+' 个附件':''].filter(Boolean).join(' · ')}
    </p>}
    {error&&<p role="alert">{error}</p>}
    {plan&&!plan.missing.length&&<button className="primary" disabled={!!progress} onClick={save} aria-live="polite">{progress||'导入并查看'}</button>}
  </dialog>
}
