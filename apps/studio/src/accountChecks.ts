import {sendExtensionMessage,type Reply} from './extensionClient'
import type {Target} from './tasks'

const reasons={blocked:'平台拦截',verification:'需安全验证',timeout:'加载超时',redirect:'跳转待确认',unrecognized:'未识别账号',conflict:'状态不一致'}
export type AccountResult={status:NonNullable<Reply['status']>,personal?:boolean,reviewable?:boolean,detail?:string,verification?:boolean}
const unknown:AccountResult={status:'unknown'}
function status(value:unknown):AccountResult['status']{
  return value==='in'||value==='out'||value==='expired'?value:'unknown'
}

export async function readOpenAccounts(platforms:Target[],signal:AbortSignal){
  const reply=await sendExtensionMessage({type:'openAccountStates',platforms},'扩展未响应',
    {signal,timeoutMs:3500,timeoutMessage:'检测超时'}) as {states?:Partial<Record<Target,unknown>>}
  const updates:Partial<Record<Target,AccountResult>>={}
  for(const id of platforms){
    const state=status(reply.states?.[id])
    if(state!=='unknown')updates[id]={status:state,personal:id==='feishu'}
  }
  return updates
}

async function checkOne(platform:Target,signal:AbortSignal):Promise<AccountResult>{
  try{
    // Prefer the configured document connection. A deployment without
    // OAuth uses the personal drive in the browser, just like distribution.
    if(platform==='feishu'){
      const response=await fetch('/_linkgo/feishu/status',{method:'POST',headers:{'X-LinkGo-Document':'feishu'},
        signal:AbortSignal.any([signal,AbortSignal.timeout(4000)]),redirect:'error',cache:'no-store'})
      if(response.ok)return {status:status((await response.json()).status)}
      if(response.status!==503)return unknown
    }
    const reply=await sendExtensionMessage({type:'accountStatus',platform},'扩展未响应',
      {signal,timeoutMs:8000,timeoutMessage:'检测超时'})
    if(platform==='notion'&&reply.status&&reply.status!=='unknown')return {status:reply.status,detail:reply.status==='in'?'已连接':'未连接'}
    if(platform==='csdn'&&reply.reason==='verification')return {status:'unknown',verification:true,detail:reasons.verification}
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

export async function scanAccounts(ids:Target[],signal:AbortSignal,update:(id:Target,result:AccountResult)=>void,mode:'quick'|'return'|'review'='quick'){
  const message='未连接 LinkGo 扩展，请检查扩展是否已启用'
  const caps=await sendExtensionMessage({type:'capabilities'},message,{signal,timeoutMs:4500,timeoutMessage:message})
  if(!Array.isArray(caps.accountPlatforms))throw Error('当前扩展不支持账号检测，请更新后重新加载')
  const supported=new Set(caps.accountPlatforms)
  const reviewable=new Set(Array.isArray(caps.reviewPlatforms)?caps.reviewPlatforms:[])
  const queue=[...new Set(ids)]
  async function worker(){
    while(!signal.aborted){
      const id=queue.shift()
      if(!id)return
      if(mode==='review'){
        if(!reviewable.has(id)){update(id,unknown);continue}
        const result:AccountResult={status:'unknown',reviewable:true,personal:id==='feishu'}
        try{
          const inspect=()=>sendExtensionMessage({type:'reviewAccount',platform:id},'扩展未响应',
            {signal,timeoutMs:21000,timeoutMessage:'检测超时'})
          let reply=await inspect()
          // The personal drive can finish its first load without mounting
          // the account menu. Only repeat an explicit, inconclusive review.
          if(id==='feishu'&&reply.status==='unknown'&&reply.reason==='unrecognized'&&!signal.aborted){
            await pause(850,signal)
            if(signal.aborted)return
            reply=await inspect()
          }
          result.status=status(reply.status)
          if(result.status==='unknown'&&reply.reason&&Object.hasOwn(reasons,reply.reason)){
            result.detail=reasons[reply.reason as keyof typeof reasons]
            if(reply.reason==='blocked'||reply.reason==='verification')result.reviewable=false
            if(reply.reason==='verification')result.verification=true
          }
        }catch{result.detail='检测超时'}
        if(!signal.aborted)update(id,result)
        continue
      }
      let result=supported.has(id)?await checkOne(id,signal):unknown
      // A login redirect can complete before the site hydrates its user menu.
      // Retry just the visited platform, never the entire list or a draft.
      if(mode==='return'&&supported.has(id)){
        for(const ms of [850,1800]){
          if(signal.aborted||result.status==='in'||result.verification)break
          await pause(ms,signal)
          if(signal.aborted)return
          result=await checkOne(id,signal)
        }
      }
      if(!signal.aborted)update(id,{...result,reviewable:!result.verification&&reviewable.has(id)&&(id!=='feishu'||result.personal)})
    }
  }
  await Promise.all(Array.from({length:Math.min(mode==='review'?2:4,queue.length)},worker))
}
