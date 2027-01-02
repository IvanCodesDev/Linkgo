import {draftScript,withDraftTab,withUploadTab} from './draftTabs.js'
import {uploadCache,imageDigest} from './uploadCache.js'
import {articlePicturePlan,imageData} from './imageData.js'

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
  const paused='谷歌开发者社区请求过于频繁，请稍后再试'
  async function request(path,body,retried=false){
    // The first read can race the browser restoring the connection. Share
    // one retry across headers and body. A POST might already have landed.
    const canRetry=!body&&!retried
    const retry=async()=>{
      await new Promise(resolve=>setTimeout(resolve,350))
      return request(path,body,true)
    }
    let res
    try{
      res=await fetch(path,{method:body?'POST':'GET',headers,body,redirect:'error',
        cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(body?45000:15000)})
    }catch(error){
      if(canRetry)return retry()
      throw error
    }
    if(res.status===401)throw Error(login)
    if(res.status===403)throw Error('谷歌开发者社区未授权此操作，请检查论坛资料和账号权限')
    if(res.status===429){
      const reason=await res.json().catch(()=>null)
      const seconds=Number(res.headers.get('Retry-After')||reason?.extras?.wait_seconds||60)
      throw Object.assign(Error(paused),{seconds,path})
    }
    if(res.headers.has('Retry-After'))throw Error(paused)
    if(canRetry&&[408,502,503,504].includes(res.status))return retry()
    if(!res.ok||res.status===206||res.headers.has('Content-Range'))throw Error('谷歌开发者社区请求失败（HTTP '+res.status+'）')
    let data
    try{data=await res.json()}
    catch(error){
      if(canRetry)return retry()
      throw error
    }
    const codes=[data?.code,data?.Code,data?.statusCode,data?.status_code,data?.errorCode].map(Number)
    if(codes.includes(429))throw Error(paused)
    if(!data||typeof data!=='object'||Array.isArray(data)||[false,0,'0','false'].includes(data.success)||
      data.error_type||data.error||data.errors&&Object.keys(data.errors).length||
      Number(data.err_no)||Number(data.errno)||codes.some(code=>code>=400&&code<600))
      throw Error('谷歌开发者社区未接受此操作，请检查账号权限和内容')
    return data
  }
  const canCreate=profile=>profile?.can_create_topic===undefined||[true,1,'1','true'].includes(profile.can_create_topic)
  async function currentUser(writing=false){
    const live=(await request('/session/current.json')).current_user
    if(live===null)throw Error(login)
    if(!(Number.isSafeInteger(live?.id)&&live.id>0||typeof live?.id==='string'&&/^[1-9]\d{0,23}$/.test(live.id)))
      throw Error('谷歌开发者社区未返回有效账号，请稍后重试')
    if(user?.id&&String(user.id)!==String(live.id)||input.account&&input.account!==String(live.id))
      throw Error('当前账号已切换，请切回原账号后重试')
    if(writing&&(!canCreate(user)||!canCreate(live)))
      throw Error('当前账号没有创建论坛主题的权限')
    return live
  }
  try{
    if(!user&&document.querySelector('header .login-button,header .login-button-wrapper,.d-header .login-button'))return {error:login}
    if(action==='ready'){
      const canOpen=typeof composer?.open==='function'
      if(input.waitEditor&&!canOpen)return {waiting:true}
      const live=await currentUser()
      return {account:String(live.id),canWrite:canCreate(user)&&canCreate(live),canOpen}
    }
    if(!user?.id)user=await currentUser()
    if(String(user.id)!==input.account)return {error:'当前账号已切换，请切回原账号后重试'}
    if(action==='upload'||action==='save'){
      const token=document.querySelector('meta[name="csrf-token"]')?.content||(await request('/session/csrf.json')).csrf
      if(!token)return {error:'谷歌开发者社区写作凭据尚未就绪，请刷新后重试'}
      headers['X-CSRF-Token']=token
    }
    if(action==='upload'){
      const format=/^data:(image\/(?:png|jpeg|gif));base64,/i.exec(input.source)
      if(!format||input.source.length===format[0].length)return {error:'谷歌开发者社区不支持此图片格式'}
      const raw=atob(input.source.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const file=new Blob([bytes],{type:format[1]})
      const form=new FormData()
      form.append('upload_type','composer')
      form.append('file',file,'linkgo-'+input.index+'.'+file.type.split('/')[1])
      await currentUser(true)
      const image=await request('/uploads.json',form)
      if(!/^upload:\/\/[a-z0-9_-]+\.(?:jpe?g|gif|png|webp)$/i.test(image.short_url))return {error:'谷歌开发者社区未确认图片上传'}
      await currentUser(true)
      return {src:image.short_url}
    }
    if(!/^[1-9]\d{23}$/.test(input.id))return {error:'论坛草稿编号无效'}
    const key='new_topic_'+input.id
    const read=async()=>{
      const record=await request('/drafts/'+key+'.json')
      if(record.draft_key!=null&&record.draft_key!==key||record.user_id!=null&&String(record.user_id)!==input.account)
        throw Error('谷歌开发者社区返回的草稿编号或账号不符，请核对草稿箱')
      return record
    }
    if(action==='save'||action==='check'){
      const data=JSON.stringify({title:input.title,reply:input.body,action:'createTopic',archetypeId:'regular',tags:[]})
      if(data.length>settings?.max_draft_length)return {error:'稿件超过谷歌开发者社区草稿长度限制'}
      const current=await read()
      if(current.draft!==null||current.draft_sequence!==0)return {error:current.draft?'论坛草稿编号已使用，已停止写入':'论坛未确认草稿位置为空，已停止写入'}
      await currentUser(true)
      if(action==='check')return {ready:true}
      const saved=await request('/drafts.json',new URLSearchParams({draft_key:key,sequence:'0',data,owner:crypto.randomUUID()}))
      return {saved:saved.success==='OK'}
    }
    const record=await read()
    await currentUser()
    if(!record.draft)return {error:'未找到这篇谷歌论坛草稿，请核对草稿箱'}
    const draft=JSON.parse(record.draft)
    if(draft.action!=='createTopic'||draft.archetypeId!=null&&draft.archetypeId!=='regular'||
      typeof draft.reply!=='string'||typeof draft.title!=='string')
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
    if(action==='upload'&&error.path==='/uploads.json'&&error.seconds>0)return {retryAfter:error.seconds}
    return {error:/^(请登录|谷歌开发者社区|当前账号)/.test(error.message)?error.message:'谷歌开发者社区请求未完成'}
  }
}

async function session(tab,waitEditor=true){
  let account
  const call=async(action,input={})=>{
    const limit={ready:38000,save:180000,upload:180000,check:105000,verify:105000,open:120000}[action]
    const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',
      func:googleForumPage,args:[action,{...input,account}]},limit,'谷歌开发者社区页面未响应')
    if(!frame?.result||frame.result.error)throw Error(frame?.result?.error||'谷歌开发者社区没有响应')
    return frame.result
  }
  for(let i=0;i<80;i++){
    await delay(250)
    const current=await chrome.tabs.get(tab.id)
    if(current.pendingUrl||current.status!=='complete'||current.url==='about:blank')continue
    if(!current.url?.startsWith(home))throw Error('请登录谷歌开发者社区后继续分发')
    const ready=await call('ready',{waitEditor:waitEditor&&i<79})
    if(ready.waiting)continue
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
  if(!verifyOnly&&message.receiptId)throw Error('已有谷歌论坛草稿编号，请先核对草稿箱')
  // Discourse has no independent cover. Even a cover must have a real
  // Markdown slot. Read-only recovery only needs the checkpoint and digest.
  const render=verifyOnly?null:articlePicturePlan('谷歌论坛',{html:message.html??'',markdown:message.markdown,images})
  if(render&&message.cover&&!render.inBody(message.cover))throw Error('谷歌论坛正文缺少封面图片，请重新选择封面')
  let recovery
  return withUploadTab(home,async(tab,transfers)=>{
    report(33,'连接谷歌开发者社区')
    const {account,call:initial,canWrite,canOpen}=await session(tab,!verifyOnly)
    let call=initial
    const cache=await uploadCache('googledev',taskId,account,verifyOnly)
    let {receiptId:id,bodyDigest:digest}=message
    const proof=(subject,body)=>imageDigest(JSON.stringify([subject,body]))
    let saveError
    if(!verifyOnly){
      if(!canWrite)throw Error('当前账号没有创建论坛主题的权限')
      if(!canOpen)throw Error('谷歌论坛编辑器未就绪，请稍后再试')
      const transfer=transfers(account,images.length,report,async next=>{
        const current=await session(next)
        if(!current.canWrite||!current.canOpen)throw Error('谷歌论坛编辑器未就绪，请稍后再试')
        call=current.call
        return current.account
      })
      const urls=new Map(),uploads=new Map()
      for(const [i,{source,marker}] of images.entries()){
        report(40+Math.floor(i*42/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
        const data=await imageData(source,{portable:true,maxBytes:4*1024*1024})
        const hash=await imageDigest(data)
        // Discourse short URLs are opaque upload IDs rather than HTTP
        // links. Check before caching as well as on a resumed upload.
        const remember=url=>{
          const key=url.match(/^upload:\/\/([a-z0-9_-]+)\.(?:jpe?g|gif|png|webp)$/i)?.[1]
          if(!key)throw Error('谷歌论坛未返回有效的配图编号')
          const prior=uploads.get(key)
          if(prior&&prior.hash!==hash)throw Error('谷歌论坛第 '+(i+1)+' 张图片与第 '+prior.index+' 张编号重复，已停止写入')
          if(!prior)uploads.set(key,{hash,index:i+1})
        }
        const {url}=await cache.use(data,async()=>{
          if(i)await delay(1200)
          for(let attempt=0;;attempt++){
            const {src,retryAfter}=await transfer(i,()=>call('upload',{source:data,index:i+1}))
            if(src){remember(src);return {url:src}}
            if(!retryAfter||retryAfter>120||attempt>=2)throw Error('谷歌论坛上传限流，已保留成功的图片，请稍后重试')
            for(let seconds=Math.ceil(retryAfter)+1;seconds>0;seconds-=10){
              report(40+Math.floor(i*42/images.length),'谷歌论坛上传限流，'+seconds+' 秒后继续第 '+(i+1)+' 张')
              await delay(Math.min(seconds,10)*1000)
            }
          }
        },'body',undefined,hash)
        try{remember(url)}catch(error){await cache.clear();throw error}
        urls.set(marker,url)
      }
      const body=render(urls).markdown
      // Use a fresh numeric suffix even for simultaneous jobs from other devices.
      id=String(Date.now())+String(crypto.getRandomValues(new Uint32Array(1))[0]).padStart(11,'0')
      digest=await proof(title,body)
      report(88,'保存谷歌论坛草稿')
      await call('check',{id,title,body})
      await checkpoint(id,undefined,digest)
      // A lost acknowledgement can still be a committed draft. Always
      // read the same key and never submit again on a network error.
      try{await call('save',{id,title,body})}
      catch(error){
        if(error.pageTimeout){recovery={id,digest,cache};throw error}
        if(/请求过于频繁|未授权此操作|^请登录|^当前账号/.test(error.message))throw error
        saveError=error
      }
    }
    if(!/^[1-9]\d{23}$/.test(id)||!digest)throw Error('缺少谷歌论坛原稿记录，请核对草稿箱')
    report(95,'核对谷歌论坛草稿')
    for(let i=0;i<3;i++){
      if(i)await delay(600*i)
      let draft
      try{draft=await call('verify',{id})}
      catch(error){
        if(error.pageTimeout){
          if(!verifyOnly)recovery={id,digest,cache}
          throw error
        }
        if(/^(请登录|当前账号)|编号或账号不符|草稿类型不符|请求过于频繁|未授权此操作/.test(error.message))throw error
        if(i===2)throw Error(saveError?saveError.message+'，请核对论坛草稿箱':missing)
        continue
      }
      if(await proof(draft.title,draft.body)===digest)break
      if(i===2)throw Error('谷歌论坛草稿内容不符，请核对草稿箱')
    }
    await cache.clear()
    return {url:home+'my/activity/drafts#new_topic_'+id}
  }).catch(async error=>{
    if(!recovery)throw error
    // Reopen the checkpointed key on a fresh, account-bound page. This
    // verification cannot start a second recovery or a second save.
    const {id,digest,cache}=recovery
    const result=await googleForumDraft({...message,verifyOnly:true,receiptId:id,bodyDigest:digest},
      (_,label)=>report(95,label),checkpoint)
    await cache.clear()
    return result
  })
}
