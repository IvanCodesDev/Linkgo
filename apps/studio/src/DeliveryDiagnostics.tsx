import {useState} from 'react'
import {isTarget,targets} from './deliveryTargets'
import {extensionRelease} from './extensionRelease'
import {confirmedDraft,contentDifferences,failureLabels,historyAction,requiresDraftId,summarizeFailure,type DeliveryResult,type LocalTask,type Target} from './tasks'

type Connection={state:'connected'|'unreachable'|'wrongPage',version?:string}|null
function environment(connection:Connection,localOnly:boolean){
  const ua=window.navigator.userAgent
  const browser=/(Edg|Firefox)\/(\d{1,3})\b/.exec(ua)??/(Chrome|Version)\/(\d{1,3})\b/.exec(ua)
  const client=browser?(browser[1]==='Edg'?'Edge':browser[1]==='Version'?'Safari':browser[1])+' '+browser[2]:'未知浏览器'
  const version=connection?.version
  const ext=localOnly?'无需扩展':!connection?'未检测':connection.state==='wrongPage'?'页面不支持':
    connection.state==='unreachable'?'无响应':version&&/^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(version)?version:'已连接，版本未知'
  const entry=window.location.protocol==='chrome-extension:'?'内置编辑器':'网页编辑器'
  return 'LinkGo '+extensionRelease+' · '+client+' · 扩展 '+ext+' · '+entry
}

// A document can contain every picture yet put one in the wrong place.
// Only forum placeholders actually need another copy of the image.
export function contentNotices(result:DeliveryResult|undefined,platform:Target){
  if(result?.state!=='created'||result.contentReviewed)return []
  return contentDifferences(result,platform).map(field=>{
    if(field==='配图'){
      if(result.integrity?.imagePositions==='changed')return {status:'配图待核对',summary:'配图位置有变化'}
      return {status:'配图待补',summary:'配图待补'}
    }
    return {status:field+'待核对',summary:field+'有差异'}
  })
}

// Construct from a closed vocabulary. Neither raw platform messages nor
// progress labels, IDs, user-agent strings or article fields leave this view.
function issueLine(platform:Target,result:DeliveryResult){
  const line=[targets[platform].name]
  if(result.state==='waitingEditor')line.push('等待写作页')
  if(result.state==='created'){
    if(result.editorError)line.push('打开编辑页失败')
    if(result.excerptMismatch)line.push('简介待核对')
    if(result.verificationWarning)line.push('内容待核对')
    for(const notice of contentNotices(result,platform))line.push(notice.summary)
  }
  if(result.state==='error'){
    line.push(...failureLabels(summarizeFailure(result)))
    const pct=result.stalled?.percent
    if(typeof pct==='number'&&Number.isInteger(pct)&&pct>=0&&pct<=100)line.push('中断于 '+pct+'%')
    if(requiresDraftId(result))line.push('已记录草稿编号')
    else if(result.notSubmitted)line.push('未提交')
    const next=historyAction(platform,result)
    if(next==='verify')line.push('待核对')
    if(next==='resume')line.push('待继续')
  }
  return line.join(' · ')
}

export function DeliveryDiagnostics({task,issues,connection}:{task:LocalTask,issues:Target[],connection:Connection}){
  const [feedback,setFeedback]=useState<{report:string,ok:boolean}>()
  const recovered=task.article.targets.filter(isTarget).flatMap(id=>{
    if(!confirmedDraft(task[id]))return []
    const labels=failureLabels(task.lastProblem?.[id])
    return labels.length?[{id,line:[targets[id].name,'已恢复',...labels].join(' · ')}]:[]
  })
  if(!issues.length&&!recovered.length)return null
  const localOnly=issues.every(id=>id==='obsidian')&&recovered.every(item=>item.id==='obsidian')
  const report=[environment(connection,localOnly),
    ...issues.map(id=>issueLine(id,task[id]!)),...recovered.map(item=>item.line)].join('\n')
  async function copy(){
    try{
      await navigator.clipboard.writeText(report)
      setFeedback({report,ok:true})
    }catch{setFeedback({report,ok:false})}
  }
  return <details className="delivery-diagnostics">
    <summary>分发诊断</summary>
    <pre>{report}</pre>
    <div><button type="button" className="text-action" onClick={copy}>复制诊断信息</button>
      <span role="status">{feedback?.report===report?(feedback.ok?'已复制':'请手动选中上方信息复制'):'仅复制以上内容，不会自动发送'}</span></div>
  </details>
}
