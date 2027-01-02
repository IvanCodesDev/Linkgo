import {draftScript,withDraftTab} from './draftTabs.js'
import {microsoftBoard} from './draftLinks.mjs'
import {articlePicturePlan,imageData} from './imageData.js'
import {bindDraftAccount,imageDigest} from './uploadCache.js'

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const login='请登录微软开发者社区后继续分发'
const pending='微软讨论尚未确认保存，请核对原版块的自动草稿'

// Aurora autosaves one discussion per board. Only interact with the body
// and its source dialog. Never publish or discard a discussion.
export async function microsoftForumPage(action,input){
  const origin='https://techcommunity.microsoft.com'
  if(location.origin!==origin)return {error:'微软社区页面已变化'}
  const visible=el=>el.isConnected&&el.getClientRects().length&&!el.matches(':disabled')&&!el.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true]')&&
    window.getComputedStyle(el).visibility!=='hidden'
  const outside=el=>!el.closest('[contenteditable=true],[role=textbox],article')
  const buttons=()=>[...document.querySelectorAll('button,a,[role=button]')].filter(el=>outside(el)&&visible(el))
  const localControl=el=>el&&visible(el)&&!el.closest('a[href],[formaction],[type=reset]')&&
    !(el.type==='submit'&&el.form)&&!/(?:publish|discard|delete|发布|丢弃|删除)/i.test([el.id,el.title,el.getAttribute('aria-label')].join(' '))
  const text=el=>(el.innerText||el.textContent||el.getAttribute('aria-label')||'').trim()
  const signIn=()=>buttons().some(el=>/^(sign in|登录)$/i.test(text(el)))
  // QuickChat searches public posts before opening this same board composer.
  // Load the empty composer directly, with no subject or content in the URL.
  const onBoard=()=>(location.origin+location.pathname.replace(/\/$/,'')).toLowerCase()===(input.board+'/create').toLowerCase()&&
    ![...new URLSearchParams(location.search).keys()].some(key=>/^(?:id|(?:post|draft|message|reply|thread|board)_?id)$/i.test(key))
  if(!onBoard())
    return signIn()?{login:true}:{error:'微软社区版块已变化'}
  if(signIn())return {login:true}
  // Only a signed-in navigation control can identify the writer. Neither
  // an article author nor an avatar in the pasted content is evidence.
  function profile(){
    const ids=new Set()
    for(const el of document.querySelectorAll('header [data-testid="user-menu-button"][data-user-id],header [data-testid="user-dropdown"][data-user-id],.lia-user-navigation [data-user-id]')){
      if(visible(el)&&outside(el)&&/^[1-9]\d{0,21}$/.test(el.dataset.userId))ids.add(el.dataset.userId)
    }
    return ids.size>1?null:[...ids][0]
  }
  const account=profile()
  if(account===null||input.account&&account!==input.account)return {error:'微软社区账号已变化，请切回原账号'}
  const restoreControls=()=>buttons().filter(el=>/^(load (auto-?saved (content|draft)|draft)|resume( draft| editing)?|restore( draft| content| auto-?saved content)?|恢复草稿|加载草稿)$/i.test(text(el)))
  const savedNotice=()=>[...document.querySelectorAll('[role=alert],[role=dialog]')].filter(el=>outside(el)&&visible(el)).some(el=>
    /auto-?saved (content|draft) (was found|available|exists)|load (your )?(auto-?saved content|previous draft)|恢复草稿/i.test(text(el)))
  const resume=restoreControls()
  if(resume.length||savedNotice()){
    if(!input.read)return {error:'该版块已有自动草稿，请先在微软社区处理原稿'}
    if(resume.length>1)return {error:'微软版块有多个恢复入口，请核对原稿'}
    if(resume.length&&action==='ready'&&!input.resumed){
      if(!localControl(resume[0]))return {error:'微软版块恢复入口已变化，请核对原稿'}
      if(input.checkProfile)return {waiting:true,checkProfile:true,account}
      resume[0].click()
      return {waiting:true,resumed:true}
    }
    return {waiting:true}
  }
  const fields=()=>{
    const titles=[...document.querySelectorAll('input:not([type]),input[type=text],textarea')].filter(el=>{
      const hint=[el.name,el.placeholder,el.id,el.getAttribute('aria-label'),el.labels?.[0]?.textContent].join(' ')
      return visible(el)&&!el.readOnly&&/title|subject|标题/i.test(hint)&&!/search|filter|搜索|筛选/i.test(hint)
    })
    const frames=[...document.querySelectorAll('iframe.tox-edit-area__iframe,iframe[id$="_ifr"],iframe[title*="Rich Text"]')].filter(visible)
    const roots=[...document.querySelectorAll('[contenteditable=true]')].filter(el=>visible(el)&&!el.matches('[role=combobox]')&&
      !el.parentElement?.closest('[contenteditable=true],[role=toolbar]'))
    return {title:titles[0],root:frames[0]?.contentDocument?.body||roots[0],ambiguous:titles.length>1||frames.length+roots.length>1}
  }
  const {title,root,ambiguous}=fields()
  if(ambiguous)return {error:'微软社区检测到多个编辑区，请检查版块和原草稿'}
  const locked=el=>!el.isConnected||el.readOnly||el.matches(':disabled,[contenteditable=false]')||!!el.closest('[aria-disabled=true],[aria-readonly=true]')
  if(!root||!title||locked(root)||locked(title))return signIn()?{login:true}:{waiting:true}
  const compact=s=>s.replace(/[\s\u200b]+/g,' ').trim()
  const emptyBody=()=>!compact(root.textContent)&&!root.querySelector('img,li-image,video,audio,pre,li-code,table,hr,a,figure')
  const empty=()=>!title.value.trim()&&emptyBody()
  const sameEditor=()=>{
    const current=fields()
    return onBoard()&&!signIn()&&profile()===account&&!locked(root)&&!locked(title)&&!current.ambiguous&&current.root===root&&current.title===title&&
      !restoreControls().length&&!savedNotice()
  }
  const occupied='该版块已有草稿，请先在微软社区处理原稿'
  if(action==='ready')return input.read||empty()?{ready:true,account}:{error:occupied}
  function signature(node){
    const tokens=[]
    const walk=el=>{
      if(el.nodeType===3){tokens.push(el.nodeValue);return}
      if(el.nodeName==='IMG'||el.nodeName==='LI-IMAGE'){tokens.push('\u0001');return}
      if(/^(BR|TH|TD|PRE|LI-TD|LI-CODE)$/.test(el.nodeName))tokens.push(' ')
      for(const child of el.childNodes)walk(child)
      if(/^(P|DIV|H[1-6]|LI|TR|TD|TH|BLOCKQUOTE|PRE|LI-CODE|LI-TD|LI-TR)$/.test(el.nodeName))tokens.push(' ')
    }
    walk(node)
    const items=selector=>[...node.querySelectorAll(selector)]
    return JSON.stringify([compact(tokens.join('')),items('h1,h2,h3,h4,h5,h6').map(h=>[h.tagName,compact(h.textContent)]),
      items('pre,li-code').map(el=>el.textContent.replace(/\r\n?/g,'\n').trimEnd()),items('a[href]').filter(a=>!a.querySelector('img')).map(a=>a.href)])
  }
  const saved=()=>buttons().map(el=>el.getAttribute('aria-label')||el.title||text(el)).find(t=>/^(?:auto[- ]?saved|last saved|draft saved|已自动保存|上次保存)/i.test(t))||document.body.innerText.match(/(?:auto[- ]?saved|last saved|draft saved|已自动保存|上次保存)[^\n]{0,60}/i)?.[0]
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  // The image URLs are temporary blob: links. Aurora serializes their
  // stable IDs, tables and native code samples in its Source Code dialog.
  function sourceButton(){
    const candidates=buttons().filter(el=>[el.title,el.getAttribute('aria-label'),text(el)].some(t=>/^source code$/i.test(t)))
    if(candidates.length>1||candidates.length&&!localControl(candidates[0]))throw Error('微软社区源码入口不唯一或已变化')
    return candidates[0]
  }
  const sourceFields=()=>[...document.querySelectorAll('#EditorSourceCodeForm-code')].filter(visible)
  async function sourceView(replacements,expected){
    const source=sourceButton()
    if(!source||sourceFields().length||!sameEditor())return
    const subject=title.value,original=root.innerHTML
    source.click()
    for(let i=0;i<30;i++){
      await delay(100)
      const opened=sourceFields()
      if(opened.length>1)throw Error('微软社区源码窗口不唯一')
      const field=opened[0]
      if(!field)continue
      const modal=field.closest('[role=dialog],dialog,form')
      if(!modal||!field.matches('textarea'))throw Error('微软社区源码窗口未就绪')
      const control=name=>{
        const matches=[...modal.querySelectorAll('button')].filter(el=>visible(el)&&text(el)===name)
        return matches.length===1&&localControl(matches[0])?matches[0]:undefined
      }
      // A dialog may make the page inert. Pin the original controls and
      // content instead of looking for a different visible editor behind it.
      const unchanged=()=>onBoard()&&!signIn()&&!locked(root)&&!locked(title)&&title.value===subject&&root.innerHTML===original&&
        sourceFields().length===1&&modal.contains(field)&&visible(field)&&root.ownerDocument.defaultView?.document===root.ownerDocument
      const cancel=control('Cancel')
      if(!cancel||!unchanged())throw Error('微软社区源码窗口已变化')
      let submitted=false
      try{
        if(!replacements?.length)return field.value
        if(!titleMatches()||input.read||locked(field))throw Error('微软讨论内容已变化')
        let html=field.value
        const lines=new Map()
        for(const code of replacements){
          const key=compact(code)
          if(!lines.has(key))lines.set(key,[])
          lines.get(key).push(code)
        }
        // Keep the ordinary text in the draft even if the source dialog
        // becomes unavailable. Ambiguous matches must not rewrite prose.
        const paragraph=document.createElement('template')
        html=html.replace(/<p>([\s\S]*?)<\/p>/gi,(raw,content)=>{
          paragraph.innerHTML=content.replace(/<br\s*\/?>/gi,' ')
          const matches=lines.get(compact(paragraph.content.textContent))
          if(!matches)return raw
          if(!matches.length)throw Error('微软代码位置不符')
          const escaped=matches.shift().replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
          return '<li-code lang="">'+escaped+'</li-code>'
        })
        if([...lines.values()].some(group=>group.length))throw Error('微软代码位置不符')
        const projected=document.createElement('template')
        projected.innerHTML=html
        if(signature(projected.content)!==expected)throw Error('微软社区源码与原稿不一致')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,html)
        field.dispatchEvent(new Event('input',{bubbles:true}))
        field.dispatchEvent(new Event('change',{bubbles:true}))
        await delay(200)
        const apply=control('Save')
        if(!apply||!unchanged()||locked(field)||field.value!==html||cancel!==control('Cancel'))throw Error('微软代码格式未应用')
        apply.click()
        submitted=true
        await delay(500)
        return html
      }finally{if(!submitted&&unchanged()&&control('Cancel')===cancel)cancel.click()}
    }
    throw Error('微软社区源码窗口未就绪')
  }
  function titleMatches(){return title.value===input.title}
  if(action==='fill'||action==='match'){
    if(action==='fill'&&!empty())return {error:occupied}
    if(action==='fill'&&title.maxLength>0&&input.title.length>title.maxLength)return {error:'微软讨论标题超过 '+title.maxLength+' 字符'}
    const body=document.createElement('template')
    body.innerHTML=input.html
    const tags=/^(P|DIV|BR|STRONG|B|EM|I|U|UL|OL|LI|BLOCKQUOTE|H[1-6]|DEL|S|HR|PRE|CODE|DETAILS|SUMMARY|TABLE|THEAD|TBODY|TR|TH|TD|A|IMG|SPAN|MARK|SUP|SUB)$/
    for(const el of body.content.querySelectorAll('*')){
      if(!tags.test(el.tagName))return {error:'微软社区不支持稿件中的标签'}
      for(const name of el.getAttributeNames())if(!['src','alt','href','start','colspan','rowspan','width','height'].includes(name))el.removeAttribute(name)
      if(el.hasAttribute('href')&&(el.tagName!=='A'||!/^https?:\/\//i.test(el.getAttribute('href'))))el.removeAttribute('href')
      if(el.hasAttribute('src')&&el.tagName!=='IMG')el.removeAttribute('src')
    }
    const expected=signature(body.content)
    // Track equality of the original files without returning the files
    // themselves to the worker or storing their contents in a receipt.
    const pictures=new Map((input.images||[]).map(i=>[i.marker,i.source]))
    if(pictures.size!==(input.images||[]).length)return {error:'微软社区配图标记重复，请重新检查原文'}
    const indices=new Map(),positions=[]
    for(const img of body.content.querySelectorAll('img')){
      const marker=img.getAttribute('src')
      const src=pictures.get(marker)??(action==='match'?marker:undefined)
      if(!src||action==='fill'&&!/^data:image\/(?:png|jpeg|gif);base64,/i.test(src))return {error:'微软社区正文缺少原图'}
      if(!indices.has(src))indices.set(src,indices.size)
      positions.push(indices.get(src))
      if(action==='fill')img.src=src
    }
    if(action==='match')return {expected,positions}
    // Paste removes DEL (including its text) and flattens PRE. Preserve the
    // words, then restore code samples via the native source form.
    for(const del of body.content.querySelectorAll('del,s'))del.replaceWith(...del.childNodes)
    const replacements=[]
    root.focus()
    if(sourceButton())for(const pre of body.content.querySelectorAll('pre')){
      const code=pre.textContent.replace(/\r\n?/g,'\n').trimEnd()
      if(!compact(code))continue
      replacements.push(code)
      const block=document.createElement('p')
      for(const [i,line] of code.split('\n').entries()){
        if(i)block.append(document.createElement('br'))
        block.append(line.replace(/^ +/,spaces=>'\u00a0'.repeat(spaces.length)))
      }
      pre.replaceWith(block)
    }
    if(!empty()||!sameEditor())return {error:occupied}
    const initial=saved()
    const proto=title.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(proto,'value').set.call(title,input.title)
    title.dispatchEvent(new Event('input',{bubbles:true}))
    title.dispatchEvent(new Event('change',{bubbles:true}))
    root.focus()
    // Changing the subject can restore an autosave or replace the editor.
    // Do not paste over a late restoration, even if it has the same title.
    await delay(200)
    if(!sameEditor()||!titleMatches()||!emptyBody())
      return {error:'微软讨论编辑区已变化，已停止粘贴，请核对草稿箱'}
    const transfer=new DataTransfer()
    transfer.setData('text/html',body.innerHTML)
    transfer.setData('text/plain',body.content.textContent)
    const paste=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer})
    if(root.dispatchEvent(paste)&&sameEditor()&&titleMatches()&&emptyBody()){
      root.ownerDocument.execCommand('insertHTML',false,body.innerHTML)
    }
    const editor=window.tinymce?.get?.()?.find?.(e=>e.getBody()===root)
    if(editor?.uploadImages)await editor.uploadImages()
    let started=Date.now()
    for(let i=0;i<100&&Date.now()-started<40000;i++){
      await delay(400)
      if(!titleMatches()||!compact(root.textContent)&&!root.querySelector('img,figure'))continue
      if(sourceButton()){
        if(Date.now()-started<5000)continue
        if(replacements.length){
          if(!await sourceView(replacements,expected))throw Error('微软代码格式未应用')
          replacements.length=0
          started=Date.now()
          continue
        }
        if(Date.now()-started>=16000||saved()&&initial!==saved())return {filled:true,expected,positions}
      }else if(signature(root)===expected&&saved()&&initial!==saved())return {filled:true,expected,positions}
    }
    return {filled:signature(root)===expected&&titleMatches(),expected,positions}
  }
  const sources=[]
  if(sourceButton()&&title.value&&(compact(root.textContent)||root.querySelector('img,figure'))){
    const value=await sourceView()
    if(!value)return {waiting:true}
    const parsed=document.createElement('template')
    parsed.innerHTML=value
    for(const image of parsed.content.querySelectorAll('li-image')){
      if(!/^[a-zA-Z0-9_-]{1,128}$/.test(image.id))return {waiting:true}
      sources.push('image:'+image.id)
    }
    if(parsed.content.querySelector('img'))return {waiting:true}
    return {title:title.value,signature:signature(parsed.content),sources}
  }
  for(const img of root.querySelectorAll('img')){
    if(!img.src.startsWith('https://'))return {waiting:true}
    const url=new URL(img.src)
    if(url.hostname!=='techcommunity.microsoft.com'&&!url.hostname.endsWith('.lithium.com')&&!url.hostname.endsWith('.khoros.com'))return {waiting:true}
    img.loading='eager'
    if(!img.complete||!img.naturalWidth)return {waiting:true}
    const ids=new URLSearchParams()
    for(const [key,value] of url.searchParams)if(/^(?:id|(?:media|image|file|asset)_?id|file|key|path)$/i.test(key))
      ids.append(key,value)
    ids.sort()
    sources.push(url.origin+url.pathname+(ids.size?'?'+ids:''))
  }
  if(!title.value||empty())return {waiting:true}
  return {signature:signature(root),title:title.value,sources}
}

async function inBoard(board,read,work,taskId){
  return withDraftTab(board+'/create',async(tab,reveal)=>{
    let resumed=false,account,checked=false
    async function run(action,data){
      const current=await chrome.tabs.get(tab.id)
      if(current.pendingUrl||current.status!=='complete'||current.url==='about:blank')return {waiting:true}
      if(!current.url?.startsWith('https://techcommunity.microsoft.com/'))throw Error(login)
      const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',
        func:microsoftForumPage,args:[action,{board,read,resumed,account,checkProfile:!!taskId&&!checked,...data}]},
        action==='fill'?110000:action==='inspect'?18000:9000,'微软讨论页面未响应')
      const result=frame?.result
      if(result?.checkProfile){
        // Restoring the wrong user's autosave is unwanted even if a later
        // comparison would reject it. Check before touching Load Draft.
        await bindDraftAccount('microsoft',taskId,result.account,true)
        account=result.account
        checked=true
      }
      if(result?.resumed)resumed=true
      if(result?.login)throw Error(login)
      if(!result||result.error)throw Error(result?.error||'微软论坛未返回编辑器状态')
      return result
    }
    async function until(action,accept){
      for(let i=0;i<70;i++){
        await wait(350)
        const result=await run(action)
        if(accept?await accept(result):!result.waiting)return result
      }
      throw Error(read?pending:'微软讨论编辑器未就绪，请确认拥有版块发帖权限')
    }
    account=(await until('ready')).account
    if(taskId)await bindDraftAccount('microsoft',taskId,account,read)
    if(!read)await wait(1500) // Let a restored autosave settle before the second empty check.
    return work(run,until,reveal,account)
  })
}

function difference(draft,expected,title){
  const a=JSON.parse(draft.signature),b=JSON.parse(expected)
  const names=['正文','标题层级','代码块','链接']
  const index=a.findIndex((item,i)=>JSON.stringify(item)!==JSON.stringify(b[i]))
  const detail=draft.title!==title?'标题':index===0&&draft.sources.length!==b[0].split('\u0001').length-1?'图片数量':names[index]
  return '微软讨论'+detail+'不符，请核对原版块的自动草稿'
}

const proof=(board,data)=>imageDigest(JSON.stringify([board,data.title,data.signature,data.sources]))

function differentPicture(draft,positions){
  const seen=new Map()
  for(const [index,src] of draft.sources.entries()){
    if(seen.has(src)&&seen.get(src)!==positions[index])return true
    seen.set(src,positions[index])
  }
  return false
}

// Both editors can briefly show a previous or half-loaded autosave. Pin
// the receipt only after two consecutive reads of the same full draft.
async function stableDraft(board,until,{id,title,expected,positions}){
  let previous,visible=0
  return until('inspect',async draft=>{
    if(draft.waiting){previous=undefined;return false}
    const hash=await proof(board,draft)
    const matches=id?hash===id:draft.title===title&&draft.signature===expected
    const duplicate=!id&&matches&&differentPicture(draft,positions)
    if(matches&&!duplicate&&previous===hash)return true
    previous=matches&&!duplicate?hash:undefined
    if(++visible>=8){
      if(id)throw Error('微软版块自动草稿已变化，请核对草稿箱')
      if(duplicate)throw Error('微软讨论的不同图片返回了重复编号，请核对原版块草稿箱')
      if(!matches)throw Error(difference(draft,expected,title))
      throw Error(pending)
    }
    return false
  })
}

async function recover(board,id,windowId,taskId){
  return inBoard(board,true,async(_,until,reveal)=>{
    await stableDraft(board,until,{id})
    if(windowId!==undefined){
      await reveal(windowId)
      return {opened:true}
    }
    return {url:board+'#linkgo-'+id}
  },taskId)
}

export function openMicrosoftForum(expected,windowId){
  return recover(microsoftBoard(expected.url),expected.id,windowId)
}

export async function microsoftForumDraft(message,report,checkpoint){
  const board=microsoftBoard(message.destination?.id)
  if(!board)throw Error('请选择微软开发者社区讨论版块')
  if(message.verifyOnly){
    if(!message.receiptId&&!message.requireDraftId&&message.title&&message.html){
      // A lost acknowledgement can be recovered without a second paste.
      return inBoard(board,true,async(run,until)=>{
        const {expected,positions}=await run('match',{title:message.title,html:message.html})
        if(!expected)throw Error(pending)
        const draft=await stableDraft(board,until,{title:message.title,expected,positions})
        const hash=await proof(board,draft)
        await checkpoint(hash,undefined,hash)
        return {url:board+'#linkgo-'+hash}
      },message.taskId)
    }
    if(message.receiptId!==message.bodyDigest||!message.receiptId)throw Error(pending)
    return recover(board,message.receiptId,undefined,message.taskId)
  }
  if(!message.title?.trim()||!message.html?.trim())throw Error('请填写微软讨论标题和正文')
  const pictures=articlePicturePlan('微软社区',{html:message.html,images:message.images??[]})
  if(message.cover&&!pictures.inBody(message.cover))throw Error('微软社区正文缺少封面图片，请重新选择封面')
  report(34,'准备微软社区配图')
  const images=[]
  for(const {marker,source} of message.images||[])images.push({marker,source:await imageData(source,{portable:true,maxBytes:4*1024*1024})})
  report(44,'连接微软社区版块')
  let interrupted=false
  const digest=await inBoard(board,false,async(run,until,_,account)=>{
    report(56,'写入微软讨论并等待自动保存')
    try{
      const result=await run('fill',{title:message.title,html:message.html,images})
      if(!result.filled)throw Error(pending)
      const observed=await stableDraft(board,until,{title:message.title,expected:result.expected,positions:result.positions})
      const hash=await proof(board,observed)
      await checkpoint(hash,undefined,hash)
      return hash
    }catch(error){
      // A stalled paste can still autosave. Reopen for review only when
      // there is a durable profile binding to check in the new editor.
      if(error.pageTimeout&&account&&message.taskId&&!message.receiptId&&!message.requireDraftId){
        interrupted=true
        return
      }
      if(/^微软代码|^微软社区源码/.test(error.message))throw Error(error.message+'，请核对原版块草稿箱')
      if(/不符|账号已变化|已有草稿|标题超过|不支持稿件|缺少原图|标记重复|核对.*草稿箱|^请登录/.test(error.message))throw error
      throw Error(pending)
    }
  },message.taskId)
  report(94,'重开并核对微软社区草稿')
  if(interrupted)return microsoftForumDraft({...message,verifyOnly:true},report,checkpoint)
  return recover(board,digest,undefined,message.taskId)
}
