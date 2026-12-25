import {useEffect,useMemo,useRef,useState} from 'react'
import {FileText,FolderOpen,X} from 'lucide-react'
import {Choice} from './Choice'
import type {Draft} from './data'
import {DraftConflict,importQuotaError,type openWorkspace} from './workspace'
import {articleCandidates,importMarkdown,inspectMarkdown,isMarkdown,matchImportPictures,relativeName,PictureDecodeError,
  repairImportPicture,supplyImportPictures,validatePicture,type MarkdownPlan} from './markdownImport'

type Props={workspace:Awaited<ReturnType<typeof openWorkspace>>,onClose:()=>void,onSaved:(draft:Draft)=>void,onLateSave?:(draft:Draft)=>void}
export function MarkdownImportDialog({workspace,onClose,onSaved,onLateSave}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  const picker=useRef<HTMLInputElement>(null)
  const folder=useRef<HTMLInputElement>(null)
  const replacement=useRef<HTMLInputElement>(null)
  const current=useRef<AbortController|null>(null)
  const [files,setFiles]=useState<File[]>([])
  const [query,setQuery]=useState('')
  const [selected,setSelected]=useState<File>()
  const [plan,setPlan]=useState<MarkdownPlan>()
  const [failed,setFailed]=useState<File>()
  const missing=failed?[relativeName(failed)]:plan?.missing??[]
  const [error,setError]=useState('')
  const [progress,setProgress]=useState('')
  const supported=(item:File)=>(isMarkdown(item)||/\.(?:docx|html?)$/i.test(item.name))&&
    !item.webkitRelativePath?.split('/').slice(1).some(part=>part.startsWith('.'))
  const documents=useMemo(()=>articleCandidates(files).filter(supported),[files])
  const matches=query?documents.filter(file=>relativeName(file).toLowerCase().includes(query.toLowerCase())):documents
  useEffect(()=>{
    dialog.current?.showModal()
    return ()=>current.current?.abort()
  },[])

  async function inspect(selection:File[],file?:File){
    current.current?.abort()
    setFailed(undefined)
    const controller=current.current=new AbortController()
    setPlan(undefined)
    setError('')
    setProgress('')
    setSelected(file)
    setFiles(selection)
    try{
      if(selection[0]?.webkitRelativePath&&selection.some(isMarkdown)){
        const {inspectBackupFolder}=await import('./markdownArchive')
        const backup=await inspectBackupFolder(selection,controller.signal)
        if(controller.signal.aborted)return
        if(backup){
          setSelected(backup.manuscript)
          setPlan(backup)
          return
        }
      }
      if(!file){
        if(!selection.some(supported))setError('请选择 Markdown、Word（.docx）或 HTML 文件')
        return
      }
      const inspectFile=!isMarkdown(file)?(await import('./documentImport')).inspectDocument:
        file.webkitRelativePath?(await import('./obsidianImport')).inspectFolderMarkdown:inspectMarkdown
      const result=await inspectFile(file,selection,new Map(),controller.signal)
      if(!controller.signal.aborted)setPlan(result)
    }catch(e){
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:'读取文件失败，请重新选择')
    }
  }
  async function inspectZip(file:File){
    current.current?.abort()
    setFailed(undefined)
    const controller=current.current=new AbortController()
    setFiles([])
    setSelected(undefined)
    setPlan(undefined)
    setError('')
    setProgress('正在检查 ZIP…')
    try{
      const {openArticleZip}=await import('./markdownArchive')
      const result=await openArticleZip(file,controller.signal,percent=>{
        if(!controller.signal.aborted)setProgress(percent===100?'正在读取正文…':'正在校验 ZIP '+percent+'%')
      })
      if(!controller.signal.aborted){
        setFiles(result.files)
        setSelected(result.selected)
        setPlan(result.plan)
      }
    }catch(e){
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:'读取 ZIP 失败，请重新选择')
    }finally{
      if(!controller.signal.aborted)setProgress('')
    }
  }
  function choose(list:FileList|null,picturesOnly=false){
    if(!list?.length||progress)return
    const selection=Array.from(list)
    const articles=articleCandidates(selection).filter(supported)
    const zip=selection.length===1&&/\.zip$/i.test(selection[0].name)
    if(picturesOnly||(!zip&&!articles.length&&selected&&plan)){
      if(!plan||!selected)return
      if(failed){setError('请用无法解码的图片旁的「补选」替换原图');return}
      try{
        setPlan(matchImportPictures(plan,selected,selection))
        setError('')
      }catch(error){setError(error instanceof Error?error.message:'请重新选择图片')}
      return
    }
    setQuery('')
    if(zip){
      void inspectZip(selection[0])
      return
    }
    if(!articles.length&&selected)return
    void inspect(selection,articles.length===1?articles[0]:undefined)
  }
  function pickFolder(picturesOnly=false){
    if(!folder.current)return
    folder.current.dataset.picturesOnly=String(picturesOnly)
    folder.current.click()
  }
  async function save(){
    if(!plan||progress||missing.length)return
    const page=location.hash
    const controller=current.current=new AbortController()
    const signal=controller.signal
    setProgress('正在导入…')
    setError('')
    try{
      const draft=await importMarkdown(plan,signal,setProgress)
      if(signal.aborted)return
      if(location.hash!==page){onClose();return}
      const article=await workspace.importDraft(draft,signal)
      // A committed transaction can outlive the dialog that started it.
      if(signal.aborted||location.hash!==page)onLateSave?.(article)
      else onSaved(article)
    }catch(e){
      if(signal.aborted)return
      setProgress('')
      if(e instanceof PictureDecodeError){setFailed(e.file);return}
      setError(importQuotaError(e)??(e instanceof DraftConflict?'另一窗口已修改文章，请刷新后重试':
        e instanceof Error&&!(e instanceof DOMException)?e.message:'本机保存失败，请检查浏览器存储空间'))
    }
  }
  function close(){current.current?.abort();onClose()}
  return <dialog className="markdown-import" ref={dialog} aria-labelledby="import-heading" onCancel={close}
    onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();choose(event.dataTransfer.files)}}>
    <div className="modal-head"><h2 id="import-heading">导入文章</h2><button aria-label="关闭" onClick={close}><X/></button></div>
    <p className="muted">支持 Markdown、Word（.docx）和 HTML。Markdown 和配图可直接选择 ZIP 或文件夹导入，含多篇时可选择其中一篇。</p>
    <div className="import-pickers">
      <button disabled={!!progress} onClick={()=>picker.current?.click()}><FileText/>选择文件</button>
      <button disabled={!!progress} onClick={()=>pickFolder()}><FolderOpen/>选择文件夹</button>
    </div>
    <input hidden multiple type="file" ref={picker} accept=".md,.markdown,.html,.htm,.docx,.zip,.bmp,.jpg,.jpeg,.png,.webp,.gif,.avif" onChange={e=>{choose(e.target.files);e.target.value=''}}/>
    <input hidden multiple type="file" ref={folder} {...{webkitdirectory:''}} onChange={e=>{
      choose(e.target.files,e.target.dataset.picturesOnly==='true')
      e.target.value=''
    }}/>
    <input hidden type="file" ref={replacement} accept=".jpg,.jpeg,.png,.webp,.gif,.avif,.bmp" onChange={e=>{
      const file=e.target.files?.[0],path=e.target.dataset.path
      e.target.value=''
      if(!file||!path||!plan||progress||!missing.includes(path))return
      try{
        if(failed){
          validatePicture(file,path)
          setPlan(repairImportPicture(plan,failed,file))
          setFailed(undefined)
        }else setPlan(supplyImportPictures(plan,new Map([[path,file]])))
        setError('')
      }catch(error){setError(error instanceof Error?error.message:'图片无效，请重新选择')}
    }}/>
    {documents.length>8&&!progress&&<input type="search" aria-label="搜索文章" placeholder="搜索文章名称或路径"
      value={query} onChange={e=>{
        current.current?.abort()
        setQuery(e.target.value)
        setSelected(undefined)
        setFailed(undefined)
        setPlan(undefined)
        setError('')
      }}/>}
    {documents.length>1&&!progress&&(matches.length?<Choice label="选择要导入的文章" placeholder="选择一篇文章"
      value={selected?relativeName(selected):''} options={matches.slice(0,100).map(f=>[relativeName(f),relativeName(f)])}
      onChange={value=>void inspect(files,documents.find(f=>relativeName(f)===value))}/>:<p className="muted">没有匹配的文章</p>)}
    {matches.length>100&&!progress&&<p className="muted">显示前 100 篇，可搜索文件名或路径缩小范围。</p>}
    {plan&&<div className="import-summary">
      <strong>{plan.title}</strong>
      {!!plan.obsidian?.links&&<p className="muted">{plan.obsidian.links} 处笔记链接已转为显示文字</p>}
      {plan.obsidian?.cover&&<p className="muted">已识别封面 · {plan.obsidian.cover.name}</p>}
      {missing.length?<div role="alert"><p>{failed?'无法解码图片，请补选原图或替换图片':'有 '+missing.length+' 张图片需要补选'}
        {!failed&&<button className="text-action" onClick={()=>pickFolder(true)}>按目录补选</button>}</p>
        <ul>{missing.map(path=><li key={path}><span>{plan.obsidian?.ambiguous.includes(path)?'存在同名图片 · ':''}{path}</span>
          <button aria-label={'为 '+path+' 选择图片'} onClick={()=>{
            if(!replacement.current)return
            replacement.current.dataset.path=path
            replacement.current.click()
          }}>补选</button></li>)}</ul></div>:
        <p className="muted">{plan.excerpt?.trim()?'含文章简介 · ':''}{plan.pictures.length} 处配图 · {plan.files.length} 张本地图片{plan.pictures.some(p=>!p.file)?' · 网络图片保留原链接':''}</p>}
    </div>}
    {!plan&&progress&&<p role="status">{progress} <button className="text-action" onClick={()=>{
      current.current?.abort()
      setProgress('')
    }}>取消校验</button></p>}
    {plan?.archive&&!!(plan.archive.attachments.length||plan.archive.cover)&&<p className="muted">
      {[plan.archive.cover?'含独立封面':'',plan.archive.attachments.length?plan.archive.attachments.length+' 个附件':''].filter(Boolean).join(' · ')}
    </p>}
    {error&&<p role="alert">{error}</p>}
    {plan&&!missing.length&&<button className="primary" disabled={!!progress} onClick={save} aria-live="polite">{progress||'导入并查看'}</button>}
  </dialog>
}
