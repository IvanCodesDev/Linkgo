import {editTab,withDraftTab} from './draftTabs.js'
import {uploadCache} from './uploadCache.js'
const home = 'https://mp.weixin.qq.com/'
const loginMessage = '请在当前浏览器登录微信公众号，再继续分发'
export const uncertain = '公众号已进入保存步骤，尚未确认结果。请先到公众号草稿箱核对。'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

// Open a dedicated account tab. Each operation targets the exact document
// that was checked, even if the tab navigates before the request is issued.
async function withAccountPage(action) {
  return withDraftTab(home, async (tab, reveal) => {
    for (let i = 0; i < 150; i++) {
      await pause(250)
      const current = await chrome.tabs.get(tab.id)
      if (current.pendingUrl || !current.url || current.url === 'about:blank') continue
      const page = new URL(current.url)
      if (page.origin !== new URL(home).origin) throw new Error(loginMessage)
      const token = page.searchParams.get('token')
      if (!/^\d+$/.test(token || '') || !page.pathname.startsWith('/cgi-bin/')) {
        const [{result: login}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () =>
          !!document.querySelector('.login__type__container, .login__panel, .login__type__container__scan, #loginForm, .login__qrcode, .login__account') ||
          /扫码登录|扫描二维码登录|使用微信扫一扫|登录公众号|账号登录/.test(document.body?.innerText||'')
        }).catch(() => [{}])
        if (login) throw new Error(loginMessage)
        continue
      }
      const [snapshot] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => document.readyState!=='loading' && location.href}).catch(() => [])
      if (!snapshot?.documentId || snapshot.result !== current.url) continue
      const target = {tabId: tab.id, documentIds: [snapshot.documentId]}
      return await action({target, token, tabId: tab.id, reveal})
    }
    const current=await chrome.tabs.get(tab.id)
    if(current.status==='complete'&&current.url===home)throw new Error(loginMessage)
    throw new Error('公众号页面加载超时，请稍后再试')
  })
}

function refused(label, code, reason = '') {
  // Return only recognizable platform messages, never raw pages or session data.
  if (code === 200003 || /not.?login|invalid session|login required/i.test(reason)) {
    return new Error(label + '失败，请重新登录微信公众号（' + code + '）')
  }
  const detail = code === 200004 ? '微信未接受当前请求来源' :
    /invalid (args?|argument|param)/i.test(reason) ? '参数无效' :
    /permission|access denied|no privilege/i.test(reason) ? '当前账号没有操作权限' :
    /content.*(long|limit)|over.*length/i.test(reason) ? '内容超过平台限制' : ''
  return new Error(label + '被公众号拒绝（' + code + (detail ? '，' + detail : '') + '）')
}

async function readImage(source, label) {
  if (!/^(https:\/\/|data:image\/)/i.test(source)) throw new Error('图片地址无效')
  const response = await fetch(source, {credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(25000)})
    .catch(() => {throw new Error('读取' + label + '失败')})
  if (!response.ok) throw new Error('读取' + label + '失败（HTTP ' + response.status + '）')
  const blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw new Error(label + '格式无效')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('读取' + label + '失败'))
    reader.readAsDataURL(blob)
  })
}

// These two functions are serialized by Chrome and run in the page's isolated world.
async function uploadImage(dataUrl) {
  const token = new URL(location.href).searchParams.get('token')
  const inline = Array.from(document.scripts, script => script.textContent).join('\n')
  const field = key => inline.match(new RegExp('["\']?\\b' + key + '["\']?\\s*:\\s*["\']([^"\']*)["\']'))?.[1] || ''
  if(dataUrl===null)return field('user_name')
  const blob = await (await fetch(dataUrl)).blob()
  const name = 'image.' + blob.type.split('/')[1]
  const form = new FormData()
  form.set('file', blob, name)
  form.set('type', blob.type)
  form.set('size', String(blob.size))
  form.set('name', name)
  const query = new URLSearchParams({action: 'upload_material', f: 'json', scene: '8', writetype: 'doublewrite',
    groupid: '1', ticket_id: field('user_name'), ticket: field('ticket'), svr_time: field('time'), token,
    lang: 'zh_CN', seq: String(Date.now())})
  const response = await fetch('/cgi-bin/filetransfer?' + query, {method: 'POST', body: form, credentials: 'same-origin', signal: AbortSignal.timeout(25000)})
  const data = await response.json().catch(() => null)
  return {status: response.status, code: data?.base_resp?.ret, reason: data?.base_resp?.err_msg,
    cdnUrl: data?.cdn_url, fileId: data?.content}
}

async function saveArticle({title, html, excerpt, coverId, coverUrl}) {
  const token = new URL(location.href).searchParams.get('token')
  const query = new URLSearchParams({t: 'ajax-response', sub: 'create', type: '77', token, lang: 'zh_CN'})
  const form = new URLSearchParams({token, lang: 'zh_CN', f: 'json', ajax: '1', AppMsgId: '', count: '1', data_seq: '0',
    operate_from: 'Chrome', isnew: '0', author0: '', writerid0: '0', sourceurl0: '', share_page_type0: '0',
    title0: title, content0: html, digest0: excerpt || '', auto_gen_digest0: excerpt ? '0' : '1',
    fileid0: coverId, cdn_url0: coverUrl, cdn_url_back0: coverUrl})
  const response = await fetch('/cgi-bin/operate_appmsg?' + query, {method: 'POST', body: form, credentials: 'same-origin', signal: AbortSignal.timeout(25000)})
  const data = await response.json().catch(() => null)
  const digest=data?.digest0??data?.digest
  const compact=value=>value.trim().replace(/\s+/g,' ')
  const mismatch=excerpt&&typeof digest==='string'&&compact(digest)!==compact(excerpt)
  return {ok: response.ok, code: data?.base_resp?.ret, reason: data?.base_resp?.err_msg,
    mediaId: data?.appMsgId ?? data?.appmsgid,...(mismatch?{excerptMismatch:true}:{})}
}

export async function wechatDraft({taskId, title, html, images, cover, excerpt}, report,
  beforeSubmit = async () => {}, onRejected = async () => {}, onConfirmed = async () => {}) {
  report(32, '检查公众号登录状态')
  return withAccountPage(async ({target, tabId, token}) => {
    let coverId = '', coverUrl = ''
    const readAccount=async target=>{
      const value=(await chrome.scripting.executeScript({target,func:uploadImage,args:[null]}))[0]?.result
      return typeof value==='string'?value:''
    }
    const account=taskId&&await readAccount(target)
    const cache=await uploadCache('wechat',taskId,account)
    for (const [index, {marker, source}] of images.entries()) {
      const label = '第 ' + (index + 1) + '/' + images.length + ' 张图片'
      report(40 + Math.floor(40 * index / images.length), '上传' + label)
      const dataUrl = await readImage(source, label)
      const asset=await cache.use(dataUrl,async()=>{
        const [upload] = await chrome.scripting.executeScript({target, func: uploadImage, args: [dataUrl]})
          .catch(() => {throw new Error('上传' + label + '中断，请检查公众号连接')})
        const result = upload?.result
        if (!result || result.code == null) throw new Error('上传' + label + '未收到微信回执')
        if (Number(result.code) !== 0) throw refused('上传' + label, Number(result.code), result.reason)
        if (result.status !== 200 || !/^https?:\/\//i.test(result.cdnUrl || '')) throw new Error('公众号未返回' + label + '的地址')
        if(cover===marker&&!result.fileId)throw new Error('公众号未返回封面编号')
        return {url:result.cdnUrl,fileId:result.fileId}
      },cover===marker?'cover':'body')
      const escaped = asset.url.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      html = html.replaceAll('src="' + marker + '"', () => 'src="' + escaped + '"')
      if (cover === marker) {
        coverId = asset.fileId
        coverUrl = asset.url
        if (!coverId) throw new Error('公众号未返回封面编号')
      }
    }
    report(84, '打开公众号图文编辑器')
    const editor = await loadEditor(tabId, token)
    if(account){
      const current=await readAccount(editor)
      if(!current)throw new Error('未能确认公众号账号，请检查登录状态后重试')
      if(current!==account)throw new Error('公众号账号已切换，请切回原账号后重试')
    }
    report(88, '保存公众号草稿')
    await beforeSubmit()
    const [saved] = await chrome.scripting.executeScript({target: editor, func: saveArticle, args: [{title, html, excerpt: excerpt || '', coverId, coverUrl}]})
      .catch(() => {throw new Error(uncertain)})
    const result = saved?.result
    if (/^-?\d+$/.test(String(result?.code)) && Number(result.code) !== 0) {
      await onRejected()
      throw refused('保存草稿', Number(result.code), result.reason)
    }
    if (!result?.ok || ![0, '0'].includes(result.code) ||
      !(typeof result.mediaId==='string'||Number.isSafeInteger(result.mediaId)) ||
      !/^[1-9]\d*$/.test(String(result.mediaId))) throw new Error(uncertain)
    const receipt={mediaId: String(result.mediaId),...(excerpt&&result.excerptMismatch===true?{excerptMismatch:true}:{})}
    // A blocked beforeunload prompt must never strand an accepted draft
    // behind the pre-submit marker. Commit before any optional cleanup.
    await onConfirmed(receipt)
    await cache.clear().catch(()=>{})
    return receipt
  })
}

function inspectEditor(mediaId, expectedTitle, token) {
  const current=new URL(location.href)
  if(current.origin!=='https://mp.weixin.qq.com'||current.pathname!=='/cgi-bin/appmsg'||
     current.searchParams.getAll('token').length!==1||current.searchParams.getAll('appmsgid').length!==(mediaId?1:0)||
     current.searchParams.get('token')!==token||(current.searchParams.get('appmsgid')||'')!==mediaId)return false
  // A new draft is created by operate_appmsg. The blank writer does not
  // need to mount its rich-text iframe to accept the draft-only request.
  if(!mediaId)return current.searchParams.get('isNew')==='1'&&current.searchParams.get('type')==='77'&&
    document.readyState!=='loading'&&!document.querySelector('#loginForm,.login__panel,input[type=password]')&&
    !/扫码登录|请重新登录|无操作权限|请先登录/.test(document.body?.innerText||'')
  const title = document.querySelector('#title textarea, #title input, #title [contenteditable=true]') ||
    document.querySelector('#title, [contenteditable=true][data-placeholder*="标题"], textarea[placeholder*="标题"], input[placeholder*="标题"]')
  const body = document.querySelector('#js_editor_insertarea[contenteditable=true], #js_editor_insertarea [contenteditable=true], .ProseMirror[contenteditable=true]')
    || document.querySelector('#edui1_iframe, .edui-editor-iframeholder iframe')?.contentDocument?.body
  const text = (title?.value ?? title?.textContent ?? '').trim()
  if (!title || !body) return false
  return !mediaId || (!!text && (!expectedTitle || text === expectedTitle.trim()) &&
    !!(body.textContent.trim() || body.querySelector('img,video,audio')))
}

async function loadEditor(tabId, token, mediaId = '', title = '') {
  const url = new URL('cgi-bin/appmsg', home)
  url.search = new URLSearchParams({t: 'media/appmsg_edit_v2', action: 'edit', type: '77', isNew: mediaId ? '0' : '1', token, lang: 'zh_CN'})
  if (mediaId) url.searchParams.set('appmsgid', mediaId)
  await editTab(()=>chrome.tabs.update(tabId,{url:url.href,active:false}))
  for (let i = 0; i < 160; i++) {
    await pause(250)
    const current = await chrome.tabs.get(tabId)
    if (current.pendingUrl || !current.url || current.url==='about:blank') continue
    const page = new URL(current.url)
    if (page.pathname === '/cgi-bin/home' && i<15) continue
    if (page.origin !== url.origin || page.pathname !== url.pathname || page.searchParams.get('token') !== token ||
        (page.searchParams.get('appmsgid') || '') !== mediaId) throw new Error('微信没有打开指定的图文编辑页，请确认当前公众号的登录状态和创作权限')
    const [editor] = await chrome.scripting.executeScript({target: {tabId}, func: inspectEditor, args: [mediaId, title, token]}).catch(() => [])
    if (editor?.documentId && editor.result) return {tabId, documentIds: [editor.documentId]}
  }
  throw new Error(mediaId ? '已打开草稿编辑页，但未能核实标题和正文，请查看微信页面' : '公众号新建图文编辑器未就绪，请确认当前账号可以创建图文')
}

// Executed only in the editor document whose title and body were verified.
// A missing or ambiguous digest control is inconclusive. Never write to it.
export async function inspectWechatExcerpt(mediaId,expectedTitle,token,excerpt){
  const compact=value=>value.trim().replace(/\s+/g,' ')
  const expected=compact(excerpt)
  if(!expected||!expectedTitle?.trim())return
  function read(){
    const url=new URL(location.href)
    if(url.origin!=='https://mp.weixin.qq.com'||url.pathname!=='/cgi-bin/appmsg'||
      url.searchParams.getAll('appmsgid').length!==1||url.searchParams.get('appmsgid')!==mediaId||
      url.searchParams.getAll('token').length!==1||url.searchParams.get('token')!==token)return
    const title=document.querySelector('#title textarea, #title input, #title [contenteditable=true]')||
      document.querySelector('#title, [contenteditable=true][data-placeholder*="标题"], textarea[placeholder*="标题"], input[placeholder*="标题"]')
    if((title?.value??title?.textContent??'').trim()!==expectedTitle.trim())return
    const fields=Array.from(document.querySelectorAll('textarea,input[type=text],input:not([type]),[contenteditable=true]')).filter(el=>
      el!==title&&!el.closest('#js_editor_insertarea,.ProseMirror,[hidden],[inert],[aria-hidden=true],[role=dialog],dialog')&&
      (el.matches('#digest,#js_digest,#digest textarea,#js_digest textarea,#digest [contenteditable=true],#js_digest [contenteditable=true],[name=digest],[name=digest0]')||
        [el.placeholder,el.getAttribute('data-placeholder'),el.getAttribute('aria-label')].some(label=>/^(?:请输入|填写)?(?:文章|图文)?摘要/.test(label)))&&
      el.getClientRects().length&&getComputedStyle(el).visibility==='visible')
    if(fields.length===1)return compact(fields[0].value??fields[0].textContent)
  }
  // WeChat may mount the metadata panel after rendering the body.
  let previous
  for(let i=0;i<5;i++){
    const actual=read()
    if(actual===expected)return true
    if(i===4)return actual!==undefined&&actual===previous?false:undefined
    previous=actual
    await new Promise(resolve=>setTimeout(resolve,200))
  }
}

export async function openWechatEditor(mediaId, title, windowId, excerpt) {
  if (typeof mediaId !== 'string' || !/^[1-9]\d*$/.test(mediaId)) throw new Error('缺少有效的微信图文草稿编号')
  return withAccountPage(async ({tabId, token, reveal}) => {
    const target=await loadEditor(tabId, token, mediaId, title)
    await reveal(windowId)
    if(typeof excerpt==='string'&&excerpt.trim()&&title){
      let timer
      try{
        const [frame]=await Promise.race([
          chrome.scripting.executeScript({target,func:inspectWechatExcerpt,args:[mediaId,title,token,excerpt]}),
          new Promise(resolve=>{timer=setTimeout(()=>resolve([]),2500)})
        ])
        if(typeof frame?.result==='boolean')return {opened:true,excerptMatches:frame.result}
      }catch{/* The editor is already visible. Losing the readback must not reopen it. */}
      finally{clearTimeout(timer)}
    }
    return {opened: true}
  })
}
