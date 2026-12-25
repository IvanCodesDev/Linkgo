import {useEffect,useMemo,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {DraftConflict,VersionSaveError,type Version,type openWorkspace} from './workspace'
import type {Draft} from './data'
import {ArticleBody} from './ArticleBody'
import {renderDraftBody} from './markdown'

export function VersionDialog({workspace,draft,restore,close}:{workspace:Awaited<ReturnType<typeof openWorkspace>>,draft:Draft,restore:(article:Draft)=>void,close:()=>void}){
  const {id}=draft
  const ref=useRef<HTMLDialogElement>(null)
  const [rows,setRows]=useState<Version[]>([])
  const [chosen,setChosen]=useState<Draft>()
  const [coverFailed,setCoverFailed]=useState(false)
  const preview=useMemo(()=>chosen?renderDraftBody(chosen):'',[chosen])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(true)
  const [note,setNote]=useState('')
  async function load(revision?:string,pin=false){
    setBusy(true);setError('');setNote('')
    try{
      if(revision){
        const article=await workspace.readVersion(id,revision)
        setCoverFailed(false)
        setChosen(article)
      }
      else{
        const next=await workspace.versions(id,pin?draft:undefined)
        setRows(next)
        if(pin)setNote('已保留当前版本')
      }
    }catch(error){
      setError(error instanceof VersionSaveError?error.message:
        error instanceof DraftConflict?'稿件或版本已变更，请关闭后重新查看。':'版本暂不可用，请检查本地存储空间。')
    }
    finally{setBusy(false)}
  }
  useEffect(()=>{ref.current?.showModal();void load()},[])
  return <dialog className="studio-options versions" ref={ref} onCancel={close} aria-label="版本历史">
    <div className="modal-head"><h2>版本历史</h2><button onClick={close} aria-label="关闭"><X/></button></div>
    {chosen?<><h3>{chosen.title||'未命名文章'}</h3>
      {(chosen.cover||chosen.excerpt)&&<div className="version-summary">
        {chosen.cover&&(coverFailed?<p role="status">封面暂时无法显示</p>:
          <img src={chosen.cover} alt="稿件封面" referrerPolicy="no-referrer" onError={()=>setCoverFailed(true)}/>)}
        {chosen.excerpt&&<p>{chosen.excerpt}</p>}
      </div>}
      <ArticleBody body={preview} className="version-preview"/>
      <div className="option-line"><button onClick={()=>setChosen(undefined)}>返回列表</button>
      <button className="action-btn" onClick={()=>restore(chosen)}>恢复为副本</button></div></>:
    <><p>编辑时每隔约 5 分钟保留一次修改前的稿件，最多 12 版。删除文章时一并删除，恢复会创建副本。</p>
      <button className="text-action" disabled={busy} onClick={()=>load(undefined,true)}>保存当前版本</button>
      {rows.map(v=><button className="version-row" key={v.revision} disabled={busy} onClick={()=>load(v.revision)}>
        <span>{v.title||'未命名文章'}</span><time>{new Date(v.time).toLocaleString('zh-CN',{hour12:false})}</time></button>)}
      {!rows.length&&!busy&&<p>暂无历史版本</p>}</>}
    {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
  </dialog>
}
