import {mediaLinkReady} from './uploadCache.js'
import {markdownPictures} from './imageData.js'

// Retry only media operations and reads. A draft create may have succeeded
// even when the response was lost and must never enter this loop.
export async function mediaRequest(stage,send,read,attempts=3,timeoutMs=25000){
  for(let attempt=0;attempt<attempts;attempt++){
    let delayed=false
    try{
      const response=await send(AbortSignal.timeout(timeoutMs),attempt)
      // A service-wide cooldown also rules out a new grant or another host.
      delayed=response.status===429||!!response.headers?.has?.('retry-after')
      const partial=response.redirected||response.status===206||!!response.headers?.has?.('content-range')
      if(!response.ok||delayed||partial){
        await response.body?.cancel().catch(()=>{})
        if(response.ok)throw Object.assign(Error(),{incomplete:!delayed,backoff:delayed})
        throw Object.assign(new Error('HTTP '+response.status),{status:response.status})
      }
      return await read(response)
    }catch(error){
      if(error.backoff)throw Error(stage+'暂不可用，请稍后重试')
      if(error.unconfirmed)throw Error(stage+'未获确认，请稍后重试')
      if(error.incomplete)throw Error(stage+'返回内容不完整，请稍后重试')
      const timeout=error.name==='TimeoutError'||error.name==='AbortError'||/timed out/i.test(error.message)
      const transient=!delayed&&(timeout||error instanceof TypeError||error.status===408||error.status>=500||error.serviceCode>=500)
      if(!transient||attempt+1===attempts){
        const reason=timeout?'超时':error.serviceCode?'暂不可用（返回码 '+error.serviceCode+'），请稍后重试':
          error.status?'失败（HTTP '+error.status+'）':'失败，请检查网络连接'
        throw Object.assign(new Error(stage+reason),{transient,status:error.status,delayed})
      }
      await new Promise(resolve=>setTimeout(resolve,600*2**attempt))
    }
  }
}

function crc32(bytes){
  let crc=-1
  for(const byte of bytes){
    crc^=byte
    for(let i=0;i<8;i++)crc=(crc>>>1)^(crc&1?0xedb88320:0)
  }
  return ((crc^ -1)>>>0).toString(16).padStart(8,'0')
}

// Accept only exact hostnames or scheme-qualified ImageX addresses.
function hostNames(values){
  const names=[]
  for(const node of Array.isArray(values)?values:[values]){
    const value=typeof node==='string'?node:node?.Host
    if(typeof value!=='string')continue
    const host=value.trim().toLowerCase().match(/^(?:(?:https:)?\/\/)?([a-z0-9.-]+)(?::443)?\/?$/)?.[1]
    if(host&&host.length<=253&&host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))names.push(host)
  }
  return names
}

export function uploadNodes(values,serviceId){
  const nodes=new Set()
  for(const host of hostNames(values)){
    if(/^(?:[\w-]+\.)+(?:ibytedtos|bytedtos|vodupload|byteimg|bytedanceapi)\.com$/.test(host)||
       host.startsWith(serviceId+'.up.')&&/^imagex-(?:cn-[a-z0-9-]+|accelerate)\.volces\.com$/.test(host.slice(serviceId.length+4)))nodes.add(host)
  }
  return [...nodes]
}

// Reuse only an object from the service used for this upload. Apply the
// same validation to saved mappings, normal grants and alternate routes.
export function imageXObject(uri,serviceId){
  if(typeof uri!=='string'||!uri.startsWith('tos-cn-i-'+serviceId+'/'))return false
  const name=uri.slice(uri.indexOf('/')+1)
  return /^[\w-]+(?:\.[\w-]+)*$/.test(name)
}

// Reserve every confirmed object, even those after a missing slot in a
// resumed task. If two source digests share an old object, neither can
// prove which bytes survived. Only those slots need to be filled again.
export function imageXBatch(cache,serviceId){
  const uploaded=cache&&typeof cache==='object'&&!Array.isArray(cache)?{...cache}:{}
  const reserved=new Set(),collisions=new Set()
  for(const uri of Object.values(uploaded)){
    if(!imageXObject(uri,serviceId))continue
    if(reserved.has(uri))collisions.add(uri)
    reserved.add(uri)
  }
  for(const [key,uri] of Object.entries(uploaded)){
    if(!reserved.has(uri)||collisions.has(uri))delete uploaded[key]
  }
  return {uploaded,reserved}
}

// https://docs.volcengine.com/docs/veimagex/switch-upload-line
// These are the two service-specific routes for the same ImageX object.
// Never construct a destination from a rejected host, URL or path.
function alternateNodes(serviceId){
  if(serviceId!=='73owjymdk6')return []
  return ['73owjymdk6.up.imagex-cn-north-1.volces.com','73owjymdk6.up.imagex-accelerate.volces.com']
}

export async function uploadImageX(file,options){
  const bytes=new Uint8Array(await file.arrayBuffer())
  const headers={'Content-Type':file.type,'Content-CRC32':crc32(bytes)}
  try{return await uploadObject(bytes,headers,options)}
  catch(error){
    // Renew the entire object grant once, only before commit. A failed
    // commit can have taken effect already and must not trigger a new PUT.
    if(!error.renewGrant||options.serviceId!=='73owjymdk6')throw error
    options.refreshing('重新获取上传凭证')
    options.session.client=null
    return uploadObject(bytes,headers,options)
  }
}

// ImageX can attach an error to the envelope or the single object even
// when the HTTP response is 200. Empty error collections are harmless.
function imageXFailed(reply,...records){
  const present=value=>value&&value!=='0'&&(typeof value!=='object'||Object.keys(value).length)
  const no=value=>value===false||value===0||typeof value==='string'&&/^(?:false|0)$/i.test(value)
  const rows=[reply,reply?.ResponseMetadata,reply?.Result,reply?.data,...records].filter(row=>row!=null)
  return rows.some(row=>[row.success,row.Success,row.ok].some(no)||
    [row.error,row.Error,row.errors,row.Errors].some(present)||
    [row.code,row.Code,row.status_code,row.statusCode].some(code=>code!=null&&!/^(?:0+|200|201|204|2000|ok|success)$/i.test(String(code)))||
    [row.error_code,row.errorCode,row.err_no,row.errno].some(present)||
    /^(?:[45]\d\d|error|denied|failed?)$/i.test(row.status)||
    [row.message,row.Message,row.msg].some(hint=>typeof hint==='string'&&
      /拒绝|失败|请登录|access\s*denied|forbidden|failed|unauthorized|login required/i.test(hint)))
}

function checkCooldown(reply){
  const codes=[reply?.ResponseMetadata?.Error?.Code,reply?.code,reply?.Code,reply?.statusCode,
    reply?.Result?.Code,reply?.Result?.Error?.Code,reply?.data?.code]
  if(codes.some(code=>/^(?:429|throttl\w*|tooManyRequests|rateLimit\w*|limitExceeded)(?:[._-]|$)/i.test(String(code))))
    throw Object.assign(Error(),{backoff:true})
}

// The node may send an empty acknowledgement, or echo the checksum
// as hexadecimal or unsigned decimal. Check only fields it returned.
async function confirmPut(response,crc,size){
  const reject=()=>{throw Object.assign(Error(),{unconfirmed:true})}
  const matches=value=>String(value).toLowerCase().replace(/^0x/,'')===crc||
    String(value)===String(parseInt(crc,16))
  const checksum=response.headers?.get?.('Content-CRC32')
  if(checksum!=null&&!matches(checksum))reject()
  if(response.status===204)return
  if(/html/i.test(response.headers?.get?.('Content-Type')))reject()
  const text=(await response.text()).trim()
  if(!text||/^(?:ok|success)$/i.test(text))return
  if(!text.startsWith('{'))reject()
  let reply
  try{reply=JSON.parse(text)}catch{reject()}
  checkCooldown(reply)
  if(imageXFailed(reply,reply.Data))reject()
  for(const row of [reply,reply.data,reply.Data,reply.Result]){
    if(!row||typeof row!=='object')continue
    if([row.crc32,row.CRC32].some(v=>v!=null&&!matches(v))||
      [row.size,row.Size].some(v=>v!=null&&String(v)!==String(size)))reject()
  }
}

async function uploadObject(bytes,headers,{serviceId,platform,session,getClient,refreshing,reserved}){
  const endpoint=new URL('https://imagex.bytedanceapi.com/')
  endpoint.search=new URLSearchParams({Action:'ApplyImageUpload',Version:'2018-08-01',ServiceId:serviceId})
  const signed=(stage,method)=>mediaRequest(platform+stage,async signal=>{
    const req=await session.client.sign(endpoint.href,{method})
    return fetch(req.url,{method,headers:req.headers,signal,cache:'no-store',redirect:'error',credentials:'omit'})
  },async response=>{
    const reply=await response.json()
    checkCooldown(reply)
    if(!reply||typeof reply!=='object'||Array.isArray(reply))throw Object.assign(Error(),{unconfirmed:true})
    return reply
  })
  // ImageX can return HTTP 200 with no usable grant mid-batch. Retry the
  // allocation with a fresh token, not the article or earlier images.
  let address,store,hosts,alternateOnly
  for(let i=0;i<7;i++){
    if(i){
      refreshing()
      await new Promise(resolve=>setTimeout(resolve,Math.min(2500,600*i)))
      session.client=null
    }
    session.client??=await getClient()
    // Distinguish grants even when several files share the same signing second.
    endpoint.searchParams.set('s',crypto.randomUUID().replaceAll('-','').slice(0,12))
    const reply=await signed('申请图片地址','GET')
    address=reply.Result?.UploadAddress
    store=address?.StoreInfos?.[0]
    const nodes=address?.UploadHosts||[]
    hosts=uploadNodes(nodes,serviceId)
    const usable=imageXObject(store?.StoreUri,serviceId)
    // A fresh signature does not mean the storage slot is new. A second
    // PUT to an earlier object's key can replace a confirmed picture.
    const repeated=usable&&reserved?.has(store.StoreUri)
    if(usable&&!repeated&&typeof store.Auth==='string'&&store.Auth.trim()&&
      typeof address.SessionKey==='string'&&address.SessionKey.trim()&&!imageXFailed(reply,address,store)){
      const routes=alternateNodes(serviceId)
      // Prefer a fresh issued host over an alternate-only allocation.
      if(hosts.length||i>=2&&routes.length){
        alternateOnly=!hosts.length
        hosts=[...new Set([...hosts,...routes])]
        break
      }
    }
    const nodeUnavailable=!repeated&&store?.Auth&&address.SessionKey&&!hosts.length
    if(i>=(nodeUnavailable?6:2)){
      const code=String(reply.ResponseMetadata?.Error?.Code||'')
      const unavailable=nodes.length?'无可用上传节点':'未返回上传节点'
      const reason=repeated?'图片存储位置重复':/^[a-zA-Z0-9_.-]{1,48}$/.test(code)?code:!store?'无存储位置':!hosts.length?unavailable:!usable?'图片存储位置无效':'上传凭证不完整'
      throw new Error(platform+'未分配图片上传地址（'+reason+'）')
    }
  }
  const juejin=serviceId==='73owjymdk6'
  const attempts=juejin?Math.min(3,hosts.length):3
  const timeoutMs=alternateOnly&&bytes.length<2*1024*1024?10000:25000
  try{
    await mediaRequest(platform+'上传图片',(signal,attempt)=>{
      if(juejin&&(alternateOnly||attempt))refreshing('切换上传线路')
      return fetch('https://'+hosts[attempt%hosts.length]+'/'+store.StoreUri,{
        method:'PUT',headers:{...headers,Authorization:store.Auth},body:bytes,signal,redirect:'error',credentials:'omit'
      })
    },r=>confirmPut(r,headers['Content-CRC32'],bytes.length),attempts,timeoutMs)
  }catch(error){
    if(error.transient)error.renewGrant=true
    throw error
  }
  endpoint.searchParams.delete('s')
  endpoint.searchParams.set('Action','CommitImageUpload')
  endpoint.searchParams.set('SessionKey',address.SessionKey)
  const receipt=await signed('确认图片上传','POST')
  const results=receipt?.Result?.Results
  // A single-file grant must confirm this exact object unambiguously.
  const matches=Array.isArray(results)?results.filter(item=>item?.Uri===store.StoreUri):[]
  if(matches.length!==1||matches[0].UriStatus!==2000||imageXFailed(receipt,matches[0]))
    throw new Error(platform+'图片提交未获确认')
  reserved?.add(store.StoreUri)
  return store.StoreUri
}

// The CDN can lag behind the upload acknowledgement. A stale primary
// address or an unrelated object is not a reason to re-upload the file.
export function imageXLink(info,uri){
  let fallback
  for(const value of [info?.main_url,info?.backup_url].flat()){
    if(typeof value!=='string'||!/^https:\/\//i.test(value)||/[\s<>"\\]/u.test(value))continue
    try{
      const url=new URL(value)
      if(url.username||url.password||url.pathname==='/'||!mediaLinkReady(url))continue
      const link=url.href.replaceAll('(','%28').replaceAll(')','%29').replaceAll("'",'%27')
      const path=decodeURIComponent(url.pathname).split('~')[0]
      if(path==='/'+uri)return link
      // Older endpoints may return a short alias. Use it only when none
      // of the available addresses identifies this exact committed object.
      // A CDN prefix or encoded slash cannot hide a different object.
      if(/\/tos-|[\\\x00-\x1f]|\/(?:placeholder|loading)(?:\.[a-z0-9]+)?$/i.test(path))continue
      if(/\/(?:login|signin|403|404)(?:\.html?)?\/?$/i.test(path))continue
      fallback??=link
    }catch{/* Try the next address. */}
  }
  return fallback
}

// Different committed objects can briefly resolve to the same CDN alias.
// Refresh both sides. Repeated uses of one object already share a Map key.
export function imageXConflicts(resolved){
  const owners=new Map(),conflicts=new Set()
  for(const [uri,entry] of resolved){
    const url=new URL(typeof entry==='string'?entry:entry.link)
    url.hash=''
    for(const key of [...url.searchParams.keys()]){
      if(/^(?:x-(?:orig-)?)?(?:sign|signature|expires)$/i.test(key))url.searchParams.delete(key)
    }
    url.searchParams.sort()
    const previous=owners.get(url.href)
    if(previous)conflicts.add(previous).add(uri)
    else owners.set(url.href,uri)
  }
  return conflicts
}

// Both editors can re-sign ImageX URLs after saving. Normalize only the
// address of an actual Markdown or HTML image. A blanket URL replacement
// used to swallow closing tags, following table cells and even more images.
export function imageXBody(source,platform,legacy=false){
  const text=source.replace(/\r\n?/g,'\n').replace(/\n$/,'')
  if(!text.includes('/tos-cn-i-')&&!(legacy&&text.includes('linkgoasset')))return text
  const jj=platform==='juejin'
  const pattern=jj?
    /^https:\/\/p\d+-[\w-]+\.(?:juejin\.cn|byteimg\.com)\/tos-cn-i-73owjymdk6\/([\w.-]+)(?:[~?][^\s<>"'#]*)?$/:
    /^https:\/\/p\d+-volc-community(?:-sign)?\.byteimg\.com\/tos-cn-i-tlddhu82om\/([\w.-]+)(?:[~?][^\s<>"'#]*)?$/
  const slots=new Map()
  function canonical(url){
    const key=pattern.exec(url)?.[1]
    if(!key&&(!legacy||!/^linkgoasset[a-f0-9]{32}$/.test(url)))return
    if(!legacy)return (jj?'juejin-image:':'volc-image:')+key
    const id=key||url
    if(!slots.has(id))slots.set(id,slots.size)
    return (jj?'linkgo-image:':'volc-image:')+slots.get(id)
  }
  // Quoted attributes can contain '>' or a literal "src=". Do not
  // substitute an address in alt text, a hyperlink or a data attribute.
  const attr=/"[^"]*"|'[^']*'|(\s+src\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi
  function picture(tag){
    return tag.replace(attr,(match,prefix,double,single,bare)=>{
      if(!prefix)return match
      const url=double??single??bare
      const value=canonical(url)
      if(!value)return match
      const quote=double!==undefined?'"':single!==undefined?"'":''
      return prefix+quote+value+quote
    })
  }
  const parts=[]
  let cursor=0
  for(const token of markdownPictures(text)){
    if(token.tag){
      parts.push(text.slice(cursor,token.index),picture(token.tag))
      cursor=token.end
      continue
    }
    const value=canonical(token.url)
    if(!value)continue
    // Volcengine supplies its own caption. Juejin keeps the author's
    // complete label and title, including nested spans and line breaks.
    parts.push(text.slice(cursor,jj?token.start:token.index),jj?value:'![]('+value+')')
    cursor=jj?token.start+token.url.length:token.end
  }
  return parts.join('')+text.slice(cursor)
}
