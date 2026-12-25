import {AwsClient} from './vendor/aws4fetch.js'
import {imageData} from './imageData.js'
import {uploadImageX} from './imageX.js'
import {draftDocumentReady,withDraftTab} from './draftTabs.js'
import {bindDraftAccount} from './uploadCache.js'

const site='https://developer.volcengine.com'
const login='请登录火山引擎开发者社区后继续分发'
const uncertain='火山引擎未确认保存，请先核对平台草稿箱'
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,24}$/.test(id)
// Volcengine rewrites image alt text to "picture.image" and re-signs
// uploaded images. Compare the actual ImageX object at each image position.
export function volcengineBody(text,legacy=false){
  const slots=new Map()
  const slot=key=>{
    if(!slots.has(key))slots.set(key,slots.size)
    return 'volc-image:'+slots.get(key)
  }
  let body=text.replace(/\r\n?/g,'\n').replace(/\n$/,'')
  const image=/!\[(?:\\.|[^\]\\\n])*\]\((?:<)?(https:\/\/p\d+-volc-community(?:-sign)?\.byteimg\.com\/tos-cn-i-tlddhu82om\/([\w.-]+)(?:~[^\s?>)]*)?(?:\?[^\s>)]*)?|linkgoasset[a-f0-9]{32})(?:>)?(?:[ \t]+"[^"\n]*")?\)/g
  return body.replace(image,(match,url,id)=>{
    if(legacy)return '![]('+slot(id||url)+')'
    return id?'![](volc-image:'+id+')':match
  })
}
async function digest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')
}

// Run in the isolated world on the editor's own origin so that requests
// see the same first-party login session as the author.
export async function communityRequest(path,data){
  if(location.origin!=='https://developer.volcengine.com'||!/^\/articles\/draft\/?$/.test(location.pathname))return {wrongPage:true}
  const options={credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(23000)}
  if(data)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  try{
    const response=await fetch(path,options)
    return {status:response.status,result:response.ok?await response.json():null}
  }catch(error){return {timeout:error.name==='TimeoutError'}}
}

async function api(tab,stage,path,data){
  const save=path==='/proxy_tech_api/v1/draft/publish'
  // The editor calls its autosave endpoint "draft/publish". Never use
  // article/publish, nor replay an ambiguous draft creation.
  let result
  for(let i=0;i<3;i++){
    const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:communityRequest,args:[path,data??null]}).catch(()=>[])
    const response=frame?.result
    if(response?.wrongPage)throw new Error('火山引擎写作页未就绪')
    const status=response?.status
    if(status===401)throw new Error(login)
    if(response?.result){
      result=response.result
      if(Number(result.err_no)===401||Number(result.code)===401)throw new Error(login)
      // Some endpoints report a gateway failure inside a successful HTTP
      // response. Treat that like HTTP 5xx for reads only. Never replay a save.
      const code=Number(result.err_no??result.code)
      if(code<500||code>599||!Number.isInteger(code))break
      if(save)throw new Error(uncertain)
      if(i===2)throw new Error('火山引擎'+stage+'暂时不可用（返回码 '+code+'），请稍后重试')
      await new Promise(resolve=>setTimeout(resolve,1000*(i+1)))
      continue
    }
    if(save&&![400,403,413,422,429].includes(status))throw new Error(uncertain)
    if(save||i===2||status<500&&status!==429){
      const cause=status?'（HTTP '+status+'）':response?.timeout?'超时':'连接中断'
      throw new Error('火山引擎'+stage+cause)
    }
    await new Promise(resolve=>setTimeout(resolve,600*(i+1)))
  }
  if(result?.err_no!==0){
    if(!Number.isInteger(result?.err_no))throw new Error(save?uncertain:'火山引擎'+stage+'未返回有效数据')
    throw new Error('火山引擎'+stage+'失败（返回码 '+result.err_no+'）')
  }
  return result.data
}

async function account(tab,initial=false){
  let user
  try{
    // A newly opened writer can answer as a guest before SSO settles.
    // Only retry this initial read. Never retry the write or switch users
    // between upload and save.
    for(const delay of initial?[0,900,2100]:[0]){
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay))
      try{user=await api(tab,'检查登录状态','/api/fe/v1/user')}
      catch(error){
        if(error.message!==login)throw error
        user={user_id:0}
      }
      if(validId(String(user?.user_id)))return String(user.user_id)
    }
  }catch(error){
    // A signed-out SPA may return 500 before redirecting. Keep the service
    // error if the editor remains on-site. This never replays a write.
    if(/暂时不可用|连接中断|HTTP 5\d\d|未就绪/.test(error.message)){
      for(let i=0;i<8;i++){
        const page=await chrome.tabs.get(tab.id).catch(()=>null)
        if(!page)break
        if(i===7&&loginRedirect(page))throw new Error(login)
        await new Promise(resolve=>setTimeout(resolve,500))
      }
    }
    throw error
  }
  if(String(user?.user_id)==='0')throw new Error(login)
  throw new Error('火山引擎社区未返回有效账号，暂未提交，请稍后重试')
}

function loginRedirect(page){
  const address=page.pendingUrl||page.url||''
  return /^https:\/\/(?:signin\.volcengine\.com\/auth\/login|developer\.volcengine\.com\/(?:signin|login))(?:[/?#]|$)/.test(address)
}

async function getClient(tab){
  const token=await api(tab,'获取图片凭证','/api/fe/v1/image/get-token?app_id=3569')
  if(!token?.access_key_id||!token.secret_access_key||!token.session_token)throw new Error('火山引擎图片凭证不完整')
  return new AwsClient({accessKeyId:token.access_key_id,secretAccessKey:token.secret_access_key,
    sessionToken:token.session_token,service:'imagex',region:'cn-north-1'})
}

async function prepareImages(tab,message,key,saved,report){
  const session={}
  const images=message.images||[]
  let body=message.markdown
  const resume=Date.now()-saved?.startedAt<30*60*1000
  const uploaded=resume?saved.uploaded||{}:{}
  const startedAt=resume?saved.startedAt:Date.now()
  for(const [i,{marker,source}] of images.entries()){
    if(!marker||!body.includes(marker))throw new Error('火山引擎稿件缺少图片位置')
    const position=(i+1)+'/'+images.length
    const percent=40+Math.floor(44*i/images.length)
    try{
      const hash=await digest(source)
      if(!uploaded[hash]){
        report(percent,'上传图片 '+position)
        const data=await imageData(source,{portable:true,maxBytes:5*1024*1024})
        const file=await (await fetch(data)).blob()
        if(!file.size)throw new Error('图片为空')
        uploaded[hash]=await uploadImageX(file,{session,platform:'火山引擎',serviceId:'tlddhu82om',getClient:()=>getClient(tab),
          refreshing:()=>report(percent,'重新申请图片地址 '+position)})
        await chrome.storage.local.set({[key]:{uploaded,startedAt}})
      }else report(percent,'复用已上传图片 '+position)
      report(percent,'核对图片链接 '+position)
      const query=new URLSearchParams({uri:uploaded[hash],app_id:'3569'})
      const info=await api(tab,'获取图片链接','/api/fe/v1/image/get-url?'+query)
      const src=info?.main_url
      if(!src||!/^https:\/\//i.test(src))throw new Error('未返回有效图片地址')
      const url=new URL(src)
      if(url.username||url.password)throw new Error('图片地址无效')
      const link=url.href.replaceAll('(','%28').replaceAll(')','%29')
      body=body.replaceAll(marker,()=>link)
    }catch(error){
      if(error.message===login)throw error
      throw new Error('火山引擎第 '+position+' 张图片：'+error.message.replace(/^火山引擎/,''))
    }
  }
  if(/linkgoasset[a-f0-9]{32}/.test(body))throw new Error('火山引擎正文中还有未上传的图片')
  return {body,uploaded,startedAt}
}

async function verify(tab,{id,expected,version},title,report,original,excerpt){
  if(!validId(id)||!expected)throw new Error(uncertain)
  report(95,'核对火山引擎草稿')
  let reason
  for(let attempt=0;attempt<3;attempt++){
    if(attempt)await new Promise(resolve=>setTimeout(resolve,800*attempt))
    let draft
    try{draft=await api(tab,'读取草稿','/proxy_tech_api/v1/draft/get',{draft_id:id})}
    catch(error){
      if(error.message===login)throw error
      throw new Error(uncertain+'。'+error.message)
    }
    const content=draft?.content
    if(draft?.draft_id!==id)reason='草稿编号不匹配'
    else if(draft.title!==title)reason='草稿标题不匹配'
    else if(!content||typeof content!=='string')reason='尚未读取到正文'
    else if(await digest(volcengineBody(content))===expected||
      (!version&&volcengineBody(content,true)===volcengineBody(original,true))){
      const compact=value=>String(value??'').trim().replace(/\s+/g,' ')
      const mismatch=excerpt&&compact(draft.summary)!==compact(excerpt)
      return {url:site+'/articles/draft/'+id,...(mismatch?{excerptMismatch:true}:{})}
    }else{
      const lines=volcengineBody(content,true).split('\n')
      const before=volcengineBody(original,true).split('\n')
      const ix=before.findIndex((line,i)=>line!==lines[i])
      reason=ix<0?'图片地址或文末不匹配':'第 '+(ix+1)+' 行不匹配（原稿 '+before[ix].length+' 字，草稿 '+(lines[ix]?.length||0)+' 字）'
    }
  }
  throw new Error(uncertain+'。草稿编号 '+id+'。'+reason)
}

export async function volcengineDraft(message,report){
  const title=message.title.trim()
  if(!title||title.length>50)throw new Error('火山引擎文章标题需为 1 至 50 个字符')
  if(!message.markdown?.trim()||message.markdown.length>100000)throw new Error('火山引擎正文需为 1 至 100000 个字符')
  report(34,'检查火山引擎登录状态')
  const writer=site+'/articles/draft'
  return withDraftTab(writer,async tab=>{
    let signInPolls=0
    for(let i=0;i<120;i++){
      await new Promise(resolve=>setTimeout(resolve,300))
      const page=await chrome.tabs.get(tab.id)
      // A sign-in handoff may immediately return to the writer. Chrome
      // can also omit the URL while a cross-origin page is committing.
      if(loginRedirect(page)){
        if(++signInPolls>=16)throw new Error(login)
        continue
      }
      signInPolls=0
      if(!page.url||page.pendingUrl||page.url==='about:blank')continue
      const current=new URL(page.url)
      if(current.origin!==site)throw new Error(login)
      // Tracking query parameters and slow secondary assets are irrelevant
      // to same-origin requests. Never use a different article's editor.
      if(/^\/articles\/draft\/?$/.test(current.pathname)&&await draftDocumentReady(tab.id,page,site))
        return distribute(tab,message,title,report)
    }
    throw new Error('火山引擎写作页未就绪')
  })
}

async function distribute(tab,message,title,report){
  const user=await account(tab,true)
  await bindDraftAccount('volcengine',message.taskId,user,message.verifyOnly)
  const key='volcengine-draft:'+user+':'+message.taskId
  const saved=(await chrome.storage.local.get(key))[key]
  if(saved?.id)return verify(tab,saved,title,report,message.markdown,message.excerpt)
  if(message.verifyOnly||saved?.pending&&!message.confirmedNoDraft)throw new Error(uncertain)
  const {body:content,uploaded,startedAt}=await prepareImages(tab,message,key,saved,report)
  if(content.length>100000)throw new Error('火山引擎正文含图片链接超过 100000 个字符')
  if(await account(tab)!==user)throw new Error('火山引擎账号已切换，请确认后重试')
  report(87,'保存火山引擎草稿')
  const expected=await digest(volcengineBody(content))
  await chrome.storage.local.set({[key]:{pending:true,expected,uploaded,startedAt}})
  let created
  try{
    created=await api(tab,'保存草稿','/proxy_tech_api/v1/draft/publish',{article_info:{title,content,...(message.excerpt?{summary:message.excerpt}:{}),en_title:'',en_content:''}})
  }catch(error){
    if(error.message!==uncertain)await chrome.storage.local.set({[key]:{uploaded,startedAt}})
    throw error
  }
  const id=created?.article_info?.draft_id
  if(!validId(id))throw new Error(uncertain)
  const receipt={id,expected,version:2}
  await chrome.storage.local.set({[key]:receipt}).catch(()=>{throw new Error(uncertain)})
  return verify(tab,receipt,title,report,message.markdown,message.excerpt)
}
