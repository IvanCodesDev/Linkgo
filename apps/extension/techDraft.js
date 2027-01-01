import {checkIdentity} from './accountStatus.js'
import {draftDocumentReady,draftScript,withDraftTab,withUploadTab} from './draftTabs.js'
import {techSites} from './techSites.mjs'
import {draftLink,validDigestId} from './draftLinks.mjs'
import {bindDraftAccount,checkedArticleUploads,imageDigest,mediaLinkReady,uploadCache} from './uploadCache.js'
import {imageData,markdownImageAddress} from './imageData.js'
import {techRequest} from './techRequest.js'
import {readTechAccount,techAccount} from './techAccount.js'
import {modelscopeContent} from './modelscopeContent.js'

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const login=name=>new Error('请登录'+name+'后继续分发')
const marker=/^linkgoasset[a-f0-9]{32}$/
const bodyMarker=/linkgoasset[a-f0-9]{32}/g
const pending=(name,detail)=>Object.assign(new Error(name+'未确认保存，请核对草稿箱。'+detail),{needsCheck:true})
function idOf(platform,value){
  if(typeof value!=='string'&&!Number.isSafeInteger(value))return
  const id=String(value)
  if(validDigestId(platform,id))return id
}

// Keep only a digest in the durable receipt. Reopening a rich document
// can reassign node IDs. Preserve list group membership (including separate
// restarts), not the particular random value assigned to each group.
function sortedFields(_key,value){
  if(!value||typeof value!=='object'||Array.isArray(value))return value
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]))
}

async function fingerprint(platform,title,content,cover,previous){
  if(typeof content!=='string'||!content.trim())return
  const hash=text=>imageDigest(JSON.stringify([platform,title,text,cover||'']))
  const body=content.replace(/\r\n?/g,'\n').replace(/^\n+|\n+$/g,'')
  if(platform!=='modelscope')return hash(body)
  const tree=JSON.parse(body)
  if(!Array.isArray(tree)||tree[0]!=='root'||tree.length<3)return
  const groups=new Map()
  let transient=false
  const canonical=JSON.stringify(tree,function(key,value){
    const fields=sortedFields(key,value)
    if(key==='1'&&Array.isArray(this)&&typeof fields?.uuid==='string'){
      delete fields.uuid
      transient=true
    }
    if(key==='list'&&typeof fields?.listId==='string'&&fields.listId){
      if(!groups.has(fields.listId))groups.set(fields.listId,groups.size+1)
      fields.listId=groups.get(fields.listId)
      transient=true
    }
    return fields
  })
  const digest=await hash(canonical)
  // Receipts created before this normalization still require the exact
  // original IDs. Never overwrite them or send a second save for a mismatch.
  if(previous&&previous!==digest&&transient)return hash(JSON.stringify(tree,sortedFields))
  return digest
}

function mediaUrl(platform,value){
  const domains={cnblogs:/(^|\.)cnblogs\.com$/,modelscope:/(^|\.)(modelscope\.cn|aliyuncs\.com)$/,
    aistudio:/(^|\.)(bcebos\.com|baidu\.com|bdstatic\.com)$/}
  try{
    const url=new URL(value)
    if(url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&domains[platform].test(url.hostname)&&mediaLinkReady(url)&&
      ![...url.searchParams.keys()].some(key=>/token|credential|signature|authorization|accesskey|secret|^(?:x-orig-)?(?:sign|authkey)$|^auth_key$/i.test(key)))
      return url.href
  }catch{/* An error message is not an image address. */}
  throw Error('平台没有返回可用的图片地址')
}

async function ready(tab,platform,site){
  for(let i=0;i<80;i++){
    const page=await chrome.tabs.get(tab.id)
    if(/^https:\/\/(?:account\.cnblogs\.com|passport\.baidu\.com|login\.aliyun\.com)\//.test(page.url)||
      page.url?.startsWith(site.origin+'/')&&/\/(?:loginmid|login|signin)(?:[/?#]|$)/i.test(page.url))throw login(site.name)
    // Chrome omits the URL after a redirect to an ungranted sign-in
    // domain. Confirm logout with a read-only request to our own host.
    if(page.status==='complete'&&!page.pendingUrl&&!page.url){
      if(await checkIdentity(platform)==='out')throw login(site.name)
      throw Error(site.name+'页面不可用，请在浏览器中确认站点访问权限')
    }
    if(await draftDocumentReady(tab.id,page,site.origin))return
    await pause(250)
  }
  throw Error(site.name+'页面未就绪，请检查登录状态')
}

async function execute(tab,func,args){
  // ModelScope prepares an upload address, sends the file, then asks for
  // a download URL. Allow the three separate network budgets to finish.
  const limit=func===readTechAccount?12000:func===modelscopeContent?20000:
    args[1]==='image'&&args[0].origin===techSites.modelscope.origin?140000:50000
  const [frame]=await draftScript({target:{tabId:tab.id},func,args},limit,'技术社区写作页未响应，请稍后重试')
  return frame?.result
}

async function session(tab,platform,site){
  await ready(tab,platform,site)
  async function request(action,payload=null){
    const lookup=action==='account'||action==='permission'
    const run=()=>(action==='account'?execute(tab,readTechAccount,[site]):
      execute(tab,techRequest,[site,action,payload])).catch(error=>{
        if(error.pageTimeout)throw Object.assign(error,{stopReads:true})
        return null
      })
    let response=await run()
    // Only repeat the two idempotent preflight reads. Draft reads already
    // have a bounded consistency window. A timed-out POST is never retried.
    if(lookup&&!response?.retryAfter&&(response?.timedOut||[408,502,503,504].includes(response?.status))){
      await pause(450)
      response=await run()
    }
    if(response?.status===401)throw login(site.name)
    if([403,451].includes(response?.status))
      throw Object.assign(Error(site.name+'拒绝操作，请确认创作权限或完成站点验证'),{stopReads:true,rejected:true})
    if(response?.status===429||response?.retryAfter){
      const note=response.status===429?'请求过于频繁':'暂时不可用'
      const code=lookup?'状态码 ':'HTTP '
      const detail=response.status>=400?'（'+code+response.status+'）':''
      throw Object.assign(Error(site.name+note+'，请稍后再试'+detail),{stopReads:true})
    }
    if(action==='save'&&[400,413,422].includes(response?.status))
      throw Object.assign(Error(site.name+(response.status===413?'稿件过大，请精简内容后重试':'未接受稿件，请检查标题和正文格式')+'（HTTP '+response.status+'）'),{rejected:true})
    if(response?.wrongPage)throw Error(site.name+'页面已切换，请重新登录后重试')
    if(action==='image'&&response?.badImage)throw Error('图片无法解码，请更换原图后重试')
    if(!response||response.invalid||response.failed){
      // These two reads happen before a save. A temporary failure here
      // cannot mean that the draft write reached the site.
      if(lookup){
        const check=action==='account'?'登录状态':'博客创作权限'
        throw Error(site.name+check+'检查失败，请稍后重试'+(response?.status?'（状态码 '+response.status+'）':''))
      }
      throw Error(site.name+'未返回有效结果'+(response?.status?'（HTTP '+response.status+'）':''))
    }
    return response
  }
  async function identity(){
    const {account}=await request('account')
    const {owner,state}=techAccount(platform,account)
    if(state==='out'||state==='expired')throw login(site.name)
    if(state!=='in')throw Error('无法确认'+site.name+'账号，请先打开创作后台检查登录状态')
    return owner
  }
  return {request,identity}
}

// Upload order counts distinct files. Locate failures in the user's article
// instead, without copying the source URL, caption or formula into a receipt.
function pictureLabel(image,cover){
  const positions=image.bodyPositions,parts=[]
  if(Array.isArray(positions)&&positions.length&&positions.every((n,i)=>Number.isSafeInteger(n)&&n>0&&(!i||n>positions[i-1]))){
    const more=positions.length>3?'等 '+positions.length+' 处':''
    parts.push('正文第 '+positions.slice(0,3).join('、')+' 张'+more)
  }
  if(image.formula===true)parts.push('公式')
  if(image.marker===cover)parts.push('封面')
  return parts.join('和')
}

async function prepare(message,site,{owner,request,identity,transferImages,convert},report){
  const {platform,taskId,images=[],html,cover}=message
  const rich=platform==='modelscope'
  let content=rich?html:message.markdown
  if(typeof content!=='string'||!content.trim())throw Error(site.name+'正文为空')
  // Index the original once, including repeated picture positions. Do not
  // upload anything if a marker in this snapshot has lost its source.
  const references=new Set(content.match(bodyMarker))
  const unique=new Set()
  for(const {marker:key,source} of images){
    if(typeof key!=='string'||!marker.test(key)||unique.has(key)||
      (!references.delete(key)&&(key!==cover||platform==='cnblogs')))throw Error(site.name+'稿件图片位置异常')
    if(typeof source!=='string'||!source.trim())throw Error(site.name+'稿件图片缺少原图')
    unique.add(key)
  }
  if(cover&&!unique.has(cover))throw Error('稿件封面缺少原图')
  if(references.size)throw Error(site.name+'正文图片缺少原图')
  const cache=await uploadCache(platform,taskId,owner,false,{deferWrites:true})
  // Never pin URLs returned while the user changes accounts to the old
  // owner. Bound the unconfirmed batch on long jobs and flush it on failure
  // too, so retry can still reuse the previous account's verified uploads.
  let checkedAt=Date.now(),unconfirmed=0
  async function confirmOwner(){
    unconfirmed=0
    if(await identity()!==owner)throw Error(site.name+'账号已切换，请切回原账号后重试')
    checkedAt=Date.now()
    await cache.flush()
  }
  const transfer=transferImages(confirmOwner)
  // A CNBlogs new-post template may not expose an account ID. Reuse a
  // matching image in this attempt only. No cross-task references.
  const checkedUpload=checkedArticleUploads(cache,site.name,images.length)
  const reserved=rich?new Set(cache.reservedObjects?.()):undefined
  const files=new Map(),timed=[]
  async function upload(i,renew){
    const image=images[i]
    const position=(i+1)+'/'+images.length
    const progress=renew?81:35+Math.floor(46*i/images.length)
    report(progress,(renew?'更新图片地址 ':'上传图片 ')+position)
    try{
      const maxBytes=site.imageMB*1024*1024
      const data=await imageData(image.source,{portable:true,maxBytes,limitGif:true})
      if(platform==='aistudio'&&image.marker===cover&&/^data:image\/gif/i.test(data))
        throw Error('飞桨封面需使用 JPG 或 PNG')
      const hit=()=>report(progress,'复用已上传图片 '+position)
      if(renew?.digest&&await imageDigest(data)!==renew.digest)throw Error('原图已更改，请重新确认稿件')
      const saved=await checkedUpload(data,i+1,async()=>{
        if(unconfirmed>=6||Date.now()-checkedAt>=30000)await confirmOwner()
        const file=await transfer(i,()=>request('image',{data,index:i+1,...(reserved?{reserved:[...reserved]}:{})}))
        if(file.duplicate)throw Error('上传地址重复，已停止上传')
        unconfirmed++
        if(reserved&&file.objectDigest)reserved.add(file.objectDigest)
        return {...file,url:mediaUrl(platform,file.url)}
      },'body',hit)
      const url=mediaUrl(platform,saved.url)
      files.set(image.marker,{marker:image.marker,url,width:saved.width,height:saved.height})
      if(!renew&&url.includes('?')){
        // A remote source may change between the initial fetch and renewal.
        // Retain a digest, not a second full copy of each picture.
        const digest=/^https:/i.test(image.source)?await imageDigest(data):undefined
        timed.push({i,digest})
      }
    }catch(error){
      if(/^请登录/.test(error.message))throw error
      if(unconfirmed&&!error.stopReads)await confirmOwner()
      if(/账号已切换/.test(error.message))throw error
      const label=pictureLabel(image,cover)
      if(error.message.startsWith(site.name+'第 ')){
        if(!label)throw error
        throw Error(site.name+'图片上传失败（'+label+'）。'+error.message.slice(site.name.length))
      }
      const failure=label?'图片上传失败（'+label+'）':'第 '+position+' 张图片上传失败'
      throw Error(site.name+failure+'。'+error.message)
    }
  }
  for(let i=0;i<images.length;i++)await upload(i)
  // A long article may outlive the first upload. Renew only the affected
  // links, once, before substituting all their occurrences and the cover.
  const expired=({i})=>!mediaLinkReady(new URL(files.get(images[i].marker).url))
  for(const link of timed)if(expired(link))await upload(link.i,link)
  if(rich)content=await convert(html,[...files.values()])
  else if(files.size){
    const embedded=new Map([...files].map(([key,file])=>[key,markdownImageAddress(file.url)]))
    content=content.replace(bodyMarker,key=>embedded.get(key)??key)
  }
  if(!content||/linkgoasset[a-f0-9]{32}/.test(content))throw Error(site.name+'正文或图片未能完整转换')
  const coverUrl=platform==='cnblogs'?'':files.get(cover)?.url||''
  return {content,cover:coverUrl,cache,confirmOwner,linksExpired:()=>timed.some(expired)}
}

async function verify(platform,site,request,id,title,digest,excerpt,report){
  report(94,'核对'+site.name+'草稿内容')
  const url=draftLink(platform,site.origin+site.editor+id).url
  let detail='未能读回草稿',summaryPending=false
  // A newly saved article may not have reached the read replica. Only GET
  // requests are retried, never an upload or a save.
  for(const delay of [0,750,1800]){
    if(delay)await pause(delay)
    try{
      const post=await request('read',{id})
      summaryPending=false
      if(post.notDraft){
        detail='草稿状态已变化，请确认是否已发布'
        break
      }
      if(idOf(platform,post.id)!==id)detail='草稿编号不一致'
      else if(post.title!==title)detail='草稿标题不一致'
      else if(await fingerprint(platform,post.title,post.content,post.cover,digest)!==digest)detail='草稿正文、配图或封面不一致'
      else{
        const mismatch=excerpt&&String(post.excerpt||'').trim().replace(/\r\n?/g,'\n')!==excerpt
        if(!mismatch)return {url}
        // The site's auto-generated description may be replaced shortly
        // after the body. Re-read the same ID, never write the summary twice.
        summaryPending=true
      }
    }catch(error){
      if(error.pageTimeout||/^请登录/.test(error.message))throw error
      if(error.stopReads){
        detail=error.message
        break
      }
      detail='未能读回草稿'
    }
  }
  if(summaryPending)return {url,excerptMismatch:true}
  throw pending(site.name,'草稿编号 '+id+'，'+detail)
}

export async function techDraft(message,report,checkpoint){
  const {platform,taskId,verifyOnly,receiptId,bodyDigest}=message
  if(!Object.hasOwn(techSites,platform)||!/^[-\w]{1,80}$/.test(taskId||''))throw Error('分发任务无效')
  const site=techSites[platform]
  const title=message.title?.trim()
  const excerpt=platform==='aistudio'?'':message.excerpt?.trim().replace(/\r\n?/g,'\n')||''
  if(!title||site.titleMax&&title.length>site.titleMax)throw Error(site.name+'标题为空或超过长度限制')
  if(verifyOnly||receiptId){
    if(!verifyOnly||!validDigestId(platform,receiptId)||!/^[a-f0-9]{64}$/.test(bodyDigest))
      throw pending(site.name,'缺少原稿校验记录')
  }else if(!checkpoint||message.repair)throw Error('请从原任务操作')
  report(30,'检查'+site.name+'登录状态')
  let committed=verifyOnly?{id:receiptId,digest:bodyDigest}:null
  let originalOwner
  const address=site.origin+site.home
  const work=async(tab,transfers)=>{
    let current=await session(tab,platform,site)
    const request=(...args)=>current.request(...args)
    const identity=()=>current.identity()
    const owner=await identity()
    if(originalOwner!==undefined&&originalOwner!==owner)throw Error(site.name+'账号已切换，请切回原账号后重试')
    originalOwner=owner
    if(committed){
      await bindDraftAccount(platform,taskId,owner,true)
      return verify(platform,site,request,committed.id,title,committed.digest,excerpt,report)
    }
    const checkPermission=async()=>{
      if(platform==='aistudio'&&!(await request('permission')).allowed)
        throw Error('当前飞桨 AI Studio 账号没有博客创作权限，请在平台开通后重试')
    }
    await checkPermission()
    const transferImages=confirmBatch=>transfers(owner,message.images?.length,report,async next=>{
      tab=next
      current=await session(tab,platform,site)
      await confirmBatch()
      await checkPermission()
      return owner
    })
    const convert=(html,files)=>execute(tab,modelscopeContent,[html,files])
    const {content,cover,cache,confirmOwner,linksExpired}=await prepare(message,site,{owner,request,identity,transferImages,convert},report)
    const digest=await fingerprint(platform,title,content,cover)
    if(!digest)throw Error('正文转换失败，请检查稿件内容')
    await confirmOwner()
    if(linksExpired())throw Error(site.name+'图片地址已过期，请重试此平台')
    await checkpoint.beforeSave?.()
    // Persisting the pre-save marker can span suspension or a slow disk
    // write. Recheck at the actual handoff, especially for shared covers.
    if(linksExpired())throw Error(site.name+'图片地址已过期，请重试此平台')
    report(85,'保存'+site.name+'草稿')
    let id,deferred
    try{
      const result=await request('save',{title,content,cover,excerpt})
      id=idOf(platform,result.id)
      deferred=result.deferred
    }catch(error){
      if(error.rejected||/^请登录|页面已切换/.test(error.message))throw error
      throw pending(site.name,error.message)
    }
    if(!id)throw pending(site.name,'未收到有效的草稿编号')
    try{await checkpoint(id,undefined,digest)}
    catch{throw pending(site.name,'草稿编号 '+id+'，本地校验记录保存失败')}
    committed={id,digest}
    // The durable receipt now restricts this task to readback. Drop the
    // transient upload links even when the first read times out or logs out.
    await cache.clear()
    if(deferred)throw pending(site.name,'草稿编号 '+id+'，请稍后核对')
    return verify(platform,site,request,id,title,digest,excerpt,report)
  }
  try{return await withUploadTab(address,work)}
  catch(error){
    // A suspended tab cannot perform the normal in-page consistency reads.
    // Only reopen with a pinned draft ID. No uploads or saves on this path.
    if(!committed||!error.pageTimeout)throw error
    report(94,'重开并核对'+site.name+'原稿')
    try{return await withDraftTab(address,work)}
    catch(retry){
      if(!retry.pageTimeout)throw retry
      throw pending(site.name,'草稿编号 '+committed.id+'，核对页面未响应')
    }
  }
}
