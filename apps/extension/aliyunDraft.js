import {withDraftTab} from './draftTabs.js'
import {imageData,insertMarkdownImage} from './imageData.js'
import {uploadCache} from './uploadCache.js'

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
    if (location.origin!=='https://developer.aliyun.com' || location.pathname.replace(/\/$/,'')!=='/article/new'||
        new URLSearchParams(location.search).has('edit'))
      throw new Error('阿里云写作页未就绪')
    async function api(path, body) {
      const url=new URL('/developer/api/'+path,location.origin)
      const options={credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(30000)}
      if (body) {
        // The writer can render its title before its request config is ready.
        for(let i=0;i<16&&(!window.GLOBAL_CONFIG?.csrf_key||!window.GLOBAL_CONFIG.csrf_val);i++)
          await new Promise(resolve=>setTimeout(resolve,250))
        const config=window.GLOBAL_CONFIG
        if (!config?.csrf_key || !config.csrf_val) throw new Error('阿里云编辑器缺少本次请求所需的配置')
        url.searchParams.set(config.csrf_key,config.csrf_val)
        Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      }
      saving=action==='save'
      const response=await fetch(url,options)
      if (response.status===401) throw new Error(loginMessage)
      if (response.status===403) throw new Error('阿里云拒绝操作（HTTP 403）')
      if (!response.ok) throw new Error(saving?unknownSave:'阿里云请求失败（HTTP '+response.status+'）')
      const result=await response.json()
      if (String(result.code)==='40001' || /未登录|登录已失效/.test(result.message||'')) throw new Error(loginMessage)
      if (!result.success) throw new Error('阿里云'+(saving?'拒绝保存草稿':'请求失败')+'：'+String(result.message||result.code||'未说明原因').slice(0,120))
      return result.data
    }
    if (action==='session') {
      const user=await api('my/user/getUser')
      if (!user?.uccId||String(user.uccId)==='0') throw new Error('阿里云未返回社区用户身份')
      return {ready:true,account:String(user.uccId)}
    }
    if (action==='image') {
      const file=await (await fetch(payload.data)).blob()
      const ext=file.type.split('/')[1]?.split('+')[0]
      if (!file.size || !/^image\//.test(file.type) || !ext) throw new Error('阿里云图片为空或格式无效')
      const info=await api('image/getImageUploadUrl',{imageName:payload.marker+'.'+ext,imageSize:file.size})
      function assetUrl(value) {
        if (!value) throw new Error('阿里云未返回图片地址')
        const url=new URL(value,location.origin)
        if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error('阿里云图片地址无效')
        url.protocol='https:'
        return url.href
      }
      const upload=assetUrl(info?.uploadUrl),image=assetUrl(info?.imageUrl)
      const type=info?.header?.['content-type'],author=info?.header?.['x-oss-meta-author']
      if (!type || !author) throw new Error('阿里云未返回完整的图片上传凭证')
      const response=await fetch(upload,{method:'PUT',body:file,credentials:'omit',
        headers:{'content-type':type,'x-oss-meta-author':author},signal:AbortSignal.timeout(45000)})
      if (!response.ok) throw new Error('阿里云图片上传失败（HTTP '+response.status+'）')
      return {image}
    }
    if (action!=='save') throw new Error('不支持的阿里云编辑操作')
    const draft=await api('articleDraft/putDraft',{aid:null,format:null,title:payload.title,
      abstractContent:payload.excerpt||'',content:payload.markdown,contentRender:'',productTags:[],freeTierVOS:[]})
    const id=String(draft?.aid??'')
    if (!/^[1-9]\d*$/.test(id)) throw new Error(unknownSave)
    const compact=value=>String(value??'').trim().replace(/\s+/g,' ')
    const mismatch=payload.excerpt&&draft.abstractContent!==undefined&&compact(draft.abstractContent)!==compact(payload.excerpt)
    return {id,...(mismatch?{excerptMismatch:true}:{})}
  } catch (error) {
    // Network exceptions can contain signed URLs. A disconnected save may
    // already have committed and must not be retried automatically.
    if (error instanceof TypeError || error instanceof SyntaxError || error.name==='TimeoutError')
      return {error:saving?unknownSave:'阿里云'+(action==='image'?'图片上传':'编辑器请求')+'未完成，请稍后重试',reconnect:action!=='save'}
    return {error:error.message}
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
      const [probe]=await chrome.scripting.executeScript({target:{tabId},func:()=>document.readyState!=='loading'}).catch(()=>[])
      if(!probe?.result)continue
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
  const response=await fetch(origin+'/developer/api/my/user/getUser',{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(12000)}).catch(()=>null)
  const identity=await response?.json().catch(()=>null)
  if(response?.status===401||String(identity?.code)==='40001'||/未登录|登录已失效/.test(identity?.message||''))throw new Error(login)
  throw new Error('阿里云写作页未就绪，请稍后重试')
}

export async function aliyunDraft(message,report) {
  const images=message.images||[]
  let account,cache,markdown=message.markdown,index=0
  async function work(tab) {
    let documentId
    async function run(action,payload=null) {
      // Pin uploads and the final save to the document that proved identity.
      // Redirects and extension tab discards can invalidate it mid-upload.
      const target={tabId:tab.id,...(documentId?{documentIds:[documentId]}:{})}
      const [frame]=await chrome.scripting.executeScript({target,world:'MAIN',func:aliyunEditorRequest,args:[action,payload]})
        .catch(()=>[])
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
    cache??=await uploadCache('aliyun',message.taskId,account)
    for (;index<images.length;index++) {
      const {marker,source}=images[index]
      if (!marker||!markdown.includes(marker)) throw new Error('阿里云正文图片位置缺失，请重新检查稿件')
      report(40+Math.floor(48*index/images.length),'上传第 '+(index+1)+'/'+images.length+' 张图片')
      const data=await imageData(source,{portable:true})
      const asset=await cache.use(data,async()=>({url:(await run('image',{marker,data})).image}))
      if(!/^https:\/\/[^\s<>]+$/i.test(asset.url))throw new Error('阿里云第 '+(index+1)+' 张图片未返回有效链接')
      markdown=insertMarkdownImage(markdown,marker,asset.url)
    }
    if(account&&(await run('session')).account!==account)throw new Error('阿里云账号已切换，请确认后重试')
    report(92,'保存阿里云草稿')
    const {id,excerptMismatch}=await run('save',{title:message.title,excerpt:message.excerpt||'',markdown})
    if(!/^[1-9]\d*$/.test(id))throw new Error(uncertain)
    await cache.clear()
    return {url:editor+'?edit='+id,...(excerptMismatch?{excerptMismatch:true}:{})}
  }
  report(34,'检查阿里云写作会话')
  for(let attempt=0;;attempt++){
    try{return await withDraftTab(editor,work)}
    catch(error){
      if(!error.reconnect||attempt>=2)throw error
      report(40+Math.floor(48*index/Math.max(1,images.length)),'重新连接阿里云写作页并核对账号')
      await new Promise(resolve=>setTimeout(resolve,600*(attempt+1)))
    }
  }
}
