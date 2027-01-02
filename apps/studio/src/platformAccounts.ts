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
let watchers=0
let timer:ReturnType<typeof setTimeout>|undefined
let returned=false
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
function stopChecks(){
  clearTimeout(timer)
  returned=false
  background?.abort()
}

export function pauseLoginHints(){
  dialogs++
  stopChecks()
  return ()=>{
    dialogs--
    if(!dialogs)refresh()
  }
}

// Focus and visibilitychange describe one return. Keep that intent even
// when a different platform is still checking, or a late logout arrives.
function refresh(event?:Event){
  clearTimeout(timer)
  if(!watchers||dialogs||document.hidden)return
  if(event)returned=true
  if(background)return
  timer=setTimeout(()=>{
    if(document.hidden||dialogs||!watchers||background)return
    const cutoff=Date.now()-120000
    const ids=online.map(row=>row.id).filter(id=>
      !checkedAt.has(id)||checkedAt.get(id)!<cutoff||(returned&&loggedOut.has(id)))
    returned=false
    if(!ids.length)return
    const request=new AbortController()
    background=request
    void scanAccounts(ids,request.signal,updateLoginHint)
      .catch(()=>{if(!request.signal.aborted)for(const id of ids)updateLoginHint(id)})
      .finally(()=>{
        if(background!==request)return
        background=undefined
        if(returned||request.signal.aborted)refresh()
      })
  },250)
}

export function useLoginHints(enabled=true){
  const hints=useSyncExternalStore(subscribe,snapshot)
  useEffect(()=>{
    if(!enabled)return
    // The editor and distribution preview share one scan. Only the last
    // consumer leaving can cancel it.
    if(++watchers===1){
      refresh()
      window.addEventListener('focus',refresh)
      document.addEventListener('visibilitychange',refresh)
    }
    return ()=>{
      if(--watchers)return
      stopChecks()
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[enabled])
  return hints
}
