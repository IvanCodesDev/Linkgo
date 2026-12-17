// Only receipts identifying a specific editable article can be presented.
import {editTab,withDraftTab} from './draftTabs.js'
import {checkedDocumentLink} from './documentLinks.mjs'
import {columnId,columnLink} from './columnLinks.mjs'
import {readCtoBlock} from './ctoAccess.mjs'
import {draftLink} from './draftLinks.mjs'

export async function openLinkedDraft(platform, address, windowId) {
  if(platform==='yuque'||platform==='feishu'){
    const url=checkedDocumentLink(platform,address)
    await editTab(()=>chrome.tabs.create({windowId,url,active:true}))
    return {opened:true}
  }
  if(platform==='weibo'||platform==='bilibili'){
    const url=columnLink(platform,columnId(platform,address))
    await editTab(()=>chrome.tabs.create({windowId,url,active:true}))
    return {opened:true}
  }
  const expected=draftLink(platform,address)
  // A foreground editor belongs to the user even if initialization is slow.
  if(expected.direct){
    await editTab(()=>chrome.tabs.create({windowId,url:expected.url,active:true}))
    return {opened:true}
  }
  return withDraftTab(expected.url, async (tab, reveal) => {
    for (let i=0; i<80; i++) {
      await new Promise(resolve=>setTimeout(resolve,250))
      const page = await chrome.tabs.get(tab.id)
      if (page.status!=='complete' || page.url==='about:blank') continue
      if (!page.url || /\/(login|signin|passport)(\/|\?|$)/i.test(page.url)) throw new Error('请登录目标平台后再打开草稿')
      let current
      try{current=draftLink(platform,page.url)}catch{/* Not a saved draft editor. */}
      if(current?.id!==expected.id)throw new Error('平台未返回这篇文章的编辑页')
      if (platform==='51cto') {
        const [block]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:readCtoBlock,args:['open']})
        if (block?.result) throw new Error(block.result)
      }
      const [snapshot]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>
        !!document.querySelector('.CodeMirror,textarea[placeholder*="标题"],input[placeholder*="标题"],input#title,input.title-input,[contenteditable=true],.edui-editor-iframeholder iframe')
      })
      if (snapshot?.result) {
        await reveal(windowId)
        return {opened:true}
      }
    }
    throw new Error('草稿编辑器加载超时，请稍后再试')
  })
}
