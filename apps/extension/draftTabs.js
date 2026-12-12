// Work in an inactive tab in the existing browser window. Creating even a
// minimized window briefly shows a separate taskbar item on Windows.
export async function withDraftTab(url, work) {
  const tab = await chrome.tabs.create({url, active:false})
  let revealed = false
  try {
    async function reveal(windowId) {
      if (!Number.isInteger(windowId) || windowId < 0) throw new Error('找不到工作台窗口')
      if (tab.windowId !== windowId) await chrome.tabs.move(tab.id,{windowId,index:-1})
      await chrome.tabs.update(tab.id,{active:true})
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
          chrome.tabs.remove(tab.id).catch(()=>{}),
          new Promise(resolve=>{timer=setTimeout(resolve,4000)})
        ])
      } finally { clearTimeout(timer) }
    }
  }
}
