// Chromium rejects tab mutations while a tab is being dragged. Only retry
// this explicit refusal, never a timed-out operation or the writer itself.
export async function editTab(change){
  for(let attempt=0;;attempt++){
    try{return await change()}
    catch(error){
      if(!/^Tabs cannot be edited right now\b/i.test(error?.message||String(error)))throw error
      if(attempt>=6)throw new Error('浏览器标签页仍被占用，请结束拖动后重试')
      await new Promise(resolve=>setTimeout(resolve,Math.min(100*2**attempt,800)))
    }
  }
}

// Keep the worker's clock independent of a frozen page. A timeout cannot
// cancel an already dispatched edit. Never infer that a write failed from
// this timeout. Only resume isolated files or verify the original receipt.
export async function pageDeadline(request,ms,message){
  const signal=AbortSignal.timeout(ms)
  let expired
  const timeout=new Promise((_,reject)=>{
    expired=()=>reject(Object.assign(new Error(message),{pageTimeout:true}))
    signal.addEventListener('abort',expired,{once:true})
  })
  try{return await Promise.race([request,timeout])}
  finally{signal.removeEventListener('abort',expired)}
}

// A request timeout inside the tab does not run while Chromium suspends
// that tab. Keep the guard in the worker, with a budget for the whole step.
export function draftScript(options,ms,message){
  return pageDeadline(chrome.scripting.executeScript(options),ms,message)
}

// Some web editors defer requestAnimationFrame while their tab is hidden.
// Limit visibility to the action that needs it. Never switch windows or
// switch the reader back if they have already moved to another tab.
// Different platforms can run concurrently. Serialize just their foreground
// phases within each browser window, or one editor could hide another's
// save timer and restore focus to the wrong tab.
const foreground=new Map()
export async function whileVisible(tab,work,allowSwitch){
  const key=tab.windowId
  const previous=foreground.get(key)
  const next=(previous||Promise.resolve()).then(()=>showTab(tab,work,allowSwitch))
  const done=next.then(()=>{},()=>{})
  foreground.set(key,done)
  try{return await next}
  finally{if(foreground.get(key)===done)foreground.delete(key)}
}

async function showTab(tab,work,allowSwitch){
  const [prior]=await chrome.tabs.query({windowId:tab.windowId,active:true})
  // Optional visual recovery must not activate a stale queued tab, or
  // switch away from a different site after the reader has moved on.
  if(allowSwitch&&(!prior||prior.id===tab.id||!allowSwitch(prior)))return
  if(!prior||prior.id===tab.id)return work()
  const activated=await editTab(async()=>{
    if(allowSwitch){
      const current=await chrome.tabs.get(prior.id)
      if(!current.active||current.windowId!==tab.windowId||!allowSwitch(current))return false
    }
    await chrome.tabs.update(tab.id,{active:true})
    return true
  })
  if(!activated)return
  try{return await work()}
  finally{
    try{
      // A refused restore can be retried seconds later. Re-read both
      // tabs on every attempt so a drag or manual switch takes priority.
      await editTab(async()=>{
        const [current,original]=await Promise.all([chrome.tabs.get(tab.id),chrome.tabs.get(prior.id)])
        if(current.active&&current.windowId===tab.windowId&&original.windowId===tab.windowId)
          await chrome.tabs.update(prior.id,{active:true})
      })
    }catch{/* Either tab may have closed. Do not replay the action. */}
  }
}

// A writer may keep loading ads or images after its DOM is usable. Probe
// only the committed document. Never replay a writer operation as a probe.
export async function draftDocumentReady(tabId,current,origin){
  if(current.pendingUrl||!current.url?.startsWith(origin+'/'))return false
  if(current.status==='complete')return true
  if(current.status!=='loading')return false
  try{
    const [frame]=await draftScript({target:{tabId},injectImmediately:true,args:[current.url],
      func:href=>location.href===href&&document.readyState!=='loading'&&!!document.body},
      5000,'写作页未响应，尚未执行本次操作，请稍后重试')
    return frame?.result===true
  }catch(error){
    if(/frame.*removed|no frame|document.*unloaded|cannot access contents/i.test(error.message))return false
    throw error
  }
}

// Work in an inactive tab in the existing browser window. Creating even a
// minimized window briefly shows a separate taskbar item on Windows.
export async function withDraftTab(url, work) {
  const open=()=>editTab(()=>chrome.tabs.create({url, active:false}))
  let tab = await open()
  let cleanup = true
  try {
    async function reveal(windowId) {
      if (!Number.isInteger(windowId) || windowId < 0) throw new Error('找不到文章编辑器窗口')
      if (tab.windowId !== windowId) await editTab(()=>chrome.tabs.move(tab.id,{windowId,index:-1}))
      await editTab(()=>chrome.tabs.update(tab.id,{active:true}))
      cleanup = false
    }
    // A text composer without a confirmed server receipt may still hold
    // the only editable copy. Keep it open in the background on request.
    function retain(){cleanup=false}
    // A suspended upload must be retired before its replacement starts.
    // Unlike best-effort cleanup below, a failed close blocks that replay.
    async function closeBeforeRetry(replace=false){
      const message='未能关闭原写作页，已停止自动重试'
      if(!cleanup)throw Error(message)
      // A timeout does not cancel tabs.remove. Do not submit a second one.
      cleanup=false
      try{await pageDeadline(editTab(()=>chrome.tabs.remove(tab.id)),4000,message)}
      catch{throw Error(message)}
      if(replace){
        tab=await open()
        cleanup=true
        return tab
      }
    }
    return await work(tab,reveal,retain,closeBeforeRetry)
  } finally {
    if (cleanup) {
      // A native beforeunload prompt can hold tabs.remove indefinitely.
      // Cleanup must never swallow an already returned result.
      let timer
      try {
        await Promise.race([
          editTab(()=>chrome.tabs.remove(tab.id)).catch(()=>{}),
          new Promise(resolve=>{timer=setTimeout(resolve,4000)})
        ])
      } finally { clearTimeout(timer) }
    }
  }
}

// Only wrap the individual file transfer. The surrounding job, its confirmed
// assets and any reserved remote slots stay alive. A save/import/whole-body
// paste must never be replayed by this helper.
export function withUploadTab(url,work){
  return withDraftTab(url,(tab,reveal,retain,close)=>{
    let last=-1,reopens=0
    const transfers=(owner,total,report,connect)=>async(index,send)=>{
      try{return await send()}
      catch(error){
        // A worker deadline is distinct from a server refusal or a network
        // error. Only resume with prior progress and a verifiable identity.
        if(!error?.pageTimeout||!Number.isInteger(total)||!Number.isInteger(index)||
          index<1||index>=total||index<=last||reopens>=2)throw error
        const known=typeof owner==='string'?owner.trim()&&!/^(?:0+|null|undefined)$/i.test(owner.trim()):
          Number.isSafeInteger(owner)&&owner>0
        if(!known)throw error
        last=index
        reopens++
        report(40+Math.floor(40*index/total),'恢复上传图片 '+(index+1)+'/'+total)
        try{
          const next=await close(true)
          // Never reuse a token, document ID or file input from the old tab.
          if(await connect(next)!==owner)throw Error('当前账号已切换或无法确认，请切回原账号后重试')
        }catch(cause){
          // Do not probe a frozen/retired tab to flush an unverified batch,
          // or let an outer cold-start retry restart the entire operation.
          throw Object.assign(Error(cause.message||'写作页恢复失败，已停止重试'),{stopReads:true})
        }
        try{return await send()}
        catch(retry){
          if(!retry?.pageTimeout)throw retry
          throw Object.assign(Error('第 '+(index+1)+'/'+total+' 张图片续传超时，已停止自动重试'),
            {pageTimeout:true,stopReads:true})
        }
      }
    }
    return work(tab,transfers,reveal,retain)
  })
}
