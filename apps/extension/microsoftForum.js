import {withDraftTab} from './draftTabs.js'
import {microsoftBoard} from './draftLinks.mjs'
import {imageData} from './imageData.js'
import {imageDigest} from './uploadCache.js'

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const login='请登录微软开发者社区后继续分发'
const pending='微软讨论尚未确认保存，请核对原版块的自动草稿'

// Aurora autosaves one discussion per board. Only interact with the body
// and its source dialog. Never publish or discard a discussion.
export async function microsoftForumPage(action,input){
  const origin='https://techcommunity.microsoft.com'
  if(location.origin!==origin)return {error:'微软社区页面已变化'}
  const visible=el=>el.getClientRects().length&&!el.disabled
  const buttons=()=>[...document.querySelectorAll('button,a,[role=button]')].filter(visible)
  const text=el=>(el.innerText||el.textContent||el.getAttribute('aria-label')||'').trim()
  const signIn=()=>buttons().some(el=>/^(sign in|登录)$/i.test(text(el)))
  // QuickChat searches public posts before opening this same board composer.
  // Load the empty composer directly, with no subject or content in the URL.
  if((location.origin+location.pathname.replace(/\/$/,'')).toLowerCase()!==(input.board+'/create').toLowerCase())
    return signIn()?{login:true}:{error:'微软社区版块已变化'}
  const resume=buttons().find(el=>/^(load (auto-?saved (content|draft)|draft)|resume( draft| editing)?|restore( draft| content| auto-?saved content)?|恢复草稿|加载草稿)$/i.test(text(el)))
  const savedNotice=[...document.querySelectorAll('[role=alert],[role=dialog]')].some(el=>
    /auto-?saved (content|draft) (was found|available|exists)|load (your )?(auto-?saved content|previous draft)|恢复草稿/i.test(text(el)))
  if(resume||savedNotice){
    if(!input.read)return {error:'该版块已有自动草稿，请先在微软社区处理原稿'}
    if(resume&&action==='ready')resume.click()
    return {waiting:true}
  }
  const title=[...document.querySelectorAll('input:not([type]),input[type=text],textarea')].find(el=>
    visible(el)&&/title|subject|标题/i.test([el.name,el.placeholder,el.id,el.getAttribute('aria-label'),el.labels?.[0]?.textContent].join(' ')))
  const frame=[...document.querySelectorAll('iframe.tox-edit-area__iframe,iframe[id$="_ifr"],iframe[title*="Rich Text"]')].find(visible)
  const root=frame?.contentDocument?.body||[...document.querySelectorAll('[contenteditable=true]')].find(el=>visible(el)&&el!==title&&!el.matches('[role=combobox]'))
  if(!root||!title||root.contentEditable==='false')return signIn()?{login:true}:{waiting:true}
  const compact=s=>s.replace(/[\s\u200b]+/g,' ').trim()
  const empty=()=>!title.value.trim()&&!compact(root.textContent)&&!root.querySelector('img,video,audio,pre,table,hr,a,figure')
  const occupied='该版块已有草稿，请先在微软社区处理原稿'
  if(action==='ready')return input.read?{ready:true}:empty()?{ready:true}:{error:occupied}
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
  const sourceButton=()=>buttons().find(el=>[el.title,el.getAttribute('aria-label'),text(el)].some(t=>/^source code$/i.test(t)))
  async function sourceView(replacements){
    const source=sourceButton()
    if(!source||document.querySelector('#EditorSourceCodeForm-code'))return
    source.click()
    for(let i=0;i<30;i++){
      await delay(100)
      const field=document.querySelector('#EditorSourceCodeForm-code')
      if(!field)continue
      const modal=field.closest('[role=dialog],dialog,form')
      const control=name=>[...modal?.querySelectorAll('button')||[]].find(el=>text(el)===name)
      const cancel=control('Cancel')
      if(!cancel)throw Error('微软社区源码窗口未就绪')
      let submitted=false
      try{
        if(!replacements?.length)return field.value
        if(!titleMatches()||input.read)throw Error('微软讨论内容已变化')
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
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,html)
        field.dispatchEvent(new Event('input',{bubbles:true}))
        field.dispatchEvent(new Event('change',{bubbles:true}))
        await delay(200)
        const apply=control('Save')
        if(!apply||apply.disabled||field.value!==html)throw Error('微软代码格式未应用')
        apply.click()
        submitted=true
        await delay(500)
        return html
      }finally{if(!submitted)cancel.click()}
    }
    throw Error('微软社区源码窗口未就绪')
  }
  function titleMatches(){return title.value===input.title}
  if(action==='fill'||action==='match'){
    if(action==='fill'&&!empty())return {error:occupied}
    if(title.maxLength>0&&input.title.length>title.maxLength)return {error:'微软讨论标题超过 '+title.maxLength+' 字符'}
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
    if(action==='match')return {expected}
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
    const pictures=new Map(input.images.map(i=>[i.marker,i.source]))
    for(const img of body.content.querySelectorAll('img')){
      const src=pictures.get(img.getAttribute('src'))
      if(!src||!/^data:image\/(?:png|jpeg|gif);base64,/i.test(src))return {error:'微软社区正文缺少原图'}
      img.src=src
    }
    if(!empty())return {error:occupied}
    const initial=saved()
    const proto=title.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(proto,'value').set.call(title,input.title)
    title.dispatchEvent(new Event('input',{bubbles:true}))
    title.dispatchEvent(new Event('change',{bubbles:true}))
    root.focus()
    const transfer=new DataTransfer()
    transfer.setData('text/html',body.innerHTML)
    transfer.setData('text/plain',body.content.textContent)
    const paste=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer})
    if(root.dispatchEvent(paste)&&!compact(root.textContent)&&!root.querySelector('img')){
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
          if(!await sourceView(replacements))throw Error('微软代码格式未应用')
          replacements.length=0
          started=Date.now()
          continue
        }
        if(Date.now()-started>=16000||saved()&&initial!==saved())return {filled:true,expected}
      }else if(signature(root)===expected&&saved()&&initial!==saved())return {filled:true,expected}
    }
    return {filled:signature(root)===expected&&titleMatches(),expected}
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
    sources.push(url.origin+url.pathname)
  }
  if(!title.value||empty())return {waiting:true}
  return {signature:signature(root),title:title.value,sources}
}

async function inBoard(board,read,work){
  return withDraftTab(board+'/create',async(tab,reveal)=>{
    async function run(action,data){
      const current=await chrome.tabs.get(tab.id)
      if(current.pendingUrl||current.status!=='complete'||current.url==='about:blank')return {waiting:true}
      if(!current.url?.startsWith('https://techcommunity.microsoft.com/'))throw Error(login)
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',
        func:microsoftForumPage,args:[action,{board,read,...data}]})
      const result=frame?.result
      if(result?.login)throw Error(login)
      if(!result||result.error)throw Error(result?.error||'微软论坛未返回编辑器状态')
      return result
    }
    async function until(action){
      for(let i=0;i<70;i++){
        await wait(350)
        const result=await run(action)
        if(!result.waiting)return result
      }
      throw Error(read?pending:'微软讨论编辑器未就绪，请确认拥有版块发帖权限')
    }
    await until('ready')
    if(!read)await wait(1500) // Let a restored autosave settle before the second empty check.
    return work(run,until,reveal)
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

async function recover(board,id,windowId){
  return inBoard(board,true,async(_,until,reveal)=>{
    const draft=await until('inspect')
    if(await proof(board,draft)!==id)throw Error('微软版块自动草稿已变化，请核对草稿箱')
    if(windowId!==undefined){
      await reveal(windowId)
      return {opened:true}
    }
    return {url:board+'#linkgo-'+id}
  })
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
        const draft=await until('inspect')
        const {expected}=await run('match',{html:message.html})
        if(!expected)throw Error(pending)
        if(draft.title!==message.title||draft.signature!==expected)throw Error(difference(draft,expected,message.title))
        const hash=await proof(board,draft)
        await checkpoint(hash,undefined,hash)
        return {url:board+'#linkgo-'+hash}
      })
    }
    if(message.receiptId!==message.bodyDigest||!message.receiptId)throw Error(pending)
    return recover(board,message.receiptId)
  }
  if(!message.title?.trim()||!message.html?.trim())throw Error('请填写微软讨论标题和正文')
  report(34,'准备微软社区配图')
  const images=[]
  for(const {marker,source} of message.images||[])images.push({marker,source:await imageData(source,{portable:true,maxBytes:4*1024*1024})})
  report(44,'连接微软社区版块')
  const digest=await inBoard(board,false,async(run,until)=>{
    report(56,'写入微软讨论并等待自动保存')
    try{
      const result=await run('fill',{title:message.title,html:message.html,images})
      if(!result.filled)throw Error(pending)
      const observed=await until('inspect')
      if(observed.title!==message.title||observed.signature!==result.expected)throw Error(difference(observed,result.expected,message.title))
      const hash=await proof(board,observed)
      await checkpoint(hash,undefined,hash)
      return hash
    }catch(error){
      if(/^微软代码|^微软社区源码/.test(error.message))throw Error(error.message+'，请核对原版块草稿箱')
      if(/不符|已有草稿|标题超过|不支持稿件|缺少原图|^请登录/.test(error.message))throw error
      throw Error(pending)
    }
  })
  report(94,'重开并核对微软社区草稿')
  return recover(board,digest)
}
