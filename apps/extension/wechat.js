import {articlePicturePlan,readUploadImage} from './imageData.js'
import {draftScript,editTab,withUploadTab} from './draftTabs.js'
import {articleImageBatch,imageDigest,uploadCache} from './uploadCache.js'
const home = 'https://mp.weixin.qq.com/'
const loginMessage = '请在当前浏览器登录微信公众号，再继续分发'
const challenge = '微信公众号需要安全验证，请先在平台完成验证'
export const uncertain = '公众号已进入保存步骤，尚未确认结果。请先到公众号草稿箱核对。'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

function inspectPage(options) {
  return draftScript({...options,injectImmediately:true},6500,'公众号写作页未响应，请稍后重试')
    .catch(error=>{
      if(error.pageTimeout)throw error
      return [] // The dashboard may be committing its redirect.
    })
}

// Open a dedicated account tab. Each operation targets the exact document
// that was checked, even if the tab navigates before the request is issued.
async function withAccountPage(action) {
  let untouched=true
  const lock=()=>{untouched=false}
  const connect=async tab=>{
    let guest
    for (let i = 0; i < 150; i++) {
      await pause(250)
      const current = await chrome.tabs.get(tab.id)
      if (current.pendingUrl || !current.url || current.url === 'about:blank') {guest=undefined;continue}
      const page = new URL(current.url)
      if (page.origin !== new URL(home).origin) throw new Error(loginMessage)
      const token = page.searchParams.get('token')
      if(page.searchParams.getAll('token').length>1)throw Error('公众号页面已变化，请重新打开公众号后重试')
      if (!/^\d+$/.test(token || '') || !page.pathname.startsWith('/cgi-bin/')) {
        // A valid session can paint the login shell before redirecting to
        // the dashboard. Require a stable visible prompt on the same page.
        const [check] = await inspectPage({target:{tabId:tab.id},func:inspectEditor})
        if(check?.result==='challenge')throw new Error(challenge)
        if(check?.result!=='login'){guest=undefined;continue}
        if(!guest||guest.document!==check.documentId||guest.url!==current.url){
          guest={document:check.documentId,url:current.url,since:performance.now()}
        }else if(performance.now()-guest.since>=2500)throw new Error(loginMessage)
        continue
      }
      const [snapshot] = await inspectPage({target: {tabId: tab.id}, func: () => document.readyState!=='loading' && location.href})
      if (!snapshot?.documentId || snapshot.result !== current.url) continue
      const target = {tabId: tab.id, documentIds: [snapshot.documentId]}
      return {target, token, tabId:tab.id}
    }
    throw new Error('公众号页面加载超时，请稍后再试')
  }
  const visit=()=>withUploadTab(home,async(tab,transfers,reveal)=>
    action({...await connect(tab),reveal,lock,connect,transfers}))
  try{return await visit()}
  catch(error){
    // Retry only a read, once. A new visit rechecks the stored owner.
    if(!untouched||!error.pageTimeout)throw error
    return visit()
  }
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
  const blob = await readUploadImage(source,25000).catch(error=>{
    const reason=error.name==='TimeoutError'?'读取原图超时':error.message
    throw new Error(label + '：' + reason)
  })
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('读取' + label + '失败'))
    reader.readAsDataURL(blob)
  })
}

// These two functions are serialized by Chrome and run in the page's isolated world.
export async function uploadImage(dataUrl,token,owner) {
  const validPage=()=>{
    const page=new URL(location.href)
    return page.origin==='https://mp.weixin.qq.com'&&page.pathname.startsWith('/cgi-bin/')&&
      page.searchParams.getAll('token').length===1&&page.searchParams.get('token')===token
  }
  if(!validPage())return {changed:true}
  const inline = Array.from(document.scripts, script => script.textContent).join('\n')
  const field = key => inline.match(new RegExp('["\']?\\b' + key + '["\']?\\s*:\\s*["\']([^"\']*)["\']'))?.[1] || ''
  if(dataUrl===null)return field('user_name')
  if(!validPage()||owner&&owner!==field('user_name'))return {changed:true}
  const format=/^data:(image\/[\w.+-]+)(?:;[^;,]+)*;base64,/i.exec(dataUrl)
  if(!format||dataUrl.length===format[0].length)return null
  const raw=atob(dataUrl.slice(format[0].length)),bytes=new Uint8Array(raw.length)
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
  const blob=new Blob([bytes],{type:format[1]})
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
  if(response.status!==200||response.redirected||response.headers.has('content-range')||response.headers.has('retry-after'))return null
  const data = await response.json().catch(() => null)
  // This probe and saveArticle run independently, without module helpers.
  // An outer service error can accompany a stale material or login reply.
  const ret=data?.base_resp?.ret
  const opposed=[0,'0'].includes(ret)?[false,0,'0','false']:[true,1,'1','true']
  const codes=[0,'0',ret,String(ret),Number(ret)]
  const conflict=[data,data?.base_resp].some(row=>row&&(
    opposed.includes(row.ok)||opposed.includes(row.success)||
    [row.statusCode,row.status_code,row.code].some(n=>n!=null&&![0,'0',200,'200'].includes(n))||
    [row.errCode,row.err_code,row.errcode,row.errorCode].some(n=>n!=null&&!codes.includes(n))))
  if(conflict)return {conflict:true}
  return {status: response.status, code: ret, reason: data?.base_resp?.err_msg,
    cdnUrl: data?.cdn_url, fileId: data?.content}
}

async function saveArticle({title, html, excerpt, coverId, coverUrl},token,owner) {
  // history.pushState keeps the document ID. Validate the draft route
  // again after the worker durably marks the submission as pending.
  const page=new URL(location.href)
  const single=(name,value)=>page.searchParams.getAll(name).length===1&&page.searchParams.get(name)===value
  if(page.origin!=='https://mp.weixin.qq.com'||page.pathname!=='/cgi-bin/appmsg'||
    !single('token',token)||!single('type','77')||!single('isNew','1')||
    page.searchParams.has('action')&&!single('action','edit')||
    [...page.searchParams.keys()].some(k=>/^app_?msg_?id$/i.test(k)))return {changed:true}
  if(owner){
    const inline=Array.from(document.scripts,s=>s.textContent).join('\n')
    if(inline.match(/["']?\buser_name["']?\s*:\s*["']([^"']*)["']/)?.[1]!==owner)return {changed:true}
  }
  const query = new URLSearchParams({t: 'ajax-response', sub: 'create', type: '77', token, lang: 'zh_CN'})
  const form = new URLSearchParams({token, lang: 'zh_CN', f: 'json', ajax: '1', AppMsgId: '', count: '1', data_seq: '0',
    operate_from: 'Chrome', isnew: '0', author0: '', writerid0: '0', sourceurl0: '', share_page_type0: '0',
    title0: title, content0: html, digest0: excerpt || '', auto_gen_digest0: excerpt ? '0' : '1',
    fileid0: coverId, cdn_url0: coverUrl, cdn_url_back0: coverUrl})
  const response = await fetch('/cgi-bin/operate_appmsg?' + query, {method: 'POST', body: form, credentials: 'same-origin', signal: AbortSignal.timeout(25000)})
  if(![200,201].includes(response.status)||response.redirected||response.headers.has('content-range')||response.headers.has('retry-after'))return null
  const data = await response.json().catch(() => null)
  // Reject a conflicting receipt before narrowing it to the one public ID.
  // A possibly accepted POST cannot safely be repeated on login recovery.
  const ret=data?.base_resp?.ret
  const opposed=[0,'0'].includes(ret)?[false,0,'0','false']:[true,1,'1','true']
  const codes=[0,'0',ret,String(ret),Number(ret)]
  if([data,data?.base_resp].some(row=>row&&(
    opposed.includes(row.ok)||opposed.includes(row.success)||
    [row.statusCode,row.status_code,row.code].some(n=>n!=null&&![0,'0',200,'200',201,'201'].includes(n))||
    [row.errCode,row.err_code,row.errcode,row.errorCode].some(n=>n!=null&&!codes.includes(n)))))return null
  const ids=[data?.appMsgId,data?.appmsgid].filter(value=>value!=null&&value!==''&&value!==0&&value!=='0')
  if(!ids.every(value=>(typeof value==='string'||Number.isSafeInteger(value))&&String(value)===String(ids[0])))return null
  const digest=data?.digest0??data?.digest
  const compact=value=>value.trim().replace(/\s+/g,' ')
  const mismatch=excerpt&&typeof digest==='string'&&compact(digest)!==compact(excerpt)
  return {ok: response.ok, code: ret, reason: data?.base_resp?.err_msg,
    mediaId: ids[0],...(mismatch?{excerptMismatch:true}:{})}
}

const validCode=value=>(Number.isSafeInteger(value)||typeof value==='string'&&/^-?\d{1,10}$/.test(value))
const validFileId=value=>typeof value==='string'?
  /^\w[\w-]*$/.test(value)&&!/^(?:0+|null|undefined|false|true|nan|none)$/i.test(value):
  Number.isSafeInteger(value)&&value>0

export async function wechatDraft({taskId, title, html, images, cover, excerpt}, report,
  beforeSubmit = async () => {}, onRejected = async () => {}, onConfirmed = async () => {}) {
  const render=articlePicturePlan('公众号',{html,images,cover})
  report(32, '检查公众号登录状态')
  return withAccountPage(async ({target, tabId, token, lock,connect,transfers}) => {
    let coverId = '', coverUrl = ''
    const readAccount=async target=>{
      const value=(await draftScript({target,func:uploadImage,args:[null,token]},6500,'公众号账号页未响应，请稍后重试'))[0]?.result
      if(value?.changed)throw Error('公众号页面已变化，请确认原账号后重试')
      return typeof value==='string'?value:''
    }
    const account=taskId&&await readAccount(target)
    const transfer=transfers(account,images.length,report,async next=>{
      ;({target,tabId,token}=await connect(next))
      return readAccount(target)
    })
    const cache=await uploadCache('wechat',taskId,account,false,{deferWrites:true})
    const assets=articleImageBatch('公众号',images.length)
    const uploadedIds=new Map(),urls=new Map()
    const sameAccount=async page=>{
      if(!account)return
      const current=await readAccount(page)
      if(!current)throw new Error('未能确认公众号账号，请检查登录状态后重试')
      if(current!==account){
        await cache.clear()
        throw new Error('公众号账号已切换，请切回原账号后重试')
      }
    }
    for (const [index, {marker, source}] of images.entries()) {
      lock()
      const label = '第 ' + (index + 1) + '/' + images.length + ' 张图片'
      report(40 + Math.floor(40 * index / images.length), '上传' + label)
      const dataUrl = await readImage(source, label)
      const digest=await imageDigest(dataUrl)
      const known=assets.get(digest)
      const asset=known&&(cover!==marker||validFileId(known.fileId))?known:await cache.use(dataUrl,async()=>{
        const [upload] = await transfer(index,()=>draftScript({target, func: uploadImage, args: [dataUrl,token,account||null]},35000,'上传' + label + '超时'))
          .catch(error => {if(error.pageTimeout)throw error;throw new Error('上传' + label + '中断，请检查公众号连接')})
        const result = upload?.result
        if(result?.changed)throw Error('公众号账号或页面已切换，未上传' + label + '，请切回原账号后重试')
        if(result?.conflict)throw Error('公众号未确认' + label + '上传结果，已停止写入，请稍后重试此平台')
        if (!result || !validCode(result.code)) throw new Error('上传' + label + '未收到微信回执')
        if (![0,'0'].includes(result.code)) throw refused('上传' + label, Number(result.code), result.reason)
        if (result.status !== 200 || typeof result.cdnUrl!=='string'|| !/^https?:\/\/[^\s/]+\/[^\s]+$/i.test(result.cdnUrl)) throw new Error('公众号未返回' + label + '的地址')
        if(cover===marker&&!validFileId(result.fileId))throw new Error('公众号未返回封面编号')
        await sameAccount(target)
        return {url:result.cdnUrl,fileId:validFileId(result.fileId)?result.fileId:undefined}
      },cover===marker?'cover':'body')
      try{
        assets.record(digest,asset,index+1)
        if(cover===marker&&!validFileId(asset.fileId))throw new Error('公众号未返回封面编号')
        // The cover is saved by material ID as well as URL. A stale ID
        // shared with a different body image could select the wrong file.
        if(cover&&validFileId(asset.fileId)){
          const id=String(asset.fileId)
          const previous=uploadedIds.get(id)
          const shared=previous&&previous.digest!==digest
          if(shared&&(previous.cover||cover===marker))throw Error('公众号封面编号与正文图片重复，已停止写入')
          uploadedIds.set(id,{digest:shared?null:digest,cover:previous?.cover||cover===marker})
        }
      }catch(error){
        // An older cached first link may be the stale one. Do not let a
        // later retry reuse either side of an ambiguous pair.
        await cache.clear()
        throw error
      }
      await cache.flush()
      urls.set(marker,asset.url)
      if (cover === marker) {
        coverId = asset.fileId
        coverUrl = asset.url
      }
    }
    assets.assertFresh({permanent:true})
    const content=render(urls).html
    report(84, '打开公众号图文编辑器')
    const editor = await loadEditor(tabId, token)
    await sameAccount(editor)
    assets.assertFresh()
    report(88, '保存公众号草稿')
    lock()
    await beforeSubmit()
    const [saved] = await draftScript({target: editor, func: saveArticle, args: [{title, html:content, excerpt: excerpt || '', coverId, coverUrl},token,account||null]},35000,uncertain)
      .catch(() => {throw new Error(uncertain)})
    const result = saved?.result
    if(result?.changed){
      await onRejected()
      throw Error('公众号账号或页面已切换，尚未提交正文，请切回原账号后重试')
    }
    if (result?.ok===true && result.mediaId==null && validCode(result.code) && Number(result.code) !== 0) {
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
  if(current.origin!=='https://mp.weixin.qq.com'||!document.body)return false
  const visible=el=>el.getClientRects().length&&!el.closest('[hidden],[aria-hidden=true],[inert],article,[contenteditable],#js_content,.rich_media_content')&&
    getComputedStyle(el).visibility==='visible'
  const notices=[...document.querySelectorAll('[role=alert],[role=dialog],.weui-desktop-dialog')].filter(visible).map(el=>el.textContent).join(' ')
  if(/访问受限|安全验证|人机验证/.test(document.title+' '+notices)||
    [...document.querySelectorAll('iframe[src*="/captcha"],#challenge-running')].some(visible))return 'challenge'
  const login=[...document.querySelectorAll('.login__type__container,.login__panel,.login__type__container__scan,#loginForm,.login__qrcode,.login__account,input[type=password]')].some(visible)||
    [...document.querySelectorAll('h1,h2,h3,button,span,div')].some(el=>!el.childElementCount&&
      /^(?:微信扫码登录|扫码登录|扫描二维码登录|使用微信扫一扫|登录公众号|账号登录|请重新登录|请先登录)$/.test(el.textContent.trim())&&visible(el))
  if(login)return 'login'
  if(token===undefined||current.pathname!=='/cgi-bin/appmsg'||
     current.searchParams.getAll('token').length!==1||current.searchParams.getAll('appmsgid').length!==(mediaId?1:0)||
     current.searchParams.get('token')!==token||(current.searchParams.get('appmsgid')||'')!==mediaId)return false
  // A new draft is created by operate_appmsg. The blank writer does not
  // need to mount its rich-text iframe to accept the draft-only request.
  if(!mediaId)return current.searchParams.get('isNew')==='1'&&current.searchParams.get('type')==='77'&&
    document.readyState!=='loading'&&!/扫码登录|请重新登录|无操作权限|请先登录/.test(document.body.innerText||'')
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
    const [editor] = await inspectPage({target: {tabId}, func: inspectEditor, args: [mediaId, title, token]})
    if(editor?.result==='challenge')throw new Error(challenge)
    if(editor?.result==='login'&&i>=12)throw new Error(loginMessage)
    if (editor?.documentId && editor.result===true) return {tabId, documentIds: [editor.documentId]}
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
  return withAccountPage(async ({tabId, token, reveal, lock}) => {
    const target=await loadEditor(tabId, token, mediaId, title)
    lock()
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
