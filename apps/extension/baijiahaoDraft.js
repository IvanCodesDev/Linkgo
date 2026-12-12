import {withDraftTab} from './draftTabs.js'
import {prepareToutiaoHtml} from './toutiaoHeadings.js'
import {imageData} from './imageData.js'
import {uploadCache} from './uploadCache.js'
import {coverInEditor} from './baijiahaoCover.js'

const editor='https://baijiahao.baidu.com/builder/rc/edit?type=news'
const login='请先登录百家号后继续分发'
const uncertain='百家号未确认保存，请先核对平台草稿箱'

async function findEditor(id,uniqueActive=false){
  const tabs=await chrome.tabs.query({url:'https://baijiahao.baidu.com/builder/rc/edit*'})
  const matches=tabs.filter(tab=>{
    if(!tab.url || tab.discarded || Boolean(tab.incognito)!==Boolean(chrome.extension?.inIncognitoContext))return false
    const {origin,pathname,searchParams}=new URL(tab.url)
    return origin==='https://baijiahao.baidu.com' && pathname==='/builder/rc/edit' &&
      searchParams.get('type')==='news' && searchParams.get('article_id')===id
  })
  const active=matches.filter(tab=>tab.active)
  if(uniqueActive)return active.length===1?active[0]:undefined
  return active[0]??matches[0]
}

export async function setBaijiahaoCover(id,title,source,openOnly=false,windowId){
  if(!/^[1-9]\d{0,24}$/.test(id)||!title?.trim()||!source)throw new Error('缺少草稿编号、标题或封面')
  const url=editor+'&article_id='+id
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const run=async(tab,data,fillOnly=false)=>{
    // A newly created tab can still contain about:blank. Wait for its exact ID.
    for(let n=0;n<100;n++){
      const page=await chrome.tabs.get(tab.id)
      if(page.url&&/\/login\b|^https:\/\/passport\.baidu\.com\//.test(page.url))throw new Error(login)
      if(page.url?.startsWith(editor.split('?')[0])){
        const parsed=new URL(page.url)
        if(parsed.searchParams.get('article_id')!==id||parsed.searchParams.get('type')!=='news')throw new Error('百家号未打开指定稿件')
        const [response]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:coverInEditor,args:[{id,title,data,fillOnly}]})
        if(!response?.result?.src)throw new Error(response?.result?.error||'未读到封面图片')
        return response.result
      }
      await wait(300)
    }
    throw new Error('百家号封面编辑页未就绪')
  }
  const data=await imageData(source)
  const fill=async tab=>{
    const selected=await run(tab,data,openOnly)
    if(selected.saveClicked)await wait(2000)
    return selected
  }
  // Only an explicit repair request can use an already open, visible editor.
  // Background delivery always owns its tab and never changes the active tab.
  const existing=!openOnly&&Number.isInteger(windowId)?await findEditor(id,true):null
  const selected=openOnly
    ?await fill(await chrome.tabs.create({url,active:true,...(Number.isInteger(windowId)?{windowId}:{})}))
    :existing?await fill(existing):await withDraftTab(url,fill)
  // A pre-existing thumbnail in a newly opened editor is already a fresh read.
  if(selected.existing&&!existing)return {coverPlacement:'native'}
  if(openOnly&&selected.filled)return {coverPlacement:'editor'}
  let saved
  try{
    saved=await withDraftTab(url,tab=>run(tab,null))
  }catch(error){
    const stage=selected.saveAcknowledged?'百家号提示已保存':selected.saveClicked?'已点击存草稿':'原编辑页已有封面'
    const reason=error.message.includes('待标题加载')?'后台未载入标题':error.message
    const warning=stage+'，重开后'+reason
    if(!existing)throw new Error(warning)
    // If saving reset the visible form, put the image back without submitting
    // a second time. Never mark this as a persisted cover.
    await run(existing,data,true)
    return {coverPlacement:'editor',coverWarning:warning}
  }
  if(new URL(selected.src).pathname!==new URL(saved.src).pathname)throw new Error('重开后的封面与所选图片不一致')
  return {coverPlacement:'native'}
}

// Execute in the creator page so the editor's request token stays on-site.
export async function baijiahaoPage(action, payload) {
  let saving=false
  try {
    if(location.origin!=='https://baijiahao.baidu.com'||location.pathname!=='/builder/rc/edit')throw new Error('百家号编辑器未就绪')
    if(action==='verify'){
      const params=new URLSearchParams(location.search)
      if(params.get('type')!=='news'||!payload.id||params.get('article_id')!==payload.id)throw new Error('百家号未打开指定稿件')
      const template=document.createElement('template')
      template.innerHTML=payload.html
      const norm=s=>String(s??'').normalize('NFC').replace(/[\s\u200b\ufeff]+/g,'')
      const blocks=[...template.content.childNodes].map(n=>norm(n.textContent)).filter(Boolean)
      const documents=[document]
      for(const doc of documents){
        for(const frame of doc.querySelectorAll('iframe')){
          const child=frame.contentDocument
          if(child?.body && !documents.includes(child))documents.push(child)
        }
        for(const host of doc.querySelectorAll('*')){
          if(host.shadowRoot&&!documents.includes(host.shadowRoot))documents.push(host.shadowRoot)
        }
      }
      const titles=documents.flatMap(doc=>[...doc.querySelectorAll('[data-testid="news-title-input"],[data-testid="news-title-input"] :is(p,span,[role=textbox]),[contenteditable],input,textarea,[role=textbox]')])
      const title=titles.find(el=>[el.value,el.innerText,el.textContent].some(value=>norm(value)===norm(payload.title)))
      if(!title){
        const field=titles.find(el=>el.matches('[data-testid="news-title-input"],[placeholder*="标题"],[aria-label*="标题"]'))
        return {ready:false,pending:field?(norm(field.value??field.textContent)?'编辑页的标题与原稿不符':'编辑页的标题栏为空'):'尚未找到这篇草稿的标题栏'}
      }
      const candidates=documents.flatMap(doc=>[...doc.querySelectorAll('.ProseMirror,[contenteditable=""],[contenteditable=true],[data-slate-editor=true],[data-lexical-editor=true],.edui-body-container')])
      for(const doc of documents.slice(1)){
        if(doc.body)candidates.push(doc.body)
      }
      const structure='h1,h2,h3,h4,h5,h6,pre,blockquote,ul,ol'
      const elements=root=>Array.from(root.querySelectorAll(structure),el=>el.tagName+norm(el.textContent))
      const original=elements(template.content)
      const expectedImages=template.content.querySelectorAll('img').length
      let started=false,formatWarning='',best=-1
      for(const body of new Set(candidates)){
        if(body===title||body.contains?.(title)||title.contains?.(body))continue
        const text=norm(body.textContent)
        if(blocks.length && !text.includes(blocks[0]))continue
        started=true
        let offset=0
        if(!blocks.every(block=>{const pos=text.indexOf(block,offset);offset=pos+block.length;return pos>=0}))continue
        const saved=elements(body)
        const mismatch=original.findIndex((block,i)=>block!==saved[i])
        if(mismatch!==-1){
          const name=block=>block?.match(/^(?:H[1-6]|PRE|BLOCKQUOTE|UL|OL)/)?.[0]||'普通段落'
          const before=name(original[mismatch]),after=name(saved[mismatch])
          formatWarning='第 '+(mismatch+1)+' 处格式与原稿层级不符（原稿 '+before+'，编辑器 '+after+'）'
          continue
        }
        const images=[...body.querySelectorAll('img[src]')].filter(img=>/^https:\/\//i.test(img.src) && !(img.complete && !img.naturalWidth))
        if(images.length>=expectedImages)return {ready:true}
        best=Math.max(best,images.length)
      }
      if(best>=0)return {ready:false,pending:'正文图片已读到 '+best+'/'+expectedImages+' 张'}
      if(formatWarning)return {ready:false,pending:formatWarning}
      const found=candidates.some(el=>el!==title&&norm(el.textContent))
      return {ready:false,pending:started?'草稿正文段落或顺序与原稿不符':found?'正文开头与原稿不符':'标题已匹配，正文编辑器尚未就绪'}
    }
    if(new URLSearchParams(location.search).has('article_id'))throw new Error('百家号当前页面已有稿件')
    async function request(path,options={}){
      const response=await fetch(path,{credentials:'same-origin',signal:AbortSignal.timeout(45000),...options})
      if(response.status===401||/\/login\b|passport\.baidu\.com/.test(response.url)){
        saving=false
        throw new Error('请先登录百家号后继续分发')
      }
      if(response.status===403)saving=false
      if(!response.ok)throw new Error('百家号请求失败（HTTP '+response.status+'）')
      const raw=(await response.text()).trim().replace(/^bjhdraft\(([\s\S]*)\);?$/,'$1')
      const result=JSON.parse(raw.replace(/("article_id"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'))
      if(/未登录|请先登录|登录失效/.test(result.errmsg||'')){
        saving=false
        throw new Error('请先登录百家号后继续分发')
      }
      if(Number(result.errno||0)!==0||result.errmsg!=='success'){
        saving=false
        throw new Error('百家号返回：'+String(result.errmsg||result.errno||'请求失败').slice(0,120))
      }
      return result
    }
    if(action==='session'){
      const info=await request('/builder/app/appinfo')
      if(!info.data?.user?.userid)throw new Error('百家号未确认创作者身份')
      if(!window.__BJH__INIT__AUTH__)throw new Error('百家号已登录，但写作页没有提供草稿保存凭据')
      return {ready:true,account:String(info.data.user.userid)}
    }
    if(action==='upload'){
      if(!payload.data.startsWith('data:image/'))throw new Error('百家号图片格式无效')
      const blob=await (await fetch(payload.data)).blob()
      const form=new FormData()
      form.append('media',blob,'article.'+blob.type.split('/')[1].split('+')[0])
      for(const [k,v] of Object.entries({type:'image',app_id:'1589639493090963',is_waterlog:'0',save_material:'1',no_compress:'0',article_type:'news'}))form.append(k,v)
      const uploaded=await request('/pcui/picture/uploadproxy',{method:'POST',body:form})
      if(!/^https:\/\//.test(uploaded.ret?.https_url||''))throw new Error('百家号未返回已上传图片的地址')
      return {url:uploaded.ret.https_url}
    }
    if(action!=='save'||!window.__BJH__INIT__AUTH__)throw new Error('百家号编辑器未就绪')
    const doc=document.createElement('template')
    doc.innerHTML=payload.html
    const urls=new Map(payload.assets)
    for(const img of doc.content.querySelectorAll('img')){
      const url=urls.get(img.getAttribute('src'))
      if(!url)throw new Error('百家号正文图片缺少上传回执')
      img.setAttribute('src',url)
    }
    const form=new URLSearchParams({title:payload.title,content:doc.innerHTML,type:'news',len:String(doc.innerHTML.length),isBeautify:'false'})
    saving=true
    const result=await request('/pcui/article/save?callback=bjhdraft',{method:'POST',body:form,headers:{token:window.__BJH__INIT__AUTH__}})
    const id=String(result.ret?.article_id||'')
    if(!/^[1-9]\d{0,24}$/.test(id))throw new Error('未收到有效草稿编号')
    return {id}
  }catch(error){return {error:(saving?'百家号未确认保存，请先核对平台草稿箱。':'')+error.message}}
}

export async function baijiahaoDraft(message,report,checkpoint){
  async function inEditor(url,work,existing){
    const visit=async tab=>{
      let writerReached=false
      for(let i=0;i<100;i++){
        const page=await chrome.tabs.get(tab.id)
        if(page.url && /\/login\b|^https:\/\/passport\.baidu\.com\//.test(page.url))throw new Error(login)
        if(page.status==='complete' && page.url?.startsWith('https://baijiahao.baidu.com/') && !page.url.startsWith(editor.split('?')[0])){
          const [gate]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>
            [...document.querySelectorAll('a,button')].some(el=>el.getClientRects().length && /^(登录|立即登录|去登录)$/.test(el.textContent.trim()))
          })
          throw new Error(gate?.result?login:'百家号没有进入图文编辑器，请确认创作权限')
        }
        if(page.url && new URL(page.url).origin===new URL(editor).origin && new URL(page.url).pathname==='/builder/rc/edit'){
          writerReached=true
          // Third-party resources can keep the tab loading after the writer
          // itself is interactive. Wait on its document, not the load event.
          if(page.status!=='complete'){
            const probe=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>location.pathname==='/builder/rc/edit' && document.readyState!=='loading'}).catch(()=>[])
            if(!probe[0]?.result){await new Promise(resolve=>setTimeout(resolve,300));continue}
          }
          const run=async(action,payload={})=>{
            if(action==='layout'){
              const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:prepareToutiaoHtml,args:[payload.html,'baijiahao']})
              if(!frame?.result)throw new Error('无法准备百家号正文')
              return frame.result
            }
            const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:baijiahaoPage,args:[action,payload]})
            if(!frame?.result||frame.result.error)throw new Error(frame?.result?.error||(action==='save'?uncertain:'百家号编辑器未响应'))
            return frame.result
          }
          if(new URL(page.url).searchParams.get('article_id')!==new URL(url).searchParams.get('article_id'))throw new Error('百家号未打开指定稿件')
          return work(run)
        }
        await new Promise(resolve=>setTimeout(resolve,300))
      }
      throw new Error(writerReached?'百家号写作页已打开，但正文文档加载超时':'百家号未进入图文写作页，请检查是否已完成账号登录和入驻')
    }
    // Never close, navigate or write to the user's own editor.
    return existing?visit(existing):withDraftTab(url,visit)
  }
  const title=message.title.trim()
  let html=message.html
  const numbered=message.verifyOnly?message.numbered:/<h[1-6]\b/i.test(html)
  if(!title)throw new Error('请填写百家号文章标题')
  const id=message.verifyOnly?message.receiptId:await inEditor(editor,async run=>{
    report(34,'检查百家号登录状态')
    const {account}=await run('session')
    if(numbered)html=await run('layout',{html})
    const assets=[],images=(message.images||[]).filter(img=>img.marker!==message.cover||html.includes(img.marker))
    const cache=await uploadCache('baijiahao',message.taskId,images.length&&account)
    for(const [i,img] of images.entries()){
      report(40+Math.floor(45*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      const data=await imageData(img.source)
      const uploaded=await cache.use(data,()=>run('upload',{data}))
      assets.push([img.marker,uploaded.url])
    }
    if(images.length&&account&&(await run('session')).account!==account)throw new Error('百家号账号已切换，请确认后重试')
    report(90,'保存百家号草稿')
    try{
      const saved=await run('save',{title,html,assets})
      await cache.clear()
      return saved.id
    }
    catch(error){if(!/百家号/.test(error.message))throw new Error(uncertain);throw error}
  })
  if(!/^[1-9]\d{0,24}$/.test(id))throw new Error('缺少有效的百家号草稿编号')
  const url=editor+'&article_id='+id
  const receipt=numbered?{url,numbered:true}:{url}
  if(message.cover)receipt.coverPlacement=message.verifyOnly?message.savedCoverPlacement||'firstImage':'pending'
  if(message.savedCoverWarning)receipt.coverWarning=message.savedCoverWarning
  try{
    if(!message.verifyOnly)await checkpoint?.(id,{...receipt,verificationWarning:'尚未完成内容核对'})
    if(message.cover&&!message.verifyOnly){
      report(93,'设置百家号单图封面')
      try{
        const source=message.images?.find(img=>img.marker===message.cover)?.source
        Object.assign(receipt,await setBaijiahaoCover(id,title,source))
        await checkpoint?.(id,{...receipt,verificationWarning:'尚未完成内容核对'})
      }catch(error){receipt.coverWarning=error.message}
    }
    report(96,'核对百家号草稿内容')
    let existing
    if(message.verifyOnly){
      existing=await findEditor(id)
      if(message.openOnly && !existing)throw new Error('未找到已打开的草稿编辑页')
    }
    await inEditor(url,async run=>{
      if(message.verifyOnly&&numbered)html=await run('layout',{html})
      let pending='未读取到草稿内容'
      for(let i=0;i<85;i++){
        const result=await run('verify',{id,title,html})
        if(result.ready)return
        pending=result.pending||pending
        await new Promise(resolve=>setTimeout(resolve,400))
      }
      throw new Error(pending)
    },existing)
  }catch(error){return {...receipt,verificationWarning:error.message||'尚未完成内容核对'}}
  return receipt
}
