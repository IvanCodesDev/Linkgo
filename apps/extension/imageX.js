// Retry only media operations and reads. A draft create may have succeeded
// even when the response was lost and must never enter this loop.
export async function mediaRequest(stage,send,read,attempts=3){
  for(let attempt=0;attempt<attempts;attempt++){
    try{
      const response=await send(AbortSignal.timeout(25000),attempt)
      if(!response.ok){
        throw Object.assign(new Error('HTTP '+response.status),{status:response.status})
      }
      return await read(response)
    }catch(error){
      const timeout=error.name==='TimeoutError'||error.name==='AbortError'||/timed out/i.test(error.message)
      const transient=timeout||error instanceof TypeError||[408,429].includes(error.status)||error.status>=500
      if(!transient||attempt+1===attempts){
        const reason=timeout?'超时':error.status?'失败（HTTP '+error.status+'）':'失败，请检查网络连接'
        throw new Error(stage+reason)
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

// Accept only hosts issued in this grant, including scheme-qualified
// ImageX addresses. Never carry credentials to a redirect or arbitrary path.
export function uploadNodes(values,serviceId){
  const nodes=new Set()
  for(const value of Array.isArray(values)?values:[]){
    if(typeof value!=='string')continue
    const host=value.trim().toLowerCase().match(/^(?:(?:https:)?\/\/)?([a-z0-9.-]+)(?::443)?\/?$/)?.[1]
    if(!host)continue
    if(/^(?:[\w-]+\.)+(?:ibytedtos|bytedtos|vodupload|byteimg|bytedanceapi)\.com$/.test(host)||
       host.startsWith(serviceId+'.up.')&&/^imagex-(?:cn-[a-z0-9-]+|accelerate)\.volces\.com$/.test(host.slice(serviceId.length+4)))nodes.add(host)
  }
  return [...nodes]
}

export async function uploadImageX(file,{serviceId,platform,session,getClient,refreshing}){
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
  let address,store,hosts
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
    if(store?.StoreUri&&store.Auth&&address.SessionKey&&hosts.length)break
    const nodeUnavailable=store?.Auth&&address.SessionKey&&nodes.length&&!hosts.length
    if(i>=(nodeUnavailable?6:2)){
      const code=String(reply.ResponseMetadata?.Error?.Code||'')
      const reason=/^[a-zA-Z0-9_.-]{1,48}$/.test(code)?code:!store?'无存储位置':!hosts.length?'无可用上传节点':'上传凭证不完整'
      throw new Error(platform+'未分配图片上传地址（'+reason+'）')
    }
  }
  const bytes=new Uint8Array(await file.arrayBuffer())
  const headers={Authorization:store.Auth,'Content-Type':file.type,'Content-CRC32':crc32(bytes)}
  // All hosts in the same grant address the same object. A timed-out PUT
  // can be repeated there without creating a second media entry.
  await request('上传图片',(signal,attempt)=>fetch('https://'+hosts[attempt%hosts.length]+'/'+store.StoreUri,{
    method:'PUT',headers,body:bytes,signal,redirect:'error'
  }),r=>r.arrayBuffer())
  endpoint.searchParams.delete('s')
  endpoint.searchParams.set('Action','CommitImageUpload')
  endpoint.searchParams.set('SessionKey',address.SessionKey)
  const result=(await signed('确认图片上传','POST')).Result
  if(!result?.Results?.some(item=>item.Uri===store.StoreUri&&item.UriStatus===2000))throw new Error(platform+'图片提交未获确认')
  return store.StoreUri
}
