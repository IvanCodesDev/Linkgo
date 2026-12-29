import {ImageBackoff,readImageResponse} from './imageMetadata.mjs'
import {desktopImageUrl,isNotionMedia} from './notionAttachment.mjs'

const hosts = ['app.notion.com','www.notion.so','notion.so','www.notion.com','notion.com']
const signedHosts = new Set(['img.notionusercontent.com','file.notion.so','secure.notion-static.com','prod-files-secure.s3.us-west-2.amazonaws.com',
  's3.us-west-2.amazonaws.com','s3-us-west-2.amazonaws.com'])

function downloadable(address){
  try{
    const url=new URL(address)
    if(url.protocol!=='https:'||url.username||url.password||url.port)return
    if((hosts.includes(url.hostname)||url.hostname.endsWith('.notion.site'))&&/^\/(image|signed)\//.test(url.pathname))return {url,auth:true}
    if(!signedHosts.has(url.hostname))return
    if(url.hostname.startsWith('s3') && !/^\/(?:secure\.notion-static\.com|prod-files-secure)\//.test(url.pathname))return
    return {url,auth:false}
  }catch{return}
}

function dataUrl(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result)
    reader.onerror=()=>reject(new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

// Executed only in Notion tabs. Read the image actually used by the copied block.
async function readDisplayedImage(address,blockId){
  const root=blockId?document.querySelector('[data-block-id="'+CSS.escape(blockId)+'"]'):null
  const pictures=root?.matches('img')?[root]:Array.from(root?root.querySelectorAll('img'):document.images)
  const image=pictures.find(pic=>{
    const src=pic.currentSrc||pic.src
    if(address && src===address)return true
    try{
      const path=new URL(src).pathname
      return path.startsWith('/image/') && decodeURIComponent(path.slice(7))===address
    }catch{return false}
  })||
    (root && pictures.length===1?pictures[0]:undefined)
  if(!image)return null
  const src=image.currentSrc||image.src
  try{
    const response=await fetch(src,{credentials:'same-origin',signal:AbortSignal.timeout(6500)})
    // This function is serialized into the tab without module imports.
    const limit=24*1024*1024
    const type=response.headers.get('content-type')||''
    const length=response.headers.get('content-length')
    if(!response.ok||response.status===206||response.headers.has('content-range')||
       length!==null&&(!/^\d+$/.test(length)||Number(length)>limit)||!/^image\//i.test(type)){
      await response.body?.cancel().catch(()=>{})
      if(response.status===429||response.headers.has('retry-after'))return {backoff:true}
      return {src}
    }
    const reader=response.body.getReader()
    const chunks=[]
    let size=0
    try{
      while(true){
        const {done,value}=await reader.read()
        if(done)break
        size+=value.byteLength
        if(size>limit){await reader.cancel();return {src}}
        chunks.push(value)
      }
    }finally{reader.releaseLock()}
    if(response.type!=='cors'&&length!==null&&!response.headers.has('content-encoding')&&size!==Number(length))return {src}
    if(size){
      const blob=new Blob(chunks,{type})
      return await new Promise(resolve=>{
        const reader=new FileReader()
        reader.onload=()=>resolve({data:reader.result})
        reader.onerror=()=>resolve({src})
        reader.readAsDataURL(blob)
      })
    }
  }catch{ /* A signed CDN URL may be readable from the worker. */ }
  return {src}
}

export async function importNotionImage(address,id,spaceId){
  if(typeof address!=='string'||address.length>32000)throw new Error('Notion 图片地址无效')
  const blockId=typeof id==='string' && /^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(id)?id:''
  const desktop=desktopImageUrl(address,blockId,spaceId)
  if(desktop){
    try{
      const res=await fetch(desktop,{credentials:'include',redirect:'follow',signal:AbortSignal.timeout(15000)})
      const final=new URL(res.url)
      if(final.href===desktop.href || isNotionMedia(final)){
        const blob=await readImageResponse(res,{localReader:res.type!=='cors',rasterOnly:false})
        return {data:await dataUrl(blob)}
      }
      await res.body?.cancel()
    }catch(error){
      if(error instanceof ImageBackoff)throw error
      // A matching open Notion tab can still supply the attachment.
    }
  }
  const candidates=new Set([address])
  const patterns=[...hosts.map(host=>'https://'+host+'/*'),'https://*.notion.site/*']
  const tabs=await chrome.tabs.query({url:patterns})
  for(const tab of tabs){
    const [read]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:readDisplayedImage,args:[address,blockId]}).catch(()=>[])
    if(read?.result?.backoff)throw new ImageBackoff()
    if(read?.result?.data)return {data:read.result.data}
    if(read?.result?.src)candidates.add(read.result.src)
  }
  if(blockId && /^(?:attachment:|https:\/\/[^/]*(?:notion-static\.com|amazonaws\.com)\/)/i.test(address)){
    const proxy=new URL('/image/'+encodeURIComponent(address),'https://www.notion.so')
    proxy.search=new URLSearchParams({table:'block',id:blockId}).toString()
    candidates.add(proxy.href)
  }
  for(const candidate of candidates){
    const source=downloadable(candidate)
    if(!source)continue
    try{
      // Once Notion recycles a block, the page can no longer resolve it
      // from a displayed image. Its /image endpoint redirects to the CDN.
      const res=await fetch(source.url,{credentials:source.auth?'include':'omit',redirect:source.auth?'follow':'error',signal:AbortSignal.timeout(12000)})
      if(res.redirected&&!isNotionMedia(new URL(res.url))){await res.body?.cancel();continue}
      const blob=await readImageResponse(res,{localReader:res.type!=='cors',rasterOnly:false})
      return {data:await dataUrl(blob)}
    }catch(error){
      if(error instanceof ImageBackoff)throw error
      // Try the next representation from this clipboard image.
    }
  }
  throw new Error('无法读取 Notion 图片，请打开有访问权限的原文后重新复制')
}
