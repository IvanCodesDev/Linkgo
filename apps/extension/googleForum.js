import {withDraftTab} from './draftTabs.js'
import {uploadCache,imageDigest} from './uploadCache.js'
import {imageData} from './imageData.js'

const home='https://discuss.google.dev/'
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const missing='谷歌开发者社区未确认保存，请核对论坛草稿箱'

// The forum runs Discourse. Only use new-topic drafts. Never use the post
// endpoint, force-save, or edit the composer's previously restored text.
export async function googleForumPage(action,input){
  const login='请登录谷歌开发者社区后继续分发'
  if(location.origin!=='https://discuss.google.dev')return {error:login}
  let composer,user,settings
  try{
    const name='discourse/lib/plugin-api'
    const plugin=window.moduleBroker?.lookup(name,true)||window.require?.(name)
    plugin?.withPluginApi('1.0.0',api=>{
      user=api.getCurrentUser()
      composer=api.container.lookup('service:composer')
      settings=api.container.lookup('service:site-settings')
    })
  }catch{/* Check session independently if the page is still booting. */}
  const headers={'X-Requested-With':'XMLHttpRequest',Accept:'application/json'}
  async function request(path,body){
    const res=await fetch(path,{method:body?'POST':'GET',headers,body,redirect:'error',
      cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(body?45000:15000)})
    if(res.status===401)throw Error(login)
    if(res.status===403)throw Error('谷歌开发者社区未授权此操作，请检查论坛资料和账号权限')
    if(res.status===429){
      const reason=await res.json().catch(()=>null)
      const seconds=Number(res.headers.get('Retry-After')||reason?.extras?.wait_seconds||60)
      throw Object.assign(Error('谷歌开发者社区请求过于频繁，请稍后再试'),{seconds})
    }
    if(!res.ok)throw Error('谷歌开发者社区请求失败（HTTP '+res.status+'）')
    return res.json()
  }
  try{
    if(!user&&document.querySelector('header .login-button,header .login-button-wrapper,.d-header .login-button'))return {error:login}
    if(!user)user=(await request('/session/current.json')).current_user
    if(!user?.id)return {error:login}
    if(action==='ready')return {account:String(user.id),canWrite:user.can_create_topic!==false,
      canOpen:typeof composer?.open==='function'}
    if(String(user.id)!==input.account)return {error:'当前账号已切换，请切回原账号后重试'}
    if(action==='upload'||action==='save'){
      const token=document.querySelector('meta[name="csrf-token"]')?.content||(await request('/session/csrf.json')).csrf
      if(!token)return {error:login}
      headers['X-CSRF-Token']=token
    }
    if(action==='upload'){
      if(!/^data:image\/(png|jpeg|gif);base64,/i.test(input.source))return {error:'谷歌开发者社区不支持此图片格式'}
      const file=await (await fetch(input.source)).blob()
      const form=new FormData()
      form.append('upload_type','composer')
      form.append('file',file,'linkgo-'+input.index+'.'+file.type.split('/')[1])
      const image=await request('/uploads.json',form)
      if(!/^upload:\/\/[a-z0-9_-]+\.(?:jpe?g|gif|png|webp)$/i.test(image.short_url))return {error:'谷歌开发者社区未确认图片上传'}
      return {src:image.short_url}
    }
    if(!/^[1-9]\d{23}$/.test(input.id))return {error:'论坛草稿编号无效'}
    const key='new_topic_'+input.id
    const read=()=>request('/drafts/'+key+'.json')
    if(action==='save'||action==='check'){
      const data=JSON.stringify({title:input.title,reply:input.body,action:'createTopic',archetypeId:'regular',tags:[]})
      if(data.length>settings?.max_draft_length)return {error:'稿件超过谷歌开发者社区草稿长度限制'}
      const current=await read()
      if(current.draft||current.draft_sequence!==0)return {error:'论坛草稿编号已使用，已停止写入'}
      if(action==='check')return {ready:true}
      const saved=await request('/drafts.json',new URLSearchParams({draft_key:key,sequence:'0',data,owner:crypto.randomUUID()}))
      return {saved:saved.success==='OK'}
    }
    const record=await read()
    if(!record.draft)return {error:'未找到这篇谷歌论坛草稿，请核对草稿箱'}
    const draft=JSON.parse(record.draft)
    if(draft.action!=='createTopic'||typeof draft.reply!=='string'||typeof draft.title!=='string')
      return {error:'谷歌论坛草稿类型不符'}
    if(action==='verify')return {title:draft.title,body:draft.reply}
    if(action==='open'){
      if(!composer)return {error:'谷歌论坛编辑器未就绪'}
      if(composer.model?.anyDirty&&composer.model.draftKey!==key)return {error:'论坛编辑器有其他内容，请先保存'}
      await composer.open({draft:record.draft,draftKey:key,draftSequence:record.draft_sequence})
      if(composer.model?.draftKey===key&&composer.model.reply===draft.reply&&composer.model.title===draft.title)
        return {opened:true}
    }
    return {error:'未能打开这篇谷歌论坛草稿'}
  }catch(error){
    if(action==='upload'&&error.seconds>0)return {retryAfter:error.seconds}
    return {error:/^(请登录|谷歌开发者社区)/.test(error.message)?error.message:'谷歌开发者社区请求未完成'}
  }
}

async function session(tab){
  let account
  const call=async(action,input={})=>{
    const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',
      func:googleForumPage,args:[action,{...input,account}]})
    if(!frame?.result||frame.result.error)throw Error(frame?.result?.error||'谷歌开发者社区没有响应')
    return frame.result
  }
  for(let i=0;i<80;i++){
    await delay(250)
    const current=await chrome.tabs.get(tab.id)
    if(current.pendingUrl||current.status!=='complete'||current.url==='about:blank')continue
    if(!current.url?.startsWith(home))throw Error('请登录谷歌开发者社区后继续分发')
    const ready=await call('ready')
    account=ready.account
    return {account,call,canWrite:ready.canWrite,canOpen:ready.canOpen}
  }
  throw Error('谷歌开发者社区加载超时')
}

export async function openGoogleForum(id,windowId){
  return withDraftTab(home,async(tab,reveal)=>{
    const {call}=await session(tab)
    const result=await call('open',{id})
    if(!result.opened)throw Error('谷歌论坛未打开草稿')
    await reveal(windowId)
    return {opened:true}
  })
}

export async function googleForumDraft(message,report,checkpoint){
  const {title,images=[],verifyOnly,taskId}=message
  if(!verifyOnly&&(!title?.trim()||!message.markdown?.trim()))throw Error('请填写谷歌论坛标题和正文')
  return withDraftTab(home,async tab=>{
    report(33,'连接谷歌开发者社区')
    const {account,call,canWrite,canOpen}=await session(tab)
    const cache=await uploadCache('googledev',taskId,account,verifyOnly)
    let {receiptId:id,bodyDigest:digest}=message
    const proof=(subject,body)=>imageDigest(JSON.stringify([subject,body]))
    let saveError
    if(!verifyOnly){
      if(!canWrite)throw Error('当前账号没有创建论坛主题的权限')
      if(!canOpen)throw Error('谷歌论坛编辑器未就绪，请稍后再试')
      let body=message.markdown
      for(const [i,{source,marker}] of images.entries()){
        if(!marker||!body.includes(marker))throw Error('谷歌论坛正文缺少图片位置')
        report(40+Math.floor(i*42/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
        const data=await imageData(source,{portable:true,maxBytes:4*1024*1024})
        const {url}=await cache.use(data,async()=>{
          if(i)await delay(1200)
          for(let attempt=0;;attempt++){
            const {src,retryAfter}=await call('upload',{source:data,index:i+1})
            if(src)return {url:src}
            if(!retryAfter||retryAfter>120||attempt>=2)throw Error('谷歌论坛上传限流，已保留成功的图片，请稍后重试')
            for(let seconds=Math.ceil(retryAfter)+1;seconds>0;seconds-=10){
              report(40+Math.floor(i*42/images.length),'谷歌论坛上传限流，'+seconds+' 秒后继续第 '+(i+1)+' 张')
              await delay(Math.min(seconds,10)*1000)
            }
          }
        })
        body=body.replaceAll(marker,()=>url)
      }
      // Use a fresh numeric suffix even for simultaneous jobs from other devices.
      id=String(Date.now())+String(crypto.getRandomValues(new Uint32Array(1))[0]).padStart(11,'0')
      digest=await proof(title,body)
      report(88,'保存谷歌论坛草稿')
      await call('check',{id,title,body})
      await checkpoint(id,undefined,digest)
      // A lost acknowledgement can still be a committed draft. Always
      // read the same key and never submit again on a network error.
      try{await call('save',{id,title,body})}
      catch(error){saveError=error}
    }
    if(!/^[1-9]\d{23}$/.test(id)||!digest)throw Error('缺少谷歌论坛原稿记录，请核对草稿箱')
    report(95,'核对谷歌论坛草稿')
    let draft
    for(let i=0;i<3&&!draft;i++){
      if(i)await delay(600*i)
      try{draft=await call('verify',{id})}
      catch(error){
        if(/^请登录/.test(error.message))throw error
        if(i===2)throw Error(saveError?saveError.message+'，请核对论坛草稿箱':missing)
      }
    }
    if(await proof(draft.title,draft.body)!==digest)throw Error('谷歌论坛草稿内容不符，请核对草稿箱')
    await cache.clear()
    return {url:home+'my/activity/drafts#new_topic_'+id}
  })
}
