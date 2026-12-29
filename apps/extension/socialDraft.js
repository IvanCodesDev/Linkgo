import {withDraftTab} from './draftTabs.js'
import {checkExcerpt,onEditorOpen,prepareExcerpt} from './draftExcerpt.js'
import {prepareToutiaoHtml} from './toutiaoHeadings.js'
import {imageData} from './imageData.js'
import {saveLongArticle} from './saveLongArticle.js'

const infoq = 'https://xie.infoq.cn'
const draftbox=infoq+'/draftbox'
const zhihu = 'https://zhuanlan.zhihu.com'
const zhihuEditor=/^https:\/\/zhuanlan\.zhihu\.com\/p\/[1-9]\d*\/edit\/?$/
const redEditor = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

// A failed paste can already have a remote draft. Only the address saved for
// this task (or its legacy numeric ID) can be used to check it again.
export async function savedZhihuEditor(taskId){
  const key='editor:zhihu:'+taskId,legacy='draft:zhihu:'+taskId
  const row=await chrome.storage.local.get([key,legacy])
  const url=row[key]||(/^[1-9]\d*$/.test(row[legacy])?zhihu+'/p/'+row[legacy]+'/edit':'')
  if(url&&!zhihuEditor.test(url))throw new Error('知乎原稿地址无效，请核对草稿箱')
  return url
}

async function prepare(article,report) {
  let html=article.html
  // Readback compares structure and decodes the saved draft's images.
  // The source markers retain their positions even after local files expire.
  if(['infoq','xiaohongshu','zhihu'].includes(article.platform)&&article.verifyOnly&&!article.repair)return html
  const embedded=article.images.filter(image=>html.includes(image.marker))
  for(const [i,image] of embedded.entries()){
    report(35+Math.floor(40*i/embedded.length),'准备正文图片 '+(i+1)+'/'+embedded.length)
    let url=image.source
    if(image.formula&&['xiaohongshu','infoq'].includes(article.platform)){
      url=await imageData(url,{portable:true,minSide:110,formulaWidth:1000})
    }else if(article.platform==='xiaohongshu'&&!url.startsWith('data:image/')){
      url=await imageData(url,{portable:true})
    }else if(/^https:\/\/([\w-]+\.)*csdnimg\.cn\//i.test(url))url=await imageData(url)
    if(!/^(https:\/\/|data:image\/)/i.test(url))throw new Error('正文图片地址无效')
    html=html.replaceAll('src="'+image.marker+'"',()=> 'src="'+url.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"')
  }
  return html
}

// Use the same author entry that is displayed to a signed-in InfoQ writer.
export async function enterInfoq() {
  if(location.pathname!=='/draftbox')return {error:'未进入 InfoQ 草稿箱'}
  // The toolbar renders before the author profile. Clicking it during
  // hydration can route even a signed-in author to /application.
  let readySince
  for(let i=0;i<100;i++){
    if(document.readyState==='loading'||i<4){await new Promise(resolve=>setTimeout(resolve,250));continue}
    const actions=[...document.querySelectorAll('a,button,[role=button],.write-btn,span,div')].filter(el=>el.children.length<4&&!el.disabled&&!el.closest('a[href*="/draft/"],article'))
    const label=el=>el.textContent.replace(/[\uE000-\uF8FF\s]/g,'')
    if(actions.some(el=>label(el)==='登录')&&!actions.some(el=>label(el)==='草稿箱'))return {error:'请登录 InfoQ 写作社区'}
    const writers=actions.filter(el=>/^(写点什么|立即创作|开始创作|写文章|写作)$/.test(label(el)))
    const create=writers.find(el=>label(el)==='立即创作'&&el.getClientRects().length)||writers.find(el=>el.matches('button,a,[role=button],.write-btn'))||
      writers.find(el=>!writers.some(child=>child!==el&&el.contains(child)))
    const text=document.body.innerText||''
    const loaded=/草稿箱\s*[(（]\s*\d+\s*[)）]/.test(text)||
      (text.includes('草稿箱')&&/暂无草稿|还没有草稿|暂时没有草稿|草稿箱为空/.test(text))
    if(!loaded||!create)readySince=undefined
    else readySince??=Date.now()
    if(readySince!==undefined&&Date.now()-readySince>=1800){
      if(location.pathname!=='/draftbox')return {error:'InfoQ 草稿箱地址已改变，未创建草稿'}
      const anchor=create.closest('a[href]')
      if(anchor&&new URL(anchor.href,location.href).pathname==='/application')return {error:'当前 InfoQ 账号尚未开通作者权限'}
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
  const attempts=url===redEditor?180:90
  for (let i=0;i<attempts;i++) {
    await wait(250)
    const current = await chrome.tabs.get(tab.id)
    if (current.pendingUrl||current.url==='about:blank')continue
    if (!current.url)throw new Error('平台离开了授权的写作域名，无法确认当前页面')
    const dest=new URL(current.url)
    if (/^\/(?:login|signin)(?:\/|$)/.test(dest.pathname)||dest.hostname==='account.geekbang.org')throw new Error('请在当前浏览器登录目标平台')
    if(dest.origin!==expected.origin)throw new Error('平台没有返回指定站点的写作页')
    if (dest.pathname!==expected.pathname && !(expected.origin===zhihu&&zhihuEditor.test(dest.origin+dest.pathname)&&
      (expected.pathname==='/write'||expected.pathname.replace(/\/$/,'')===dest.pathname.replace(/\/$/,''))))throw new Error('平台未打开指定编辑页')
    const [response] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func,args})
    if(expected.origin===zhihu && func===editRich && (response?.result?.error || args[1]==='write')){
      const [check]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:zhihuSaveReceipt})
      if(check?.result?.error)throw new Error(check.result.error)
      if(args[1]==='write'&&response?.result?.pasted&&response.result.error&&zhihuEditor.test(check?.result?.url))
        throw Object.assign(new Error(response.result.error),{draftUrl:check.result.url})
    }
    if (!response?.result || response.result.error) throw new Error(response?.result?.error || '未收到编辑器确认')
    return response.result
  }
  if(url===redEditor)throw new Error('小红书长文编辑页加载超时，请核对草稿箱')
  throw new Error('编辑页加载超时')
}

// Serialized by Chrome. Use the platform's editor and its normal save flow.
export async function editRich(platform, mode, title, html, wantedId) {
  try {
    if(location.origin!==({xiaohongshu:'https://creator.xiaohongshu.com',zhihu:'https://zhuanlan.zhihu.com',infoq:'https://xie.infoq.cn'})[platform]) return {error:'目标编辑页已改变，已停止写入'}
    const pause = ms => new Promise(resolve=>setTimeout(resolve,ms))
    async function until(read, timeout=15000, finalRead=false) {
      const end = Date.now()+timeout
      do {
        const result = await read()
        if (result) return result
        await pause(200)
      } while (Date.now()<end)
      // Timers in inactive tabs can sleep past the deadline. Give image
      // checks one final observation without replaying their file event.
      return finalRead?read(true):null
    }
    const visible = el => el && el.getClientRects().length && !el.disabled
    const button = (labels,scope=document) => [...scope.querySelectorAll('button,[role=button],a,.btn,.new-btn,.save-btn,.tab,.draft-btn,span,div')].find(el=>visible(el)&&labels.includes(el.textContent.trim()) && (el.matches('button,a,[role=button]') || !el.children.length))
    const red = platform==='xiaohongshu'
    const fields = () => {
      const available=el=>visible(el)&&!el.readOnly&&!el.closest('[hidden],[aria-hidden=true],[inert],.cm-editor,.CodeMirror')&&
        !/副标题|查找|搜索|摘要|简介/.test([el.placeholder,el.dataset.placeholder,el.getAttribute('aria-label')].join(' '))
      const input = [...document.querySelectorAll('textarea[aria-label="长文标题"],input[aria-label="长文标题"],textarea[placeholder*="标题"],input[placeholder*="标题"],.title-input input,input.article-title')].find(available)
      const selector=platform==='zhihu'?'.public-DraftEditor-content[contenteditable=true]':'[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true],.gk-editor [contenteditable=true],.tiptap[contenteditable=true]'
      const editor=[...document.querySelectorAll(selector)].find(available) ||
        (platform==='infoq'&&[...document.querySelectorAll('[contenteditable=true]')].find(el=>available(el)&&el.getBoundingClientRect().width>220&&!el.closest('header,.title-input')))
      return visible(input)&&visible(editor)?{input,editor}:null
    }
    // A saved long article appears as an Edit card in the creator's Recent Drafts.
    // Use that UI and read the document back, including on retries of an older task.
    const source=new DOMParser().parseFromString(html,'text/html').body
    const info=platform==='infoq'
    const isZhihu=platform==='zhihu'
    function checkDraft(){
      if(info&&wantedId?.url&&location.origin+location.pathname!==wantedId.url)
        throw new Error('InfoQ 草稿地址已变化，已停止操作')
      if(isZhihu&&wantedId?.url&&(location.origin+location.pathname).replace(/\/$/,'')!==wantedId.url.replace(/\/$/,''))
        throw new Error('知乎草稿地址已变化，已停止操作，请核对草稿箱')
    }
    checkDraft()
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
    const uploading=el=>[...el.querySelectorAll('[role=status]')].some(status=>{
      if(!visible(status)||status.closest('[hidden],[aria-hidden=true]'))return false
      for(let node=status;node&&node!==el;node=node.parentElement){
        const style=getComputedStyle(node)
        if(style.visibility==='hidden'||style.display==='none'||style.opacity==='0')return false
      }
      return /上传中|正在上传|正在处理/.test(status.innerText||status.getAttribute('aria-label')||'')
    })
    const broken=el=>[...el.querySelectorAll('button,[role=button],[aria-label*="图片加载失败"]')].some(node=>
      visible(node)&&!node.closest('[hidden],[aria-hidden=true]')&&getComputedStyle(node).visibility!=='hidden'&&
      /图片加载失败/.test(node.getAttribute('aria-label')||node.innerText||''))
    // CodeMirror renders one PRE per visible line plus a language picker.
    // Compare each code block once, including whitespace inside code.
    function infoDocument(el,origins){
      // A ProseMirror node view may contain captions, counters and language
      // controls that are not part of the saved article. Prefer the editor's
      // own serialization, but still check the real images in the live DOM.
      if(!origins&&el.editor?.view?.dom===el&&typeof el.editor.getHTML==='function'){
        const saved=new DOMParser().parseFromString(el.editor.getHTML(),'text/html').body
        if(picturesIn(saved).length===picturesIn(el).length)return saved
      }
      const copy=el.cloneNode(true)
      if(origins){
        const children=el.childNodes
        copy.childNodes.forEach((node,i)=>origins.set(node,children[i]))
      }
      // Hover controls in InfoQ's read-only media nodes are often just
      // hidden spans. Pair these with their live counterparts before edits.
      const labels='[contenteditable=false] span,span[contenteditable=false],a span,a i'
      const liveLabels=el.querySelectorAll(labels)
      for(const [i,span] of copy.querySelectorAll(labels).entries()){
        if(span.childElementCount||span.closest('pre,code,figcaption,caption'))continue
        const label=normalize(span.textContent)
        const liveLabel=liveLabels[i]
        if(/^[\uE000-\uF8FF]+$/.test(label))span.remove()
        else if(el.isConnected&&liveLabel.closest('[contenteditable]')?.getAttribute('contenteditable')==='false'&&
          (!liveLabel.getClientRects().length||getComputedStyle(liveLabel).visibility==='hidden'))span.remove()
        else if(span.closest('[contenteditable=false]')&&/^(?:Plain Text|[A-Za-z][\w.+#-]{0,24})$/i.test(span.textContent.trim())){
          // The language picker can sit outside the code widget. Only
          // discard its label immediately before a block, never code text.
          const range=document.createRange()
          range.selectNodeContents(copy)
          range.setStartAfter(span)
          const next=[...copy.querySelectorAll('pre,.CodeMirror,.cm-editor')].find(n=>range.intersectsNode(n)&&!n.contains(span))
          if(next){
            range.setEndBefore(next)
            if(!normalize(range.toString()))span.remove()
          }
        }
      }
      const widgets='.CodeMirror,.cm-editor'
      const live=el.querySelectorAll(widgets)
      for(const [i,node] of copy.querySelectorAll(widgets).entries()){
        const parent=node.closest('[data-type=codeBlock],.code-block,.code-block-wrapper,pre')||node
        const pre=document.createElement('pre')
        const lines=[...node.querySelectorAll('.CodeMirror-code .CodeMirror-line,.cm-content .cm-line')]
        // CM6 virtualizes lines outside the viewport. Prefer its full document.
        const cm=live[i].querySelector('.cm-content')?.cmView
        const doc=cm?.view?.state?.doc??cm?.rootView?.view?.state?.doc
        pre.textContent=live[i].CodeMirror?.getValue?.()??doc?.toString()??(lines.length?lines.map(line=>line.textContent).join('\n'):node.textContent)
        parent.replaceWith(pre)
      }
      for(const node of copy.querySelectorAll('button,[role=button],[role=status],.code-toolbar,.code-block-header,.CodeMirror-gutters,.ProseMirror-widget'))node.remove()
      return copy
    }
    // Zhihu renders the empty caption prompt as real text in Draft.js. Only
    // exclude that exact UI string on a photo, never an authored caption.
    const captionHint=/^添加图片注释[，,]不超过140字[（(]可选[）)]$/
    function photoCaption(img){
      const figure=img.closest('figure')||img.closest('[data-block=true]')
      const caption=figure?.querySelector('figcaption')||img.nextElementSibling
      if(caption?.matches('figcaption'))return caption
    }
    const originalCaptions=isZhihu?picturesIn(source).map(img=>normalize(photoCaption(img)?.textContent||'')):[]
    function zhihuDocument(el){
      if(el===source||!el.querySelector('figcaption'))return el
      // Keep cloned images in the parsed document, away from the live page.
      const copy=source.ownerDocument.importNode(el,true)
      for(const [i,img] of picturesIn(copy).entries()){
        const caption=photoCaption(img)
        if(!caption||caption.querySelector('img,pre,code,a,'+headingTags))continue
        const text=content(caption)
        if(captionHint.test(text)&&originalCaptions[i]!==text)caption.remove()
      }
      return copy
    }
    const cleanCode=value=>value.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/[\u200b\ufeff]/g,'').replace(/\n$/,'')
    const positional=isZhihu||red&&(!wantedId?.hash||wantedId.hash.startsWith('v2:'))
    const signature=el=>{
      if(!info&&!positional)return [content(el),...Array.from(el.querySelectorAll(headingTags+',pre,'+imageSelector),n=>n.tagName)].join('|')
      const copy=info?infoDocument(el):isZhihu?zhihuDocument(el):el.cloneNode(true)
      if(red)for(const control of copy.querySelectorAll(controls))control.remove()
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
    const visibleImage=img=>{
      const src=img.currentSrc||img.src||''
      if(!img.complete||!img.naturalWidth||!img.naturalHeight)return false
      if(info&&mode==='verify'&&!/^https:\/\//i.test(src))return false
      // A 1px placeholder can be fully decoded while a lazy loader is
      // still waiting for the real asset to enter the viewport.
      if(img.naturalWidth===1&&img.naturalHeight===1&&
        [img.dataset.src,img.dataset.original].some(url=>url&&url!==src))return false
      return /^(https:\/\/|blob:|data:image\/)/i.test(src)
    }
    async function visitPictures(root,valid){
      const scroll=root.closest('[class*=scroll i]')||document.scrollingElement
      const top=scroll?.scrollTop
      // Do not scroll past a changed draft, or loop forever on a virtual list.
      const stop=Date.now()+6000
      try{
        const nodes=root.querySelectorAll(imageSelector+',[aria-label*="图片加载失败"],[data-type=image]')
        for(const node of nodes){
          checkDraft()
          if(!valid()||Date.now()>=stop)break
          if(!node.isConnected)continue
          const img=node.tagName==='IMG'?node:node.querySelector(imageSelector)
          if(img&&visibleImage(img))continue
          node.scrollIntoView?.({block:'center',behavior:'instant'})
          await pause(160)
        }
      }finally{if(scroll)scroll.scrollTop=top}
    }
    async function fingerprint(value){
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
      return (positional?'v2:':'')+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    }
    const expected=signature(source)
    let lastDecoded
    async function decodeImage(img){
      if(!document.hidden||typeof createImageBitmap!=='function')return img.decode?.()
      // Background tabs can defer the paint that resolves img.decode().
      // A decoded 1px bitmap also proves this exact resource is usable.
      try{
        const bitmap=await createImageBitmap(img,{resizeWidth:1,resizeHeight:1})
        bitmap.close()
      }catch{await img.decode()}
    }
    async function decodedCount(el){
      const images=picturesIn(el)
      for(const img of images)if(img.loading==='lazy')img.loading='eager'
      const decodedSources=new Map()
      let timer
      try{
        await Promise.race([
          Promise.allSettled(images.filter(visibleImage).map(async img=>{
            const src=img.currentSrc||img.src
            await decodeImage(img)
            decodedSources.set(img,src)
          })),
          new Promise(resolve=>{timer=setTimeout(resolve,4000)})
        ])
        // A faster image may have changed again while a slower one decoded.
        return picturesIn(el).filter(img=>visibleImage(img)&&decodedSources.get(img)===(img.currentSrc||img.src)).length
      }finally{clearTimeout(timer)}
    }
    async function decoded(el){
      const images=picturesIn(el)
      if(!images.length)return true
      for(const img of images)if(img.loading==='lazy')img.loading='eager'
      if(!images.every(visibleImage))return false
      lastDecoded=await decodedCount(el)
      if(lastDecoded!==images.length)return false
      const current=picturesIn(el)
      return current.length===images.length&&images.every((img,i)=>current[i]===img&&visibleImage(img))
    }
    let uid,resumeImages
    // Both native writers insert from last to first. Keep just the text
    // boundaries instead of cloning the full article with each insertion.
    const [text,...parts]=info||positional?JSON.parse(expected):[]
    const slots=parts.filter(([tag])=>tag==='IMG')
    const partialSignature=first=>{
      let index=0
      return JSON.stringify([text,...parts.filter(([tag])=>tag!=='IMG'||index++>=first)])
    }
    const suffixMatches=(root,count)=>{
      return count>=0&&count<=slots.length&&signature(root)===partialSignature(slots.length-count)
    }
    // Files are pasted in reverse. With consecutive photos there is no
    // text boundary between them, so appending at the next word reverses
    // the group. Anchor to the first photo of the already verified suffix.
    function beforeNextPhoto(root,index,range){
      if(!slots[index+1]||slots[index][1]!==slots[index+1][1])return
      const first=picturesIn(root)[0]
      if(!first)throw Error('未找到相邻配图，已停止插图，请核对草稿箱')
      const block=first.closest('[data-type=image],figure,[contenteditable=false]')
      const anchor=block&&block!==root&&root.contains(block)?block:first
      range.setStartBefore(anchor)
      range.collapse(true)
      return first
    }
    function redCard(){
      const cards=[...document.querySelectorAll('button,[role=button],.draft-item,.draft-card,[data-draft-id]')].filter(el=>{
        if(!visible(el))return false
        const label=el.getAttribute('aria-label')||''
        const cardTitle=[...el.querySelectorAll('span,div,p,strong')].some(n=>!n.children.length&&n.textContent.trim()===title)
        return (el.innerText||'').split('\n').some(line=>line.trim()===title) ||
          cardTitle&&/编辑|保存/.test(el.textContent)||label.startsWith(title+' ') && (label.includes('编辑')||label.includes('保存'))
      })
      const rows=cards.filter(el=>!cards.some(other=>other!==el&&other.contains(el)))
      if(rows.length>1)throw new Error('小红书中有多篇同名草稿，无法唯一确认本次稿件')
      return rows[0]
    }
    async function openCard(row){
      const legacy=typeof wantedId==='string'&&wantedId
      if(legacy && row?.dataset.draftId!==wantedId){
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
      if(row){
        const edit=button(['编辑','继续编辑'],row)||row.querySelector('[aria-label="编辑"],[title="编辑"]')||row
        edit.click()
      }
      let doc=await until(()=>{const f=fields();return f?.input.value===title&&f})
      if(!doc)throw new Error('未能打开该标题对应的小红书长文')
      const count=wantedId?.imageCount??(html?picturesIn(source).length:null)
      if(mode==='repair'){
        if(!html||!count||count!==picturesIn(source).length||wantedId?.hash&&wantedId.hash!==await fingerprint(expected))
          throw new Error('小红书原稿与回执不匹配，已停止修复')
        if(!await until(()=>content(doc.editor)===content(source)&&!uploading(doc.editor),10000))
          throw new Error('小红书正文已改变，已停止修复')
        // Autosave can lag behind local previews, even if some insertions
        // were acknowledged. A zero count also requires model verification.
        if(wantedId?.pending&&wantedId.uid===uid&&wantedId.hash?.startsWith('v2:')&&
          !picturesIn(doc.editor).length){
          let why
          const empty=()=>{
            const el=doc.editor
            const view=el.editor?.view||el.pmViewDesc?.view
            const model=view?.dom===el?view.state?.doc:el.pmViewDesc?.node
            why=!model?.descendants?'未获取文档结构':!el.isConnected||doc.input.value!==title?'标题变化':
              uploading(el)||broken(el)?'图片仍在处理':!suffixMatches(el,0)?'段落位置不符':
              el.querySelector('img:not(.ProseMirror-separator),figure,[data-type=image],[data-upload-id]')?'仍有图片占位':''
            if(why)return false
            let media=false,body=''
            model.descendants(node=>{
              if(node.isText)body+=node.text
              else if((node.isAtom&&!/^(hardBreak|hard_break|horizontalRule|horizontal_rule)$/.test(node.type.name))||
                /image|picture|media|photo|^img$/i.test(node.type.name))media=true
            })
            why=media?'文档仍含媒体节点':normalize(body)!==text?'文档文字不符':''
            return !why
          }
          if(!empty())throw new Error('小红书图片位置尚未确认（'+why+'），未补图，请核对草稿箱')
          await pause(1500)
          if(!empty())throw new Error('小红书原稿配图已变化，未补图，请核对草稿箱')
          return {resume:doc,inserted:0,empty}
        }
        if(wantedId?.pending&&positional&&Number.isInteger(wantedId.inserted)&&wantedId.inserted<count){
          await pause(1200)
          let existing=picturesIn(doc.editor)
          const view=doc.editor.editor?.view||doc.editor.pmViewDesc?.view
          const model=view?.dom===doc.editor?view.state?.doc:doc.editor.pmViewDesc?.node
          const positions=[],references=[]
          let offset=0
          model?.descendants?.((node,pos)=>{
            if(node.isText)offset+=normalize(node.text).length
            else if(/image|picture|^img$|^photo$/i.test(node.type.name)&&(node.isAtom||node.isLeaf)){
              positions.push(offset)
              references.push({node,pos})
              return false
            }
          })
          // A local autosave can finish after the extension has lost its
          // response. Accept only a suffix confirmed by both document layers.
          let restore='等待加载'
          const exact=model&&positions.length===existing.length&&positions.every((pos,i)=>pos===slots[count-existing.length+i]?.[1])
          // Some failed native uploads leave expired local previews in the
          // autosave. Only rehydrate the confirmed suffix of this same draft.
          if(exact&&existing.length&&existing.length<=count&&view?.dom===doc.editor&&view.dispatch&&
            wantedId.uid===uid&&doc.editor.isConnected&&doc.input.value===title&&
            suffixMatches(doc.editor,existing.length)&&!uploading(doc.editor)&&!existing.every(visibleImage)){
            await visitPictures(doc.editor,()=>doc.input.isConnected&&doc.input.value===title&&doc.editor.isConnected)
            if(model!==view.state.doc||!doc.editor.isConnected||doc.input.value!==title||!suffixMatches(doc.editor,existing.length)||uploading(doc.editor))
              throw Error('小红书图片位置尚未确认，配图正在变化，请稍后核对草稿箱')
            const originals=picturesIn(source).slice(-existing.length)
            const tr=view.state.tr
            for(const [i,img] of existing.entries()){
              if(visibleImage(img)||!img.complete)continue
              const {node,pos}=references[i]
              const src=originals[i].getAttribute('src')
              const attrs=node.attrs
              if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)||!attrs)continue
              const fields=['src','url','originUrl','originalUrl','previewUrl','localUrl','imageUrl','originalSrc']
              const sources=fields.filter(k=>typeof attrs[k]==='string'&&attrs[k])
              const keys=sources.filter(key=>attrs[key]===img.getAttribute('src')||attrs[key].startsWith('blob:'))
              if(!keys.length&&sources.length===1)keys.push(sources[0])
              if(!keys.length&&!sources.length&&Object.hasOwn(attrs,'src'))keys.push('src')
              if(!keys.length){restore='未匹配到失效图片地址';continue}
              const updated={...attrs}
              for(const key of keys)updated[key]=src
              tr.setNodeMarkup(pos,undefined,updated,node.marks)
            }
            if(tr.docChanged){
              view.dispatch(tr)
              restore='编辑器未载入替换图'
              await until(()=>picturesIn(doc.editor).every(visibleImage)&&!broken(doc.editor),8000)
              existing=picturesIn(doc.editor)
              if(existing.length!==positions.length)throw Error('小红书图片节点数量发生变化，已停止补图，请核对草稿箱')
            }
          }
          const issue=!doc.editor.isConnected||doc.input.value!==title?'标题变化':
            !existing.length||existing.length>count||!suffixMatches(doc.editor,existing.length)?'段落位置已变化':
            uploading(doc.editor)?'平台仍在上传':broken(doc.editor)||!existing.every(visibleImage)?'图片未加载':
            doc.editor.querySelectorAll('[data-type=image]').length>existing.length?'尚有图片占位':
            !exact&&(model||existing.length!==wantedId.inserted)?'文档位置已变化':''
          if(issue){
            const detail=issue==='图片未加载'&&exact?restore:issue
            throw new Error('小红书图片位置尚未确认（'+detail+'，已加载 '+existing.filter(visibleImage).length+'/'+count+' 张），请核对草稿箱')
          }
          if(existing.length===count)return {ready:true,uid,hash:await fingerprint(expected),imageCount:count}
          return {resume:doc,inserted:existing.length}
        }
        return {ready:true,uid,hash:await fingerprint(expected),imageCount:count}
      }
      // A restored long article may initially contain only empty image slots.
      // Request offscreen images and use the site's retry control once per
      // failed slot. Never insert a second file or modify a saved document here.
      const checkImages=async()=>{
        if(!doc.editor.isConnected||!doc.input.isConnected){
          const current=fields()
          if(!current||current.input.value!==title)return false
          doc=current
        }
        if(doc.input.value!==title)return false
        const images=picturesIn(doc.editor)
        for(const img of images)if(img.loading==='lazy')img.loading='eager'
        return (count===null||images.length===count)&&!broken(doc.editor)&&!uploading(doc.editor)&&await decoded(doc.editor)
      }
      const initiallyReady=await until(checkImages,3500)
      if(!initiallyReady){
        // Some versions mount offscreen images via an intersection observer
        // instead of native lazy-loading. Visit every slot in the hidden tab.
        await visitPictures(doc.editor,()=>doc.input.value===title&&doc.input.isConnected&&doc.editor.isConnected)
      }
      if(!initiallyReady&&!await until(checkImages,4500)){
        const retries=[...doc.editor.querySelectorAll('button,[role=button]')].filter(el=>
          visible(el)&&/^图片加载失败[，,]?点击重试$/.test(normalize(el.getAttribute('aria-label')||el.innerText||'')))
        for(const retry of retries){
          if(doc.input.value!==title||!doc.input.isConnected||!doc.editor.isConnected)throw new Error('小红书已离开指定草稿，请核对草稿箱')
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
      const stable=()=>doc.editor.isConnected&&doc.input.isConnected&&doc.input.value===title
      if(!await checkImages()||!stable())throw new Error('小红书重开后图片未能稳定显示，请核对草稿箱')
      const body=signature(doc.editor)
      const hash=await fingerprint(body)
      const required=wantedId?.hash||(!legacy&&await fingerprint(expected))
      if(!stable()||signature(doc.editor)!==body||!picturesIn(doc.editor).every(visibleImage))
        throw new Error('小红书核对时稿件已变化，请核对草稿箱')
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
      const opened=mode==='repair'&&wantedId?.pending&&wantedId.hash?.startsWith('v2:')&&fields()?.input?.value===title
      if(wantedId?.attachedOnly&&!opened)return {error:'当前小红书编辑器不属于这篇原稿，已停止补图'}
      let row=opened?null:await until(redCard,12000)
      if(!opened&&!row&&mode!=='write'){
        const box=[...document.querySelectorAll('button,[role=button],a,span')].find(el=>visible(el)&&/^草稿箱(?:\s*[（(]\d+[）)])?$/.test(el.textContent.trim()))
        box?.click()
        button(['长文','长文笔记'])?.click()
        row=await until(redCard,6000)
      }
      if(row||opened){
        const result=await openCard(row)
        if(!result.resume)return result
        resumeImages=result
      }else if(mode!=='write')return {error:'最近草稿中未找到本次小红书长文，请核对平台草稿箱'}
      if(!resumeImages&&!fields()){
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
    let {input,editor}=form
    checkDraft()
    if(platform==='infoq'&&mode==='write'){
      // Hydration can replace an initially blank form with a stored draft.
      await pause(2000)
      checkDraft()
      if(!input.isConnected||!editor.isConnected)return {error:'InfoQ 编辑器正在重载，请核对草稿箱'}
    }
    const sameContent=()=>editor.isConnected&&input.isConnected&&input.value===title&&signature(editor)===expected
    const emptyEditor=()=>!content(editor)&&!picturesIn(editor).length&&
      !editor.querySelector('figure,video,audio,iframe,table,pre,[data-upload-id],[data-type=image]')&&!uploading(editor)
    // Local previews may already decode while InfoQ is transferring the
    // files. Its progress message lives outside the editable document.
    // The editor may remount its image elements while a progress toast
    // is still visible. Track the ordered remote sources, not DOM identity.
    let remoteSince=0,remoteLast=''
    const remoteKey=images=>JSON.stringify(images.map(img=>img.currentSrc||img.src))
    const remoteImage=img=>/^https:\/\//i.test(img.src)&&/^https:\/\//i.test(img.currentSrc||img.src)
    const infoUpload=()=>{
      if(!info||mode==='verify')return
      const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
      while(walker.nextNode()){
        const text=walker.currentNode
        if(!text.data.includes('正在上传图片')||editor.contains(text))continue
        const parent=text.parentElement
        if(!visible(parent))continue
        const count=(parent.innerText||parent.textContent).match(/正在上传图片\s*(\d+)\s*\/\s*(\d+)/)
        if(count){
          // The writer can keep its completed "1 / 1" label mounted.
          // Require actual decoded remote pictures as independent evidence.
          const images=picturesIn(editor)
          const ready=images.length&&images.every(img=>visibleImage(img)&&remoteImage(img))
          if(ready&&count[1]===count[2])continue
          // In background tabs a 0/1 toast can stay frozen after the
          // editor has replaced the local URL. Require a *new* remote
          // image at the exact requested offset for at least 4 seconds.
          if(ready&&count[1]==='0'&&count[2]==='1'&&remoteLast&&remoteKey(images)===remoteLast&&remoteSince&&Date.now()-remoteSince>=4000)continue
          return count[1]+'/'+count[2]
        }
      }
    }
    const visited=new WeakSet()
    const visitAfter=Date.now()+1200
    const matches=async()=>{
      checkDraft()
      if((info||isZhihu)&&mode==='verify'&&(!visible(editor)||!visible(input))){
        const current=fields()
        if(!current)return false
        ;({editor,input}=current)
      }
      if(info&&mode==='verify'&&wantedId?.url&&slots.length&&input.value===title&&
        Date.now()>=visitAfter&&!visited.has(editor)){
        visited.add(editor)
        await visitPictures(editor,()=>input.isConnected&&input.value===title&&editor.isConnected)
        checkDraft()
      }
      if(infoUpload()||!sameContent())return false
      if(!info)return picturesIn(editor).every(img=>red?visibleImage(img):/^(https:\/\/|data:image\/)/i.test(img.getAttribute('src')||''))
      if(!await decoded(editor))return false
      checkDraft()
      return !infoUpload()&&sameContent()
    }
    function mismatch(el){
      const live=el
      if(isZhihu&&(!visible(input)||!visible(el)))return '编辑器仍在重载'
      if(isZhihu&&input.value!==title)return '文章标题不符'
      if(info)el=infoDocument(el)
      if(isZhihu)el=zhihuDocument(el)
      const count=q=>[el.querySelectorAll(q).length,source.querySelectorAll(q).length]
      // Only offer image-only recovery if the rest of the document matches.
      // A missing paragraph or heading cannot be fixed by adding images.
      const [actualHeadings,expectedHeadings]=count(headingTags)
      if(info&&actualHeadings!==expectedHeadings&&picturesIn(el).length!==picturesIn(source).length)
        return '标题和图片同时缺失（标题 '+actualHeadings+'/'+expectedHeadings+'，图片 '+picturesIn(el).length+'/'+picturesIn(source).length+'），请检查原稿排版'
      for(const [name,q] of [['标题',headingTags],['代码块','pre']]){
        const [actual,expected]=count(q)
        if(actual!==expected)return name+'数量不符（'+actual+'/'+expected+'）'
      }
      const actual=content(el),original=content(source)
      if(actual!==original){
        let start=0,end=0
        while(start<original.length&&original[start]===actual[start])start++
        while(end<Math.min(actual.length,original.length)-start&&original.at(-1-end)===actual.at(-1-end))end++
        const block=(root,index)=>{
          const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
          while(walker.nextNode()){
            const node=walker.currentNode
            index-=normalize(node.data).length
            if(index<0){
              const parent=node.parentElement
              if(info&&parent?.tagName==='SPAN'){
                const value=normalize(node.data)
                if(/^[\uE000-\uF8FF]+$/.test(value))return '工具图标'
                if(parent.closest('figure,figcaption,[data-type=image]'))return '图片说明'
                if(parent.closest('[contenteditable=false]'))return '编辑器控件 '+value.length+' 字'
              }
              return parent?.tagName||'正文'
            }
          }
          return '末尾'
        }
        return '正文第 '+(start+1)+' 字起不符（'+block(source,start)+' → '+block(el,start)+'，差异区间 '+(original.length-start-end)+' → '+(actual.length-start-end)+' 字）'
      }
      const [actualPictures,expectedPictures]=count(imageSelector)
      if(actualPictures!==expectedPictures){
        if(info&&actualPictures>0&&actualPictures<expectedPictures&&suffixMatches(live,actualPictures)&&
          picturesIn(live).every(img=>visibleImage(img)&&remoteImage(img))&&
          !uploading(live)&&!broken(live))return '已确认尾部配图（'+actualPictures+'/'+expectedPictures+'）'
        if(info&&!actualPictures&&!suffixMatches(live,0))return '原稿标题、代码或段落位置已变化，未补图'
        return '图片数量不符（'+actualPictures+'/'+expectedPictures+'）'
      }
      if(info||isZhihu){
        const code=source.querySelectorAll('pre')
        if([...el.querySelectorAll('pre')].some((n,i)=>cleanCode(n.textContent)!==cleanCode(code[i].textContent)))return '代码块内容或缩进不符'
        const before=JSON.parse(expected).slice(1),after=JSON.parse(signature(live)).slice(1)
        const names={IMG:'图片',PRE:'代码块'}
        for(const [i,[tag,offset,text]] of before.entries()){
          const [found,position,value]=after[i]||[]
          const name=names[tag]||tag
          if(tag!==found)return '第 '+(i+1)+' 处结构不符（'+name+' → '+(names[found]||found||'缺失')+'）'
          if(offset!==position)return '第 '+(i+1)+' 处'+name+'位置不符（'+offset+' → '+position+'）'
          if(text!==value)return '第 '+(i+1)+' 处'+name+'内容不符'
        }
        const images=picturesIn(live)
        if(isZhihu)return '配图地址尚未就绪'
        if(images.some(img=>!visibleImage(img)))return '配图尚未载入（'+images.filter(visibleImage).length+'/'+images.length+'）'
        if(lastDecoded!==undefined&&lastDecoded!==images.length)return '图片解码未完成（'+lastDecoded+'/'+images.length+'）'
        return '编辑器内容尚未稳定'
      }
      return '标题层级、图片地址或段落顺序不符'
    }
    if(mode==='verify'){
      if(await until(matches,info?20000:8000))return {ok:true}
      checkDraft()
      if(info){
        if(!visible(input)||!visible(editor))return {error:'InfoQ 编辑器仍在重载，请稍后核对草稿'}
        if(!input.value.trim()&&!content(editor)&&!picturesIn(editor).length)return {error:'InfoQ 重开后标题和正文均为空，未确认保存，请核对草稿箱'}
        if(input.value!==title)return {error:'InfoQ 重开后文章标题不符，请核对草稿箱'}
        if(wantedId?.url&&emptyEditor()&&!infoUpload()&&content(source))
          return {error:'InfoQ 原稿仅有标题，正文为空，请核对草稿箱'}
      }
      return {error:'重开草稿后'+mismatch(editor)+'，请核对草稿箱'}
    }
    if (!red&&await matches()) return {ok:true}
    const fillMissing=info&&mode==='repair'&&wantedId?.imagesOnly===true
    const insertedInfo=fillMissing&&Number.isSafeInteger(wantedId?.suffix)?wantedId.suffix:0
    const exactSuffix=()=>insertedInfo>=0&&insertedInfo<slots.length&&suffixMatches(editor,insertedInfo)&&
      picturesIn(editor).length===insertedInfo&&picturesIn(editor).every(img=>visibleImage(img)&&remoteImage(img))
    if(fillMissing){
      checkDraft()
      // Reopening can mount a blank form first, then replace it entirely.
      // Wait only for hydration. Never replay the body in repair mode.
      await until(()=>{
        checkDraft()
        const current=fields()
        if(!current)return false
        ;({input,editor}=current)
        return input.value===title&&exactSuffix()&&!infoUpload()
      },18000)
      if(!wantedId.url||location.origin+location.pathname!==wantedId.url||!picturesIn(source).length||
        !content(source)||input.value!==title||!exactSuffix())
        throw new Error('InfoQ 原稿已变化，未补图，请核对草稿箱。'+(input.value!==title?'标题不符':mismatch(editor)))
    }
    const emptyRecovery=info&&mode==='repair'&&!fillMissing&&wantedId?.emptyOnly===true
    if(emptyRecovery){
      await pause(3500)
      checkDraft()
      if(!wantedId.url||!input.isConnected||!editor.isConnected||input.value!==title||!emptyEditor()||infoUpload()||!content(source))
        throw new Error('InfoQ 原稿已变化，已停止补回正文，请核对草稿箱')
      mode='write'
    }
    if(info&&mode==='repair'&&!fillMissing){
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
      checkDraft()
      view.dispatch(tr)
      if(!await until(matches))throw new Error('InfoQ 标题修复后内容不符，请核对草稿箱')
      editor.blur()
      checkDraft()
      button(['保存草稿','保存'])?.click()
      return {ok:true}
    }
    if(!resumeImages&&!fillMissing&&!emptyRecovery){
      if (input.value.trim() || !emptyEditor()) return {error:info?
        'InfoQ 编辑页已有其他内容，已停止写入，请核对草稿箱':'编辑页已有其他内容，已停止写入'}
      if (input.maxLength>0 && title.length>input.maxLength) return {error:'标题超过平台长度限制'}
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,title)
      input.dispatchEvent(new Event('input',{bubbles:true}))
      if(info){
        input.dispatchEvent(new Event('change',{bubbles:true}))
        await pause(250)
        checkDraft()
        if(!input.isConnected||input.value!==title||!editor.isConnected||!emptyEditor())
          return {error:'InfoQ 标题或正文已变化，已停止写入，请核对草稿箱'}
      }
      if(platform==='zhihu'){
        await pause(350)
        const prompt=[...document.querySelectorAll('[role=dialog],.Modal,[aria-modal=true]')]
          .some(el=>visible(el)&&/绑定手机号后|设置手机号/.test(el.innerText))
        if(prompt)return {error:'知乎要求绑定手机号后才能保存本次草稿。请在知乎完成绑定，再重试此平台。'}
      }
    }
    // XHS drops inline data URIs during HTML paste. Let the native file
    // uploader insert each picture in its original position in the article.
    const pictures=[]
    const pasteBody=red?source.cloneNode(true):null
    if(red){
      const blobs=new Map()
      for(const image of pasteBody.querySelectorAll('img')){
        const slot=slots[pictures.length]
        if(!slot)return {error:'小红书原稿图片位置不明确，请核对草稿箱'}
        const src=image.getAttribute('src')||''
        if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src))return {error:'小红书未获得可上传的图片文件'}
        if(pictures.length<slots.length-(resumeImages?.inserted||0)&&!blobs.has(src))
          blobs.set(src,await (await fetch(src)).blob())
        pictures.push({offset:slot[1],blob:blobs.get(src)})
        image.remove()
      }
    }
    if(resumeImages){
      if(editor!==resumeImages.resume.editor||input!==resumeImages.resume.input||!suffixMatches(editor,resumeImages.inserted)||
        resumeImages.empty&&!resumeImages.empty())
        throw new Error('小红书原稿已变化，请核对草稿箱')
    }else if(!fillMissing){
      // A large data-URI paste can be flattened to one text block. For a
      // new draft with paragraph images, send only structured text first.
      // Leave the paragraphs in place for the checked file uploads below.
      let markup=red?pasteBody.innerHTML:html
      const separate=info&&mode==='write'&&wantedId?.url&&text&&slots.length>0&&
        picturesIn(source).every(img=>{
          if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(img.getAttribute('src')||''))return false
          // Display math is rendered inside a span. One formula must not
          // force the entire article back to a single large data-URI paste.
          const parent=img.matches('.math-display')&&img.parentElement.matches('span')?
            img.parentElement.parentElement:img.parentElement
          return parent===source||parent?.parentElement===source&&parent.matches('p')
        })
      if(separate){
        const body=source.cloneNode(true)
        for(const img of picturesIn(body)){
          if(img.parentElement===body)img.replaceWith(document.createElement('p'))
          else img.remove()
        }
        markup=body.innerHTML
      }
      const data=new DataTransfer()
      data.setData('text/html',markup)
      // InfoQ detects Markdown in the plain alternative, including "#"
      // inside Python comments, and can discard every HTML image and heading.
      if(!info)data.setData('text/plain',source.textContent)
      editor.focus()
      checkDraft()
      if(!editor.isConnected||!input.isConnected||input.value!==title||!emptyEditor()||infoUpload())
        return {error:'标题或正文已变化，已停止写入，请核对草稿箱'}
      const event=new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true})
      const view=info&&(editor.editor?.view||editor.pmViewDesc?.view)
      const blank=()=>view?.state?.doc?.childCount===1&&view.state.doc.firstChild?.type.name==='paragraph'&&
        view.state.doc.firstChild.content?.size===0
      if(separate&&view?.dom===editor&&blank()&&view.state.schema?.nodes?.heading&&
        typeof editor.editor?.commands?.setContent==='function'){
        // Use the article editor's own HTML parser before clipboard plugins
        // can reinterpret code comments as Markdown headings.
        editor.editor.commands.setContent(markup,true)
      }else if(separate&&editor.matches('.ProseMirror')&&typeof document.execCommand==='function'&&
        /(?:^|\n)\s*#{1,6}\s/m.test(source.querySelector('pre')?.textContent||'')&&!view?.pasteHTML){
        // Without an exposed view the clipboard plug-in may parse Python
        // comments as Markdown. Insert structured HTML into the empty host.
        const range=document.createRange(),selection=window.getSelection()
        range.selectNodeContents(editor)
        range.collapse(true)
        selection.removeAllRanges()
        selection.addRange(range)
        if(!document.execCommand('insertHTML',false,markup)&&emptyEditor())editor.dispatchEvent(event)
      }else if(view?.dom===editor&&typeof view.pasteHTML==='function'){
        // A false return explicitly declines the paste. Never replay a
        // delayed, partially accepted or indeterminate insertion.
        if(view.pasteHTML(markup,event)===false&&!event.defaultPrevented){
          await pause(1000)
          checkDraft()
          if(editor.isConnected&&input.isConnected&&input.value===title&&view.dom===editor&&
            !infoUpload()&&emptyEditor()&&
            (!view.state?.doc||blank())){
            editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
          }
        }
      }else editor.dispatchEvent(event)
    }
    if(pictures.length){
      const bodyText=content(source)
      if(!await until(()=>content(editor)===bodyText,5000))return {error:'小红书接收的正文不一致，未继续插图，请核对草稿箱'}
      // Work backwards so inserts cannot invalidate earlier positions.
      for(let i=pictures.length-1-(resumeImages?.inserted||0);i>=0;i--){
        const {offset,blob}=pictures[i]
        if(!editor.isConnected||input.value!==title||content(editor)!==bodyText)return {error:'长文内容已改变，停止插图，请核对草稿箱'}
        const walker=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT)
        let remaining=offset
        const range=document.createRange()
        range.selectNodeContents(editor)
        range.collapse(false)
        const nextPhoto=beforeNextPhoto(editor,i,range)
        while(!nextPhoto&&walker.nextNode()){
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
        // ProseMirror may map the DOM caret to an equivalent paragraph.
        // Compare the logical text position and preceding images instead.
        const atSlot=()=>{
          if(!selection.isCollapsed||!editor.contains(selection.anchorNode))return false
          const before=document.createRange()
          before.setStart(editor,0)
          before.setEnd(selection.anchorNode,selection.anchorOffset)
          const prefix=before.cloneContents()
          return content(prefix)===bodyText.slice(0,offset)&&!picturesIn(prefix).length
        }
        if(count!==pictures.length-1-i||input.value!==title||!editor.isConnected||!suffixMatches(editor,count)||!atSlot()||
          !count&&resumeImages?.empty&&!resumeImages.empty())
          return {error:'小红书编辑器正文或图片位置变化，请核对草稿箱'}
        const insert=document.querySelector('button[aria-label="插入图片"],button[title="插入图片"],[role=button][aria-label="插入图片"]')
        let picker
        if(insert&&visible(insert)&&!insert.closest('[aria-hidden=true],[hidden],[aria-disabled=true]')&&
           (!resumeImages||resumeImages.empty)){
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
        let readySince=0,observed=false,readyKey=''
        let failed=false
        const uploaded=await until(final=>{
          if(!editor.isConnected||!input.isConnected||input.value!==title)throw Error('小红书编辑页已变化，已停止插图，请核对草稿箱')
          const nodes=picturesIn(editor)
          for(const img of nodes)if(img.loading==='lazy')img.loading='eager'
          const busy=uploading(editor)
          const message=[...document.querySelectorAll('[role=alert],[class*=toast i],[class*=message-content]')]
            .find(el=>visible(el)&&/图片.{0,15}(上限|限制|格式|过大|失败)|最多.{0,8}张|上传失败/.test(el.innerText))
          if(message&&/^图片上传失败[，,]?请重新上传[。.]?$/.test(message.innerText.trim())){failed=true;return true}
          if(message)throw new Error('小红书提示'+message.innerText.trim().slice(0,55)+'，请核对草稿箱')
          if(nodes.length>count+1)throw new Error('小红书插入了多余图片，已停止，请核对草稿箱')
          if(busy||nodes.length!==count||broken(editor)||!button(['暂存离开','保存草稿']))observed=true
          // Only fall back to paste if the picker never started. A late
          // preview or a transient spinner rules out a second insertion.
          if(!final&&!observed&&picker&&Date.now()-start>8000&&editor.isConnected&&input.value===title&&content(editor)===bodyText){
            observed=true
            editor.focus()
            selection.removeAllRanges()
            selection.addRange(range)
            if(!atSlot()||!suffixMatches(editor,count)||!count&&resumeImages?.empty&&!resumeImages.empty())
              throw Error('小红书图片位置已变化，停止插图，请核对草稿箱')
            editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
          }
          if(nodes.length!==count+1||!nodes.every(visibleImage)||busy||broken(editor)||
             !button(['暂存离开','保存草稿'])||content(editor)!==bodyText){
            readySince=0
            return false
          }
          // There can be a short gap before the writer disables its save action.
          const key=remoteKey(nodes)
          if(!readySince||readyKey!==key){readySince=Date.now();readyKey=key}
          if(nextPhoto&&nodes[0]===nextPhoto&&Date.now()-readySince>=1000)
            throw new Error('小红书相邻图片顺序已变化，已停止插图，请核对草稿箱')
          return Date.now()-readySince>=1000
        },80000,true)
        if(failed||!uploaded){
          const nodes=picturesIn(editor)
          const reason=failed?'平台提示图片上传失败':broken(editor)?'解码失败':uploading(editor)?'平台仍在上传':
            content(editor)!==bodyText?'正文发生变化':!button(['暂存离开','保存草稿'])?'暂存按钮尚未就绪':
            nodes.length<=count?'未插入图片':nodes.filter(img=>!visibleImage(img)).length+' 张图片未加载'
          const message='小红书第 '+(i+1)+' 张图片上传未确认，已读到 '+nodes.length+' 张（'+reason+'），请核对草稿箱'
          if(positional&&nodes.length<=pictures.length&&editor.isConnected&&input.value===title&&
            suffixMatches(editor,nodes.length)){
            return {interrupted:true,message,uid,hash:await fingerprint(expected),inserted:nodes.length,imageCount:pictures.length}
          }
          return {error:message}
        }
        await pause(400)
      }
    }
    if(info&&picturesIn(source).length){
      await pause(800)
      if(!await until(()=>{checkDraft();return !infoUpload()},120000))
        return {error:'InfoQ 仍在上传图片（'+infoUpload()+'），尚未确认保存，请核对草稿箱'}
      // Some editor versions strip every inline data URI on HTML paste.
      // Only a fresh paste or an explicit image-only repair may insert
      // files. Never infer missing positions in a partially saved draft.
      const pictures=picturesIn(source)
      const unchanged=first=>editor.isConnected&&input.isConnected&&input.value===title&&
        !infoUpload()&&!uploading(editor)&&!broken(editor)&&signature(editor)===partialSignature(first)
      const canInsert=()=>unchanged(pictures.length-insertedInfo)&&(insertedInfo?
        exactSuffix()&&!editor.querySelector('[data-upload-id]'):
        !editor.querySelector('img:not(.ProseMirror-separator),figure,[data-type=image],[data-upload-id]'))
      if((mode==='write'||fillMissing)&&wantedId?.url&&slots.length===pictures.length&&canInsert()&&
        pictures.every(img=>/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(img.getAttribute('src')||''))){
        await pause(3500)
        checkDraft()
        if(canInsert()){
          for(let i=pictures.length-1-insertedInfo;i>=0;i--){
            const stop='InfoQ 第 '+(i+1)+'/'+pictures.length+' 张图片'
            const src=pictures[i].getAttribute('src')
            const type=src.slice(5,src.indexOf(';'))
            const bytes=Uint8Array.from(atob(src.slice(src.indexOf(',')+1)),c=>c.charCodeAt(0))
            const file=new File([bytes],'article-'+(i+1)+'.'+type.split('/')[1],{type})
            const clipboard=new DataTransfer()
            clipboard.items.add(file)
            const offset=slots[i][1]
            // Map a saved text boundary onto a live paragraph. Skip code
            // widgets and toolbars; never position a file inside their UI.
            const view=editor.editor?.view||editor.pmViewDesc?.view
            const range=document.createRange()
            const nextPhoto=beforeNextPhoto(editor,i,range)
            let placed=!!nextPhoto
            if(!placed&&view?.dom===editor&&view.domAtPos&&view.state?.doc?.descendants){
              let seen=0
              view.state.doc.descendants((node,pos)=>{
                if(placed)return false
                if(node.isTextblock&&seen===offset&&!node.type.spec?.code){
                  const point=view.domAtPos(pos+1)
                  if(editor.contains(point.node)){range.setStart(point.node,point.offset);placed=true}
                }
                if(node.isText)seen+=normalize(node.text).length
              })
            }
            if(!placed){
              // CodeMirror virtualizes code and adds a language picker.
              // Locate the boundary in the same cleaned text as readback,
              // then place the selection in its original, live paragraph.
              const origins=new Map()
              const clean=infoDocument(editor,origins)
              if(normalize(clean.textContent)===text){
                let seen=0
                for(const node of clean.childNodes){
                  const child=origins.get(node)
                  if(seen===offset&&child?.parentNode===editor&&child.matches?.('p,h1,h2,h3,h4,h5')){
                    range.setStart(child,0)
                    placed=true
                    break
                  }
                  const size=normalize(node.textContent).length
                  if(child?.matches?.('p')&&child.parentNode===editor&&seen<offset&&offset<seen+size&&
                     normalize(child.textContent)===normalize(node.textContent)){
                    // An inline equation may sit between styled runs. Count
                    // visible characters but place the caret in the raw text.
                    const walker=document.createTreeWalker(child,NodeFilter.SHOW_TEXT)
                    let remaining=offset-seen
                    while(walker.nextNode()){
                      const run=walker.currentNode
                      const n=normalize(run.data).length
                      if(n<remaining){remaining-=n;continue}
                      if(run.parentElement.closest('code,pre,[contenteditable=false],button,[role=button]'))break
                      let index=0
                      while(remaining>0&&index<run.length)remaining-=normalize(run.data[index++]).length
                      range.setStart(run,index)
                      placed=true
                      break
                    }
                    break
                  }
                  seen+=size
                }
                if(!placed&&offset===text.length){
                  range.setStart(editor,editor.childNodes.length)
                  placed=true
                }
              }
            }
            if(!placed)throw new Error(stop+'无法定位原段落，已停止插入，请核对草稿箱')
            range.collapse(true)
            editor.focus()
            const selection=window.getSelection()
            selection.removeAllRanges()
            selection.addRange(range)
            // ProseMirror can process a synthetic paste before the browser
            // fires selectionchange, leaving its internal caret at the end.
            if(view?.dom===editor&&view.posAtDOM&&typeof editor.editor?.commands?.setTextSelection==='function'){
              const position=view.posAtDOM(range.startContainer,range.startOffset)
              if(!Number.isSafeInteger(position)||position<0)throw new Error(stop+'无法定位原段落，请核对草稿箱')
              editor.editor.commands.setTextSelection(position)
              if(view.state.selection?.from!==position||view.state.selection?.to!==position)
                throw new Error(stop+'未能定位编辑器光标，请核对草稿箱')
            }
            document.dispatchEvent(new Event('selectionchange'))
            await pause(350)
            checkDraft()
            if(!selection.isCollapsed||!selection.anchorNode||!editor.contains(selection.anchorNode)||!unchanged(i+1))
              throw new Error(stop+'插入前正文已变化，请核对草稿箱')
            editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}))
            let stable=0
            const settledUpload=()=>{
              checkDraft()
              if(!editor.isConnected||!input.isConnected||input.value!==title)
                throw new Error(stop+'上传时编辑页已变化，请核对草稿箱')
              const imgs=picturesIn(editor)
              if(imgs.length>pictures.length-i)throw new Error(stop+'出现多余图片，已停止，请核对草稿箱')
              for(const img of imgs)if(img.loading==='lazy')img.loading='eager'
              const ready=imgs.length===pictures.length-i&&imgs.every(img=>visibleImage(img)&&remoteImage(img))
              if(ready&&signature(editor)===partialSignature(i)){
                const key=remoteKey(imgs)
                if(remoteLast!==key||!remoteSince){remoteSince=Date.now();stable=0}
                remoteLast=key
              }else{remoteSince=0;remoteLast=''}
              stable=ready&&unchanged(i)?stable+1:0
              const settled=stable>=4||stable>=2&&!!remoteSince&&Date.now()-remoteSince>=600
              if(settled&&nextPhoto&&imgs[0]===nextPhoto)
                throw new Error(stop+'与相邻图片顺序不符，已停止插图，请核对草稿箱')
              return settled
            }
            let complete=await until(settledUpload,30000,true)
            if(!complete){
              // The writer inserts a blob preview before the server returns
              // an image. Give only the expected slot a longer upload window.
              // Do not paste again or move the cursor during this wait.
              const imgs=picturesIn(editor)
              if(imgs.length===pictures.length-i&&!broken(editor)&&signature(editor)===partialSignature(i)&&
                (!remoteImage(imgs[0])||infoUpload()||uploading(editor)||remoteSince)){
                complete=await until(settledUpload,60000,true)
              }
            }
            if(!complete){
              const imgs=picturesIn(editor)
              const pos=JSON.parse(signature(editor)).slice(1).find(a=>a[0]==='IMG')?.[1]
              const detail=!imgs.length?'没有图片节点':pos!==offset?'位置 '+pos+'/'+offset:
                imgs.some(img=>/^(blob:|data:image\/)/i.test(img.currentSrc||img.src))?'仍为临时预览':
                !imgs.every(visibleImage)?'图片未加载':!imgs.every(remoteImage)?'图片状态未稳定':
                infoUpload()?'平台仍在上传 '+infoUpload():uploading(editor)||broken(editor)?'图片仍在处理':
                signature(editor)!==partialSignature(i)?mismatch(editor):'图片状态未稳定'
              throw new Error(stop+'未确认上传或位置（'+detail+'），请核对草稿箱')
            }
          }
        }
      }
    }
    if (!await until(matches,info?30000:15000)) return {error:'平台已接收部分内容，'+mismatch(editor)+'，请核对草稿箱',...(isZhihu?{pasted:true}:{})}
    if (!red) {
      editor.blur()
      checkDraft()
      if(info){
        button(['保存草稿','保存'])?.click()
        // Leave time for the writer's debounced autosave before reopening.
        await pause(3500)
        checkDraft()
      }
      return {ok:true}
    }
    return {ready:true,uid,hash:await fingerprint(expected),imageCount:picturesIn(source).length,
      ...(resumeImages?{insertedNow:pictures.length-resumeImages.inserted}:{})}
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
  if(/^\/p\/[1-9]\d*\/edit\/?$/.test(location.pathname))return {url:location.origin+location.pathname}
  const ids=new Set(attempts.filter(entry=>!entry.responseStatus||entry.responseStatus>=200&&entry.responseStatus<300)
    .map(entry=>new URL(entry.name).pathname.match(/\/articles\/(?:drafts\/(\d+)|(\d+)\/draft)\/?$/))
    .filter(Boolean).map(match=>match[1]||match[2]))
  if(ids.size===1)return {url:location.origin+'/p/'+[...ids][0]+'/edit'}
  if(ids.size>1)return {}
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
export function uploadedPictureCount(page,info){
  const url=new URL(page)
  if(location.origin!==url.origin||location.pathname!==url.pathname)return 0
  if(!info&&url.searchParams.get('target')!==new URL(location.href).searchParams.get('target'))return 0
  const selector=info?'.ProseMirror[contenteditable=true],.gk-editor [contenteditable=true],.tiptap[contenteditable=true]':
    '[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true]'
  const editors=[...document.querySelectorAll(selector)].filter(el=>el.getClientRects().length)
  if(editors.length!==1)return 0
  const images=editors[0].querySelectorAll('img:not(.ProseMirror-separator):not([role=presentation]):not([aria-hidden=true])')
  return [...images].filter(img=>img.complete&&img.naturalWidth>0&&img.naturalHeight>0&&
    (!info||/^https:\/\//i.test(img.currentSrc||img.src))&&!img.closest('button,[role=status]')).length
}
async function writeWithProgress(tab,page,args,report){
  const total=(args[3].match(/<img\b/gi)||[]).length
  const edit=()=>pageCall(tab,page,editRich,args)
  const info=args[0]==='infoq'
  if(!total||args[1]!=='write'&&!(args[1]==='repair'&&(info?args[4]?.imagesOnly:args[4]?.pending)))return edit()
  let last=0,stopped=false,timer
  const progress=async()=>{
    try{
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:uploadedPictureCount,args:[page,info]})
      const count=frame?.result
      if(!stopped&&Number.isInteger(count)&&count>last&&count<=total){
        last=count
        const percent=info?84+Math.floor(9*count/total):81+Math.floor(13*count/total)
        report(percent,(info?'载入正文图片 ':'插入长文图片 ')+count+'/'+total)
      }
    }catch{/* Native navigation can temporarily detach the editor. */}
    if(!stopped)timer=setTimeout(progress,2000)
  }
  timer=setTimeout(progress,2000)
  try{return await edit()}
  finally{stopped=true;clearTimeout(timer)}
}

// A continuation is confined to the exact draft from this invocation.
// Never turn a read-only check or an explicit repair into another write.
export async function socialDraft(article,report) {
  const fresh=!article.repair&&!article.verifyOnly&&!article.openOnly&&!article.confirmedNoDraft&&
    ['infoq','xiaohongshu'].includes(article.platform)
  const checkpoint={}
  try{return await socialAttempt(article,report,checkpoint)}
  catch(error){
    if(!fresh||!checkpoint.interrupted)throw error
    report(93,'重开本次草稿，核对已上传的图片')
    const {url,uid,hash}=checkpoint.interrupted
    if(url){
      // InfoQ may persist only a few images at a time (e.g. 6, 10, 13).
      // Require strictly increasing, independently verified suffixes. Never
      // replay a file after a stall with no durable progress.
      const total=article.html.match(/<img\b/gi)?.length||0
      let suffix=0
      for(let attempt=0;;attempt++){
        try{return await socialAttempt({...article,verifyOnly:true},report,{url})}
        catch(verification){
          const match=/^重开草稿后已确认尾部配图（(\d+)\/(\d+)），请核对草稿箱$/.exec(verification.message)
          if(!match||Number(match[2])!==total||Number(match[1])<=suffix||Number(match[1])>=total||attempt>=3)throw verification
          suffix=Number(match[1])
        }
        report(93,'InfoQ 已保存 '+suffix+'/'+total+' 张，继续补齐原稿配图')
        const retry={url}
        try{return await socialAttempt({...article,repair:true,imagesOnly:true,suffix},report,retry)}
        catch(error){if(retry.interrupted?.url!==url)throw error}
      }
    }
    if(uid&&hash){
      // Autosave can keep new image slots even if the uploader reports a
      // transient error. Never replay the body or restart without progress.
      let {inserted,imageCount}=checkpoint.interrupted
      for(let attempt=1;;attempt++){
        const retry={uid,hash}
        try{return await socialAttempt({...article,repair:true},report,retry)}
        catch(stall){
          const next=retry.interrupted
          if(!next||next.uid!==uid||next.hash!==hash||next.imageCount!==imageCount||
            next.inserted<=inserted||attempt>=3)throw stall
          inserted=next.inserted
          report(93,'重开小红书原稿，核对 '+inserted+'/'+imageCount+' 个图片位置')
        }
      }
    }
    throw error
  }
}

async function socialAttempt(article,report,checkpoint) {
  if(article.repair&&(article.verifyOnly||article.confirmedNoDraft||article.openOnly||!['infoq','xiaohongshu'].includes(article.platform)))
    throw new Error('只能修复已存在的指定草稿')
  const isZhihu=article.platform==='zhihu'
  if(isZhihu){
    const requirement=await openZhihuRequirement()
    if(requirement)throw new Error(requirement)
  }
  const savedZhihu=isZhihu&&await savedZhihuEditor(article.taskId)
  const html=savedZhihu?article.html:await prepare(article,report)
  if(article.platform==='xiaohongshu'){
    report(81,'打开小红书长文编辑器')
    const key='red-editor:'+article.taskId
    const saved=(await chrome.storage.local.get(key))[key]
    if(checkpoint.uid&&(!saved?.pending||saved.uid!==checkpoint.uid||saved.hash!==checkpoint.hash))
      throw new Error('小红书原稿回执已变化，未补图，请核对草稿箱')
    if(article.repair&&(!saved?.uid||!saved.hash||!saved.imageCount))
      throw new Error('缺少小红书原稿配图回执，请先核对草稿箱')
    // Explicit recovery may use the one open, matching editor. It belongs
    // to the user, so never close it. A fresh tab is still used for readback.
    const open=article.repair&&!checkpoint.uid&&saved?.pending&&saved.hash?.startsWith('v2:')&&chrome.tabs.query?
      (await chrome.tabs.query({url:redEditor})).filter(t=>t.url===redEditor&&!t.pendingUrl):[]
    const run=open.length===1?work=>work(open[0]):work=>withDraftTab(redEditor,work)
    const result=await run(async tab=>{
      const mode=article.repair?'repair':article.verifyOnly||saved?'recover':'write'
      const normalized=await pageCall(tab,redEditor,prepareToutiaoHtml,[html,'xiaohongshu'])
      if(mode==='write')await prepareExcerpt(tab,redEditor,article.title,article.excerpt)
      const target=open.length===1?{...saved,attachedOnly:true}:saved
      const status=await writeWithProgress(tab,redEditor,['xiaohongshu',mode,article.title,normalized,target||null],report)
      if(status.interrupted&&['write','repair'].includes(mode)&&status.uid&&status.hash?.startsWith('v2:')){
        const {uid,hash,inserted,imageCount}=status
        await chrome.storage.local.set({[key]:{uid,hash,inserted,imageCount,pending:true}})
        const canResume=mode==='write'&&!saved||mode==='repair'&&checkpoint.uid===uid&&checkpoint.hash===hash
        if(canResume&&Number.isInteger(inserted)&&inserted>0&&inserted<imageCount&&/平台仍在上传|平台提示图片上传失败/.test(status.message))
          checkpoint.interrupted={uid,hash,inserted,imageCount}
        throw new Error(status.message+'。可继续补齐配图')
      }
      if(!status.ready)return status.opened?{...status,...await checkExcerpt(tab,redEditor,article.title,article.excerpt)}:status
      if(!['write','repair'].includes(mode)||!status.uid||!status.hash)throw new Error('小红书未确认待保存的原稿')
      const receipt={uid:status.uid,hash:status.hash,imageCount:status.imageCount}
      await chrome.storage.local.set({[key]:{...receipt,pending:true}})
      report(95,'核对配图位置并暂存长文')
      const save=await pageCall(tab,redEditor,saveLongArticle,[article.title,normalized,mode==='repair',status.insertedNow??0])
      if(!save.staged)throw new Error('小红书未确认暂存，请核对草稿箱')
      return {staged:true,...receipt}
    })
    // Tear down the original page before checking, so a still-live blob URL
    // or in-memory draft cannot serve as proof that the images persisted.
    if(result.staged)report(97,'重开小红书长文并逐张核对配图')
    const opened=result.staged?await withDraftTab(redEditor,async tab=>{
      const saved=await pageCall(tab,redEditor,editRich,['xiaohongshu','recover',article.title,'',result])
      return {...saved,...await checkExcerpt(tab,redEditor,article.title,article.excerpt)}
    }):result
    if(!opened.opened||!opened.hash||!opened.uid||!Number.isSafeInteger(opened.imageCount)||
      result.staged&&(opened.hash!==result.hash||opened.uid!==result.uid||opened.imageCount!==result.imageCount))
      throw new Error('小红书未确认草稿正文和图片，请核对草稿箱')
    await chrome.storage.local.set({[key]:{uid:opened.uid,hash:opened.hash,imageCount:opened.imageCount}})
    return {mediaId:'local-'+article.taskId,...(opened.excerptMismatch?{excerptMismatch:true}:opened.excerptVerified?{excerptVerified:opened.excerptVerified}:{})}
  }
  const isInfoq=article.platform==='infoq'
  const key='editor:'+article.platform+':'+article.taskId
  const oldKey='draft:'+article.platform+':'+article.taskId
  let stored=savedZhihu
  if(isInfoq){
    const previous=await chrome.storage.local.get([key,oldKey])
    const oldId=String(previous[oldKey]??'')
    stored=previous[key]||(/^[1-9]\d*$/.test(oldId)?infoq+'/draft/'+oldId:'')
  }
  const pattern=isInfoq?/^https:\/\/xie\.infoq\.cn\/draft\/\d+\/?$/:zhihuEditor
  const entry=stored&&pattern.test(stored)?stored:isInfoq?draftbox:zhihu+'/write'
  if(checkpoint.url&&entry!==checkpoint.url)throw new Error('InfoQ 原稿地址已变化，未补图，请核对草稿箱')
  if((article.verifyOnly||article.repair)&&!pattern.test(entry))throw new Error('尚无可核对的编辑地址，请查看平台草稿箱')
  return withDraftTab(entry,async tab=>{
    report(79,'打开文章编辑器')
    if(isInfoq && entry===draftbox)await pageCall(tab,entry,enterInfoq,[])
    async function editorUrl(allowNew){
      for(let i=0;i<150;i++){
        const page=await chrome.tabs.get(tab.id)
        if(page.url){
          const dest=new URL(page.url)
          if(isInfoq&&dest.origin===infoq&&dest.pathname==='/application')throw new Error('InfoQ 转到创作者申请页，未创建草稿，请确认写作权限')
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
    if(isInfoq&&stored&&page!==stored)throw new Error('InfoQ 未打开指定草稿，请核对草稿箱')
    if(savedZhihu){
      if(page.replace(/\/$/,'')!==savedZhihu.replace(/\/$/,''))throw new Error('知乎未打开指定草稿，请核对草稿箱')
      report(94,'核对已保存的知乎稿件')
      await pageCall(tab,page,editRich,['zhihu','verify',article.title,html,{url:page}])
      return {url:page,...await checkExcerpt(tab,page,article.title,article.excerpt)}
    }
    if(pattern.test(page))await chrome.storage.local.set({[key]:page})
    report(84,article.repair?article.imagesOnly?'核对原稿并补齐配图':'核对原稿并修复标题':article.verifyOnly?'核对原稿':'写入标题和正文')
    const content=isInfoq?await pageCall(tab,page,prepareToutiaoHtml,[html,'infoq']):html
    if(isInfoq&&!article.repair&&(article.verifyOnly||stored)){
      // A failed upload can leave a complete or partial draft behind. Even
      // an old Studio's retry must first read that exact draft. A partial
      // match returns the checked suffix receipt for explicit image repair.
      report(94,'核对已保存的稿件')
      let blank=false
      try{await pageCall(tab,page,editRich,['infoq','verify',article.title,content,{url:page}])}
      catch(error){
        if(article.verifyOnly||!article.confirmedNoDraft||
          error.message!=='InfoQ 重开后标题和正文均为空，未确认保存，请核对草稿箱')throw error
        // The explicit blank retry below still has its own hydration,
        // URL, title and empty-editor guards before any paste.
        blank=true
      }
      if(!blank)return {url:page,...await checkExcerpt(tab,page,article.title,article.excerpt)}
    }
    if(!article.verifyOnly&&!article.repair&&!stored)await prepareExcerpt(tab,page,article.title,article.excerpt)
    if(article.repair){
      if(page!==stored)throw new Error('InfoQ 编辑地址已改变，未修改草稿')
    }
    if(isInfoq){
      const target=article.imagesOnly?{url:page,imagesOnly:true,suffix:article.suffix}:
        article.repair?{url:page,original:html,emptyOnly:article.emptyOnly===true}:{url:page}
      try{await writeWithProgress(tab,page,['infoq',article.repair?'repair':'write',article.title,content,target],report)}
      catch(error){
        if((!stored||article.imagesOnly&&checkpoint.url===page)&&pattern.test(page)&&/^InfoQ 第 \d+\/\d+ 张图片未确认上传或位置（(?:仍为临时预览|图片状态未稳定|平台仍在上传 0\/1)），请核对草稿箱$/.test(error.message))
          checkpoint.interrupted={url:page}
        throw error
      }
    }
    else if(!article.verifyOnly){
      try{await pageCall(tab,page,editRich,['zhihu','write',article.title,content,pattern.test(page)?{url:page}:''])}
      catch(error){
        if(!pattern.test(page)&&error.draftUrl)await chrome.storage.local.set({[key]:error.draftUrl})
        throw error
      }
    }
    const url=await editorUrl(false)
    if(isInfoq&&page!==url)throw new Error('InfoQ 草稿编号已改变，请核对草稿箱')
    if(isZhihu&&pattern.test(page)&&page.replace(/\/$/,'')!==url.replace(/\/$/,''))throw new Error('知乎草稿编号已改变，请核对草稿箱')
    await chrome.storage.local.set({[key]:url})
    report(94,'重开并核对已保存的稿件')
    for(let i=0;i<3;i++){
      await wait(1800)
      try{
        return await withDraftTab(url,async check=>{
          await pageCall(check,url,editRich,[article.platform,'verify',article.title,content,{url}])
          return {url,...await checkExcerpt(check,url,article.title,article.excerpt)}
        })
      }catch(error){if(i===2)throw error}
    }
  })
}

export async function openRedDraft(id,title,windowId,excerpt,review) {
  if(typeof title!=='string'||typeof id!=='string'||!id||id.length>160)throw new Error('缺少小红书草稿编号')
  return withDraftTab(redEditor,async (tab,reveal)=>{
    const key='red-editor:'+id.slice(6)
    const receipt=id.startsWith('local-')?(await chrome.storage.local.get(key))[key]:id
    if(!receipt)throw new Error('当前浏览器中没有这篇小红书草稿的回执')
    const result=await pageCall(tab,redEditor,editRich,['xiaohongshu','open',title,'',receipt])
    await reveal(windowId)
    if(result.opened)return {...result,...await onEditorOpen(tab,redEditor,title,excerpt,'xiaohongshu',review)}
    return result
  })
}
