import {useEffect,useSyncExternalStore} from 'react'
import {scanAccounts,type AccountResult} from './accountChecks'
import {platforms} from './data'
import {isTarget} from './deliveryTargets'
import type {Target} from './tasks'

export const online=platforms.flatMap(([id,name,icon])=>id!=='obsidian'&&isTarget(id)?[{id,name,icon}]:[])
export const needsAccountLogin=(status?:AccountResult['status'])=>status==='out'||status==='expired'

// Keep only the hints in memory. Switching drafts or searching the list
// must not trigger a new set of requests or write anything to a draft.
let loggedOut=new Set<Target>()
const listeners=new Set<()=>void>()
const snapshot=()=>loggedOut
const subscribe=(notify:()=>void)=>{
  listeners.add(notify)
  return ()=>{listeners.delete(notify)}
}
const checkedAt=new Map<Target,number>()
const resumeChecks=new Set<()=>void>()
let background:AbortController|undefined
let dialogs=0

export function updateLoginHint(id:Target,result?:AccountResult){
  if(result)checkedAt.set(id,Date.now())
  else checkedAt.delete(id)
  const out=needsAccountLogin(result?.status)
  if(loggedOut.has(id)===out)return
  const next=new Set(loggedOut)
  if(out)next.add(id)
  else next.delete(id)
  loggedOut=next
  for(const notify of listeners)notify()
}

// Explicit checks, including scoped checks in the distribution preview,
// take precedence over delayed responses from the picker.
export function pauseLoginHints(){
  dialogs++
  background?.abort()
  return ()=>{
    dialogs--
    if(!dialogs)for(const resume of resumeChecks)resume()
  }
}

export function useLoginHints(enabled=true){
  const hints=useSyncExternalStore(subscribe,snapshot)
  useEffect(()=>{
    if(!enabled)return
    let timer:ReturnType<typeof setTimeout>
    function refresh(event?:Event){
      clearTimeout(timer)
      if(document.hidden)return
      timer=setTimeout(()=>{
        if(document.hidden||dialogs||background)return
        const cutoff=Date.now()-120000
        const ids=online.map(row=>row.id).filter(id=>
          !checkedAt.has(id)||checkedAt.get(id)!<cutoff||(event&&loggedOut.has(id)))
        if(!ids.length)return
        const request=new AbortController()
        background=request
        void scanAccounts(ids,request.signal,updateLoginHint)
          .catch(()=>{if(!request.signal.aborted)for(const id of ids)updateLoginHint(id)})
          .finally(()=>{if(background===request)background=undefined})
      },250)
    }
    refresh()
    resumeChecks.add(refresh)
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      clearTimeout(timer)
      resumeChecks.delete(refresh)
      background?.abort()
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[enabled])
  return hints
}
