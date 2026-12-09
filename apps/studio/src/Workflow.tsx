import {Choice} from './Choice'
import {useEffect, useMemo, useRef, useState} from 'react'
import {ArrowLeft, ArrowRight, ChevronRight, Clock3, Image as Photo, Plus, Search, Trash2} from 'lucide-react'
import {cleanBody, platforms, type Draft} from './data'
import {ArticleOptions, useImageCheck} from './ArticleOptions'
import {HistoryCleanup} from './HistoryCleanup'
import {cancelTask, readTasks, type LocalTask} from './tasks'
import './workflow.css'

const titles = {editor:'创作工作台',library:'我的文章',content:'内容确认',targets:'目标设置',task:'任务详情',history:'历史记录',cleanup:'历史清理'}
export function readRoute() {
  const [name,id] = location.hash.replace(/^#\/?/,'').split('/')
  const page = Object.hasOwn(titles,name) ? name as keyof typeof titles : 'editor'
  return {page,id}
}
type Route = ReturnType<typeof readRoute>
const dateFormat = new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
function summary(body:string) {
  const template=document.createElement('template')
  template.innerHTML=cleanBody(body)
  const images=template.content.querySelectorAll('img')
  const pictures=Array.from(images,img=>({src:img.getAttribute('src')||'',alt:img.alt}))
  const files=template.content.querySelectorAll('video,audio,a[download]').length
  return {pictures,files,text:template.content.textContent?.trim()||'',image:images[0]?.getAttribute('src')||undefined,count:images.length}
}
function Icon({id}:{id:string}) {
  const p=platforms.find(([key])=>key===id)
  return p?<img className="brand-icon" alt={p[1]} src={'/assets/platforms/'+p[2]}/>:null
}
function Library({drafts,remove}:{drafts:Draft[],remove:(id:string)=>boolean}) {
  const [query,setQuery]=useState('')
  const [target,setTarget]=useState('all')
  const [page,setPage]=useState(1)
  const [pending,setPending]=useState<Draft|null>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(pending)dialog.current?.showModal();else dialog.current?.close()},[pending])
  const filtered=useMemo(()=>drafts.filter(d=>{
    const matches=(d.title||'未命名文章').toLowerCase().includes(query.trim().toLowerCase())
    return matches && (target==='all'||(target==='none'?!d.targets.length:d.targets.includes(target)))
  }).sort((a,b)=>(b.modified||0)-(a.modified||0)),[drafts,query,target])
  const size=6
  const last=Math.max(1,Math.ceil(filtered.length/size))
  const current=Math.min(page,last)
  const visible=useMemo(()=>filtered.slice((current-1)*size,current*size).map(d=>({...d,...summary(d.body),title:d.title||'未命名文章'})),[filtered,current])
  useEffect(()=>{if(page>last)setPage(last)},[last,page])
  return <section className="sheet list-card library-card"><div className="list-top"><h2>全部文章 <small>{drafts.length}</small></h2><div className="library-tools"><Choice label="按目标平台筛选" value={target} options={[['all','全部平台'],['none','未选平台'],...platforms.map(([id,name])=>[id,name])]} onChange={value=>{setTarget(value);setPage(1)}}/><label className="search"><Search/><input type="search" aria-label="搜索标题" placeholder="搜索标题" value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}}/></label></div></div>
    <div className="article-head"><span>文章</span><span>最近编辑</span><span/></div>
    {visible.map(d=><div className="article-row" key={d.id}><a className="article-name" href={'#content/'+d.id}>
      {d.cover
        ? <img className="thumb" src={d.cover} alt=""/>
        : <span className="thumb no-cover">无封面</span>}
      <div><strong>{d.title}</strong><p>{(d.excerpt||d.text).slice(0,100)}</p></div></a><time>{d.modified?dateFormat.format(d.modified):'—'}</time><button className="delete-article" aria-label={'删除文章：'+d.title} onClick={()=>setPending(d)}><Trash2/></button></div>)}
    {!filtered.length && <p className="empty">{drafts.length?'没有符合条件的文章':'文章库为空，点击「新建文章」开始写作。'}</p>}
    {filtered.length>0&&<footer className="pagination"><span>共 {filtered.length} 篇</span><div>
      <button disabled={current===1} onClick={()=>setPage(current-1)}>上一页</button><span aria-live="polite">{current} / {last}</span>
      <button disabled={current===last} onClick={()=>setPage(current+1)}>下一页</button></div></footer>}
    <dialog ref={dialog} aria-labelledby="delete-heading" onCancel={()=>setPending(null)}><h2 id="delete-heading">删除文章</h2>
      <p>永久删除《{pending?.title}》的本地原稿？已创建的分发记录和稿件快照会保留。</p>
      <div className="delete-actions"><button autoFocus onClick={()=>setPending(null)}>取消</button><button onClick={()=>{if(pending&&remove(pending.id))setPending(null)}}>确认删除</button></div>
    </dialog>
  </section>
}
function ArticleSteps({page,article,update}:{page:'content'|'targets',article:Draft,update:(change:Partial<Draft>)=>void}) {
  const info=useMemo(()=>summary(article.body),[article.body])
  const sources=useMemo(()=>[...info.pictures.map(image=>image.src),...(article.cover?[article.cover]:[])],[info,article.cover])
  const check=useImageCheck(sources)
  const hasContent=Boolean(article.title.trim()&&(info.text||info.count))
  const ready=hasContent&&!check.checking&&!check.failed.length
  const problems=info.pictures.flatMap((image,index)=>check.failed.includes(image.src)?['正文第 '+(index+1)+' 张图片无法读取']:[])
  if(article.cover && check.failed.includes(article.cover))problems.push('封面图片无法读取')
  const report=<div className="image-report" aria-live="polite">
    {check.checking?'正在检查图片…':problems.length?<><ul>{problems.map(message=><li key={message}>{message}</li>)}</ul><button className="text-action" onClick={check.retry}>重新检查</button></>:info.count||article.cover?'图片检查通过':''}
  </div>
  const [error,setError]=useState('')
  const [saving,setSaving]=useState(false)
  const submitting=useRef(false)
  async function submit(){
    if(!ready||!article.targets.length||submitting.current)return
    submitting.current=true
    setSaving(true)
    const path=location.hash

    try {
      const {sendDraft}=await import('./sendDraft')
      const id=await sendDraft(article)
      if(location.hash===path)location.hash='task/'+id
    } catch {
      setError('任务保存失败，请检查浏览器存储后重试。')
    } finally { submitting.current=false; setSaving(false) }
  }
  if(page==='content')return <section className="sheet reading"><article>
    <h2>{article.title||'未命名文章'}</h2><div className="meta"><span>工作台草稿</span><span><Photo/>{info.count} 张图片</span>{info.files>0&&<span>{info.files} 个媒体或附件</span>}</div>
    <div className="article-body" dangerouslySetInnerHTML={{__html:cleanBody(article.body)}}/></article>
    <ArticleOptions article={article} images={info.pictures} update={update}/>
    {report}
    {!hasContent&&<p className="subline">请先补全文章标题和正文。</p>}
    <footer><a href={'#editor/'+article.id}>继续编辑</a>{ready&&<a className="action-btn" href={'#targets/'+article.id}>选择目标平台<ArrowRight/></a>}</footer>
  </section>
  return <section className="sheet workflow"><h2>{article.title||'未命名文章'}</h2><p className="subline">掘金草稿通过当前浏览器的 LinkGo 扩展创建。</p>
    {problems.length>0&&<a className="text-action" href={'#content/'+article.id}>返回内容确认</a>}{report}
    <div className="target-list">{platforms.map(([id,name,icon])=><div className="target" key={id}>
      <label><input type="checkbox" checked={article.targets.includes(id)} onChange={e=>update({targets:e.target.checked?[...article.targets,id]:article.targets.filter(t=>t!==id)})}/><img className="brand-icon" alt="" src={'/assets/platforms/'+icon}/><strong>{name}</strong></label><span className="account-state">{id==='juejin'?'草稿':id==='zhihu'?'候选 · 待验证':'待接入'}</span>
    </div>)}</div>
    {article.targets.length>0&&<details className="article-options"><summary>账号与格式检查</summary>
      <dl className="check-list"><dt>目标账号</dt><dd>尚未连接平台账号</dd><dt>正文格式</dt><dd>{info.files?'视频、音频与附件的目标平台支持情况待验证':'平台接入后可核对转换差异'}</dd><dt>正文图片</dt><dd>{info.count} 张{article.cover?'，已选择封面':''}</dd></dl>
    </details>}
    {error&&<p role="alert">{error}</p>}
    <footer><span>已选择 {article.targets.length} 个平台</span><button className="action-btn" disabled={saving||!ready||!article.targets.length} onClick={submit}>{saving?'正在处理…':'创建分发任务'}</button></footer>
  </section>
}
function TaskPages({page,id}:{page:'history'|'task'|'cleanup',id?:string}){
  const [tasks,setTasks]=useState<LocalTask[]|null>(null)
  const [historyPage,setHistoryPage]=useState(1)

  const [failed,setFailed]=useState(false)
  const [actionError,setActionError]=useState('')
  async function cancel(id:string){
    try {
      const updated=await cancelTask(id)
      setTasks(all=>all?.map(task=>task.id===id?updated:task)??null)
    } catch {setActionError('取消失败，请刷新后重试。')}
  }
  useEffect(()=>{
    let current=true
    readTasks().then(list=>{if(current)setTasks(list)}).catch(()=>{if(current)setFailed(true)})
    return ()=>{current=false}
  },[page,id])
  if(!tasks)return <section className="sheet">{failed?'无法读取本地任务记录。':'正在读取记录…'}</section>
  if(page==='cleanup')return <HistoryCleanup tasks={tasks}/>
  const last=Math.max(1,Math.ceil(tasks.length/6))
  const current=Math.min(historyPage,last)
  if(page==='history')return <section className="sheet list-card"><div className="list-top"><h2>分发记录 <small>{tasks.length}</small></h2><a className="text-action" href="#cleanup">清理记录</a></div>
    <div className="history-head"><span>文章</span><span>目标平台</span><span>创建时间</span><span>状态</span><span/></div>
    {tasks.slice((current-1)*6,current*6).map(task=><a className="history-row" key={task.id} href={'#task/'+task.id}><strong>{task.article.title}</strong><span className="icons">{task.article.targets.map(p=><Icon key={p} id={p}/>)}</span><time>{dateFormat.format(task.created)}</time><span className="muted">{task.cancelledAt?'已取消':task.juejin?.state==='created'?'掘金已建稿':task.juejin?.state==='error'?'分发异常':task.juejin?'等待确认':'未发送'}</span><ChevronRight/></a>)}
    {last>1&&<footer className="pagination"><span>共 {tasks.length} 条</span><div>
      <button disabled={current===1} onClick={()=>setHistoryPage(current-1)}>上一页</button>
      <span aria-live="polite">{current} / {last}</span>
      <button disabled={current===last} onClick={()=>setHistoryPage(current+1)}>下一页</button>
    </div></footer>}
    {!tasks.length&&<p className="empty">暂无分发记录</p>}
  </section>
  const task=tasks.find(t=>t.id===id)
  if(!task)return <section className="sheet">当前浏览器中未找到这条任务记录。</section>
  const imageCount=summary(task.article.body).count
  return <section className="sheet workflow"><h2>{task.article.title}</h2><div className="meta"><span><Clock3/>{dateFormat.format(task.created)}</span><span>{task.article.targets.length} 个目标平台</span></div>
    <p className="subline">{task.cancelledAt?'任务已取消，稿件快照保留在历史记录中。':task.juejin?'本次分发结果如下。':'任务已保存在本地，尚未发送到目标平台。'}</p>
    <div className="task-list">{task.article.targets.map(id=><div className="task-row" key={id}><Icon id={id}/><div><strong>{platforms.find(p=>p[0]===id)?.[1]||id}</strong>{id==='juejin'&&task.juejin?<p>{task.juejin.state==='created'?<a href={task.juejin.url} target="_blank" rel="noreferrer">打开掘金草稿</a>:task.juejin.state==='error'?task.juejin.message:'尚未收到结果，请核对掘金草稿箱'}</p>:<p>已上传图片 0 / {imageCount} · 草稿尚未生成</p>}</div><span className="muted">{id==='juejin'&&task.juejin?(task.juejin.state==='created'?'已建稿':'待核对'):task.cancelledAt?'已取消':'等待接入'}</span></div>)}</div>
    <details className="article-options"><summary>查看本次稿件</summary><div className="snapshot">
      {task.article.cover&&<img className="cover-swatch" src={task.article.cover} alt="稿件封面"/>}
      {task.article.excerpt&&<p className="snapshot-excerpt">{task.article.excerpt}</p>}
      <div className="article-body" dangerouslySetInnerHTML={{__html:cleanBody(task.article.body)}}/>
    </div></details>
    {actionError&&<p role="alert">{actionError}</p>}
    <footer><a href="#history"><ArrowLeft/>历史记录</a>{!task.cancelledAt&&!task.juejin&&<button className="text-action" onClick={()=>cancel(task.id)}>取消待发送任务</button>}</footer>
  </section>
}
export function Workflow({view,drafts,update,create,saved,remove}:{remove:(id:string)=>boolean,saved:boolean,view:Route,drafts:Draft[],update:(id:string,change:Partial<Draft>)=>void,create:()=>void}){
  const {page,id}=view
  const article=drafts.find(d=>d.id===id)
  const back=page==='task'||page==='cleanup'?'history':page==='targets'?'content/'+id:'library'
  return <main><div className="workspace-head">
    {['content','targets','task','cleanup'].includes(page)&&<a className="back-link" href={'#'+back} aria-label="返回上一级"><ArrowLeft/></a>}
    <h1>{titles[page]}</h1>{!saved&&<span className="muted" role="alert">稿件保存失败，请检查本地存储。</span>}{page==='library'&&<button className="new" onClick={create}><Plus/>新建文章</button>}
  </div>
    {page==='library'&&<Library drafts={drafts} remove={remove}/>}
    {(page==='content'||page==='targets')&&(article?<ArticleSteps key={article.id} article={article} page={page} update={change=>update(article.id,change)}/>:<section className="sheet">当前浏览器中未找到这篇草稿。</section>)}
    {(page==='history'||page==='task'||page==='cleanup')&&<TaskPages key={page+'/'+id} page={page} id={id}/>}
  </main>
}
