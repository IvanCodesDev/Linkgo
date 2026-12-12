// Only receipts identifying a specific editable article can be presented.
import {withDraftTab} from './draftTabs.js'
import {readCtoBlock} from './ctoAccess.mjs'

function editorId(platform, url) {
  const {origin, pathname, searchParams} = url
  switch (platform) {
    case 'oschina': return origin==='https://my.oschina.net' && pathname.match(/^\/u\/([1-9]\d{0,19}\/blog\/write\/draft\/[1-9]\d{0,19})\/?$/)?.[1]
    case 'baijiahao': return origin==='https://baijiahao.baidu.com' && pathname==='/builder/rc/edit' && searchParams.get('type')==='news' && searchParams.get('article_id')?.match(/^[1-9]\d{0,24}$/)?.[0]
    case 'toutiao': return origin==='https://mp.toutiao.com' && pathname==='/profile_v4/graphic/publish' && searchParams.get('pgc_id')?.match(/^(?:[1-9]\d{0,24}|LOCAL\d{13})$/)?.[0]
    case 'volcengine': return origin==='https://developer.volcengine.com' && pathname.match(/^\/articles\/draft\/([1-9]\d{0,24})\/?$/)?.[1]
    case 'primebot': return origin==='https://dev.primebot.com' && pathname==='/submit/article' && searchParams.get('edit')?.match(/^[a-zA-Z0-9_-]{1,80}$/)?.[0]
    case 'huawei': return origin==='https://huaweicloud.atomgit.com' && pathname==='/creator/post' && searchParams.get('type')==='article' && searchParams.get('id')?.match(/^[1-9]\d*$/)?.[0]
    case 'aliyun': return origin==='https://developer.aliyun.com' && pathname==='/article/new' && searchParams.get('edit')?.match(/^[1-9]\d*$/)?.[0]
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
  // This is a user-requested navigation, not a temporary verification tab.
  // These adapters already verified the saved document. Their editors can
  // take longer than a background tab's lifetime to finish initializing.
  const direct={
    oschina:'https://my.oschina.net/u/',
    volcengine:'https://developer.volcengine.com/articles/draft/',
    primebot:'https://dev.primebot.com/submit/article?source=learn&edit=',
    tencent:'https://cloud.tencent.com/developer/article/write-new?draftId=',
    csdn:'https://editor.csdn.net/md/?articleId=',
    juejin:'https://juejin.cn/editor/drafts/'
  }
  if(Object.hasOwn(direct,platform)){
    await chrome.tabs.create({windowId,url:direct[platform]+expected,active:true})
    return {opened:true}
  }
  return withDraftTab(url.href, async (tab, reveal) => {
    for (let i=0; i<80; i++) {
      await new Promise(resolve=>setTimeout(resolve,250))
      const page = await chrome.tabs.get(tab.id)
      if (page.status!=='complete' || page.url==='about:blank') continue
      if (!page.url || /\/(login|signin|passport)(\/|\?|$)/i.test(page.url)) throw new Error('请登录目标平台后再打开草稿')
      if (editorId(platform,new URL(page.url))!==expected) throw new Error('平台未返回这篇文章的编辑页')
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
