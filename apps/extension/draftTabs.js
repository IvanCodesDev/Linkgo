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
    return await work(tab,reveal)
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
