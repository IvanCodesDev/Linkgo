import {sendExtensionMessage,type Reply} from './extensionClient'
import type {Target} from './tasks'

const reasons={blocked:'平台拦截',verification:'需安全验证',timeout:'加载超时',redirect:'跳转待确认',unrecognized:'未识别账号',conflict:'状态不一致',busy:'复查繁忙'}
export type AccountResult={status:NonNullable<Reply['status']>,personal?:boolean,reviewable?:boolean,detail?:string,verification?:boolean,blocked?:boolean,deferred?:boolean}
const unknown:AccountResult={status:'unknown'}
const deferred=(id:Target):AccountResult=>({...unknown,personal:id==='feishu',reviewable:true,deferred:true,detail:'返回后复查'})
function status(value:unknown):AccountResult['status']{
  return value==='in'||value==='out'||value==='expired'?value:'unknown'
}
const provisionalGuest=(id:Target,state:AccountResult['status'])=>
  state==='out'&&['douyin','x','csdn','wechat','aliyun','xiaohongshu'].includes(id)

export async function readOpenAccounts(platforms:Target[],signal:AbortSignal){
  const reply=await sendExtensionMessage({type:'openAccountStates',platforms},'扩展未响应',
    {signal,timeoutMs:3500,timeoutMessage:'检测超时'}) as {states?:Partial<Record<Target,unknown>>}
  const updates:Partial<Record<Target,AccountResult>>={}
  for(const id of platforms){
    const state=status(reply.states?.[id])
    // The same public shell can reappear briefly on an already open tab.
    if(state!=='unknown'&&!provisionalGuest(id,state))updates[id]={status:state,personal:id==='feishu'}
  }
  return updates
}

async function checkOne(platform:Target,signal:AbortSignal):Promise<AccountResult>{
  try{
    // Prefer the configured document connection. A deployment without
    // OAuth uses the personal drive in the browser, just like distribution.
    if(platform==='feishu'&&globalThis.location?.protocol!=='chrome-extension:'){
      const response=await fetch('/_linkgo/feishu/status',{method:'POST',headers:{'X-LinkGo-Document':'feishu'},
        signal:AbortSignal.any([signal,AbortSignal.timeout(4000)]),redirect:'error',cache:'no-store'})
      if(response.ok)return {status:status((await response.json()).status)}
      if(response.status!==503)return unknown
    }
    const reply=await sendExtensionMessage({type:'accountStatus',platform},'扩展未响应',
      {signal,timeoutMs:platform==='51cto'||platform==='tencent'?10500:8000,timeoutMessage:'检测超时'})
    if(platform==='notion'&&reply.status&&reply.status!=='unknown')return {status:reply.status,detail:reply.status==='in'?'已连接':'未连接'}
    if(platform==='csdn'&&reply.reason==='verification')return {status:'unknown',verification:true,detail:reasons.verification}
    if(reply.status==='unknown'&&(reply.reason==='blocked'||reply.reason==='conflict'||reply.reason==='timeout'))
      return {...unknown,detail:reasons[reply.reason],blocked:reply.reason==='blocked',personal:platform==='feishu'}
    return {status:status(reply.status),personal:platform==='feishu'}
  }catch{return unknown}
}

function pause(ms:number,signal:AbortSignal){
  return new Promise<void>(resolve=>{
    const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve()}
    const timer=setTimeout(finish,ms)
    signal.addEventListener('abort',finish,{once:true})
  })
}

async function reviewOne(id:Target,signal:AbortSignal,manual=false):Promise<AccountResult>{
  const result:AccountResult={status:'unknown',reviewable:true,personal:id==='feishu'}
  try{
    const inspect=()=>sendExtensionMessage({type:'reviewAccount',platform:id},'扩展未响应',
      {signal,timeoutMs:21000,timeoutMessage:'检测超时'})
    let reply=await inspect()
    // Closing the dialog cancels its UI listeners, but two already-open
    // dashboards may still be finishing in the worker. Wait for a slot
    // without opening extra tabs or repeating any completed profile read.
    const until=performance.now()+16000
    for(let wait=350;reply.reason==='busy'&&performance.now()<until;wait=Math.min(1800,wait*2)){
      if(signal.aborted)return result
      if(!manual&&document.hidden)return deferred(id)
      await pause(wait,signal)
      if(signal.aborted)return result
      if(!manual&&document.hidden)return deferred(id)
      reply=await inspect()
    }
    // The personal drive may load before its account menu mounts.
    if(manual&&id==='feishu'&&reply.status==='unknown'&&reply.reason==='unrecognized'&&!signal.aborted){
      await pause(850,signal)
      if(signal.aborted)return result
      reply=await inspect()
    }
    result.status=status(reply.status)
    if(result.status==='unknown'&&reply.reason&&Object.hasOwn(reasons,reply.reason)){
      result.detail=reasons[reply.reason as keyof typeof reasons]
      if(reply.reason==='blocked'||reply.reason==='verification')result.reviewable=false
      if(reply.reason==='verification')result.verification=true
    }
  }catch{result.detail='检测超时'}
  return result
}

export async function scanAccounts(ids:Target[],signal:AbortSignal,update:(id:Target,result:AccountResult)=>void,
  mode:'quick'|'dialog'|'return'|'review'|'resume'='quick',onReview?:(id:Target)=>void){
  const message='未连接 LinkGo 扩展，请检查扩展是否已启用'
  const caps=await sendExtensionMessage({type:'capabilities'},message,{signal,timeoutMs:4500,timeoutMessage:message})
  if(!Array.isArray(caps.accountPlatforms))throw Error('当前扩展不支持账号检测，请更新后重新加载')
  const supported=new Set(caps.accountPlatforms)
  const reviewable=new Set(Array.isArray(caps.reviewPlatforms)?caps.reviewPlatforms:[])
  const queue=[...new Set(ids)]
  const live=new Set<Promise<AccountResult>>()
  const followups:Promise<void>[]=[]
  // Keep the four quick checks moving even when both background tabs are
  // busy. Use the extension's allowlist, not the markup of a public page.
  async function followUp(id:Target){
    while(live.size>=2)await Promise.race(live)
    if(signal.aborted)return
    if(document.hidden){update(id,deferred(id));return}
    onReview?.(id)
    const review=reviewOne(id,signal)
    live.add(review)
    try{
      const result=await review
      if(!signal.aborted)update(id,result)
    }finally{live.delete(review)}
  }
  async function worker(){
    while(!signal.aborted){
      const id=queue.shift()
      if(!id)return
      if(mode==='review'||mode==='resume'){
        // A manual background review was explicitly requested. Only
        // automatic checks are deferred when the dialog is no longer visible.
        const result=!reviewable.has(id)?unknown:mode==='resume'&&document.hidden?deferred(id):await reviewOne(id,signal,mode==='review')
        if(!signal.aborted)update(id,result)
        continue
      }
      let result=supported.has(id)?await checkOne(id,signal):unknown
      // A login redirect can complete before the site hydrates its user menu.
      // Retry just the visited platform, never the entire list or a draft.
      if(mode==='return'&&supported.has(id)){
        for(const ms of [850,1800]){
          if(signal.aborted||result.status==='in'||result.verification||result.blocked)break
          await pause(ms,signal)
          if(signal.aborted)return
          result=await checkOne(id,signal)
        }
      }
      if(signal.aborted)return
      // These sites can serve a guest shell to the extension while their
      // first-party dashboard is signed in. Only recheck in the open dialog.
      const guest=provisionalGuest(id,result.status)
      const canReview=(guest||result.status==='unknown')&&supported.has(id)&&reviewable.has(id)&&
        !result.verification&&!result.blocked&&(id!=='feishu'||result.personal===true)
      if((mode==='dialog'||mode==='return')&&canReview)followups.push(followUp(id))
      // Passive hints cannot open dashboards. A public landing page alone
      // is not evidence that this author needs to log in again.
      else update(id,{...(guest&&canReview?unknown:result),reviewable:canReview})
    }
  }
  await Promise.all(Array.from({length:Math.min(mode==='review'||mode==='resume'?2:4,queue.length)},worker))
  await Promise.all(followups)
}
