import {checkExcerpt} from './draftExcerpt.js'
import {withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'
import {uploadCache} from './uploadCache.js'

const home='https://my.oschina.net/'
const login='请登录开源中国后继续分发'
const pending='开源中国未确认保存，请核对草稿箱'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const valid=value=>/^[1-9]\d{0,19}$/.test(value)
const editUrl=({user,id})=>home+'u/'+user+'/blog/ai-write/draft/'+id

// Runs on the author's own site, using its first-party session. The only
// write routes here upload an attachment or save a private blog draft.
export async function oscRequest(action,payload){
  if(location.origin!=='https://my.oschina.net')return {wrongPage:true}
  const api='https://apiv1.oschina.net/oschinapi/'
  const options={credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(35000)}
  let path
  if(action==='account')path='user/myDetails'
  else if(action==='image'){
    path='ai/creation/project/uploadDetail'
    const type=payload.data.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,/i)?.[1]
    if(!type)return {invalid:true}
    const file=new Blob([Uint8Array.from(atob(payload.data.split(',')[1]),c=>c.charCodeAt(0))],{type})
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
  if(!response.ok)return {status:response.status}
  const json=await response.json()
  const value=json.result
  if(!json.success||!value){
    const loggedOut=/未登录|请登录|尚未登录|登录过期|登录失效/.test(json.message||'')||json.code===401
    return {status:loggedOut?401:403}
  }
  if(action==='image')return {src:typeof value==='string'?value:value.url}
  const id=action==='account'?value.userId:value.id
  if(Number.isSafeInteger(id)||typeof id==='string')return {id:String(id)}
  return {invalid:true}
}

export async function checkOscDraft(path,title,expected){
  const normalize=text=>text.replace(/\r\n?/g,'\n').trim()
  let detail
  const checked=new Set()
  for(let i=0;i<120;i++){
    if(location.origin!=='https://my.oschina.net'||location.pathname.replace(/\/$/,'')!==path)return {wrongPage:true}
    const headers=[...document.querySelectorAll('input[placeholder*="标题"],textarea[placeholder*="标题"],input#title,input[name="title"],.title-input input,[contenteditable=true][data-placeholder*="标题"]')]
    const match=headers.some(el=>(el.value??el.textContent).trim()===title)
    const values=[]
    for(const el of document.querySelectorAll('.CodeMirror,.cm-content,textarea:not([placeholder*="标题"]):not([aria-hidden]),.vditor-sv [contenteditable=true],.md-editor-input-wrapper [contenteditable=true]')){
      const view=el.cmView
      const raw=el.CodeMirror?.getValue?.()??view?.view?.state?.doc?.toString()??view?.rootView?.view?.state?.doc?.toString()??
        el.value??(el.matches('.cm-content')?[...el.querySelectorAll('.cm-line')].map(line=>line.textContent).join('\n'):el.innerText)
      if(raw)values.push(normalize(raw))
    }
    for(const raw of values){
      if(!match||checked.has(raw))continue
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))
      if(Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')===expected)return {ok:true}
      if(checked.size<5)checked.add(raw)
    }
    detail=!match?headers.length?'标题不符':'未找到标题栏':values.length?'Markdown 内容不符（读回 '+Math.max(...values.map(v=>v.length))+' 字符）':'未读到 Markdown 正文'
    await new Promise(resolve=>setTimeout(resolve,300))
  }
  return {mismatch:true,detail}
}

async function onPage(tab,func,args){
  const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func,args})
  if(!frame?.result||frame.result.wrongPage)throw new Error('开源中国未进入指定页面')
  return frame.result
}

async function ready(tab){
  for(let i=0;i<90;i++){
    const page=await chrome.tabs.get(tab.id)
    if(!page.pendingUrl&&page.url!=='about:blank'){
      if(!page.url||new URL(page.url).origin!==new URL(home).origin||page.url.includes('/login'))throw new Error(login)
      return
    }
    await pause(250)
  }
  throw new Error('开源中国写作页未就绪')
}
async function request(tab,action,payload=null){
  const result=await onPage(tab,oscRequest,[action,payload]).catch(()=>null)
  if(result?.status===401)throw new Error(login)
  if(result?.status===403)throw new Error('开源中国拒绝'+({account:'读取账号',image:'上传图片',save:'保存草稿'})[action]+'，请确认创作权限')
  if(!result||result.status||result.invalid)throw new Error(action==='save'?pending:'开源中国请求失败'+(result?.status?'（HTTP '+result.status+'）':''))
  return result
}

async function verify(receipt,title,report,excerpt){
  if(!valid(receipt.user)||!valid(receipt.id)||!receipt.expected)throw new Error(pending)
  const url=editUrl(receipt)
  report(94,'重开开源中国草稿并核对 Markdown')
  return withDraftTab(url,async tab=>{
    await ready(tab)
    const result=await onPage(tab,checkOscDraft,[new URL(url).pathname,title,receipt.expected]).catch(()=>null)
    if(!result?.ok)throw new Error(pending+'。草稿编号 '+receipt.id+'，'+(result?.detail||'编辑器尚未载入'))
    return {url,...await checkExcerpt(tab,url,title,excerpt)}
  })
}

export async function oschinaDraft(article,report){
  const title=article.title.trim()
  if(!title||!article.markdown?.trim())throw new Error('开源中国需要标题和正文')
  if(!/^[\w-]{1,80}$/.test(article.taskId))throw new Error('开源中国任务编号无效')
  const key='osc-draft:'+article.taskId
  const stored=(await chrome.storage.local.get(key))[key]
  if(stored?.id)return verify(stored,title,report,article.excerpt)
  if(article.verifyOnly||stored?.pending&&!article.confirmedNoDraft)throw new Error(pending)
  report(33,'检查开源中国登录状态')
  const receipt=await withDraftTab(home,async tab=>{
    await ready(tab)
    const user=(await request(tab,'account')).id
    if(!valid(user)||!Number.isSafeInteger(Number(user)))throw new Error(login)
    let content=article.markdown
    const images=article.images||[]
    const cache=await uploadCache('oschina',article.taskId,user)
    for(const [i,image] of images.entries()){
      const position=(i+1)+'/'+images.length
      if(!/^linkgoasset[\da-f]{32}$/.test(image.marker)||!content.includes(image.marker))throw new Error('开源中国稿件缺少图片位置')
      report(38+Math.floor(44*i/images.length),'上传图片 '+position)
      try{
        const data=await imageData(image.source,{portable:true,maxBytes:5*1024*1024})
        const asset=await cache.use(data,async()=>{
          const {src}=await request(tab,'image',{data,index:i+1})
          const link=new URL(src,home)
          if(typeof src!=='string'||!src||link.protocol!=='https:'||link.username||link.password||!src.startsWith('/')&&!/^https:\/\//i.test(src))throw new Error('图片地址无效')
          return {url:link.href}
        },'body',()=>report(38+Math.floor(44*i/images.length),'复用已上传图片 '+position))
        content=content.replaceAll(image.marker,()=>asset.url.replaceAll('(','%28').replaceAll(')','%29'))
      }catch(error){
        if(error.message===login)throw error
        throw new Error('开源中国第 '+position+' 张图片上传失败。'+error.message)
      }
    }
    if(/linkgoasset[\da-f]{32}/.test(content))throw new Error('开源中国正文中还有未上传的图片')
    if((await request(tab,'account')).id!==user)throw new Error('开源中国账号已切换，请确认后重试')
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content.replace(/\r\n?/g,'\n').trim()))
    const expected=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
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
  return verify(receipt,title,report,article.excerpt)
}
