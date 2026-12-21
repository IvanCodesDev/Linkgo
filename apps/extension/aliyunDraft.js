import {withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'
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
    if (location.origin!=='https://developer.aliyun.com' || location.pathname.replace(/\/$/,'')!=='/article/new')
      throw new Error('阿里云写作页未就绪')
    async function api(path, body) {
      const url=new URL('/developer/api/'+path,location.origin)
      const options={credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(30000)}
      if (body) {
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
      if (!user?.uccId) throw new Error('阿里云未返回社区用户身份')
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
      return {error:saving?unknownSave:'阿里云'+(action==='image'?'图片上传':'编辑器请求')+'未完成，请稍后重试'}
    return {error:error.message}
  }
}

export async function waitForEditor(tabId) {
  for (let i=0;i<100;i++) {
    await new Promise(resolve=>setTimeout(resolve,300))
    const tab=await chrome.tabs.get(tabId)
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
  return withDraftTab(editor,async tab=>{
    async function run(action,payload=null) {
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:aliyunEditorRequest,args:[action,payload]})
        .catch(()=>{throw new Error(action==='save'?uncertain:'阿里云写作页连接已中断')})
      if (!frame?.result) throw new Error(action==='save'?uncertain:'阿里云编辑器未响应')
      if (frame.result.error) throw new Error(frame.result.error)
      return frame.result
    }
    report(34,'检查阿里云写作会话')
    await waitForEditor(tab.id)
    const {account}=await run('session')
    const cache=await uploadCache('aliyun',message.taskId,account)
    let markdown=message.markdown
    const images=message.images||[]
    for (const [i,{marker,source}] of images.entries()) {
      if (!markdown.includes(marker)) throw new Error('阿里云正文图片位置缺失，请重新检查稿件')
      report(40+Math.floor(48*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      let data=await imageData(source)
      if (data.startsWith('data:image/webp;')) {
        const bitmap=await createImageBitmap(await (await fetch(data)).blob())
        try {
          const canvas=new OffscreenCanvas(bitmap.width,bitmap.height)
          canvas.getContext('2d').drawImage(bitmap,0,0)
          const blob=await canvas.convertToBlob({type:'image/png'})
          data=await new Promise((resolve,reject)=>{
            const reader=new FileReader()
            reader.onload=()=>resolve(reader.result)
            reader.onerror=()=>reject(new Error('无法转换 WebP 图片'))
            reader.readAsDataURL(blob)
          })
        } finally { bitmap.close() }
      }
      const asset=await cache.use(data,async()=>({url:(await run('image',{marker,data})).image}))
      markdown=markdown.replaceAll(marker,()=>asset.url)
    }
    if(account&&(await run('session')).account!==account)throw new Error('阿里云账号已切换，请确认后重试')
    report(92,'保存阿里云草稿')
    const {id,excerptMismatch}=await run('save',{title:message.title,excerpt:message.excerpt||'',markdown})
    await cache.clear()
    return {url:editor+'?edit='+id,...(excerptMismatch?{excerptMismatch:true}:{})}
  })
}
