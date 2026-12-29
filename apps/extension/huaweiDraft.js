import {editTab,withDraftTab} from './draftTabs.js'
import {imageData,insertMarkdownImage} from './imageData.js'
import {imageDigest} from './uploadCache.js'

const site='https://huaweicloud.atomgit.com'
const writer=site+'/creator/post?type=article'
const login='请登录华为云 AtomGit 社区后继续分发'
const uncertain='华为云未确认保存完整草稿，请先核对平台草稿箱'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// Executed in the native writer. Use the form's upload and draft controls so
// authentication, image storage and rendering stay within the author's session.
export async function huaweiEditor(action,payload) {
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const isWriter=()=>location.origin==='https://huaweicloud.atomgit.com' && location.pathname==='/creator/post'
  const draftId=()=>new URLSearchParams(location.search).get('id')
  const coverUrl=()=>document.querySelector('.cover-preview img')?.src||''
  const button=()=>Array.from(document.querySelectorAll('.editor-actions button')).find(b=>b.textContent.trim()==='存草稿')
  const content=()=>document.querySelector('.md-editor .cm-content')
  const editor=()=>{
    const node=content()
    return node?.cmTile?.root?.view||node?.cmView?.rootView?.view||node?.cmView?.view
  }
  const title=()=>document.querySelector('input.title-input')
  const summary=()=>document.querySelector('.editor-card textarea[maxlength="200"]')
  const normalized=text=>text.replace(/\r\n?/g,'\n')
  async function wait(check,timeout,message) {
    const end=Date.now()+timeout
    do {
      const result=await check()
      if (result) return result
      await sleep(120)
    } while(Date.now()<end)
    throw new Error(message)
  }
  let submitted=false
  try {
    if (!isWriter()) throw new Error('华为云写作页未就绪')
    if (action==='verify') {
      if (draftId()!==payload.id) throw new Error('草稿编号不匹配')
      // The summary can hydrate after the Markdown. Never lose a confirmed
      // draft link just because its optional summary differs.
      let stableSince,lastBody,lastCover,matched
      const compact=value=>value.trim().replace(/\s+/g,' ')
      return await wait(async()=>{
        if(!isWriter()||draftId()!==payload.id)throw new Error('草稿编号不匹配')
        const body=normalized(editor()?.state.doc.toString()||''),cover=coverUrl()
        if(!button()||title()?.value!==payload.title||!body){
          stableSince=undefined
          return
        }
        if(payload.bodyDigest){
          if(lastBody!==body||lastCover!==cover){
            const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([payload.title,body,cover])))
            if(!isWriter()||draftId()!==payload.id)throw new Error('草稿编号不匹配')
            if(title()?.value!==payload.title||normalized(editor()?.state.doc.toString()||'')!==body||coverUrl()!==cover)return
            lastBody=body
            lastCover=cover
            matched=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')===payload.bodyDigest
          }
        }else matched=cover===payload.cover&&body===payload.markdown
        if(!matched){stableSince=undefined;return}
        const field=summary()
        if(!payload.excerpt||field&&compact(field.value)===compact(payload.excerpt))return {verified:true}
        stableSince??=Date.now()
        if(Date.now()-stableSince>=1200)return {verified:true,excerptMismatch:true}
      },30000,'未能确认已保存的标题、正文或封面')
    }
    if (draftId()) throw new Error('当前写作页已有草稿编号，已停止写入')
    await wait(()=>button() && title() && summary() && editor(),30000,'华为云写作页未就绪')
    if (title().value || editor().state.doc.length || summary().value) throw new Error('当前写作页已有稿件内容，已停止填写')
    if ((action==='ready'||action==='image')&&coverUrl())throw new Error('当前写作页已有封面，已停止填写')
    if (action==='ready') return {ready:true}
    if (action==='image') {
      const blob=await (await fetch(payload.data)).blob()
      if(!blob.size||!/^image\/(png|jpeg|gif)$/i.test(blob.type))throw new Error('图片为空或格式不支持')
      const files=new DataTransfer()
      const filename=payload.marker+'.'+(blob.type==='image/jpeg'?'jpg':blob.type.split('/')[1])
      files.items.add(new File([blob],filename,{type:blob.type}))
      const hosted=value=>{
        if(!/^https:\/\/[^\s<>"']+$/i.test(value)||value.includes('!['))return false
        try{
          const url=new URL(value)
          return !url.username&&!url.password&&url.pathname!=='/'
        }catch{return false}
      }
      function checkPage(){
        if(!isWriter()||draftId()||title()?.value!==''||summary()?.value!==''||!editor())
          throw new Error('华为云写作页已变化，已停止上传')
        const note=document.querySelector('.editor-card .notice.error-text,.el-message--error,.ant-message-error')?.textContent?.trim()
        if(note&&/上传失败|格式不支持|图片过大|大小超出|超过.*MB|请先登录/i.test(note))
          throw new Error('华为云上传提示：'+note.slice(0,100))
      }
      checkPage()
      if(editor().state.doc.length||coverUrl())throw new Error('华为云写作页已有内容，已停止上传')
      // Cherry normally inserts a temporary Markdown image and replaces it
      // asynchronously. Only clear a single, stable hosted image in this
      // empty editor. Never clear text or an unrelated restored document.
      if(!payload.cover&&!payload.usePicker&&typeof ClipboardEvent==='function'){
        const view=editor(),target=content()
        view.focus?.()
        const event=new ClipboardEvent('paste',{clipboardData:files,bubbles:true,cancelable:true})
        target.dispatchEvent(event)
        const start=Date.now()
        let previous
        do{
          checkPage()
          if(editor()!==view||coverUrl())throw new Error('华为云写作页已变化，已停止上传')
          const body=view.state.doc.toString().trim()
          const md=body.match(/^!\[([^\]\n]*)\]\(\s*(?:<([^<>\s]+)>|([^\s<>]+?))(?:\s+"[^"]*")?\s*\)$/)
          const url=md?.[2]||md?.[3]
          const ownImage=md&&(md[1]===filename||md[1]===payload.marker||/^(?:image|图片)?(?:\.(?:png|jpe?g|gif))?$/i.test(md[1]))
          if(ownImage&&hosted(url)&&previous===body){
            view.dispatch({changes:{from:0,to:view.state.doc.length,insert:''}})
            await sleep(250)
            checkPage()
            if(editor()!==view||view.state.doc.length)throw new Error('华为云编辑器未清空临时图片')
            return {image:url}
          }
          previous=body
          if(!body&&!event.defaultPrevented&&Date.now()-start>=1200)break
          await sleep(200)
        }while(Date.now()-start<45000)
        checkPage()
        if(editor().state.doc.length)throw new Error('华为云未将正文图片转为可用链接，已停止写入')
      }
      // Some builds ignore pasted files. Use the original native picker
      // only on a blank form, resetting its preview between temporary files.
      const formats=['image/*',blob.type,'.'+filename.split('.').at(-1)]
      if(blob.type==='image/jpeg')formats.push('image/jpg','.jpeg')
      const input=await wait(()=>[...document.querySelectorAll('.upload-btn input[type=file]')].find(el=>
        !el.disabled&&(!el.accept||el.accept.split(',').some(v=>formats.includes(v.trim().toLowerCase())))),
        5000,'未找到华为云原生图片上传入口')
      checkPage()
      if(editor().state.doc.length||coverUrl())throw new Error('华为云写作页已有内容，已停止上传')
      input.value=''
      input.files=files.files
      input.dispatchEvent(new Event('change',{bubbles:true}))
      let previous
      const image=await wait(()=>{
        checkPage()
        if(editor().state.doc.length)throw new Error('华为云写作页已有内容，已停止上传')
        const current=coverUrl()
        if(hosted(current)&&current===previous)return current
        previous=current
      },45000,'华为云未返回可用的图片链接')
      if(!payload.cover){
        checkPage()
        if(coverUrl()!==image)throw new Error('华为云封面已变化，已停止上传')
        document.querySelector('.cover-remove')?.click()
        await wait(()=>!coverUrl(),3000,'无法清除临时封面')
      }
      return {image,usePicker:true}
    }
    if (action!=='save') throw new Error('不支持的华为云编辑操作')
    if (coverUrl()!==payload.cover) throw new Error('华为云封面尚未就绪')
    for (const [control,value] of [[title(),payload.title],[summary(),payload.excerpt]]) {
      control.value=value
      control.dispatchEvent(new Event('input',{bubbles:true}))
    }
    const view=editor()
    view.dispatch({changes:{from:0,to:0,insert:payload.markdown}})
    if (view.state.doc.toString()!==payload.markdown) throw new Error('华为云编辑器未完整写入正文')
    // Cherry renders asynchronously and sends Markdown and HTML together to
    // its parent form. Wait for that render before asking the form to save.
    await wait(()=>!payload.markdown.trim() || document.querySelector('.cherry-previewer')?.innerHTML.trim(),15000,'华为云正文预览未就绪')
    await sleep(700)
    const save=button()
    if (!save || save.disabled || draftId()) throw new Error('华为云草稿保存入口不可用')
    submitted=true
    save.click()
    const id=await wait(()=>{
      const error=document.querySelector('.editor-card .notice.error-text')?.textContent.trim()
      if (error) throw new Error('华为云保存提示：'+error.slice(0,120))
      return /^[1-9]\d*$/.test(draftId()||'') && draftId()
    },25000,'华为云没有返回草稿编号')
    return {id}
  } catch (error) {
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
  const entry=verifyOnly?writer+'&id='+receiptId:writer
  return withDraftTab(entry,async tab=>{
    async function loaded(expected) {
      for (let i=0;i<120;i++) {
        await pause(250)
        const page=await chrome.tabs.get(tab.id)
        if (page.pendingUrl || page.url==='about:blank' || (!page.url && page.status!=='complete')) continue
        if (!page.url || new URL(page.url).pathname==='/login') throw new Error(login)
        if (page.url.split('#')[0]===expected) return
      }
      throw new Error('华为云写作页未就绪')
    }
    async function run(action,payload=null) {
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:huaweiEditor,args:[action,payload]})
        .catch(()=>{throw new Error(action==='save'?uncertain:'华为云写作页连接中断')})
      if (frame?.result?.error) throw new Error(frame.result.error)
      if (!frame?.result) throw new Error(action==='save'?uncertain:'华为云编辑器未响应')
      return frame.result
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
        return {url,...(message.cover?{coverPlacement:'native'}:{}),...(check.excerptMismatch?{excerptMismatch:true}:{})}
      } catch(error) {
        if(error.message===login)throw error
        throw new Error(uncertain+'（草稿编号 '+id+'）')
      }
    }
    if(verifyOnly)return verify(receiptId,bodyDigest)
    report(34,'检查华为云写作会话')
    await loaded(writer)
    try { await run('ready') } catch(error) {
      const page=await chrome.tabs.get(tab.id)
      if (!page.url || new URL(page.url).pathname==='/login') throw new Error(login)
      throw error
    }
    // Apply the selected cover last. Repeated body images share one confirmed
    // upload, but a matching cover still needs the native cover control.
    const images=[...(message.images||[])].sort((a,b)=>Number(a.marker===message.cover)-Number(b.marker===message.cover))
    const uploaded=new Map()
    let cover='',usePicker=false
    for (const [i,{marker,source}] of images.entries()) {
      if (!marker||marker!==message.cover && !markdown.includes(marker)) throw new Error('华为云正文缺少图片位置')
      report(40+Math.floor(45*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      try{
        const isCover=marker===message.cover
        const data=await imageData(source,{portable:true,maxBytes:5*1024*1024-1})
        const digest=await imageDigest(data)
        let image=!isCover&&uploaded.get(digest)
        if(!image){
          const result=await run('image',{marker,data,cover:isCover,usePicker})
          image=result.image
          if(!/^https:\/\//i.test(image))throw new Error('未取得有效的图片链接')
          if(!isCover){
            uploaded.set(digest,image)
            usePicker=!!result.usePicker
          }
        }
        markdown=insertMarkdownImage(markdown,marker,image)
        if(isCover)cover=image
      }catch(error){
        throw new Error('华为云第 '+(i+1)+'/'+images.length+' 张图片上传失败：'+error.message)
      }
    }
    if (message.cover && !cover) throw new Error('华为云未收到封面图片')
    report(88,'保存华为云草稿')
    const content={title,excerpt,markdown,cover}
    const digest=await imageDigest(JSON.stringify([title,markdown,cover]))
    const {id}=await run('save',content)
    if(!/^[1-9]\d*$/.test(id))throw new Error(uncertain)
    await checkpoint?.(id,undefined,digest)
    return verify(id,digest)
  })
}
