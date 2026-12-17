import {editTab,withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'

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
  const editor=()=>document.querySelector('.md-editor .cm-content')?.cmTile?.root?.view
  const title=()=>document.querySelector('input.title-input')
  const summary=()=>document.querySelector('.editor-card textarea[maxlength="200"]')
  const normalized=text=>text.replace(/\r\n?/g,'\n')
  async function wait(check,timeout,message) {
    const end=Date.now()+timeout
    do {
      const result=check()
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
      await wait(()=>button() && title()?.value===payload.title && summary()?.value===payload.excerpt &&
        normalized(editor()?.state.doc.toString()||'')===payload.markdown && coverUrl()===payload.cover,
        30000,'未能确认已保存的标题、正文或封面')
      return {verified:true}
    }
    if (draftId()) throw new Error('当前写作页已有草稿编号，已停止写入')
    await wait(()=>button() && title() && summary() && editor(),30000,'华为云写作页未就绪')
    if (title().value || editor().state.doc.length || summary().value) throw new Error('当前写作页已有稿件内容，已停止填写')
    if (action==='ready') return {ready:true}
    if (action==='image') {
      const input=document.querySelector('.upload-btn input[type=file][accept^="image/"]')
      if (!input) throw new Error('未找到华为云原生图片上传入口')
      const previous=coverUrl()
      const blob=await (await fetch(payload.data)).blob()
      const files=new DataTransfer()
      files.items.add(new File([blob],payload.marker+'.'+blob.type.split('/')[1].split('+')[0],{type:blob.type}))
      input.files=files.files
      input.dispatchEvent(new Event('change',{bubbles:true}))
      const image=await wait(()=>{
        const current=coverUrl()
        return current && current!==previous && /^https:\/\//.test(current) && current
      },45000,'华为云未确认图片上传，请检查图片格式和大小')
      return {image}
    }
    if (action!=='save') throw new Error('不支持的华为云编辑操作')
    if (!payload.cover && coverUrl()) {
      document.querySelector('.cover-remove')?.click()
      await wait(()=>!coverUrl(),2000,'无法清除临时封面')
    }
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

export async function huaweiDraft(message,report) {
  const title=message.title.trim(),excerpt=(message.excerpt||'').trim()
  if (!title || title.length>60) throw new Error('华为云标题需为 1 至 60 个字符')
  if (excerpt.length>200) throw new Error('华为云摘要不能超过 200 个字符')
  let markdown=message.markdown.replace(/\r\n?/g,'\n')
  return withDraftTab(writer,async tab=>{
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
    report(34,'检查华为云写作会话')
    await loaded(writer)
    try { await run('ready') } catch(error) {
      const page=await chrome.tabs.get(tab.id)
      if (!page.url || new URL(page.url).pathname==='/login') throw new Error(login)
      throw error
    }
    // The writer's native image control uploads to community storage. Apply
    // the selected cover last, or remove the temporary preview before saving.
    const images=[...(message.images||[])].sort((a,b)=>Number(a.marker===message.cover)-Number(b.marker===message.cover))
    let cover=''
    for (const [i,{marker,source}] of images.entries()) {
      if (marker!==message.cover && !markdown.includes(marker)) throw new Error('华为云正文缺少图片位置')
      report(40+Math.floor(45*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      const {image}=await run('image',{marker,data:await imageData(source)})
      markdown=markdown.replaceAll(marker,()=>image)
      if (marker===message.cover) cover=image
    }
    if (message.cover && !cover) throw new Error('华为云未收到封面图片')
    report(88,'保存华为云草稿')
    const content={title,excerpt,markdown,cover}
    const {id}=await run('save',content)
    const url=writer+'&id='+id
    report(96,'重开并核对华为云草稿')
    try {
      await editTab(()=>chrome.tabs.update(tab.id,{url:'about:blank'}))
      await editTab(()=>chrome.tabs.update(tab.id,{url}))
      await loaded(url)
      await run('verify',{...content,id})
    } catch {throw new Error(uncertain+'（草稿编号 '+id+'）')}
    return {url,...(cover?{coverPlacement:'native'}:{})}
  })
}
