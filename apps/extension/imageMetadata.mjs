// Type parameters from FileReader and CDN headers can accidentally route a
// GIF through canvas. Prefer an identified raster format to the label. Never
// promote a document, text response or untyped SVG to an uploadable image.
// AVIF may use a generic ISO base media brand with avif/avis in
// the compatible brand list. Never search past the file type box.
function avifBrand(view){
  if(view.byteLength<12||view.getUint32(4)!==0x66747970)return
  const end=Math.min(view.getUint32(0),view.byteLength,headerLimit)
  let still
  for(let i=8;i+4<=end;i+=4){
    if(i===12)continue // minor version
    const brand=view.getUint32(i)
    if(brand===0x61766973)return 'avis'
    if(brand===0x61766966)still='avif'
  }
  return still
}
export function imageType(declared,head){
  const type=declared.split(';',1)[0].trim().toLowerCase()
  if(type&&type!=='application/octet-stream'&&!type.startsWith('image/'))return ''
  if(head?.length>=3){
    const view=new DataView(head.buffer,head.byteOffset,head.byteLength)
    const word=offset=>view.getUint32(offset)
    if(view.getUint16(0)===0xffd8&&head[2]===0xff)return 'image/jpeg'
    if(head.length>=10&&(word(0)===0x47494638)&&(head[4]===55||head[4]===57)&&head[5]===97)return 'image/gif'
    if(head.length>=8&&word(0)===0x89504e47&&word(4)===0x0d0a1a0a)return 'image/png'
    if(head.length>=12){
      if(word(0)===0x52494646&&word(8)===0x57454250)return 'image/webp'
      if(avifBrand(view))return 'image/avif'
    }
  }
  if(!type.startsWith('image/'))return ''
  // Some CDNs retain the original raster Content-Type on a sign-in page
  // or a structured error. Do not pass that page on to a second service.
  if(head&&type!=='image/svg+xml'){
    const start=new TextDecoder().decode(head.subarray(0,256)).trimStart()
    if(/^(?:<|\{\s*"|\[\s*\{)/.test(start))return ''
  }
  if(type==='image/jpg'||type==='image/pjpeg'||type==='image/jfif')return 'image/jpeg'
  if(type==='image/x-ms-bmp')return 'image/bmp'
  if(type==='image/x-png')return 'image/png'
  if(type==='image/x-gif')return 'image/gif'
  // Retain the charset for XML and other formats decoded by the browser.
  return /^image\/(?:gif|jpeg|webp|a?png|avif)$/.test(type)?type:declared
}

// Share the small header read across the editor, archives and upload worker.
// An APNG is stored in a PNG container, never flattened by this relabeling.
export async function rasterType(blob,declared=blob.type){
  const type=imageType(declared,new Uint8Array(await blob.slice(0,256).arrayBuffer()))
  return type==='image/apng'?'image/png':type
}

export class IncompleteImage extends Error{}
// Distinguish a vanished rendition from a denial or a response that merely
// looks like an image. Only the former may use an alternate supplied by IMG.
export class MissingImage extends Error{
  constructor(){super('无法获取原图')}
}
export class ImageBackoff extends Error{
  constructor(){super('图片服务请求受限，请稍后再试')}
}
export function partialImage(response){
  return response.status===206||!!response.headers?.has?.('content-range')
}

// A CORS response can expose Content-Length while hiding Content-Encoding.
// Compare the decoded size only where the encoding is known.
export function incompleteLength(response,size){
  const length=response.headers?.get?.('content-length')
  return response.type!=='cors'&&length!=null&&!response.headers.has('content-encoding')&&
    (!/^\d+$/.test(length)||Number(length)!==size)
}

// Legacy local assets and SVG conversions keep their own size limits.
export async function completeImageBlob(response){
  if(!response.ok||partialImage(response)){
    await response.body?.cancel().catch(()=>{})
    throw new Error('无法读取稿件图片')
  }
  const blob=await response.blob()
  if(!blob.size||incompleteLength(response,blob.size))throw new Error('稿件图片未传输完整')
  return blob
}

// Fetch can succeed even if the body is subsequently cut off. Check the
// stream before handing bytes to the editor, cache or a second service.
// Public sources are raster-only. Keep the existing private Notion formats.
export async function readImageResponse(response,{signal,localReader=false,rasterOnly=true,upload=false}={}){
  const limit=24*1024*1024
  const {headers,body,status}=response
  const length=headers.get('content-length')
  const declared=headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()||''
  const type=imageType(declared)
  const delayed=headers.has('retry-after')
  if(!response.ok||partialImage(response)){
    await body?.cancel().catch(()=>{})
    if(status===429||delayed)throw new ImageBackoff()
    if((status===404||status===410)&&(!localReader||headers.get('x-linkgo-image')==='missing'))throw new MissingImage()
    if(response.ok&&partialImage(response))throw new IncompleteImage('图片未传输完整')
    if([408,500,502,503,504].includes(status))throw new IncompleteImage('无法获取原图')
    throw new Error('无法获取原图')
  }
  const binary=upload&&(!declared||declared==='application/octet-stream')
  if(!body||!binary&&(!type||rasterOnly&&!/^image\/(?:jpeg|a?png|webp|gif|avif)$/.test(type)&&!(upload&&type==='image/bmp'))||
    length!==null&&(!/^\d+$/.test(length)||Number(length)>limit)){
    await body?.cancel().catch(()=>{})
    throw new Error('无法获取原图')
  }
  const reader=body.getReader()
  const abort=()=>{void reader.cancel().catch(()=>{})}
  signal?.addEventListener('abort',abort,{once:true})
  try{
    if(signal?.aborted){abort();signal.throwIfAborted()}
    const chunks=[]
    let size=0
    while(true){
      const {done,value}=await reader.read()
      signal?.throwIfAborted()
      if(done)break
      size+=value.byteLength
      if(size>limit){
        await reader.cancel().catch(()=>{})
        throw new Error('图片超过 24 MB')
      }
      chunks.push(value)
    }
    // Cross-origin responses can hide Content-Encoding. Check the exact
    // size only on uncompressed responses whose headers we can see.
    if((localReader||upload)&&incompleteLength(response,size))
      throw new IncompleteImage('图片未传输完整')
    // An image CDN can reply 200 with an empty stream during a cold read.
    // Only retry the read, never an upload or a response asking for backoff.
    if(!size){
      if(status===200)throw new IncompleteImage('图片内容为空')
      throw new Error('图片内容为空')
    }
    const blob=new Blob(chunks,{type})
    const actual=await rasterType(blob)
    signal?.throwIfAborted()
    if(!actual)throw new Error('原图地址未返回图片')
    return actual===type?blob:blob.slice(0,size,actual)
  }catch(error){
    signal?.throwIfAborted()
    if(delayed&&(error instanceof TypeError||error instanceof IncompleteImage))throw new ImageBackoff()
    throw error
  }finally{
    signal?.removeEventListener('abort',abort)
    reader.releaseLock()
  }
}

// Canvas encodes only one frame. Check the container, not the filename or
// a byte pattern in compressed pixel data. Limit the work for large uploads.
export const headerLimit=64*1024
function pngAnimation(view,offset){
  let i=offset
  while(i+8<=view.byteLength){
    const length=view.getUint32(i),chunk=view.getUint32(i+4)
    if(chunk===0x49444154||chunk===0x49454e44)return false // IDAT or IEND
    if(chunk===0x6163544c&&length===8){
      if(i+20>view.byteLength)break
      return view.getUint32(i+8)>1
    }
    i+=length+12
  }
  // The next control header is beyond or split across the sampled bytes.
  return i
}

export function animatedImage(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const word=offset=>view.getUint32(offset)
  if(bytes.length<12)return false
  // RIFF / WEBP / VP8X. The animation flag lives in the first feature byte.
  if(word(0)===0x52494646&&word(8)===0x57454250)
    return bytes.length>=21&&word(12)===0x56503858&&!!(bytes[20]&2)
  // PNG animation control precedes the first IDAT chunk.
  if(word(0)===0x89504e47&&word(4)===0x0d0a1a0a){
    return pngAnimation(view,8)===true
  }
  return avifBrand(view)==='avis'
}

// Large comments and color profiles can precede acTL. Follow the declared
// chunk lengths without decoding the profile or searching inside pixel data.
// For inline pictures the source is the whitespace-free base64 payload.
export async function pictureAnimation(source,head){
  const inline=typeof source==='string'
  const size=inline?Math.floor(source.length*3/4)-(source.endsWith('==')?2:source.endsWith('=')?1:0):source.size
  async function sample(start,length){
    const end=Math.min(size,start+length)
    if(!inline)return new Uint8Array(await source.slice(start,end).arrayBuffer())
    const encoded=source.slice(Math.floor(start/3)*4,Math.ceil(end/3)*4)
    return Uint8Array.from(atob(encoded),char=>char.charCodeAt(0)).subarray(start%3)
  }
  const bytes=head??await sample(0,256)
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  if(bytes.length<12)return false
  if(view.getUint32(4)===0x66747970){
    const end=Math.min(size,view.getUint32(0),headerLimit)
    return animatedImage(end>bytes.length?await sample(0,end):bytes)
  }
  if(view.getUint32(0)!==0x89504e47||view.getUint32(4)!==0x0d0a1a0a)return animatedImage(bytes)
  let next=pngAnimation(view,8)
  for(let reads=0;typeof next==='number';reads++){
    if(next+20>size)return false
    // Bound work for pathological files with thousands of metadata chunks.
    // Do not flatten a picture if the scan cannot safely rule out motion.
    if(reads>=16)return true
    const block=await sample(next,4096)
    const step=pngAnimation(new DataView(block.buffer,block.byteOffset,block.byteLength),0)
    if(typeof step==='boolean')return step
    next+=step
  }
  return next
}
