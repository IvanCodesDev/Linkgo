import {draftScript,pageDeadline,withDraftTab,withUploadTab} from './draftTabs.js'
import {checkExcerpt,prepareExcerpt} from './draftExcerpt.js'
import {draftLink} from './draftLinks.mjs'
import {uploadCto} from './upload51cto.js'
import {articlePicturePlan,imageData,markdownImageAddress} from './imageData.js'
import {imageDigest,mediaLinkReady} from './uploadCache.js'
import {readCtoBlock,ctoReceiptKey} from './ctoAccess.mjs'
import {saveCtoDraft} from './save51cto.js'

const sites={
  tencent:{name:'腾讯云',entry:'https://cloud.tencent.com/developer/article/write-new',origins:['https://cloud.tencent.com','https://developer.cloud.tencent.com']},
  '51cto':{name:'51CTO',entry:'https://blog.51cto.com/blogger/publish',origins:['https://blog.51cto.com']},
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))

function editAddress(platform,value){
  try{return draftLink(platform,value).url}catch{return}
}

function reusableImage(value,platform){
  if(typeof value!=='string'||!/^https:\/\//i.test(value)||/[\s<>\\]/.test(value))return false
  try{
    const url=new URL(value)
    if(url.username||url.password||url.pathname==='/')return false
    if(platform==='51cto'&&!/(^|\.)51cto\.com$/i.test(url.hostname))return false
    return mediaLinkReady(url)
  }catch{return false}
}

// A delayed upload callback can return a new signature on the previous
// object. Two byte-identical images are allowed to reuse it, but a second
// distinct source must not silently become a duplicate of the first.
function imageObject(value,platform){
  const url=new URL(value)
  if(platform==='51cto')return url.origin+url.pathname
  if(/^developer-private-\d+\.cos\.[\w-]+\.myqcloud\.com$/i.test(url.host)&&url.pathname.startsWith('/column/article/'))
    return url.origin+url.pathname
  return url.href
}

async function pageCall(tab,platform,func,args){
  const target=tab.documentId?{tabId:tab.id,documentIds:[tab.documentId]}:{tabId:tab.id}
  const enteringCto=platform==='51cto'&&func===saveCtoDraft&&args[0]==='ready'
  const waiting=sites[platform].name+' 写作页未响应，请稍后重试'
  // Allow time for sequential steps, including two upload configuration
  // requests and a transfer. Chromium can suspend all in-page clocks.
  const budget=func===uploadCto?100000:
    func===saveCtoDraft?(enteringCto?12000:42000):
    func===markdownForm?({image:95000,imageReceipt:4500,verify:95000,write:48000}[args[1]]??36000):15000
  const checkBlock=async stage=>{
    const [block]=await draftScript({target,func:readCtoBlock,args:[stage]},6500,waiting)
    if(!block?.result)return
    const error=new Error(block.result)
    const gated=/HTTP 567|需要真人验证|站点防护拦截/.test(block.result)
    if(enteringCto&&gated)error.code='CTO_ENTRY_BLOCKED'
    if(stage==='list'&&gated)error.code='CTO_LIST_BLOCKED'
    throw error
  }
  for(let i=0;i<100;i++){
    const current=await chrome.tabs.get(tab.id)
    if(platform==='51cto'&&tab.documentId&&tab.windowId!==undefined&&current.windowId!==tab.windowId)
      throw Error('51CTO 写作页已移到其他窗口，本次操作已停止')
    // A block page may already be visible while Chrome still reports
    // pendingUrl. Inspect it read-only, never write to a pending document.
    if(enteringCto&&current.pendingUrl&&current.url===sites['51cto'].entry&&i>=40&&i%10===0){
      await checkBlock('entry').catch(error=>{if(error.code==='CTO_ENTRY_BLOCKED'||error.message.startsWith('51CTO '))throw error})
    }
    if(current.url && !current.pendingUrl && current.url!=='about:blank'){
      const url=new URL(current.url)
      if(/^\/(login|signin)(?:\/|$)/.test(url.pathname)||url.hostname==='home.51cto.com'&&url.pathname==='/index')throw new Error('请登录'+sites[platform].name+'后继续分发')
      if(!sites[platform].origins.includes(url.origin))throw new Error('平台未打开文章写作页')
      if(platform==='51cto'){
        if(current.status==='loading' && !tab.documentId && i<60){await wait(250);continue}
        let stage='entry'
        if(url.pathname.replace(/\/$/,'')==='/creative-center/draft')stage='list'
        else if(func===markdownForm && args[1]==='verify')stage='verify'
        else if(func===findSavedLink)stage='writing'
        await checkBlock(stage)
      }
      if(func===markdownForm && !(platform==='tencent'?/^(?:\/developer)?\/article\/write-new\/?$/:/^\/blogger\/(?:publish\/?|draft\/[1-9]\d*\/?)$/).test(url.pathname))throw new Error('已离开文章编辑器，分发已停止')
      let run
      try{
        [run]=await draftScript({target,world:func===saveCtoDraft?'ISOLATED':'MAIN',func,args,
          injectImmediately:platform==='tencent'&&func===markdownForm&&args[1]==='imageReceipt'},budget,waiting)
      }catch(error){
        if(platform==='tencent'&&func===markdownForm&&args[1]==='write')
          throw Object.assign(Error('腾讯云写入回执中断，请核对平台草稿箱'),{code:'TENCENT_WRITE_INTERRUPTED'})
        if(platform==='tencent'&&func===markdownForm&&args[1]==='image'&&
          /frame (?:with id \d+ )?(?:was |is )?removed|no tab with id|the tab was closed|document unloaded/i.test(error.message))
          throw Object.assign(Error('上传图片时编辑页已关闭或重新加载'),{code:'TENCENT_IMAGE_TIMEOUT'})
        if(func===saveCtoDraft && args[0]==='save')throw Object.assign(new Error('51CTO 保存回执中断，尚未确认保存，请核对平台草稿箱'),{code:'CTO_LOST_SAVE'})
        throw error
      }
      if(platform==='51cto' && func===saveCtoDraft && args[0]==='ready' &&
        (!run?.result||run.result.loading||run.result.error?.includes('表单未就绪'))){
        if(i<90){await wait(300);continue}
        if(run?.result?.error)throw new Error(run.result.error)
        throw new Error('51CTO 写作页未完成加载，尚未提交正文')
      }
      if(!run?.result&&platform==='tencent'&&func===markdownForm&&args[1]==='write')
        throw Object.assign(Error('腾讯云未返回写入回执，请核对平台草稿箱'),{code:'TENCENT_WRITE_INTERRUPTED'})
      if(!run?.result || run.result.error){
        const error=new Error(run?.result?.error||'未收到编辑器回执，请核对平台草稿箱')
        if(func===saveCtoDraft&&args[0]==='save'&&(!run?.result||run.result.lostReply===true))error.code='CTO_LOST_SAVE'
        if(platform==='tencent'&&func===markdownForm&&args[1]==='image'&&(!run?.result||run.result.retryImage)){
          error.code='TENCENT_IMAGE_TIMEOUT'
          error.via=run?.result?.via
        }
        if(platform==='tencent'&&func===markdownForm&&args[1]==='verify'&&run?.result?.unloaded)error.code='TENCENT_UNLOADED'
        throw error
      }
      return run.result
    }
    await wait(250)
  }
  throw new Error(sites[platform].name+'写作页加载超时')
}

// The worker can outlive the page clock. Never replay in a document where
// the original picker callback may still be running. A read-only probe uses
// only the file's MIME prefix and unique name, never its bytes.
async function uploadTencentImage(tab,data,method,account,closeBeforeRetry){
  const id=crypto.getRandomValues(new Uint32Array(2)).join('')
  const invoke=(mode,file)=>pageCall(tab,'tencent',markdownForm,['tencent',mode,'','',file,method,account||false,id])
  try{return await invoke('image',data)}
  catch(error){if(!error.pageTimeout)throw error}
  const inspect=()=>invoke('imageReceipt',data.slice(0,data.indexOf(',')+1))
  const first=await inspect().catch(error=>{
    if(!error.pageTimeout)throw error
    return {pending:true}
  })
  if(first.url){
    await wait(250)
    // A single observed URL is neither a stable receipt nor a blank page.
    // If confirmation fails, don't start another upload for that file.
    const second=await inspect()
    if(first.url!==second.url)throw Error('图片回执已变化，尚未提交正文')
  }
  await closeBeforeRetry()
  return {stalled:true,url:first.url}
}

// Runs in the site's authoring document. Do not submit or publish an article.
export async function markdownForm(platform,mode,title,markdown,fileData,preferPaste=false,requireAuthor=false,uploadId){
  const visible=el=>el&&el.getClientRects().length>0&&
    !el.closest?.('[aria-hidden=true],[hidden],[inert]')&&getComputedStyle(el).visibility!=='hidden'
  const sleep=ms=>new Promise(r=>setTimeout(r,ms))
  const text=s=>s.replace(/\r\n?/g,'\n').replace(/\u200b/g,'')
  function findAll(selector,accept=()=>true){
    const documents=[document]
    for(const frame of document.querySelectorAll('iframe')){
      try{if(visible(frame)&&frame.contentDocument)documents.push(frame.contentDocument)}catch{}
    }
    return documents.flatMap(doc=>[...doc.querySelectorAll(selector)]).filter(el=>visible(el)&&accept(el))
  }
  const find=(selector,accept)=>findAll(selector,accept)[0]
  const leaves=nodes=>nodes.filter(el=>!nodes.some(other=>el!==other&&el.contains?.(other)))
  const label=platform==='51cto'?'51CTO':'腾讯云'
  const verifying=mode==='verify'&&platform==='tencent'
  const end=Date.now()+(verifying?60000:22000)
  let heading,cm,view,field,ambiguous,switched=false
  const conflict={error:label+'有多个可见的标题或正文输入区，无法确认写作位置'}
  function locate(){
    const titles=findAll('textarea[placeholder*="标题"],input[placeholder*="标题"],input#title,[contenteditable=true][data-placeholder*="标题"]',
      el=>!el.disabled&&!el.readOnly&&!/副标题|小标题|图片标题|封面标题|搜索|摘要|简介/.test([el.placeholder,el.dataset?.placeholder].join(' ')))
    const editors=findAll('.CodeMirror',el=>el.CodeMirror)
    const fields=leaves(findAll('.cm-content[contenteditable=true],textarea[placeholder*="正文"],textarea[placeholder*="Markdown"],textarea#content,.markdown-body[contenteditable=true]',
      el=>!el.disabled&&!el.readOnly&&!editors.some(box=>box.contains?.(el))))
    ambiguous=(platform==='tencent'||mode==='verify')&&(titles.length>1||editors.length+fields.length>1)
    heading=titles[0]
    cm=editors[0]?.CodeMirror
    field=fields[0]
    view=field?.cmTile?.root?.view||field?.cmView?.rootView?.view||field?.cmView?.view
  }
  do{
    locate()
    if(ambiguous)return conflict
    if(heading && (cm||field))break
    const login=find('input[type=password],#login-form,.login-page-wrap')
    if(login)return {error:'请登录'+label+'后继续分发'}
    const status=performance.getEntriesByType('navigation')[0]?.responseStatus
    if([401,403,451,567].includes(status)&&!heading)return {error:status===401?'请登录'+label+'后继续分发':label+' 拒绝访问写作页（HTTP '+status+'）'}
    if(!switched&&mode==='ready'&&heading&&!heading.value?.trim()){
      const toggle=[...document.querySelectorAll('.header-btn,button,[role=button]')].find(el=>visible(el)&&/切换(?:到)?(?:MD|Markdown)编辑器/i.test(el.textContent.replace(/\s+/g,'')))
      if(toggle){toggle.click();switched=true}
    }
    await sleep(220)
  }while(Date.now()<end)
  if(!heading||(!cm&&!field))return {unloaded:verifying,error:label+' 编辑器未就绪，'+(!heading?'未找到标题栏':'未识别正文输入区')}
  const getTitle=()=>heading.value??heading.textContent
  function getBody(){
    if(cm)return text(cm.getValue())
    if(view)return text(view.state.doc.toString())
    if(typeof field.value==='string')return text(field.value)
    const lines=field.querySelectorAll(':scope > .cm-line')
    return text(lines.length?Array.from(lines,line=>line.textContent).join('\n'):field.innerText)
  }
  const nativeValue=(el,value)=>{
    const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')?.set
    if(setter)setter.call(el,value)
    else el.textContent=value
    el.dispatchEvent(new Event('input',{bubbles:true}))
    el.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const replace=value=>{
    if(cm){cm.replaceRange(value,{line:cm.firstLine(),ch:0},{line:cm.lastLine(),ch:Infinity},'+input');return}
    if(view){view.dispatch({changes:{from:0,to:view.state.doc.length,insert:value}});return}
    if(field.tagName==='TEXTAREA'){nativeValue(field,value);return}
    field.focus()
    const range=field.ownerDocument.createRange()
    range.selectNodeContents(field)
    const selection=field.ownerDocument.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    field.ownerDocument.execCommand(value?'insertText':'delete',false,value)
  }
  // Tencent renews its COS signatures on read. Keep the object key, image
  // transformations, ordering, and all non-COS links in the comparison.
  function comparable(body){
    if(platform!=='tencent')return body
    return body.replace(/\n$/,'').replace(/https:\/\/developer-private-\d+\.cos\.[\w-]+\.myqcloud\.com\/column\/article\/[^\s?()<>]+\?[^\s()<>]+/gi,src=>{
      const url=new URL(src)
      for(const key of [...url.searchParams.keys()]){
        if(/^(?:x-cos-security-token|q-(?:sign-algorithm|ak|sign-time|key-time|header-list|url-param-list|signature))$/i.test(key))url.searchParams.delete(key)
      }
      return url.href
    })
  }
  const expected=comparable(text(markdown))
  const matchesBody=()=>comparable(getBody())===expected
  function author(){
    if(platform==='51cto'){
      const account=heading?.form?.querySelector('input[type=hidden][name=user_id],input[type=hidden][name=uid]')?.value
      return /^[1-9]\d*$/.test(account||'')?{account}:{}
    }
    const profile=find('header a[href*="/developer/user/"], [class*="user-avatar"] a[href*="/developer/user/"]')
    const account=profile?.getAttribute?.('href')?.match(/\/developer\/user\/(\d+)(?:[/?#]|$)/)?.[1]
    return account?{account}:{}
  }
  // The author can change without navigation, and a delayed restoration
  // can replace the blank writer with an existing draft in the same tab.
  const newDraft=platform==='tencent'&&!verifying&&mode!=='probe'
  function checkWriter(account){
    if(!newDraft)return
    if(ambiguous)return conflict
    const here=document.location
    if(here&&(!['https://cloud.tencent.com','https://developer.cloud.tencent.com'].includes(here.origin)||
      !/^(?:\/developer)?\/article\/write-new\/?$/.test(here.pathname)||new URL(here.href).searchParams.has('draftId')))
      return {error:'腾讯云编辑页已切换稿件，已停止写入，请核对平台草稿箱'}
    if(account&&author().account!==account)return {error:'腾讯云账号已切换或无法确认，已停止写入'}
  }
  // The profile menu can hydrate later than the editor. Wait only when
  // there is an earlier account binding, and recheck the body afterwards.
  if(requireAuthor&&platform==='tencent'){
    for(let i=0;i<20&&!author().account;i++)await sleep(250)
    if(!author().account)return {error:'暂时无法核对腾讯云原账号，请稍后重试'}
    locate()
    if(ambiguous)return conflict
    if(!heading||(!cm&&!field))return {unloaded:verifying,error:'腾讯云编辑器未就绪'}
  }
  if(mode==='verify'){
    do{
      if(ambiguous)return conflict
      if(heading&&(cm||field)&&getTitle()===title&&matchesBody()&&
        (platform!=='51cto'||!requireAuthor||author().account))return {verified:true,...author()}
      await sleep(400)
      locate()
    }while(Date.now()<end)
    if(verifying){
      if(ambiguous)return conflict
      if(!heading||(!cm&&!field)||!getTitle()||!getBody())return {unloaded:true,error:'腾讯云已返回草稿编号，编辑器尚未加载完整内容，请核对草稿箱'}
      if(getTitle()!==title)return {error:'腾讯云草稿标题不一致，请核对草稿箱'}
      const actual=comparable(getBody())
      if(actual===expected)return {verified:true,...author()}
      let pos=0
      while(pos<expected.length&&expected[pos]===actual[pos])pos++
      const line=expected.slice(0,pos).split('\n').length
      return {error:'腾讯云草稿第 '+line+' 行与原稿不一致（回读 '+actual.length+' 字，预期 '+expected.length+' 字），请核对草稿箱'}
    }
    return {error:label+' 草稿中尚未核对到完整标题和正文，请核对草稿箱'}
  }
  const initialAccount=typeof requireAuthor==='string'?requireAuthor:newDraft?author().account:undefined
  const invalid=checkWriter(initialAccount)
  if(invalid)return invalid
  const inspecting=platform==='tencent'&&mode==='imageReceipt'
  if(getTitle().trim()||!inspecting&&getBody().trim())return {error:'编辑器已恢复其他稿件，已停止写入'}
  if(mode==='ready'&&heading.maxLength>0&&title.length>heading.maxLength)return {error:'标题超过'+label+'长度限制'}
  if(mode==='ready'||mode==='probe')return {ready:true,...author()}
  if(mode==='image'||inspecting){
    // Only this empty, extension-owned Markdown document is used for uploads.
    // The image picker can be hidden. Never use the MD import or cover inputs.
    const input=cm?.getInputField()||field
    const doc=input.ownerDocument
    const win=doc.defaultView
    const format=fileData.match(/^data:(image\/[\w.+-]+)(?:;[^,]*)?;base64,/i)
    if(!format)return {error:'无法识别图片格式'}
    const mime=format[1].toLowerCase()
    const ext=mime==='image/jpeg'?'jpg':mime.split('/')[1].split('+')[0]
    const filename='linkgo-'+(uploadId??Date.now())+'.'+ext
    function uploadError(){
      const alert=find('[role=alert],.tea-toast,.el-message--error,.ant-message-error')
      const reason=alert?.textContent?.trim()
      if(reason&&/上传失败|不支持.*格式|图片.*(?:过大|超出|限制)|请先登录/.test(reason))return {error:reason.slice(0,100)}
    }
    if(inspecting){
      // A delayed picker callback may have finished while the polling
      // clock was suspended. Only read an insertion for this exact file.
      const rejection=uploadError()
      if(rejection)return rejection
      const body=getBody().trim()
      if(!body)return {pending:true}
      const prefix='!['+filename+']('
      if(!uploadId||!body.startsWith(prefix))return {error:'编辑器内容已变化，未能确认当前图片，已停止写入'}
      const url=uploadedUrl(body)
      if(url)return {url}
      if(/^(?:上传中|blob:|data:image\/)[^()\n]*\)$/i.test(body.slice(prefix.length)))return {pending:true}
      return {error:'未确认当前图片的上传结果，尚未提交正文'}
    }
    const encoded=fileData.slice(format[0].length)
    let bytes
    if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded)
    else{
      const raw=atob(encoded)
      bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
    }
    const transfer=new win.DataTransfer()
    transfer.items.add(new win.File([bytes],filename,{type:mime}))
    const candidates=[...doc.querySelectorAll('input[type=file]')].filter(el=>
      !el.disabled&&!el.closest('[role=dialog],[class*="cover" i]')&&
      el.accept.toLowerCase().split(',').some(v=>['image/*',mime,'.'+ext].includes(v.trim())))
    const toolbar=candidates.filter(el=>el.closest('[class*="toolbar" i],[class*="tool-bar" i]'))
    const picker=toolbar.length===1?toolbar[0]:candidates.length===1?candidates[0]:null
    const titleField=heading
    if(cm)cm.focus()
    else input.focus()
    locate()
    const changed=checkWriter(initialAccount)
    if(changed)return changed
    if(heading!==titleField||(cm?.getInputField()||field)!==input||getTitle().trim()||getBody().trim())
      return {error:'腾讯云编辑器已变化，已停止上传'}
    // Use a single upload path. A slow upload can finish after the next image starts.
    const via=preferPaste==='drop'?'drop':picker&&!preferPaste?'picker':'paste'
    if(via==='picker'){
      picker.value=''
      picker.files=transfer.files
      // Native file selection issues input before change. Some pickers
      // consume the input and immediately remount or insert a preview.
      picker.dispatchEvent(new win.Event('input',{bubbles:true,composed:true}))
      if(picker.isConnected!==false&&picker.files?.length&&!getBody().trim()&&!getTitle().trim()&&!checkWriter(initialAccount))
        picker.dispatchEvent(new win.Event('change',{bubbles:true}))
    }else if(via==='drop'){
      const target=cm?.getScrollerElement?.()||input
      if(!win.DragEvent||!target.getBoundingClientRect)return {error:'当前编辑器不支持拖入图片'}
      const rect=target.getBoundingClientRect()
      const options={dataTransfer:transfer,bubbles:true,cancelable:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}
      target.dispatchEvent(new win.DragEvent('dragover',options))
      target.dispatchEvent(new win.DragEvent('drop',options))
    }else{
      input.dispatchEvent(new win.ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
    }
    function safeUrl(src){
      if(!src||!/^(?:https:)?\/\/[^\s<>]+$/i.test(src)||src.includes('!['))return
      try{
        const url=new URL(src,'https://cloud.tencent.com')
        if(url.protocol==='https:'&&!url.username&&!url.password)return url.href.replaceAll('(','%28').replaceAll(')','%29')
      }catch{}
    }
    function uploadedUrl(value){
      if(!value||/blob:|data:image\/|上传中|上传失败/i.test(value))return
      // A delayed callback from the previous picker must never satisfy the
      // next upload, even if it has already produced a valid signed URL.
      if([...value.matchAll(/!\[(linkgo-\d+\.\w+)\]/g)].some(m=>m[1]!==filename))return
      if(/^<img\s[^>]*>$/i.test(value)){
        const template=doc.createElement('template')
        template.innerHTML=value
        return safeUrl(template.content.querySelector('img')?.getAttribute('src'))
      }
      // Tencent may echo an insertion twice or append size / caption markup.
      // Only collapse repeats of the same object, keeping the full signed URL.
      // Some picker responses concatenate a second signed COS URL inside
      // the same Markdown destination. Keep a single complete signature
      // only if both copies refer to exactly the same object.
      const parts=value.split(/(?=!\[)/).map(part=>part.trim())
      if(!parts.every(part=>part.startsWith('![')))return
      let result
      for(const part of parts){
        const md=part.match(/^!\[(?:\\.|[^\]\\[]|\[[^\[\]]*\])*\]\(\s*(?:<([^<>\s]+)>|([^\s<>]+?))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)|=\d*x\d*))?\s*\)\s*(?:\{[^{}]*\})?$/s)
        const destination=md?.[1]||md?.[2]
        const copies=destination?.split(/(?=https:\/\/developer-private-\d+\.cos\.)/i)
        let url=safeUrl(destination)
        if(copies?.length>1){
          const urls=copies.map(safeUrl)
          if(urls.some(s=>!s||!/^https:\/\/developer-private-\d+\.cos\.[\w-]+\.myqcloud\.com\/column\/article\//i.test(s)||comparable(s)!==comparable(urls[0])))return
          url=urls.at(-1)
        }else if(destination && /https?:\/\//i.test(destination.slice(8)))return
        if(!url){
          // Fall back to Tencent's own rendered preview for decorated Markdown.
          // Bind it to this file AND the object in the current editor, never
          // an avatar, a previous upload, or an unverified link from the page.
          const previews=new Set()
          for(const img of doc.images||[]){
            if(img.alt!==filename||!img.naturalWidth)continue
            const src=safeUrl(img.src)
            if(!src||!/^https:\/\/developer-private-\d+\.cos\.[\w-]+\.myqcloud\.com\/column\/article\//i.test(src))continue
            // Reject restored text mixed in with the insertion. Only accept
            // file labels and image presentation metadata around the URL.
            if(!part.startsWith('!['+filename+'](')||!part.includes(src))continue
            const rest=part.slice(filename.length+4).replace(src,'')
            if(/^[\s()<>{}\[\]#|:=.,'"%+\d-]*$/.test(rest.replace(/width|height|align|left|right|center|px|x/gi,'')))previews.add(src)
          }
          if(previews.size===1)url=[...previews][0]
        }
        if(!url||result&&comparable(result)!==comparable(url))return
        result=url
      }
      return result
    }
    const began=Date.now()
    let previous,previousBody,replaced=false
    do{
      // Editors can remount their input when an upload starts. Never read
      // back a detached view or clear an unrelated, newly restored article.
      if(heading?.isConnected===false||input.isConnected===false||replaced){
        locate()
        if(ambiguous)return conflict
        replaced=true
        if(!heading||(!cm&&!field)){await sleep(250);continue}
        if(getTitle().trim())return {error:'编辑器已切换稿件，已停止上传'}
      }
      const body=getBody().trim()
      const url=(!replaced||body.includes(filename))&&uploadedUrl(body)
      if(url&&url===previous&&body===previousBody){
        const changed=checkWriter(initialAccount)
        if(changed)return changed
        if(getTitle().trim())return {error:'编辑器已切换稿件，已停止上传'}
        replace('')
        await sleep(200)
        if(getBody().trim())return {error:'编辑器未清空临时图片，已停止写入'}
        return {url}
      }
      previous=url
      previousBody=body
      const rejection=uploadError()
      if(rejection)return rejection
      await sleep(250)
    }while(Date.now()-began<45000)
    const last=heading&&(cm||field)?getBody().trim():''
    if(/上传中|上传失败|blob:|data:image\//i.test(last))return {retryImage:true,via,error:'图片仍是本地预览或上传占位，平台未完成转存'}
    if((last.match(/!\[/g)||[]).length>1)return {retryImage:true,error:'编辑器返回多张图片，无法确认当前图片对应的地址'}
    if(!last)return {retryImage:true,via,error:'编辑器未插入上传的图片'}
    // Report structure only. Signed COS query strings must stay out of errors.
    const count=(last.match(/https?:\/\//g)||[]).length
    const preview=[...doc.images||[]].some(img=>img.alt===filename&&img.naturalWidth)
    return {retryImage:true,error:'未确认当前图片（'+last.length+' 字，'+count+' 个地址，'+(last.includes(filename)?'文件名匹配':'未匹配文件名')+'，'+(preview?'预览已加载':'未找到预览')+'）'}
  }
  if(heading.maxLength>0 && title.length>heading.maxLength)return {error:'标题超过'+label+'长度限制'}
  nativeValue(heading,title)
  if(newDraft){
    locate()
    const changed=checkWriter(initialAccount)
    if(changed)return changed
    if(!heading||(!cm&&!field)||getTitle()!==title||getBody().trim())
      return {error:'腾讯云填写标题时稿件已变化，已停止写入，请核对平台草稿箱'}
  }
  replace(markdown)
  if(getTitle()!==title)return {error:label+' 标题栏未接收完整标题（'+getTitle().length+'/'+title.length+' 字）'}
  if(!matchesBody()){
    await sleep(300)
    if(!matchesBody())return {error:label+' 正文输入区未接收完整内容（'+getBody().length+'/'+text(markdown).length+' 字）'}
  }
  if(platform==='tencent'){
    // The native button stays disabled until the editor's debounced change handler finishes.
    heading.blur()
    await sleep(650)
    for(let i=0;i<32;i++){
      // The same button can be matched twice through a toolbar wrapper.
      const buttons=leaves([...document.querySelectorAll('button,[role=button],.header-btn')].filter(el=>
        visible(el)&&/^(存草稿|保存草稿|保存至草稿箱)$/.test(el.textContent.trim())&&
        !el.closest(':disabled,[aria-disabled=true],.disabled,[class*="is-disabled"]')&&
        getComputedStyle(el).pointerEvents!=='none'&&!el.querySelector(':disabled,[aria-disabled=true]')))
      if(buttons.length>1)return {error:'腾讯云有多个保存按钮，已停止操作，请核对平台草稿箱'}
      const [save]=buttons
      if(save){
        // A delayed restore can replace the form while the save button is disabled.
        locate()
        const changed=checkWriter(initialAccount)
        if(changed)return changed
        if(!heading||(!cm&&!field)||getTitle()!==title||!matchesBody())
          return {error:'腾讯云保存前稿件已变化，已停止操作，请核对平台草稿箱'}
        save.click()
        return {submitted:true}
      }
      await sleep(250)
    }
    return {error:'腾讯云已接收正文，存草稿按钮未启用，请核对平台草稿箱'}
  }
  return {submitted:true}
}

function findSavedLink(title){
  const status=performance.getEntriesByType('navigation')[0]?.responseStatus
  if([403,451,567].includes(status)||document.title==='请求已被拦截')return {error:'平台拒绝访问草稿箱（'+(status>=400?'HTTP '+status:'请求已被拦截')+'），尚未确认保存，请核对平台草稿箱'}
  const links=[...document.querySelectorAll('a[href]')].filter(el=>el.textContent.trim()===title)
  if(document.location.origin!=='https://blog.51cto.com'){
    const hrefs=[...new Set(links.map(a=>a.href))]
    return hrefs.length===1?{url:hrefs[0]}:{}
  }
  const addresses=new Map()
  for(const a of links){
    let url
    try{url=new URL(a.href)}catch{continue}
    if(url.origin!=='https://blog.51cto.com')continue
    const id=url.pathname.match(/^\/blogger\/draft\/([1-9]\d*)\/?$/)?.[1]||
      (/^\/blogger\/publish\/?$/.test(url.pathname)&&url.searchParams.getAll('did').length===1?url.searchParams.get('did'):null)
    if(id&&/^[1-9]\d*$/.test(id))addresses.set(id,a.href)
  }
  if(addresses.size>1)return {error:'51CTO 草稿箱有多篇同名文章，请核对平台草稿箱'}
  return addresses.size?{url:addresses.values().next().value}:{}
}

export async function openTencentCard(title){
  const sleep=ms=>new Promise(r=>setTimeout(r,ms))
  const visible=el=>el.getClientRects().length>0
  let opened=false,complete=false
  const counter=/^草稿箱\s*[（(]\s*(\d+)\s*[）)]$/
  for(let i=0;i<32;i++){
    const nodes=[...document.querySelectorAll('a,button,span,div,p,li')].filter(visible)
    const titles=nodes.filter(el=>el.textContent.trim()===title&&
      ![...el.children].some(child=>visible(child)&&child.textContent.trim()===title))
    if(titles.length>1)return {error:'腾讯云草稿箱有多篇同名文章，请核对平台草稿箱'}
    if(titles.length===1){
      const link=titles[0].closest('a[href]')
      if(link)return {url:link.href}
      titles[0].click()
      // Only called in a new empty tab created for lookup. Loading an item can
      // display a confirmation about replacing the blank editor's contents.
      for(let j=0;j<20;j++){
        await sleep(150)
        if(new URL(location.href).searchParams.has('draftId'))break
        const prompt=[...document.querySelectorAll('div,p,h3,h4,span')].find(el=>
          visible(el)&&el.children.length===0&&/^确定加载此草稿内容吗[？?]$/.test(el.textContent.trim()))
        if(!prompt)continue
        for(let box=prompt.parentElement;box&&box!==document.body;box=box.parentElement){
          const confirm=[...box.querySelectorAll('button,a,[role=button]')].find(el=>visible(el)&&el.textContent.trim()==='确定')
          if(confirm){confirm.click();return {selected:true}}
        }
      }
      return {selected:true}
    }
    const trigger=nodes.find(el=>el.children.length<4&&counter.test(el.textContent.trim()))
    if(!opened){
      if(trigger){trigger.click();opened=true}
    }else{
      // An opened drawer can still be loading or showing a network error.
      // Absence is useful only after a complete list or an explicit empty state.
      const count=trigger?Number(counter.exec(trigger.textContent.trim())[1]):undefined
      const links=nodes.filter(el=>el.tagName==='A'&&el.textContent.trim()&&/^https:\/\/(?:developer\.)?cloud\.tencent\.com\/(?:developer\/)?article\/write-new\/?\?.*\bdraftId=[\w-]+/.test(el.href))
      const ids=new Set(links.map(el=>new URL(el.href).searchParams.get('draftId')).filter(Boolean))
      complete=count>0?ids.size===count:nodes.some(el=>/^(?:暂无草稿|暂无草稿内容|草稿箱为空|还没有草稿)[。～~]?$/.test(el.textContent.trim()))
    }
    await sleep(250)
  }
  return complete?{missing:true}:{error:'腾讯云草稿列表尚未完整加载，请核对平台草稿箱'}
}

export async function communityDraft({platform,title,html,markdown,excerpt,images:embedded=[],taskId,verifyOnly,receiptId,requireDraftId,confirmedNoDraft,attempt,[ctoReceiptKey]:jobKey},report,writer,recordId){
  const site=sites[platform]
  const key='community:'+platform+':'+taskId
  let receipt=(await chrome.storage.local.get(key))[key]
  if(platform==='51cto'&&receipt?.jobKey&&receipt.jobKey!==jobKey)
    throw Error('51CTO 草稿来自其他工作台，请返回原任务核对草稿箱')
  // Keep the original workbench binding across partial uploads, the
  // pre-submit marker and readback, not just a normal save response.
  const remember=record=>chrome.storage.local.set({[key]:platform==='51cto'&&jobKey?{...record,jobKey,attempt}:record})
  const switched=site.name+'账号已切换，请切回原账号后重试'
  const fingerprint=account=>account?imageDigest(platform+':'+account):undefined
  let existing=receipt?.url&&editAddress(platform,receipt.url)
  const wrongId='腾讯云草稿编号不一致，已停止核对'
  if(platform==='tencent'&&receiptId){
    if(!/^[\w-]+$/.test(receiptId))throw Error(wrongId)
    const pinned=site.entry+'?draftId='+receiptId
    if(receipt?.url&&existing!==pinned)throw Error(wrongId)
    existing=pinned
  }
  if(platform==='tencent'&&requireDraftId&&!existing)throw Error('缺少腾讯云原草稿编号，请核对草稿箱')
  if(platform==='51cto'&&receipt?.accepted&&existing)return {url:existing}
  async function verify(url,expected){
    report(96,'重开并核对'+site.name+'草稿')
    const read=()=>withDraftTab(url,async tab=>{
      const result=await pageCall(tab,platform,markdownForm,[platform,'verify',title,expected,'',false,!!receipt?.owner])
      if(platform==='tencent'){
        const current=await chrome.tabs.get(tab.id)
        if(current.pendingUrl||editAddress(platform,current.url)!==url)throw Error(wrongId)
        if(!result.verified)throw Error('腾讯云未确认完整正文，请核对草稿箱')
        if(receipt?.owner){
          if(!result.account)throw Error('暂时无法核对腾讯云原账号，请稍后重试')
          if(receipt.owner!==await fingerprint(result.account))throw Error(switched)
        }
        return {url,...await checkExcerpt(tab,current.url,title,excerpt)}
      }
      const current=await chrome.tabs.get(tab.id)
      const id=value=>{try{return draftLink(platform,value).id}catch{return null}}
      if(!result.verified||current.pendingUrl||!id(url)||id(current.url)!==id(url))
        throw Error('51CTO 原稿编号或内容不符，请核对平台草稿箱')
      if(receipt?.owner&&receipt.owner!==await fingerprint(result.account))throw Error(switched)
      return {url,...await checkExcerpt(tab,current.url,title,excerpt)}
    })
    try{return await read()}
    catch(error){
      if(error.code!=='TENCENT_UNLOADED'&&!error.pageTimeout)throw error
      report(97,'重新加载'+site.name+'草稿并核对')
      return read()
    }
  }
  // Save only the receipt and the image mapping, never another full copy of the manuscript.
  // Queued 51CTO tasks can carry Markdown alone. A readback needs the
  // original Markdown map even if today's HTML serializer has changed.
  if(typeof markdown!=='string'||!markdown.trim())throw new Error(site.name+'未收到 Markdown 正文，请返回编辑器检查')
  const render=articlePicturePlan(site.name,{html:verifyOnly||existing?'':html??'',markdown,images:embedded})
  const applyImages=urls=>{
    const mapping=new Map(embedded.map((img,i)=>[img.marker,urls[i]]))
    return render(mapping,{verbatimMarkdown:true}).markdown.replace(/\r\n?/g,'\n')
  }
  if(receipt?.url||existing){
    if(existing&&platform==='tencent')await recordId?.(draftLink(platform,existing).id)
    // A recorded editor is evidence of an earlier submission. Missing or
    // incompatible picture mappings must never fall through to a new write.
    const urls=receipt?.urls??[]
    if(!Array.isArray(urls)||urls.length!==embedded.length||urls.some(url=>typeof url!=='string'||!url))
      throw new Error('已有草稿地址，但配图记录不完整，请核对平台草稿箱')
    if(existing)return verify(existing,applyImages(urls))
    if(!verifyOnly)throw new Error('原草稿地址无效，请先核对平台草稿箱')
  }
  async function recover(urls,allowMissing=false){
    const list=platform==='51cto'?'https://blog.51cto.com/creative-center/draft':site.entry
    const findInList=async tab=>{
      if(platform==='tencent'){
        const current=await pageCall(tab,platform,markdownForm,[platform,'probe','','','',false,!!receipt?.owner])
        if(receipt?.owner&&receipt.owner!==await fingerprint(current.account))throw new Error(switched)
      }
      for(let i=0;i<25;i++){
        const found=await pageCall(tab,platform,platform==='tencent'?openTencentCard:findSavedLink,[title])
        if(platform==='tencent'&&found.missing){
          if(allowMissing)return null
          throw Error('腾讯云草稿箱中未找到这个标题，请核对平台草稿箱')
        }
        const address=found.url&&editAddress(platform,found.url)
        if(address)return address
        if(found.selected){
          for(let j=0;j<35;j++){
            const page=await chrome.tabs.get(tab.id)
            const address=page.url&&editAddress(platform,page.url)
            if(address)return address
            await wait(250)
          }
          break
        }
        await wait(300)
      }
      throw new Error(site.name+' 草稿箱中未找到本次稿件的编辑链接，请核对平台草稿箱')
    }
    const url=platform==='51cto'&&verifyOnly&&writer?await findInList(writer):await withDraftTab(list,findInList)
    if(url===null)return null
    if(!urls||urls.length!==embedded.length)throw new Error('已找到同名编辑页，缺少本次上传图片的记录，请核对平台草稿箱')
    const confirmed=await verify(url,applyImages(urls))
    // A matching card alone is not a receipt. Only pin a recovered ID
    // after its author, title and complete body have been checked.
    if(platform==='tencent')await recordId?.(draftLink(platform,url).id)
    const accepted=platform==='51cto'&&jobKey&&receipt?.owner&&urls.length&&!confirmed.excerptMismatch
    await remember({url,urls,owner:receipt?.owner,...(accepted?{accepted:true}:{})}).catch(()=>{})
    return confirmed
  }
  if(verifyOnly)return recover(receipt?.urls??(embedded.length?null:[]))
  if(platform==='tencent'&&receipt?.writing){
    report(34,'重新查找腾讯云原稿')
    const found=await recover(receipt.urls,confirmedNoDraft===true)
    if(found)return found
  }
  let failedImage=-1,stalledImage=-1
  let writing=false
  // A replacement page may only continue the batch this worker recorded.
  // Losing the record must not silently reset the author or start at image 1.
  let checkpoint
  const resumeReceipt=async()=>{
    const current=(await chrome.storage.local.get(key))[key]
    const sameList=field=>Array.isArray(current?.[field])&&current[field].length===checkpoint[field].length&&
      checkpoint[field].every((value,i)=>value===current[field][i])
    if(current?.url||current?.urls||current?.writing||checkpoint&&
      (current?.startedAt!==checkpoint.startedAt||current?.owner!==checkpoint.owner||!sameList('pendingUrls')||!sameList('digests')))
      throw Error('腾讯云图片续传记录已变化，已停止自动重试，请核对草稿箱')
    return current
  }
  const work=async (tab,preferPaste=false,resuming=false,closeBeforeRetry,transfers)=>{
    report(34,'打开'+site.name+'写作页')
    const checkEditor=()=>platform==='51cto'?pageCall(tab,platform,saveCtoDraft,['ready',title]):
      pageCall(tab,platform,markdownForm,[platform,'ready',title,'','',false,!!receipt?.owner])
    const ready=await checkEditor()
    // A user-supplied 51CTO editor (after a site challenge) isn't ours to
    // close. Only the ordinary private upload tab can be replaced.
    const transfer=transfers?transfers(ready.account,embedded.length,report,async next=>{
      tab=next
      return (await checkEditor()).account
    }):(_i,send)=>send()
    const owner=await fingerprint(ready.account)
    if(receipt?.owner&&receipt.owner!==owner)throw new Error(switched)
    if(owner&&!receipt?.owner){
      // Media uploaded before the account was known cannot be attributed
      // to the newly detected author.
      receipt={owner}
      await remember(receipt)
    }
    const age=Date.now()-receipt?.startedAt
    const fresh=receipt?.digests&&age>=0&&age<30*60*1000
    // If the editor exposes no account, only continue within this active
    // Tencent upload attempt. A later manual retry may be a different user.
    const resume=fresh&&(owner||resuming)
    const urls=[],digests=[]
    const resolved=new Map()
    const usedObjects=new Map(),reserved=new Set()
    const claimObject=(url,digest)=>{
      const object=imageObject(url,platform)
      if(usedObjects.has(object)&&usedObjects.get(object)!==digest)return false
      usedObjects.set(object,digest)
      return true
    }
    const prior=resume&&(receipt.pendingUrls||receipt.urls)
    if(Array.isArray(prior)&&Array.isArray(receipt.digests)&&owner===receipt.owner){
      if(platform==='tencent'&&receipt.pendingUrls)checkpoint=receipt
      const previous=new Map()
      for(const [i,link] of prior.entries()){
        const digest=receipt.digests[i]
        if(!digest||!reusableImage(link,platform))continue
        const object=imageObject(link,platform)
        if(platform==='51cto')reserved.add(object)
        // A legacy cache may have recorded two distinct files under one
        // address. Neither file can safely claim that object now.
        if(previous.has(object)&&previous.get(object)!==digest){
          resolved.delete(previous.get(object))
          previous.set(object,null)
          continue
        }
        previous.set(object,digest)
        resolved.set(digest,link)
      }
    }
    const startedAt=resume?receipt.startedAt:Date.now()
    for(const [i,image] of embedded.entries()){
      const position=(i+1)+'/'+embedded.length
      const percent=40+Math.floor(40*i/embedded.length)
      try{
        const data=await imageData(image.source,platform==='tencent'?{portable:true,maxBytes:3*1024*1024}:{})
        // A marker is randomly generated for each attempt. A shifted image
        // order, changed source or expired Tencent URL must not reuse a slot.
        const digest=await imageDigest(data)
        digests.push(digest)
        const cached=resolved.get(digest)
        if(reusableImage(cached,platform)&&claimObject(cached,digest)){
          report(percent,'复用已上传图片 '+position)
          urls.push(cached)
          continue
        }
        report(percent,'上传图片 '+position)
        const uploaded=platform==='51cto'?await transfer(i,()=>pageCall(tab,platform,uploadCto,[data,i,[...reserved],ready.account||null])):
          await uploadTencentImage(tab,data,preferPaste,ready.account,closeBeforeRetry)
        if(uploaded.stalled&&!uploaded.url){
          // Only resume a batch with confirmed progress. A second worker
          // timeout at the same position must not start a third transfer.
          const error=Error('写作页未响应，尚未提交正文，请重试此平台')
          if(i>0&&i>stalledImage)error.code='TENCENT_IMAGE_TIMEOUT'
          stalledImage=i
          throw error
        }
        if(platform==='51cto'&&owner&&(await checkEditor()).account!==ready.account)throw Error(switched)
        if(platform==='51cto'&&!reusableImage(uploaded.url,platform))throw Error('图片地址无效或已过期，请重试此平台')
        if(platform==='tencent'&&!reusableImage(uploaded.url))
          throw Object.assign(Error('未取得有效的图片链接'),{code:'TENCENT_IMAGE_TIMEOUT'})
        if(!claimObject(uploaded.url,digest)){
          if(platform==='51cto')throw Error('图片地址重复，尚未提交正文')
          throw Object.assign(Error('图片地址与其他图片重复，未写入正文'),{code:'TENCENT_IMAGE_TIMEOUT'})
        }
        if(platform==='51cto')reserved.add(imageObject(uploaded.url,platform))
        resolved.set(digest,uploaded.url)
        urls.push(uploaded.url)
        if(owner||platform==='tencent'){
          checkpoint={pendingUrls:[...urls],digests:[...digests],startedAt,owner}
          await remember(checkpoint)
        }
        if(uploaded.stalled)return {resumeAt:i+1}
      }catch(error){
        if(platform==='51cto')throw Object.assign(new Error('51CTO 第 '+(i+1)+'/'+embedded.length+' 张图片上传失败：'+(error.message.includes('未收到编辑器回执')?'图片服务未响应，尚未提交正文':error.message)),{code:error.code})
        failedImage=i
        throw Object.assign(new Error('腾讯云第 '+(i+1)+'/'+embedded.length+' 张图片上传失败：'+error.message),{code:error.code,via:error.via})
      }
    }
    if(owner&&(await checkEditor()).account!==ready.account)throw new Error(switched)
    // A later occurrence may already have refreshed the same photo.
    for(const [i,digest] of digests.entries())urls[i]=resolved.get(digest)
    if(platform==='tencent'){
      const stale=urls.findIndex(url=>!reusableImage(url))
      if(stale>=0){
        failedImage=stale
        throw Object.assign(Error('腾讯云第 '+(stale+1)+'/'+urls.length+' 张图片链接已过期，请重试此平台'),{code:'TENCENT_IMAGE_TIMEOUT'})
      }
    }
    if(platform==='51cto'){
      const stale=urls.findIndex(url=>!reusableImage(url,platform))
      if(stale>=0)throw Error('51CTO 第 '+(stale+1)+'/'+urls.length+' 张图片链接已过期，尚未提交正文，请重试此平台')
    }
    // A readback needs the exact spelling sent to the platform (including
    // historical, unescaped mappings). Keep raw URLs for upload reuse only.
    const inserted=urls.map(markdownImageAddress)
    const pending=inserted.some((url,i)=>url!==urls[i])?{pendingUrls:urls}:{}
    const body=applyImages(inserted)
    if(platform==='tencent')
      await pageDeadline(prepareExcerpt(tab,site.entry,title,excerpt),8000,'腾讯云简介栏未响应，尚未提交正文，请稍后重试')
    await remember({urls:inserted,...pending,digests,startedAt,owner,...(platform==='tencent'?{writing:true}:{})})
    if(platform==='51cto'){
      report(85,'提交 51CTO 草稿')
      let saved
      try{saved=await pageCall(tab,platform,saveCtoDraft,['save',title,body,excerpt||'',ready.account||null])}
      catch(error){
        // A dropped response is not a failed save. Check the draft once,
        // only with an author and this task's uploaded image addresses.
        if(error.code!=='CTO_LOST_SAVE'||!owner||!inserted.length)throw error
        report(92,'51CTO 保存回执中断，正在核对原稿和配图')
        try{return await recover(inserted)}
        catch(check){
          throw Error('51CTO 未确认保存，请核对平台草稿箱。'+check.message)
        }
      }
      if(!saved.url || !editAddress(platform,saved.url))throw new Error('未收到 51CTO 草稿编号，请核对平台草稿箱')
      // The job runner also persists the final receipt. Once the platform
      // accepted the draft, a failed image-map cache must not cause a resend.
      await remember({url:saved.url,urls:inserted,accepted:true,owner}).catch(()=>{})
      return {url:saved.url}
    }
    report(83,'写入'+site.name+'编辑器')
    writing=true
    let interrupted=false
    try{
      await pageCall(tab,platform,markdownForm,[platform,'write',title,body,'',false,ready.account||false])
    }catch(error){
      if(error.code!=='TENCENT_WRITE_INTERRUPTED')throw error
      interrupted=true
      // A navigation can end the script immediately after the click. Search
      // the original writer for its issued ID without injecting a second time.
      report(88,'腾讯云写入回执中断，正在核对原稿')
    }
    report(90,'等待'+site.name+'保存草稿')
    let url,fromCard=false
    for(let i=0;i<65&&!url;i++){
      await wait(500)
      const page=await chrome.tabs.get(tab.id).catch(()=>null)
      if(!page)return recover(inserted)
      if(page.pendingUrl)continue
      url=page.url&&editAddress(platform,page.url)
      if(!url && i%6===5){
        const found=await pageCall(tab,platform,findSavedLink,[title])
        url=found.url&&editAddress(platform,found.url)
        fromCard=!!url
      }
    }
    if(!url)return recover(inserted)
    // The editor itself can return its ID immediately, but a link found
    // by title could still be an older, unrelated draft.
    const checked=fromCard||interrupted?await verify(url,body):undefined
    await recordId?.(draftLink(platform,url).id)
    // The complete image mapping and author were persisted before writing.
    // If the final cache write fails, the job ID still identifies this page.
    try{await chrome.storage.local.set({[key]:{url,urls:inserted,owner}})}
    catch{if(!recordId)throw Error('腾讯云草稿回执未保存，请核对草稿箱')}
    return checked??verify(url,body)
  }
  if(platform==='51cto')return writer?work(writer):withUploadTab(site.entry,(tab,transfers)=>work(tab,false,false,null,transfers))
  let previousFailure=-1,method=false
  const tried=new Set()
  for(let attempt=0;;attempt++){
    try{
      const result=await withDraftTab(site.entry,(tab,_reveal,_retain,close)=>work(tab,method,attempt>0,close))
      if(!result?.resumeAt)return result
      // A completed upload was recovered from a stalled page. Resume on a
      // blank page and revalidate the account, digests and link expiry.
      receipt=await resumeReceipt()
      if(attempt>=2*embedded.length)throw Error('腾讯云写作页多次未响应，尚未提交正文，请重试此平台')
      report(40+Math.floor(40*result.resumeAt/embedded.length),'已核对图片 '+result.resumeAt+'/'+embedded.length+'，正在恢复写作页')
    }
    catch(error){
      if(writing){
        if(!/核对.*草稿箱/.test(error.message))throw Error('腾讯云未确认保存，请核对平台草稿箱。'+error.message)
        throw error
      }
      // Each path runs in a fresh blank editor. Keep the path that worked
      // for subsequent images, never overlap two uploads in one document.
      if(platform!=='tencent'||error.code!=='TENCENT_IMAGE_TIMEOUT'||failedImage<previousFailure)throw error
      if(failedImage>previousFailure)tried.clear()
      tried.add(method==='drop'?'drop':method?'paste':'picker')
      if(error.via)tried.add(error.via)
      if(attempt>=2*embedded.length)throw error
      if(!tried.has('paste'))method=true
      else if(!tried.has('picker'))method=false
      else if(!tried.has('drop')&&error.via)method='drop'
      else throw error
      receipt=await resumeReceipt()
      previousFailure=failedImage
      report(40+Math.floor(40*failedImage/embedded.length),'恢复上传图片 '+(failedImage+1)+'/'+embedded.length)
    }
  }
}
