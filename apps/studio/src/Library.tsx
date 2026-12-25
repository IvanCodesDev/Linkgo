import {useEffect,useMemo,useRef,useState} from 'react'
import {Trash2} from 'lucide-react'
import {cleanBodyElement,type Draft} from './data'
import {dateFormat,ListTools,Pagination,useListState} from './ListTools'
import {BackupDialog} from './BackupDialog'
import type {BackupSnapshot} from './workspace'
import {titles} from './routes'

type Restore=(copies:Draft[])=>Promise<void>
export function Library({drafts,remove,restore,snapshot}:{drafts:Draft[],remove:(id:string)=>Promise<boolean>,restore:Restore,snapshot:BackupSnapshot}) {
  const filters=useListState('library')
  const {state:{query,target,page},setState}=filters
  const setPage=(page:number)=>setState(current=>({...current,page}))
  const [pending,setPending]=useState<Pick<Draft,'id'|'title'>|null>(null)
  const [removing,setRemoving]=useState(false)
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(pending)dialog.current?.showModal();else dialog.current?.close()},[pending])
  const term=query.trim().normalize('NFKC').toLowerCase()
  const filtered=useMemo(()=>drafts.filter(d=>{
    const matches=!term||(d.title||'未命名文章').normalize('NFKC').toLowerCase().includes(term)||
      d.excerpt?.normalize('NFKC').toLowerCase().includes(term)
    return matches && (target==='all'||(target==='none'?!d.targets.length:d.targets.includes(target)))
  }).sort((a,b)=>(b.modified||0)-(a.modified||0)),[drafts,term,target])
  const size=6
  const last=Math.max(1,Math.ceil(filtered.length/size))
  const current=Math.min(page,last)
  const [excerpts]=useState(()=>new WeakMap<Draft,string>())
  const currentPage=filtered.slice((current-1)*size,current*size)
  const visible=currentPage.map(d=>{
    let excerpt=excerpts.get(d)
    if(excerpt===undefined){
      excerpt=(d.excerpt?.trim()||cleanBodyElement(d.body).textContent?.trim()||'').slice(0,100)
      excerpts.set(d,excerpt)
    }
    // Spreading a draft invokes its lazy body getter even with a custom excerpt.
    return {id:d.id,cover:d.cover,modified:d.modified,recovered:d.recovered,excerpt,title:d.title||'未命名文章'}
  })
  useEffect(()=>{if(page>last)setState(current=>({...current,page:last}))},[last,page,setState])
  return <main className="wide-main"><div className="workspace-head"><h1>{titles.library}</h1></div>
    <section className="sheet list-card library-card"><div className="list-top"><h2>全部文章 <small aria-live="polite">{filtered.length}</small></h2><ListTools filters={filters}>
    <BackupDialog drafts={drafts} page={currentPage} filtered={term||target!=='all'?filtered:undefined} snapshot={snapshot} restore={async copies=>{
      await restore(copies)
      setState({query:'',target:'all',status:'all',page:1})
    }}/>
  </ListTools></div>
    <div className="article-head"><span>文章</span><span>最近编辑</span><span/></div>
    {visible.map(d=><div className="article-row" key={d.id}><a className="article-name" href={'#content/'+d.id}>
      {d.cover
        ? <img className="thumb" src={d.cover} alt=""/>
        : <span className="thumb no-cover">无封面</span>}
      <div><strong>{d.recovered&&<small className="muted">副本 · </small>}{d.title}</strong><p>{d.excerpt}</p></div></a><time>{d.modified?dateFormat.format(d.modified):'—'}</time><button className="delete-article" aria-label={'删除文章：'+d.title} onClick={()=>setPending(d)}><Trash2/></button></div>)}
    {!filtered.length && <p className="empty">{drafts.length?'没有符合条件的文章':'文章库为空，请前往文章编辑器新建或导入文章。'}</p>}
    {last>1&&<Pagination current={current} last={last} total={filtered.length} unit="篇" change={setPage}/>}
    <dialog ref={dialog} aria-labelledby="delete-heading" onCancel={event=>{
      if(removing)event.preventDefault()
      else setPending(null)
    }}><h2 id="delete-heading">删除文章</h2>
      <p>永久删除《{pending?.title}》的本地原稿？已创建的分发记录和稿件快照会保留。</p>
      <div className="delete-actions"><button autoFocus disabled={removing} onClick={()=>setPending(null)}>取消</button><button disabled={removing} onClick={async()=>{
        if(!pending||removing)return
        setRemoving(true)
        try{await remove(pending.id)}finally{setPending(null);setRemoving(false)}
      }}>确认删除</button></div>
    </dialog>
  </section></main>
}
