import {coversFor,forTarget} from './variants'
import {checkExtension,deliver,extensionIssue,allDraftsReady,failureKind,needsLogin,editorReceipt,openSavedDraft,recoverDelivery,awaitingReceipt} from './sendDraft'
import {articleExcerpt} from './articleExcerpt'
import {isTarget,targets} from './deliveryTargets'
import {useLoginHints} from './platformAccounts'
import {extensionDownload,sendExtensionMessage} from './extensionClient'
import {DeliveryCorrection} from './DeliveryCorrection'
import {contentNotices,DeliveryDiagnostics} from './DeliveryDiagnostics'
import {extensionRelease,olderPackage} from './extensionRelease'
import type {DeliveryResult,Target} from './tasks'
import {ArticleOutline,useOutlinedBody} from './ArticleOutline'
import {followArticleLink} from './articleAnchors'
import {readableNotionDraft} from './notionParagraphs'
import {progressPercent,useTaskActivity} from './taskActivity'
import {connectNotion,listFolders} from './documentAccess'
import {taskRelay} from './notionRelay'
import {relayLabel,uncertainSave} from './tasks'
import {TaskSnapshot,useTaskPictures,CopyExcerpt} from './TaskSnapshot'
import {dateFormat,Icon} from './ListTools'
import {useDistribution} from './useDistribution'
import type {BackupSnapshot} from './workspace'
import {imageProblems,inspectArticle,inspectBody,pictureResults,visibleText} from './preflight'
import {useEffect, useMemo, useRef, useState} from 'react'
import {ArrowLeft, ArrowRight, Clock3, Image as Photo} from 'lucide-react'
import {platforms, type Draft} from './data'
import {renderDraftBody} from './markdown'
import {ArticleOptions, ImageRepair, useImageCheck} from './ArticleOptions'
import {ctoLookupBlocked} from '../../extension/ctoAccess.mjs'
import {stopWaitingCto,sendUnsent,retryableTargets,continuableTargets,unsentTargets,checkableTargets,verifyPending} from './sendDraft'
import {saveTaskResult,canCancelTask,cancelTask,needsAttention,readTasks,reportDesktopProgress,requiresDraftId,resumableYuque,watchTasks,type LocalTask} from './tasks'
import {titles,type Route} from './routes'
import {browserErrorPage} from '../../extension/deliveryIntegrity.mjs'
import {redditBoard,baijiahaoCandidate,baijiahaoEditor,aliyunConflictEditor,mediaManagement} from '../../extension/draftLinks.mjs'

function ExcerptWarning({value}:{value:string}){
  return <div className="delivery-error">
    未能确认草稿简介与本次填写的内容一致，请在编辑页核对
    {value&&<>　<CopyExcerpt value={value}/></>}
  </div>
}

function BlankArticle({busy,fill}:{busy:boolean,fill:(id:string)=>void}){
  const [url,setUrl]=useState('')
  const [expanded,setExpanded]=useState(false)
  const id=/^https:\/\/x\.com\/compose\/articles\/edit\/([1-9]\d{0,24})$/.exec(url.trim())?.[1]
  if(!expanded)return <button type="button" className="text-action" disabled={busy} onClick={()=>setExpanded(true)}>指定空白稿</button>
  return <form className="draft-lookup" onSubmit={event=>{
    event.preventDefault()
    if(id&&!busy)fill(id)
  }}>
    <input aria-label="X 空白长文编辑链接" autoComplete="off" autoFocus placeholder="粘贴 X 空白长文编辑链接" value={url}
      disabled={busy} onChange={e=>setUrl(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setExpanded(false)}}/>
    <button type="submit" className="text-action" disabled={!id||busy}>填入此稿</button>
    <button type="button" className="text-action" disabled={busy} onClick={()=>setExpanded(false)}>取消</button>
  </form>
}

function FindDriveDocument({platform,title,busy}:{platform:'dingtalk'|'tencentdocs',title:string,busy:boolean}){
  const [pending,setPending]=useState(false)
  const [url,setUrl]=useState('')
  const [error,setError]=useState('')
  async function find(){
    setPending(true)
    setError('')
    try{
      const {existingUrl}=await listFolders(platform,undefined,undefined,{title,lookup:true})
      if(existingUrl)setUrl(existingUrl)
    }catch(reason){setError(reason instanceof Error?reason.message:'未找到同名文档')}
    finally{setPending(false)}
  }
  if(url)return <a href={url} target="_blank" rel="noreferrer">查看同名文档</a>
  return <>
    <button type="button" disabled={busy||pending} onClick={find}>{pending?'查找中…':'查找同名文档'}</button>
    {error&&<span role="status">{error}</span>}
  </>
}

function RedditRecovery({busy,previous,save}:{busy:boolean,previous?:string,save:(community:string)=>void}){
  const [expanded,setExpanded]=useState(false)
  const [value,setValue]=useState(previous&&redditBoard(previous)?'r/'+previous:'')
  const community=redditBoard(value)
  if(!expanded)return <button type="button" disabled={busy} onClick={()=>setExpanded(true)}>补存帖子草稿</button>
  return <form className="draft-lookup" onSubmit={event=>{
    event.preventDefault()
    if(community&&!busy)save(community)
  }}>
    <input aria-label="补存到 Reddit 社区" autoFocus placeholder="r/社区名" autoComplete="off" value={value}
      onChange={event=>setValue(event.target.value)} disabled={busy} onKeyDown={event=>{if(event.key==='Escape')setExpanded(false)}}/>
    <button type="submit" disabled={busy||!community}>仅在草稿箱为空时补存</button>
    <button type="button" disabled={busy} onClick={()=>setExpanded(false)}>取消</button>
  </form>
}

function DraftLookup({busy,check,previous}:{busy:boolean,check:(id:string)=>void,previous?:string}){
  const [expanded,setExpanded]=useState(false)
  const [value,setValue]=useState(previous??'')
  const id=baijiahaoCandidate(value)
  if(!expanded)return <button className="text-action" disabled={busy} onClick={()=>setExpanded(true)}>{previous?'更换链接':'用链接核对'}</button>
  return <form className="draft-lookup" onSubmit={event=>{
    event.preventDefault()
    if(id&&!busy)check(id)
  }}>
    <input type="text" aria-label="百家号草稿链接或编号" placeholder="粘贴百家号草稿链接或编号" value={value}
      autoFocus autoComplete="off" disabled={busy} onChange={event=>setValue(event.target.value)}
      onKeyDown={event=>{if(event.key==='Escape')setExpanded(false)}}/>
    <button type="submit" className="text-action" disabled={!id||busy}>核对原稿</button>
    {previous&&<button type="button" className="text-action" disabled={busy} onClick={()=>check('')}>恢复自动查找</button>}
    <button type="button" className="text-action" disabled={busy} onClick={()=>setExpanded(false)}>取消</button>
    {value.trim()&&!id&&<span role="status">请输入百家号图文编辑链接、预览链接或草稿编号</span>}
  </form>
}

type CoverState={busy:boolean,setBusy:(busy:boolean)=>void}
type RepairPictures=(article:Draft,checks:Map<string,boolean>)=>void
function ArticleSteps({page,article:original,update,cover,repairPictures,snapshot}:{snapshot?:BackupSnapshot,repairPictures?:RepairPictures,page:'content'|'targets',article:Draft,update:(change:Partial<Draft>)=>void,cover:CoverState}) {
  const article=useMemo(()=>readableNotionDraft(original),[original])
  const loggedOut=useLoginHints(page==='targets')
  const rendered=useMemo(()=>renderDraftBody(article),[article.body,article.markdown])
  const info=useMemo(()=>inspectBody(rendered),[rendered])
  const selected=article.targets.filter(isTarget)
  const covers=useMemo(()=>page==='content'?(article.cover?[article.cover]:[]):coversFor(article,article.targets.filter(isTarget)),
    [page,article.cover,article.variants,article.targets])
  const coverSrc=covers[0]
  const sources=useMemo(()=>covers.length?[...info.pictures,...covers]:info.pictures,[info,covers])
  const check=useImageCheck(sources)
  const hasContent=Boolean(visibleText(article.title)&&(info.hasText||info.count))
  const coverOnly=check.failed.length>0&&check.failed.every(src=>covers.includes(src)&&!info.pictures.includes(src))
  const canSkipCover=selected.some(id=>id==='baijiahao'||!check.failed.includes(forTarget(article,id).cover??''))
  const missing=info.missingClipboard+info.missingNotion
  const canInspect=!missing&&!cover.busy&&hasContent&&!check.checking&&(!check.failed.length||coverOnly)
  const ready=canInspect&&(!coverOnly||page==='content'||canSkipCover)
  const problems=imageProblems(info.pictures,covers.find(src=>check.failed.includes(src)),check.failed)
  if(missing)problems.push('有 '+missing+' 处图片未导入，请补选原图')
  const report=<div className="image-report" aria-live="polite">
    {check.checking?'正在检查图片…':problems.length?<><ul>{problems.map(message=><li key={message}>{message}</li>)}</ul>
      {repairPictures&&(missing>0||!coverOnly)&&<button className="text-action" disabled={cover.busy}
        onClick={()=>repairPictures(original,pictureResults(info.pictures,check.failed))}>处理正文图片</button>}
      {!!check.failed.length&&<ImageRepair allowBackup failed={check.failed} retry={check.retry}/>}</>:info.count||coverSrc?'图片检查通过':''}
  </div>
  const {start,inspect,busy:saving,error,dialog}=useDistribution(article,ready&&!check.failed.length?{info,reportFailure:check.reportFailure}:undefined,false,
    {saved:snapshot?{snapshot,draft:original}:undefined})
  const plan=useMemo(()=>inspectArticle(article,article.targets.filter(isTarget),info,rendered),[article,info,rendered])
  const {body,headings,markup}=useOutlinedBody(page==='content'?rendered:'','content')
  if(page==='content')return <div className={'task-layout confirmation'+(headings.length?' with-outline':'')}>
    <section className="sheet reading">
      <article>
        <h2>{article.title||'未命名文章'}</h2><div className="meta"><span>{article.source?{wechat:'微信公众号',csdn:'CSDN',markdown:'Markdown',obsidian:'Obsidian',notion:'Notion'}[article.source.platform]+' 导入':'文章编辑器草稿'}</span><span><Photo/>{info.count} 张图片</span>{info.files>0&&<span>{info.files} 个媒体或附件</span>}</div>
        {problems.length>0&&report}
        <div key={check.attempt} className="article-body" ref={body} onClick={followArticleLink} dangerouslySetInnerHTML={markup}/>
      </article>
      <ArticleOptions previewVersion={check.attempt} onBusy={cover.setBusy} article={article} images={info.images} update={update}/>
      {!problems.length&&report}
      {!hasContent&&<p className="subline">请先补全文章标题和正文。</p>}
      <footer><a href={'#editor/'+article.id}>继续编辑</a>{ready&&<a className="action-btn" href={'#targets/'+article.id}>选择目标平台<ArrowRight/></a>}</footer>
    </section>
    {headings.length>0&&<ArticleOutline body={body} headings={headings} label="文章大纲" version={check.attempt}/>}
  </div>
  return <section className="sheet workflow"><h2>{article.title||'未命名文章'}</h2><p className="subline">勾选本次分发的目标平台。</p>
    {problems.length>0&&<a className="text-action" href={'#content/'+article.id}>返回内容确认</a>}{report}
    <div className="target-list">{platforms.map(([id,name,icon])=><div className="target" key={id}>
      <label><input type="checkbox" disabled={!isTarget(id)} checked={selected.some(target=>target===id)} onChange={e=>update({targets:e.target.checked?[...selected,id]:selected.filter(t=>t!==id)})}/><img className="brand-icon" alt="" src={'/assets/platforms/'+icon}/><strong>{name}</strong></label>{!isTarget(id)&&<span className="account-state">待接入</span>}
      {loggedOut.has(id)&&<small className="platform-login">未登录</small>}
    </div>)}</div>
    {selected.length>0&&<details className="article-options"><summary>账号与格式检查<span className="muted">{plan.blocked.length?'有 '+plan.blocked.length+' 项需要处理':plan.changes.length?'有格式转换':''}</span></summary>
      <dl className="check-list"><dt>目标账号</dt><dd>{selected.includes('obsidian')?'Obsidian 保存到本地仓库，无需登录':'使用当前浏览器的平台账号'}</dd><dt>正文图片</dt><dd>{info.count} 张{coverSrc?'，已选择封面':''}</dd></dl>
      {[...plan.blocked,...plan.changes].map(({platform,message})=><p className="subline" key={(platform||'')+message}>{platform&&targets[platform].name+' · '}{message}</p>)}
    </details>}
    {error&&<p role="alert">{error}</p>}
    {dialog}
    <footer className="target-footer"><span>已选择 {selected.length} 个平台</span>
      {!!selected.length&&<button className="text-action" disabled={saving||!canInspect} onClick={()=>inspect(article)}>分发前检查</button>}
      <button className="action-btn" disabled={saving||!ready||!selected.length} onClick={()=>start(article)}>{saving?'正在处理…':'创建分发任务'}</button></footer>
  </section>
}
function coverStatus(result:Extract<DeliveryResult,{state:'created'}>){
  switch(result.coverPlacement){
    case 'native':return '已设置文章封面'
    case 'firstImage':return '封面已作为正文首图'
  }
}
// IndexedDB returns new objects on each refresh. Tie an action notice to
// the result it describes, so a late link clears only that platform's text.
function noticeKey(result?:DeliveryResult){
  if(result?.state==='waitingEditor')return ['waiting',result.attempt,!!result.lookupOnly].join('/')
  if(result?.state==='sending')return ['sending',result.attempt,!!result.preparing].join('/')
  if(result?.state==='error')return ['error',result.failureId??result.message].join('/')
  if(result?.state==='created')return ['created',result.url,result.mediaId,result.verificationWarning,result.excerptMismatch,result.editorError].join('/')
  return result?.state
}

function failureText(message:string,notSubmitted=false){
  const tail=message.match(/^重开草稿后已确认尾部配图（([1-9]\d*)\/([1-9]\d*)），请核对草稿箱$/)
  if(tail&&Number(tail[2])>Number(tail[1]))
    return '原稿已保存 '+tail[1]+'/'+tail[2]+' 张配图，可补齐前 '+(Number(tail[2])-Number(tail[1]))+' 张，无需重发正文。'
  if(browserErrorPage(message))
    return notSubmitted?'平台网页加载失败，尚未提交，请检查网络后重试':'平台网页加载失败，请先核对草稿箱，避免重复提交'
  if(notSubmitted&&/^(?:signal timed out|timeout(?:error)?|the operation was aborted due to timeout|failed to fetch|networkerror when attempting to fetch resource\.?|load failed)$/i.test(message.trim()))
    return '准备稿件时连接中断，尚未提交，请恢复连接后重试'
  if(/^(?:signal timed out|timeout(?:error)?|the operation was aborted due to timeout)$/i.test(message.trim()))
    return '请求超时，请先核对平台草稿，避免重复提交'
  if(/^(?:failed to fetch|networkerror when attempting to fetch resource\.?|load failed)$/i.test(message.trim()))
    return '网络连接中断，请恢复连接后先核对平台草稿'
  if(/^Tabs cannot be edited right now\b/i.test(message))
    return '浏览器当时无法操作标签页。结束拖动后可重试此平台。'
  const counts=message.match(/标题和图片同时缺失（标题 (\d+\/\d+)，图片 (\d+\/\d+)）/)
  if(counts)return '读到标题 '+counts[1]+'，图片 '+counts[2]+'。请核对草稿箱。'
  return message.replace('，请检查登录状态和创作权限','').replace('，请检查登录状态和写作权限','')
    .replace('，请登录目标平台并确认账号具备写文章权限','')
}

const savedImageFailure=/图片读取失败|封面读取失败|与保存时的原图不符|请补回原图/
function TaskDetails({id,editCopy}:{id:string,editCopy:(article:Draft)=>void}){
  const [tasks,setTasks]=useState<LocalTask[]|null>(null)
  const [issuesOnly,setIssuesOnly]=useState(false)
  const task=tasks?.[0]
  const pictures=useTaskPictures(task?.article)
  const checkFiles=pictures.check
  const needsFiles=!!task&&!task.cancelledAt&&
    task.article.targets.some(id=>isTarget(id)&&task[id]?.state==='error'&&savedImageFailure.test(task[id].message))
  useEffect(()=>{if(needsFiles)void checkFiles()},[needsFiles,checkFiles])

  const [failed,setFailed]=useState(false)
  const [organizing,setOrganizing]=useState('')
  const [actionError,setActionError]=useState('')
  const [notices,setNotices]=useState<Partial<Record<Target,{key?:string,message:string}>>>({})
  const inFlight=useRef(new Set<string>())
  const [pending,setPending]=useState<ReadonlySet<string>>(new Set())
  const {selected,running,monitors,active}=useTaskActivity(id,task,pending)
  const [connection,setConnection]=useState<Awaited<ReturnType<typeof checkExtension>>|null>(null)
  const [probeAttempt,setProbeAttempt]=useState(0)
  const [readAttempt,setReadAttempt]=useState(0)
  // A writer can report an actual platform error even when the extension
  // supports that site. An older installed build is useful context only.
  const failedWriter=!!task&&!task.cancelledAt&&task.article.targets.some(id=>{
    if(!isTarget(id)||id==='51cto'||id==='obsidian')return false
    const result=task[id]
    return result?.state==='error'&&!result.notSubmitted&&!needsLogin(result.message)
  })
  const checkConnection=!!task&&!task.cancelledAt&&task.article.targets.some(id=>{
    if(!isTarget(id))return false
    const result=task[id]
    if(id==='wechat')return result?.state!=='cancelled'
    if(result?.state==='error'&&(id==='x'||id==='yuque'&&resumableYuque(result)))return true
    return extensionIssue(result)
  })
  useEffect(()=>{
    if(!checkConnection&&!failedWriter)return
    let generation=0
    async function refresh(event?:FocusEvent){
      const request=++generation
      setConnection(null)
      const status=await checkExtension(!!event)
      if(request===generation)setConnection(status)
    }
    void refresh()
    window.addEventListener('focus',refresh)
    return ()=>{generation++;window.removeEventListener('focus',refresh)}
  },[checkConnection,failedWriter,probeAttempt,id])
  async function runAction(task:LocalTask,platform:Target,work:()=>Promise<void>){
    const key=task.id+'/'+platform
    if(inFlight.current.has(key))return
    inFlight.current.add(key)
    setPending(new Set(inFlight.current))
    setActionError('')
    setNotices(current=>current[platform]?{...current,[platform]:undefined}:current)
    try{await work()}
    catch(error){
      const message=error instanceof Error?error.message:'无法更新任务记录，请核对平台草稿箱'
      setNotices(current=>({...current,[platform]:{key:noticeKey(task[platform]),message}}))
    }
    finally{
      inFlight.current.delete(key)
      setPending(new Set(inFlight.current))
    }
  }
  function resumeBatch(task:LocalTask,scope:Target[],retry=false){
    // Share image checks but release each target as soon as its receipt arrives.
    void sendUnsent(task,(platform,send)=>runAction(task,platform,async()=>{
      if(await pictures.check(true,[platform]))await send()
    }),scope,retry).catch(()=>setActionError('未能更新任务记录，请刷新后核对结果'))
  }
  function checkBatch(task:LocalTask,scope:Target[]){
    void verifyPending(task,(platform,verify)=>runAction(task,platform,async()=>{await verify()}),scope)
      .catch(()=>setActionError('部分平台未能完成核对，请查看各平台状态'))
  }
  function checkPlatform(task:LocalTask,platform:Target,openOnly=false){
    return runAction(task,platform,async()=>{await recoverDelivery(task,platform,openOnly)})
  }
  function retry(task:LocalTask,id:Target,confirmedNoDraft=false){
    return runAction(task,id,async()=>{
      if(id==='obsidian')await (await import('./obsidianVault')).selectedVault(task.article.destinations?.obsidian,true)
      const previous=task[id]
      const resume=previous?.state==='sending'?previous.preparing:previous?.state==='error'?previous.resume:undefined
      if(resume?.mode!=='verify'&&!await pictures.check(true,[id]))return
      const next={...task}
      const result=await deliver(next,id,{confirmedNoDraft})
      if(extensionIssue(result))setProbeAttempt(n=>n+1)
    })
  }
  async function cancel(id:string,scope?:{platform:Target,expected:DeliveryResult}){
    setActionError('')
    try {
      // watchTasks reads the committed record, including other platforms'
      // receipts that may arrive while cancellation is being processed.
      await cancelTask(id,scope)
    } catch(error){setActionError(error instanceof Error?error.message:'取消失败，请刷新后重试。')}
  }
  useEffect(()=>{
    let disposed=false,reading=false,dirty=false
    let cached:LocalTask|undefined
    async function refresh(){
      if(reading){dirty=true;return}
      reading=true
      try{
        const list=await readTasks(id,cached)
        if(disposed)return
        cached=list[0]
        setFailed(false)
        setTasks(list)
      }catch{if(!disposed&&!dirty)setFailed(true)}
      finally{
        reading=false
        // Reuse the immutable snapshot even if several platforms finished
        // before the first read. Only one follow-up read is ever queued.
        if(!disposed&&dirty){dirty=false;void refresh()}
      }
    }
    const stop=watchTasks(({ids})=>{if(!ids.length||ids.includes(id))void refresh()})
    void refresh()
    return ()=>{disposed=true;stop()}
  },[id,readAttempt])
  useEffect(()=>{
    const relay=taskRelay(id)
    const note=task?.article.source?.platform==='obsidian'?task.article.source.noteId:undefined
    if(!task||task.id!==id)return
    if(note){
      // Batch transient percentages and refresh the desktop after a restart.
      // Durable changes are also reported independently of this view.
      const timer=setTimeout(()=>reportDesktopProgress(task,note,running),120)
      return ()=>clearTimeout(timer)
    }
    if(!relay)return
    const rows=selected.map(platform=>{
      const state=task[platform]
      const label=relayLabel(task,platform,running[platform])
      // The original editor is where the author can replace a missing
      // picture or fix a cell. Keep the single action available for that
      // review, without counting it as a completed platform.
      const open=!task.cancelledAt&&state?.state==='created'&&!state.editorError&&
        !state.verificationWarning&&!state.excerptMismatch&&!!editorReceipt(task,platform)
      return {id:platform,label,open}
    })
    const count=rows.filter(row=>row.open&&!needsAttention(task[row.id])).length
    const processing=!task.cancelledAt&&(active||selected.some(platform=>task[platform]?.state==='sending'))
    const message=task.cancelledAt?'已取消':processing?'正在分发':count===rows.length?'已保存 '+count+' 份草稿':
      '已完成 '+count+' / '+rows.length+'，请查看任务详情'
    relay.update({message,percent:progressPercent(task,selected,running),running:processing,rows})
    relay.open=platform=>{
      if(rows.some(row=>row.id===platform&&row.open))void runAction(task,platform,()=>openSavedDraft(task,platform))
    }
    return ()=>{relay.open=undefined}
  },[id,task,selected,running,active])
  useEffect(()=>()=>taskRelay(id)?.close(),[id])
  if(!tasks)return <section className="sheet">{failed?<>无法读取本地任务记录。<button className="text-action" onClick={()=>{setFailed(false);setReadAttempt(n=>n+1)}}>重新读取</button></>:'正在读取记录…'}</section>
  if(!task)return <section className="sheet">当前浏览器中未找到这条任务记录。</section>
  const wechatOutdated=task.wechat?.state!=='cancelled'&&connection?.state==='connected'&&(task.wechat?.state==='created'?!connection.wechatEditor:task.wechat?.state==='sending'?!connection.wechatJobs:!connection.wechatPageSave)
  const excerptOutdated=(id:Target)=>connection?.state==='connected'&&!connection.articleExcerpt&&
    extensionIssue(task[id])&&articleExcerpt(id,forTarget(task.article,id).excerpt).needsUpdate
  const updateRequired=(id:Target)=>connection?.state==='connected'&&extensionIssue(task[id])&&
    (!connection.quietDelivery||!connection.platforms.includes(id)||excerptOutdated(id))
  const needsUpdate=connection?.state==='connected'&&(wechatOutdated&&selected.includes('wechat')||selected.some(updateRequired))
  const updateAvailable=connection?.state==='connected'&&olderPackage(connection.version)

  const complete=allDraftsReady(task)&&!active
  const totalProgress=progressPercent(task,selected,running)
  const available=(platform:Target)=>!running[platform]&&!pending.has(task.id+'/'+platform)
  const unsubmitted=unsentTargets(task)
  const unsent=continuableTargets(task).filter(id=>available(id)&&!updateRequired(id))
  const retries=retryableTargets(task).filter(id=>available(id)&&!updateRequired(id))
  const checkable=checkableTargets(task)
  const checks=checkable.filter(available)
  const issues=selected.filter(platform=>needsAttention(task[platform]))
  const interrupted=issues.filter(id=>{
    const result=task[id]
    return result?.state==='error'&&result.message.includes('原图读取中断')
  })
  const canFilter=!task.cancelledAt&&issues.length>0&&issues.length<task.article.targets.length
  const shown=canFilter&&issuesOnly?issues:task.article.targets
  const footer=<footer><a href="#history"><ArrowLeft/>历史记录</a>
    {checks.length>1&&<button className="text-action" onClick={()=>checkBatch(task,checks)}>核对 {checks.length} 个平台的草稿</button>}
    {retries.length>1&&retries.some(id=>!unsent.includes(id))&&<button className="action-btn" onClick={()=>resumeBatch(task,retries,true)}>重试 {retries.length} 个失败平台</button>}
    {unsent.length>1&&<button className="action-btn" onClick={()=>resumeBatch(task,unsent)}>继续分发到剩余 {unsent.length} 个平台</button>}
    {canCancelTask(task)&&<button className="text-action" onClick={()=>cancel(task.id)}>取消待发送任务</button>}
  </footer>
  return <TaskSnapshot article={task.article} footer={footer} pictures={pictures} editCopy={editCopy}><h2>{task.article.title}</h2><div className="meta"><span><Clock3/>{dateFormat.format(task.created)}</span><span>{task.article.targets.length} 个目标平台</span>
    {canFilter&&<button className="text-action task-toggle" aria-pressed={issuesOnly} onClick={()=>setIssuesOnly(value=>!value)}>{issuesOnly?'显示全部平台':'只看需处理（'+issues.length+'）'}</button>}
  </div>
    {monitors}
    {(active||complete)&&<div className="task-progress"><label htmlFor="task-progress">分发进度 <span>{totalProgress}%</span></label><progress id="task-progress" max={100} value={totalProgress}/></div>}
    {task.cancelledAt&&<p className="subline">任务已取消</p>}
    {!task.cancelledAt&&interrupted.length>1&&<p className="subline" role="status">
      {interrupted.length} 个平台未读到原图。请先检查稿件中的外链图片，或导入含原图的离线图文包。已建稿或保存待确认的平台请先核对草稿箱。
    </p>}
    <div className="delivery-list">{shown.map(id=>{
      const target=isTarget(id)?id:null
      const result=target?task[target]:undefined
      const live=target?running[target]:undefined
      const busy=pending.has(task.id+'/'+id)
      const cancelled=!!task.cancelledAt||result?.state==='cancelled'
      const cancelButton=target&&result&&selected.length>1&&unsubmitted.includes(target)
        ?<button className="cancel-target" aria-label={'取消分发到'+targets[target].name}
          onClick={()=>cancel(task.id,{platform:target,expected:result})}>取消</button>:null
      const resume=task.cancelledAt?undefined:result?.state==='sending'?result.preparing:result?.state==='error'?result.resume:undefined
      const editor=target&&result?.state==='created'?editorReceipt(task,target):undefined
      const baijiahaoUrl=id==='baijiahao'?editor?.url:undefined
      // An explicit recovery can target a different community. Prefer the
      // actual saved route over the initial destination in the frozen task.
      const subreddit=id==='reddit'?editor?.url?.match(/^https:\/\/www\.reddit\.com\/(r\/[a-z0-9_]+)\/submit\//)?.[1]:undefined
      const checkSaved=!!baijiahaoUrl&&target&&checkable.includes(target)
      const notice=target?notices[target]:undefined
      const feedback=!cancelled&&!live&&notice&&notice.key===noticeKey(result)?notice.message:''
      const message=!task.cancelledAt&&!live&&result?.state==='error'?result.message:''
      const infoqImages=id==='infoq'&&(/图片数量不符（0\/[1-9]\d*）/.test(message)||
        /^重开草稿后已确认尾部配图（[1-9]\d*\/[1-9]\d*），请核对草稿箱$/.test(message))
      const aliyunConflict=id==='aliyun'&&aliyunConflictEditor(message)
      const savedPhotoConflict=(id==='infoq'||id==='zhihu')&&/配图顺序与保存前不符|配图均?指向同一地址/.test(message)
      const checkOnly=!!aliyunConflict||savedPhotoConflict||id==='infoq'&&/编辑页已有其他内容|标题和图片同时缺失|原稿标题、代码或段落位置已变化|相邻图片顺序不符|列表项或引用段不符|与原列表或引用位置不符/.test(message)||
        (id==='douyin'||id==='x')&&/标题层级、换行、缩进或链接不符|原稿内容或图片位置有变化|原稿排版或链接有变化/.test(message)
      const repair=(id==='x'||id==='douyin')&&failureKind(message)==='unconfirmed'?'继续填写原稿':
        infoqImages?'补齐原稿配图':
        id==='infoq'&&message.includes('原稿仅有标题，正文为空')?'补回空白正文':
        id==='infoq'&&/标题数量不符|标题修复|六级标题/.test(message)?'修复原稿标题':
        id==='xiaohongshu'&&/重开后.*图片|重开后.*解码|图片位置尚未确认|图片节点|配图未就绪|可继续补齐配图|原稿配图数量或位置已变化|小红书提示图片上传失败/.test(message)?'修复原稿配图':''
      const legacyCtoUpload=id==='51cto'&&message.includes('编辑器未提供图片上传参数')
      const issue=extensionIssue(result)
      const ctoBlocked=id==='51cto'&&ctoLookupBlocked(message)
      const pendingReceipt=awaitingReceipt(result)
      const recorded=requiresDraftId(result)
      const checkDraft=id==='wechat'&&(pendingReceipt||/草稿箱|未收到分发结果|回执暂时不可用/.test(message))
      const checkCommunityDraft=ctoBlocked||(id==='51cto'||id==='tencent')&&/回执中断|未收到|草稿箱|尚未核对到完整标题和正文|请先检查已打开的草稿/.test(message)
      const loginToVerify=result?.state==='error'&&result.checkFirst&&needsLogin(message)
      const kind=target&&!loginToVerify&&uncertainSave(target,result)?'unconfirmed':failureKind(message)
      const management=kind==='unconfirmed'&&!recorded&&!task.cancelledAt&&mediaManagement(id)
      const candidate=id==='baijiahao'&&result?.state==='error'&&!recorded?result.candidateId:undefined
      const candidateUrl=baijiahaoEditor(candidate)
      const lookup=id==='baijiahao'&&!recorded&&!issue&&!cancelled&&!live&&!resume&&
        (candidate||kind==='unconfirmed'&&message.includes('未确认保存'))
      const login=kind==='login' && !issue
      const isDocument=id==='dingtalk'||id==='tencentdocs'||id==='yuque'||id==='feishu'||id==='notion'||id==='obsidian'
      const isForum=id==='googledev'||id==='microsoft'
      let status=result?.state==='created'?isDocument?'已保存':id==='stackoverflow'?'已存提问草稿':id==='reddit'?'已存帖子草稿':isForum?'已存讨论草稿':'已建稿':cancelled?'已取消':result?.state==='sending'?'待确认':login?id==='notion'?'需连接':'需登录':kind==='phone'?'需绑定手机号':kind==='denied'?'平台拒绝':kind==='unconfirmed'?'保存待确认':kind==='editor'?'编辑器未就绪':message?'需要处理':target?'未发送':'尚未接入'
      if(resume)status='待继续'
      if(recorded&&!login)status='内容待核对'
      if(id==='baijiahao'&&result?.state==='created'){
        if(busy&&checkSaved)status='正在处理'
        else if(result.verificationWarning)status='内容待核对'
      }
      if(ctoBlocked)status='草稿核对受阻'
      if(id==='toutiao'&&result?.state==='created'&&result.url?.includes('?pgc_id=LOCAL'))status='已存入本机草稿箱'
      const differences=target?contentNotices(result,target):[]
      if(differences.length)status=differences.length>1?'内容待核对':differences[0].status
      if(result?.state==='created'&&result.excerptMismatch)status='简介待核对'
      if(result?.state==='created'&&!editor)status='地址待核对'
      if(result?.state==='waitingEditor')status=result.lookupOnly?'等待核对草稿':'等待写作页恢复'
      if(issue&&!task.cancelledAt){
        if(connection?.state==='connected')status=target&&updateRequired(target)?'需更新扩展':'待继续分发'
        else status=connection?'扩展未连接':'正在检测'
      }
      const blockedWechat=id==='wechat'&&!cancelled&&(!connection||connection.state!=='connected'||wechatOutdated)
      if(blockedWechat&&result?.state!=='created')status=!connection?'正在检测':wechatOutdated?'需更新扩展':'扩展未连接'
      return <div className="delivery-row" key={id}>
        <div className="delivery-platform"><Icon id={id}/><strong>{platforms.find(p=>p[0]===id)?.[1]||id}</strong></div>
        <span className="delivery-status">{live?live.percent+'%':status}</span>
        {live?<div className="delivery-actions"><span className="delivery-stage">{live.label}</span>{cancelButton}</div>:result?.state==='created'?target?<div className="delivery-actions">
          {id==='yuque'&&editor&&!result.cataloged&&<button disabled={busy} onClick={()=>runAction(task,'yuque',async()=>{
            setOrganizing(task.id)
            try{
              const reply=await sendExtensionMessage({type:'addYuqueEntry',platform:'yuque',taskId:task.id,url:result.url,destination:task.article.destinations?.yuque},'请重新加载扩展后再试',
                {timeoutMs:120000,timeoutMessage:'未收到归档确认，请先核对语雀目录'})
              if(reply.cataloged!==true)throw Error('语雀未确认目录位置')
              await saveTaskResult({...task,yuque:{...result,cataloged:true}},'yuque',result)
            }finally{setOrganizing('')}
          })}>{organizing===task.id?'正在归档…':'加入目录'}</button>}
          {result.excerptMismatch&&<button disabled={busy} onClick={()=>runAction(task,target,async()=>{
            const checked={...result,excerptMismatch:false}
            const applied=await saveTaskResult({...task,[target]:checked},target,result)
            if(applied&&target!=='wechat'){
              // Local review remains valid even when an older extension is offline.
              void sendExtensionMessage({type:'reviewExcerpt',taskId:task.id,platform:target},'扩展未连接',
                {timeoutMs:2000,timeoutMessage:'扩展未响应'}).then(reply=>{
                  if(!('ok' in reply)||reply.ok!==true)throw Error('扩展未确认简介核对记录')
                }).catch(()=>{
                  setNotices(current=>({...current,[target]:{key:noticeKey(checked),
                    message:'已在本机核对。未能通知扩展，请检查已打开的编辑页。'}}))
                })
            }
          })}>已核对简介</button>}
          {checkSaved&&<button disabled={busy} onClick={()=>checkPlatform(task,target)}>核对保存</button>}
          {target==='obsidian'&&editor?.url
            ?<a className="action-btn" href={editor.url}>打开笔记</a>
            :target==='baijiahao'&&baijiahaoUrl
            ?<a className="action-btn" href={baijiahaoUrl} target="_blank" rel="noreferrer"
              onClick={()=>{if(result.verificationWarning&&!busy)window.setTimeout(()=>void checkPlatform(task,target,true),800)}}>打开草稿</a>
            :<button className="action-btn" disabled={busy} onClick={()=>runAction(task,target,()=>openSavedDraft(task,target))}>{busy&&organizing!==task.id?'正在打开…':!editor?'核对并打开':isDocument?'打开文档':id==='stackoverflow'?'打开提问草稿':id==='reddit'?'打开帖子草稿':isForum?'打开讨论草稿':'打开草稿编辑页'}</button>}
        </div>:null
        :result?.state==='waitingEditor'?<div className="delivery-actions"><a className="action-btn" href={result.lookupOnly?'https://blog.51cto.com/creative-center/draft':'https://blog.51cto.com/blogger/publish'} target="_blank" rel="noreferrer">前往验证</a><button disabled={busy} onClick={()=>runAction(task,'51cto',()=>stopWaitingCto(task))}>停止等待</button></div>
        :cancelled?null:blockedWechat?<div className="delivery-actions">{cancelButton}</div>:target&&resume?<div className="delivery-actions"><button disabled={busy} onClick={()=>retry(task,target)}>{resume.mode==='verify'?'继续核对':resume.mode==='repair'?'继续修复':'继续分发'}</button>{cancelButton}</div>
        :target&&result?.state==='sending'&&!task.cancelledAt?<div className="delivery-actions"><button disabled={busy} onClick={()=>checkPlatform(task,target)}>核对结果</button></div>
        :target&&!task.cancelledAt&&result?.state!=='sending'?<div className="delivery-actions">
          {aliyunConflict?<a className="action-btn" href={aliyunConflict} target="_blank" rel="noreferrer">打开原稿核对</a>:
            !recorded&&!candidate&&(repair||checkDraft||checkCommunityDraft||kind==='unconfirmed')&&<button disabled={busy} onClick={()=>checkPlatform(task,target)}>{ctoBlocked?'恢复后核对草稿':'核对分发结果'}</button>}
          {id==='zhihu'&&kind==='denied'&&<button disabled={busy} onClick={()=>checkPlatform(task,target)}>核对账号状态</button>}
          {(id==='tencentdocs'||id==='dingtalk')&&!login&&!recorded&&kind==='unconfirmed'&&connection?.state==='connected'&&
            <FindDriveDocument key={task.id+id} busy={busy} platform={id} title={forTarget(task.article,id).title}/>}
          {id==='reddit'&&recorded&&!login&&connection?.state==='connected'&&
            <RedditRecovery busy={busy} previous={task.article.destinations?.reddit?.id} save={redditCommunity=>runAction(task,'reddit',async()=>{
              await deliver({...task},'reddit',{mode:'repair',resumeReddit:true,redditCommunity})
            })}/>}
          {id==='yuque'&&resumableYuque(result)&&!login&&
            connection?.state==='connected'&&connection.yuqueResume&&<button disabled={busy} onClick={()=>runAction(task,'yuque',async()=>{
              if(await pictures.check(true,['yuque']))await deliver({...task},'yuque',{mode:'repair',resumeYuque:true})
            })}>续传到原文档</button>}
          {login&&target==='notion'&&<button className="action-btn" onClick={()=>runAction(task,target,connectNotion)}>连接 Notion</button>}
          {login&&target!=='notion'&&<a className="action-btn" href={target==='feishu'&&task.article.destinations?.feishu?.id==='personal-drive'?'https://my.feishu.cn/drive/home/':targets[target].login} target="_blank" rel="noreferrer">登录{targets[target].name}</a>}
          {candidateUrl&&!busy&&!login&&!issue&&<a className="action-btn" href={candidateUrl} target="_blank" rel="noreferrer"
            onClick={()=>void runAction(task,'baijiahao',async()=>{await recoverDelivery(task,'baijiahao',false,candidate,true)})}>打开并核对</a>}
          {recorded||candidate||loginToVerify?<button disabled={busy} onClick={()=>checkPlatform(task,target)}>{login?target==='notion'?'连接后核对':'登录后核对':'核对原稿'}</button>
          :checkOnly||isDocument&&kind==='unconfirmed'?null:repair?<button disabled={busy} onClick={()=>runAction(task,target,async()=>{
            if(!await pictures.check(true,[target]))return
            const extension=await checkExtension()
            if(extension.state!=='connected'||!extension.socialRepair)throw new Error('请重新加载最新版 LinkGo 扩展后修复原稿')
            await deliver({...task},target,infoqImages?{mode:'repair',imagesOnly:true}:{mode:'repair'})
          })}>{repair}</button>:!ctoBlocked&&<button disabled={busy||updateRequired(target)} onClick={()=>retry(task,target,checkDraft||checkCommunityDraft||kind==='unconfirmed')}>{checkDraft||checkCommunityDraft||kind==='unconfirmed'?'已确认无草稿，再试一次':login?target==='notion'?'连接后继续':'登录后继续':kind==='phone'?'绑定后继续':result?'重试此平台':'开始分发'}</button>}
          {cancelButton}
        </div>:null}
        {result?.state==='waitingEditor'&&!live&&<p className="delivery-error">{result.lookupOnly?'验证通过后只核对已有草稿。':'51CTO 暂时限制访问。验证通过后会自动继续保存草稿。'}</p>}
        {target&&!cancelled&&!live&&result?.state==='created'&&(differences.length>0||result.contentReviewed)&&
          <DeliveryCorrection task={task} id={target} busy={busy} onReview={()=>runAction(task,target,async()=>{
            const next={...result}
            if(result.contentReviewed)delete next.contentReviewed
            else next.contentReviewed=true
            if(!await saveTaskResult({...task,[target]:next},target,result))throw Error('保存状态已变化，请重新核对该平台')
          })}/>}
        {target&&result?.state==='created'&&result.excerptMismatch&&
          <ExcerptWarning key={task.id} value={articleExcerpt(target,forTarget(task.article,target).excerpt).value}/>}
        {id!=='baijiahao'&&result?.state==='created'&&result.coverPlacement&&<p className="delivery-error">{id==='obsidian'?'封面路径已写入笔记属性':id==='reddit'||id==='stackoverflow'?'封面位置已标出，请在草稿中核对配图':coverStatus(result)}</p>}
        {(id==='dingtalk'||id==='tencentdocs'||id==='yuque'||id==='feishu'||id==='notion'||id==='obsidian'||id==='microsoft'||id==='reddit')&&(subreddit||task.article.destinations?.[id])&&<p className="delivery-error">{subreddit||task.article.destinations?.[id]?.label}{id==='yuque'&&result?.state==='created'&&!result.cataloged?' · 已存入全部文档':''}</p>}
        {feedback&&<p className="delivery-error" role="status">{feedback}</p>}
        {id==='x'&&!busy&&connection?.state==='connected'&&connection.xBlankDraft&&/^X (?:未进入长文编辑器|未找到长文创建入口|长文编辑器未就绪)$/.test(message)&&
          <div className="delivery-error lookup-help">
            <span>已在 X 新建空白长文时，可直接填写这篇草稿。</span>
            <BlankArticle key={task.id} busy={busy} fill={xBlankId=>runAction(task,'x',async()=>{
              if(await pictures.check(true,['x']))await deliver({...task},'x',{mode:'send',xBlankId})
            })}/>
          </div>}
        {checkSaved&&!busy&&!live&&!feedback&&result?.state==='created'&&
          /代码块|格式与原稿|配图数量或位置/.test(result.verificationWarning??'')&&
          <p className="delivery-error" role="status">{result.verificationWarning}</p>}
        {lookup&&<div className="delivery-error lookup-help">
          <span>{message.replace(/^百家号未确认保存。指定草稿未通过核对。/,'').replace('可打开原草稿后再核对','').replace(/。$/,'')}</span>
          <DraftLookup key={task.id+':'+(candidate??'')} busy={busy} previous={candidate} check={value=>runAction(task,'baijiahao',async()=>{
            await recoverDelivery(task,'baijiahao',false,value)
          })}/>
        </div>}
        {!lookup&&!feedback&&message&&!blockedWechat&&!issue&&!login&&<p className="delivery-error">
          {pictures.rechecked&&message.includes('请补回原图')&&result?.state==='error'&&result.notSubmitted?
            '本地图片已通过复查，可重试此平台。':
            id==='infoq'&&message.includes('编辑页已有其他内容')?'InfoQ 草稿中已有内容，请先核对分发结果，确认还需要补哪些图片。':
            legacyCtoUpload?'上次分发使用了旧版图片上传方式。请重新加载最新版 LinkGo 扩展，再继续分发。':failureText(message,result?.state==='error'&&result.notSubmitted)}
          {legacyCtoUpload&&<> · <a href={extensionDownload} download>下载更新</a></>}
          {id==='infoq'&&kind==='unconfirmed'&&!task.cancelledAt&&<> · <a href="https://xie.infoq.cn/draftbox" target="_blank" rel="noreferrer">打开 InfoQ 草稿箱</a></>}
          {management&&<> · <a href={management} target="_blank" rel="noreferrer">打开内容管理</a></>}
        </p>}
        {target&&result?.state==='created'&&result.editorError&&<p className="delivery-error">{result.editorError}{needsLogin(result.editorError)&&<> · <a href={target==='feishu'&&task.article.destinations?.feishu?.id==='personal-drive'?'https://my.feishu.cn/drive/home/':targets[target].login} target="_blank" rel="noreferrer">登录{targets[target].name}</a></>}{result.editorError.includes('版本')&&<> · <a href={extensionDownload} download>下载扩展</a></>}</p>}
      </div>
    })}</div>
    {checkConnection&&connection?.state==='wrongPage'&&<p className="extension-help">请在启用扩展的浏览器中，以独立标签页打开 localhost:5176 或 127.0.0.1:5176 的文章编辑器。</p>}
    {checkConnection&&connection?.state==='unreachable'&&<p className="extension-help">文章编辑器暂未收到扩展响应。请确认扩展已在当前浏览器启用，刷新文章编辑器后重试。 <button className="text-action" onClick={()=>setProbeAttempt(n=>n+1)}>重新检测</button></p>}
    {checkConnection&&needsUpdate&&<p className="extension-help">
      {updateAvailable&&<>当前扩展 {connection.version}，可更新至 {extensionRelease}。</>}
      {!connection.quietDelivery?'请加载最新版 LinkGo 扩展以使用后台并行分发。':wechatOutdated&&task.article.targets.includes('wechat')?'请在扩展管理页加载最新版 LinkGo 扩展，再刷新文章编辑器。':selected.some(excerptOutdated)?'请更新扩展后继续同步文章简介。':'已连接的扩展尚未支持标注的平台。'}<a href={extensionDownload} download>下载更新</a>
    </p>}
    {failedWriter&&updateAvailable&&!needsUpdate&&!active&&<p className="extension-help">
      当前扩展 {connection.version}，可更新至 {extensionRelease}。更新后请先核对原稿。
      <a href={extensionDownload} download>下载更新</a>
    </p>}
    {actionError&&<p role="alert">{actionError}</p>}
    {!task.cancelledAt&&<DeliveryDiagnostics key={task.id} task={task} issues={issues} connection={connection}/>}
  </TaskSnapshot>
}
export function Workflow({view,articleKey,drafts,update,cover,editCopy,repairPictures,snapshot}:{snapshot?:BackupSnapshot,articleKey?:string,repairPictures?:RepairPictures,view:Route,drafts:Draft[],update:(id:string,change:Partial<Draft>)=>void,cover:CoverState,editCopy:(article:Draft)=>void}){
  const {page,id}=view
  const article=drafts.find(d=>d.id===id)
  const back=page==='task'?'history':page==='targets'?'content/'+id:'library'
  const wide = page==='task'||page==='content'
  return <main className={wide?'wide-main':undefined}><div className="workspace-head">
    {['content','targets','task'].includes(page)&&<a className="back-link" href={'#'+back} aria-label="返回上一级"><ArrowLeft/></a>}
    <h1>{titles[page]}</h1>
  </div>
    {/* A conflict renames the local copy in place. Only a real article
        switch should discard the open fields and the pending cover upload. */}
    {(page==='content'||page==='targets')&&(article?<ArticleSteps key={articleKey??article.id} snapshot={snapshot} article={article} page={page} repairPictures={repairPictures} cover={cover} update={change=>update(article.id,change)}/>:<section className="sheet">当前浏览器中未找到这篇草稿。</section>)}
    {page==='task'&&<TaskDetails key={id} id={id??''} editCopy={editCopy}/>}
  </main>
}
