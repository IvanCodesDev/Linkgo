// Only receipts identifying a specific editable article can be presented.
import {withDraftTab} from './draftTabs.js'

function editorId(platform, url) {
  const {origin, pathname, searchParams} = url
  switch (platform) {
    case 'csdn': return origin==='https://editor.csdn.net' && /^\/md\/?$/.test(pathname) && searchParams.get('articleId')?.match(/^[1-9]\d*$/)?.[0]
    case 'juejin': return origin==='https://juejin.cn' && pathname.match(/^\/editor\/drafts\/(\d+)\/?$/)?.[1]
    case 'tencent': return ['https://cloud.tencent.com','https://developer.cloud.tencent.com'].includes(origin) && /^(?:\/developer)?\/article\/write-new\/?$/.test(pathname) && searchParams.get('draftId')?.match(/^[\w-]+$/)?.[0]
    case '51cto': return origin==='https://blog.51cto.com' && (pathname.match(/^\/blogger\/draft\/(\d+)\/?$/)?.[1] || pathname==='/blogger/publish' && searchParams.get('did')?.match(/^\d+$/)?.[0])
    case 'infoq': return origin==='https://xie.infoq.cn' && pathname.match(/^\/draft\/(\d+)\/?$/)?.[1]
    case 'zhihu': return origin==='https://zhuanlan.zhihu.com' && pathname.match(/^\/p\/(\d+)\/edit\/?$/)?.[1]
  }
}

export async function openLinkedDraft(platform, address, windowId) {
  const url = new URL(address)
  const expected = editorId(platform, url)
  if (!expected || url.username || url.password) throw new Error('任务记录中缺少这篇文章的编辑地址')
  return withDraftTab(url.href, async (tab, reveal) => {
    for (let i=0; i<80; i++) {
      await new Promise(resolve=>setTimeout(resolve,250))
      const page = await chrome.tabs.get(tab.id)
      if (page.status!=='complete' || page.url==='about:blank') continue
      if (!page.url || /\/(login|signin|passport)(\/|\?|$)/i.test(page.url)) throw new Error('请登录目标平台后再打开草稿')
      if (editorId(platform,new URL(page.url))!==expected) throw new Error('平台未返回这篇文章的编辑页')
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
