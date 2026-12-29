import {AwsClient} from './vendor/aws4fetch.js'
import {imageData,insertMarkdownImage} from './imageData.js'
import {imageXBody,imageXLink,imageXObject,uploadImageX} from './imageX.js'
import {draftDocumentReady,withDraftTab} from './draftTabs.js'
import {bindDraftAccount,mediaLinkReady} from './uploadCache.js'

const site='https://developer.volcengine.com'
const login='请登录火山引擎开发者社区后继续分发'
const uncertain='火山引擎未确认保存，请先核对平台草稿箱'
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,24}$/.test(id)
const userId=value=>typeof value==='string'||Number.isSafeInteger(value)?String(value):''
// Volcengine rewrites image alt text to "picture.image" and re-signs
// uploaded images. Compare the actual ImageX object at each image position.
export function volcengineBody(text,legacy=false){
  return imageXBody(text,'volcengine',legacy)
}
async function digest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')
}

// Run in the isolated world on the editor's own origin so that requests
// see the same first-party login session as the author.
export async function communityRequest(path,data){
  const identity=path==='/api/fe/v1/user'&&data==null
  const dashboard=identity&&location.pathname==='/'
  if(location.origin!=='https://developer.volcengine.com'||!dashboard&&!/^\/articles\/draft\/?$/.test(location.pathname))return {wrongPage:true}
  const options={credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(23000)}
  if(identity)options.headers={Accept:'application/json'}
  if(data)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  try{
    const response=await fetch(path,options)
    if(!response.ok&&response.headers.has('retry-after'))return {status:response.status,retryLater:true}
    const result=response.ok?await response.json():null
    if(identity&&result){
      // Account checks need no profile fields other than the identifier.
      return {status:response.status,result:{err_no:result.err_no,code:result.code,
        success:result.success,error:!!result.error,data:{user_id:result.data?.user_id}}}
    }
    return {status:response.status,result}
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
      if(path==='/api/fe/v1/user'&&[result.err_no,result.code].some(n=>Number(n)>=400&&Number(n)<500))
        throw new Error('火山引擎暂时拒绝检查登录状态，请稍后重试')
      // Some endpoints report a gateway failure inside a successful HTTP
      // response. Treat that like HTTP 5xx for reads only. Never replay a save.
      const code=[result.err_no,result.code].map(Number).find(n=>Number.isInteger(n)&&n>=500&&n<600)
      if(!code)break
      if(save)throw new Error(uncertain)
      if(i===2)throw Object.assign(new Error('火山引擎'+stage+'暂时不可用（返回码 '+code+'），请稍后重试'),{gateway:true})
      await new Promise(resolve=>setTimeout(resolve,1000*(i+1)))
      continue
    }
    if(save&&![400,403,413,422,429].includes(status))throw new Error(uncertain)
    if(save||i===2||status<500||response?.retryLater){
      const cause=status?'（HTTP '+status+'）':response?.timeout?'超时':'连接中断'
      throw Object.assign(new Error('火山引擎'+stage+cause),{gateway:status>=500&&status<600&&!response?.retryLater})
    }
    await new Promise(resolve=>setTimeout(resolve,600*(i+1)))
  }
  if(path==='/api/fe/v1/user'&&(result?.success===false||result?.error))
    throw new Error('火山引擎社区未返回有效账号，暂未提交，请稍后重试')
  if(result?.err_no!==0&&result?.err_no!=='0'){
    if(!Number.isInteger(result?.err_no))throw new Error(save?uncertain:'火山引擎'+stage+'未返回有效数据')
    throw new Error('火山引擎'+stage+'失败（返回码 '+result.err_no+'）')
  }
  return result.data
}

// The community home page can finish its own SSO handoff when the editor
// repeatedly gets a gateway error. Only read a fresh ID there. Never reuse
// a cached login indicator, send article data or accept a guest as evidence.
async function dashboardAccount(){
  return withDraftTab(site+'/',async tab=>{
    for(let i=0;i<24;i++){
      await new Promise(resolve=>setTimeout(resolve,350))
      const page=await chrome.tabs.get(tab.id)
      if(!page.url||page.pendingUrl||page.url==='about:blank')continue
      const url=new URL(page.url)
      if(url.origin!==site||url.pathname!=='/')return
      if(!await draftDocumentReady(tab.id,page,site))continue
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:communityRequest,args:['/api/fe/v1/user',null]})
      const {status,result}=frame?.result||{}
      if(status!==200||![0,'0'].includes(result?.err_no)||Number(result.code)>=400||result.error||result.success===false)return
      const id=userId(result.data?.user_id)
      if(validId(id))return id
      return
    }
  })
}

async function account(tab,initial,report){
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
      const id=userId(user?.user_id)
      if(validId(id))return id
    }
  }catch(error){
    // A signed-out SPA may return 500 before redirecting. Keep the service
    // error if the editor remains on-site. This never replays a write.
    if(error.gateway||/连接中断|HTTP 5\d\d|未就绪/.test(error.message)){
      for(let i=0;i<8;i++){
        const page=await chrome.tabs.get(tab.id).catch(()=>null)
        if(!page)throw error
        if(i===7&&loginRedirect(page))throw new Error(login)
        await new Promise(resolve=>setTimeout(resolve,500))
      }
      if(error.gateway){
        report(initial?35:86,'通过火山引擎社区首页复查账号')
        const id=await dashboardAccount().catch(()=>null)
        const page=await chrome.tabs.get(tab.id).catch(()=>null)
        if(page&&loginRedirect(page))throw new Error(login)
        if(id&&page?.url&&!page.pendingUrl){
          const current=new URL(page.url)
          if(current.origin===site&&/^\/articles\/draft\/?$/.test(current.pathname))return id
        }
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

async function pictureAddress(tab,uri,waiting){
  const query=new URLSearchParams({uri,app_id:'3569'})
  for(let i=0;i<3;i++){
    if(i){
      waiting()
      await new Promise(resolve=>setTimeout(resolve,600*i))
    }
    const info=await api(tab,'获取图片链接','/api/fe/v1/image/get-url?'+query)
    const link=imageXLink(info,uri)
    if(link)return link
  }
  throw new Error('图片已上传，仍未取得可用链接，请重试此平台')
}

async function prepareImages(tab,message,key,saved,report){
  const session={}
  const images=message.images||[]
  let body=message.markdown
  const age=Date.now()-saved?.startedAt
  const resume=age>=0&&age<30*60*1000
  const objects=new Map(),resolved=new Map()
  const uploaded=resume?saved.uploaded||{}:{}
  const startedAt=resume?saved.startedAt:Date.now()
  for(const [i,{marker,source}] of images.entries()){
    if(!marker||!body.includes(marker))throw new Error('火山引擎稿件缺少图片位置')
    const position=(i+1)+'/'+images.length
    const percent=40+Math.floor(44*i/images.length)
    try{
      const hash=await digest(source)
      if(!imageXObject(uploaded[hash],'tlddhu82om')){
        report(percent,'上传图片 '+position)
        const data=await imageData(source,{portable:true,maxBytes:5*1024*1024})
        const file=await (await fetch(data)).blob()
        if(!file.size)throw new Error('图片为空')
        uploaded[hash]=await uploadImageX(file,{session,platform:'火山引擎',serviceId:'tlddhu82om',getClient:()=>getClient(tab),
          refreshing:()=>report(percent,'重新申请图片地址 '+position)})
        await chrome.storage.local.set({[key]:{uploaded,startedAt}})
      }else report(percent,'复用已上传图片 '+position)
      const uri=uploaded[hash]
      if(!resolved.has(uri)){
        report(percent,'核对图片链接 '+position)
        const link=await pictureAddress(tab,uri,()=>report(percent,'等待图片链接 '+position))
        resolved.set(uri,{link,position})
      }
      objects.set(marker,uri)
    }catch(error){
      if(error.message===login)throw error
      throw new Error('火山引擎第 '+position+' 张图片：'+error.message.replace(/^火山引擎/,''))
    }
  }
  // Refresh only expired objects. Do not expand the markers until all
  // occurrences (including a reused cover) can share the same fresh link.
  for(const [uri,entry] of resolved){
    if(mediaLinkReady(new URL(entry.link)))continue
    report(84,'更新图片链接 '+entry.position)
    try{entry.link=await pictureAddress(tab,uri,()=>report(84,'等待图片链接 '+entry.position))}
    catch(error){
      if(error.message===login)throw error
      throw Error('火山引擎第 '+entry.position+' 张图片：'+error.message.replace(/^火山引擎/,''))
    }
  }
  for(const [marker,uri] of objects)body=insertMarkdownImage(body,marker,resolved.get(uri).link)
  if(/linkgoasset[a-f0-9]{32}/.test(body))throw new Error('火山引擎正文中还有未上传的图片')
  return {body,uploaded,startedAt,resolved}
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

export async function volcengineDraft(message,report,recordId){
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
        return distribute(tab,message,title,report,recordId)
    }
    throw new Error('火山引擎写作页未就绪')
  })
}

async function distribute(tab,message,title,report,recordId){
  const user=await account(tab,true,report)
  await bindDraftAccount('volcengine',message.taskId,user,message.verifyOnly)
  const key='volcengine-draft:'+user+':'+message.taskId
  const saved=(await chrome.storage.local.get(key))[key]
  const pinned=message.receiptId
  if(pinned&&saved?.id&&saved.id!==pinned)throw Error('火山引擎草稿编号不一致，已停止核对')
  if(saved?.id||pinned){
    const id=saved?.id||pinned
    if(!validId(id)||!saved?.expected||(!saved.id&&!saved.pending))throw Error(uncertain)
    // The job may have captured the ID just before a worker shutdown or
    // storage failure. Pair it only with this account's pre-submit proof.
    const receipt=saved.id?saved:{id,expected:saved.expected,version:2}
    await recordId?.(id)
    if(!saved.id)await chrome.storage.local.set({[key]:receipt}).catch(()=>{})
    return verify(tab,receipt,title,report,message.markdown,message.excerpt)
  }
  if(message.verifyOnly||saved?.pending&&!message.confirmedNoDraft)throw new Error(uncertain)
  const {body:content,uploaded,startedAt,resolved}=await prepareImages(tab,message,key,saved,report)
  if(content.length>100000)throw new Error('火山引擎正文含图片链接超过 100000 个字符')
  if(await account(tab,false,report)!==user)throw new Error('火山引擎账号已切换，请确认后重试')
  for(const {link,position} of resolved.values()){
    if(!mediaLinkReady(new URL(link)))throw Error('火山引擎第 '+position+' 张图片链接已过期，请重试此平台')
  }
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
  // The job checkpoint has a session fallback. Pin the ID before the
  // readback so a network failure here can only lead to a read-only retry.
  await recordId?.(id)
  try{await chrome.storage.local.set({[key]:receipt})}
  catch{if(!recordId)throw new Error(uncertain)}
  return verify(tab,receipt,title,report,message.markdown,message.excerpt)
}
