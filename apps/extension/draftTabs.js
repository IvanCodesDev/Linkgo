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

// Some web editors defer requestAnimationFrame while their tab is hidden.
// Limit visibility to the action that needs it. Never switch windows or
// switch the reader back if they have already moved to another tab.
// Different platforms can run concurrently. Serialize just their foreground
// phases within each browser window, or one editor could hide another's
// save timer and restore focus to the wrong tab.
const foreground=new Map()
export async function whileVisible(tab,work){
  const key=tab.windowId
  const previous=foreground.get(key)
  const next=(previous||Promise.resolve()).then(()=>showTab(tab,work))
  const done=next.then(()=>{},()=>{})
  foreground.set(key,done)
  try{return await next}
  finally{if(foreground.get(key)===done)foreground.delete(key)}
}

async function showTab(tab,work){
  const [prior]=await chrome.tabs.query({windowId:tab.windowId,active:true})
  if(!prior||prior.id===tab.id)return work()
  await editTab(()=>chrome.tabs.update(tab.id,{active:true}))
  try{return await work()}
  finally{
    try{
      const current=await chrome.tabs.get(tab.id)
      if(current.active&&current.windowId===tab.windowId&&(await chrome.tabs.get(prior.id)).windowId===tab.windowId)
        await editTab(()=>chrome.tabs.update(prior.id,{active:true}))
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
    const [frame]=await chrome.scripting.executeScript({target:{tabId},args:[current.url],
      func:href=>location.href===href&&document.readyState!=='loading'&&!!document.body})
    return frame?.result===true
  }catch(error){
    if(/frame.*removed|no frame|document.*unloaded|cannot access contents/i.test(error.message))return false
    throw error
  }
}

// Work in an inactive tab in the existing browser window. Creating even a
// minimized window briefly shows a separate taskbar item on Windows.
export async function withDraftTab(url, work) {
  const tab = await editTab(()=>chrome.tabs.create({url, active:false}))
  let revealed = false
  try {
    async function reveal(windowId) {
      if (!Number.isInteger(windowId) || windowId < 0) throw new Error('找不到文章编辑器窗口')
      if (tab.windowId !== windowId) await editTab(()=>chrome.tabs.move(tab.id,{windowId,index:-1}))
      await editTab(()=>chrome.tabs.update(tab.id,{active:true}))
      revealed = true
    }
    // A text composer without a confirmed server receipt may still hold
    // the only editable copy. Keep it open in the background on request.
    function retain(){revealed=true}
    return await work(tab,reveal,retain)
  } finally {
    if (!revealed) {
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
