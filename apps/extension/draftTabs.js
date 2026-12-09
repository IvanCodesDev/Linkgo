let workspace

// DOM-based editors need a real browser document. Share one unfocused,
// minimized window and remove only the tabs this extension created.
export async function withDraftTab(url, work) {
  const group = workspace ??= {
    count: 0,
    window: chrome.windows.create({url:'about:blank',type:'normal',focused:false,state:'minimized'}).then(async host => {
      const tabs = host.tabs ?? await chrome.tabs.query({windowId:host.id})
      return {id:host.id, anchorId:tabs[0]?.id}
    }),
  }
  group.count++
  let host, tab, revealed = false
  try {
    host = await group.window
    tab = await chrome.tabs.create({windowId:host.id, url, active:false})
    async function reveal(windowId) {
      if (!Number.isInteger(windowId) || windowId < 0) throw new Error('找不到工作台窗口')
      await chrome.tabs.move(tab.id, {windowId,index:-1})
      await chrome.tabs.update(tab.id, {active:true})
      revealed = true
    }
    return await work(tab, reveal)
  } finally {
    if (tab && !revealed) await chrome.tabs.remove(tab.id).catch(()=>{})
    if (--group.count === 0) {
      workspace = undefined
      if (host?.anchorId != null) await chrome.tabs.remove(host.anchorId).catch(()=>{})
    }
  }
}
