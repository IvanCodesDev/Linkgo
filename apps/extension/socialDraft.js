import {withDraftTab,whileVisible,pageDeadline} from './draftTabs.js'
import {checkExcerpt,onEditorOpen,prepareExcerpt} from './draftExcerpt.js'
import {prepareToutiaoHtml} from './toutiaoHeadings.js'
import {articlePicturePlan,htmlPictureCount,htmlPictureSlots,imageData,ImageReadInterrupted} from './imageData.js'
import {saveLongArticle} from './saveLongArticle.js'

const infoq = 'https://xie.infoq.cn'
const draftbox=infoq+'/draftbox'
const infoqEditor=/^https:\/\/xie\.infoq\.cn\/draft\/[1-9]\d*\/?$/
// The original spelling also participates in older photo-order hashes.
// Accept a trailing slash redirect without changing the stored spelling.
const sameInfoq=(first,second)=>infoqEditor.test(first)&&infoqEditor.test(second)&&
  first.replace(/\/$/,'')===second.replace(/\/$/,'')
const zhihu = 'https://zhuanlan.zhihu.com'
const zhihuEditor=/^https:\/\/zhuanlan\.zhihu\.com\/p\/[1-9]\d*\/edit\/?$/
const redEditor = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

// A failed paste can already have a remote draft. Only the address saved for
// this task (or its legacy numeric ID) can be used to check it again.
export async function savedZhihuEditor(taskId){
  return (await zhihuRecord(taskId)).url
}

async function zhihuRecord(taskId){
  const key='editor:zhihu:'+taskId,legacy='draft:zhihu:'+taskId,orderKey='zhihu-order:'+taskId
  const row=await chrome.storage.local.get([key,legacy,orderKey])
  const url=row[key]||(/^[1-9]\d*$/.test(row[legacy])?zhihu+'/p/'+row[legacy]+'/edit':'')
  if(url&&!zhihuEditor.test(url))throw new Error('知乎原稿地址无效，请核对草稿箱')
  return {url,photos:url&&row[orderKey]?.url===url?row[orderKey]:undefined}
}

function validFileGroups(groups,html){
  return Array.isArray(groups)&&groups.filter(value=>value!==-1).length>1&&
    groups.length===htmlPictureCount(html)&&groups.every((value,i)=>
      Number.isSafeInteger(value)&&value>=-1&&value<=i&&(value===-1||groups[value]===value))
}

const csdnPicture=/^https:\/\/([\w-]+\.)*csdnimg\.cn\//i
// The file-paste paths accept WebP, including animation, but not BMP/AVIF.
const fileFormats={portable:true,allowWebp:true}

async function infoLink(source){
  try{return await imageData(source,{...fileFormats,timeoutMs:8000})}
  catch(error){
    // Only an unreadable response may have a usable native link. Never
    // fall back on an HTTP error, a login page or an incomplete file.
    if(error instanceof ImageReadInterrupted||error.name==='TimeoutError'){
      const url=new URL(source)
      if(url.protocol==='https:'&&!url.username&&!url.password)return source
    }
    throw error
  }
}

// One URL alongside file uploads would send the entire article through
// HTML paste, where the writer can strip every embedded picture. Preserve
// native link import when the browser cannot read the cross-origin file.
async function prepareMixedLinks(images,uses,sources,report){
  const links=images.filter(img=>!img.formula&&/^https:\/\//i.test(img.source)&&!csdnPicture.test(img.source))
  if(!links.length||!images.some(img=>img.formula||/^data:image\//i.test(img.source)||csdnPicture.test(img.source)))return
  for(let start=0;start<links.length;start+=3){
    report(35,'读取外链配图 '+(start+1)+'/'+links.length)
    const batch=await Promise.all(links.slice(start,start+3).map(async image=>{
      try{return await infoLink(image.source)}
      catch(error){
        const positions=uses.get(image.marker).join('、')
        const reason=/^原图|^图片服务|^转换图片/.test(error.message)?error.message:'请检查图片格式和地址'
        throw Error('InfoQ 第 '+positions+' 张图片读取失败，'+reason)
      }
    }))
    batch.forEach((data,i)=>sources.set(links[start+i].marker,data))
  }
}

// InfoQ inserts files from the end. The original still has all the markers,
// but the prepared editor HTML has no src on the already confirmed suffix.
// Neither a repeated image nor a legacy job carrying all files may replay it.
function socialPicturePlan(article){
  const {platform,html,images,cover}=article
  const label=platform==='infoq'?'InfoQ ':platform==='zhihu'?'知乎':'小红书'
  const saved=platform==='infoq'&&article.imagesOnly&&article.suffix
  const changed=()=>Error(label+'配图位置已变化，请重新核对草稿箱')
  const original=saved?Array.from(htmlPictureSlots(html)):null
  let files=images
  if(saved){
    if(!Number.isSafeInteger(saved)||saved<1||saved>=original.length)throw changed()
    const needed=new Set(original.slice(0,-saved).map(slot=>slot.key))
    const tail=original.slice(-saved)
    if(tail.some(slot=>slot.count!==1||!slot.key))throw changed()
    const confirmed=new Set(tail.map(slot=>slot.key))
    files=images.filter(({marker})=>needed.has(marker)||!confirmed.has(marker))
  }
  const bind=text=>{
    let end=text.length
    if(saved){
      const slots=text===html?original:Array.from(htmlPictureSlots(text))
      if(slots.length!==original.length||slots.slice(-saved).some(({count,key},i)=>
        count>1||count===1&&key!==original[original.length-saved+i].key))throw changed()
      end=slots.at(-saved).index
    }
    const render=articlePicturePlan(label,{html:text.slice(0,end),images:files,cover:platform==='infoq'?undefined:cover})
    if(platform==='infoq'&&!saved&&cover&&!render.inBody(cover))throw changed()
    return {render,tail:text.slice(end)}
  }
  const initial=bind(html)
  const order=initial.render.order
  return {order,fill(text,urls){
    const {render,tail}=text===html?initial:bind(text)
    if(render.order.length!==order.length||order.some((key,i)=>key!==render.order[i]))throw changed()
    return render(urls).html+tail
  }}
}

async function prepareImages(article,report,prepared) {
  // Readback compares structure and decodes the saved draft's images.
  // The source markers retain their positions even after local files expire.
  const info=article.platform==='infoq'
  const headingsOnly=info&&article.repair&&!article.imagesOnly&&!article.emptyOnly
  if(headingsOnly||article.verifyOnly&&!article.repair)return html=>html
  const plan=socialPicturePlan(article)
  const uses=new Map()
  for(const [i,marker] of plan.order.entries()){
    if(!uses.has(marker))uses.set(marker,[])
    uses.get(marker).push(i+1)
  }
  const embedded=article.images.filter(image=>uses.has(image.marker))
  const sources=new Map()
  if(info&&!article.imagesOnly)await prepareMixedLinks(embedded,uses,sources,report)
  for(const [i,image] of embedded.entries()){
    if(prepared?.has(image)){
      sources.set(image.marker,prepared.get(image))
      continue
    }
    report(35+Math.floor(40*i/embedded.length),'准备正文图片 '+(i+1)+'/'+embedded.length)
    let url=sources.get(image.marker)??image.source
    if(image.formula&&['xiaohongshu','infoq'].includes(article.platform)){
      url=await imageData(url,{portable:true,minSide:110,formulaWidth:1000})
    }else if((info||article.platform==='xiaohongshu')&&/^data:image\/(?:avif|bmp|x-ms-bmp)[;,]/i.test(url)){
      // One unsupported file would force InfoQ's entire article through
      // HTML paste. Convert just that file before opening either writer.
      url=await imageData(url,fileFormats)
    }else if(article.platform==='infoq'&&article.imagesOnly&&!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(url)){
      // Reuse the same per-picture fallback during an explicit repair.
      try{url=/^https:\/\//i.test(url)&&!csdnPicture.test(url)?await infoLink(url):await imageData(url,fileFormats)}
      catch(error){throw Error('InfoQ 补图时读取原图失败，请核对草稿箱。'+error.message)}
    }else if(info&&csdnPicture.test(url)||article.platform==='xiaohongshu'&&!url.startsWith('data:image/')){
      url=await imageData(url,fileFormats)
    }else if(csdnPicture.test(url))url=await imageData(url)
    if(!/^(https:\/\/|data:image\/)/i.test(url))throw new Error('正文图片地址无效')
    if(url!==image.source&&/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(url))prepared?.set(image,url)
    sources.set(image.marker,url)
  }
  // Keep the lightweight marked-up article through heading conversion and
  // readback. Only the original write needs to carry the actual image bytes.
  return (html,shared,fileGroups)=>{
    // A repeated screenshot crosses the scripting boundary once. Keep
    // its marker at each occurrence so separate slots still get files.
    const urls=new Map(sources)
    if(shared)for(const [marker,src] of sources){
      if(uses.get(marker)?.length>1&&src.startsWith('data:image/')){
        shared.set(marker,src)
        urls.set(marker,marker)
      }
    }
    // Keep equivalence classes, not file data or expiring URLs. Two
    // different markers may refer to the same original screenshot.
    const first=new Map()
    if(fileGroups&&sources.size>1)for(const marker of plan.order){
      const src=sources.get(marker)
      if(/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)&&!first.has(src))
        first.set(src,fileGroups.length)
      fileGroups.push(first.get(src)??-1)
    }
    return plan.fill(html,urls)
  }
}

// Use the same author entry that is displayed to a signed-in InfoQ writer.
export async function enterInfoq() {
  if(location.pathname!=='/draftbox')return {error:'未进入 InfoQ 草稿箱'}
  // The toolbar renders before the author profile. Clicking it during
  // hydration can route even a signed-in author to /application.
  let readySince
  for(let i=0;i<100;i++){
    if(document.readyState==='loading'||i<4){await new Promise(resolve=>setTimeout(resolve,250));continue}
    const actions=[...document.querySelectorAll('a,button,[role=button],.write-btn,span,div')].filter(el=>
      el.children.length<4&&!el.disabled&&el.getClientRects().length&&
      !el.closest('a[href*="/draft/"],article,[hidden],[inert],[aria-hidden=true],[disabled],[aria-disabled=true],dialog,[role=dialog]')&&
      getComputedStyle(el).visibility!=='hidden')
    const label=el=>el.textContent.replace(/[\uE000-\uF8FF\s]/g,'')
    if(actions.some(el=>label(el)==='登录')&&!actions.some(el=>label(el)==='草稿箱'))return {error:'请登录 InfoQ 写作社区'}
    const writers=actions.filter(el=>/^(写点什么|立即创作|开始创作|写文章|写作)$/.test(label(el)))
    const actual=writers.filter(el=>el.matches('button,a,[role=button],.write-btn')||
      !writers.some(child=>child!==el&&el.contains(child)))
    const create=actual.find(el=>label(el)==='立即创作')||actual[0]
    const text=document.body.innerText||''
    const loaded=/草稿箱\s*[(（]\s*\d+\s*(?:篇\s*)?[)）]/.test(text)||
      (text.includes('草稿箱')&&/暂无草稿|还没有草稿|暂时没有草稿|草稿箱为空/.test(text))
    if(!loaded||!create)readySince=undefined
    else readySince??=Date.now()
    if(readySince!==undefined&&Date.now()-readySince>=1800){
      if(location.pathname!=='/draftbox')return {error:'InfoQ 草稿箱地址已改变，未创建草稿'}
      const anchor=create.closest('a[href]')
      if(anchor){
        const address=new URL(anchor.href,location.href)
        if(address.origin!==location.origin)return {error:'InfoQ 写作入口已变化，未创建草稿'}
        if(/^\/application(?:\/|$)/.test(address.pathname))return {error:'当前 InfoQ 账号尚未开通作者权限'}
        anchor.target='_self'
      }
      create.click()
      return {started:true}
    }
    if(actions.some(el=>/申请成为作者|申请入驻/.test(el.textContent)))return {error:'当前 InfoQ 账号尚未开通作者权限'}
    await new Promise(resolve=>setTimeout(resolve,250))
  }
  return {error:'InfoQ 草稿箱未提供写文章入口'}
}

const lostFrame=/frame.*removed|document.*unloaded|execution context.*destroyed/i
async function pageCall(tab, url, func, args, onInvoke) {
  const expected = new URL(url)
  const attempts=url===redEditor?180:90
  const readOnly=expected.origin===infoq&&func===prepareToutiaoHtml||
    (expected.origin===infoq||zhihuEditor.test(url))&&func===editRich&&args[1]==='verify'
  let losses=0
  for (let i=0;i<attempts;i++) {
    await wait(250)
    const current = await chrome.tabs.get(tab.id)
    if (current.pendingUrl||current.url==='about:blank')continue
    if (!current.url)throw new Error('平台离开了授权的写作域名，无法确认当前页面')
    const dest=new URL(current.url)
    if (/^\/(?:login|signin)(?:\/|$)/.test(dest.pathname)||dest.hostname==='account.geekbang.org')throw new Error('请在当前浏览器登录目标平台')
    if(dest.origin!==expected.origin||dest.username||dest.password)throw new Error('平台没有返回指定站点的写作页')
    if (dest.pathname!==expected.pathname&&!sameInfoq(dest.origin+dest.pathname,url)&&!(expected.origin===zhihu&&zhihuEditor.test(dest.origin+dest.pathname)&&
      (expected.pathname==='/write'||expected.pathname.replace(/\/$/,'')===dest.pathname.replace(/\/$/,''))))throw new Error('平台未打开指定编辑页')
    if(!losses)onInvoke?.()
    let response
    try{
      const invocation=chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func,args})
      // Image-by-image operations have their own progress deadline below.
      // A native page's timers stop entirely when its tab is frozen.
      let frames
      if(func===enterInfoq)frames=await pageDeadline(invocation,40000,'InfoQ 创作入口暂未响应，请核对草稿箱')
      else if(func===prepareToutiaoHtml&&expected.origin===infoq)
        frames=await pageDeadline(invocation,12000,'InfoQ 写作页尚未响应，请核对草稿箱')
      else if(url===redEditor&&!onInvoke){
        const budget=func===prepareToutiaoHtml?15000:func===saveLongArticle?105000:180000
        frames=await pageDeadline(invocation,budget,'小红书长文编辑页尚未响应，请核对草稿箱')
      }else if(expected.origin===zhihu)
        frames=await pageDeadline(invocation,func===zhihuSaveReceipt?5000:105000,'知乎写作页未响应，请核对草稿箱')
      else frames=await invocation
      response=frames?.[0]
    }catch(error){
      if(!lostFrame.test(error.message)&&!(func===enterInfoq&&error.pageTimeout))throw error
      if(readOnly&&losses++<2)continue
      if(func!==enterInfoq)throw error
    }
    // A normal full-page navigation can destroy the script that clicked
    // Create. Observe that same tab, never click twice or invent a URL.
    if(!response?.result&&func===enterInfoq&&expected.href===draftbox){
      for(let n=0;n<12;n++){
        const page=await chrome.tabs.get(tab.id)
        const next=page.pendingUrl||page.url||''
        if(/^https:\/\/xie\.infoq\.cn\/draft\/[1-9]\d*\/?(?:[?#]|$)/.test(next))return {started:true}
        if(next&&next!=='about:blank'&&next.split(/[?#]/,1)[0]!==draftbox)break
        await wait(250)
      }
    }
    // A read can be repeated after revalidating the exact URL above.
    // A write or repair with a missing answer must go through readback.
    if(!response?.result&&readOnly&&losses++<2)continue
    if(expected.origin===zhihu && func===editRich && (response?.result?.error || args[1]==='write')){
      const [check]=await pageDeadline(chrome.scripting.executeScript({target:{tabId:tab.id},func:zhihuSaveReceipt}),
        5000,'知乎保存状态未返回，请核对草稿箱')
      if(check?.result?.error)throw new Error(check.result.error)
      if(args[1]==='write'&&response?.result?.pasted&&response.result.error&&zhihuEditor.test(check?.result?.url))
        throw Object.assign(new Error(response.result.error),{draftUrl:check.result.url})
    }
    if (!response?.result || response.result.error){
      const error=Error(response?.result?.error||'未收到编辑器确认')
      if(expected.origin===infoq&&func===editRich&&args[1]==='verify'&&response?.result?.suffixProof)
        error.suffixProof=response.result.suffixProof
      throw error
    }
    if(expected.origin===zhihu&&func===editRich&&response.result.ok!==true)
      throw Error('知乎未返回完整的编辑结果，请核对草稿箱')
    return response.result
  }
  if(url===redEditor)throw new Error('小红书长文编辑页加载超时，请核对草稿箱')
  throw new Error('编辑页加载超时')
}

// Serialized by Chrome. Use the platform's editor and its normal save flow.
export async function editRich(platform, mode, title, html, wantedId, sharedImages) {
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
    const info=platform==='infoq'
    const usable=el=>visible(el)&&!el.closest('[hidden],[aria-hidden=true],[inert],[aria-disabled=true],[aria-readonly=true]')&&
      !el.matches(':disabled')&&getComputedStyle(el).visibility!=='hidden'
    const fields = () => {
      const available=el=>visible(el)&&!el.readOnly&&!el.closest('[hidden],[aria-hidden=true],[inert],.cm-editor,.CodeMirror')&&
        usable(el)&&!el.closest('[role=dialog],dialog,[aria-modal=true],[role=toolbar]')&&
        !/副标题|查找|搜索|摘要|简介/.test([el.placeholder,el.dataset.placeholder,el.getAttribute('aria-label')].join(' '))
      const inputs = [...document.querySelectorAll('textarea[aria-label="长文标题"],input[aria-label="长文标题"],textarea[placeholder*="标题"],input[placeholder*="标题"],.title-input input,input.article-title')].filter(available)
      const selector=platform==='zhihu'?'.public-DraftEditor-content[contenteditable=true]':'[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true],.gk-editor [contenteditable=true],.tiptap[contenteditable=true]'
      let editors=[...document.querySelectorAll(selector)].filter(available)
      if(red||platform==='zhihu'){
        editors=editors.filter(el=>!editors.some(other=>other!==el&&other.contains(el)))
        if(inputs.length>1||editors.length>1)throw Error(red?'小红书有多个长文编辑区，请核对草稿箱':'知乎有多个文章编辑区，请核对草稿箱')
      }
      if(info){
        if(!editors.length)editors=[...document.querySelectorAll('[contenteditable=true]')].filter(el=>
          available(el)&&el.getBoundingClientRect().width>220&&!el.closest('header,.title-input'))
        editors=editors.filter(el=>!editors.some(other=>other!==el&&other.contains(el)))
        if(inputs.length!==1||editors.length!==1)return null
      }
      return inputs[0]&&editors[0]?{input:inputs[0],editor:editors[0]}:null
    }
    // A saved long article appears as an Edit card in the creator's Recent Drafts.
    // Use that UI and read the document back, including on retries of an older task.
    const source=new DOMParser().parseFromString(html,'text/html').body
    const shared=new Map(info?sharedImages:undefined)
    const photoSource=img=>{
      const marker=img.getAttribute('src')
      return shared.get(marker)||marker||''
    }
    const filePhoto=img=>/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(photoSource(img))
    const linkedPhoto=img=>{
      const src=photoSource(img)
      if(!/^https:\/\//i.test(src))return false
      try{
        const url=new URL(src)
        return !url.username&&!url.password
      }catch{return false}
    }
    const isZhihu=platform==='zhihu'
    let zhihuPage=isZhihu&&wantedId?.url?.replace(/\/$/,'')
    const atInfoqDraft=()=>!!wantedId?.url&&/^\/draft\/[1-9]\d*\/?$/.test(location.pathname)&&
      (location.origin+location.pathname).replace(/\/$/,'')===wantedId.url.replace(/\/$/,'')
    function checkDraft(){
      if(info&&wantedId?.url&&!atInfoqDraft())
        throw new Error('InfoQ 草稿地址已变化，已停止操作')
      if(isZhihu){
        // /write can be replaced with a draft ID during native autosave.
        // Once assigned, do not follow a second ID even in the same SPA.
        const page=(location.origin+location.pathname).replace(/\/$/,'')
        const assigned=/^https:\/\/zhuanlan\.zhihu\.com\/p\/[1-9]\d*\/edit$/.test(page)
        if(zhihuPage&&page!==zhihuPage||!assigned&&page!=='https://zhuanlan.zhihu.com/write')
          throw new Error('知乎草稿地址已变化，已停止操作，请核对草稿箱')
        if(assigned)zhihuPage=page
      }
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
    const incompleteCode=new WeakSet()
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
        const field=live[i].querySelector('.cm-content')
        const doc=field?.cmTile?.root?.view?.state?.doc??field?.cmView?.rootView?.view?.state?.doc??field?.cmView?.view?.state?.doc
        const full=live[i].CodeMirror?.getValue?.()??doc?.toString()
        if(full==null&&node.querySelector('.cm-gap'))incompleteCode.add(copy)
        pre.textContent=full??(lines.length?lines.map(line=>line.textContent).join('\n'):node.textContent)
        parent.replaceWith(pre)
      }
      for(const node of copy.querySelectorAll('button,[role=button],[role=status],.code-toolbar,.code-block-header,.CodeMirror-gutters,.ProseMirror-widget'))node.remove()
      return copy
    }
    // Zhihu renders the empty caption prompt as real text in Draft.js. Only
    // exclude that exact UI string on a photo, never an authored caption.
    const captionHint=/^添加图片注释[，,]不超过140字[（(]可选[）)]$/
    const captionLabel=/^添加图片(?:说明|注释)[（(](?:选填|可选)[）)]$/
    // This editor runs as a serialized function. Reconstruct FileReader
    // bytes locally for both paste paths without a second data URL fetch.
    function inlineBytes(src){
      const encoded=src.slice(src.indexOf(',')+1)
      try{
        if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(encoded)
        const raw=atob(encoded),bytes=new Uint8Array(raw.length)
        for(let j=0;j<raw.length;j++)bytes[j]=raw.charCodeAt(j)
        return bytes
      }catch{/* Never include the source data in a delivery error. */}
    }
    function photoCaption(img){
      const figure=img.closest('figure')||img.closest('[data-block=true]')
      const caption=figure?.querySelector('figcaption')||img.nextElementSibling
      if(caption?.matches('figcaption'))return caption
    }
    const originalCaptions=isZhihu?picturesIn(source).map(img=>normalize(photoCaption(img)?.textContent||'')):[]
    function zhihuDocument(el){
      if(el===source||!el.querySelector('figcaption,pre pre,.CodeMirror-code'))return el
      // Keep cloned images in the parsed document, away from the live page.
      const copy=source.ownerDocument.importNode(el,true)
      // Some code widgets use an outer PRE for layout or one PRE per
      // rendered line. Collapse only structural wrappers. The signature
      // still checks every character, indentation and position.
      for(const group of copy.querySelectorAll('.CodeMirror-code')){
        const lines=[...group.querySelectorAll('pre.CodeMirror-line')]
        if(!lines.length||group.querySelector('img,a,button,textarea,br')||
          group.textContent!==lines.map(line=>line.textContent).join(''))continue
        const pre=copy.ownerDocument.createElement('pre')
        pre.textContent=lines.map(line=>line.textContent).join('\n')
        group.replaceWith(pre)
      }
      for(const outer of copy.querySelectorAll('pre')){
        const inner=outer.querySelector('pre')
        if(inner&&outer.querySelectorAll('pre').length===1&&outer.textContent===inner.textContent&&
          !outer.querySelector('a,img,br,button,textarea'))inner.replaceWith(...inner.childNodes)
      }
      for(const [i,img] of picturesIn(copy).entries()){
        const caption=photoCaption(img)
        if(!caption||caption.querySelector('img,pre,code,a,'+headingTags))continue
        const text=content(caption)
        const hint=captionHint.test(text)||captionLabel.test(text)&&(
          caption.getAttribute('aria-hidden')==='true'||normalize(caption.dataset.placeholder||'')===text||
          [...caption.querySelectorAll('[aria-hidden=true],[data-placeholder]')].some(el=>
            content(el)===text&&(el.getAttribute('aria-hidden')==='true'||normalize(el.dataset.placeholder||'')===text)))
        if(hint&&originalCaptions[i]!==text)caption.remove()
      }
      return copy
    }
    // The editor wraps external links on its own redirect host. Compare
    // the actual destination and the linked range, not the redirect URL.
    function linkTarget(link){
      const raw=link.getAttribute('href')||''
      if(!/^https?:\/\//i.test(raw))return raw
      try{
        let url=new URL(raw)
        if(url.origin==='https://link.zhihu.com'&&url.pathname==='/'&&!url.username&&!url.password&&
           url.searchParams.getAll('target').length===1){
          const target=url.searchParams.get('target')
          if(/^https?:\/\//i.test(target))url=new URL(target)
        }
        return url.href
      }catch{return raw}
    }
    function articleLinks(root){
      const links=[]
      let offset=0,photos=0
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
      while(walker.nextNode()){
        const node=walker.currentNode
        if(node.nodeType===Node.TEXT_NODE)offset+=normalize(node.data).length
        else if(node.matches(imageSelector))photos++
        else if(node.matches('a[href]')){
          const href=linkTarget(node),label=content(node)
          const count=picturesIn(node).length
          links.push({href,label,key:JSON.stringify([href,label,offset,photos,count]),count})
        }
      }
      return links
    }
    const originalLinks=isZhihu?articleLinks(source):[]
    function sameLinks(body){
      if(!isZhihu||!originalLinks.length&&!body.querySelector('a[href]'))return true
      let i=0
      for(const link of articleLinks(body)){
        if(link.key===originalLinks[i]?.key){i++;continue}
        // A bare URL can acquire an automatic link. Do not accept changed
        // destinations for a prose label or a linked image.
        if(link.count||!link.label||![link.label,link.label+'/', 'mailto:'+link.label].includes(link.href))return false
      }
      return i===originalLinks.length
    }
    const cleanCode=value=>value.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/[\u200b\ufeff]/g,'').replace(/\n$/,'')
    const positional=isZhihu||red&&(!wantedId?.hash||wantedId.hash.startsWith('v2:'))
    // Image-only list items and quotes can share exactly the same text
    // offset. Include their ordinal in readback and partial repair checks.
    const scopes='li,blockquote'
    const sourceScopes=info?[...source.querySelectorAll(scopes)]:[]
    const signature=el=>{
      if(!info&&!positional)return [content(el),...Array.from(el.querySelectorAll(headingTags+',pre,'+imageSelector),n=>n.tagName)].join('|')
      // Zhihu callers share a caption-free snapshot for structure and links.
      const copy=info?infoDocument(el):isZhihu?el:el.cloneNode(true)
      if(incompleteCode.has(copy))return JSON.stringify([null])
      if(red)for(const control of copy.querySelectorAll(controls))control.remove()
      const parts=[content(copy)]
      const groups=sourceScopes.length?new Map([...copy.querySelectorAll(scopes)].map((node,i)=>[node,node.tagName+i])):null
      const walker=document.createTreeWalker(copy,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
      let offset=0
      while(walker.nextNode()){
        const n=walker.currentNode
        if(n.nodeType===Node.TEXT_NODE)offset+=normalize(n.data).length
        else if(n.matches(headingTags+',pre,'+imageSelector)){
          const value=n.tagName==='IMG'&&groups?groups.get(n.closest(scopes))||'':
            n.tagName==='PRE'?cleanCode(n.textContent):content(n)
          parts.push([n.tagName,offset,value])
        }
      }
      return JSON.stringify(parts)
    }
    const visibleImage=img=>{
      const src=img.currentSrc||img.src||''
      if(!img.complete||!img.naturalWidth||!img.naturalHeight)return false
      if((info||isZhihu)&&mode!=='write'&&!/^https:\/\//i.test(src))return false
      // A 1px placeholder can be fully decoded while a lazy loader is
      // still waiting for the real asset to enter the viewport.
      if(img.naturalWidth===1&&img.naturalHeight===1&&
        [img.dataset.src,img.dataset.original].some(url=>url&&url!==src))return false
      return /^(https:\/\/|blob:|data:image\/)/i.test(src)
    }
    async function visitPictures(root,valid,visited,pending){
      const scroll=root.closest('[class*=scroll i]')||document.scrollingElement
      const top=scroll?.scrollTop
      // Do not scroll past a changed draft, or loop forever on a virtual list.
      const stop=Date.now()+6000
      try{
        const nodes=pending?[pending]:root.querySelectorAll(imageSelector+',[aria-label*="图片加载失败"],[data-type=image]')
        for(const node of nodes){
          checkDraft()
          if(!valid()||Date.now()>=stop)break
          if(!node.isConnected)continue
          const img=node.tagName==='IMG'?node:node.querySelector(imageSelector)
          if(!pending&&img&&visibleImage(img))continue
          if(visited?.has(img||node))continue
          visited?.add(img||node)
          if(img?.loading==='lazy')img.loading='eager'
          node.scrollIntoView?.({block:'center',behavior:'instant'})
          await pause(160)
        }
      }finally{if(scroll)scroll.scrollTop=top}
    }
    async function fingerprint(value,prefix=positional){
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
      return (prefix?'v2:':'')+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    }
    const expected=signature(source)
    let lastDecoded
    // Reuse successful InfoQ decodes only within this invocation. A new
    // node or a change to either URL requires a fresh check.
    const decodedInfo=info||isZhihu?new WeakMap():null
    const decodedSource=img=>info||isZhihu?JSON.stringify([img.src,img.currentSrc||img.src]):img.currentSrc||img.src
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
      const decodedSources=decodedInfo||new Map()
      let timer
      try{
        await Promise.race([
          Promise.allSettled(images.filter(visibleImage).map(async img=>{
            const src=decodedSource(img)
            if(decodedSources.get(img)===src)return
            await decodeImage(img)
            if(decodedSource(img)===src)decodedSources.set(img,src)
          })),
          new Promise(resolve=>{timer=setTimeout(resolve,4000)})
        ])
        // A faster image may have changed again while a slower one decoded.
        return picturesIn(el).filter(img=>visibleImage(img)&&decodedSources.get(img)===decodedSource(img)).length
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
    if(info&&text===null)return {error:'原文代码块不完整，请在文章编辑器核对后再分发'}
    const slots=parts.filter(([tag])=>tag==='IMG')
    // Repeated text and consecutive pictures can share a text offset
    // across list items. Confirm the enclosing item/quote as well.
    const pictureScopes=sourceScopes.length?picturesIn(source).map(img=>sourceScopes.indexOf(img.closest(scopes))):[]
    const inScope=(root,node,index)=>{
      if(!pictureScopes.length)return true
      const parent=(node.nodeType===Node.TEXT_NODE?node.parentElement:node)?.closest(scopes)
      const expected=pictureScopes[index]
      return expected===-1?!parent:!!parent&&parent.nodeName===sourceScopes[expected]?.nodeName&&
        root.querySelectorAll(scopes)[expected]===parent
    }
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
      if(!slots[index+1]||slots[index][1]!==slots[index+1][1]||pictureScopes[index]!==pictureScopes[index+1])return
      const first=picturesIn(root)[0]
      if(!first)throw Error('未找到相邻配图，已停止插图，请核对草稿箱')
      const block=first.closest('[data-type=image],figure,[contenteditable=false]')
      const anchor=block&&block!==root&&root.contains(block)?block:first
      range.setStartBefore(anchor)
      range.collapse(true)
      return first
    }
    // The text signature cannot tell adjacent pictures apart. Bind a
    // second digest to stable media references while the writer still has
    // the new article open. Never retain a signed URL or a local preview.
    async function redPhotos(root,writing){
      const live=picturesIn(root)
      if(!live.length)return {}
      const original=writing?picturesIn(source):[]
      const seen=new Map(),paths=[]
      for(const [i,img] of live.entries()){
        const raw=img.getAttribute('src')||''
        let key
        if(/^https:\/\//i.test(raw)){
          const url=new URL(raw)
          if(!url.username&&!url.password&&url.pathname!=='/'){
            key=/\.xhscdn\.com$/i.test(url.hostname)?'xhs:'+url.pathname.split('!')[0]:url.origin+url.pathname
          }
        }else if(/^data:image\//i.test(raw)){
          key='data:'+await fingerprint(raw,false)
        }
        if(!key)continue
        if(writing&&original[i]){
          const src=original[i].getAttribute('src')
          if(seen.has(key)&&seen.get(key)!==src)
            throw Error('小红书不同配图返回了同一图片，已停止暂存，请核对草稿箱')
          seen.set(key,src)
        }
        paths.push(key)
      }
      // A per-tab blob has no durable identity. Keep the existing model
      // repair and explicit reopen checks for that editor version.
      if(paths.length!==live.length){
        if(wantedId?.photoOrder&&!writing)throw Error('小红书原稿配图仍为临时预览，请核对草稿箱')
        return {}
      }
      const photoOrder=await fingerprint(JSON.stringify(paths),false)
      if(wantedId?.photoOrder&&wantedId.photoOrder!==photoOrder)
        throw Error('小红书配图或图片顺序与暂存时不一致，请核对草稿箱')
      return {photoOrder}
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
          if(existing.length===count)return {ready:true,uid,hash:await fingerprint(expected),imageCount:count,...await redPhotos(doc.editor,true)}
          return {resume:doc,inserted:existing.length}
        }
        return {ready:true,uid,hash:await fingerprint(expected),imageCount:count,...await redPhotos(doc.editor,true)}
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
      const photos=picturesIn(doc.editor).map(img=>img.src)
      const media=await redPhotos(doc.editor,false)
      if(!stable()||signature(doc.editor)!==body||picturesIn(doc.editor).some((img,i)=>!visibleImage(img)||img.src!==photos[i]))
        throw new Error('小红书核对时稿件已变化，请核对草稿箱')
      if(required&&hash!==required)throw new Error('小红书草稿标题相同，但重开后的正文与本次稿件不一致')
      return {opened:true,uid,hash,imageCount:picturesIn(doc.editor).length,...media}
    }
    if(red){
      const response=await fetch('/api/galaxy/user/info',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)})
      if([403,429,451].includes(response.status)||response.headers?.has('retry-after'))
        return {error:'小红书暂时限制账号查询，请稍后重试'}
      if(response.status===401)return {error:'请登录小红书创作服务平台'}
      if(!response.ok||response.status===206||response.headers?.has('content-range'))
        return {error:'小红书账号查询未完成（HTTP '+response.status+'），请稍后重试'}
      const user=await response.json()
      const hint=[user?.message,user?.msg,user?.err_msg].filter(v=>typeof v==='string').join(' ')
      const codes=[user?.code,user?.errno,user?.err_no,user?.status_code].map(Number)
      if(codes.some(value=>[403,429,451].includes(value))||/安全验证|访问受限|人机验证|操作频繁|请求过于频繁|captcha|too many requests/i.test(hint))
        return {error:'小红书暂时限制账号查询，请检查平台提示'}
      if(codes.some(value=>value>=500&&value<600))return {error:'小红书账号查询暂时不可用，请稍后重试'}
      if(codes.includes(401)||/未登录|登录失效|登录已过期|请.*登录/.test(hint))return {error:'请登录小红书创作服务平台'}
      uid=user?.data?.userId
      if(!(typeof uid==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(uid)&&!/^(?:0+|-\d+|null|undefined|false|true|anonymous|guest|nan|infinity)$/i.test(uid)||
        Number.isSafeInteger(uid)&&uid>0)||user.success===false||user.error||user.errors?.length||
        [user.code,user.errno,user.err_no,user.status_code].some(code=>code!=null&&![0,'0'].includes(code)))
        return {error:'小红书未返回当前创作者账号信息'}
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
        if(mode==='write'&&row&&!wantedId)return {error:'小红书已有同名长文草稿，已保留原稿，请修改标题后再试'}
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
    const sameForm=()=>{
      const current=fields()
      return current?.input===input&&current.editor===editor
    }
    checkDraft()
    if(platform==='infoq'&&mode==='write'){
      // A loading shell can be replaced before the first edit. Resolve its
      // unique successor and let it hydrate. After writing, pin both nodes.
      await pause(2000)
      checkDraft()
      if(!sameForm()){
        const active=await until(()=>{checkDraft();return fields()},5000,true)
        if(!active)return {error:'InfoQ 编辑器正在重载，请核对草稿箱'}
        ;({input,editor}=active)
        await pause(1800)
        checkDraft()
        if(!sameForm())return {error:'InfoQ 编辑器正在重载，请核对草稿箱'}
      }
    }
    const sameContent=()=>{
      if(!editor.isConnected||!input.isConnected||input.value!==title||isZhihu&&!sameForm())return false
      const snapshot=isZhihu?zhihuDocument(editor):editor
      return signature(snapshot)===expected&&sameLinks(snapshot)
    }
    const emptyEditor=()=>!content(editor)&&!picturesIn(editor).length&&
      !editor.querySelector('figure,video,audio,iframe,table,pre,[data-upload-id],[data-type=image]')&&!uploading(editor)
    // Local previews may already decode while InfoQ is transferring the
    // files. Its progress message lives outside the editable document.
    // The editor may remount its image elements while a progress toast
    // is still visible. Track the ordered remote sources, not DOM identity.
    let remoteSince=0,remoteLast=''
    const remoteKey=images=>JSON.stringify(images.map(img=>img.currentSrc||img.src))
    const remoteImage=img=>/^https:\/\//i.test(img.src)&&/^https:\/\//i.test(img.currentSrc||img.src)
    const zhihuPhoto=img=>{
      const raw=img.getAttribute('src')?.trim()
      return !!raw&&!/^(?:[?#]|linkgoasset)/i.test(raw)&&remoteImage(img)
    }
    const confirmedPhoto=img=>visibleImage(img)&&remoteImage(img)&&decodedInfo.get(img)===decodedSource(img)
    // A responsive image can change currentSrc without changing the
    // document. Keep the ordered src values only for this write session.
    const photoKey=images=>JSON.stringify(images.map(img=>img.src))
    // Two adjacent pictures can trade places without changing any text
    // offsets. Keep two digests and indices of the original paths. Compare
    // order only when the same set of asset paths survived a fresh read.
    // CDN signatures, expiry parameters and the URLs never enter storage.
    const trackOrder=(isZhihu||info&&wantedId?.url)&&slots.length>1
    const savedOrder=trackOrder&&wantedId?.photoOrder?.split('.')
    const groups=savedOrder?.[2]?.split(',')
    const originals=savedOrder?picturesIn(source).map(img=>img.getAttribute('src')):[]
    // Two distinct uploads may return the same hosted asset.
    // Detect this even before there is a saved photo order. A
    // linked or unavailable original carries no evidence of file identity.
    const files=trackOrder?(wantedId?.fileGroups?.length===slots.length?wantedId.fileGroups:
      picturesIn(source).map(img=>filePhoto(img)?photoSource(img):-1)):[]
    const knownFiles=files.length===slots.length&&files.filter(value=>value!==-1).length>1
    const sameFile=(i,j)=>knownFiles&&files[i]!==-1&&files[i]===files[j]
    // Ignore signature rotation but retain query fields that identify
    // different files served from a shared endpoint.
    function photoAddress(img){
      const url=new URL(img.src)
      if(isZhihu&&/^pic\d+\.zhimg\.com$/.test(url.hostname))url.hostname='pic.zhimg.com'
      url.hash=''
      for(const key of [...url.searchParams.keys()]){
        if(/^(?:sign|signature|x-signature|expires|x-expires)$/i.test(key))url.searchParams.delete(key)
      }
      url.searchParams.sort()
      return url.href
    }
    function photoConflict(images,offset=0){
      if((!savedOrder&&!knownFiles)||images.length+offset!==slots.length||!images.every(remoteImage))return
      const seen=new Map()
      const uploaded=new Map()
      let conflict
      for(const [index,img] of images.entries()){
        const i=index+offset
        const key=photoAddress(img)
        if(knownFiles&&files[i]!==-1){
          const first=uploaded.get(key)
          if(first===undefined)uploaded.set(key,i)
          else if(!sameFile(first,i))return '第 '+(first+1)+'、'+(i+1)+' 张配图指向同一地址'
        }
        if(!savedOrder||offset)continue
        const previous=seen.get(key)
        if(previous===undefined)seen.set(key,i)
        else if(groups?.length===images.length&&groups[previous]!==groups[i]&&!sameFile(previous,i)&&
          !(originals[i]&&originals[i]===originals[previous]))
          conflict??='第 '+(previous+1)+'、'+(i+1)+' 张配图指向同一地址'
      }
      // Legacy receipts prove only that at least two paths were distinct.
      if(seen.size===1&&!(knownFiles&&files.every((_,i)=>sameFile(0,i)))&&
        !(originals.length===slots.length&&originals[0]&&originals.every(s=>s===originals[0])))
        return '原有的不同配图均指向同一地址'
      return conflict
    }
    const photoOrder=async images=>{
      if(!trackOrder||images.length!==slots.length||!globalThis.crypto?.subtle||typeof TextEncoder==='undefined')return
      const paths=images.map(img=>{
        const url=new URL(img.src)
        if(isZhihu&&/^pic\d*\.zhimg\.com$/.test(url.hostname))return 'zhimg:'+url.pathname
        return url.origin+url.pathname
      })
      const positions=new Map()
      const classes=paths.map((path,i)=>{
        if(!positions.has(path))positions.set(path,i)
        return positions.get(path)
      })
      if(positions.size<2)return
      // Zhihu can assign its URL after the paste. Its checkpoint is bound
      // to the final editor URL separately, never to the temporary /write.
      const digest=list=>fingerprint(JSON.stringify([isZhihu?'zhihu':wantedId.url,list]),false)
      const proof=await Promise.all([digest([...paths].sort()),digest(paths)])
      if(paths.length>2)proof.push(classes.join(','))
      return proof.join('.')
    }
    // Adjacent pictures have identical text offsets. A verified partial
    // draft therefore needs its own ordered proof before a later repair.
    // Ignore signed query parameters and never persist the actual paths.
    async function suffixProof(count){
      if(!info||!wantedId?.url||!count||!globalThis.crypto?.subtle||typeof TextEncoder==='undefined')return
      const nodes=picturesIn(editor).slice(-count)
      if(nodes.length!==count||!nodes.every(confirmedPhoto))return
      const paths=nodes.map(img=>{const u=new URL(img.src);return u.origin+u.pathname})
      const digest=await fingerprint(JSON.stringify([wantedId.url,slots.length,paths]),false)
      checkDraft()
      return {count,digest}
    }
    async function checkSuffix(){
      if(!info||!wantedId?.suffixProof)return
      const before=photoKey(picturesIn(editor))
      const proof=await suffixProof(wantedId.suffixProof.count)
      if(!sameForm()||before!==photoKey(picturesIn(editor))||proof?.digest!==wantedId.suffixProof.digest)
        throw Error('InfoQ 重开后配图顺序与保存前不符，请核对草稿箱')
    }
    async function zhihuResult(){
      const before=photoKey(picturesIn(editor))
      const order=await photoOrder(picturesIn(editor))
      checkDraft()
      if(!sameContent()||before!==photoKey(picturesIn(editor))||!picturesIn(editor).every(confirmedPhoto))
        return {error:'知乎保存时内容或配图发生变化，请核对草稿箱',pasted:true}
      return order?{ok:true,photoOrder:order}:{ok:true}
    }
    let verifiedPhotos
    const infoUpload=()=>{
      if(!info)return
      const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
      while(walker.nextNode()){
        const text=walker.currentNode
        if(!text.data.includes('正在上传图片')||editor.contains(text))continue
        const parent=text.parentElement
        if(!usable(parent))continue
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
          if(count[1]==='0'&&count[2]==='1'){
            // A reopened draft has no in-flight paste to time. Only the
            // complete, matching document may outlive a stale progress
            // toast. A partial suffix must still wait for the queue.
            if(mode==='verify'){
              if(!ready||images.length!==slots.length||!sameContent()||uploading(editor)||broken(editor)){
                remoteSince=0
                remoteLast=''
              }else{
                const key=remoteKey(images)
                if(key!==remoteLast||!remoteSince)remoteSince=Date.now()
                remoteLast=key
              }
            }
            if(ready&&remoteLast&&remoteKey(images)===remoteLast&&remoteSince&&Date.now()-remoteSince>=4000)continue
          }
          return count[1]+'/'+count[2]
        }
      }
    }
    // A single editor can hydrate in batches and replace its placeholders.
    // Resume after the six-second scroll budget, once per actual image node.
    const visited=new WeakSet()
    const visitAfter=Date.now()+1200
    async function loadDraftPictures(){
      if(!wantedId?.url||!slots.length||input.value!==title||Date.now()<visitAfter)return
      await visitPictures(editor,()=>input.isConnected&&input.value===title&&editor.isConnected,visited)
      checkDraft()
    }
    // Reloading resets the browser's lazy loader. Give this tab more
    // time only for a new high in loaded images at expected positions.
    async function waitForInfoPictures(read,timeout){
      if(!slots.length||!wantedId?.url)return until(read,timeout,true)
      const start=Date.now()
      let deadline=start+timeout,best=0
      for(;;){
        const result=await read()
        checkDraft()
        if(result)return result
        const now=Date.now()
        if(now>=start+55000)return false
        if(visible(editor)&&visible(input)&&input.value===title){
          const images=picturesIn(editor)
          const ready=images.filter(img=>visibleImage(img)&&remoteImage(img)).length
          if(ready>best&&images.length<=slots.length&&suffixMatches(editor,images.length)){
            best=ready
            deadline=Math.max(deadline,now+12000)
          }
        }
        if(now>=deadline)return false
        await pause(200)
      }
    }
    let zhihuPasted=false
    const matches=async()=>{
      checkDraft()
      if((info||isZhihu)&&mode==='verify'&&(!visible(editor)||!visible(input)||!sameForm())){
        const current=fields()
        if(!current)return false
        ;({editor,input}=current)
      }
      if((info||isZhihu)&&(mode==='verify'||wantedId?.imagesOnly))await loadDraftPictures()
      if(infoUpload()||!sameContent())return false
      if(isZhihu){
        // Relative CDN links resolve on the live page. A base64 placeholder
        // can already decode locally and still be lost on a fresh read.
        const images=picturesIn(editor)
        if(!images.length)return true
        if(!images.every(zhihuPhoto)||!await decoded(editor))return false
        checkDraft()
      }
      if(!info&&!isZhihu)return picturesIn(editor).every(visibleImage)
      if(info&&(!picturesIn(editor).every(remoteImage)||!await decoded(editor)))return false
      if(info&&wantedId?.suffixProof)await checkSuffix()
      if(wantedId?.photoOrder||knownFiles){
        const images=picturesIn(editor)
        const conflict=photoConflict(images)
        if(conflict){
          // The first native paste may briefly render a shared preview.
          // Wait for its replacement, without another write or a new tab.
          if(mode==='verify'||info&&mode==='write'||zhihuPasted)return false
          throw Error(conflict+'，请核对草稿箱')
        }
      }
      if(wantedId?.photoOrder){
        const images=picturesIn(editor)
        const before=photoKey(images)
        const current=await photoOrder(images)
        checkDraft()
        if(photoKey(picturesIn(editor))!==before)return false
        const observed=current?.split('.')
        if(observed&&observed[0]===savedOrder[0]&&observed[1]!==savedOrder[1])
          throw new Error((isZhihu?'知乎':'InfoQ')+' 重开后配图顺序与保存前不符，请核对草稿箱')
      }
      checkDraft()
      if(isZhihu)return sameContent()&&picturesIn(editor).every(img=>zhihuPhoto(img)&&confirmedPhoto(img))
      return !infoUpload()&&sameContent()&&picturesIn(editor).every(confirmedPhoto)&&!broken(editor)&&!uploading(editor)
    }
    async function saveInfo(){
      const photos=verifiedPhotos??photoKey(picturesIn(editor))
      const order=await photoOrder(picturesIn(editor))
      checkDraft()
      editor.blur()
      checkDraft()
      if(!sameForm())throw new Error('InfoQ 保存时编辑器正在重载，请核对草稿箱')
      const images=picturesIn(editor)
      if(!sameContent()||photoKey(images)!==photos||!images.every(remoteImage)||infoUpload()||uploading(editor)||broken(editor))
        throw new Error('InfoQ 保存前正文或图片已变化，已停止操作，请核对草稿箱')
      // Never click article text, a media dialog or a disabled button's
      // child. If a save action is ambiguous, rely on autosave + readback.
      const selector='button,[role=button],a,.btn,.save-btn,.draft-btn'
      const actions=[...document.querySelectorAll(selector)].filter(el=>
        usable(el)&&!el.closest('[contenteditable],[disabled],dialog,[role=dialog],[aria-modal=true],a[href],[formaction],[type=submit],[type=reset]')&&
        !(el.type==='submit'&&el.form)&&!el.parentElement?.closest('button,a,[role=button]')&&
        !/发布|提交|删除|publish|submit|delete/i.test([el.getAttribute('aria-label'),el.getAttribute('title'),el.id].join(' ')))
      for(const label of ['保存草稿','保存']){
        const candidates=actions.filter(el=>el.textContent.trim()===label)
        if(!candidates.length)continue
        if(candidates.length===1)candidates[0].click()
        break
      }
      // Let the writer finish its debounced autosave before reopening.
      await pause(3500)
      checkDraft()
      return order?{ok:true,photoOrder:order}:{ok:true}
    }
    function mismatch(el){
      const live=el
      if(isZhihu&&(!visible(input)||!visible(el)))return '编辑器仍在重载'
      if(isZhihu&&input.value!==title)return '文章标题不符'
      if(info)el=infoDocument(el)
      if(incompleteCode.has(el))return '代码块尚未载入完整内容'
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
        if(info&&actualPictures>0&&actualPictures<expectedPictures&&suffixMatches(live,actualPictures)&&!infoUpload()&&
          picturesIn(live).every(confirmedPhoto)&&!live.querySelector('[data-upload-id]')&&
          !uploading(live)&&!broken(live))return photoConflict(picturesIn(live),expectedPictures-actualPictures)||
            '已确认尾部配图（'+actualPictures+'/'+expectedPictures+'）'
        if(info&&!actualPictures&&!suffixMatches(live,0))return '原稿标题、代码或段落位置已变化，未补图'
        return '图片数量不符（'+actualPictures+'/'+expectedPictures+'）'
      }
      if(info||isZhihu){
        const code=source.querySelectorAll('pre')
        if([...el.querySelectorAll('pre')].some((n,i)=>cleanCode(n.textContent)!==cleanCode(code[i].textContent)))return '代码块内容或缩进不符'
        const before=JSON.parse(expected).slice(1),after=JSON.parse(signature(isZhihu?el:live)).slice(1)
        const names={IMG:'图片',PRE:'代码块'}
        for(const [i,[tag,offset,text]] of before.entries()){
          const [found,position,value]=after[i]||[]
          const name=names[tag]||tag
          if(tag!==found)return '第 '+(i+1)+' 处结构不符（'+name+' → '+(names[found]||found||'缺失')+'）'
          if(offset!==position)return '第 '+(i+1)+' 处'+name+'位置不符（'+offset+' → '+position+'）'
          if(info&&tag==='IMG'&&text!==value)return '配图所在的列表项或引用段不符'
          if(text!==value)return '第 '+(i+1)+' 处'+name+'内容不符'
        }
        const images=picturesIn(live)
        const conflict=photoConflict(images)
        if(conflict&&images.every(confirmedPhoto))return conflict
        if(isZhihu){
          if(!sameLinks(el))return '链接目标或位置不符'
          let i=images.findIndex(img=>!zhihuPhoto(img)||!visibleImage(img))
          if(i<0)i=images.findIndex(img=>!confirmedPhoto(img))
          if(i<0)return '编辑器内容尚未稳定'
          return '第 '+(i+1)+' 张配图'+(!zhihuPhoto(images[i])?'仍为临时预览或缺少可用地址':'尚未载入或解码')
        }
        if(images.some(img=>!visibleImage(img)))return '配图尚未载入（'+images.filter(visibleImage).length+'/'+images.length+'）'
        if(lastDecoded!==undefined&&lastDecoded!==images.length)return '图片解码未完成（'+lastDecoded+'/'+images.length+'）'
        return '编辑器内容尚未稳定'
      }
      return '标题层级、图片地址或段落顺序不符'
    }
    if(mode==='verify'){
      const stableRead=async()=>{
        if(!await matches())return false
        const body=editor,subject=input,photos=photoKey(picturesIn(editor))
        await pause(400)
        return await matches()&&body===editor&&subject===input&&photos===photoKey(picturesIn(editor))&&sameForm()
      }
      if(info?await waitForInfoPictures(stableRead,20000):await until(matches,8000,isZhihu))return {ok:true}
      checkDraft()
      if(info){
        const existing=picturesIn(editor)
        if(existing.length&&existing.length<slots.length&&input.value===title&&
          existing.every(remoteImage)&&suffixMatches(editor,existing.length)){
          await decoded(editor)
          checkDraft()
        }
        if(!sameForm())return {error:'InfoQ 编辑器仍在重载，请稍后核对草稿'}
        if(!input.value.trim()&&!content(editor)&&!picturesIn(editor).length)return {error:'InfoQ 重开后标题和正文均为空，未确认保存，请核对草稿箱'}
        if(input.value!==title)return {error:'InfoQ 重开后文章标题不符，请核对草稿箱'}
        if(wantedId?.url&&emptyEditor()&&!infoUpload()&&content(source))
          return {error:'InfoQ 原稿仅有标题，正文为空，请核对草稿箱'}
      }
      const detail=mismatch(editor)
      if(info&&wantedId?.url&&detail.startsWith('已确认尾部配图（')){
        const before=photoKey(picturesIn(editor))
        await checkSuffix()
        const proof=await suffixProof(picturesIn(editor).length)
        if(!sameForm()||before!==photoKey(picturesIn(editor))||mismatch(editor)!==detail)
          return {error:'InfoQ 原稿配图已变化，请核对草稿箱'}
        if(proof)return {error:'重开草稿后'+detail+'，请核对草稿箱',suffixProof:proof}
      }
      return {error:'重开草稿后'+detail+'，请核对草稿箱'}
    }
    if (!red&&await matches()) return isZhihu?await zhihuResult():{ok:true}
    const fillMissing=info&&mode==='repair'&&wantedId?.imagesOnly===true
    const insertedInfo=fillMissing&&Number.isSafeInteger(wantedId?.suffix)?wantedId.suffix:0
    const exactSuffix=()=>insertedInfo>=0&&insertedInfo<slots.length&&suffixMatches(editor,insertedInfo)&&
      picturesIn(editor).length===insertedInfo&&picturesIn(editor).every(img=>visibleImage(img)&&remoteImage(img))
    if(fillMissing){
      checkDraft()
      // Reopening can mount a blank form first, then replace it entirely.
      // Wait only for hydration. Never replay the body in repair mode.
      const hydrated=await waitForInfoPictures(async()=>{
        checkDraft()
        const current=fields()
        if(!current)return false
        ;({input,editor}=current)
        if(picturesIn(editor).length)await loadDraftPictures()
        // Autosave may finish after the partial receipt but before this
        // editor mounts. A full readback needs no paste or save click.
        if(picturesIn(editor).length===slots.length&&await matches())return 'complete'
        return input.value===title&&exactSuffix()&&!infoUpload()&&!uploading(editor)&&!broken(editor)&&await decoded(editor)
      },18000)
      if(hydrated==='complete')return {ok:true}
      if(!atInfoqDraft()||!picturesIn(source).length||
        !hydrated||!visible(input)||!visible(editor)||!content(source)||input.value!==title||!exactSuffix()||
        !picturesIn(editor).every(confirmedPhoto))
        throw new Error('InfoQ 原稿已变化，未补图，请核对草稿箱。'+(input.value!==title?'标题不符':mismatch(editor)))
      await checkSuffix()
      const conflict=photoConflict(picturesIn(editor),slots.length-insertedInfo)
      if(conflict)throw Error(conflict+'，未补图，请核对草稿箱')
      if(input.value!==title||!exactSuffix())throw Error('InfoQ 原稿已变化，未补图，请核对草稿箱')
      verifiedPhotos=photoKey(picturesIn(editor))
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
      if(!atInfoqDraft())throw new Error('InfoQ 草稿地址已变化，已停止修复')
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
      if(!sameForm())throw new Error('InfoQ 标题修复前编辑器已变化，请核对草稿箱')
      view.dispatch(tr)
      if(!await until(matches))throw new Error('InfoQ 标题修复后内容不符，请核对草稿箱')
      return await saveInfo()
    }
    if(!resumeImages&&!fillMissing&&!emptyRecovery){
      if(isZhihu){
        checkDraft()
        if(!sameForm())return {error:'知乎编辑器已变化，已停止写入，请核对草稿箱'}
      }
      if(red&&!sameForm())return {error:'小红书长文编辑页已变化，已停止写入'}
      if(info&&!sameForm())return {error:'InfoQ 编辑器已变化，已停止写入，请核对草稿箱'}
      if (input.value.trim() || !emptyEditor()) return {error:info?
        'InfoQ 编辑页已有其他内容，已停止写入，请核对草稿箱':'编辑页已有其他内容，已停止写入'}
      if (input.maxLength>0 && title.length>input.maxLength) return {error:'标题超过平台长度限制'}
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,title)
      input.dispatchEvent(new Event('input',{bubbles:true}))
      if(info){
        input.dispatchEvent(new Event('change',{bubbles:true}))
        await pause(250)
        checkDraft()
        if(!sameForm()||input.value!==title||!emptyEditor())
          return {error:'InfoQ 标题或正文已变化，已停止写入，请核对草稿箱'}
      }
      if(platform==='zhihu'){
        await pause(350)
        const prompt=[...document.querySelectorAll('[role=dialog],.Modal,[aria-modal=true]')]
          .some(el=>visible(el)&&/绑定手机号后|设置手机号/.test(el.innerText))
        if(prompt)return {error:'知乎要求绑定手机号后才能保存本次草稿。请在知乎完成绑定，再重试此平台。'}
        checkDraft()
        if(!sameForm()||input.value!==title||!emptyEditor())
          return {error:'知乎标题或正文已变化，已停止写入，请核对草稿箱'}
      }
    }
    // XHS drops inline data URIs during HTML paste. Let the native file
    // uploader insert each picture in its original position in the article.
    const pictures=[]
    let separate=false
    const pasteBody=red?source.cloneNode(true):null
    if(red){
      const blobs=new Map()
      for(const image of pasteBody.querySelectorAll('img')){
        const slot=slots[pictures.length]
        if(!slot)return {error:'小红书原稿图片位置不明确，请核对草稿箱'}
        const src=image.getAttribute('src')||''
        if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src))return {error:'小红书未获得可上传的图片文件'}
        if(pictures.length<slots.length-(resumeImages?.inserted||0)&&!blobs.has(src)){
          const bytes=inlineBytes(src)
          if(!bytes?.length)return {error:'小红书未获得可上传的图片文件'}
          blobs.set(src,new Blob([bytes],{type:src.slice(5,src.indexOf(';'))}))
        }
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
      const photos=info?picturesIn(source):[]
      const nativeEditor=info&&editor.editor?.view
      separate=info&&mode==='write'&&wantedId?.url&&text&&slots.length>0&&photos.some(filePhoto)&&
        photos.every(img=>{
          if(!filePhoto(img)&&!linkedPhoto(img))return false
          // Display math is rendered inside a span. One formula must not
          // force the entire article back to a single large data-URI paste.
          const parent=img.matches('.math-display')&&img.parentElement.matches('span')?
            img.parentElement.parentElement:img.parentElement
          if(parent===source||parent?.parentElement===source&&parent.matches('p'))return true
          // Tiptap can discard embedded data URLs during a native paste.
          // Keep the structural paste for known list and quote schemas,
          // then place each file in its own native text block.
          if(nativeEditor?.dom!==editor||!nativeEditor.domAtPos||!nativeEditor.state?.doc?.descendants||
             !parent?.matches('p,li,blockquote'))return false
          const nodes=nativeEditor.state.schema?.nodes
          for(let block=parent.matches('p')?parent.parentElement:parent;block!==source;block=block?.parentElement){
            const kind={LI:'listItem',OL:'orderedList',UL:'bulletList',BLOCKQUOTE:'blockquote'}[block?.tagName]
            if(!kind||!nodes?.[kind])return false
          }
          return true
        })
      if(separate){
        const body=source.cloneNode(true)
        for(const img of picturesIn(body)){
          if(img.parentElement===body)img.replaceWith(document.createElement('p'))
          else img.remove()
        }
        markup=body.innerHTML
      }else if(shared.size){
        // Nested images use the native HTML paste. Expand only real img
        // attributes on this fallback, never marker-like text in prose.
        const body=source.cloneNode(true)
        for(const img of body.querySelectorAll('img[src]')){
          if(shared.has(img.getAttribute('src')))img.setAttribute('src',photoSource(img))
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
      if(!sameForm()||input.value!==title||!emptyEditor()||infoUpload())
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
          if(sameForm()&&input.value===title&&view.dom===editor&&
            !infoUpload()&&emptyEditor()&&
            (!view.state?.doc||blank())){
            editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
          }
        }
      }else{
        editor.dispatchEvent(event)
        zhihuPasted=isZhihu
      }
    }
    if(pictures.length){
      const bodyText=content(source)
      if(!await until(()=>content(editor)===bodyText,5000))return {error:'小红书接收的正文不一致，未继续插图，请核对草稿箱'}
      // Work backwards so inserts cannot invalidate earlier positions.
      for(let i=pictures.length-1-(resumeImages?.inserted||0);i>=0;i--){
        const {offset,blob}=pictures[i]
        if(!sameForm()||input.value!==title||content(editor)!==bodyText)return {error:'长文内容已改变，停止插图，请核对草稿箱'}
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
        if(count!==pictures.length-1-i||input.value!==title||!sameForm()||!suffixMatches(editor,count)||!atSlot()||
          !count&&resumeImages?.empty&&!resumeImages.empty())
          return {error:'小红书编辑器正文或图片位置变化，请核对草稿箱'}
        const controlsForImage=[...document.querySelectorAll('button[aria-label="插入图片"],button[title="插入图片"],[role=button][aria-label="插入图片"]')]
          .filter(el=>usable(el)&&!el.closest('dialog,[role=dialog],[contenteditable=true],a[href]')&&
            !el.hasAttribute('formaction')&&!(el.form&&el.type==='submit'))
        if(controlsForImage.length>1)return {error:'小红书有多个插图入口，请核对长文编辑器'}
        const insert=controlsForImage[0]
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
        if(!sameForm()||input.value!==title||!atSlot()||!suffixMatches(editor,count)||picker?.disabled)
          return {error:'小红书图片上传入口或插入位置已变化，已停止插图，请核对草稿箱'}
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
          if(!sameForm()||input.value!==title)throw Error('小红书编辑页已变化，已停止插图，请核对草稿箱')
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
            if(!sameForm()||!atSlot()||!suffixMatches(editor,count)||!count&&resumeImages?.empty&&!resumeImages.empty())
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
      if(!await until(()=>{checkDraft();return !infoUpload()},120000,true))
        return {error:'InfoQ 仍在上传图片（'+infoUpload()+'），尚未确认保存，请核对草稿箱'}
      // Some editor versions strip every inline data URI on HTML paste.
      // Only a fresh paste or an explicit image-only repair may insert
      // files. Never infer missing positions in a partially saved draft.
      const pictures=picturesIn(source)
      const unchanged=first=>sameForm()&&input.value===title&&
        !infoUpload()&&!uploading(editor)&&!broken(editor)&&signature(editor)===partialSignature(first)
      const canInsert=()=>unchanged(pictures.length-insertedInfo)&&(insertedInfo?
        exactSuffix()&&!editor.querySelector('[data-upload-id]'):
        !editor.querySelector('img:not(.ProseMirror-separator),figure,[data-type=image],[data-upload-id]'))
      // An accepted text-only paste can be applied well after the paste
      // event. Wait for the exact structure without ever resending HTML.
      if(separate)await until(()=>{
        checkDraft()
        return !editor.isConnected||!input.isConnected||input.value!==title||picturesIn(editor).length||canInsert()
      },15000,true)
      const missing=pictures.slice(0,pictures.length-insertedInfo)
      const unavailable=missing.findIndex(img=>!filePhoto(img)&&!((separate||fillMissing)&&linkedPhoto(img)))
      if(fillMissing||mode==='write'&&wantedId?.url&&slots.length===pictures.length&&canInsert()&&unavailable<0){
        await pause(3500)
        checkDraft()
        if(fillMissing){
          // Autosave can finish between hydration and the first paste.
          // Accept only a full match retaining the original suffix.
          const existing=picturesIn(editor)
          if(existing.length===pictures.length&&photoKey(existing.slice(missing.length))===verifiedPhotos&&
            await waitForInfoPictures(matches,18000)&&photoKey(picturesIn(editor).slice(missing.length))===verifiedPhotos)
            return {ok:true}
          if(verifiedPhotos!==photoKey(picturesIn(editor))||!picturesIn(editor).every(confirmedPhoto))
            throw new Error('InfoQ 原稿配图已变化，未补图，请核对草稿箱')
          if(unavailable>=0)throw Error('InfoQ 第 '+(unavailable+1)+' 张图片缺少原图，未补图，请核对草稿箱')
        }
        if(canInsert()){
          verifiedPhotos=photoKey(picturesIn(editor))
          const files=new Map()
          function pictureFile(img,number){
            const marker=img.getAttribute('src')
            const src=photoSource(img)
            const type=src.slice(5,src.indexOf(';'))
            const name='article-'+number+'.'+type.split('/')[1]
            if(files.has(marker))return new File([files.get(marker)],name,{type})
            const bytes=inlineBytes(src)
            if(!bytes?.length)throw Error('InfoQ 第 '+number+'/'+pictures.length+' 张图片数据无效，已停止插图，请核对草稿箱')
            const file=new File([bytes],name,{type})
            if(shared.has(marker))files.set(marker,file)
            return file
          }
          for(let i=pictures.length-1-insertedInfo;i>=0;i--){
            const stop='InfoQ 第 '+(i+1)+'/'+pictures.length+' 张图片'
            const clipboard=new DataTransfer()
            const link=linkedPhoto(pictures[i])
            if(link){
              // Let the editor import this single remote image at the
              // checked caret. Do not paste the original element's other
              // attributes, surrounding text or a plain URL alternative.
              const image=source.ownerDocument.createElement('img')
              image.setAttribute('src',photoSource(pictures[i]))
              const alt=pictures[i].getAttribute('alt')
              if(alt)image.setAttribute('alt',alt)
              clipboard.setData('text/html',image.outerHTML)
            }else clipboard.items.add(pictureFile(pictures[i],i+1))
            const offset=slots[i][1]
            // Map a saved text boundary onto a live paragraph. Skip code
            // widgets and toolbars; never position a file inside their UI.
            const currentView=()=>editor.editor?.view||editor.pmViewDesc?.view
            const view=currentView()
            const range=document.createRange()
            const nextPhoto=beforeNextPhoto(editor,i,range)
            let placed=!!nextPhoto
            // The end of "text<img>" and the start of the next heading
            // have the same text offset. Keep this caret inside the source
            // paragraph. A document-end selection is also not a valid
            // TextSelection in ProseMirror and may be moved by the editor.
            const paragraph=pictures[i].closest('p,li,blockquote')
            let tail='',insideText=false
            if(!placed&&paragraph&&!paragraph.querySelector('p,ul,ol,blockquote,pre,table')){
              const before=source.ownerDocument.createRange()
              before.selectNodeContents(paragraph)
              before.setEndBefore(pictures[i])
              const prefix=normalize(before.toString())
              if(prefix&&prefix===normalize(paragraph.textContent))tail=prefix
              else insideText=!!prefix
            }
            if(!placed&&view?.dom===editor&&view.domAtPos&&view.state?.doc?.descendants){
              let seen=0
              const locate=position=>{
                const point=view.domAtPos(position)
                if(editor.contains(point.node)&&inScope(editor,point.node,i)){
                  range.setStart(point.node,point.offset)
                  placed=true
                }
              }
              view.state.doc.descendants((node,pos,parent)=>{
                if(placed)return false
                const end=tail&&node.type?.name==='paragraph'&&seen+tail.length===offset&&normalize(node.textContent)===tail
                if(node.isTextblock&&(end||!tail&&seen===offset)&&!node.type.spec?.code){
                  locate(pos+1+(end?node.content.size:0))
                }
                if(node.isText){
                  const size=normalize(node.text).length
                  if(insideText&&parent?.type.name==='paragraph'&&seen<offset&&seen+size>=offset){
                    let index=0,remaining=offset-seen
                    while(remaining>0&&index<node.text.length)remaining-=normalize(node.text[index++]).length
                    locate(pos+index)
                  }
                  seen+=size
                }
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
                  if(tail&&child?.parentNode===editor&&child.matches?.('p')&&seen+tail.length===offset&&
                     normalize(node.textContent)===tail&&normalize(child.textContent)===tail){
                    const br=child.lastChild?.matches?.('br.ProseMirror-trailingBreak')
                    range.setStart(child,child.childNodes.length-(br?1:0))
                    placed=true
                    break
                  }
                  if(!tail&&seen===offset&&child?.parentNode===editor&&child.matches?.('p,h1,h2,h3,h4,h5')){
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
                if(!placed&&!tail&&offset===text.length){
                  range.setStart(editor,editor.childNodes.length)
                  placed=true
                }
              }
            }
            if(!placed||!inScope(editor,range.startContainer,i))throw new Error(stop+'无法定位原段落，已停止插入，请核对草稿箱')
            // Selection ranges are live. Snapshot the intended boundary
            // before focus or a delayed selectionchange can move it.
            const anchor=range.startContainer,index=range.startOffset
            const setCaret=typeof editor.editor?.commands?.setTextSelection==='function'
            const native=view?.dom===editor&&view.posAtDOM&&(setCaret||view.state?.selection)
            const position=native?view.posAtDOM(anchor,index):null
            if(native&&(!Number.isSafeInteger(position)||position<0))
              throw new Error(stop+'无法定位原段落，请核对草稿箱')
            editor.focus()
            for(let attempt=0;attempt<2;attempt++){
              checkDraft()
              if(!editor.contains(anchor)||!editor.isConnected||native&&currentView()!==view)
                throw new Error(stop+'未能定位编辑器光标，请核对草稿箱')
              const selection=window.getSelection()
              selection.collapse(anchor,index)
              if(native&&setCaret)editor.editor.commands.setTextSelection(position)
              // An inline image pasted immediately after a link or styled
              // run inherits its marks by default. These standalone files
              // have no such marks in the source. Reset only the insertion
              // formatting, never the existing text or its link.
              if(native&&view.state.schema?.nodes?.image?.isInline&&
                 (view.state.storedMarks??view.state.selection.$from?.marks?.())?.length&&
                 view.state.tr?.setStoredMarks&&view.dispatch)
                view.dispatch(view.state.tr.setStoredMarks([]))
              document.dispatchEvent(new Event('selectionchange'))
              await pause(350)
              checkDraft()
              if(!unchanged(i+1)||photoKey(picturesIn(editor))!==verifiedPhotos)
                throw new Error(stop+'插入前正文已变化，请核对草稿箱')
              const inside=selection.isCollapsed&&editor.contains(selection.anchorNode)
              const located=inside&&(native?
                currentView()===view&&view.state.selection?.from===position&&view.state.selection?.to===position&&
                view.posAtDOM(selection.anchorNode,selection.anchorOffset)===position:
                selection.anchorNode===anchor&&selection.anchorOffset===index)
              if(located)break
              // Only re-anchor a collapsed caret in our background tab.
              // Never override a selection or replay the paste event.
              if(attempt||!document.hidden||!inside)
                throw new Error(stop+'插入前光标已移动，已停止插图，请核对草稿箱')
            }
            editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}))
            let stable=0
            let visitAt=Date.now()+1500
            const settledUpload=async()=>{
              checkDraft()
              if(!editor.isConnected||!input.isConnected||input.value!==title)
                throw new Error(stop+'上传时编辑页已变化，请核对草稿箱')
              const imgs=picturesIn(editor)
              if(imgs.length>pictures.length-i)throw new Error(stop+'出现多余图片，已停止，请核对草稿箱')
              for(const img of imgs)if(img.loading==='lazy')img.loading='eager'
              const ready=imgs.length===pictures.length-i&&imgs.every(img=>visibleImage(img)&&remoteImage(img))
              // Some native loaders wait for an intersection, even with
              // loading=eager. Reveal only this slot once. The editor must
              // install the actual URL itself, without another paste.
              const first=imgs[0]
              // Tiptap can use a local blob or data URL without a
              // data-original attribute. Only reveal it in a hidden writer,
              // after confirming that every earlier upload is still in order.
              if(!ready&&Date.now()>=visitAt&&imgs.length===pictures.length-i&&
                (first.dataset.src||first.dataset.original||document.hidden&&/^(?:blob:|data:image\/)/i.test(first.src))&&
                (!visibleImage(first)||!remoteImage(first))&&
                sameForm()&&signature(editor)===partialSignature(i)&&photoKey(imgs.slice(1))===verifiedPhotos&&
                inScope(editor,first,i)&&!broken(editor)){
                visitAt=Infinity
                await visitPictures(editor,()=>sameForm()&&input.value===title,visited,first)
                checkDraft()
                return false
              }
              const aligned=ready&&signature(editor)===partialSignature(i)
              if(aligned){
                const key=remoteKey(imgs)
                if(remoteLast!==key||!remoteSince){remoteSince=Date.now();stable=0}
                remoteLast=key
              }else{remoteSince=0;remoteLast=''}
              stable=aligned&&!infoUpload()&&!uploading(editor)&&!broken(editor)?stable+1:0
              const settled=stable>=4||stable>=2&&!!remoteSince&&Date.now()-remoteSince>=600
              if(settled){
                if(!inScope(editor,imgs[0],i))throw new Error(stop+'与原列表或引用位置不符，已停止插图，请核对草稿箱')
                // Remounting every image can hide a reversal of adjacent
                // files, whose text offsets are identical.
                if(nextPhoto&&imgs[0]===nextPhoto||photoKey(imgs.slice(1))!==verifiedPhotos)
                  throw new Error(stop+(nextPhoto?'与相邻图片顺序不符':'插入后已上传图片发生变化')+'，已停止插图，请核对草稿箱')
                // A decoded HTTPS placeholder can precede the actual
                // upload. Wait on this same slot without pasting again.
                const conflict=photoConflict(imgs,i)
                if(conflict){
                  if(Date.now()-remoteSince<8000)return false
                  throw Error('InfoQ '+conflict+'，已停止插图，请核对草稿箱')
                }
                verifiedPhotos=photoKey(imgs)
              }
              return settled
            }
            let complete=await until(settledUpload,30000,true)
            if(!complete){
              // An HTTPS replacement can still be loading from the CDN.
              // Give only the expected slot a longer upload window.
              // Do not paste again or move the cursor during this wait.
              const imgs=picturesIn(editor)
              if(imgs.length===pictures.length-i&&!broken(editor)&&signature(editor)===partialSignature(i)&&
                (!remoteImage(imgs[0])||!imgs[0].complete||infoUpload()||uploading(editor)||remoteSince)){
                complete=await until(settledUpload,60000,true)
              }
            }
            // A suspended tab can first show the final hosted URL on the
            // last poll. Give that transition its own stability samples.
            // Never dispatch a second paste or accept a single observation.
            if(!complete&&remoteSince&&Date.now()-remoteSince<4500)
              complete=await until(settledUpload,5500,true)
            if(!complete){
              const imgs=picturesIn(editor)
              if(link&&imgs.length===pictures.length-i-1)
                throw new Error(stop+'外链未被编辑器接收，请核对草稿箱')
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
    if (!await until(matches,info?30000:15000,info)) return {error:'平台已接收部分内容，'+mismatch(editor)+'，请核对草稿箱',...(isZhihu?{pasted:true}:{})}
    if (!red) {
      if(info)return await saveInfo()
      else{editor.blur();checkDraft()}
      return isZhihu?await zhihuResult():{ok:true}
    }
    return {ready:true,uid,hash:await fingerprint(expected),imageCount:picturesIn(source).length,...await redPhotos(editor,true),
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
  const results=await Promise.all(tabs.map(async tab=>{
    if(tab.pendingUrl||tab.frozen||tab.discarded||!/^https:\/\/zhuanlan\.zhihu\.com\/(?:write|p\/[1-9]\d*\/edit)\/?(?:[?#]|$)/.test(tab.url))return
    try{
      const [read]=await pageDeadline(chrome.scripting.executeScript({target:{tabId:tab.id},func:zhihuSaveReceipt}),
        3500,'知乎账号提示未响应')
      if(read?.result?.error?.startsWith('知乎要求绑定手机号'))return read.result.error
    }catch{ /* The author may have closed the tab. */ }
  }))
  return results.find(Boolean)
}

// A long article can take several minutes in the native upload queue.
// Count visible progress separately. Only a re-opened draft can confirm a save.
export function uploadedPictureCount(page,info,previewTitle){
  const url=new URL(page)
  if(location.origin!==url.origin||location.pathname!==url.pathname&&
    (!info||!/^\/draft\/[1-9]\d*\/?$/.test(location.pathname)||location.pathname.replace(/\/$/,'')!==url.pathname.replace(/\/$/,'')))return 0
  if(!info&&url.searchParams.get('target')!==new URL(location.href).searchParams.get('target'))return 0
  const selector=info?'[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true],.gk-editor [contenteditable=true],.tiptap[contenteditable=true]':
    '[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true]'
  // Match editRich's usable body, even when a code block also exposes an
  // editable surface. A second independent article is still ambiguous.
  const available=el=>el.getClientRects().length&&(!info||!el.disabled&&!el.readOnly&&
    !el.closest('[hidden],[aria-hidden=true],[inert],.cm-editor,.CodeMirror')&&
    !/副标题|查找|搜索|摘要|简介/.test([el.placeholder,el.dataset.placeholder,el.getAttribute('aria-label')].join(' ')))
  let editors=[...document.querySelectorAll(selector)].filter(available)
  if(info){
    if(!editors.length)editors=[...document.querySelectorAll('[contenteditable=true]')].filter(el=>
      available(el)&&el.getBoundingClientRect().width>220&&!el.closest('header,.title-input'))
    editors=editors.filter(el=>!editors.some(other=>other!==el&&other.contains(el)))
  }
  if(editors.length!==1)return 0
  const images=editors[0].querySelectorAll('img:not(.ProseMirror-separator):not([role=presentation]):not([aria-hidden=true])')
  const ready=[...images].filter(img=>img.complete&&img.naturalWidth>0&&img.naturalHeight>0&&
    (!info||/^https:\/\//i.test(img.src)&&/^https:\/\//i.test(img.currentSrc||img.src)&&
      !(img.naturalWidth===1&&img.naturalHeight===1&&[img.dataset.src,img.dataset.original].some(url=>url&&url!==(img.currentSrc||img.src))))&&
    !img.closest('button,[role=status]')).length
  // Return no article text, local object URLs or image data. This hint
  // is only for a deferred paint, never evidence that a file was saved.
  if(info&&previewTitle&&document.hidden&&images.length===ready+1&&
     [...images].some(img=>img.complete&&img.naturalWidth>1&&img.naturalHeight>1&&
       [img.src,img.currentSrc].some(src=>/^(blob:|data:image\/)/i.test(src))&&!img.closest('button,[role=status]'))&&
     !document.querySelector('dialog[open],[aria-modal=true]')&&
     [...document.querySelectorAll('textarea[placeholder*="标题"],input[placeholder*="标题"],.title-input input,input.article-title')]
       .some(el=>available(el)&&el.value===previewTitle))return {ready,preview:true}
  return ready
}
async function writeWithProgress(tab,page,args,report,round=1,studio){
  const total=htmlPictureCount(args[3])
  const info=args[0]==='infoq'
  const verify=info&&args[1]==='verify'
  const monitor=total&&(verify||args[1]==='write'||args[1]==='repair'&&(info?args[4]?.imagesOnly:args[4]?.pending))
  if(!info&&!monitor)return pageCall(tab,page,editRich,args)
  // A frozen writer cannot run its own timers. Bound the invocation in
  // the worker too, resetting only on a higher real remote image count.
  let last=0,stopped=false,timer,deadline,rejectIdle
  let previewSince,paintedAt=-1,paintAttempts=0
  const idle=new Promise((_,reject)=>{rejectIdle=reject})
  function arm(){
    clearTimeout(deadline)
    const label=verify?'InfoQ 核对超时':info?'InfoQ 写作页长时间未响应':'小红书长文编辑页长时间未响应'
    deadline=setTimeout(()=>rejectIdle(new Error(label+'，请核对草稿箱')),verify?105000:240000)
  }
  function recorded(count){
    if(stopped||!Number.isInteger(count)||count<=last||count>total)return false
    last=count
    arm()
    if(verify)report(94,'第 '+round+' 次核对 InfoQ 草稿，已载入配图 '+count+'/'+total)
    else{
      const percent=info?84+Math.floor(9*count/total):81+Math.floor(13*count/total)
      report(percent,(info?'载入正文图片 ':'插入长文图片 ')+count+'/'+total)
    }
    return true
  }
  // A sequence of previews may all depend on the browser painting. Keep
  // this one foreground phase only while new remote photos actually arrive.
  // Never queue another activation for each file. A frozen probe must not
  // hold the foreground lock or stop the reader returning to their tab.
  async function paintBatch(documentId){
    const target=documentId?{tabId:tab.id,documentIds:[documentId]}:{tabId:tab.id}
    const finish=Date.now()+18000
    let idleAt=Date.now()+1000
    while(!stopped&&last<total&&Date.now()<Math.min(idleAt,finish)){
      await wait(300)
      if(stopped)return
      const probe=Promise.all([chrome.tabs.get(tab.id),
        chrome.scripting.executeScript({target,func:uploadedPictureCount,args:[page,true]})])
      const reply=await Promise.race([probe,wait(900)])
      if(!reply)return
      const [writer,frames]=reply
      if(!writer.active||writer.pendingUrl||writer.windowId!==tab.windowId||!sameInfoq(writer.url?.split(/[?#]/,1)[0],page))return
      const count=frames?.[0]?.result
      if(!Number.isInteger(count)||count<last||count>total)return
      if(recorded(count))idleAt=Date.now()+2400
    }
  }
  const progress=async()=>{
    try{
      const inspect=info&&!verify&&studio?.documentId&&chrome.runtime?.getContexts&&paintAttempts<3&&last>paintedAt
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:uploadedPictureCount,args:inspect?[page,info,args[2]]:[page,info]})
      const probe=frame?.result
      const count=probe?.ready??probe
      if(!probe?.preview||count!==last)previewSince=undefined
      recorded(count)
      // A hidden writer can finish the transfer but defer the node swap
      // to requestAnimationFrame forever. A later image may stall again.
      // Require new remote progress between phases and recheck the reader.
      if(inspect&&!stopped&&probe?.preview&&count===last&&count<total){
        previewSince??=Date.now()
        if(Date.now()-previewSince>=16000){
          paintedAt=last
          paintAttempts++
          previewSince=undefined
          const seenAt=Date.now()
          // Tab URLs can be redacted. Reconfirm our exact original
          // extension document without requesting any new permissions.
          const [writer,contexts]=await Promise.all([chrome.tabs.get(tab.id),
            chrome.runtime.getContexts({contextTypes:['TAB'],documentIds:[studio.documentId],tabIds:[studio.tabId]})])
          if(contexts.length===1&&!writer.pendingUrl&&sameInfoq(writer.url?.split(/[?#]/,1)[0],page)&&writer.windowId===tab.windowId)
            await whileVisible(tab,()=>paintBatch(frame.documentId),prior=>!stopped&&Date.now()-seenAt<1500&&
              prior.id===studio.tabId&&!prior.pendingUrl)
        }
      }
    }catch{/* Native navigation can temporarily detach the editor. */}
    if(!stopped)timer=setTimeout(progress,2000)
  }
  try{
    const edit=pageCall(tab,page,editRich,args,()=>{
      arm()
      if(monitor)timer=setTimeout(progress,2000)
    })
    const result=await Promise.race([edit,idle])
    if(info&&result?.ok!==true)throw new Error('InfoQ 未收到编辑器确认，请核对草稿箱')
    return result
  }finally{stopped=true;clearTimeout(timer);clearTimeout(deadline)}
}

// A continuation is confined to the exact draft from this invocation.
// Never turn a read-only check or an explicit repair into another write.
export async function socialDraft(article,report,studio) {
  const fresh=!article.repair&&!article.verifyOnly&&!article.openOnly&&!article.confirmedNoDraft&&
    ['infoq','xiaohongshu'].includes(article.platform)
  // A signed source may expire after the first write. Share converted
  // files only with continuations of this call, never with another task.
  const checkpoint=fresh&&article.platform==='infoq'?{prepared:new Map(),studio}:{studio}
  try{return await socialAttempt(article,report,checkpoint)}
  catch(error){
    if(!fresh||!checkpoint.interrupted)throw error
    report(93,'重开本次草稿，核对已上传的图片')
    const {url,uid,hash}=checkpoint.interrupted
    if(url){
      // InfoQ may persist only a few images at a time (e.g. 6, 10, 13).
      // Require strictly increasing, independently verified suffixes. Never
      // replay a file after a stall with no durable progress.
      const total=htmlPictureCount(article.html)
      let suffix=0
      for(let attempt=0;;attempt++){
        let proof
        try{return await socialAttempt({...article,verifyOnly:true},report,{url})}
        catch(verification){
          const match=/^重开草稿后已确认尾部配图（(\d+)\/(\d+)），请核对草稿箱$/.exec(verification.message)
          proof=verification.suffixProof
          if(!match||Number(match[2])!==total||Number(match[1])<=suffix||Number(match[1])>=total||attempt>=3||
            proof?.count!==Number(match[1])||!/^[a-f0-9]{64}$/.test(proof.digest))throw verification
          suffix=Number(match[1])
        }
        report(93,'InfoQ 已保存 '+suffix+'/'+total+' 张，继续补齐原稿配图')
        const retry={url,prepared:checkpoint.prepared,studio:checkpoint.studio,proof}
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
  const priorZhihu=isZhihu&&await zhihuRecord(article.taskId)
  const savedZhihu=priorZhihu?.url
  const isInfoq=article.platform==='infoq'
  let fileGroups
  let html=article.html
  if(isZhihu&&!savedZhihu){
    const attach=await prepareImages(article,report)
    const groups=[]
    html=attach(html,undefined,groups)
    if(validFileGroups(groups,article.html))fileGroups=groups
  }
  if(article.platform==='xiaohongshu'){
    report(81,'打开小红书长文编辑器')
    const key='red-editor:'+article.taskId
    const saved=(await chrome.storage.local.get(key))[key]
    if(checkpoint.uid&&(!saved?.pending||saved.uid!==checkpoint.uid||saved.hash!==checkpoint.hash))
      throw new Error('小红书原稿回执已变化，未补图，请核对草稿箱')
    if(article.repair&&(!saved?.uid||!saved.hash||!saved.imageCount))
      throw new Error('缺少小红书原稿配图回执，请先核对草稿箱')
    const mode=article.repair?'repair':article.verifyOnly||saved?'recover':'write'
    // Retrying an existing draft compares the original positions, so it
    // must not depend on the original file links still being readable.
    if(mode!=='recover')html=(await prepareImages(article,report))(html)
    // Explicit recovery may use the one open, matching editor. It belongs
    // to the user, so never close it. A fresh tab is still used for readback.
    const open=article.repair&&!checkpoint.uid&&saved?.pending&&saved.hash?.startsWith('v2:')&&chrome.tabs.query?
      (await chrome.tabs.query({url:redEditor})).filter(t=>t.url===redEditor&&!t.pendingUrl):[]
    const run=open.length===1?work=>work(open[0]):work=>withDraftTab(redEditor,work)
    const inspect=async work=>{
      try{return await withDraftTab(redEditor,work)}
      catch(error){
        if(!error.pageTimeout)throw error
        return withDraftTab(redEditor,work)
      }
    }
    const result=await (mode==='recover'&&saved?.uid&&saved.hash?inspect:run)(async tab=>{
      const normalized=await pageCall(tab,redEditor,prepareToutiaoHtml,[html,'xiaohongshu'])
      if(mode==='write')await pageDeadline(prepareExcerpt(tab,redEditor,article.title,article.excerpt),10000,
        '小红书简介栏尚未响应，请核对草稿箱')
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
      if(/^[a-f0-9]{64}$/.test(status.photoOrder))receipt.photoOrder=status.photoOrder
      else if(saved?.photoOrder)receipt.photoOrder=saved.photoOrder
      await chrome.storage.local.set({[key]:{...receipt,pending:true}})
      report(95,'核对配图位置并暂存长文')
      try{
        const save=await pageCall(tab,redEditor,saveLongArticle,[article.title,normalized,mode==='repair',status.insertedNow??0,status.uid])
        if(!save.staged)throw new Error('小红书未确认暂存，请核对草稿箱')
      }catch(error){
        // Switching to the gallery can destroy the script after its click.
        // Reopen from a fresh tab and require the exact account, full hash
        // and ordered photos. Never click Save twice or reuse a live blob.
        if(!error.pageTimeout&&!lostFrame.test(error.message)&&
          !/^(未收到编辑器确认|小红书已执行暂存，未收到草稿卡片，请核对草稿箱)$/.test(error.message))throw error
      }
      return {readback:true,...receipt}
    })
    // Tear down the original page before checking, so a still-live blob URL
    // or in-memory draft cannot serve as proof that the images persisted.
    if(result.readback)report(97,'重开小红书长文并逐张核对配图')
    const opened=result.readback?await inspect(async tab=>{
      const saved=await pageCall(tab,redEditor,editRich,['xiaohongshu','recover',article.title,'',result])
      return {...saved,...await checkExcerpt(tab,redEditor,article.title,article.excerpt)}
    }):result
    if(!opened.opened||!opened.hash||!opened.uid||!Number.isSafeInteger(opened.imageCount)||
      result.readback&&(opened.hash!==result.hash||opened.uid!==result.uid||opened.imageCount!==result.imageCount))
      throw new Error('小红书未确认草稿正文和图片，请核对草稿箱')
    const confirmed={uid:opened.uid,hash:opened.hash,imageCount:opened.imageCount}
    if(/^[a-f0-9]{64}$/.test(opened.photoOrder))confirmed.photoOrder=opened.photoOrder
    await chrome.storage.local.set({[key]:confirmed})
    return {mediaId:'local-'+article.taskId,...(opened.excerptMismatch?{excerptMismatch:true}:opened.excerptVerified?{excerptVerified:opened.excerptVerified}:{})}
  }
  const key='editor:'+article.platform+':'+article.taskId
  const oldKey='draft:'+article.platform+':'+article.taskId
  const orderKey=article.platform+'-order:'+article.taskId
  const validOrder=value=>typeof value==='string'&&/^[a-f0-9]{64}\.[a-f0-9]{64}(?:\.0(?:,\d{1,5}){2,})?$/.test(value)
  let order,suffixProof
  let priorPhotos=priorZhihu?.photos
  const photoReceipt=(url,extra)=>({url,...(fileGroups?{fileGroups}:{}),...extra})
  const verification=url=>photoReceipt(url,{...(order?{photoOrder:order}:{}),...(suffixProof?{suffixProof}:{})})
  // The first Zhihu paste may assign an edit ID and then lose the page
  // reply. Commit the groups together with that ID on every recovery path.
  function rememberDraft(url){
    const receipt=isInfoq&&!fileGroups?order:photoReceipt(url,order?{order}:{})
    return chrome.storage.local.set({[key]:url,...(order||fileGroups?{[orderKey]:receipt}:{})})
  }
  let stored=savedZhihu
  if(isInfoq){
    const previous=await chrome.storage.local.get([key,oldKey,orderKey])
    const oldId=String(previous[oldKey]??'')
    stored=previous[key]||(/^[1-9]\d*$/.test(oldId)?infoq+'/draft/'+oldId:'')
    if(stored&&validOrder(previous[orderKey]))order=previous[orderKey]
    if(stored&&previous[orderKey]?.url===stored)priorPhotos=previous[orderKey]
  }
  if(priorPhotos){
    if(validOrder(priorPhotos.order))order=priorPhotos.order
    if(validFileGroups(priorPhotos.fileGroups,html))fileGroups=priorPhotos.fileGroups
    if(isInfoq&&Number.isSafeInteger(priorPhotos.count)&&priorPhotos.count>0&&
      typeof priorPhotos.digest==='string'&&/^[a-f0-9]{64}$/.test(priorPhotos.digest))
      suffixProof={count:priorPhotos.count,digest:priorPhotos.digest}
  }
  const pattern=isInfoq?infoqEditor:zhihuEditor
  if(isInfoq&&stored&&(typeof stored!=='string'||!pattern.test(stored)))throw new Error('InfoQ 原稿地址无效，请核对草稿箱')
  const entry=stored&&pattern.test(stored)?stored:isInfoq?draftbox:zhihu+'/write'
  if(checkpoint.url&&entry!==checkpoint.url)throw new Error(isInfoq?'InfoQ 原稿地址已变化，未补图，请核对草稿箱':'知乎原稿地址已变化，请核对草稿箱')
  if(checkpoint.proof&&(suffixProof?.count!==checkpoint.proof.count||suffixProof.digest!==checkpoint.proof.digest))
    throw Error('InfoQ 原稿配图记录已变化，未补图，请核对草稿箱')
  if((article.verifyOnly||article.repair)&&!pattern.test(entry))throw new Error('尚无可核对的编辑地址，请查看平台草稿箱')
  // Validate new uploads before creating a draft. For retries the original
  // files may already be gone, so inspect the saved draft before fetching.
  const savedImages=isInfoq&&article.repair&&article.imagesOnly?article.suffix:0
  let attach=isInfoq&&!savedImages&&(!stored||article.repair)?await prepareImages(article,report,checkpoint.prepared):null
  let readback,missedLink,reopen
  async function compose(tab){
    report(79,reopen?'重新载入 InfoQ 原稿编辑器':'打开文章编辑器')
    if(isInfoq&&entry===draftbox&&!reopen)await pageCall(tab,entry,enterInfoq,[])
    async function editorUrl(allowNew){
      for(let i=0;i<150;i++){
        const page=await chrome.tabs.get(tab.id)
        if(!page.pendingUrl&&page.url){
          const dest=new URL(page.url)
          if(dest.username||dest.password)throw Error('平台编辑地址异常，请核对草稿箱')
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
        const [state]=await pageDeadline(chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
          const txt=document.body?.innerText||''
          if(/登录后|请登录|登录注册|验证码登录/.test(txt))return '请登录 InfoQ 写作社区'
          if(/手机号绑定|请绑定手机/.test(txt))return 'InfoQ 要求绑定手机号后才能创建草稿'
          if(/申请成为作者|申请入驻/.test(txt))return '当前 InfoQ 账号尚未开通作者权限'
          return 'InfoQ 未进入草稿编辑器，尚未写入正文'
        }}),5000,'InfoQ 未返回可用的草稿页面').catch(()=>[])
        throw new Error(state?.result||'InfoQ 未返回可用的草稿页面')
      }
      throw new Error(allowNew?'平台未打开文章写作页':'编辑器已接收正文，未返回草稿编辑地址，请核对平台草稿箱')
    }
    const loaded=await editorUrl(true)
    const page=isInfoq&&sameInfoq(loaded,reopen||stored)?reopen||stored:loaded
    if(isInfoq&&(stored||reopen)&&page!==(reopen||stored))throw new Error('InfoQ 未打开指定草稿，请核对草稿箱')
    if(savedZhihu){
      if(page.replace(/\/$/,'')!==savedZhihu.replace(/\/$/,''))throw new Error('知乎未打开指定草稿，请核对草稿箱')
      report(94,'核对已保存的知乎稿件')
      await pageCall(tab,page,editRich,['zhihu','verify',article.title,html,verification(page)])
      return {url:page,...await checkExcerpt(tab,page,article.title,article.excerpt)}
    }
    if(pattern.test(page)){
      if(isZhihu)await rememberDraft(page)
      else await chrome.storage.local.set({[key]:page})
    }
    let content=html
    if(isInfoq){
      report(82,'检查 InfoQ 写作页是否就绪')
      try{content=await pageCall(tab,page,prepareToutiaoHtml,[html,'infoq',savedImages||0,true])}
      catch(error){
        if(error.pageTimeout&&!reopen){
          const current=await chrome.tabs.get(tab.id)
          if(!current.pendingUrl&&sameInfoq(current.url?.split(/[?#]/,1)[0],page))reopen=page
        }
        throw error
      }
    }
    report(84,article.repair?article.imagesOnly?'核对原稿并补齐配图':'核对原稿并修复标题':article.verifyOnly?'核对原稿':'写入标题和正文')
    if(isInfoq&&!article.repair&&(article.verifyOnly||stored)){
      // A failed upload can leave a complete or partial draft behind. Even
      // an old Studio's retry must first read that exact draft. A partial
      // match returns the checked suffix receipt for explicit image repair.
      report(94,'核对已保存的稿件')
      let blank=false
      try{await writeWithProgress(tab,page,['infoq','verify',article.title,content,verification(page)],report)}
      catch(error){
        const proof=error.suffixProof
        const tail=/^重开草稿后已确认尾部配图（(\d+)\/(\d+)），请核对草稿箱$/.exec(error.message)
        if(!order&&tail&&proof?.count===Number(tail[1])&&proof.count>0&&proof.count<Number(tail[2])&&
          typeof proof.digest==='string'&&/^[a-f0-9]{64}$/.test(proof.digest)){
          if((await chrome.storage.local.get(key))[key]!==page)throw Error('InfoQ 原稿地址已变化，请核对草稿箱')
          await chrome.storage.local.set({[orderKey]:photoReceipt(page,{count:proof.count,digest:proof.digest})})
        }
        if(article.verifyOnly||!article.confirmedNoDraft||
          error.message!=='InfoQ 重开后标题和正文均为空，未确认保存，请核对草稿箱')throw error
        // The explicit blank retry below still has its own hydration,
        // URL, title and empty-editor guards before any paste.
        blank=true
      }
      if(!blank)return {url:page,...await checkExcerpt(tab,page,article.title,article.excerpt)}
    }
    if(!article.verifyOnly&&!article.repair&&!stored){
      const prepare=prepareExcerpt(tab,page,article.title,article.excerpt)
      await pageDeadline(prepare,10000,(isInfoq?'InfoQ ':'知乎')+'简介栏尚未响应，请核对草稿箱')
    }
    if(article.repair){
      if(page!==stored)throw new Error('InfoQ 编辑地址已改变，未修改草稿')
    }
    if(isInfoq){
      const target=article.imagesOnly?{url:page,imagesOnly:true,suffix:article.suffix}:
        article.repair?{url:page,original:html,emptyOnly:article.emptyOnly===true}:{url:page}
      attach??=await prepareImages(article,(_,label)=>report(84,label),checkpoint.prepared)
      const shared=new Map(),groups=[]
      const args=['infoq',article.repair?'repair':'write',article.title,attach(content,shared,groups),target]
      if(shared.size)args.push([...shared])
      // Bind the original slot identities before any paste. A native
      // autosave can reload the tab without returning an editor reply.
      if(!fileGroups&&!savedImages&&validFileGroups(groups,content)){
        fileGroups=groups
        await chrome.storage.local.set({[orderKey]:photoReceipt(page,{...suffixProof,...(order?{order}:{})})})
      }
      if(fileGroups)target.fileGroups=fileGroups
      if(order)target.photoOrder=order
      if(suffixProof)target.suffixProof=suffixProof
      try{
        const written=await writeWithProgress(tab,page,args,report,1,checkpoint.studio)
        if(validOrder(written.photoOrder))order=written.photoOrder
      }
      catch(error){
        const disconnected=/未收到编辑器确认|写作页长时间未响应|frame.*removed|document.*unloaded|execution context.*destroyed|no tab with id|tab was closed/i
        const slowImages=/^InfoQ 仍在上传图片|^InfoQ 第 \d+\/\d+ 张图片未确认上传或位置（图片未加载）|^平台已接收部分内容，(?:配图尚未载入|图片解码未完成|编辑器内容尚未稳定)/
        const interrupted=/^InfoQ (?:保存时编辑器正在重载|第 \d+\/\d+ 张图片(?:插入前光标已移动|未能定位编辑器光标))/
        missedLink=/^(InfoQ 第 \d+\/\d+ 张图片外链未被编辑器接收)，请核对草稿箱$/.exec(error.message)?.[1]
        // A native autosave can reload the writer mid-paste. Only a new
        // task still on this same draft can continue. A closed tab, lost
        // address or explicit repair remains a read-only reconciliation.
        const stalled=/^InfoQ 第 \d+\/\d+ 张图片未确认上传或位置（(?:仍为临时预览|图片状态未稳定|平台仍在上传 0\/1)），请核对草稿箱$/.test(error.message)
        const reload=/未收到编辑器确认|frame.*removed|document.*unloaded|execution context.*destroyed/i.test(error.message)
        const mayContinue=checkpoint.prepared&&(!stored||article.imagesOnly&&checkpoint.url===page)&&pattern.test(page)
        const current=mayContinue&&reload?await chrome.tabs.get(tab.id).catch(()=>null):null
        if(mayContinue&&(stalled||current&&sameInfoq(current.url?.split(/[?#]/,1)[0],page)&&
          (!current.pendingUrl||sameInfoq(current.pendingUrl.split(/[?#]/,1)[0],page))))
          checkpoint.interrupted={url:page}
        else if(pattern.test(page)&&(missedLink||disconnected.test(error.message)||slowImages.test(error.message)||interrupted.test(error.message)))
          readback=page
        throw error
      }
    }
    else if(!article.verifyOnly){
      try{
        const target=pattern.test(page)?verification(page):fileGroups?{fileGroups}:''
        const written=await pageCall(tab,page,editRich,['zhihu','write',article.title,content,target])
        if(validOrder(written.photoOrder))order=written.photoOrder
      }
      catch(error){
        if(!pattern.test(page)&&error.draftUrl)await rememberDraft(error.draftUrl)
        if(error.pageTimeout||lostFrame.test(error.message)||error.message==='未收到编辑器确认'){
          // A native autosave can replace /write and discard the return
          // value. Only follow a committed edit ID in this exact tab.
          const current=await chrome.tabs.get(tab.id).catch(()=>null)
          const address=current?.url?.split(/[?#]/,1)[0]
          if(!current?.pendingUrl&&pattern.test(address)&&
            (!pattern.test(page)||address.replace(/\/$/,'')===page.replace(/\/$/,''))){
            await rememberDraft(address)
            readback=address
          }else throw Error('知乎未返回本次保存结果，请核对草稿箱')
        }
        throw error
      }
    }
    const assigned=await editorUrl(false)
    const url=isInfoq&&sameInfoq(assigned,page)?page:assigned
    if(isInfoq&&page!==url)throw new Error('InfoQ 草稿编号已改变，请核对草稿箱')
    if(isZhihu&&pattern.test(page)&&page.replace(/\/$/,'')!==url.replace(/\/$/,''))throw new Error('知乎草稿编号已改变，请核对草稿箱')
    await rememberDraft(url)
    for(let i=0;i<3;i++){
      report(94,isInfoq?'重开并核对 InfoQ 草稿（'+(i+1)+'/3）':'重开并核对已保存的稿件')
      await wait(1800)
      try{
        return await withDraftTab(url,async check=>{
          await writeWithProgress(check,url,[article.platform,'verify',article.title,content,verification(url)],report,i+1)
          return {url,...await checkExcerpt(check,url,article.title,article.excerpt)}
        })
      }catch(error){if(i===2)throw error}
    }
  }
  return withDraftTab(entry,compose).catch(async error=>{
    if(savedZhihu&&error.pageTimeout){
      if((await zhihuRecord(article.taskId)).url!==savedZhihu)throw Error('知乎原稿地址已变化，请核对草稿箱')
      report(94,'重开并核对知乎原稿')
      return withDraftTab(savedZhihu,compose)
    }
    // No title, excerpt, file, body or save has been attempted. Close the
    // stalled tab first and reuse the original draft ID exactly once.
    if(!reopen||!error.pageTimeout)throw error
    if((await chrome.storage.local.get(key))[key]!==reopen)throw Error('InfoQ 原稿地址已变化，请核对草稿箱')
    return withDraftTab(reopen,compose)
  }).catch(error=>{
    if(!readback)throw error
    // The failed tab has been closed. Only the exact stored address may
    // settle a lost reply. Never replay even one file on this path.
    report(94,(isInfoq?'InfoQ ':'知乎')+'未返回完整结果，正在核对原草稿')
    return socialAttempt({...article,verifyOnly:true,repair:false,imagesOnly:false,confirmedNoDraft:false},report,{url:readback})
      .catch(failure=>{
        // Retain an independently verified partial receipt verbatim for
        // explicit repair. With zero pictures also identify the failed slot.
        if(missedLink&&/^重开草稿后图片数量不符（0\/\d+）/.test(failure.message))
          throw Error(missedLink+'，'+failure.message)
        throw failure
      })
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
