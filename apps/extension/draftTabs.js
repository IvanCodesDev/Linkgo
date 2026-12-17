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

// Work in an inactive tab in the existing browser window. Creating even a
// minimized window briefly shows a separate taskbar item on Windows.
export async function withDraftTab(url, work) {
  const tab = await editTab(()=>chrome.tabs.create({url, active:false}))
  let revealed = false
  try {
    async function reveal(windowId) {
      if (!Number.isInteger(windowId) || windowId < 0) throw new Error('找不到工作台窗口')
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
