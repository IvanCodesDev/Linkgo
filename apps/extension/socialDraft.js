import {withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'

const infoq = 'https://xie.infoq.cn'
const zhihu = 'https://zhuanlan.zhihu.com'
const redEditor = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function request(url, options) {
  const response = await fetch(url, {...options, credentials: 'include', signal: AbortSignal.timeout(30000)})
  if (response.status === 401 || /login|signin/.test(new URL(response.url || url).pathname)) throw new Error('请登录目标平台并确认账号有写作权限')
  if (response.status === 403) throw new Error('目标平台拒绝操作，请检查账号写作权限')
  if (!response.ok) throw new Error('目标平台请求失败（HTTP ' + response.status + '）')
  return response
}

function json(method, fields) {
  return {method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(fields)}
}

async function infoqApi(path, data) {
  const response = await request(infoq + path, json('POST',data))
  const result = await response.json()
  if (result.code !== 0) throw new Error('InfoQ 拒绝草稿请求，请检查登录状态和写作权限')
  return result.data
}

async function draftId(platform, taskId, create) {
  if (!/^[\w-]{1,80}$/.test(taskId || '')) throw new Error('缺少分发任务编号')
  const key = 'draft:' + platform + ':' + taskId
  const saved = (await chrome.storage.local.get(key))[key]
  if (saved) return saved
  const id = String(await create())
  if (!/^[1-9]\d*$/.test(id)) throw new Error('未收到有效草稿编号，请先核对平台草稿箱')
  await chrome.storage.local.set({[key]:id})
  return id
}

async function prepare(article, report) {
  let html = article.html
  const embedded = article.images.filter(image => html.includes(image.marker))
  for (const [i, image] of embedded.entries()) {
    report(35 + Math.floor(40*i/embedded.length), '处理图片 ' + (i+1) + '/' + embedded.length)
    let url = image.source
    if (article.platform === 'zhihu') {
      let body
      if (/^https:\/\//.test(url)) {
        body = new URLSearchParams({source:'article',url})
      } else {
        const blob = await (await fetch(await imageData(url))).blob()
        body = new FormData()
        body.set('source','article')
        body.set('picture',blob,'figure.' + blob.type.split('/')[1])
      }
      const response = await request(zhihu + '/api/uploaded_images',{method:'POST',body})
      const data = await response.json()
      const dest = new URL(data.src || '', zhihu)
      if (dest.protocol !== 'https:' || !/^(?:[\w-]+\.)*zhimg\.com$|^pic-private\.zhihu\.com$/.test(dest.hostname)) throw new Error('知乎未确认图片转存')
      url = dest.href
    } else if (/^https:\/\/([\w-]+\.)*csdnimg\.cn\//i.test(url)) {
      url = await imageData(url)
    }
    if (!/^(https:\/\/|data:image\/)/i.test(url)) throw new Error('正文图片地址无效')
    html = html.replaceAll('src="' + image.marker + '"', () => 'src="' + url.replaceAll('&','&amp;').replaceAll('"','&quot;') + '"')
  }
  return html
}

async function zhihuDraft(article, html, report) {
  report(80,'创建知乎文章草稿')
  const id = await draftId('zhihu',article.taskId,async () => {
    const response = await request(zhihu+'/api/articles/drafts',json('POST',{title:article.title,content:html,delta_time:0}))
    const raw = await response.text()
    const data = JSON.parse(raw)
    // Article identifiers can exceed Number.MAX_SAFE_INTEGER.
    const exact = typeof data.id === 'number' && !Number.isSafeInteger(data.id) ?
      raw.match(/"id"\s*:\s*(\d+)\s*[,}]/)?.[1] : data.id
    return exact
  })
  report(93,'保存知乎文章正文')
  await request(zhihu+'/api/articles/'+id+'/draft',json('PATCH',{title:article.title,content:html}))
  return {url:zhihu+'/p/'+id+'/edit'}
}

async function pageCall(tab, url, func, args) {
  const expected = new URL(url)
  for (let i=0;i<90;i++) {
    await wait(250)
    const current = await chrome.tabs.get(tab.id)
    if (current.status !== 'complete' || current.url === 'about:blank') continue
    if (!current.url || new URL(current.url).origin !== expected.origin || /login|signin/.test(new URL(current.url).pathname)) throw new Error('请在当前浏览器登录目标平台')
    if (new URL(current.url).pathname !== expected.pathname) throw new Error('目标平台未打开指定编辑页，请检查登录状态和创作权限')
    const [response] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func,args})
    if (!response?.result || response.result.error) throw new Error(response?.result?.error || '未收到编辑器确认')
    return response.result
  }
  throw new Error('编辑页加载超时')
}

// Serialized by Chrome. Use the platform's editor and its normal save flow.
async function editRich(platform, mode, title, html, wantedId) {
  try {
    if (location.origin !== (platform === 'xiaohongshu' ? 'https://creator.xiaohongshu.com' : 'https://xie.infoq.cn')) return {error:'目标编辑页已改变，已停止写入'}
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
    const button = (labels,scope=document) => [...scope.querySelectorAll('button,[role=button],a,.btn,.new-btn,.save-btn,.tab,.draft-btn')].find(el=>visible(el)&&labels.includes(el.textContent.trim()))
    const red = platform==='xiaohongshu'
    const fields = () => {
      const input = document.querySelector('textarea[placeholder*="标题"],input[placeholder*="标题"],.title-input input,input.article-title')
      const editor = document.querySelector('.ProseMirror[contenteditable=true],.gk-editor [contenteditable=true]')
      return visible(input)&&visible(editor)?{input,editor}:null
    }
    let uid
    async function matchingDrafts() {
      const databases = await indexedDB.databases()
      if (!databases.some(d=>d.name==='draft-database-v1')) return []
      return new Promise((resolve,reject)=>{
        const open=indexedDB.open('draft-database-v1')
        open.onerror=()=>reject(new Error('无法读取小红书本地草稿箱'))
        open.onsuccess=()=>{
          const db=open.result
          if (!db.objectStoreNames.contains('article-draft')) {db.close();resolve([]);return}
          const tx=db.transaction('article-draft','readonly')
          const store=tx.objectStore('article-draft')
          const cursor=store.index('uid').openCursor(IDBKeyRange.only(uid))
          const ids=[]
          cursor.onsuccess=()=>{
            const c=cursor.result
            if (!c) return
            if (c.value?.content?.articleStore?.articleTitle===title) ids.push(String(c.primaryKey))
            c.continue()
          }
          tx.oncomplete=()=>{db.close();resolve(ids)}
          tx.onerror=()=>{db.close();reject(new Error('读取小红书草稿失败'))}
        }
      })
    }
    let before=[]
    if (red) {
      const user=await fetch('/api/galaxy/user/info',{credentials:'same-origin',signal:AbortSignal.timeout(10000)}).then(r=>r.json())
      uid=user?.data?.userId
      if (!uid) return {error:'请登录小红书创作服务平台'}
      before=await matchingDrafts()
      if (mode==='open') {
        if (!before.includes(wantedId)) return {error:'当前账号和浏览器中找不到这篇小红书本地草稿'}
        const draftTab=await until(()=>button(['草稿箱','草稿']),3500)
        draftTab?.click()
        const articleTab=button(['长文','长文笔记'])
        articleTab?.click()
        const entry=await until(()=>{
          const rows=[...document.querySelectorAll('.draft-item,.draft-card,[data-draft-id]')].filter(row=>visible(row)&&row.innerText.split('\n').some(s=>s.trim()===title))
          const exact=rows.find(row=>row.dataset.draftId===wantedId)
          if (exact || before.length!==1) return exact
          if (rows.length===1) return rows[0]
          const labels=[...document.querySelectorAll('span,p,h3,h4,div')].filter(el=>!el.children.length&&visible(el)&&el.textContent.trim()===title)
          if (labels.length!==1) return null
          let parent=labels[0].parentElement
          for(let depth=0;depth<4 && parent;depth++,parent=parent.parentElement) {
            if (button(['编辑','继续编辑'],parent)) return parent
          }
          return null
        })
        if (!entry) return {error:'未能唯一定位这篇小红书草稿，请在已打开的草稿箱核对'}
        ;(button(['编辑','继续编辑'],entry)||entry.querySelector('[title="编辑"]')||entry).click()
        if (!await until(()=>fields()?.input.value===title)) return {error:'未能确认小红书已打开指定长文编辑页'}
        return {opened:true}
      }
      if (!fields()) (await until(()=>button(['新的创作','新建长文','写长文'])))?.click()
    }
    const form=await until(fields)
    if (!form) return {error:'编辑器未就绪，请检查登录状态和创作权限'}
    const {input,editor}=form
    const source=new DOMParser().parseFromString(html,'text/html').body
    const normalize=s=>s.replace(/\s+/g,'')
    const signature=el=>[normalize(el.textContent),...Array.from(el.querySelectorAll('h1,h2,h3,h4,h5,h6,pre,img'),n=>n.tagName)].join('|')
    const expected=signature(source)
    const matches=()=>input.value===title && signature(editor)===expected &&
      [...editor.querySelectorAll('img')].every(img=>/^(https:\/\/|data:image\/)/i.test(img.getAttribute('src')||''))
    if (mode==='verify') return await until(matches,8000)?{ok:true}:{error:'重开 InfoQ 草稿后，标题、正文或图片与原稿不一致'}
    if (matches() && !red) return {ok:true}
    if (input.value.trim() || editor.textContent.trim() || editor.querySelector('img')) return {error:'编辑页已有其他内容，已停止写入'}
    if (input.maxLength>0 && title.length>input.maxLength) return {error:'标题超过平台长度限制'}
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,title)
    input.dispatchEvent(new Event('input',{bubbles:true}))
    const data=new DataTransfer()
    data.setData('text/html',html)
    data.setData('text/plain',source.textContent)
    editor.focus()
    editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
    if (!await until(matches)) return {error:'平台编辑器未完整接收正文、标题层级或图片，请检查后台编辑页'}
    if (!red) {
      button(['保存草稿','保存'])?.click()
      return {ok:true}
    }
    const save=await until(()=>button(['暂存离开','保存草稿']))
    if (!save) return {error:'未找到小红书暂存按钮'}
    save.click()
    const id=await until(async()=>{
      const ids=(await matchingDrafts()).filter(id=>!before.includes(id))
      return ids.length===1?ids[0]:null
    })
    return id?{mediaId:id}:{error:'未收到本次小红书长文的草稿编号，请先核对草稿箱'}
  } catch {return {error:'无法确认平台草稿状态，请检查登录状态及草稿箱'}}
}

export async function socialDraft(article,report) {
  const html=await prepare(article,report)
  if (article.platform==='zhihu') return zhihuDraft(article,html,report)
  let url=redEditor
  if (article.platform==='infoq') {
    report(77,'创建 InfoQ 草稿')
    const account=await infoqApi('/public/v1/user/get_user',{})
    if (!account?.uid) throw new Error('请登录 InfoQ 写作社区')
    if (Number(account.is_author)<2) throw new Error('当前 InfoQ 账号尚未开通作者权限')
    const id=await draftId('infoq',article.taskId,async()=>(await infoqApi('/api/v1/draft/create',{})).id)
    url=infoq+'/draft/'+id
  }
  report(83,'写入平台草稿编辑器')
  return withDraftTab(url, async tab=>{
    const args=[article.platform,'write',article.title,html,'']
    const result=await pageCall(tab,url,editRich,args)
    if (article.platform==='infoq') {
      report(94,'核对 InfoQ 已保存正文')
      // Check a separate copy so an autosave delay cannot discard the original.
      let confirmed=false
      for(let i=0;i<3 && !confirmed;i++) {
        await wait(1800)
        try {await withDraftTab(url, check=>pageCall(check,url,editRich,['infoq','verify',article.title,html,'']));confirmed=true}
        catch(error){if(i===2)throw error}
      }
    }
    return article.platform==='infoq'?{url}:result
  })
}

export async function openRedDraft(id,title,windowId) {
  if(typeof title!=='string'||typeof id!=='string'||!id||id.length>160)throw new Error('缺少小红书草稿编号')
  return withDraftTab(redEditor,async (tab,reveal)=>{
    const result=await pageCall(tab,redEditor,editRich,['xiaohongshu','open',title,'',id])
    await reveal(windowId)
    return result
  })
}
