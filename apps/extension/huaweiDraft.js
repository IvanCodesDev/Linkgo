import {editTab,pageDeadline,withUploadTab} from './draftTabs.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {articleImageBatch,imageDigest,mediaLinkReady,uploadCache,verifyDraftAccount} from './uploadCache.js'
import {draftLink} from './draftLinks.mjs'

const site='https://huaweicloud.atomgit.com'
const writer=site+'/creator/post?type=article'
const login='请登录华为云 AtomGit 社区后继续分发'
const uncertain='华为云未确认保存完整草稿，请先核对平台草稿箱'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// Executed in the native writer. Use the form's upload and draft controls so
// authentication, image storage and rendering stay within the author's session.
export async function huaweiEditor(action,payload) {
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const isWriter=()=>{
    const types=new URLSearchParams(location.search).getAll('type')
    return location.origin==='https://huaweicloud.atomgit.com'&&location.pathname==='/creator/post'&&
      types.length===1&&types[0]==='article'
  }
  const draftId=()=>{
    const ids=new URLSearchParams(location.search).getAll('id')
    if(ids.length&&!(ids.length===1&&/^[1-9]\d*$/.test(ids[0])))throw Error('华为云草稿编号不明确')
    return ids[0]
  }
  const active=node=>!node.closest?.('[hidden],[inert],[aria-hidden=true],dialog,[role=dialog]')&&
    (!node.getClientRects||node.getClientRects().length&&getComputedStyle(node).visibility==='visible')
  const single=(key,eligible=active)=>{
    const matches=Array.from(document.querySelectorAll(key)).filter(eligible)
    if(matches.length>1)throw Error('华为云存在多个写作控件，已停止操作')
    return matches[0]
  }
  const enabled=node=>node&&!node.disabled&&!node.matches?.(':disabled')&&!node.closest?.('[aria-disabled=true]')
  const writable=node=>enabled(node)&&!node.readOnly&&node.getAttribute?.('aria-readonly')!=='true'&&
    node.getAttribute?.('contenteditable')!=='false'
  const account=()=>{
    const users=new Set(Array.from(document.querySelectorAll('header .user-dropdown[data-user-id]')).filter(active)
      .map(node=>node.getAttribute('data-user-id')).filter(id=>/^[\w-]{1,100}$/.test(id||'')&&
        !/^(?:0+|guest|null|undefined|anonymous)$/i.test(id)))
    if(users.size>1)throw Error('华为云写作页显示多个账号，请核对当前账号')
    return [...users][0]
  }
  const owner=payload?.account
  const checkOwner=()=>{
    if(owner&&owner!==account())throw Error('华为云写作账号已变化，请切回原账号后重试')
  }
  const coverPreview=()=>single('.cover-preview img',node=>!node.closest?.('[hidden],[inert],[aria-hidden=true]'))
  const coverUrl=()=>coverPreview()?.src||''
  const safeButton=(node,coverAction=false)=>{
    const labels=[node.textContent,node.getAttribute?.('aria-label'),node.title,node.getAttribute?.('data-action')].join(' ')
    return !node.hasAttribute?.('formaction')&&!node.hasAttribute?.('formtarget')&&!(node.form&&node.type==='submit')&&
      !/发布|提交审核|publish|(?:移除|删除)(?:文章|草稿)|delete[-_]?draft/i.test(labels)&&
      (coverAction||!/删除|移除|delete|remove/i.test(labels))
  }
  const button=()=>{
    const result=single('.editor-actions button',b=>b.textContent.trim()==='存草稿'&&active(b))
    if(result&&!safeButton(result))throw Error('华为云存草稿按钮用途不明确，已停止操作')
    return result
  }
  const content=()=>single('.md-editor .cm-content')
  const editor=()=>{
    const node=content()
    return node?.cmTile?.root?.view||node?.cmView?.rootView?.view||node?.cmView?.view
  }
  const title=()=>single('input.title-input')
  const summary=()=>single('.editor-card textarea[maxlength="200"]')
  const normalized=text=>text.replace(/\r\n?/g,'\n')
  async function wait(check,timeout,message) {
    const end=Date.now()+timeout
    for(;;){
      const result=await check()
      if (result) return result
      // A background tab can wake up after the deadline. Always inspect
      // the last state before timing out, without resubmitting the action.
      if(Date.now()>=end)throw new Error(message)
      await sleep(120)
    }
  }
  const remounted=Symbol('untouched writer remounted')
  let submitted=false,handedOff=false
  try {
    if (!isWriter()) throw new Error('华为云写作页未就绪')
    if (action==='verify') {
      if (draftId()!==payload.id) throw new Error('草稿编号不匹配')
      // The summary can hydrate after the Markdown. Never lose a confirmed
      // draft link just because its optional summary differs.
      let stableSince,lastBody,lastCover,lastOwner,matched
      const compact=value=>value.trim().replace(/\s+/g,' ')
      return await wait(async()=>{
        if(!isWriter()||draftId()!==payload.id)throw new Error('草稿编号不匹配')
        const current=account()
        if(owner&&current&&current!==owner)throw Error('华为云写作账号已变化')
        if(owner&&!current){stableSince=undefined;return}
        if(current!==lastOwner){lastOwner=current;stableSince=undefined}
        const body=normalized(editor()?.state.doc.toString()||''),cover=coverUrl()
        if(!button()||title()?.value!==payload.title||!body){
          stableSince=undefined
          return
        }
        if(payload.bodyDigest){
          if(lastBody!==body||lastCover!==cover){
            const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([payload.title,body,cover])))
            if(!isWriter()||draftId()!==payload.id)throw new Error('草稿编号不匹配')
            if(title()?.value!==payload.title||normalized(editor()?.state.doc.toString()||'')!==body||
              coverUrl()!==cover||account()!==current){stableSince=undefined;return}
            lastBody=body
            lastCover=cover
            matched=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')===payload.bodyDigest
          }
        }else matched=cover===payload.cover&&body===payload.markdown
        if(!matched){stableSince=undefined;return}
        // A restored form can briefly contain the last local edit before
        // the server copy arrives. Require more than one rendered state.
        stableSince??=Date.now()
        if(Date.now()-stableSince<900)return
        const field=summary()
        const proof={verified:true,...(current?{account:current}:{})}
        if(!payload.excerpt||field&&compact(field.value)===compact(payload.excerpt))return proof
        if(Date.now()-stableSince>=1200)return {...proof,excerptMismatch:true}
      },30000,'未能确认已保存的标题、正文或封面')
    }
    if (draftId()) throw new Error('当前写作页已有草稿编号，已停止写入')
    // The first blank form can be a shell. Let the real writer and account
    // finish mounting before binding this task or handing over a file.
    let initialForm,mountedSince,seenUser
    await wait(()=>{
      if(!isWriter()||draftId())throw Error('华为云写作页已变化，已停止填写')
      if(!button()||!writable(title())||!writable(summary())||!writable(content())||!editor()){
        initialForm=undefined
        return
      }
      if(action!=='ready')return true
      if(title().value||summary().value||editor().state.doc.length)throw Error('当前写作页已有稿件内容，已停止填写')
      if(coverUrl())throw Error('当前写作页已有封面，已停止填写')
      const user=account()
      if(seenUser&&!user){initialForm=undefined;return}
      if(seenUser&&seenUser!==user)throw Error('华为云写作账号已变化，请切回原账号后重试')
      seenUser=user
      const current=[title(),summary(),content(),editor(),user]
      if(!initialForm||current.some((node,i)=>node!==initialForm[i])){
        initialForm=current
        mountedSince=Date.now()
      }
      return Date.now()-mountedSince>=900
    },30000,'华为云写作页未就绪')
    const heading=title(),excerpt=summary(),target=content(),view=editor()
    function checkForm(){
      checkOwner()
      if(!isWriter()||draftId())throw Error('华为云写作页已变化，已停止填写')
      if(heading!==title()||excerpt!==summary()||target!==content()||view!==editor()){
        // A late mount can replace the blank shell while the picker loads.
        // Never send the file twice, even if the new form also looks empty.
        if(action==='image'&&owner&&!handedOff&&!heading.value&&!excerpt.value&&!view.state.doc.length&&
          !title()?.value&&!summary()?.value&&!editor()?.state.doc.length&&!coverUrl())throw remounted
        throw Error('华为云写作页已变化，已停止填写')
      }
      if(!writable(heading)||!writable(excerpt)||!writable(target)||!button())
        throw Error('华为云写作页已变化，已停止填写')
    }
    checkForm()
    if (title().value || editor().state.doc.length || summary().value) throw new Error('当前写作页已有稿件内容，已停止填写')
    if ((action==='ready'||action==='image')&&coverUrl())throw new Error('当前写作页已有封面，已停止填写')
    if (action==='ready') {
      const user=account()
      return {ready:true,...(user?{account:user}:{})}
    }
    if (action==='image') {
      const format=/^data:(image\/(?:png|jpeg|gif));base64,/i.exec(payload.data)
      if(!format||payload.data.length===format[0].length)throw new Error('图片为空或格式不支持')
      const raw=atob(payload.data.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const blob=new Blob([bytes],{type:format[1]})
      const files=new DataTransfer()
      const filename=payload.marker+'.'+(blob.type==='image/jpeg'?'jpg':blob.type.split('/')[1])
      files.items.add(new File([blob],filename,{type:blob.type}))
      const hosted=value=>{
        if(!/^https:\/\/[^\s<>"'\\]+$/i.test(value)||value.includes('!['))return false
        try{
          const url=new URL(value)
          return !url.username&&!url.password&&url.pathname!=='/'&&
            !(url.origin===location.origin&&url.pathname===location.pathname)
        }catch{return false}
      }
      function cherryUpload(body){
        // The fallback must only ever remove its own single upload token.
        // Cherry may add dimensions and alignment after the file name, or
        // escape parentheses in an unbracketed Markdown image destination.
        const md=body.match(/^!\[([^\]\n]*)\]\([ \t]*(?:<([^\s<>]+)>|([^\s<>]+?))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\)$/)
        if(!md)return
        const [alt,...hints]=md[1].split('#')
        if(alt!==filename&&alt!==payload.marker&&!/^(?:image|图片)?(?:\.(?:png|jpe?g|gif))?$/i.test(alt))return
        if(hints.length>6||hints.some(hint=>!/^(?:\d+(?:px|%)?|auto|center|left|right|shadow|border)$/i.test(hint)))return
        const address=(md[2]||md[3]).replace(/\\([()])/g,'$1')
        const url=address.startsWith('//')?'https:'+address:address.startsWith('/')?location.origin+address:address
        if(hosted(url))return url
      }
      function checkPage(){
        checkForm()
        if(heading.value!==''||excerpt.value!=='')
          throw new Error('华为云写作页的'+(heading.value?'标题':'摘要')+'已变化，已停止上传')
        const note=document.querySelector('.editor-card .notice.error-text,.el-message--error,.ant-message-error')?.textContent?.trim()
        if(note&&/上传失败|格式不支持|图片过大|大小超出|超过.*MB|请先登录/i.test(note))
          throw new Error('华为云上传提示：'+note.slice(0,100))
      }
      const formats=['*/*','image/*',blob.type,'.'+filename.split('.').at(-1)]
      if(blob.type==='image/jpeg')formats.push('image/jpg','.jpeg')
      // The input itself is normally hidden behind the upload button.
      // Ignore inactive forms, but never choose between two live inputs.
      const picker=()=>single('.upload-btn input[type=file]',el=>enabled(el)&&
        !el.parentElement?.closest('[hidden],[inert],[aria-hidden=true]')&&
        (!el.accept||el.accept.split(',').some(v=>formats.includes(v.trim().toLowerCase()))))
      function checkBlank(){
        checkPage()
        if(editor().state.doc.length||coverUrl())throw new Error('华为云写作页已有内容，已停止上传')
      }
      function loadedCover(preview){
        return preview&&preview.complete!==false&&preview.naturalWidth!==0&&preview.naturalHeight!==0&&
          !(preview.naturalWidth===1&&preview.naturalHeight===1)
      }
      async function clearTemporaryCover(image){
        checkPage()
        const remove=single('.cover-remove')
        const preview=coverPreview()
        if(preview?.src!==image||!loadedCover(preview)||view.state.doc.length)
          throw new Error('华为云封面已变化，已停止上传')
        if(!enabled(remove)||!safeButton(remove,true))throw Error('无法确认临时封面移除入口，已停止上传')
        remove.click()
        await wait(()=>!coverUrl(),3000,'无法清除临时封面')
        checkBlank()
      }
      // Prefer a compatible native upload before touching the empty document.
      // Cherry can leave a permanent preview in the buffer, at which point
      // switching to the picker would require discarding unverified content.
      checkBlank()
      const canPaste=!payload.cover&&typeof ClipboardEvent==='function'
      if(canPaste&&!picker()){
        // A slow initial mount can take several seconds. Once this writer
        // has successfully handled a paste it needs only a short remount
        // window. Still prefer the picker if it becomes available.
        const deadline=Date.now()+(payload.usedPaste?1500:5500)
        while(!picker()&&Date.now()<deadline){
          await sleep(120)
          checkBlank()
        }
        checkBlank()
      }
      if(canPaste&&!picker()){
        view.focus?.()
        checkBlank()
        if(editor()!==view||content()!==target)throw new Error('华为云写作页已变化，已停止上传')
        const event=new ClipboardEvent('paste',{clipboardData:files,bubbles:true,cancelable:true})
        handedOff=true
        target.dispatchEvent(event)
        const start=Date.now()
        let previous,previousCover
        for(;;){
          checkPage()
          const body=view.state.doc.toString().trim()
          const url=cherryUpload(body)
          // Some writers mirror the first pasted image to the cover. Clear
          // only a loaded mirror of this exact file, never an unrelated URL.
          const preview=coverPreview(),cover=preview?.src||''
          const name=body.match(/^!\[([^#\]]+)/)?.[1]
          const owned=name===filename||name===payload.marker
          if(cover&&hosted(cover)&&url&&(cover!==url||!owned))
            throw Error('华为云封面与本次图片不符，已停止上传')
          const mirrored=cover&&owned&&cover===url&&loadedCover(preview)
          if(url&&previous===body&&previousCover===cover&&(!cover||mirrored)){
            view.dispatch({changes:{from:0,to:view.state.doc.length,insert:''}})
            await sleep(250)
            checkPage()
            if(editor()!==view||view.state.doc.length)throw new Error('华为云编辑器未清空临时图片')
            if(coverUrl()){
              if(!mirrored)throw Error('华为云封面已变化，已停止上传')
              await clearTemporaryCover(url)
            }
            return {image:url,...(payload.trackMethod?{usedPaste:true}:{})}
          }
          previous=body
          previousCover=cover
          if(Date.now()-start>=45000||!body&&!event.defaultPrevented&&Date.now()-start>=1200)break
          await sleep(200)
        }
        checkPage()
        if(editor().state.doc.length)throw new Error('华为云未将正文图片转为可用链接，已停止写入')
      }
      // Reacquire the input for each file. The control may remount after
      // clearing a temporary preview, and its accepted formats can vary.
      const input=await wait(()=>{checkBlank();return picker()},6500,'未找到华为云原生图片上传入口')
      checkBlank()
      if(picker()!==input)throw Error('华为云图片上传入口已变化')
      handedOff=true
      input.value=''
      input.files=files.files
      input.dispatchEvent(new Event('change',{bubbles:true}))
      let previous
      const image=await wait(()=>{
        checkPage()
        if(editor().state.doc.length)throw new Error('华为云写作页已有内容，已停止上传')
        const preview=coverPreview()
        const current=preview?.src||''
        if(hosted(current)&&current===previous&&loadedCover(preview))return current
        previous=current
      },45000,'华为云未返回可用的图片链接')
      if(!payload.cover)await clearTemporaryCover(image)
      return {image}
    }
    if (action!=='save') throw new Error('不支持的华为云编辑操作')
    if (coverUrl()!==payload.cover) throw new Error('华为云封面尚未就绪')
    const preview=()=>single('.cherry-previewer',node=>!node.closest?.('[hidden],[inert],[aria-hidden=true]'))?.innerHTML.trim()
    const initial=preview()
    function unchanged(expectedTitle,expectedSummary,body){
      checkForm()
      if(coverUrl()!==payload.cover||heading.value!==expectedTitle||excerpt.value!==expectedSummary||view.state.doc.toString()!==body)
        throw new Error('华为云写作页或稿件已变化，已停止保存，请核对草稿箱')
    }
    function fill(control,value){
      control.value=value
      control.dispatchEvent(new Event('input',{bubbles:true}))
    }
    unchanged('','','')
    fill(title(),payload.title)
    unchanged(payload.title,'','')
    fill(summary(),payload.excerpt)
    unchanged(payload.title,payload.excerpt,'')
    view.dispatch({changes:{from:0,to:0,insert:payload.markdown}})
    if (view.state.doc.toString()!==payload.markdown) throw new Error('华为云编辑器未完整写入正文')
    // Cherry sends Markdown and the rendered HTML to its parent together.
    // An old image preview can survive a cleared buffer for several frames.
    // Do not submit that stale preview, or a draft changed during rendering.
    let rendered,readySince
    const save=await wait(()=>{
      unchanged(payload.title,payload.excerpt,payload.markdown)
      const current=preview()
      if(!current||current===initial){readySince=undefined;return}
      if(current!==rendered||readySince===undefined){rendered=current;readySince=Date.now()}
      if(Date.now()-readySince<700)return
      const action=button()
      if(enabled(action))return action
    },15000,'华为云正文预览或草稿保存入口未就绪')
    unchanged(payload.title,payload.excerpt,payload.markdown)
    if(save!==button()||!enabled(save)||preview()!==rendered)
      throw new Error('华为云草稿保存入口或预览已变化，已停止保存')
    submitted=true
    save.click()
    const id=await wait(()=>{
      if(!isWriter())throw Error('保存后页面不匹配')
      checkOwner()
      const error=document.querySelector('.editor-card .notice.error-text')?.textContent.trim()
      if (error) throw new Error('华为云保存提示：'+error.slice(0,120))
      return draftId()
    },25000,'华为云没有返回草稿编号')
    return {id}
  } catch (error) {
    if(error===remounted)return {remounted:true}
    return {error:(submitted?'华为云未确认保存，请核对平台草稿箱。':'')+error.message}
  }
}

export async function huaweiDraft(message,report,checkpoint) {
  const title=message.title.trim(),excerpt=(message.excerpt||'').trim()
  if (!title || title.length>60) throw new Error('华为云标题需为 1 至 60 个字符')
  if (excerpt.length>200) throw new Error('华为云摘要不能超过 200 个字符')
  const {receiptId,verifyOnly,bodyDigest}=message
  if((verifyOnly||message.requireDraftId||receiptId)&&(!verifyOnly||!/^[1-9]\d*$/.test(receiptId)||!/^[a-f0-9]{64}$/.test(bodyDigest)))
    throw Error('华为云缺少原稿校验记录，请核对草稿箱')
  let markdown=(message.markdown||'').replace(/\r\n?/g,'\n')
  if(!verifyOnly&&!markdown.trim())throw Error('华为云正文为空')
  const files=verifyOnly?[]:message.images??[]
  if(!verifyOnly&&message.cover&&Array.isArray(files)&&!files.some(file=>file?.marker===message.cover))
    throw Error('华为云未收到封面图片')
  const render=verifyOnly?null:articlePicturePlan('华为云',{html:message.html??'',markdown,images:files,cover:message.cover})
  const images=[...files].sort((a,b)=>Number(a.marker===message.cover)-Number(b.marker===message.cover))
  const entry=verifyOnly?writer+'&id='+receiptId:writer
  return withUploadTab(entry,async(tab,transfers)=>{
    let account,cache
    function receipt(address){
      try{return draftLink('huawei',address)}catch{return null}
    }
    async function loaded(expected) {
      for (let i=0;i<120;i++) {
        await pause(250)
        const page=await chrome.tabs.get(tab.id)
        if (page.pendingUrl || page.url==='about:blank' || (!page.url && page.status!=='complete')) continue
        if (!page.url || new URL(page.url).pathname==='/login') throw new Error(login)
        if (page.url.split('#')[0]===expected||expected!==writer&&receipt(page.url)?.url===expected) return
      }
      throw new Error('华为云写作页未就绪')
    }
    async function run(action,payload=null,allowRemount=true) {
      const timeout={ready:39000,image:96000,save:78000,verify:42000}[action]
      const args=[action,account?{...payload,account}:payload]
      const frames=await pageDeadline(chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:huaweiEditor,args}),
        timeout,action==='save'?uncertain:'华为云写作页响应超时')
        .catch(error=>{
          if(action==='save')return null
          throw error?.pageTimeout?error:new Error('华为云写作页连接中断')
        })
      const result=frames?.[0]?.result
      if(action==='image'&&result?.remounted){
        if(!account||!allowRemount)throw Error('华为云写作页已变化，已停止上传')
        await loaded(writer)
        const ready=await run('ready')
        if(!ready.ready||ready.account!==account)throw Error('华为云写作账号已变化，已停止上传')
        return run('image',payload,false)
      }
      if(result?.error)throw new Error(result.error)
      if(result)return result
      if(action!=='save')throw new Error('华为云编辑器未响应')
      // A full navigation destroys the injected function before it can
      // report the ID. Read only the committed URL of this tab. Never
      // repeat the click. The canonical page must also pass the digest.
      for(let i=0;i<12;i++){
        await pause(250)
        const page=await chrome.tabs.get(tab.id).catch(()=>null)
        if(!page)break
        if(page.pendingUrl||page.url==='about:blank')continue
        const link=receipt(page.url)
        if(link)return {id:link.id}
        if(page.url?.split('#')[0]!==writer)break
      }
      throw new Error(uncertain)
    }
    async function verify(id,digest){
      const url=writer+'&id='+id
      report(96,'重开并核对华为云草稿')
      try {
        if(!verifyOnly){
          await editTab(()=>chrome.tabs.update(tab.id,{url:'about:blank'}))
          await editTab(()=>chrome.tabs.update(tab.id,{url}))
        }
        await loaded(url)
        const check=await run('verify',{title,id,bodyDigest:digest,excerpt})
        if(!check.verified)throw new Error(uncertain)
        await verifyDraftAccount('huawei',message.taskId,()=>check.account)
        return {url,...(message.cover?{coverPlacement:'native'}:{}),...(check.excerptMismatch?{excerptMismatch:true}:{})}
      } catch(error) {
        if(error.message===login)throw error
        throw new Error(uncertain+'（草稿编号 '+id+'）')
      }
    }
    if(verifyOnly)return verify(receiptId,bodyDigest)
    report(34,'检查华为云写作会话')
    await loaded(writer)
    try {
      const ready=await run('ready')
      if(!ready.ready)throw Error('华为云写作页未就绪')
      account=ready.account
      cache=await uploadCache('huawei',message.taskId,account,false,{deferWrites:true})
    } catch(error) {
      const page=await chrome.tabs.get(tab.id)
      if (!page.url || new URL(page.url).pathname==='/login') throw new Error(login)
      throw error
    }
    // Apply the selected cover last. Repeated body images share one confirmed
    // upload, but a matching cover still needs the native cover control.
    const uploaded=articleImageBatch('华为云',images.length)
    const links=new Map()
    let cover='',usedPaste=false
    const transfer=transfers(account,images.length,report,async next=>{
      tab=next
      usedPaste=false
      await loaded(writer)
      const ready=await run('ready')
      return ready.ready&&ready.account
    })
    for (const [i,{marker,source}] of images.entries()) {
      report(40+Math.floor(45*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      try{
        const isCover=marker===message.cover
        const data=await imageData(source,{portable:true,maxBytes:5*1024*1024-1})
        const digest=await imageDigest(data)
        let image=!isCover&&uploaded.get(digest)?.url
        if(!image){
          const send=async()=>{
            const result=await transfer(i,()=>run('image',{marker,data,cover:isCover,usedPaste,trackMethod:true}))
            usedPaste=!!result.usedPaste
            return {url:result.image}
          }
          // Body URLs survive an interruption. The native picker state
          // is specific to this tab, even when the cover matches a photo.
          const asset=isCover?await send():await cache.use(data,send,'body',undefined,digest)
          image=asset.url
          try{
            if(!/^https:\/\//i.test(image))throw new Error('未取得有效的图片链接')
            uploaded.record(digest,asset,i+1)
          }catch(error){
            await cache.clear()
            throw error
          }
          await cache.flush()
        }
        links.set(marker,image)
        if(isCover)cover=image
      }catch(error){
        if(error.message.startsWith('华为云第 '))throw error
        throw new Error('华为云第 '+(i+1)+'/'+images.length+' 张图片上传失败：'+error.message)
      }
    }
    for(const [index,{marker}] of images.entries()){
      if(!mediaLinkReady(new URL(links.get(marker))))throw Error('华为云第 '+(index+1)+'/'+images.length+' 张图片链接即将失效，请重试此平台')
    }
    markdown=render(links).markdown
    report(88,'保存华为云草稿')
    const content={title,excerpt,markdown,cover}
    const digest=await imageDigest(JSON.stringify([title,markdown,cover]))
    const {id}=await run('save',content)
    if(!/^[1-9]\d*$/.test(id))throw new Error(uncertain)
    await checkpoint?.(id,undefined,digest)
    await cache.clear().catch(()=>{})
    return verify(id,digest)
  })
}
