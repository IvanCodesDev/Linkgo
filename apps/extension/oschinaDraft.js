import {checkExcerpt} from './draftExcerpt.js'
import {draftDocumentReady,draftScript,withDraftTab,withUploadTab} from './draftTabs.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {checkedArticleUploads,uploadCache,verifyDraftAccount} from './uploadCache.js'

const home='https://my.oschina.net/'
const login='请登录开源中国后继续分发'
const pending='开源中国未确认保存，请核对草稿箱'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const valid=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value)
const editUrl=({user,id})=>home+'u/'+user+'/blog/ai-write/draft/'+id

// Runs on the author's own site, using its first-party session. The only
// write routes here upload an attachment or save a private blog draft.
export async function oscRequest(action,payload){
  const onTarget=()=>location.origin==='https://my.oschina.net'&&
    (!payload?.path||location.pathname.replace(/\/$/,'')===payload.path)
  if(!onTarget())return {wrongPage:true}
  const api='https://apiv1.oschina.net/oschinapi/'
  const options={credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(35000)}
  let path
  if(action==='account')path='user/myDetails'
  else if(action==='image'){
    path='ai/creation/project/uploadDetail'
    const type=payload.data.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,/i)?.[1]
    if(!type)return {invalid:true}
    const encoded=payload.data.slice(payload.data.indexOf(',')+1)
    let bytes
    if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded)
    else{
      const raw=atob(encoded)
      bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
    }
    if(!bytes.length)return {invalid:true}
    const file=new Blob([bytes],{type})
    options.method='POST'
    options.body=new FormData()
    options.body.append('file',file,'linkgo-'+payload.index+'.'+file.type.split('/')[1])
  }else if(action==='save'){
    path='api/draft/save_draft'
    options.method='POST'
    options.headers={'Content-Type':'application/json'}
    options.body=JSON.stringify({user:Number(payload.user),title:payload.title,content:payload.content,contentType:1,
      ...(payload.excerpt?{summary:payload.excerpt}:{}),catalog:0,originUrl:'',privacy:true,disableComment:false})
  }else return {wrongPage:true}
  const response=await fetch(api+path,options)
  if(response.redirected)return {invalid:true}
  const partial=response.status===206||response.headers.has('content-range')
  if(!response.ok||partial||response.headers.has('retry-after'))
    return {status:response.status,cooldown:response.status===429||response.headers.has('retry-after'),partial}
  const json=JSON.parse(await response.text(),(key,value,context)=>{
    // Keep a 64-bit draft ID exact, without rewriting strings in the JSON.
    if((key==='id'||key==='userId')&&typeof value==='number'&&!Number.isSafeInteger(value))
      return context?.source
    return value
  })
  if(!onTarget())return {wrongPage:true}
  const value=json?.result
  // A cached identity or upload URL can accompany a failed request. Only
  // use service fields, not a profile's own status or public author code.
  const rows=[json,value].filter(item=>item&&typeof item==='object')
  const status=rows.flatMap(row=>[row.statusCode,row.status_code])
  const errors=rows.flatMap(row=>[row.errCode,row.errcode,row.err_code,row.errorCode,row.error_code,row.errno,row.err_no])
  const codes=[json?.code,json?.Code,...status,...errors]
  if(codes.some(code=>code===429||code==='429'))return {status:429,cooldown:true}
  const transient=codes.find(code=>(typeof code==='number'||typeof code==='string')&&/^(?:408|500|502|503|504)$/.test(code))
  if(transient!=null)return {status:Number(transient)}
  if(status.some(code=>code!=null&&![0,'0',200,'200',201,'201'].includes(code))||
    errors.some(code=>code!=null&&code!==0&&code!=='0'))return {invalid:true}
  if(!json||typeof json!=='object')return {invalid:true}
  if(json.success!==true||!value||[json.code,json.Code].some(code=>code!=null&&![0,200,'0','200'].includes(code))){
    if(json.success===false&&!value){
      const loggedOut=/未登录|请登录|尚未登录|登录过期|登录失效/.test(json.message||'')||[401,'401'].includes(json.code)
      if(loggedOut||[403,'403'].includes(json.code))return {status:loggedOut?401:403}
    }
    return {invalid:true}
  }
  const negative=[false,0,'0','false']
  const problem=field=>field&&field!=='0'&&(typeof field!=='object'||Object.keys(field).length)
  if(rows.some(row=>negative.includes(row.ok)||negative.includes(row.success)||
    problem(row.error)||problem(row.errors)))return {invalid:true}
  if(action==='image')return {src:typeof value==='string'?value:value.url}
  const id=action==='account'?value.userId:value.id
  if((Number.isSafeInteger(id)||typeof id==='string')&&/^[1-9]\d{0,19}$/.test(id))return {id:String(id)}
  return {invalid:true}
}

export async function checkOscDraft(path,title,expected){
  const normalize=text=>text.replace(/\r\n?/g,'\n').trim()
  const shown=el=>el.getClientRects().length&&!el.closest('[hidden],[inert],[aria-hidden=true],dialog,[role=dialog]')&&
    getComputedStyle(el).visibility!=='hidden'
  const header='input[placeholder*="标题"],textarea[placeholder*="标题"],input#title,input[name="title"],.title-input input,[contenteditable=true][data-placeholder*="标题"]'
  const body='.CodeMirror,.cm-content,.vditor-sv [contenteditable=true],.md-editor-input-wrapper [contenteditable=true]'
  let detail,previous,sawContent=false
  const checked=new Set()
  for(let i=0;i<120;i++){
    if(location.origin!=='https://my.oschina.net'||location.pathname.replace(/\/$/,'')!==path)return {wrongPage:true}
    const headers=[...document.querySelectorAll(header)].filter(shown)
    const titles=headers.map(el=>(el.value??el.textContent).trim())
    const match=titles.length>0&&titles.every(value=>value===title)
    // A retained source textarea or a summary may still contain the old
    // Markdown while the active CodeMirror has loaded another document.
    let writers=[...document.querySelectorAll(body)].filter(shown)
    if(!writers.length){
      writers=[...document.querySelectorAll('textarea')].filter(el=>shown(el)&&!el.matches(header)&&
        !el.closest('.CodeMirror,.cm-editor')&&!/摘要|简介|描述|备注|标签|搜索|summary|excerpt|description|search|tags/i.test(
          [el.name,el.id,el.placeholder,el.getAttribute('aria-label')].join(' ')))
      const named=writers.filter(el=>/(?:^|\b)(content|article|markdown|body)(?:\b|$)/i.test([el.id,el.name,el.className].join(' ')))
      if(named.length)writers=named
    }
    const values=new Set()
    for(const el of writers){
      // CodeMirror 6 renders a viewport. A gap represents unmounted lines,
      // so even an exact match of the visible text cannot verify a draft.
      const doc=el.cmTile?.root?.view?.state?.doc??el.cmView?.rootView?.view?.state?.doc??el.cmView?.view?.state?.doc
      const raw=el.CodeMirror?.getValue?.()??doc?.toString()??el.value??
        (!el.matches('.cm-content')?el.innerText:el.querySelector('.cm-gap')?'':
          [...el.querySelectorAll('.cm-line')].map(line=>line.textContent).join('\n'))
      values.add(normalize(raw||''))
    }
    const raw=values.size===1&&values.values().next().value
    if(values.size>1||raw||titles.some(value=>value&&value!==title))sawContent=true
    // Re-sample after the asynchronous digest and one more render turn.
    // The title, URL and complete content must still agree on that turn.
    if(match&&raw&&raw===previous)return {ok:true}
    previous=undefined
    if(match&&raw&&!checked.has(raw)){
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))
      if(Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')===expected)previous=raw
      else if(checked.size<5)checked.add(raw)
    }
    detail=!match?headers.length?'标题不符':'未找到标题栏':values.size>1?'多个正文区域内容不符':
      raw?'Markdown 内容不符（读回 '+raw.length+' 字符）':'未读到 Markdown 正文'
    await new Promise(resolve=>setTimeout(resolve,300))
  }
  return {mismatch:true,detail,cold:!sawContent}
}

async function onPage(tab,func,args){
  const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',func,args},func===oscRequest?45000:55000,
    '开源中国写作页未响应，请稍后重试')
  if(func===checkOscDraft&&!frame?.result&&!frame?.error)return {cold:true,detail:'编辑器未返回核对结果'}
  if(!frame?.result||frame.result.wrongPage)throw new Error('开源中国未进入指定页面')
  return frame.result
}

async function ready(tab){
  for(let i=0;i<90;i++){
    const page=await chrome.tabs.get(tab.id)
    if(!page.pendingUrl&&page.url&&page.url!=='about:blank'){
      const url=new URL(page.url)
      if(['https://my.oschina.net','https://www.oschina.net'].includes(url.origin)&&/^\/(?:user\/)?login(?:\/|$)/.test(url.pathname))throw new Error(login)
      if(url.origin!==new URL(home).origin||url.username||url.password)throw new Error('开源中国未进入指定页面')
      if(await draftDocumentReady(tab.id,page,url.origin))return
    }
    await pause(250)
  }
  throw new Error('开源中国写作页未就绪')
}
async function request(tab,action,payload=null){
  const call=()=>onPage(tab,oscRequest,[action,payload]).catch(error=>{
    if(error.pageTimeout&&action!=='save')throw error
    return null
  })
  let result=await call().catch(error=>{
    if(action==='account'&&error.pageTimeout)return null
    throw error
  })
  // Read-only session checks can fail while the page is reconnecting.
  // Never retry an upload or save after the request may have gone through.
  const incomplete=result?.partial&&result.status>=200&&result.status<300
  if(action==='account'&&!result?.cooldown&&(!result||incomplete||[408,500,502,503,504].includes(result.status))){
    await pause(450)
    await ready(tab)
    result=await call()
  }
  if(result?.cooldown)throw Error(action==='save'?pending:'开源中国暂时限制请求，请稍后再试')
  if(result?.status===401)throw new Error(login)
  if(result?.status===403)throw new Error('开源中国拒绝'+({account:'读取账号',image:'上传图片',save:'保存草稿'})[action]+'，请确认创作权限')
  if(!result||result.status||result.invalid)throw new Error(action==='save'?pending:'开源中国请求失败'+(result?.status?'（HTTP '+result.status+'）':''))
  return result
}

async function verify(receipt,title,report,excerpt,taskId){
  if(!valid(receipt.user)||!valid(receipt.id)||!/^[0-9a-f]{64}$/.test(receipt.expected))throw new Error(pending)
  const url=editUrl(receipt)
  const path=new URL(url).pathname
  // Old receipts retain the author even when the separate binding has
  // expired. Check both sources, then recheck the same page after hydration.
  await verifyDraftAccount('oschina',taskId,async()=>receipt.user)
  const sameAuthor=async tab=>{
    const account=await request(tab,'account',{path})
    if(account.id!==receipt.user)throw new Error('开源中国账号已切换，请切回原账号后核对')
  }
  report(94,'重开开源中国草稿并核对 Markdown')
  const read=()=>withDraftTab(url,async tab=>{
    await ready(tab)
    await sameAuthor(tab)
    const result=await onPage(tab,checkOscDraft,[path,title,receipt.expected]).catch(error=>{
      if(error.pageTimeout)throw error
      // Reopen only a read of this saved ID. A navigation during the
      // original upload or save must never cause another write.
      if(/frame.*removed|no frame with id|document.*unloaded|execution context.*destroyed/i.test(error.message))
        return {cold:true,detail:'编辑器正在重新加载'}
      return null
    })
    if(!result?.ok)throw Object.assign(new Error(pending+'。草稿编号 '+receipt.id+'，'+(result?.detail||'编辑器尚未载入')),
      {cold:result?.cold===true})
    const summary=await checkExcerpt(tab,url,title,excerpt)
    await sameAuthor(tab)
    return {url,...summary}
  })
  try{return await read()}
  catch(error){
    if(!error.pageTimeout&&!error.cold)throw error
    report(95,'重新打开同一篇开源中国草稿核对内容')
    try{return await read()}
    catch(retry){
      if(!retry.pageTimeout)throw retry
      throw Error(pending+'。草稿编号 '+receipt.id+'，写作页未响应')
    }
  }
}

export async function oschinaDraft(article,report){
  const title=article.title.trim()
  if(!title)throw new Error('开源中国需要标题和正文')
  if(!/^[\w-]{1,80}$/.test(article.taskId))throw new Error('开源中国任务编号无效')
  const key='osc-draft:'+article.taskId
  const stored=(await chrome.storage.local.get(key))[key]
  if(stored?.id)return verify(stored,title,report,article.excerpt,article.taskId)
  if(article.verifyOnly||stored?.pending&&!article.confirmedNoDraft)throw new Error(pending)
  if(!article.markdown?.trim())throw new Error('开源中国需要标题和正文')
  const images=article.images??[]
  const render=articlePicturePlan('开源中国',{html:article.html??'',markdown:article.markdown,images})
  if(images.some(image=>!/^linkgoasset[\da-f]{32}$/.test(image.marker)))throw new Error('开源中国配图标识无效')
  report(33,'检查开源中国登录状态')
  const receipt=await withUploadTab(home,async(tab,transfers)=>{
    await ready(tab)
    const user=(await request(tab,'account')).id
    if(!valid(user)||!Number.isSafeInteger(Number(user)))throw new Error('开源中国未能确认账号编号，已停止写入')
    const sameAccount=async()=>{
      if((await request(tab,'account')).id!==user)throw new Error('开源中国账号已切换，请确认后重试')
    }
    const links=new Map()
    const cache=await uploadCache('oschina',article.taskId,user)
    const upload=checkedArticleUploads(cache,'开源中国',images.length)
    const transfer=transfers(user,images.length,report,async next=>{
      tab=next
      await ready(tab)
      return (await request(tab,'account')).id
    })
    for(const [i,image] of images.entries()){
      const position=(i+1)+'/'+images.length
      report(38+Math.floor(44*i/images.length),'上传图片 '+position)
      try{
        const data=await imageData(image.source,{portable:true,maxBytes:5*1024*1024})
        const asset=await upload(data,i+1,async()=>{
          const {src}=await transfer(i,()=>request(tab,'image',{data,index:i+1}))
          await sameAccount()
          const link=new URL(src,home)
          if(typeof src!=='string'||!src||link.protocol!=='https:'||link.username||link.password||!src.startsWith('/')&&!/^https:\/\//i.test(src))throw new Error('图片地址无效')
          return {url:link.href}
        },'body',()=>report(38+Math.floor(44*i/images.length),'复用已上传图片 '+position))
        links.set(image.marker,asset.url)
      }catch(error){
        if(error.message===login||error.message.startsWith('开源中国第 '))throw error
        throw new Error('开源中国第 '+position+' 张图片上传失败。'+error.message)
      }
    }
    const content=render(links).markdown
    await sameAccount()
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content.replace(/\r\n?/g,'\n').trim()))
    const expected=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    upload.assertFresh()
    report(87,'保存开源中国草稿')
    await chrome.storage.local.set({[key]:{pending:true,user,expected}})
    let response
    try{response=await request(tab,'save',{user,title,content,excerpt:article.excerpt})}
    catch(error){
      if(error.message!==pending)await chrome.storage.local.remove(key)
      throw error
    }
    if(!valid(response.id))throw new Error(pending)
    const record={user,id:response.id,expected}
    await chrome.storage.local.set({[key]:record}).catch(()=>{throw new Error(pending)})
    await cache.clear()
    return record
  })
  return verify(receipt,title,report,article.excerpt,article.taskId)
}
