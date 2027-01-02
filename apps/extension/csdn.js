import {withUploadTab} from './draftTabs.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {articleImageBatch,imageDigest,temporaryMediaLink,uploadCache,verifyDraftAccount} from './uploadCache.js'

const editor='https://editor.csdn.net/md/'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

// A link copied from the same CDN can still be a signed preview. Only use
// durable links in a new draft. Preserve public image transformations.
function durableCsdnImage(source){
  if(typeof source!=='string'||!/^https:\/\/(?:[\w-]+\.)+csdnimg\.cn\//i.test(source))return false
  try{
    const url=new URL(source)
    return url.pathname!=='/'&&!url.hash&&!temporaryMediaLink(url)
  }catch{return false}
}

// Run inside the site's editor. Use its own request client for a new draft,
// never clear the restored document, switch files or reuse its article ID.
export async function csdnEditor(action,payload){
  if(location.origin!=='https://editor.csdn.net'||!/^\/md\/?$/.test(location.pathname))return {error:'请登录 CSDN'}
  const base='https://bizapi.csdn.net/blog-console-api/v3/'
  const uncertain='CSDN 未确认保存，请核对草稿箱'
  // Only the signed-in toolbar can identify the author. Never infer an
  // account from the article, an arbitrary blog link or the current tab URL.
  function author(){
    const profiles=new Set()
    for(const link of globalThis.document?.querySelectorAll?.('#csdn-toolbar .toolbar-btn-user a[href],.article-bar__user a[href]')||[]){
      const user=link.href?.match(/^https:\/\/blog\.csdn\.net\/([\w-]{1,80})\/?(?:[?#].*)?$/i)?.[1]
      if(user&&!/^(?:0+|null|undefined|false|anonymous)$/i.test(user))profiles.add(user.toLowerCase())
    }
    return profiles.size===1?[...profiles][0]:undefined
  }
  // The editor client can expose an old data object alongside an HTTP or
  // application error. Never use such an object as a receipt or readback.
  const header=(res,name)=>{
    const headers=res?.headers
    if(typeof headers?.get==='function')return headers.get(name)!=null
    return Object.keys(headers||{}).some(key=>key.toLowerCase()===name)
  }
  const limited=reply=>[reply?.status,reply?.statusCode,reply?.code,reply?.errCode,reply?.errorCode]
    .some(code=>code===429||code==='429')
  const backoff=res=>limited(res)||limited(res?.body)||header(res,'retry-after')
  const cleanEnvelope=reply=>reply&&reply.ok!==false&&reply.success!==false&&reply.redirected!==true&&
    [undefined,0,'0',200,'200',201,'201'].includes(reply.statusCode)&&
    [reply.errCode,reply.errorCode].every(code=>code==null||code===0||code==='0')
  const complete=res=>cleanEnvelope(res)&&!backoff(res)&&!header(res,'content-range')&&
    [undefined,200,'200',201,'201'].includes(res?.status)
  const valid=body=>cleanEnvelope(body)&&[undefined,200,'200',0,'0'].includes(body.code)
  const articleId=data=>{
    const precise=value=>(typeof value==='string'||Number.isSafeInteger(value))&&/^[1-9]\d{0,24}$/.test(value)
    const ids=[data?.id,data?.article_id].filter(value=>value!=null)
    return ids.length&&ids.every(value=>precise(value)&&String(value)===String(ids[0]))?String(ids[0]):''
  }
  try{
    if(payload?.account&&author()!==payload.account)return {error:action==='verify'?
      'CSDN 账号已切换或无法确认，请在原账号核对草稿箱':'CSDN 账号已切换或无法确认，已停止写入'}
    if(action==='upload'){
      const data=payload.data
      // This function is serialized into the page, whose CSP can reject
      // fetch(data:). The worker already supplied the complete file.
      const format=/^data:(image\/[\w.+-]+)(?:;[^;,]+)*;base64,/i.exec(data)
      if(!format||data.length===format[0].length)return {error:'CSDN 图片格式无效'}
      const raw=atob(data.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const blob=new Blob([bytes],{type:format[1]})
      const ext=blob.type==='image/jpeg'?'jpg':blob.type.split('/')[1]
      const file=new File([blob],'linkgo-'+payload.index+'.'+ext,{type:blob.type})
      const [response]=await window.csdn.upload.uploadImg({appName:'direct_blog',file,imageTemplate:''})
      if(payload.account&&author()!==payload.account)return {error:'CSDN 上传期间账号已切换，已停止写入'}
      const src=response?.data?.data?.imageUrl
      if(!complete(response)||!valid(response?.data)||typeof src!=='string'||!/^https:\/\/(?:[\w-]+\.)+csdnimg\.cn\//i.test(src))
        return {error:'CSDN 未确认第 '+payload.index+' 张图片上传'}
      return {url:src}
    }
    // The Markdown bundle exposes its request client through this module.
    // Fail closed if a new build changes it. No credentials leave the page.
    let client
    const chunks=window.webpackChunkcsdnEdit
    if(chunks&&chunks.push!==Array.prototype.push){
      chunks.push([['linkgo-'+crypto.randomUUID()],{},load=>{
        if(load.m?.[58230])client=load(58230)?.A
      }])
    }
    if(typeof client?.request!=='function')return {error:'CSDN 写作服务未就绪'}
    if(action==='ready'){
      const input=document.querySelector('input.article-bar__title,input[placeholder*="文章标题"]')
      if(!input||payload.upload&&!window.csdn?.upload?.uploadImg)return {error:'CSDN 写作服务未就绪'}
      if(input.maxLength>0&&payload.title.length>input.maxLength)return {error:'标题超过 CSDN 长度限制'}
      // Text-only and already hosted pictures can skip the uploader, but
      // must still use the author we saw when this editor became ready.
      const account=author()
      return account?{ready:true,account}:{ready:true}
    }
    if(action==='verify'&&/^[1-9]\d+$/.test(payload.id)){
      const res=await client.request({method:'GET',url:base+'editor/getArticle',withCredentials:true,params:{id:payload.id,model_type:''}})
      if(backoff(res))return {error:'CSDN 暂时限制读取，请稍后核对草稿箱'}
      if(!complete(res)||!valid(res?.body))return {error:'CSDN 写作服务未就绪'}
      const saved=res?.body?.data
      const clean=s=>String(s??'').replace(/\r\n?/g,'\n').trimEnd()
      const compact=value=>String(value??'').trim().replace(/\s+/g,' ')
      const mismatch=payload.excerpt&&compact(saved?.description)!==compact(payload.excerpt)
      if(!saved||articleId(saved)!==payload.id||saved.title!==payload.title||
        typeof saved.markdowncontent!=='string')return {verified:false}
      const body=clean(saved.markdowncontent)
      let verified=body===clean(payload.markdown)
      if(payload.bodyDigest){
        const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([saved.title,body])))
        verified=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')===payload.bodyDigest
      }
      return {...(mismatch?{excerptMismatch:true}:{}),verified}
    }
    if(action!=='save')return {error:'CSDN 草稿操作无效'}
    // CSDN's Markdown editor writes Description but getArticle returns description.
    const res=await client.request({method:'POST',url:base+'mdeditor/saveArticle',withCredentials:true,body:{
      id:'',title:payload.title,...(payload.excerpt?{Description:payload.excerpt}:{}),markdowncontent:payload.markdown,content:payload.html,
      status:2,pubStatus:'draft',source:'pc_mdeditor',is_new:1,not_auto_saved:'1',
      readType:'public',type:'original',tags:'',categories:'',cover_images:[],cover_type:0
    }},false)
    const body=res?.body
    const id=articleId(body?.data)
    if(complete(res)&&valid(body)&&body.data?.id!=null&&id)return {id}
    if(body?.data?.id!=null||body?.data?.article_id!=null||backoff(res)||header(res,'content-range'))return {error:uncertain}
    if([401,'401'].includes(body?.code)&&(complete(res)||[401,'401'].includes(res?.status)))return {error:'请登录 CSDN'}
    if(complete(res)&&(typeof body?.code==='string'||Number.isInteger(body?.code))&&/^4\d\d$/.test(body.code))
      return {error:'CSDN 拒绝保存草稿：'+String(body.message||body.msg||body.code).slice(0,100)}
    return {error:uncertain}
  }catch{
    return {error:action==='save'?uncertain:action==='upload'?'CSDN 第 '+payload.index+' 张图片上传失败':'CSDN 写作服务未就绪'}
  }
}

export async function csdnDraft({taskId,title,markdown,html,images=[],excerpt,verifyOnly,requireDraftId,receiptId,bodyDigest},report,checkpoint){
  const key='csdn-draft:'+taskId
  if((verifyOnly||requireDraftId||receiptId)&&(!verifyOnly||!/^[1-9]\d+$/.test(receiptId)||!/^[a-f0-9]{64}$/.test(bodyDigest)))
    throw Error('CSDN 缺少原稿校验记录，请核对草稿箱')
  // Older versions stored an ordered URL array. Keep it read-only. Never
  // re-upload a missing slot or save a replacement for an existing draft.
  const saved=verifyOnly?{id:receiptId,bodyDigest}:(await chrome.storage.local.get(key))[key]
  if(saved&&!/^[1-9]\d+$/.test(saved.id))throw Error('CSDN 原草稿编号无效，请核对草稿箱')
  if(saved?.bodyDigest!==undefined&&!/^[a-f0-9]{64}$/.test(saved.bodyDigest))
    throw Error('CSDN 原稿校验记录不完整，请核对草稿箱')
  const render=saved?null:articlePicturePlan('CSDN',{html:html??'',markdown:markdown??'',images})
  const embedded=saved?.bodyDigest?[]:saved?images.filter(({marker})=>markdown.includes(marker)||html?.includes(marker)):images
  if(saved&&!saved.bodyDigest&&(!Array.isArray(saved.urls)||saved.urls.length!==embedded.length||
    saved.urls.some(url=>typeof url!=='string'||!/^https:\/\/(?:[\w-]+\.)+csdnimg\.cn\//i.test(url))))
    throw Error('CSDN 原稿图片记录不完整，请核对草稿箱')
  const needsUpload=!saved&&embedded.some(({source})=>!durableCsdnImage(source))
  return withUploadTab(editor,async(tab,transfers)=>{
    async function run(action,payload,timeout=25000){
      let timer
      try{
        const [frame]=await Promise.race([
          chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:csdnEditor,args:[action,payload]}).catch(()=>[]),
          new Promise((resolve,reject)=>{timer=setTimeout(()=>{
            if(action==='upload')reject(Object.assign(Error('CSDN 第 '+payload.index+'/'+embedded.length+' 张图片上传超时，尚未提交正文'),{pageTimeout:true}))
            else resolve([])
          },timeout)})
        ])
        const result=frame?.result
        if(!result||result.error)throw new Error(result?.error||(action==='save'?'CSDN 未确认保存，请核对草稿箱':
          action==='upload'?'CSDN 未确认第 '+payload.index+' 张图片上传':'CSDN 写作服务未就绪'))
        return result
      }finally{clearTimeout(timer)}
    }
    report(35,'连接 CSDN 写作服务')
    async function connect(next,expectAuthor=false){
      tab=next
      const until=Date.now()+24000
      let missed=0
      for(let i=0;i<80&&Date.now()<until;i++){
        await sleep(300)
        const page=await chrome.tabs.get(tab.id)
        if(page.pendingUrl||!page.url||page.url==='about:blank')continue
        if(!page.url.startsWith('https://editor.csdn.net/'))throw new Error('请登录 CSDN')
        try{
          const {account}=await run('ready',{title,upload:needsUpload},2500)
          // On a resumed task the toolbar can appear after the input.
          if(expectAuthor&&!account&&++missed<6)continue
          return account
        }
        catch(error){if(error.message!=='CSDN 写作服务未就绪')throw error}
      }
      throw new Error('CSDN 写作服务未就绪')
    }
    let account=await connect(tab)
    if(!account)await verifyDraftAccount('csdn',taskId,async()=>{
      account=await connect(tab,true)
      return account
    })
    // A draft ID is read-only. Never bind an old receipt to the current
    // profile or restore previously uploaded objects from a different user.
    const cache=await uploadCache('csdn',taskId,account,!!saved,{deferWrites:true})
    const transfer=transfers(account,embedded.length,report,next=>connect(next,true))
    const assets=articleImageBatch('CSDN ',embedded.length)
    const urls=new Map()
    let temporaryPosition
    for(const [i,{marker,source}] of embedded.entries()){
      report(40+Math.floor(40*i/embedded.length),'处理图片 '+(i+1)+'/'+embedded.length)
      let url=saved?.urls?.[i]
      if(!url&&durableCsdnImage(source))url=source
      if(!url){
        const data=await imageData(source)
        const digest=await imageDigest(data)
        const asset=assets.get(digest)??await cache.use(data,
          ()=>transfer(i,()=>run('upload',{index:i+1,data,...(account?{account}:{})})),
          'body',()=>report(40+Math.floor(40*i/embedded.length),'复用已上传图片 '+(i+1)+'/'+embedded.length),digest)
        try{assets.record(digest,asset,i+1)}
        catch(error){await cache.clear();throw error}
        if(!durableCsdnImage(asset.url)){
          temporaryPosition??=i+1
          await cache.clear()
        }else await cache.flush()
        url=asset.url
      }
      // Old receipts predate Markdown escaping. Reconstruct their exact
      // submitted body when verifying, without changing the HTML or URL.
      if(saved)markdown=markdown.replaceAll(marker,()=>url)
      else urls.set(marker,url)
    }
    if(render)({html,markdown}=render(urls))
    markdown=(markdown||'').replace(/\r\n?/g,'\n')
    const digest=saved?.bodyDigest||await imageDigest(JSON.stringify([title,markdown.trimEnd()]))
    assets.assertFresh()
    if(temporaryPosition)throw Error('CSDN 第 '+temporaryPosition+'/'+embedded.length+' 张图片未获得长期可用的地址，已停止写入')
    if(!saved)report(85,'保存 CSDN 草稿')
    const {id}=saved||await run('save',{title,markdown,html,excerpt,...(account?{account}:{})})
    if(!/^[1-9]\d+$/.test(id))throw Error('CSDN 未确认保存，请核对草稿箱')
    if(checkpoint)await checkpoint(id,undefined,digest)
    else if(!saved)await chrome.storage.local.set({[key]:{id,bodyDigest:digest}})
    if(!saved)await cache.clear().catch(()=>{})
    report(96,'核对 CSDN 草稿')
    for(let i=0;i<6;i++){
      await sleep(600)
      const proof={id,title,bodyDigest:digest,excerpt,...(account?{account}:{})}
      // The editor client can briefly disappear while the tab reloads.
      // Spend the existing read budget on the pinned ID, never replay save.
      let check
      try{check=await run('verify',proof,5000)}
      catch(error){
        if(error.message!=='CSDN 写作服务未就绪')throw error
        if(i===5)throw Error('CSDN 已返回编号，读取草稿超时，请核对草稿箱')
        continue
      }
      if(!check.verified)continue
      const url=editor+'?articleId='+id
      if(!check.excerptMismatch)return {url}
      // A new draft's description can be missing from the first snapshot.
      // Never resubmit it. A lost second read cannot erase the first warning.
      if(!saved&&excerpt){
        report(98,'复核 CSDN 文章简介')
        await sleep(1200)
        const next=await run('verify',proof,3000).catch(()=>null)
        if(next&&!next.verified)throw Error('CSDN 复核时正文或标题不一致，请核对草稿箱')
        if(next?.verified&&!next.excerptMismatch)return {url}
      }
      return {url,excerptMismatch:true}
    }
    throw new Error('CSDN 已返回编号，尚未确认保存内容，请核对草稿箱')
  })
}
