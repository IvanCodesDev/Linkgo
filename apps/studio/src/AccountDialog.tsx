import {useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {RefreshCw,X} from 'lucide-react'
import {connectNotion} from './documentAccess'
import {platforms} from './data'
import {targets,isTarget} from './deliveryTargets'
import {readOpenAccounts,scanAccounts,type AccountResult} from './accountChecks'
import type {Target} from './tasks'
import './accounts.css'

const online=platforms.flatMap(([id,name,icon])=>id!=='obsidian'&&isTarget(id)?[{id,name,icon}]:[])
const labels={in:'已登录',out:'未登录',expired:'登录已过期',unknown:'无法确认'}
const filters={all:'全部',login:'需登录',unknown:'无法确认'}
type Filter=keyof typeof filters
const needsLogin=(s?:AccountResult['status'])=>s==='out'||s==='expired'
const personal='https://my.feishu.cn/drive/home/'
const home:Partial<Record<Target,string>>={csdn:'https://www.csdn.net/',tencent:'https://cloud.tencent.com/developer',
  zhihu:'https://www.zhihu.com/',weibo:'https://weibo.com/',
  infoq:'https://xie.infoq.cn/draftbox',bilibili:'https://member.bilibili.com/platform/home',
  netease:'https://mp.163.com/subscribe_v4/index.html',yuque:'https://www.yuque.com/dashboard'}

export function AccountDialog({close,scope}:{close:()=>void,scope?:readonly string[]}){
  const rows=useMemo(()=>scope?online.filter(row=>scope.includes(row.id)):online,[scope])
  const all=useMemo(()=>rows.map(row=>row.id),[rows])
  const dialog=useRef<HTMLDialogElement>(null)
  const active=useRef<AbortController|null>(null)
  const revisit=useRef(new Set<Target>())
  const [results,setResults]=useState<Partial<Record<Target,AccountResult>>>({})
  const latest=useRef(results)
  useEffect(()=>{latest.current=results},[results])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(true)
  const [reviewing,setReviewing]=useState<Target[]>([])
  const [filter,setFilter]=useState<Filter>('all')
  const [time,setTime]=useState('')
  const scan=useCallback(async(ids:Target[],mode:'quick'|'return'|'review'='quick')=>{
    active.current?.abort()
    const request=new AbortController()
    active.current=request
    setBusy(true)
    setReviewing(mode==='review'?ids:[])
    setError('')
    setResults(previous=>{
      const next={...previous}
      for(const id of ids)delete next[id]
      return next
    })
    try{
      await scanAccounts(ids,request.signal,(id,result)=>setResults(previous=>({...previous,[id]:result})),mode)
      if(!request.signal.aborted)setTime(new Date().toLocaleTimeString('zh-CN',{hour12:false}))
    }catch(e){
      if(!request.signal.aborted)setError(e instanceof Error?e.message:'无法连接扩展')
    }finally{
      if(!request.signal.aborted){active.current=null;setBusy(false);setReviewing([])}
    }
  },[])
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    void scan(all)
    return ()=>{active.current?.abort();el.close()}
  },[scan,all])
  useEffect(()=>{
    const pending=revisit.current
    let timer:ReturnType<typeof setTimeout>|undefined
    let left=false
    let background:AbortController|undefined
    function refresh(){
      clearTimeout(timer)
      if(document.hidden){left=true;background?.abort();return}
      if(!pending.size&&!left)return
      // Both focus and visibilitychange fire when returning from sign-in.
      // Don't consume the request while the original scan is still running.
      timer=setTimeout(()=>{
        if(document.hidden)return
        if(active.current){refresh();return}
        left=false
        const ids=[...pending]
        pending.clear()
        if(ids.length){void scan(ids,'return');return}
        const unresolved=all.filter(id=>latest.current[id]&&latest.current[id]?.status!=='in'&&
          (id!=='feishu'||latest.current[id]?.personal))
        if(!unresolved.length)return
        const request=new AbortController()
        background=request
        const snapshot=latest.current
        void readOpenAccounts(unresolved,request.signal).then(updates=>{
          if(!request.signal.aborted&&!active.current&&latest.current===snapshot&&Object.keys(updates).length){
            // A tab left over from yesterday may still show a profile. If the
            // service had indicated logout, confirm the change with it first.
            const confirm:Target[]=[]
            for(const id of unresolved){
              if(!needsLogin(snapshot[id]?.status))continue
              if(updates[id]?.status==='in')confirm.push(id)
              delete updates[id]
            }
            setResults(previous=>({...previous,...updates}))
            setTime(new Date().toLocaleTimeString('zh-CN',{hour12:false}))
            if(confirm.length)void scan(confirm,'return')
          }
        }).catch(()=>{})
      },250)
    }
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      clearTimeout(timer)
      background?.abort()
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[scan,all])
  const groups={all:rows,login:rows.filter(r=>needsLogin(results[r.id]?.status)),
    unknown:rows.filter(r=>results[r.id]?.status==='unknown'||(!results[r.id]&&reviewing.includes(r.id)))}
  const pendingReview=groups.unknown.filter(row=>results[row.id]?.reviewable).map(row=>row.id)
  const done=Object.keys(results).length
  return <dialog ref={dialog} className="studio-options account-dialog" aria-labelledby="account-heading" onCancel={close}>
    <div className="modal-head"><h2 id="account-heading">{scope?'已选平台账号':'账号状态'}</h2>
      <button aria-label="关闭账号状态" onClick={close}><X/></button></div>
    {error?<div role="alert" className="account-error"><p>{error}</p>
      <a href="/downloads/linkgo-extension.zip" download>下载新版扩展</a></div>:<>
      <div className="account-filters" role="group" aria-label="筛选账号">
        {(Object.keys(filters) as Filter[]).map(key=><button key={key} aria-pressed={filter===key}
          onClick={()=>setFilter(key)}>{filters[key]} {groups[key].length}</button>)}
      </div>
      <div className="account-list" aria-busy={busy}>
        {groups[filter].map(({id,name,icon})=>{
          const result=results[id],state=result?.status
          const verify=id==='csdn'&&result?.verification
          const login=needsLogin(state)||id==='csdn'&&state==='unknown'&&!verify
          const href=result?.personal?personal:login&&id!=='huaweidev'?targets[id].login:home[id]??targets[id].editor
          return <div className="account-row" key={id}>
            <img src={'/assets/platforms/'+icon} alt="" width="18" height="18"/>
            <span>{name}</span>
            <span className="account-state" data-state={state}>{result?.detail??(state?labels[state]:'检测中')}</span>
            <div>{id==='notion'&&state&&!busy?<button onClick={()=>{revisit.current.add(id);void connectNotion().catch(e=>setError(e.message))}}>{state==='in'?'管理连接':'去连接'}</button>:state&&state!=='in'&&!busy&&<a href={href} target="_blank" rel="noopener"
              onClick={()=>revisit.current.add(id)} aria-label={(verify?'验证':login?'登录':'打开')+name}>
              {verify?'去验证':login?'去登录':'打开平台'}</a>}</div>
          </div>
        })}
        {!groups[filter].length&&<p>{busy?'正在检测…':filter==='login'?'没有明确需要登录的账号':'没有待确认的账号'}</p>}
      </div>
      {!busy&&groups.unknown.length>0&&<p className="account-tip">{pendingReview.length
        ?'后台复查会临时打开未确认平台的标签页，检查后自动关闭。'
        :'可打开平台并保留标签页，返回后会自动复查。'}</p>}
    </>}
    <div className="account-foot">
      <span role="status">{reviewing.length?'后台复查 '+reviewing.filter(id=>results[id]).length+' / '+reviewing.length:
        busy?'已检测 '+done+' / '+all.length:error?'':time+' · 已登录 '+rows.filter(r=>results[r.id]?.status==='in').length+' 个'}</span>
      {!busy&&!error&&pendingReview.length>0&&<button className="account-review" onClick={()=>void scan(pendingReview,'review')}>后台复查（{pendingReview.length}）</button>}
      <button className="action-btn" disabled={busy} onClick={()=>{revisit.current.clear();void scan(all)}}><RefreshCw/>重新检测</button>
    </div>
  </dialog>
}
