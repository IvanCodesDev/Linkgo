import {repairBaijiahaoCover,checkExtension,deliver,extensionIssue,isTarget,allDraftsReady,failureKind,needsLogin,openSavedDraft,recoverDelivery,targets} from './sendDraft'
import type {DeliveryResult,Target} from './tasks'
import {ArticleBody} from './ArticleBody'
import {useDeliveryProgress} from './deliveryProgress'
import {TaskSnapshot} from './TaskSnapshot'
import {Choice} from './Choice'
import {useEffect, useMemo, useRef, useState} from 'react'
import {ArrowLeft, ArrowRight, ChevronRight, Clock3, Image as Photo, Plus, Search, Trash2} from 'lucide-react'
import {cleanBody, platforms, type Draft} from './data'
import {ArticleOptions, useImageCheck} from './ArticleOptions'
import {HistoryCleanup} from './HistoryCleanup'
import {ctoLookupBlocked} from '../../extension/ctoAccess.mjs'
import {syncWaitingCto,stopWaitingCto} from './sendDraft'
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
  const [coverBusy,setCoverBusy]=useState(false)
  const ready=!coverBusy&&hasContent&&!check.checking&&!check.failed.length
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
      await sendDraft(article,id=>{if(location.hash===path)location.hash='task/'+id})
    } catch {
      setError('任务保存失败，请检查浏览器存储后重试。')
    } finally { submitting.current=false; setSaving(false) }
  }
  if(page==='content')return <section className="sheet reading"><article>
    <h2>{article.title||'未命名文章'}</h2><div className="meta"><span>工作台草稿</span><span><Photo/>{info.count} 张图片</span>{info.files>0&&<span>{info.files} 个媒体或附件</span>}</div>
    <ArticleBody body={article.body}/></article>
    <ArticleOptions onBusy={setCoverBusy} article={article} images={info.pictures} update={update}/>
    {report}
    {!hasContent&&<p className="subline">请先补全文章标题和正文。</p>}
    <footer><a href={'#editor/'+article.id}>继续编辑</a>{ready&&<a className="action-btn" href={'#targets/'+article.id}>选择目标平台<ArrowRight/></a>}</footer>
  </section>
  return <section className="sheet workflow"><h2>{article.title||'未命名文章'}</h2><p className="subline">勾选本次分发的目标平台。</p>
    {problems.length>0&&<a className="text-action" href={'#content/'+article.id}>返回内容确认</a>}{report}
    <div className="target-list">{platforms.map(([id,name,icon])=><div className="target" key={id}>
      <label><input type="checkbox" checked={article.targets.includes(id)} onChange={e=>update({targets:e.target.checked?[...article.targets,id]:article.targets.filter(t=>t!==id)})}/><img className="brand-icon" alt="" src={'/assets/platforms/'+icon}/><strong>{name}</strong></label>{!isTarget(id)&&<span className="account-state">待接入</span>}
    </div>)}</div>
    {article.targets.length>0&&<details className="article-options"><summary>账号与格式检查</summary>
      <dl className="check-list"><dt>目标账号</dt><dd>使用当前浏览器的平台账号</dd><dt>正文格式</dt><dd>{info.files?'视频、音频与附件的目标平台支持情况待验证':'平台接入后可核对转换差异'}</dd><dt>正文图片</dt><dd>{info.count} 张{article.cover?'，已选择封面':''}</dd></dl>
    </details>}
    {error&&<p role="alert">{error}</p>}
    <footer><span>已选择 {article.targets.length} 个平台</span><button className="action-btn" disabled={saving||!ready||!article.targets.length} onClick={submit}>{saving?'正在处理…':'创建分发任务'}</button></footer>
  </section>
}
function coverStatus(result:Extract<DeliveryResult,{state:'created'}>){
  switch(result.coverPlacement){
    case 'native':return '已设置文章封面'
    case 'firstImage':return '封面已作为正文首图'
    case 'pending':return result.coverWarning?'独立封面待确认 · '+result.coverWarning:'独立封面待确认'
  }
}
function taskState(task:LocalTask){
  if(task.cancelledAt)return '已取消'
  const results=task.article.targets.filter(isTarget).map(id=>task[id])
  if(results.some(r=>r?.state==='error'))return '需要处理'
  if(results.some(r=>r?.state==='waitingEditor'))return '等待平台恢复'
  if(results.some(r=>r?.state==='sending'))return '待确认'
  const count=results.filter(r=>r?.state==='created').length
  return count?count+' 个平台已建稿':'未发送'
}
function TaskPages({page,id}:{page:'history'|'task'|'cleanup',id?:string}){
  const running=useDeliveryProgress()
  const [tasks,setTasks]=useState<LocalTask[]|null>(null)
  const [historyPage,setHistoryPage]=useState(1)

  const [failed,setFailed]=useState(false)
  const [actionError,setActionError]=useState('')
  const [retrying,setRetrying]=useState<Target|null>(null)
  const [connection,setConnection]=useState<Awaited<ReturnType<typeof checkExtension>>|null>(null)
  const [probeAttempt,setProbeAttempt]=useState(0)
  const task=tasks?.find(t=>t.id===id)
  useEffect(()=>{
    const waiting=tasks?.filter(t=>t['51cto']?.state==='waitingEditor')
    if(!waiting?.length)return
    let stopped=false
    let timer:number|undefined
    async function refreshReceipts(){
      // Only poll the local extension. A fresh editor navigation wakes its queue.
      await Promise.allSettled(waiting!.map(syncWaitingCto))
      if(!stopped)timer=window.setTimeout(refreshReceipts,3500)
    }
    void refreshReceipts()
    return ()=>{stopped=true;window.clearTimeout(timer)}
  },[tasks])
  const checkConnection=page==='task' && !!task && !task.cancelledAt && (!!task.article.cover&&task.baijiahao?.state==='created'&&task.baijiahao.coverPlacement!=='native'||task.article.targets.includes('wechat')||task.article.targets.some(id=>isTarget(id)&&extensionIssue(task[id])))
  useEffect(()=>{
    if(!checkConnection)return
    let generation=0
    async function refresh(){
      const request=++generation
      setConnection(null)
      const status=await checkExtension()
      if(request===generation)setConnection(status)
    }
    void refresh()
    window.addEventListener('focus',refresh)
    return ()=>{generation++;window.removeEventListener('focus',refresh)}
  },[checkConnection,probeAttempt])
  const activeRetry=useRef(false)
  const [coverBusy,setCoverBusy]=useState(false)
  async function openWithCover(task:LocalTask){
    if(activeRetry.current)return
    activeRetry.current=true;setCoverBusy(true);setActionError('')
    try{await repairBaijiahaoCover(task,true)}
    catch(error){setActionError(error instanceof Error?error.message:'无法补上封面')}
    finally{activeRetry.current=false;setCoverBusy(false)}
  }
  async function openOrCheckDraft(task:LocalTask,platform:Target='wechat',openOnly=false){
    if(activeRetry.current)return
    activeRetry.current=true;setRetrying(platform);setActionError('')
    try{
      if(platform==='baijiahao')await recoverDelivery(task,platform,openOnly)
      else if(task[platform]?.state==='created')await openSavedDraft(task,platform)
      else await recoverDelivery(task,platform)
    }
    catch(error){setActionError(error instanceof Error?error.message:'无法核对任务回执')}
    finally{activeRetry.current=false;setRetrying(null)}
  }
  async function retry(task:LocalTask,id:Target,confirmedNoDraft=false){
    if(activeRetry.current)return
    activeRetry.current=true;setRetrying(id);setActionError('')
    try{
      const next={...task}
      const result=await deliver(next,id,confirmedNoDraft)
      if(extensionIssue(result))setProbeAttempt(n=>n+1)
    }catch{setActionError('无法更新任务记录，请核对平台草稿箱')}
    finally{activeRetry.current=false;setRetrying(null)}
  }
  async function cancel(id:string){
    try {
      const updated=await cancelTask(id)
      setTasks(all=>all?.map(task=>task.id===id?updated:task)??null)
    } catch {setActionError('取消失败，请刷新后重试。')}
  }
  useEffect(()=>{
    let generation=0
    let loaded=false
    const refresh=()=>{
      const request=++generation
      readTasks().then(list=>{if(request===generation){loaded=true;setTasks(list)}}).catch(()=>{if(request===generation)setFailed(true)})
    }
    refresh()
    function update(event:Event){
      if(!loaded){refresh();return}
      const {id,platform,result}=(event as CustomEvent<{id:string,platform:Target,result:DeliveryResult}>).detail
      setTasks(list=>list?.map(task=>task.id===id?{...task,[platform]:result}:task)??null)
    }
    window.addEventListener('linkgo-task-updated',update)
    return ()=>{generation++;window.removeEventListener('linkgo-task-updated',update)}
  },[page,id])
  if(!tasks)return <section className="sheet">{failed?'无法读取本地任务记录。':'正在读取记录…'}</section>
  if(page==='cleanup')return <HistoryCleanup tasks={tasks}/>
  const last=Math.max(1,Math.ceil(tasks.length/6))
  const current=Math.min(historyPage,last)
  if(page==='history')return <section className="sheet list-card"><div className="list-top"><h2>分发记录 <small>{tasks.length}</small></h2><a className="text-action" href="#cleanup">清理记录</a></div>
    <div className="history-head"><span>文章</span><span>目标平台</span><span>创建时间</span><span>状态</span><span/></div>
    {tasks.slice((current-1)*6,current*6).map(task=><a className="history-row" key={task.id} href={'#task/'+task.id}><strong>{task.article.title}</strong><span className="icons">{task.article.targets.map(p=><Icon key={p} id={p}/>)}</span><time>{dateFormat.format(task.created)}</time><span className="muted">{taskState(task)}</span><ChevronRight/></a>)}
    {last>1&&<footer className="pagination"><span>共 {tasks.length} 条</span><div>
      <button disabled={current===1} onClick={()=>setHistoryPage(current-1)}>上一页</button>
      <span aria-live="polite">{current} / {last}</span>
      <button disabled={current===last} onClick={()=>setHistoryPage(current+1)}>下一页</button>
    </div></footer>}
    {!tasks.length&&<p className="empty">暂无分发记录</p>}
  </section>
  if(!task)return <section className="sheet">当前浏览器中未找到这条任务记录。</section>
  const wechatOutdated=connection?.state==='connected'&&(task.wechat?.state==='created'?!connection.wechatEditor:task.wechat?.state==='sending'?!connection.wechatJobs:!connection.wechatPageSave)
  const needsUpdate=connection?.state==='connected' && task.article.targets.some(id=>id==='wechat'&&wechatOutdated||isTarget(id)&&extensionIssue(task[id])&&(!connection.quietDelivery||!connection.platforms.includes(id)))

  const selected=task.article.targets.filter(isTarget)
  const active=selected.some(id=>running[task.id+'/'+id])
  const complete=allDraftsReady(task)&&!active
  const totalProgress=selected.length?Math.floor(selected.reduce((sum,id)=>{
    const live=running[task.id+'/'+id]
    const state=task[id]?.state
    return sum+(live?.percent??(state==='created'||state==='error'?100:0))
  },0)/selected.length):0
  const footer=<footer><a href="#history"><ArrowLeft/>历史记录</a>{!task.cancelledAt&&!selected.some(platform=>task[platform])&&<button className="text-action" onClick={()=>cancel(task.id)}>取消待发送任务</button>}</footer>
  return <TaskSnapshot article={task.article} footer={footer}><h2>{task.article.title}</h2><div className="meta"><span><Clock3/>{dateFormat.format(task.created)}</span><span>{task.article.targets.length} 个目标平台</span></div>
    {(active||complete)&&<div className="task-progress"><label htmlFor="task-progress">分发进度 <span>{totalProgress}%</span></label><progress id="task-progress" max={100} value={totalProgress}/></div>}
    {task.cancelledAt&&<p className="subline">任务已取消</p>}
    <div className="delivery-list">{task.article.targets.map(id=>{
      const target=isTarget(id)?id:null
      const result=target?task[target]:undefined
      const live=running[task.id+'/'+id]
      const fillCover=connection?.state==='connected'&&connection.baijiahaoCoverTab&&id==='baijiahao'&&result?.state==='created'&&!!task.article.cover&&result.coverPlacement!=='native'
      const message=!live&&result?.state==='error'?result.message:''
      const legacyCtoUpload=id==='51cto'&&message.includes('编辑器未提供图片上传参数')
      const issue=extensionIssue(result)
      const ctoBlocked=id==='51cto'&&ctoLookupBlocked(message)
      const checkDraft=id==='wechat'&&/草稿箱|未收到分发结果|回执暂时不可用/.test(message)
      const checkCommunityDraft=ctoBlocked||(id==='51cto'||id==='tencent')&&/回执中断|未收到|草稿箱|请先检查已打开的草稿/.test(message)
      const kind=failureKind(message)
      const login=kind==='login' && !issue
      let status=result?.state==='created'?'已建稿':task.cancelledAt?'已取消':result?.state==='sending'?'待确认':login?'需登录':kind==='phone'?'需绑定手机号':kind==='denied'?'平台拒绝':kind==='unconfirmed'?'保存待确认':kind==='editor'?'编辑器未就绪':message?'需要处理':target?'未发送':'尚未接入'
      if(ctoBlocked)status='草稿核对受阻'
      if(id==='toutiao'&&result?.state==='created'&&result.url?.includes('?pgc_id=LOCAL'))status='已存入本机草稿箱'
      if(result?.state==='waitingEditor')status=result.lookupOnly?'等待核对草稿':'等待写作页恢复'
      if(issue&&!task.cancelledAt){
        if(connection?.state==='connected')status=connection.quietDelivery&&connection.platforms.includes(id)?'待继续分发':'需更新扩展'
        else status=connection?'扩展未连接':'正在检测'
      }
      const blockedWechat=id==='wechat'&&!task.cancelledAt&&(!connection||connection.state!=='connected'||wechatOutdated)
      if(blockedWechat&&result?.state!=='created')status=!connection?'正在检测':wechatOutdated?'需更新扩展':'扩展未连接'
      return <div className="delivery-row" key={id}>
        <div className="delivery-platform"><Icon id={id}/><strong>{platforms.find(p=>p[0]===id)?.[1]||id}</strong></div>
        <span className="delivery-status">{live?live.percent+'%':active&&result?.state==='sending'?'等待分发':status}</span>
        {live?<span className="delivery-stage">{live.label}</span>:result?.state==='created'?target?<div className="delivery-actions">
          {target==='baijiahao'&&result.url?fillCover
            ?<button className="action-btn" disabled={active||coverBusy||retrying!==null} onClick={()=>openWithCover(task)}>{coverBusy?'正在打开…':'打开草稿'}</button>
            :<a className="action-btn" href={result.url} target="_blank" rel="noreferrer"
              onClick={()=>{if(result.verificationWarning&&!active)window.setTimeout(()=>void openOrCheckDraft(task,target,true),800)}}>打开草稿</a>
            :<button className="action-btn" disabled={retrying!==null} onClick={()=>openOrCheckDraft(task,target)}>{retrying===target?'正在打开…':'打开草稿编辑页'}</button>}
        </div>:null
        :result?.state==='waitingEditor'?<div className="delivery-actions"><button onClick={()=>stopWaitingCto(task).catch(error=>setActionError(error.message))}>停止等待</button></div>
        :blockedWechat?null:target&&result?.state==='sending'&&!active&&!task.cancelledAt?<div className="delivery-actions"><button disabled={retrying!==null} onClick={()=>openOrCheckDraft(task,target)}>核对结果</button></div>
        :target&&!task.cancelledAt&&result?.state!=='sending'?<div className="delivery-actions">
          {(checkDraft||checkCommunityDraft||kind==='unconfirmed'&&id!=='wechat')&&<button disabled={active||retrying!==null} onClick={()=>openOrCheckDraft(task,target)}>{ctoBlocked?'恢复后核对草稿':'核对分发结果'}</button>}
          {id==='zhihu'&&kind==='denied'&&<button disabled={active||retrying!==null} onClick={()=>openOrCheckDraft(task,target)}>核对账号状态</button>}
          {login&&<a className="action-btn" href={targets[target].login} target="_blank" rel="noreferrer">登录{targets[target].name}</a>}
          {!ctoBlocked&&<button disabled={active||retrying!==null||!!(issue&&connection?.state==='connected'&&(!connection.quietDelivery||!connection.platforms.includes(id)))} onClick={()=>retry(task,target,checkDraft||checkCommunityDraft||kind==='unconfirmed')}>{checkDraft||checkCommunityDraft||kind==='unconfirmed'?'已确认无草稿，再试一次':login?'登录后继续':kind==='phone'?'绑定后继续':result?'重试此平台':'开始分发'}</button>}
        </div>:null}
        {result?.state==='waitingEditor'&&!live&&<p className="delivery-error">{result.lookupOnly?'在此浏览器窗口正常打开 51CTO 草稿箱后，将自动核对已有稿件。':'51CTO 写作页暂时受限。在此浏览器窗口正常打开写作页后，将自动存入当前账号的草稿箱。'}</p>}
        {id!=='baijiahao'&&result?.state==='created'&&result.coverPlacement&&<p className="delivery-error">{coverStatus(result)}</p>}
        {message&&!blockedWechat&&!issue&&!login&&<p className="delivery-error">{legacyCtoUpload?'上次分发使用了旧版图片上传方式。请重新加载 LinkGo 0.5.1 或更高版本，再继续分发。':message.replace('，请检查登录状态和创作权限','').replace('，请检查登录状态和写作权限','').replace('，请登录目标平台并确认账号具备写文章权限','')}{legacyCtoUpload&&<> · <a href="/downloads/linkgo-extension.zip" download>下载更新</a></>}</p>}
        {target&&result?.state==='created'&&result.editorError&&<p className="delivery-error">{result.editorError}{needsLogin(result.editorError)&&<> · <a href={targets[target].login} target="_blank" rel="noreferrer">登录{targets[target].name}</a></>}{result.editorError.includes('版本')&&<> · <a href="/downloads/linkgo-extension.zip" download>下载扩展</a></>}</p>}
      </div>
    })}</div>
    {checkConnection&&connection?.state==='wrongPage'&&<p className="extension-help">请在启用扩展的浏览器中，以独立标签页打开 localhost:5176 或 127.0.0.1:5176 的工作台。</p>}
    {checkConnection&&connection?.state==='unreachable'&&<p className="extension-help">工作台暂未收到扩展响应。请确认扩展已在当前浏览器启用，刷新工作台后重试。 <button className="text-action" onClick={()=>setProbeAttempt(n=>n+1)}>重新检测</button></p>}
    {checkConnection&&needsUpdate&&<p className="extension-help">{!connection.quietDelivery?'请加载 LinkGo 0.5.2 或更高版本以使用后台并行分发。':wechatOutdated&&task.article.targets.includes('wechat')?'请在扩展管理页加载 LinkGo 0.3.6 或更高版本，再刷新工作台。':'已连接的扩展尚未支持标注的平台。'}<a href="/downloads/linkgo-extension.zip" download>下载更新</a></p>}
    {actionError&&<p role="alert">{actionError}</p>}
  </TaskSnapshot>
}
export function Workflow({view,drafts,update,create,saved,remove}:{remove:(id:string)=>boolean,saved:boolean,view:Route,drafts:Draft[],update:(id:string,change:Partial<Draft>)=>void,create:()=>void}){
  const {page,id}=view
  const article=drafts.find(d=>d.id===id)
  const back=page==='task'||page==='cleanup'?'history':page==='targets'?'content/'+id:'library'
  return <main className={page==='task'?'task-main':undefined}><div className="workspace-head">
    {['content','targets','task','cleanup'].includes(page)&&<a className="back-link" href={'#'+back} aria-label="返回上一级"><ArrowLeft/></a>}
    <h1>{titles[page]}</h1>{!saved&&<span className="muted" role="alert">稿件保存失败，请检查本地存储。</span>}{page==='library'&&<button className="new" onClick={create}><Plus/>新建文章</button>}
  </div>
    {page==='library'&&<Library drafts={drafts} remove={remove}/>}
    {(page==='content'||page==='targets')&&(article?<ArticleSteps key={article.id} article={article} page={page} update={change=>update(article.id,change)}/>:<section className="sheet">当前浏览器中未找到这篇草稿。</section>)}
    {(page==='history'||page==='task'||page==='cleanup')&&<TaskPages key={page+'/'+id} page={page} id={id}/>}
  </main>
}
