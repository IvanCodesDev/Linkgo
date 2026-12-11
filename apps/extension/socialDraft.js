import {withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'

const infoq = 'https://xie.infoq.cn'
const zhihu = 'https://zhuanlan.zhihu.com'
const redEditor = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function prepare(article,report) {
  let html=article.html
  const embedded=article.images.filter(image=>html.includes(image.marker))
  for(const [i,image] of embedded.entries()){
    report(35+Math.floor(40*i/embedded.length),'准备正文图片 '+(i+1)+'/'+embedded.length)
    const url=/^https:\/\/([\w-]+\.)*csdnimg\.cn\//i.test(image.source)?await imageData(image.source):image.source
    if(!/^(https:\/\/|data:image\/)/i.test(url))throw new Error('正文图片地址无效')
    html=html.replaceAll('src="'+image.marker+'"',()=> 'src="'+url.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"')
  }
  return html
}

// Use the same author entry that is displayed to a signed-in InfoQ writer.
async function enterInfoq() {
  const visible=el=>el.getClientRects().length>0
  for(let i=0;i<40;i++){
    const actions=[...document.querySelectorAll('a,button,[role=button],.write-btn,span,div')].filter(el=>visible(el)&&el.children.length<4)
    const label=el=>el.textContent.replace(/[\uE000-\uF8FF\s]/g,'')
    if(actions.some(el=>label(el)==='登录'))return {error:'请登录 InfoQ 写作社区'}
    const writers=actions.filter(el=>/^(写点什么|立即创作|开始创作|写文章|写作)$/.test(label(el)))
    const create=writers.find(el=>!writers.some(child=>child!==el&&el.contains(child)))
    if(create){
      if(create.target==='_blank')create.target='_self'
      create.click()
      return {started:true}
    }
    if(actions.some(el=>/申请成为作者|申请入驻/.test(el.textContent)))return {error:'当前 InfoQ 账号尚未开通作者权限'}
    await new Promise(resolve=>setTimeout(resolve,250))
  }
  return {error:'InfoQ 首页未提供写文章入口'}
}

async function pageCall(tab, url, func, args) {
  const expected = new URL(url)
  for (let i=0;i<90;i++) {
    await wait(250)
    const current = await chrome.tabs.get(tab.id)
    if (current.pendingUrl||current.url==='about:blank')continue
    if (!current.url)throw new Error('平台离开了授权的写作域名，无法确认当前页面')
    const dest=new URL(current.url)
    if (/^\/(?:login|signin)(?:\/|$)/.test(dest.pathname)||dest.hostname==='account.geekbang.org')throw new Error('请在当前浏览器登录目标平台')
    if(dest.origin!==expected.origin)throw new Error('平台没有返回指定站点的写作页')
    if (dest.pathname!==expected.pathname && !(expected.origin===zhihu&&expected.pathname==='/write'&&/^\/p\/\d+\/edit$/.test(dest.pathname)))throw new Error('平台未打开指定编辑页')
    const [response] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func,args})
    if(expected.origin===zhihu && func===editRich && (response?.result?.error || args[1]==='write')){
      const [check]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:zhihuSaveReceipt})
      if(check?.result?.error)throw new Error(check.result.error)
    }
    if (!response?.result || response.result.error) throw new Error(response?.result?.error || '未收到编辑器确认')
    return response.result
  }
  throw new Error('编辑页加载超时')
}

// Serialized by Chrome. Use the platform's editor and its normal save flow.
async function editRich(platform, mode, title, html, wantedId) {
  try {
    if(location.origin!==({xiaohongshu:'https://creator.xiaohongshu.com',zhihu:'https://zhuanlan.zhihu.com',infoq:'https://xie.infoq.cn'})[platform]) return {error:'目标编辑页已改变，已停止写入'}
    const pause = ms => new Promise(resolve=>setTimeout(resolve,ms))
    async function until(read, timeout=15000) {
      const end = Date.now()+timeout
      do {
        const result = await read()
        if (result) return result
        await pause(200)
      } while (Date.now()<end)
      return null
    }
    const visible = el => el && el.getClientRects().length && !el.disabled
    const button = (labels,scope=document) => [...scope.querySelectorAll('button,[role=button],a,.btn,.new-btn,.save-btn,.tab,.draft-btn,span,div')].find(el=>visible(el)&&labels.includes(el.textContent.trim()) && (el.matches('button,a,[role=button]') || !el.children.length))
    const red = platform==='xiaohongshu'
    const fields = () => {
      const input = [...document.querySelectorAll('textarea[placeholder*="标题"],input[placeholder*="标题"],.title-input input,input.article-title')].find(visible)
      const selector=platform==='zhihu'?'.public-DraftEditor-content[contenteditable=true]':'.ProseMirror[contenteditable=true],.gk-editor [contenteditable=true],.tiptap[contenteditable=true]'
      const editor=[...document.querySelectorAll(selector)].find(visible)
      return visible(input)&&visible(editor)?{input,editor}:null
    }
    // A saved long article appears as an Edit card in the creator's Recent Drafts.
    // Use that UI and read the document back, including on retries of an older task.
    const source=new DOMParser().parseFromString(html,'text/html').body
    const normalize=s=>s.replace(/[\s\u200b\ufeff]+/g,'')
    const signature=el=>[normalize(el.textContent),...Array.from(el.querySelectorAll('h1,h2,h3,h4,h5,h6,pre,img'),n=>n.tagName)].join('|')
    async function fingerprint(value){
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
      return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    }
    const expected=signature(source)
    let uid
    function redCard(){
      const cards=[...document.querySelectorAll('button,[role=button],.draft-item,.draft-card,[data-draft-id]')].filter(el=>{
        if(!visible(el))return false
        const label=el.getAttribute('aria-label')||''
        return (el.innerText||'').split('\n').some(line=>line.trim()===title) ||
          label.startsWith(title+' ') && (label.includes('编辑')||label.includes('保存'))
      })
      const rows=cards.filter(el=>!cards.some(other=>other!==el&&other.contains(el)))
      if(rows.length>1)throw new Error('小红书中有多篇同名草稿，无法唯一确认本次稿件')
      return rows[0]
    }
    async function openCard(row){
      const legacy=typeof wantedId==='string'&&wantedId
      if(legacy && row.dataset.draftId!==wantedId){
        const stored=await new Promise(resolve=>{
          const req=indexedDB.open('draft-database-v1')
          req.onupgradeneeded=()=>req.transaction.abort()
          req.onerror=()=>resolve(null)
          req.onsuccess=()=>{
            const db=req.result
            if(!db.objectStoreNames.contains('article-draft')){db.close();resolve(null);return}
            const read=db.transaction('article-draft').objectStore('article-draft').get(wantedId)
            read.onsuccess=()=>{db.close();resolve(read.result)}
            read.onerror=()=>{db.close();resolve(null)}
          }
        })
        if(stored?.uid!==uid || stored.content?.articleStore?.articleTitle!==title)throw new Error('无法确认历史小红书草稿编号')
      }
      const edit=button(['编辑','继续编辑'],row)||row.querySelector('[aria-label="编辑"],[title="编辑"]')||row
      edit.click()
      const doc=await until(()=>{const f=fields();return f?.input.value===title&&f})
      if(!doc)throw new Error('未能打开该标题对应的小红书长文')
      const hash=await fingerprint(signature(doc.editor))
      const required=wantedId?.hash||(!legacy&&await fingerprint(expected))
      if(required&&hash!==required)throw new Error('小红书草稿标题相同，但重开后的正文与本次稿件不一致')
      return {opened:true,uid,hash}
    }
    if(red){
      const response=await fetch('/api/galaxy/user/info',{credentials:'same-origin',signal:AbortSignal.timeout(10000)})
      if(response.status===401)return {error:'请登录小红书创作服务平台'}
      const user=await response.json()
      uid=user?.data?.userId
      if(!uid)return {error:/未登录|请.*登录/.test(user?.msg||user?.message||'')?'请登录小红书创作服务平台':'小红书未返回当前创作者账号信息'}
      if(wantedId?.uid && uid!==wantedId.uid)return {error:'当前小红书账号与保存草稿的账号不同'}
      const createLabels=['开始写作','新的创作','新建长文','开始创作']
      let row=await until(redCard,3000)
      if(!row&&(mode==='open'||mode==='recover')){
        const box=[...document.querySelectorAll('button,[role=button],a,span')].find(el=>visible(el)&&/^草稿箱(?:\s*[（(]\d+[）)])?$/.test(el.textContent.trim()))
        box?.click()
        button(['长文','长文笔记'])?.click()
        row=await until(redCard,6000)
      }
      if(row)return await openCard(row)
      if(mode==='open'||mode==='recover')return {error:'最近草稿中未找到本次小红书长文，请核对平台草稿箱'}
      if(!fields()){
        const create=await until(()=>button(createLabels)||fields())
        if(create instanceof Element)create.click()
      }
    }
    const form=await until(()=>{
      if(platform==='zhihu'){
        const login=[...document.querySelectorAll('input[type=password],.SignFlow,.SignFlowHomepage')].some(visible)
        if(login)throw new Error('请登录知乎后继续分发')
      }
      return fields()
    })
    if (!form) return {error:({infoq:'InfoQ',zhihu:'知乎',xiaohongshu:'小红书'})[platform]+' 编辑器未就绪，未找到标题栏和正文输入区'}
    const {input,editor}=form
    const matches=()=>input.value===title && signature(editor)===expected &&
      [...editor.querySelectorAll('img')].every(img=>/^(https:\/\/|data:image\/)/i.test(img.getAttribute('src')||''))
    if(mode==='verify')return await until(matches,8000)?{ok:true}:{error:'重开草稿后，标题、正文或图片与原稿不一致'}
    if (matches() && !red) return {ok:true}
    if (input.value.trim() || editor.textContent.trim() || editor.querySelector('img')) return {error:'编辑页已有其他内容，已停止写入'}
    if (input.maxLength>0 && title.length>input.maxLength) return {error:'标题超过平台长度限制'}
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,title)
    input.dispatchEvent(new Event('input',{bubbles:true}))
    if(platform==='zhihu'){
      await pause(350)
      const prompt=[...document.querySelectorAll('[role=dialog],.Modal,[aria-modal=true]')]
        .some(el=>visible(el)&&/绑定手机号后|设置手机号/.test(el.innerText))
      if(prompt)return {error:'知乎要求绑定手机号后才能保存本次草稿。请在知乎完成绑定，再重试此平台。'}
    }
    const data=new DataTransfer()
    data.setData('text/html',html)
    data.setData('text/plain',source.textContent)
    editor.focus()
    editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
    if (!await until(matches)) return {error:'平台编辑器未完整接收正文、标题层级或图片，请检查后台编辑页'}
    if (!red) {
      editor.blur()
      if(platform==='infoq')button(['保存草稿','保存'])?.click()
      return {ok:true}
    }
    const save=await until(()=>button(['暂存离开','保存草稿']))
    if (!save) return {error:'未找到小红书暂存按钮'}
    save.click()
    const row=await until(redCard)
    if(!row)return {error:'小红书已执行暂存，未收到草稿卡片，请核对平台草稿箱'}
    return await openCard(row)
  } catch(error){return {error:error instanceof Error?error.message:'无法确认平台草稿状态，请核对草稿箱'}}
}

// Observe only the official editor's own save operation. Some versions keep /write
// in the address bar after autosave. The returned id is still verified in a fresh tab.
function zhihuSaveReceipt(){
  const dialogs=[...document.querySelectorAll('[role=dialog],[aria-modal=true],.Modal,.Modal-wrapper')]
  if(dialogs.some(el=>el.getClientRects().length&&/设置手机号|绑定手机号后/.test(el.innerText)&&/验证码/.test(el.innerText))){
    return {error:'知乎要求绑定手机号后才能保存本次草稿。请在知乎完成绑定，再重试此平台。'}
  }
  const attempts=performance.getEntriesByType('resource').filter(entry=>{
    const url=new URL(entry.name)
    return ['https://www.zhihu.com','https://zhuanlan.zhihu.com'].includes(url.origin) &&
      /\/articles\/(?:drafts(?:\/\d+)?|\d+\/draft)(?:\/|$)/.test(url.pathname)
  })
  const latest=attempts.at(-1)
  if(latest?.responseStatus===401)return {error:'请登录知乎后继续分发'}
  if(latest?.responseStatus>=400)return {error:'知乎编辑器保存草稿失败（HTTP '+latest.responseStatus+'）'}
  const ids=new Set(attempts.filter(entry=>!entry.responseStatus||entry.responseStatus>=200&&entry.responseStatus<300)
    .map(entry=>new URL(entry.name).pathname.match(/\/articles\/(?:drafts\/(\d+)|(\d+)\/draft)\/?$/))
    .filter(Boolean).map(match=>match[1]||match[2]))
  if(ids.size===1)return {url:location.origin+'/p/'+[...ids][0]+'/edit'}
  const href=[...document.querySelectorAll('link[rel=canonical],a[rel=canonical]')].map(el=>el.href).find(value=>/^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+\/edit\/?$/.test(value))
  return href?{url:href}:{}
}

// Consult only an already-open article editor. Return the account requirement,
// never a draft id from another tab or the contents of a verification field.
export async function openZhihuRequirement(){
  const tabs=await chrome.tabs.query({url:'https://zhuanlan.zhihu.com/*'})
  for(const tab of tabs){
    if(!tab.url||!/^\/(?:write|p\/\d+\/edit)\/?$/.test(new URL(tab.url).pathname))continue
    try{
      const [read]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:zhihuSaveReceipt})
      if(read?.result?.error?.startsWith('知乎要求绑定手机号'))return read.result.error
    }catch{ /* The author may have closed the tab. */ }
  }
}

export async function socialDraft(article,report) {
  if(article.platform==='zhihu'){
    const requirement=await openZhihuRequirement()
    if(requirement)throw new Error(requirement)
  }
  const html=await prepare(article,report)
  if(article.platform==='xiaohongshu'){
    report(81,'打开小红书长文编辑器')
    const key='red-editor:'+article.taskId
    const saved=(await chrome.storage.local.get(key))[key]
    return withDraftTab(redEditor,async tab=>{
      const mode=article.verifyOnly||saved?'recover':'write'
      const result=await pageCall(tab,redEditor,editRich,['xiaohongshu',mode,article.title,html,saved||null])
      if(!result.opened||!result.hash)throw new Error('小红书未确认草稿正文')
      await chrome.storage.local.set({[key]:{uid:result.uid,hash:result.hash}})
      return {mediaId:'local-'+article.taskId}
    })
  }
  const isInfoq=article.platform==='infoq'
  const key='editor:'+article.platform+':'+article.taskId
  const oldKey='draft:'+article.platform+':'+article.taskId
  const previous=await chrome.storage.local.get([key,oldKey])
  const oldId=String(previous[oldKey]??'')
  const stored=previous[key]||(/^[1-9]\d*$/.test(oldId)?(isInfoq?infoq+'/draft/'+oldId:zhihu+'/p/'+oldId+'/edit'):'')
  const pattern=isInfoq?/^https:\/\/xie\.infoq\.cn\/draft\/\d+\/?$/:/^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+\/edit\/?$/
  const entry=stored&&pattern.test(stored)?stored:isInfoq?infoq+'/':zhihu+'/write'
  return withDraftTab(entry,async tab=>{
    report(79,'打开文章编辑器')
    if(isInfoq && entry===infoq+'/')await pageCall(tab,entry,enterInfoq,[])
    async function editorUrl(allowNew){
      for(let i=0;i<100;i++){
        const page=await chrome.tabs.get(tab.id)
        if(page.url){
          const dest=new URL(page.url)
          if(/^\/(?:signin|login)(?:\/|$)/.test(dest.pathname)||dest.hostname==='account.geekbang.org')throw new Error('请登录'+(isInfoq?' InfoQ 写作社区':'知乎'))
          const address=dest.origin+dest.pathname
          if(pattern.test(address)||allowNew&&!isInfoq&&address===zhihu+'/write')return address
          if(!allowNew&&!isInfoq&&address===zhihu+'/write'&&i%5===4){
            const receipt=await pageCall(tab,address,zhihuSaveReceipt,[])
            if(receipt.url&&pattern.test(receipt.url))return receipt.url
          }
        }
        await wait(300)
      }
      throw new Error(allowNew?'平台未打开文章写作页':'编辑器已接收正文，未返回草稿编辑地址，请核对平台草稿箱')
    }
    const page=await editorUrl(true)
    if(pattern.test(page))await chrome.storage.local.set({[key]:page})
    report(84,'写入标题和正文')
    await pageCall(tab,page,editRich,[article.platform,'write',article.title,html,''])
    const url=await editorUrl(false)
    await chrome.storage.local.set({[key]:url})
    report(94,'重开并核对已保存的稿件')
    for(let i=0;i<3;i++){
      await wait(1800)
      try{
        await withDraftTab(url,check=>pageCall(check,url,editRich,[article.platform,'verify',article.title,html,'']))
        return {url}
      }catch(error){if(i===2)throw error}
    }
  })
}

export async function openRedDraft(id,title,windowId) {
  if(typeof title!=='string'||typeof id!=='string'||!id||id.length>160)throw new Error('缺少小红书草稿编号')
  return withDraftTab(redEditor,async (tab,reveal)=>{
    const key='red-editor:'+id.slice(6)
    const receipt=id.startsWith('local-')?(await chrome.storage.local.get(key))[key]:id
    if(!receipt)throw new Error('当前浏览器中没有这篇小红书草稿的回执')
    const result=await pageCall(tab,redEditor,editRich,['xiaohongshu','open',title,'',receipt])
    await reveal(windowId)
    return result
  })
}
