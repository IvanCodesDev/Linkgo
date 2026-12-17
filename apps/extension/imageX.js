// Retry only media operations and reads. A draft create may have succeeded
// even when the response was lost and must never enter this loop.
export async function mediaRequest(stage,send,read,attempts=3,timeoutMs=25000){
  for(let attempt=0;attempt<attempts;attempt++){
    try{
      const response=await send(AbortSignal.timeout(timeoutMs),attempt)
      if(!response.ok){
        throw Object.assign(new Error('HTTP '+response.status),{status:response.status})
      }
      return await read(response)
    }catch(error){
      const timeout=error.name==='TimeoutError'||error.name==='AbortError'||/timed out/i.test(error.message)
      const transient=timeout||error instanceof TypeError||[408,429].includes(error.status)||error.status>=500
      if(!transient||attempt+1===attempts){
        const reason=timeout?'超时':error.status?'失败（HTTP '+error.status+'）':'失败，请检查网络连接'
        throw Object.assign(new Error(stage+reason),{transient})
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

// https://docs.volcengine.com/docs/veimagex/switch-upload-line
// These are the two service-specific routes for the same ImageX object.
// Never construct a destination from a rejected host, URL or path.
function alternateNodes(serviceId,uri){
  if(serviceId!=='73owjymdk6'||!/^tos-cn-i-73owjymdk6\/[\w-]+(?:\.[a-zA-Z0-9]+)?$/.test(uri))return []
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

async function uploadObject(bytes,headers,{serviceId,platform,session,getClient,refreshing}){
  const request=(stage,send,read)=>mediaRequest(platform+stage,send,read)
  const json=response=>response.json()
  const endpoint=new URL('https://imagex.bytedanceapi.com/')
  endpoint.search=new URLSearchParams({Action:'ApplyImageUpload',Version:'2018-08-01',ServiceId:serviceId})
  const signed=(stage,method)=>request(stage,async signal=>{
    const req=await session.client.sign(endpoint.href,{method})
    return fetch(req.url,{method,headers:req.headers,signal,cache:'no-store'})
  },json)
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
    if(store?.StoreUri&&store.Auth&&address.SessionKey&&!reply.ResponseMetadata?.Error){
      const routes=alternateNodes(serviceId,store.StoreUri)
      // Prefer a fresh issued host over an alternate-only allocation.
      if(hosts.length||i>=2&&routes.length){
        alternateOnly=!hosts.length
        hosts=[...new Set([...hosts,...routes])]
        break
      }
    }
    const nodeUnavailable=store?.Auth&&address.SessionKey&&!hosts.length
    if(i>=(nodeUnavailable?6:2)){
      const code=String(reply.ResponseMetadata?.Error?.Code||'')
      const unavailable=nodes.length?'无可用上传节点':'未返回上传节点'
      const reason=/^[a-zA-Z0-9_.-]{1,48}$/.test(code)?code:!store?'无存储位置':!hosts.length?unavailable:'上传凭证不完整'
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
    },r=>r.arrayBuffer(),attempts,timeoutMs)
  }catch(error){
    if(error.transient)error.renewGrant=true
    throw error
  }
  endpoint.searchParams.delete('s')
  endpoint.searchParams.set('Action','CommitImageUpload')
  endpoint.searchParams.set('SessionKey',address.SessionKey)
  const result=(await signed('确认图片上传','POST')).Result
  if(!result?.Results?.some(item=>item.Uri===store.StoreUri&&item.UriStatus===2000))throw new Error(platform+'图片提交未获确认')
  return store.StoreUri
}
