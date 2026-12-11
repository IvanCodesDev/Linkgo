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
    if (!revealed) await chrome.tabs.remove(tab.id).catch(()=>{})
  }
}
