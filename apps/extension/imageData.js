import {pictureAnimation,partialImage,incompleteLength,rasterType,IncompleteImage,ImageBackoff,completeImageBlob} from './imageMetadata.mjs'

// Insert an upload address only in the outgoing Markdown. Pipes delimit
// cells even in a link, and both Markdown and HTML decode named entities.
// Preserve query separators, existing percent escapes and the raw cover URL.
export function markdownImageAddress(url){
  return url.replace(/[()|<>"\\\x00-\x20]/g,c=>'%'+c.charCodeAt(0).toString(16).padStart(2,'0').toUpperCase())
    .replace(/&(?=(?:[a-z]\w{1,31}|#\d{1,7}|#x[\da-f]{1,6});)/gi,'&amp;')
}

export function insertMarkdownImage(body,marker,url){
  const address=markdownImageAddress(url)
  // A literal dollar sign in the query string must not expand as a matched
  // substring, prefix or suffix when replacing the marker.
  return body.replaceAll(marker,()=>address)
}

async function requireStill(blob){
  if(blob.type==='image/gif')throw new Error('动图尺寸不符合要求，请调整尺寸后重试')
  if(/^image\/(?:webp|a?png|avif)$/i.test(blob.type)&&
    await pictureAnimation(blob)){
    throw new Error('转换图片会丢失动画，请换用平台支持的 GIF 或静态图片')
  }
}

// Encode each attempt from the original bitmap. Highly detailed screenshots
// can exceed the upload budget even after the first JPEG conversion.
async function fitUpload(blob,{maxBytes,minSide=0,formulaWidth=0}){
  const image=await createImageBitmap(blob)
  try{
    let scale=Math.min(1,3000/Math.max(image.width,image.height))
    for(const quality of [0.9,0.83,0.8,0.76]){
      const w=Math.max(1,Math.round(image.width*scale))
      const h=Math.max(1,Math.round(image.height*scale))
      const canvas=new OffscreenCanvas(Math.max(minSide,formulaWidth,w),Math.max(minSide,h))
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='white'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(image,Math.floor((canvas.width-w)/2),Math.floor((canvas.height-h)/2),w,h)
      const result=await canvas.convertToBlob({type:'image/jpeg',quality})
      if(result.size>0&&result.size<=maxBytes)return result
      scale*=Math.min(0.9,Math.sqrt(maxBytes/result.size))
    }
    throw new Error('图片压缩后仍超过 '+maxBytes/1024/1024+' MB，请缩小原图')
  }finally{image.close()}
}

export class ImageReadInterrupted extends Error{}

// One read path for original uploads and canvas conversions. A retry is
// allowed only before handoff, within the original time budget.
export async function readUploadImage(source,timeoutMs=30000){
  if(!/^(https:\/\/|data:image\/)/i.test(source))throw new Error('图片地址无效')
  const signal=AbortSignal.timeout(timeoutMs)
  const remote=/^https:/i.test(source)
  // An interrupted stream or a partial reply is different from a browser
  // that never allowed a cross-origin read, even if the retry times out.
  let received=false
  for(let attempt=0;attempt<2;attempt++){
    const retry=remote&&attempt===0
    let delayed=false
    try{
      const response=await fetch(source,{credentials:'omit',referrerPolicy:'no-referrer',signal,
        ...(attempt?{cache:'reload'}:{})})
      received=true
      delayed=response.headers?.has?.('retry-after')
      const partial=partialImage(response)
      if(!response.ok||partial){
        await response.body?.cancel().catch(()=>{})
        if(!retry||delayed||!(response.ok&&partial||[408,502,503,504].includes(response.status))){
          if(partial&&response.status!==206)throw new Error('原图未传输完整')
          throw new Error('原图读取失败（HTTP '+response.status+'）')
        }
      }else{
        // Fetch may succeed and the body stream can still be interrupted.
        const blob=await response.blob()
        signal.throwIfAborted()
        if(incompleteLength(response,blob.size))throw new IncompleteImage('原图未传输完整')
        if(blob.size){
          const type=await rasterType(blob)
          if(!type)throw new Error('原图地址未返回图片')
          const file=type===blob.type?blob:blob.slice(0,blob.size,type)
          // A bare binary response may contain little more than a valid
          // signature. Validate a small preview, never upload its first frame.
          if(!blob.type.startsWith('image/')){
            try{
              const preview=await createImageBitmap(file,{resizeWidth:1,resizeHeight:1})
              preview.close()
            }catch{throw new Error('原图数据不完整或无法解码，请检查图片地址')}
          }
          return file
        }
        if(!retry||delayed)throw new Error('原图为空，请检查图片地址')
      }
    }catch(error){
      if(received&&(signal.aborted||error.name==='TimeoutError'))throw new IncompleteImage('原图未传输完整')
      if(signal.aborted||!(error instanceof TypeError||error instanceof IncompleteImage))throw error
      if(delayed)throw new ImageBackoff()
      if(!retry){
        if(error instanceof IncompleteImage)throw error
        if(received)throw new IncompleteImage('原图未传输完整')
        throw new ImageReadInterrupted('原图读取中断，请稍后重试')
      }
    }
    await new Promise(resolve=>setTimeout(resolve,400))
    if(received&&signal.aborted)throw new IncompleteImage('原图未传输完整')
    signal.throwIfAborted()
  }
}

export async function imageData(source,options={}) {
  let blob=await readUploadImage(source,options.timeoutMs)
  if(options.limitGif&&options.maxBytes&&blob.type==='image/gif'&&blob.size>options.maxBytes)
    throw Error('GIF 超过 '+options.maxBytes/1024/1024+' MB，请更换图片以保留动画')
  if(options.minSide||options.formulaWidth||options.maxSide){
    const bitmap=await createImageBitmap(blob)
    try{
      // Article editors stretch standalone images to column width. Preserve
      // the glyph size and meet minimum upload dimensions by padding instead.
      const scale=Math.min(1,(options.maxSide||Infinity)/Math.max(bitmap.width,bitmap.height))
      const w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale))
      const width=Math.max(w,options.minSide||0,options.formulaWidth||0)
      const height=Math.max(h,options.minSide||0)
      if(width!==bitmap.width||height!==bitmap.height){
        await requireStill(blob)
        const canvas=new OffscreenCanvas(width,height)
        const context=canvas.getContext('2d')
        context.fillStyle='#fff'
        context.fillRect(0,0,width,height)
        context.drawImage(bitmap,Math.floor((width-w)/2),Math.floor((height-h)/2),w,h)
        blob=await canvas.convertToBlob({type:'image/png'})
      }
    }finally{bitmap.close()}
  }
  const supported=/^image\/(?:png|jpeg|gif)$/i.test(blob.type)||options.allowWebp&&blob.type==='image/webp'
  if(options.portable&&!supported&&(!options.maxBytes||blob.size<=options.maxBytes)){
    await requireStill(blob)
    const image=await createImageBitmap(blob)
    try{
      const canvas=new OffscreenCanvas(image.width,image.height)
      const ctx=canvas.getContext('2d')
      ctx.drawImage(image,0,0,canvas.width,canvas.height)
      blob=await canvas.convertToBlob({type:'image/png'})
    }finally{image.close()}
  }
  // Padding or converting a compact WebP to PNG can itself exceed the limit.
  // Never flatten an animated GIF to its first frame.
  if(options.maxBytes&&blob.size>options.maxBytes&&blob.type!=='image/gif'){
    await requireStill(blob)
    blob=await fitUpload(blob,options)
  }
  return dataURL(blob)
}
function dataURL(blob){
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.onabort = reader.onerror
    reader.readAsDataURL(blob)
  })
}

// The packaged editor and its worker share Cache Storage. Never fetch this
// synthetic key or accept an arbitrary URL supplied by a message.
const loadingPictures=new Map()
async function cachedPicture(hash){
  const cache=await caches.open('linkgo-article-files-v1')
  const response=await cache.match('https://linkgo.invalid/_linkgo/files/image/'+hash)
  if(response?.status!==200)throw Error()
  const blob=await completeImageBlob(response)
  if(blob.size>24*1024*1024||!/^image\/(?:png|jpeg|webp|gif|avif|bmp)$/.test(blob.type))throw Error()
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))
  if(Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')!==hash)throw Error()
  return dataURL(blob)
}

// Expand only inside an active writer slot, after duplicate/receipt checks.
// Never persist the expanded payload in the queue, or pass keys to a site.
export async function expandTaskPictures(message){
  if(!Array.isArray(message.images)||!message.images.some(row=>row?.cachedHash!==undefined))return message
  const images=[]
  // Distinct markers (including a cover) may refer to identical bytes.
  // Reuse only in this message. Later retries must check storage again.
  const resolved=new Map()
  for(const row of message.images){
    if(row?.cachedHash===undefined){images.push(row);continue}
    const {cachedHash:hash,...image}=row
    if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)||image.source!=='')throw Error('本机图片引用无效')
    try{
      let pending=resolved.get(hash)??loadingPictures.get(hash)
      if(!pending){
        pending=cachedPicture(hash).finally(()=>loadingPictures.delete(hash))
        loadingPictures.set(hash,pending)
      }
      resolved.set(hash,pending)
      images.push({...image,source:await pending})
    }catch{throw Error('第 '+(images.length+1)+' 张本机图片缺失或已损坏，请补回原图后重试')}
  }
  return {...message,images}
}
