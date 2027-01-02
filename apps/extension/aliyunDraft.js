import {draftDocumentReady,draftScript,withUploadTab} from './draftTabs.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {imageDigest,uploadCache} from './uploadCache.js'
import {checkIdentity} from './accountStatus.js'

const origin='https://developer.aliyun.com'
const editor=origin+'/article/new'
const login='请登录阿里云开发者社区后继续分发'
const uncertain='阿里云未确认保存，请先核对平台草稿箱'

// Each operation runs in the official editor's own session. Only return the
// uploaded image address or draft number to the worker.
export async function aliyunEditorRequest(action, payload) {
  const loginMessage='请登录阿里云开发者社区后继续分发'
  const unknownSave='阿里云未确认保存，请先核对平台草稿箱'
  let saving=false
  try {
    const blank=()=>location.origin==='https://developer.aliyun.com'&&location.pathname.replace(/\/$/,'')==='/article/new'&&
      !new URLSearchParams(location.search).has('edit')
    if(!blank())throw new Error('阿里云写作页未就绪')
    // Retry a transient failure only before the request that creates a
    // draft. A backoff response must not cause a new tab to retry it.
    const transient=response=>!saving&&[408,500,502,503,504].includes(response.status)&&
      !response.headers?.has('retry-after')
    const incomplete=response=>response.redirected||response.status===206||response.headers?.has('content-range')||response.headers?.has('retry-after')
    const problem=value=>value&&value!=='0'&&(typeof value!=='object'||Object.keys(value).length)
    const rejected=row=>[row.ok,row.success,row.Success].some(v=>v===false||v===0||typeof v==='string'&&/^(?:false|0)$/i.test(v))||
      [row.error,row.Error,row.errors,row.Errors].some(problem)||
      [row.errorCode,row.error_code,row.err_no,row.errno].some(v=>v!=null&&v!==0&&v!=='0')||
      /^(?:[45]\d\d|failed?|error|denied)$/i.test(row.status)
    async function api(path, body) {
      const url=new URL('/developer/api/'+path,location.origin)
      const options={credentials:'same-origin',cache:'no-store',redirect:'error'}
      if (body) {
        // The writer can render its title before its request config is ready.
        for(let i=0;i<16&&(!window.GLOBAL_CONFIG?.csrf_key||!window.GLOBAL_CONFIG.csrf_val);i++)
          await new Promise(resolve=>setTimeout(resolve,250))
        const config=window.GLOBAL_CONFIG
        if (!config?.csrf_key || !config.csrf_val)
          throw Object.assign(Error('阿里云编辑器缺少本次请求所需的配置'),{reconnect:action!=='save'})
        url.searchParams.set(config.csrf_key,config.csrf_val)
        Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      }
      if(!blank())throw new Error('阿里云写作页已切换，请检查原稿')
      options.signal=AbortSignal.timeout(30000)
      saving=action==='save'
      const response=await fetch(url,options)
      if (response.status===401) throw new Error(loginMessage)
      if (response.status===403) throw new Error('阿里云拒绝操作（HTTP 403）')
      if (!response.ok)throw Object.assign(Error(saving?unknownSave:'阿里云请求失败（HTTP '+response.status+'）'),{reconnect:transient(response)})
      if(incomplete(response))throw Error(saving?unknownSave:'阿里云未返回完整结果，请稍后重试')
      // Never round a long user or draft ID, or substitute digits in
      // article text. Reject unsafe numbers when raw tokens are unavailable.
      const result=JSON.parse(await response.text(),(key,value,context)=>{
        if(typeof value!=='number'||(key!=='uccId'&&key!=='aid'))return value
        if(context?.source)return /^[1-9]\d*$/.test(context.source)?context.source:null
        return Number.isSafeInteger(value)&&value>0?String(value):null
      })
      // An HTTP 200 or code:200 can wrap a gateway fault together with an
      // old account, upload slot or draft ID. Never use that stale data.
      const rows=[result,result?.data].filter(row=>row&&typeof row==='object'&&!Array.isArray(row))
      const codes=rows.flatMap(row=>[row.code,row.Code,row.errorCode,row.error_code,row.statusCode,row.status_code,row.err_no,row.errno])
        .filter(v=>typeof v==='number'||typeof v==='string').map(Number)
      const hint=rows.flatMap(row=>[row.Message,row.errorMsg,row.err_msg,row.message,row.msg,row.errmsg,row.status_msg])
        .filter(v=>typeof v==='string').join(' ')
      const blocked=codes.some(n=>[403,429,451].includes(n))||
        /访问受限|请求已被拦截|请求过于频繁|操作频繁|请稍后再试|人机验证|安全验证|验证码错误|too many requests|access denied|captcha/i.test(hint)
      const signedOut=codes.includes(40001)||codes.includes(401)||
        /未登[录陆]|请先登[录陆]|(?:登录|会话|授权).{0,5}(?:过期|失效)|请重新登录|(?:session|login) (?:has )?expired|not logged in|login required/i.test(hint)
      if(blocked||signedOut||rows.some(rejected)||codes.some(n=>n>=400&&n<600)||![true,1,'true','1'].includes(result?.success)){
        // A conflicting reply that still supplies an ID cannot establish
        // either success or a safe reason to create a second draft.
        if(saving&&result?.data?.aid){
          const id=result.data.aid
          if(typeof id==='string'&&/^[1-9]\d*$/.test(id))
            throw Error('阿里云保存结果不一致（草稿编号 '+id+'），请核对平台草稿箱')
          throw Error(unknownSave)
        }
        if(blocked)throw Error('阿里云拒绝操作，请检查平台提示')
        const code=codes.find(n=>n===408||n>=500&&n<600)
        if(code!==undefined){
          if(saving)throw Error(unknownSave)
          throw Object.assign(Error('阿里云服务暂时不可用（返回码 '+code+'），请稍后重试'),{reconnect:[408,500,502,503,504].includes(code)})
        }
        if(signedOut)throw Error(loginMessage)
        if(!result||typeof result!=='object')throw Error(saving?unknownSave:'阿里云未返回有效数据，请稍后重试')
        if(saving&&result.success!==false)throw Error(unknownSave)
        throw new Error('阿里云'+(saving?'拒绝保存草稿':'请求失败')+'：'+String(result.message||result.code||'未说明原因').slice(0,120))
      }
      return result.data
    }
    if (action==='session') {
      const user=await api('my/user/getUser')
      if (typeof user?.uccId!=='string'||!/^[\w-]{1,128}$/.test(user.uccId)||
        /^(?:0+|-\d+|null|undefined|true|false|guest|anonymous|nan|infinity)$/i.test(user.uccId))throw new Error('阿里云未返回社区用户身份')
      return {ready:true,account:String(user.uccId)}
    }
    if (action==='image') {
      // The editor may disallow fetching data URLs even for a local file.
      const format=/^data:(image\/(?:png|jpeg|gif));base64,/i.exec(payload.data)
      if(!format||payload.data.length===format[0].length)throw new Error('阿里云图片为空或格式无效')
      const raw=atob(payload.data.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const file=new Blob([bytes],{type:format[1]})
      const ext=file.type.split('/')[1]?.split('+')[0]
      if (!file.size || !/^image\//.test(file.type) || !ext) throw new Error('阿里云图片为空或格式无效')
      function assetUrl(value,publicLink=false) {
        if (!value) throw new Error('阿里云未返回图片地址')
        if(typeof value!=='string'||!/^(?:https?:\/\/|\/)/i.test(value)||/[\s\\<>#]/.test(value))
          throw Error('阿里云图片地址无效')
        const url=new URL(value,location.origin)
        if (!['http:','https:'].includes(url.protocol) || url.username || url.password||url.pathname==='/') throw new Error('阿里云图片地址无效')
        if(publicLink&&[...url.searchParams.keys()].some(key=>
          /token|credential|signature|authorization|accesskey|secret|^(?:x-(?:orig-|oss-)?)?(?:expires|sign|authkey)$|^(?:auth_key|q-ak)$/i.test(key)))
          throw Error('阿里云仅返回临时图片地址，请稍后重试')
        url.protocol='https:'
        return url.href
      }
      // Keep the OSS write URL and its credentials inside the writer. A
      // renewed signature for an earlier slot must never permit a new PUT.
      async function slot(value){
        const url=new URL(value)
        url.hash=''
        for(const key of [...url.searchParams.keys()]){
          if(/^(?:Signature|Expires|OSSAccessKeyId|security-token|x-oss-(?:signature|signature-version|credential|date|expires|security-token|additional-headers))$/i.test(key))
            url.searchParams.delete(key)
        }
        const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(url.href))
        return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
      }
      const used=new Set(payload.used||[])
      let info,upload,image,slots
      for(let i=0;i<3;i++){
        if(i)await new Promise(resolve=>setTimeout(resolve,300*i))
        info=await api('image/getImageUploadUrl',{imageName:payload.marker+'.'+ext,imageSize:file.size})
        upload=assetUrl(info?.uploadUrl)
        image=assetUrl(info?.imageUrl,true)
        slots=await Promise.all([slot(upload),slot(image)])
        if(!slots.some(key=>used.has(key)))break
        if(i===2)throw Error('阿里云第 '+payload.position+' 张图片地址重复，已停止上传')
      }
      const type=info?.header?.['content-type'],author=info?.header?.['x-oss-meta-author']
      if (!type || !author) throw new Error('阿里云未返回完整的图片上传凭证')
      if(!blank())throw Error('阿里云写作页已切换，请检查原稿')
      const response=await fetch(upload,{method:'PUT',body:file,credentials:'omit',redirect:'error',
        headers:{'content-type':type,'x-oss-meta-author':author},signal:AbortSignal.timeout(45000)})
      if (!response.ok)throw Object.assign(Error('阿里云图片上传失败（HTTP '+response.status+'）'),{reconnect:transient(response)})
      // A signed PUT normally has no body. Never cache a slot when the
      // gateway instead returned a login page or a disguised error.
      const unconfirmed='阿里云未确认图片上传，请稍后重试'
      if(incomplete(response))throw Error(unconfirmed)
      if(response.status!==204){
        if(/html/i.test(response.headers?.get?.('content-type')))throw Error(unconfirmed)
        const text=(await response.text()).trim()
        if(text&&!/^(?:ok|success)$/i.test(text)){
          if(!text.startsWith('{'))throw Error(unconfirmed)
          let receipt
          try{receipt=JSON.parse(text)}catch{throw Error(unconfirmed)}
          for(const row of [receipt,receipt.data,receipt.Data,receipt.result]){
            if(row==null)continue
            if(typeof row!=='object'||Array.isArray(row)||rejected(row)||
              [row.code,row.Code,row.statusCode,row.status_code].some(value=>value!=null&&!/^(?:0+|200|201|204)$/.test(String(value)))||
              [row.Message,row.message,row.msg].some(value=>/拒绝|失败|登录|denied|forbidden|failed|unauthorized/i.test(value)))throw Error(unconfirmed)
          }
        }
      }
      return {image,slots}
    }
    if (action!=='save') throw new Error('不支持的阿里云编辑操作')
    const draft=await api('articleDraft/putDraft',{aid:null,format:null,title:payload.title,
      abstractContent:payload.excerpt||'',content:payload.markdown,contentRender:'',productTags:[],freeTierVOS:[]})
    const id=draft?.aid
    if (typeof id!=='string'||!/^[1-9]\d*$/.test(id)) throw new Error(unknownSave)
    const source=value=>typeof value==='string'?value.replace(/\r\n?/g,'\n').trimEnd():null
    if(draft.title!==undefined&&draft.title!==payload.title||
       draft.content!==undefined&&source(draft.content)!==source(payload.markdown))
      throw Error('阿里云返回的标题或正文与原稿不符（草稿编号 '+id+'），请核对平台草稿箱')
    const compact=value=>String(value??'').trim().replace(/\s+/g,' ')
    const mismatch=payload.excerpt&&draft.abstractContent!==undefined&&compact(draft.abstractContent)!==compact(payload.excerpt)
    return {id,...(mismatch?{excerptMismatch:true}:{})}
  } catch (error) {
    // Network exceptions can contain signed URLs. A disconnected save may
    // already have committed and must not be retried automatically.
    if (error instanceof TypeError || error instanceof SyntaxError || error.name==='TimeoutError')
      return {error:saving?unknownSave:'阿里云'+(action==='image'?'图片上传':'编辑器请求')+'未完成，请稍后重试',reconnect:action!=='save'}
    return {error:error.message,...(error.reconnect&&!saving?{reconnect:true}:{})}
  }
}

export async function waitForEditor(tabId) {
  for (let i=0;i<100;i++) {
    await new Promise(resolve=>setTimeout(resolve,300))
    const tab=await chrome.tabs.get(tabId).catch(error=>{
      if(/no tab with id|tab (?:was |is )?closed/i.test(error.message))
        throw Object.assign(new Error('阿里云写作页连接已中断'),{reconnect:true})
      throw error
    })
    // A login redirect may never finish loading its secondary resources.
    for(const address of [tab.pendingUrl,tab.url]){
      if(!address)continue
      const dest=new URL(address)
      if(dest.origin==='https://account.aliyun.com'&&/^\/login(?:\/|$)/.test(dest.pathname))throw new Error(login)
    }
    if (tab.pendingUrl || tab.url==='about:blank') continue
    if(tab.status!=='complete'&&(tab.url||i<99)){
      if(!tab.url?.startsWith(editor))continue
      if(!await draftDocumentReady(tabId,tab,origin).catch(error=>{
        if(error.pageTimeout)throw Object.assign(Error('阿里云写作页未响应，请稍后重试'),{reconnect:true})
        return false
      }))continue
    }
    if(tab.url){
      const current=new URL(tab.url)
      if(current.origin===origin){
        if(current.pathname.replace(/\/$/,'')==='/article/new')return
        continue
      }
    }
    // Chrome hides the URL after a redirect outside the extension's hosts.
    // Confirm expiration with the official identity endpoint before offering login.
    break
  }
  const identity=await checkIdentity('aliyun')
  if(identity==='out'||identity==='expired')throw new Error(login)
  throw new Error('阿里云写作页未就绪，请稍后重试')
}

export async function aliyunDraft(message,report) {
  const images=message.images||[]
  if(!message.markdown?.trim())throw Error('阿里云未收到 Markdown 正文，请返回编辑器检查')
  const render=articlePicturePlan('阿里云',{html:message.html??'',markdown:message.markdown,images})
  // Keep the original source and the confirmed positions across reconnects.
  const resolved=new Map(),used=new Set(),links=new Set(),addresses=new Map()
  let account,cache,index=0
  async function work(tab,transfers) {
    let documentId
    async function run(action,payload=null) {
      // Pin uploads and the final save to the document that proved identity.
      // Redirects and extension tab discards can invalidate it mid-upload.
      const target={tabId:tab.id,...(documentId?{documentIds:[documentId]}:{})}
      // A photo may wait for three separate upload slots and one OSS PUT.
      // A worker deadline during a transfer needs a new, checked session.
      const [frame]=await draftScript({target,world:'MAIN',func:aliyunEditorRequest,args:[action,payload]},
        action==='image'?155000:40000,'阿里云写作页未响应').catch(error=>{
        if(error.pageTimeout&&action==='image')
          throw Object.assign(error,{message:'阿里云第 '+payload.position+' 张图片上传超时，尚未提交正文，请稍后重试'})
        return []
      })
      if (!frame?.result||documentId&&frame.documentId&&frame.documentId!==documentId) {
        if(action==='save')throw new Error(uncertain)
        throw Object.assign(new Error('阿里云写作页连接已中断'),{reconnect:true})
      }
      if (frame.result.error) throw Object.assign(new Error(frame.result.error),{reconnect:action!=='save'&&frame.result.reconnect===true})
      documentId??=frame.documentId
      return frame.result
    }
    await waitForEditor(tab.id)
    const session=await run('session')
    if (!session.account||session.account==='0')throw new Error('阿里云未返回社区用户身份')
    if (account&&session.account!==account)throw new Error('阿里云账号已切换，请确认后重试')
    account=session.account
    if(!cache){
      cache=await uploadCache('aliyun',message.taskId,account)
      // An earlier successful PUT can use a different host and path than
      // the public image. Reserve its digest even after a browser restart.
      for(const digest of cache.reservedObjects?.()||[])used.add(digest)
    }
    const transfer=transfers(account,images.length,report,async next=>{
      tab=next
      documentId=undefined
      await waitForEditor(tab.id)
      return (await run('session')).account
    })
    for (;index<images.length;index++) {
      const {marker,source}=images[index]
      report(40+Math.floor(48*index/images.length),'上传第 '+(index+1)+'/'+images.length+' 张图片')
      const data=await imageData(source,{portable:true})
      const hash=await imageDigest(data)
      const asset=resolved.get(hash)??await cache.use(data,async()=>{
        const position=(index+1)+'/'+images.length
        const result=await transfer(index,()=>run('image',{marker,data,position,used:[...used]}))
        for(const slot of result.slots||[])used.add(slot)
        return {url:result.image,objectDigest:result.slots?.[0]}
      },'body',undefined,hash)
      if(!/^https:\/\/[^\s<>]+$/i.test(asset.url))throw new Error('阿里云第 '+(index+1)+' 张图片未返回有效链接')
      if(!resolved.has(hash)){
        // Stored images are public, unsigned URLs. Reserve those as well
        // when a new writer resumes after an interrupted batch.
        if(links.has(asset.url)){
          await cache.clear()
          throw Error('阿里云第 '+(index+1)+'/'+images.length+' 张图片地址重复，已停止写入')
        }
        used.add(await imageDigest(asset.url))
        links.add(asset.url)
        resolved.set(hash,asset)
      }
      addresses.set(marker,asset.url)
    }
    if(account&&(await run('session')).account!==account)throw new Error('阿里云账号已切换，请确认后重试')
    report(92,'保存阿里云草稿')
    const {markdown}=render(addresses)
    const {id,excerptMismatch}=await run('save',{title:message.title,excerpt:message.excerpt||'',markdown})
    if(!/^[1-9]\d*$/.test(id))throw new Error(uncertain)
    await cache.clear()
    return {url:editor+'?edit='+id,...(excerptMismatch?{excerptMismatch:true}:{})}
  }
  report(34,'检查阿里云写作会话')
  for(let attempt=0;;attempt++){
    try{return await withUploadTab(editor,work)}
    catch(error){
      if(!error.reconnect||attempt>=2)throw error
      report(40+Math.floor(48*index/Math.max(1,images.length)),'重新连接阿里云写作页并核对账号')
      await new Promise(resolve=>setTimeout(resolve,600*(attempt+1)))
    }
  }
}
