import {repairBaijiahaoCover,checkExtension,deliver,extensionIssue,isTarget,allDraftsReady,failureKind,needsLogin,openSavedDraft,recoverDelivery,targets} from './sendDraft'
import type {DeliveryResult,Target} from './tasks'
import {ArticleBody} from './ArticleBody'
import {pollReceipt,updateProgress,useDeliveryProgress,type TaskProgress} from './deliveryProgress'
import {TaskSnapshot} from './TaskSnapshot'
import {Choice} from './Choice'
import {useDistribution} from './useDistribution'
import {imageProblems,inspectArticle,inspectBody} from './preflight'
import {useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction} from 'react'
import {ArrowLeft, ArrowRight, ChevronRight, Clock3, Image as Photo, Search, Trash2} from 'lucide-react'
import {cleanBody, platforms, type Draft} from './data'
import {ArticleOptions, useImageCheck} from './ArticleOptions'
import {HistoryCleanup} from './HistoryCleanup'
import {ctoLookupBlocked} from '../../extension/ctoAccess.mjs'
import {syncWaitingCto,stopWaitingCto,syncDetachedDelivery,sendUnsent,unsentTargets} from './sendDraft'
import {cancelTask,readTasks,readHistoryPage,watchTasks,type HistoryPage,type LocalTask,type TaskSummary} from './tasks'
import './workflow.css'

const titles = {editor:'创作工作台',library:'我的文章',content:'内容确认',targets:'目标设置',task:'任务详情',history:'历史记录',cleanup:'历史清理',import:'导入文章'}
export function readRoute() {
  const [name,id] = location.hash.replace(/^#\/?/,'').split('/')
  const page = Object.hasOwn(titles,name) ? name as keyof typeof titles : 'editor'
  return {page,id}
}
type Route = ReturnType<typeof readRoute>
const dateFormat = new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
function articleContent(body:string) {
  const template=document.createElement('template')
  template.innerHTML=cleanBody(body)
  return template.content
}
function Icon({id}:{id:string}) {
  const p=platforms.find(([key])=>key===id)
  return p?<img className="brand-icon" alt={p[1]} src={'/assets/platforms/'+p[2]}/>:null
}
function Library({drafts,remove}:{drafts:Draft[],remove:(id:string)=>Promise<boolean>}) {
  const [query,setQuery]=useState('')
  const [target,setTarget]=useState('all')
  const [page,setPage]=useState(1)
  const [pending,setPending]=useState<Draft|null>(null)
  const [removing,setRemoving]=useState(false)
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(pending)dialog.current?.showModal();else dialog.current?.close()},[pending])
  const filtered=useMemo(()=>drafts.filter(d=>{
    const matches=(d.title||'未命名文章').toLowerCase().includes(query.trim().toLowerCase())
    return matches && (target==='all'||(target==='none'?!d.targets.length:d.targets.includes(target)))
  }).sort((a,b)=>(b.modified||0)-(a.modified||0)),[drafts,query,target])
  const size=6
  const last=Math.max(1,Math.ceil(filtered.length/size))
  const current=Math.min(page,last)
  const [excerpts]=useState(()=>new WeakMap<Draft,string>())
  const visible=filtered.slice((current-1)*size,current*size).map(d=>{
    let excerpt=excerpts.get(d)
    if(excerpt===undefined){
      excerpt=(d.excerpt||articleContent(d.body).textContent?.trim()||'').slice(0,100)
      excerpts.set(d,excerpt)
    }
    return {...d,excerpt,title:d.title||'未命名文章'}
  })
  useEffect(()=>{if(page>last)setPage(last)},[last,page])
  return <section className="sheet list-card library-card"><div className="list-top"><h2>全部文章 <small>{drafts.length}</small></h2><div className="library-tools"><Choice label="按目标平台筛选" value={target} options={[['all','全部平台'],['none','未选平台'],...platforms.map(([id,name])=>[id,name])]} onChange={value=>{setTarget(value);setPage(1)}}/><label className="search"><Search/><input type="search" aria-label="搜索标题" placeholder="搜索标题" value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}}/></label></div></div>
    <div className="article-head"><span>文章</span><span>最近编辑</span><span/></div>
    {visible.map(d=><div className="article-row" key={d.id}><a className="article-name" href={'#content/'+d.id}>
      {d.cover
        ? <img className="thumb" src={d.cover} alt=""/>
        : <span className="thumb no-cover">无封面</span>}
      <div><strong>{d.title}</strong><p>{d.excerpt}</p></div></a><time>{d.modified?dateFormat.format(d.modified):'—'}</time><button className="delete-article" aria-label={'删除文章：'+d.title} onClick={()=>setPending(d)}><Trash2/></button></div>)}
    {!filtered.length && <p className="empty">{drafts.length?'没有符合条件的文章':'文章库为空，请前往创作工作台新建或导入文章。'}</p>}
    {filtered.length>0&&<footer className="pagination"><span>共 {filtered.length} 篇</span><div>
      <button disabled={current===1} onClick={()=>setPage(current-1)}>上一页</button><span aria-live="polite">{current} / {last}</span>
      <button disabled={current===last} onClick={()=>setPage(current+1)}>下一页</button></div></footer>}
    <dialog ref={dialog} aria-labelledby="delete-heading" onCancel={()=>setPending(null)}><h2 id="delete-heading">删除文章</h2>
      <p>永久删除《{pending?.title}》的本地原稿？已创建的分发记录和稿件快照会保留。</p>
      <div className="delete-actions"><button autoFocus disabled={removing} onClick={()=>setPending(null)}>取消</button><button disabled={removing} onClick={async()=>{
        if(!pending||removing)return
        setRemoving(true)
        try{await remove(pending.id)}finally{setPending(null);setRemoving(false)}
      }}>确认删除</button></div>
    </dialog>
  </section>
}
function ArticleSteps({page,article,update}:{page:'content'|'targets',article:Draft,update:(change:Partial<Draft>)=>void}) {
  const info=useMemo(()=>inspectBody(cleanBody(article.body)),[article.body])
  const sources=useMemo(()=>article.cover?[...info.pictures,article.cover]:info.pictures,[info,article.cover])
  const check=useImageCheck(sources)
  const hasContent=Boolean(article.title.trim()&&(info.hasText||info.count))
  const [coverBusy,setCoverBusy]=useState(false)
  const ready=!coverBusy&&hasContent&&!check.checking&&!check.failed.length
  const problems=imageProblems(info.pictures,article.cover,check.failed)
  const report=<div className="image-report" aria-live="polite">
    {check.checking?'正在检查图片…':problems.length?<><ul>{problems.map(message=><li key={message}>{message}</li>)}</ul><button className="text-action" onClick={check.retry}>重新检查</button></>:info.count||article.cover?'图片检查通过':''}
  </div>
  const {start,busy:saving,error,dialog}=useDistribution(article,ready?info:undefined)
  const selected=article.targets.filter(isTarget)
  const plan=useMemo(()=>inspectArticle(article,article.targets.filter(isTarget),info),[article,info])
  if(page==='content')return <section className="sheet reading"><article>
    <h2>{article.title||'未命名文章'}</h2><div className="meta"><span>{article.source?{wechat:'微信公众号',csdn:'CSDN',markdown:'Markdown'}[article.source.platform]+' 导入':'工作台草稿'}</span><span><Photo/>{info.count} 张图片</span>{info.files>0&&<span>{info.files} 个媒体或附件</span>}</div>
    <ArticleBody body={article.body}/></article>
    <ArticleOptions onBusy={setCoverBusy} article={article} images={info.images} update={update}/>
    {report}
    {!hasContent&&<p className="subline">请先补全文章标题和正文。</p>}
    <footer><a href={'#editor/'+article.id}>继续编辑</a>{ready&&<a className="action-btn" href={'#targets/'+article.id}>选择目标平台<ArrowRight/></a>}</footer>
  </section>
  return <section className="sheet workflow"><h2>{article.title||'未命名文章'}</h2><p className="subline">勾选本次分发的目标平台。</p>
    {problems.length>0&&<a className="text-action" href={'#content/'+article.id}>返回内容确认</a>}{report}
    <div className="target-list">{platforms.map(([id,name,icon])=><div className="target" key={id}>
      <label><input type="checkbox" disabled={!isTarget(id)} checked={selected.some(target=>target===id)} onChange={e=>update({targets:e.target.checked?[...selected,id]:selected.filter(t=>t!==id)})}/><img className="brand-icon" alt="" src={'/assets/platforms/'+icon}/><strong>{name}</strong></label>{!isTarget(id)&&<span className="account-state">待接入</span>}
    </div>)}</div>
    {selected.length>0&&<details className="article-options"><summary>账号与格式检查<span className="muted">{plan.blocked.length?'有 '+plan.blocked.length+' 项需要处理':plan.changes.length?'有格式转换':''}</span></summary>
      <dl className="check-list"><dt>目标账号</dt><dd>使用当前浏览器的平台账号</dd><dt>正文图片</dt><dd>{info.count} 张{article.cover?'，已选择封面':''}</dd></dl>
      {[...plan.blocked,...plan.changes].map(({platform,message})=><p className="subline" key={(platform||'')+message}>{platform&&targets[platform].name+' · '}{message}</p>)}
    </details>}
    {error&&<p role="alert">{error}</p>}
    {dialog}
    <footer><span>已选择 {selected.length} 个平台</span><button className="action-btn" disabled={saving||!ready||!selected.length} onClick={()=>start(article)}>{saving?'正在处理…':'创建分发任务'}</button></footer>
  </section>
}
function coverStatus(result:Extract<DeliveryResult,{state:'created'}>){
  switch(result.coverPlacement){
    case 'native':return '已设置文章封面'
    case 'firstImage':return '封面已作为正文首图'
    case 'pending':return result.coverWarning?'独立封面待确认 · '+result.coverWarning:'独立封面待确认'
  }
}
function progressPercent(task:LocalTask|TaskSummary,selected:Target[],running:TaskProgress){
  if(!selected.length)return 0
  return Math.floor(selected.reduce((sum,id)=>{
    const state=task[id]?.state
    return sum+(running[id]?.percent??(state==='created'||state==='error'?100:0))
  },0)/selected.length)
}

function HistoryStatus({task}:{task:TaskSummary}){
  const running=useDeliveryProgress(task.id,task)
  if(task.cancelledAt)return '已取消'
  const selected=task.article.targets.filter(isTarget)
  if(selected.some(id=>running[id]))return '分发中 '+progressPercent(task,selected,running)+'%'
  const results=selected.map(id=>task[id])
  if(results.some(r=>r?.state==='error'))return '需要处理'
  if(results.some(r=>r?.state==='waitingEditor'))return '等待平台恢复'
  if(results.some(r=>r?.state==='sending'&&r.preparing))return '待继续'
  if(results.some(r=>r?.state==='sending'))return '待确认'
  const count=results.filter(r=>r?.state==='created').length
  return count?count+' 个平台已建稿':'未发送'
}
function ReceiptMonitor({task,platform,restore}:{task:LocalTask|TaskSummary,platform:Target,restore?:Dispatch<SetStateAction<TaskProgress>>}){
  const result=task[platform]
  const waiting=result?.state==='waitingEditor'
  const attempt=result?.state==='sending'?result.attempt:undefined
  useEffect(()=>{
    // Only this platform's state and the immutable article are relevant.
    const stop=pollReceipt(signal=>{
      if(waiting)return syncWaitingCto(task,signal)
      return syncDetachedDelivery(task,platform,signal)
    },value=>restore?.(current=>updateProgress(current,platform,value)),waiting?0:650)
    return ()=>{
      stop()
      restore?.(current=>updateProgress(current,platform))
    }
  },[task.id,platform,waiting,attempt,restore])
  return null
}
function History({page,changePage}:{page:number|'cleanup',changePage:(n:number)=>void}){
  const [data,setData]=useState<HistoryPage>()
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    let generation=0
    let visible:Set<string>|undefined
    const refresh=()=>{
      const request=++generation
      readHistoryPage(page).then(result=>{
        if(request!==generation)return
        visible=new Set(result.rows.map(row=>row.id))
        setFailed(false)
        setData(result)
        if(page!=='cleanup'&&page!==result.page)changePage(result.page)
      }).catch(()=>{if(request===generation)setFailed(true)})
    }
    const stop=watchTasks(({receiptOnly,ids})=>{
      if(receiptOnly&&(page==='cleanup'||(visible&&!ids.some(id=>visible!.has(id)))))return
      refresh()
    })
    refresh()
    return ()=>{generation++;stop()}
  },[page,changePage])
  if(failed||!data)return <section className="sheet">{failed?'无法读取本地任务记录。':'正在读取记录…'}</section>
  const {rows,total,page:current,last}=data
  if(page==='cleanup')return <HistoryCleanup eligible={rows} total={total}/>
  return <section className="sheet list-card"><div className="list-top"><h2>分发记录 <small>{total}</small></h2><a className="text-action" href="#cleanup">清理记录</a></div>
    {rows.map(task=>!task.cancelledAt&&task['51cto']?.state==='waitingEditor'&&<ReceiptMonitor key={task.id} task={task} platform="51cto"/>)}
    <div className="history-head"><span>文章</span><span>目标平台</span><span>创建时间</span><span>状态</span><span/></div>
    {rows.map(task=><a className="history-row" key={task.id} href={'#task/'+task.id}><strong>{task.article.title}</strong><span className="icons">{task.article.targets.map(p=><Icon key={p} id={p}/>)}</span><time>{dateFormat.format(task.created)}</time><span className="muted"><HistoryStatus task={task}/></span><ChevronRight/></a>)}
    {last>1&&<footer className="pagination"><span>共 {total} 条</span><div>
      <button disabled={current===1} onClick={()=>changePage(current-1)}>上一页</button>
      <span aria-live="polite">{current} / {last}</span>
      <button disabled={current===last} onClick={()=>changePage(current+1)}>下一页</button>
    </div></footer>}
    {!total&&<p className="empty">暂无分发记录</p>}
  </section>
}
function TaskDetails({id}:{id:string}){
  const [tasks,setTasks]=useState<LocalTask[]|null>(null)
  const task=tasks?.[0]
  const liveProgress=useDeliveryProgress(id,task)
  const [restored,setRestored]=useState<TaskProgress>({})

  const [failed,setFailed]=useState(false)
  const [actionError,setActionError]=useState('')
  const inFlight=useRef(new Set<string>())
  const [pending,setPending]=useState<ReadonlySet<string>>(new Set())
  const [connection,setConnection]=useState<Awaited<ReturnType<typeof checkExtension>>|null>(null)
  const [probeAttempt,setProbeAttempt]=useState(0)
  const checkConnection=!!task && !task.cancelledAt && (!!task.article.cover&&task.baijiahao?.state==='created'&&task.baijiahao.coverPlacement!=='native'||task.article.targets.includes('wechat')||task.article.targets.some(id=>isTarget(id)&&extensionIssue(task[id])))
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
  async function runAction(task:LocalTask,platform:Target,work:()=>Promise<void>){
    const key=task.id+'/'+platform
    if(inFlight.current.has(key))return
    inFlight.current.add(key)
    setPending(new Set(inFlight.current))
    setActionError('')
    try{await work()}
    catch(error){setActionError(error instanceof Error?error.message:'无法更新任务记录，请核对平台草稿箱')}
    finally{
      inFlight.current.delete(key)
      setPending(new Set(inFlight.current))
    }
  }
  function openOrCheckDraft(task:LocalTask,platform:Target,openOnly=false){
    return runAction(task,platform,async()=>{
      if(platform==='baijiahao')await recoverDelivery(task,platform,openOnly)
      else if(task[platform]?.state==='created')await openSavedDraft(task,platform)
      else await recoverDelivery(task,platform)
    })
  }
  function retry(task:LocalTask,id:Target,confirmedNoDraft=false){
    return runAction(task,id,async()=>{
      const next={...task}
      const result=await deliver(next,id,{confirmedNoDraft})
      if(extensionIssue(result))setProbeAttempt(n=>n+1)
    })
  }
  async function cancel(id:string){
    try {
      const updated=await cancelTask(id)
      setTasks(all=>all?.map(task=>task.id===id?updated:task)??null)
    } catch {setActionError('取消失败，请刷新后重试。')}
  }
  useEffect(()=>{
    let generation=0
    let cached:LocalTask|undefined
    const refresh=()=>{
      const request=++generation
      readTasks(id,cached).then(list=>{
        if(request!==generation)return
        cached=list[0]
        setTasks(list)
      }).catch(()=>{if(request===generation)setFailed(true)})
    }
    const stop=watchTasks(({ids})=>{if(ids.includes(id))refresh()})
    refresh()
    return ()=>{generation++;stop()}
  },[id])
  if(!tasks)return <section className="sheet">{failed?'无法读取本地任务记录。':'正在读取记录…'}</section>
  if(!task)return <section className="sheet">当前浏览器中未找到这条任务记录。</section>
  const wechatOutdated=connection?.state==='connected'&&(task.wechat?.state==='created'?!connection.wechatEditor:task.wechat?.state==='sending'?!connection.wechatJobs:!connection.wechatPageSave)
  const needsUpdate=connection?.state==='connected' && task.article.targets.some(id=>id==='wechat'&&wechatOutdated||isTarget(id)&&extensionIssue(task[id])&&(!connection.quietDelivery||!connection.platforms.includes(id)))

  const selected=task.article.targets.filter(isTarget)
  const monitoring=selected.filter(platform=>{
    if(task.cancelledAt||pending.has(task.id+'/'+platform)||liveProgress[platform])return false
    const result=task[platform]
    return result?.state==='sending'?!result.preparing:platform==='51cto'&&result?.state==='waitingEditor'
  })
  const running={...liveProgress}
  for(const platform of monitoring)running[platform]=restored[platform]
  const active=selected.some(id=>running[id])
  const complete=allDraftsReady(task)&&!active
  const totalProgress=progressPercent(task,selected,running)
  const unsent=unsentTargets(task)
  const footer=<footer><a href="#history"><ArrowLeft/>历史记录</a>
    {unsent.length>1&&!active&&!pending.size&&<button className="action-btn" onClick={()=>{
      setActionError('')
      void sendUnsent(task).catch(()=>setActionError('未能更新任务记录，请刷新后核对结果'))
    }}>继续分发到剩余 {unsent.length} 个平台</button>}
    {!task.cancelledAt&&!selected.some(platform=>task[platform])&&<button className="text-action" onClick={()=>cancel(task.id)}>取消待发送任务</button>}
  </footer>
  return <TaskSnapshot article={task.article} footer={footer}><h2>{task.article.title}</h2><div className="meta"><span><Clock3/>{dateFormat.format(task.created)}</span><span>{task.article.targets.length} 个目标平台</span></div>
    {monitoring.map(platform=><ReceiptMonitor key={platform} task={task} platform={platform} restore={setRestored}/>)}
    {(active||complete)&&<div className="task-progress"><label htmlFor="task-progress">分发进度 <span>{totalProgress}%</span></label><progress id="task-progress" max={100} value={totalProgress}/></div>}
    {task.cancelledAt&&<p className="subline">任务已取消</p>}
    <div className="delivery-list">{task.article.targets.map(id=>{
      const target=isTarget(id)?id:null
      const result=target?task[target]:undefined
      const live=target?running[target]:undefined
      const busy=pending.has(task.id+'/'+id)
      const resume=result?.state==='sending'&&!task.cancelledAt?result.preparing:undefined
      const fillCover=connection?.state==='connected'&&connection.baijiahaoCoverTab&&id==='baijiahao'&&result?.state==='created'&&!!task.article.cover&&result.coverPlacement!=='native'
      const message=!live&&result?.state==='error'?result.message:''
      const repair=(id==='x'||id==='douyin')&&failureKind(message)==='unconfirmed'?'继续填写原稿':
        id==='infoq'&&/标题数量不符|标题修复|六级标题/.test(message)?'修复原稿标题':
        id==='xiaohongshu'&&/重开后.*图片|重开后.*解码|图片节点|配图未就绪/.test(message)?'修复原稿配图':''
      const legacyCtoUpload=id==='51cto'&&message.includes('编辑器未提供图片上传参数')
      const issue=extensionIssue(result)
      const ctoBlocked=id==='51cto'&&ctoLookupBlocked(message)
      const checkDraft=id==='wechat'&&/草稿箱|未收到分发结果|回执暂时不可用/.test(message)
      const checkCommunityDraft=ctoBlocked||(id==='51cto'||id==='tencent')&&/回执中断|未收到|草稿箱|尚未核对到完整标题和正文|请先检查已打开的草稿/.test(message)
      const kind=failureKind(message)
      const login=kind==='login' && !issue
      let status=result?.state==='created'?'已建稿':task.cancelledAt?'已取消':result?.state==='sending'?'待确认':login?'需登录':kind==='phone'?'需绑定手机号':kind==='denied'?'平台拒绝':kind==='unconfirmed'?'保存待确认':kind==='editor'?'编辑器未就绪':message?'需要处理':target?'未发送':'尚未接入'
      if(resume)status='待继续'
      if(id==='baijiahao'&&result?.state==='created'){
        if(result.coverPlacement==='pending')status='封面待填入'
        else if(result.verificationWarning)status='内容待核对'
      }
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
        <span className="delivery-status">{live?live.percent+'%':status}</span>
        {live?<span className="delivery-stage">{live.label}</span>:result?.state==='created'?target?<div className="delivery-actions">
          {target==='baijiahao'&&result.url?fillCover
            ?<button className="action-btn" disabled={busy} onClick={()=>runAction(task,target,()=>repairBaijiahaoCover(task,true))}>{busy?'正在打开…':'打开草稿'}</button>
            :<a className="action-btn" href={result.url} target="_blank" rel="noreferrer"
              onClick={()=>{if(result.verificationWarning&&!busy)window.setTimeout(()=>void openOrCheckDraft(task,target,true),800)}}>打开草稿</a>
            :<button className="action-btn" disabled={busy} onClick={()=>openOrCheckDraft(task,target)}>{busy?'正在打开…':'打开草稿编辑页'}</button>}
        </div>:null
        :result?.state==='waitingEditor'?<div className="delivery-actions"><a className="action-btn" href={result.lookupOnly?'https://blog.51cto.com/creative-center/draft':'https://blog.51cto.com/blogger/publish'} target="_blank" rel="noreferrer">前往验证</a><button onClick={()=>stopWaitingCto(task).catch(error=>setActionError(error.message))}>停止等待</button></div>
        :blockedWechat?null:target&&resume?<div className="delivery-actions"><button disabled={busy} onClick={()=>retry(task,target)}>{resume.mode==='verify'?'继续核对':resume.mode==='repair'?'继续修复':'继续分发'}</button></div>
        :target&&result?.state==='sending'&&!task.cancelledAt?<div className="delivery-actions"><button disabled={busy} onClick={()=>openOrCheckDraft(task,target)}>核对结果</button></div>
        :target&&!task.cancelledAt&&result?.state!=='sending'?<div className="delivery-actions">
          {(repair||checkDraft||checkCommunityDraft||kind==='unconfirmed'&&id!=='wechat')&&<button disabled={busy} onClick={()=>openOrCheckDraft(task,target)}>{ctoBlocked?'恢复后核对草稿':'核对分发结果'}</button>}
          {id==='zhihu'&&kind==='denied'&&<button disabled={busy} onClick={()=>openOrCheckDraft(task,target)}>核对账号状态</button>}
          {login&&<a className="action-btn" href={targets[target].login} target="_blank" rel="noreferrer">登录{targets[target].name}</a>}
          {repair?<button disabled={busy} onClick={()=>runAction(task,target,async()=>{
            const extension=await checkExtension()
            if(extension.state!=='connected'||!extension.socialRepair)throw new Error('请重新加载 LinkGo 0.5.36 或更新版本后修复原稿')
            await deliver({...task},target,{mode:'repair'})
          })}>{repair}</button>:!ctoBlocked&&<button disabled={busy||!!(issue&&connection?.state==='connected'&&(!connection.quietDelivery||!connection.platforms.includes(id)))} onClick={()=>retry(task,target,checkDraft||checkCommunityDraft||kind==='unconfirmed')}>{checkDraft||checkCommunityDraft||kind==='unconfirmed'?'已确认无草稿，再试一次':login?'登录后继续':kind==='phone'?'绑定后继续':result?'重试此平台':'开始分发'}</button>}
        </div>:null}
        {result?.state==='waitingEditor'&&!live&&<p className="delivery-error">{result.lookupOnly?'验证通过后只核对已有草稿。':'51CTO 暂时限制访问。验证通过后会自动继续保存草稿。'}</p>}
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
export function Workflow({view,drafts,update,saveError,remove}:{remove:(id:string)=>Promise<boolean>,saveError:string,view:Route,drafts:Draft[],update:(id:string,change:Partial<Draft>)=>void}){
  const {page,id}=view
  const [historyPage,setHistoryPage]=useState(1)
  const article=drafts.find(d=>d.id===id)
  const back=page==='task'||page==='cleanup'?'history':page==='targets'?'content/'+id:'library'
  const wide = page==='task'||page==='library'||page==='history'
  return <main className={wide?'wide-main':undefined}><div className="workspace-head">
    {['content','targets','task','cleanup'].includes(page)&&<a className="back-link" href={'#'+back} aria-label="返回上一级"><ArrowLeft/></a>}
    <h1>{titles[page]}</h1>{saveError&&<span className="muted" role="alert">{saveError}</span>}
  </div>
    {page==='library'&&<Library drafts={drafts} remove={remove}/>}
    {(page==='content'||page==='targets')&&(article?<ArticleSteps key={article.id} article={article} page={page} update={change=>update(article.id,change)}/>:<section className="sheet">当前浏览器中未找到这篇草稿。</section>)}
    {(page==='history'||page==='cleanup')&&<History key={page} page={page==='cleanup'?'cleanup':historyPage} changePage={setHistoryPage}/>}
    {page==='task'&&<TaskDetails key={id} id={id??''}/>}
  </main>
}
