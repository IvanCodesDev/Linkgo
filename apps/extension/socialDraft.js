import {withDraftTab} from './draftTabs.js'
import {prepareToutiaoHtml} from './toutiaoHeadings.js'
import {imageData} from './imageData.js'
import {saveLongArticle} from './saveLongArticle.js'

const infoq = 'https://xie.infoq.cn'
const draftbox=infoq+'/draftbox'
const zhihu = 'https://zhuanlan.zhihu.com'
const redEditor = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function prepare(article,report) {
  let html=article.html
  const embedded=article.images.filter(image=>html.includes(image.marker))
  for(const [i,image] of embedded.entries()){
    report(35+Math.floor(40*i/embedded.length),'准备正文图片 '+(i+1)+'/'+embedded.length)
    const url=article.platform==='xiaohongshu'&&!image.source.startsWith('data:image/')?await imageData(image.source,{portable:true}):/^https:\/\/([\w-]+\.)*csdnimg\.cn\//i.test(image.source)?await imageData(image.source):image.source
    if(!/^(https:\/\/|data:image\/)/i.test(url))throw new Error('正文图片地址无效')
    html=html.replaceAll('src="'+image.marker+'"',()=> 'src="'+url.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"')
  }
  return html
}

// Use the same author entry that is displayed to a signed-in InfoQ writer.
async function enterInfoq() {
  if(location.pathname!=='/draftbox')return {error:'未进入 InfoQ 草稿箱'}
  // The desktop toolbar can be hidden by a narrow viewport. Wait for the
  // account and the SPA event handlers, then use the native create control.
  for(let i=0;i<100;i++){
    if(document.readyState==='loading'||i<4){await new Promise(resolve=>setTimeout(resolve,250));continue}
    const actions=[...document.querySelectorAll('a,button,[role=button],.write-btn,span,div')].filter(el=>el.children.length<4&&!el.disabled&&!el.closest('a[href*="/draft/"],article'))
    const label=el=>el.textContent.replace(/[\uE000-\uF8FF\s]/g,'')
    if(actions.some(el=>label(el)==='登录')&&!actions.some(el=>label(el)==='草稿箱'))return {error:'请登录 InfoQ 写作社区'}
    const writers=actions.filter(el=>/^(写点什么|立即创作|开始创作|写文章|写作)$/.test(label(el)))
    const create=writers.find(el=>label(el)==='立即创作'&&el.getClientRects().length)||writers.find(el=>el.matches('button,a,[role=button],.write-btn'))||
      writers.find(el=>!writers.some(child=>child!==el&&el.contains(child)))
    if(create){
      const anchor=create.closest('a[href]')
      if(anchor)anchor.target='_self'
      create.click()
      return {started:true}
    }
    if(actions.some(el=>/申请成为作者|申请入驻/.test(el.textContent)))return {error:'当前 InfoQ 账号尚未开通作者权限'}
    await new Promise(resolve=>setTimeout(resolve,250))
  }
  return {error:'InfoQ 草稿箱未提供写文章入口'}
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
export async function editRich(platform, mode, title, html, wantedId) {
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
      const input = [...document.querySelectorAll('textarea[aria-label="长文标题"],input[aria-label="长文标题"],textarea[placeholder*="标题"],input[placeholder*="标题"],.title-input input,input.article-title')].find(visible)
      const selector=platform==='zhihu'?'.public-DraftEditor-content[contenteditable=true]':'[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true],.gk-editor [contenteditable=true],.tiptap[contenteditable=true]'
      const editor=[...document.querySelectorAll(selector)].find(visible) ||
        (platform==='infoq'&&[...document.querySelectorAll('[contenteditable=true]')].find(el=>visible(el)&&el.getBoundingClientRect().width>220&&!el.closest('header,.title-input')))
      return visible(input)&&visible(editor)?{input,editor}:null
    }
    // A saved long article appears as an Edit card in the creator's Recent Drafts.
    // Use that UI and read the document back, including on retries of an older task.
    const source=new DOMParser().parseFromString(html,'text/html').body
    const info=platform==='infoq'
    const headingTags='h1,h2,h3,h4,h5,h6'
    const normalize=s=>s.replace(/[\s\u200b\ufeff]+/g,'')
    const imageSelector='img:not(.ProseMirror-separator):not([role=presentation]):not(button img):not([role=status] img):not([aria-hidden=true])'
    const picturesIn=el=>[...el.querySelectorAll(imageSelector)]
    // The writer keeps an invisible live region in completed image blocks.
    // Exclude control labels from text comparison, never the surrounding article.
    const controls='[role=status],button,[role=button]'
    const content=el=>{
      if(!red||!el.querySelector(controls))return normalize(el.textContent)
      const copy=el.cloneNode(true)
      for(const control of copy.querySelectorAll(controls))control.remove()
      return normalize(copy.textContent)
    }
    const uploading=el=>[...el.querySelectorAll('[role=status]')].some(status=>
      visible(status)&&getComputedStyle(status).visibility!=='hidden'&&
      /上传中|正在上传|正在处理/.test(status.innerText||status.getAttribute('aria-label')||''))
    const broken=el=>[...el.querySelectorAll('button,[role=button],[aria-label*="图片加载失败"]')].some(node=>
      visible(node)&&/图片加载失败/.test(node.getAttribute('aria-label')||node.innerText||''))
    // CodeMirror renders one PRE per visible line plus a language picker.
    // Compare each code block once, including whitespace inside code.
    function infoDocument(el){
      const copy=el.cloneNode(true)
      const widgets='.CodeMirror,.cm-editor'
      const live=el.querySelectorAll(widgets)
      for(const [i,node] of copy.querySelectorAll(widgets).entries()){
        const parent=node.closest('[data-type=codeBlock],.code-block,.code-block-wrapper,pre')||node
        const pre=document.createElement('pre')
        const lines=[...node.querySelectorAll('.CodeMirror-code .CodeMirror-line,.cm-content .cm-line')]
        pre.textContent=live[i].CodeMirror?.getValue?.()??(lines.length?lines.map(line=>line.textContent).join('\n'):node.textContent)
        parent.replaceWith(pre)
      }
      for(const node of copy.querySelectorAll('button,[role=button],[role=status],.code-toolbar,.code-block-header,.CodeMirror-gutters'))node.remove()
      return copy
    }
    const cleanCode=value=>value.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/[\u200b\ufeff]/g,'').replace(/\n$/,'')
    const signature=el=>{
      if(!info)return [content(el),...Array.from(el.querySelectorAll(headingTags+',pre,'+imageSelector),n=>n.tagName)].join('|')
      const copy=infoDocument(el)
      const parts=[content(copy)]
      const walker=document.createTreeWalker(copy,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
      let offset=0
      while(walker.nextNode()){
        const n=walker.currentNode
        if(n.nodeType===Node.TEXT_NODE)offset+=normalize(n.data).length
        else if(n.matches(headingTags+',pre,'+imageSelector))parts.push([n.tagName,offset,n.tagName==='PRE'?cleanCode(n.textContent):content(n)])
      }
      return JSON.stringify(parts)
    }
    const visibleImage=img=>/^(https:\/\/|blob:|data:image\/)/i.test(img.currentSrc||img.src||'')&&
      img.complete&&img.naturalWidth>0&&img.naturalHeight>0
    async function fingerprint(value){
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
      return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    }
    const expected=signature(source)
    async function decodedCount(el){
      const images=picturesIn(el)
      for(const img of images)if(img.loading==='lazy')img.loading='eager'
      let count=0
      let timer
      try{
        await Promise.race([
          Promise.allSettled(images.filter(visibleImage).map(async img=>{
            await img.decode?.()
            if(el.contains(img)&&visibleImage(img))count++
          })),
          new Promise(resolve=>{timer=setTimeout(resolve,4000)})
        ])
        return count
      }finally{clearTimeout(timer)}
    }
    async function decoded(el){
      const images=picturesIn(el)
      if(!images.length)return true
      for(const img of images)if(img.loading==='lazy')img.loading='eager'
      return images.every(visibleImage)&&await decodedCount(el)===images.length&&picturesIn(el).length===images.length
    }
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
      const count=wantedId?.imageCount??(html?picturesIn(source).length:null)
      if(mode==='repair'){
        if(!html||!count||count!==picturesIn(source).length||wantedId?.hash&&wantedId.hash!==await fingerprint(expected))
          throw new Error('小红书原稿与回执不匹配，已停止修复')
        if(!await until(()=>content(doc.editor)===content(source)&&!uploading(doc.editor),10000))
          throw new Error('小红书正文已改变，已停止修复')
        return {ready:true,uid,hash:await fingerprint(expected),imageCount:count}
      }
      // A restored long article may initially contain only empty image slots.
      // Request offscreen images and use the site's retry control once per
      // failed slot. Never insert a second file or modify a saved document here.
      const checkImages=async()=>{
        const images=picturesIn(doc.editor)
        for(const img of images)if(img.loading==='lazy')img.loading='eager'
        return (count===null||images.length===count)&&!broken(doc.editor)&&!uploading(doc.editor)&&await decoded(doc.editor)
      }
      const initiallyReady=await until(checkImages,3500)
      if(!initiallyReady){
        // Some versions mount offscreen images via an intersection observer
        // instead of native lazy-loading. Visit every slot in the hidden tab.
        const scroll=doc.editor.closest('[class*=scroll i]')||document.scrollingElement
        const top=scroll?.scrollTop
        try{
          const nodes=[...doc.editor.querySelectorAll(imageSelector+',[aria-label*="图片加载失败"],[data-type=image]')]
          for(const node of nodes){
            if(doc.input.value!==title||!doc.editor.isConnected)throw new Error('小红书已离开指定草稿，请核对草稿箱')
            if(node.tagName==='IMG'&&visibleImage(node))continue
            node.scrollIntoView?.({block:'center',behavior:'instant'})
            await pause(160)
          }
        }finally{if(scroll)scroll.scrollTop=top}
      }
      if(!initiallyReady&&!await until(checkImages,4500)){
        const retries=[...doc.editor.querySelectorAll('button,[role=button]')].filter(el=>
          visible(el)&&/^图片加载失败[，,]?点击重试$/.test(normalize(el.getAttribute('aria-label')||el.innerText||'')))
        for(const retry of retries){
          if(doc.input.value!==title||!doc.editor.isConnected)throw new Error('小红书已离开指定草稿，请核对草稿箱')
          if(doc.editor.contains(retry)&&visible(retry))retry.click()
          await pause(200)
        }
        if(!await until(checkImages,25000)){
          const images=picturesIn(doc.editor)
          const loaded=await decodedCount(doc.editor)
          const local=images.some(img=>img.src.startsWith('blob:')&&!visibleImage(img))
          const reason=local?'临时图片已失效':broken(doc.editor)||images.filter(visibleImage).length>loaded?'图片解码失败':'图片仍未载入'
          throw new Error('小红书重开后'+reason+'（已加载 '+loaded+(count!==null?'/'+count:'')+' 张），请核对草稿箱')
        }
      }
      await pause(500)
      if(!doc.editor.isConnected||doc.input.value!==title||!await checkImages())throw new Error('小红书重开后图片未能稳定显示，请核对草稿箱')
      const hash=await fingerprint(signature(doc.editor))
      const required=wantedId?.hash||(!legacy&&await fingerprint(expected))
      if(required&&hash!==required)throw new Error('小红书草稿标题相同，但重开后的正文与本次稿件不一致')
      return {opened:true,uid,hash,imageCount:picturesIn(doc.editor).length}
    }
    if(red){
      const response=await fetch('/api/galaxy/user/info',{credentials:'same-origin',signal:AbortSignal.timeout(10000)})
      if(response.status===401)return {error:'请登录小红书创作服务平台'}
      const user=await response.json()
      uid=user?.data?.userId
      if(!uid)return {error:/未登录|请.*登录/.test(user?.msg||user?.message||'')?'请登录小红书创作服务平台':'小红书未返回当前创作者账号信息'}
      if(wantedId?.uid && uid!==wantedId.uid)return {error:'当前小红书账号与保存草稿的账号不同'}
      const createLabels=['开始写作','新的创作','新建长文','开始创作']
      // The gallery mounts after the toolbar. A timer started at navigation
      // may expire before the first card exists and create a duplicate.
      await until(()=>fields()||button(createLabels)||redCard(),30000)
      let row=await until(redCard,6000)
      if(!row&&mode!=='write'){
        const box=[...document.querySelectorAll('button,[role=button],a,span')].find(el=>visible(el)&&/^草稿箱(?:\s*[（(]\d+[）)])?$/.test(el.textContent.trim()))
        box?.click()
        button(['长文','长文笔记'])?.click()
        row=await until(redCard,6000)
      }
      if(row)return await openCard(row)
      if(mode!=='write')return {error:'最近草稿中未找到本次小红书长文，请核对平台草稿箱'}
      if(!fields()){
        const create=await until(()=>button(createLabels)||fields(),40000)
        if(!create)return {error:'小红书长文入口尚未加载，未写入正文'}
        if(create instanceof Element)create.click()
      }
    }
    const form=await until(()=>{
      if(platform==='zhihu'){
        const login=[...document.querySelectorAll('input[type=password],.SignFlow,.SignFlowHomepage')].some(visible)
        if(login)throw new Error('请登录知乎后继续分发')
      }
      return fields()
    },35000)
    if (!form) return {error:({infoq:'InfoQ',zhihu:'知乎',xiaohongshu:'小红书'})[platform]+' 编辑器未就绪，未找到标题栏和正文输入区'}
    const {input,editor}=form
    if(platform==='infoq'&&mode==='write'){
      // Hydration can replace an initially blank form with a stored draft.
      await pause(2000)
      if(!input.isConnected||!editor.isConnected)return {error:'InfoQ 编辑器正在重载，请核对草稿箱'}
    }
    const matches=()=>editor.isConnected&&input.value===title && signature(editor)===expected &&
      (red?picturesIn(editor).every(visibleImage):info?decoded(editor):picturesIn(editor).every(img=>/^(https:\/\/|data:image\/)/i.test(img.getAttribute('src')||'')))
    function mismatch(el){
      const live=el
      if(info)el=infoDocument(el)
      const count=q=>[el.querySelectorAll(q).length,source.querySelectorAll(q).length]
      for(const [name,q] of [['图片',imageSelector],['标题',headingTags],['代码块','pre']]){
        const [actual,expected]=count(q)
        if(actual!==expected)return name+'数量不符（'+actual+'/'+expected+'）'
      }
      if(content(el)!==content(source))return '正文内容不符'
      if(info){
        const code=source.querySelectorAll('pre')
        if([...el.querySelectorAll('pre')].some((n,i)=>cleanCode(n.textContent)!==cleanCode(code[i].textContent)))return '代码块内容或缩进不符'
        const images=picturesIn(live)
        if(images.some(img=>!visibleImage(img)))return '配图尚未载入（'+images.filter(visibleImage).length+'/'+images.length+'）'
      }
      return '标题层级、图片地址或段落顺序不符'
    }
    if(mode==='verify')return await until(matches,info?20000:8000)?{ok:true}:{error:'重开草稿后'+mismatch(editor)+'，请核对草稿箱'}
    if (!red&&await matches()) return {ok:true}
    if(info&&mode==='repair'){
      if(!wantedId||location.origin+location.pathname!==wantedId.url)throw new Error('InfoQ 草稿地址已变化，已停止修复')
      const legacy=new DOMParser().parseFromString(wantedId.original,'text/html').body
      const old=[...legacy.querySelectorAll(headingTags)]
      const next=[...source.querySelectorAll(headingTags)]
      const fixes=[]
      for(const [i,heading] of old.entries()){
        if(heading.tagName!=='H6')continue
        const p=document.createElement('p')
        p.append(...heading.childNodes)
        heading.replaceWith(p)
        fixes.push({p,target:next[i]})
      }
      if(!fixes.length||!await until(()=>input.value===title&&signature(editor)===signature(legacy),6000))
        throw new Error('InfoQ 原稿已变化或缺少标题文字，未修改草稿，请核对草稿箱')
      const view=editor.editor?.view||editor.pmViewDesc?.view
      if(view?.dom!==editor||!view.state.schema.nodes.heading||!editor.isConnected)throw new Error('InfoQ 无法安全定位原稿标题，请核对草稿箱')
      const tr=view.state.tr
      for(const {p,target} of fixes.reverse()){
        const before=document.createRange()
        before.selectNodeContents(legacy)
        before.setEndBefore(p)
        const offset=normalize(before.toString()).length
        const candidates=[]
        let seen=0
        view.state.doc.descendants((node,pos)=>{
          if(node.type.name==='paragraph'&&seen===offset&&content(node)===content(p))candidates.push(pos)
          if(node.isText)seen+=normalize(node.text).length
        })
        const prefix=target.textContent.slice(0,target.textContent.length-p.textContent.length)
        if(candidates.length!==1||!p.textContent||!/^(?:\d+\.){5}\d+ $/.test(prefix)||target.textContent!==prefix+p.textContent)
          throw new Error('InfoQ 无法唯一定位缺失的六级标题，请核对草稿箱')
        const pos=candidates[0]
        tr.setNodeMarkup(pos,view.state.schema.nodes.heading,{level:5})
        tr.insertText(prefix,pos+1)
      }
      view.dispatch(tr)
      if(!await until(matches))throw new Error('InfoQ 标题修复后内容不符，请核对草稿箱')
      editor.blur()
      button(['保存草稿','保存'])?.click()
      return {ok:true}
    }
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
    // XHS drops inline data URIs during HTML paste. Let the native file
    // uploader insert each picture in its original position in the article.
    const pictures=[]
    const pasteBody=source.cloneNode(true)
    if(red){
      for(const image of pasteBody.querySelectorAll('img')){
        const before=document.createRange()
        before.selectNodeContents(pasteBody)
        before.setEndBefore(image)
        const src=image.getAttribute('src')||''
        if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src))return {error:'小红书未获得可上传的图片文件'}
        const blob=await (await fetch(src)).blob()
        pictures.push({offset:normalize(before.toString()).length,blob})
        image.remove()
      }
    }
    const data=new DataTransfer()
    data.setData('text/html',red?pasteBody.innerHTML:html)
    data.setData('text/plain',source.textContent)
    editor.focus()
    editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
    if(pictures.length){
      const bodyText=content(source)
      if(!await until(()=>content(editor)===bodyText,5000))return {error:'小红书接收的正文不一致，未继续插图，请核对草稿箱'}
      // Work backwards so inserts cannot invalidate earlier positions.
      for(let i=pictures.length-1;i>=0;i--){
        const {offset,blob}=pictures[i]
        if(!editor.isConnected||input.value!==title||content(editor)!==bodyText)return {error:'长文内容已改变，停止插图，请核对草稿箱'}
        const walker=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT)
        let remaining=offset
        const range=document.createRange()
        range.selectNodeContents(editor)
        range.collapse(false)
        while(walker.nextNode()){
          const node=walker.currentNode
          if(node.parentElement.closest(controls))continue
          const n=normalize(node.data).length
          if(n<=remaining){remaining-=n;continue}
          let index=0
          while(remaining>0&&index<node.length)remaining-=normalize(node.data[index++]).length
          const previous=node.parentElement.closest('p,h1,h2,li')?.previousElementSibling
          if(!index&&previous?.matches('p')&&!previous.textContent&&!previous.querySelector('img'))range.setStart(previous,0)
          else range.setStart(node,index)
          range.collapse(true)
          break
        }
        const file=new File([blob],'article-'+(i+1)+'.'+blob.type.split('/')[1],{type:blob.type})
        const transfer=new DataTransfer()
        transfer.items.add(file)
        editor.focus()
        const selection=window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        const target=range.startContainer
        const block=target.nodeType===Node.TEXT_NODE?target.parentElement:target
        block.scrollIntoView({block:'center',behavior:'instant'})
        await pause(350)
        const count=picturesIn(editor).length
        if(count!==pictures.length-1-i)return {error:'小红书编辑器图片数量变化，请核对草稿箱'}
        const insert=document.querySelector('button[aria-label="插入图片"],button[title="插入图片"],[role=button][aria-label="插入图片"]')
        let picker
        if(insert){
          // The toolbar creates its input lazily. Capture only its own
          // synchronous image picker, and never open a system file dialog.
          const original=HTMLInputElement.prototype.click
          HTMLInputElement.prototype.click=function(){
            if(this.type==='file'&&(!this.accept||/image|png|jpg|jpeg/i.test(this.accept))){picker=this;return}
            return original.call(this)
          }
          try{insert.click()}finally{HTMLInputElement.prototype.click=original}
          picker??=insert.closest('[role=navigation],nav,[class*=toolbar i]')?.querySelector('input[type=file][accept*=image]')
        }
        if(picker){
          picker.value=''
          picker.files=transfer.files
          picker.dispatchEvent(new Event('change',{bubbles:true}))
        }else editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
        // XHS first inserts a local preview, a status label and a spinner.
        // Do not advance the cursor until all three have been replaced.
        const start=Date.now()
        let readySince=0,observed=false
        const uploaded=await until(()=>{
          const nodes=picturesIn(editor)
          const busy=uploading(editor)
          const message=[...document.querySelectorAll('[role=alert],[class*=toast i],[class*=message-content]')]
            .find(el=>visible(el)&&/图片.{0,15}(上限|限制|格式|过大|失败)|最多.{0,8}张|上传失败/.test(el.innerText))
          if(message)throw new Error('小红书提示'+message.innerText.trim().slice(0,55)+'，请核对草稿箱')
          if(nodes.length>count+1)throw new Error('小红书插入了多余图片，已停止，请核对草稿箱')
          if(busy||nodes.length!==count||broken(editor)||!button(['暂存离开','保存草稿']))observed=true
          // Only fall back to paste if the picker never started. A late
          // preview or a transient spinner rules out a second insertion.
          if(!observed&&picker&&Date.now()-start>8000&&editor.isConnected&&input.value===title&&content(editor)===bodyText){
            observed=true
            editor.focus()
            selection.removeAllRanges()
            selection.addRange(range)
            editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
          }
          if(nodes.length!==count+1||!nodes.every(visibleImage)||busy||broken(editor)||
             !button(['暂存离开','保存草稿'])||content(editor)!==bodyText){
            readySince=0
            return false
          }
          // There can be a short gap before the writer disables its save action.
          readySince ||= Date.now()
          return Date.now()-readySince>=1000
        },80000)
        if(!uploaded){
          const nodes=picturesIn(editor)
          const reason=broken(editor)?'解码失败':uploading(editor)?'平台仍在上传':
            content(editor)!==bodyText?'正文发生变化':!button(['暂存离开','保存草稿'])?'暂存按钮尚未就绪':
            nodes.length<=count?'未插入图片':nodes.filter(img=>!visibleImage(img)).length+' 张图片未加载'
          return {error:'小红书第 '+(i+1)+' 张图片上传未确认，已读到 '+nodes.length+' 张（'+reason+'），请核对草稿箱'}
        }
        await pause(400)
      }
    }
    if (!await until(matches)) return {error:'平台已接收部分内容，'+mismatch(editor)+'，请核对草稿箱'}
    if (!red) {
      editor.blur()
      if(platform==='infoq')button(['保存草稿','保存'])?.click()
      return {ok:true}
    }
    return {ready:true,uid,hash:await fingerprint(expected),imageCount:picturesIn(source).length}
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

// A long article can take several minutes in the native upload queue.
// Count visible progress separately. Only a re-opened draft can confirm a save.
async function writeLongArticle(tab,args,report){
  const total=(args[3].match(/<img\b/gi)||[]).length
  const edit=()=>pageCall(tab,redEditor,editRich,args)
  if(!total||args[1]!=='write')return edit()
  let last=0,stopped=false,timer
  const progress=async()=>{
    try{
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
        const editor=document.querySelector('[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true]')
        if(!editor)return 0
        return [...editor.querySelectorAll('img:not(.ProseMirror-separator):not([role=presentation]):not([aria-hidden=true])')]
          .filter(img=>img.complete&&img.naturalWidth>0&&!img.closest('button,[role=status]')).length
      }})
      const count=frame?.result
      if(!stopped&&Number.isInteger(count)&&count>last&&count<=total){
        last=count
        report(81+Math.floor(13*count/total),'插入长文图片 '+count+'/'+total)
      }
    }catch{/* Native navigation can temporarily detach the editor. */}
    if(!stopped)timer=setTimeout(progress,2000)
  }
  timer=setTimeout(progress,2000)
  try{return await edit()}
  finally{stopped=true;clearTimeout(timer)}
}

export async function socialDraft(article,report) {
  if(article.repair&&(article.verifyOnly||article.confirmedNoDraft||article.openOnly||!['infoq','xiaohongshu'].includes(article.platform)))
    throw new Error('只能修复已存在的指定草稿')
  if(article.platform==='zhihu'){
    const requirement=await openZhihuRequirement()
    if(requirement)throw new Error(requirement)
  }
  const html=await prepare(article,report)
  if(article.platform==='xiaohongshu'){
    report(81,'打开小红书长文编辑器')
    const key='red-editor:'+article.taskId
    const saved=(await chrome.storage.local.get(key))[key]
    const result=await withDraftTab(redEditor,async tab=>{
      const mode=article.repair?'repair':article.verifyOnly||saved?'recover':'write'
      const normalized=await pageCall(tab,redEditor,prepareToutiaoHtml,[html,'xiaohongshu'])
      const status=await writeLongArticle(tab,['xiaohongshu',mode,article.title,normalized,saved||null],report)
      if(!status.ready)return status
      if(!['write','repair'].includes(mode)||!status.uid||!status.hash)throw new Error('小红书未确认待保存的原稿')
      const receipt={uid:status.uid,hash:status.hash,imageCount:status.imageCount}
      await chrome.storage.local.set({[key]:{...receipt,pending:true}})
      report(95,'核对配图位置并暂存长文')
      const save=await pageCall(tab,redEditor,saveLongArticle,[article.title,normalized,mode==='repair'])
      if(!save.staged)throw new Error('小红书未确认暂存，请核对草稿箱')
      return {staged:true,...receipt}
    })
    // Tear down the original page before checking, so a still-live blob URL
    // or in-memory draft cannot serve as proof that the images persisted.
    if(result.staged)report(97,'重开小红书长文并逐张核对配图')
    const opened=result.staged?await withDraftTab(redEditor,tab=>
      pageCall(tab,redEditor,editRich,['xiaohongshu','recover',article.title,'',result])):result
    if(!opened.opened||!opened.hash||!opened.uid||!Number.isSafeInteger(opened.imageCount)||
      result.staged&&(opened.hash!==result.hash||opened.uid!==result.uid||opened.imageCount!==result.imageCount))
      throw new Error('小红书未确认草稿正文和图片，请核对草稿箱')
    await chrome.storage.local.set({[key]:{uid:opened.uid,hash:opened.hash,imageCount:opened.imageCount}})
    return {mediaId:'local-'+article.taskId}
  }
  const isInfoq=article.platform==='infoq'
  const key='editor:'+article.platform+':'+article.taskId
  const oldKey='draft:'+article.platform+':'+article.taskId
  const previous=await chrome.storage.local.get([key,oldKey])
  const oldId=String(previous[oldKey]??'')
  const stored=previous[key]||(/^[1-9]\d*$/.test(oldId)?(isInfoq?infoq+'/draft/'+oldId:zhihu+'/p/'+oldId+'/edit'):'')
  const pattern=isInfoq?/^https:\/\/xie\.infoq\.cn\/draft\/\d+\/?$/:/^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+\/edit\/?$/
  const entry=stored&&pattern.test(stored)?stored:isInfoq?draftbox:zhihu+'/write'
  if((article.verifyOnly||article.repair)&&!pattern.test(entry))throw new Error('尚无可核对的编辑地址，请查看平台草稿箱')
  return withDraftTab(entry,async tab=>{
    report(79,'打开文章编辑器')
    if(isInfoq && entry===draftbox)await pageCall(tab,entry,enterInfoq,[])
    async function editorUrl(allowNew){
      for(let i=0;i<150;i++){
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
      if(allowNew&&isInfoq){
        const [state]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
          const txt=document.body?.innerText||''
          if(/登录后|请登录|登录注册|验证码登录/.test(txt))return '请登录 InfoQ 写作社区'
          if(/手机号绑定|请绑定手机/.test(txt))return 'InfoQ 要求绑定手机号后才能创建草稿'
          if(/申请成为作者|申请入驻/.test(txt))return '当前 InfoQ 账号尚未开通作者权限'
          return 'InfoQ 未进入草稿编辑器，尚未写入正文'
        }}).catch(()=>[])
        throw new Error(state?.result||'InfoQ 未返回可用的草稿页面')
      }
      throw new Error(allowNew?'平台未打开文章写作页':'编辑器已接收正文，未返回草稿编辑地址，请核对平台草稿箱')
    }
    const page=await editorUrl(true)
    if(pattern.test(page))await chrome.storage.local.set({[key]:page})
    report(84,article.repair?'核对原稿并修复标题':article.verifyOnly?'核对原稿':'写入标题和正文')
    const content=isInfoq?await pageCall(tab,page,prepareToutiaoHtml,[html,'infoq']):html
    if(article.repair){
      if(page!==stored)throw new Error('InfoQ 编辑地址已改变，未修改草稿')
      await pageCall(tab,page,editRich,['infoq','repair',article.title,content,{url:page,original:html}])
    }else if(!article.verifyOnly)await pageCall(tab,page,editRich,[article.platform,'write',article.title,content,''])
    const url=await editorUrl(false)
    if(isInfoq&&page!==url)throw new Error('InfoQ 草稿编号已改变，请核对草稿箱')
    await chrome.storage.local.set({[key]:url})
    report(94,'重开并核对已保存的稿件')
    for(let i=0;i<3;i++){
      await wait(1800)
      try{
        await withDraftTab(url,check=>pageCall(check,url,editRich,[article.platform,'verify',article.title,content,'']))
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
