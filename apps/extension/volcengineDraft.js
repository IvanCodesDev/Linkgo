import {AwsClient} from './vendor/aws4fetch.js'
import {articlePicturePlan,imageFile} from './imageData.js'
import {imageXBatch,imageXBody,imageXConflicts,imageXLink,imageXObject,uploadImageX} from './imageX.js'
import {draftDocumentReady,draftScript,withDraftTab} from './draftTabs.js'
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
  const restriction=text=>/安全验证|访问受限|人机验证|请求已被拦截|(?:请求|操作|访问)(?:过于)?频繁|验证码错误|captcha|too many requests|access denied/i.test(text)?403:
    /请先登录|请重新登录|登录后继续|(?:登录|会话|授权).{0,5}(?:过期|失效)|(?:session|login) (?:has )?expired|login required/i.test(text)?401:0
  // The same owner may be quoted in a profile and numeric in a draft.
  // Capture decimal tokens before conversion to a JS number loses precision.
  // Unquoted user IDs must fit a signed 64-bit integer. Reject any already
  // rounded number in browsers without support for the original token.
  function readId(field,value,context){
    if(typeof value!=='number'||!['draft_id','user_id','author_id'].includes(field))return value
    const raw=context?.source
    if(!raw)return Number.isSafeInteger(value)&&value>=0?String(value):null
    if(field==='draft_id')return /^[1-9]\d{0,24}$/.test(raw)?raw:null
    return /^(0|[1-9]\d{0,18})$/.test(raw)&&BigInt(raw)<=9223372036854775807n?raw:null
  }
  if(location.origin!=='https://developer.volcengine.com'||!dashboard&&!/^\/articles\/draft\/?$/.test(location.pathname))return {wrongPage:true}
  const options={credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(identity?7000:23000)}
  if(identity)options.headers={Accept:'application/json'}
  if(data)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  try{
    const response=await fetch(path,options)
    if(response.headers.has('retry-after'))return {status:response.status,retryLater:true}
    if(response.redirected||response.status===206||response.headers.has('content-range'))return {status:response.status,incomplete:true}
    let result=null
    if(response.ok){
      if(path.startsWith('/proxy_tech_api/v1/draft/')&&typeof response.text==='function'){
        result=JSON.parse(await response.text(),readId)
      }else if(identity&&typeof response.text==='function'){
        const text=await response.text()
        try{result=JSON.parse(text,readId)}
        catch{
          const status=restriction(text)
          if(status)return {status}
          return {status:response.status,unreadable:true}
        }
      }else result=await response.json()
    }
    if(result){
      // Proxies can attach an error to stale success data. Inspect only the
      // envelope, never the article text, and discard all data on a conflict.
      const hint=restriction([result.err_msg,result.message,result.Message,result.status_msg,result.errorMsg,result.error,result.msg,result.errmsg]
        .filter(x=>typeof x==='string').join(' '))
      const rows=[result,result.data,result.data?.article_info].filter(row=>row&&typeof row==='object'&&!Array.isArray(row))
      const codes=rows.flatMap(row=>[row.err_no,row.errno,row.code,row.Code,row.errorCode,row.error_code,row.statusCode,row.status_code])
        .filter(x=>typeof x==='string'||typeof x==='number').map(Number).filter(Number.isSafeInteger)
      // A challenge overrides retries. A gateway failure overrides a stale
      // sign-in prompt, including when the SSO helper page is doing the read.
      const blocked=codes.find(n=>[403,429,451].includes(n))||(hint===403?403:0)
      const gateway=codes.find(n=>n>=500&&n<600)
      const code=blocked||gateway||(hint===401||codes.includes(401)?401:codes.find(n=>n>=400))
      const present=v=>v&&v!=='0'&&(typeof v!=='object'||Object.keys(v).length)
      const failed=rows.some(row=>[row.success,row.ok].some(v=>[false,0,'0','false'].includes(v))||
        [row.error,row.errors].some(present)||row.err_no!==undefined&&![0,'0'].includes(row.err_no)||
        [row.errno,row.errorCode,row.error_code].some(n=>n!=null&&!['',0,'0'].includes(n)))
      if(code||failed||![0,'0'].includes(result.err_no)){
        if(path==='/proxy_tech_api/v1/draft/publish'&&result.data?.article_info?.draft_id)
          return {status:response.status,uncertain:true}
        const err_no=code??(Number.isSafeInteger(result.err_no)?result.err_no:undefined)
        return {status:response.status,result:{err_no,error:Boolean(failed)}}
      }
      if(identity){
        const value=result.data?.user_id
        const id=Number.isSafeInteger(value)?String(value):value
        return {status:response.status,result:{err_no:0,data:{user_id:typeof id==='string'&&/^\d{1,25}$/.test(id)?id:null}}}
      }
    }
    return {status:response.status,result}
  }catch(error){return {timeout:error.name==='TimeoutError'}}
}

// A frozen tab may never run its script or deliver the fetch timeout. Bound
// that gap in the worker, too. This is exclusively a read-only profile call.
async function readAccountPage(tab){
  let timeout
  try{
    const frames=await Promise.race([
      chrome.scripting.executeScript({target:{tabId:tab.id},injectImmediately:true,
        func:communityRequest,args:['/api/fe/v1/user',null]}).catch(()=>[]),
      new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),9000)})
    ])
    if(!frames)throw Object.assign(Error('火山引擎账号页面未响应，请稍后重试'),{unresponsive:true})
    return frames[0]?.result
  }finally{clearTimeout(timeout)}
}

async function api(tab,stage,path,data){
  const save=path==='/proxy_tech_api/v1/draft/publish'
  const identity=path==='/api/fe/v1/user'
  // The editor calls its autosave endpoint "draft/publish". Never use
  // article/publish, nor replay an ambiguous draft creation.
  let result
  for(let i=0;i<3;i++){
    const response=identity?await readAccountPage(tab):
      (await draftScript({target:{tabId:tab.id},func:communityRequest,args:[path,data??null]},30000,
        save?uncertain:'火山引擎'+stage+'未响应，请稍后重试').catch(error=>{
        // An unresponsive renderer cannot handle a second request. Keep
        // the pending marker for a dispatched save and leave it read-only.
        if(error.pageTimeout)throw error
        return []
      }))[0]?.result
    if(response?.wrongPage)throw new Error('火山引擎写作页未就绪')
    const status=response?.status
    if(response?.uncertain)throw Error(uncertain)
    if(response?.retryLater&&!save){
      throw Object.assign(Error('火山引擎'+stage+'暂不可用（HTTP '+status+'），请稍后重试'),{backoff:true})
    }
    if(status===401)throw new Error(login)
    if(response?.incomplete)throw Error(save?uncertain:'火山引擎'+stage+'返回内容不完整，请稍后重试')
    if(identity&&response?.timeout&&i>=1)throw Error('火山引擎账号页面未响应，请稍后重试')
    if(identity&&response?.unreadable){
      if(i===2)throw Object.assign(Error('火山引擎暂未返回有效的登录状态，请稍后重试'),{unreadable:true})
      await new Promise(resolve=>setTimeout(resolve,600*(i+1)))
      continue
    }
    if(response?.result){
      result=response.result
      if(save&&result.data?.article_info?.draft_id&&(![0,'0'].includes(result.err_no)||Number(result.code)>=400))
        throw Error(uncertain)
      if(Number(result.err_no)===401||Number(result.code)===401)throw new Error(login)
      if(identity&&[result.err_no,result.code].some(n=>Number(n)>=400&&Number(n)<500))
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
    if(save||i===2||status<500){
      const cause=status?'（HTTP '+status+'）':response?.timeout?'超时':'连接中断'
      throw Object.assign(new Error('火山引擎'+stage+cause),{gateway:status>=500&&status<600})
    }
    await new Promise(resolve=>setTimeout(resolve,600*(i+1)))
  }
  if(result?.success===false||result?.error||Number(result?.code)>=400&&Number(result?.code)<600){
    if(identity)throw new Error('火山引擎社区未返回有效账号，暂未提交，请稍后重试')
    throw new Error(save?uncertain:'火山引擎'+stage+'未返回有效数据')
  }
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
  // A positive ID, an explicit guest (null) and an unavailable response
  // (undefined) mean different things to the writer that requested a check.
  return withDraftTab(site+'/',async tab=>{
    for(let i=0;i<24;i++){
      await new Promise(resolve=>setTimeout(resolve,350))
      const page=await chrome.tabs.get(tab.id)
      if(!page.url||page.pendingUrl||page.url==='about:blank')continue
      if(loginRedirect(page))return null
      const url=new URL(page.url)
      if(url.origin!==site||url.pathname!=='/')return
      if(!await draftDocumentReady(tab.id,page,site))continue
      const {status,result,retryLater,incomplete}=await readAccountPage(tab)||{}
      if(retryLater||incomplete)return
      if(status===401||Number(result?.err_no)===401||Number(result?.code)===401)return null
      if(status!==200||![0,'0'].includes(result?.err_no)||Number(result.code)>=400||result.error||result.success===false)return
      const id=userId(result.data?.user_id)
      if(validId(id))return id
      if(id==='0')return null
      return
    }
  })
}

async function account(tab,initial,report){
  let user,explicitSignOut=false
  try{
    // A newly opened writer can answer as a guest before SSO settles.
    // Only retry this initial read. Never retry the write or switch users
    // between upload and save.
    for(const delay of initial?[0,900,2100]:[0]){
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay))
      try{
        user=await api(tab,'检查登录状态','/api/fe/v1/user')
        explicitSignOut=false
      }
      catch(error){
        if(error.message!==login)throw error
        explicitSignOut=true
        user={user_id:0}
      }
      const id=userId(user?.user_id)
      if(validId(id))return id
    }
  }catch(error){
    if(error.backoff)throw error
    if(initial&&error.unreadable)return confirmHandoff(tab,report,error)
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
  if(String(user?.user_id)==='0'){
    if(initial&&!explicitSignOut)return confirmHandoff(tab,report,Error('火山引擎社区账号暂时无法核对，尚未提交，请稍后重试'))
    throw new Error(login)
  }
  throw new Error('火山引擎社区未返回有效账号，暂未提交，请稍后重试')
}

// A new SPA tab can report user_id=0 before the community finishes SSO.
// A fresh home page can finish that handoff, but a guest writer must
// independently confirm the very same account before any upload or save.
async function confirmHandoff(tab,report,failure){
  report(35,'等待火山引擎写作页与社区账号同步')
  const home=await dashboardAccount().catch(()=>undefined)
  const current=await chrome.tabs.get(tab.id)
  if(home===null||loginRedirect(current))throw Error(login)
  if(!home||current.pendingUrl||!current.url)throw failure
  const url=new URL(current.url)
  if(url.origin!==site||!/^\/articles\/draft\/?$/.test(url.pathname))throw failure
  report(36,'复查火山引擎写作页账号')
  let user
  try{user=await api(tab,'复查写作页账号','/api/fe/v1/user')}
  catch(error){
    if(!error.unresponsive)throw error
    // Closing the helper can leave the original writer suspended before
    // the next GET even starts. Repeating the script in that tab can hang
    // again. Only the initial handshake may ask for a fresh, empty writer.
    const page=await chrome.tabs.get(tab.id)
    if(loginRedirect(page))throw Error(login)
    if(page.active||page.pendingUrl||page.url!==current.url)throw error
    throw Object.assign(error,{handoff:home})
  }
  return checkedOwner(user,home)
}

function checkedOwner(user,home){
  const id=userId(user?.user_id)
  if(!validId(id))throw Error('火山引擎社区与写作页账号尚未同步，尚未提交，请稍后重试')
  if(id!==home)throw Error('火山引擎账号已切换，请确认后重试')
  return id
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
  // Volcengine expects the cover in the article, not a separate attachment.
  const render=articlePicturePlan('火山引擎',{html:message.html??'',markdown:message.markdown,images})
  const age=Date.now()-saved?.startedAt
  const resume=age>=0&&age<30*60*1000
  const objects=new Map(),resolved=new Map()
  const {uploaded,reserved}=imageXBatch(resume?saved.uploaded:null,'tlddhu82om')
  const startedAt=resume?saved.startedAt:Date.now()
  for(const [i,{marker,source}] of images.entries()){
    const position=(i+1)+'/'+images.length
    const percent=40+Math.floor(44*i/images.length)
    try{
      const hash=await digest(source)
      if(!imageXObject(uploaded[hash],'tlddhu82om')){
        report(percent,'上传图片 '+position)
        const file=await imageFile(source,{portable:true,maxBytes:5*1024*1024})
        if(!file.size)throw new Error('图片为空')
        uploaded[hash]=await uploadImageX(file,{session,reserved,platform:'火山引擎',serviceId:'tlddhu82om',getClient:()=>getClient(tab),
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
  // Refresh expired or conflicting links. Do not expand the markers until all
  // occurrences (including a reused cover) can share the same fresh link.
  const conflicts=imageXConflicts(resolved)
  for(const [uri,entry] of resolved){
    if(!conflicts.has(uri)&&mediaLinkReady(new URL(entry.link)))continue
    report(84,'更新图片链接 '+entry.position)
    try{entry.link=await pictureAddress(tab,uri,()=>report(84,'等待图片链接 '+entry.position))}
    catch(error){
      if(error.message===login)throw error
      throw Error('火山引擎第 '+entry.position+' 张图片：'+error.message.replace(/^火山引擎/,''))
    }
  }
  if(imageXConflicts(resolved).size)throw Error('火山引擎图片链接重复，请重试此平台')
  const links=new Map()
  for(const [marker,uri] of objects)links.set(marker,resolved.get(uri).link)
  const body=render(links).markdown
  return {body,uploaded,startedAt,resolved}
}

async function verify(tab,{id,expected,version},title,report,original,excerpt,owner){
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
    else if([draft.user_id,draft.author_id].some(author=>author!=null&&userId(author)!==owner))
      throw Error(uncertain+'。草稿作者不符')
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
  const open=expected=>withDraftTab(writer,async tab=>{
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
      if(/^\/articles\/draft\/?$/.test(current.pathname)&&await draftDocumentReady(tab.id,page,site)){
        const user=expected?checkedOwner(await api(tab,'复查写作页账号','/api/fe/v1/user'),expected):await account(tab,true,report)
        return distribute(tab,message,title,report,recordId,user)
      }
    }
    throw new Error('火山引擎写作页未就绪')
  })
  try{return await open()}
  catch(error){
    // Only a positive home ID and an unresponsive, untouched writer
    // qualify. A second timeout or any post-upload failure goes to the UI.
    if(!error.unresponsive||!validId(error.handoff))throw error
    report(37,'重新打开火山引擎写作页并核对账号')
    return open(error.handoff)
  }
}

async function distribute(tab,message,title,report,recordId,user){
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
    return verify(tab,receipt,title,report,message.markdown,message.excerpt,user)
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
  return verify(tab,receipt,title,report,message.markdown,message.excerpt,user)
}
