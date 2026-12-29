// Only receipts identifying a specific editable article can be presented.
import {editTab,withDraftTab} from './draftTabs.js'
import {checkedDocumentLink} from './documentLinks.mjs'
import {columnId,columnLink} from './columnLinks.mjs'
import {readCtoBlock} from './ctoAccess.mjs'
import {onEditorOpen} from './draftExcerpt.js'
import {openMediaDraft} from './mediaDraft.js'
import {openGoogleForum} from './googleForum.js'
import {openCommunityPost} from './communityPost.js'
import {openMicrosoftForum} from './microsoftForum.js'
import {draftLink,redditDraftPage} from './draftLinks.mjs'

export async function openLinkedDraft(platform, address, windowId, title, excerpt, review) {
  if(platform==='dingtalk'||platform==='tencentdocs'||platform==='yuque'||platform==='feishu'||platform==='notion'){
    const url=checkedDocumentLink(platform,address)
    await editTab(()=>chrome.tabs.create({windowId,url,active:true}))
    return {opened:true}
  }
  if(platform==='weibo'||platform==='bilibili'){
    const url=columnLink(platform,columnId(platform,address))
    const tab=await editTab(()=>chrome.tabs.create({windowId,url,active:true}))
    return onEditorOpen(tab,url,title,excerpt,platform,review)
  }
  const expected=draftLink(platform,address)
  if(platform==='sohu'||platform==='netease')return openMediaDraft(platform,expected,windowId,title,excerpt,review)
  if(platform==='reddit'&&expected.direct){
    const url=redditDraftPage(expected.url.split('#')[0])
    if(!url)throw Error('帖子草稿地址无效')
    await editTab(()=>chrome.tabs.create({windowId,url,active:true}))
    return {opened:true}
  }
  if(platform==='reddit'||platform==='stackoverflow')return openCommunityPost(platform,expected.id,title,windowId)
  if(platform==='googledev')return openGoogleForum(expected.id,windowId)
  if(platform==='microsoft')return openMicrosoftForum(expected,windowId)
  // A foreground editor belongs to the user even if initialization is slow.
  if(expected.direct){
    const tab=await editTab(()=>chrome.tabs.create({windowId,url:expected.url,active:true}))
    return onEditorOpen(tab,expected.url,title,excerpt,platform,review)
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
        if(['51cto','infoq','zhihu','toutiao','aliyun','huawei'].includes(platform))
          return onEditorOpen(page,page.url,title,excerpt,platform,review)
        return {opened:true}
      }
    }
    throw new Error('草稿编辑器加载超时，请稍后再试')
  })
}
