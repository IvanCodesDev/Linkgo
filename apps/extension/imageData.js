import {pictureAnimation,partialImage,incompleteLength,rasterType,imageType,IncompleteImage,ImageBackoff,completeImageBlob} from './imageMetadata.mjs'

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

// The uploader and the ImageX receipt reader must identify the same slots.
// Keep offsets in the original string, including CRLF, and do not interpret
// examples inside code, comments, quoted attributes or ordinary link titles.
export function* markdownPictures(text){
  if(!text.includes('![')&&!/<img[\s/>]/i.test(text))return
  const lines=text.replace(/\r(?!\n)/g,'\n').split('\n')
  const tag=/<\/?[a-z][\w:-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/iy
  const destination=/\]\((\s*)(?:<([^<>\r\n]+)>|([^\s<>()]+))(?:\s+(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\((?:[^()\\]|\\[\s\S])*\)))?\s*\)/y
  const escaped=index=>{
    let start=index
    while(text[start-1]==='\\')start--
    return (index-start)%2===1
  }
  // Code spans may cross soft breaks. Index the last equal-length run once
  // per paragraph so that an unmatched backtick cannot hide a later photo.
  const closes=new Map()
  const unquote=line=>line.replace(/^(?: {0,3}>[ \t]?)+/,'')
  function opening(line){
    const mark=line.match(/^ {0,3}(?:(?:\d{1,9}[.)]|[+*-])[ \t]+)?(\x60{3,}|~{3,})/)
    if(mark&&!(mark[1][0]==='\x60'&&line.slice(mark[0].length).includes('\x60')))return mark[1]
  }
  let next=0
  function hasCloser(run,row,offset){
    if(next<=row){
      closes.clear()
      for(next=row;next<lines.length&&lines[next].trim();next++){
        if(next>row){
          const inner=unquote(lines[next])
          if(!inner.trim()||opening(inner)||/^ {0,3}#{1,6}(?:\s|$)/.test(inner))break
        }
        for(const tick of lines[next].matchAll(/\x60+/g))closes.set(tick[0],{row:next,offset:tick.index})
      }
    }
    const last=closes.get(run)
    return last&&(last.row>row||last.offset>offset)
  }
  const brackets=[]
  let fence,raw,inline='',canIndent=true,listIndent=0,tables=0,from=0,skip=0
  for(let row=0;row<lines.length;row++){
    const line=lines[row],base=from
    from+=line.length+1
    if(skip>=from)continue
    const inner=unquote(line)
    const depth=line.slice(0,line.length-inner.length).split('>').length-1
    const indent=inner.match(/^[ \t]*/)[0].replaceAll('\t','    ').length
    if(fence){
      // A fence cannot extend beyond the enclosing quote or list item.
      if(depth===fence.depth&&(!inner.trim()||indent>=fence.indent)){
        if(fence.close.test(inner.slice(fence.indent))){fence=null;canIndent=true}
        continue
      }
      fence=null
      listIndent=0
      canIndent=true
    }
    if(!inner.trim()){canIndent=true;inline='';tables=0;brackets.length=0;continue}
    if(!raw&&!tables&&!inline&&skip<=base){
      const list=inner.match(/^ {0,3}(?:\d{1,9}[.)]|[+*-])[ \t]+/)
      if(list)listIndent=list[0].length
      else if(canIndent&&indent<listIndent)listIndent=0
      if(canIndent&&indent>=listIndent+4)continue
    }
    canIndent=false
    const mark=!raw&&!tables&&skip<=base&&opening(inner.slice(Math.min(indent,listIndent)))
    if(mark){
      inline=''
      brackets.length=0
      fence={depth,indent:listIndent,close:new RegExp('^ {0,3}'+mark[0]+'{'+mark.length+',}\\s*$')}
      continue
    }
    for(const token of line.matchAll(/\x60+|[<\[\]]/g)){
      const index=base+token.index
      if(index<skip)continue
      const part=token[0]
      if(inline){
        if(part===inline)inline=''
        continue
      }
      if(!raw&&escaped(index))continue
      if(part==='<'){
        if(!raw&&text.startsWith('<!--',index)){
          const end=text.indexOf('-->',index+4)
          if(end<0)return
          skip=end+3
          continue
        }
        tag.lastIndex=index
        const html=tag.exec(text)?.[0]
        if(!html)continue
        skip=tag.lastIndex
        if(raw){
          if(html.toLowerCase().replace(/\s+>$/,'>')===raw)raw=undefined
        }else if(/^<img(?=[\s/>])/i.test(html))yield {index,tag:html,end:skip}
        else if(/^<table(?=[\s>])/i.test(html))tables++
        else if(tables&&/^<\/table\s*>/i.test(html))tables--
        else{
          const open=html.match(/^<(pre|code|textarea|script|style)(?=[\s>])/i)
          if(open)raw='</'+open[1].toLowerCase()+'>'
        }
        continue
      }
      if(raw||tables)continue
      if(part[0]==='\x60'){
        if(hasCloser(part,row,token.index))inline=part
        continue
      }
      if(part==='['){brackets.push(index);continue}
      const open=brackets.pop()
      if(open===undefined||text[index+1]!=='(')continue
      destination.lastIndex=index
      const match=destination.exec(text)
      if(!match||/\r?\n[ \t]*\r?\n/.test(match[0]))continue
      skip=destination.lastIndex
      if(text[open-1]!=='!'||escaped(open-1))continue
      const start=index+2+match[1].length+(match[2]===undefined?0:1)
      yield {index:open-1,start,url:match[2]??match[3],end:skip}
    }
  }
}

// Only the real src attribute of an image may receive the original bytes.
// Keep the tag offset too, for writers that have already saved a suffix.
function pictureSource({tag,index}){
  const sources=[...tag.matchAll(/"[^"]*"|'[^']*'|\ssrc(?=[\s=/>])(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gi)]
    .filter(attr=>/^\s/.test(attr[0]))
  const [attr]=sources
  if(!attr)return {index,count:0}
  const start=index+attr.index
  return {index,count:sources.length,key:attr[1]??attr[2]??attr[3],start:start+1,end:start+attr[0].length}
}

export function* htmlPictureSlots(html){
  const tags=/<!--[\s\S]*?-->|<[a-z][\w:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi
  for(const token of html.matchAll(tags)){
    if(/^<img(?=[\s/>])/i.test(token[0]))yield pictureSource({tag:token[0],index:token.index})
  }
}

export function htmlPictureCount(html){
  let count=0
  for(const slot of htmlPictureSlots(html))count++
  return count
}

// Studio sends a serialized HTML fragment, optionally with a Markdown
// companion containing the same images (including retained HTML tables).
// Bind the slots before visiting the platform. Replacing in a single pass
// keeps a short marker out of prose and out of URLs inserted earlier.
export function articlePicturePlan(label,{html,markdown,images,cover}){
  if(typeof html!=='string'||!Array.isArray(images)||markdown!==undefined&&typeof markdown!=='string')
    throw Error(label+'稿件或配图记录不完整')
  const markers=new Set()
  for(const image of images){
    const key=image?.marker
    if(typeof key!=='string'||!/^[\w-]{1,128}$/.test(key)||markers.has(key))
      throw Error(label+'配图标识无效或重复，请返回编辑器检查图片')
    markers.add(key)
  }
  if(cover!=null&&cover!==''&&!markers.has(cover))throw Error(label+'未收到对应的封面图片，请重新选择封面')
  function scan(text,isMarkdown){
    const slots=[]
    for(const token of isMarkdown?markdownPictures(text):htmlPictureSlots(text)){
      const error=()=>Error(label+'正文第 '+(slots.length+1)+' 张图片缺少唯一原图，请返回编辑器检查图片')
      if(token.url!==undefined){
        const {url:key,start}=token
        if(!markers.has(key)&&!/^linkgoasset[a-f0-9]{32}$/.test(key))continue
        if(!markers.has(key))throw error()
        slots.push({start,end:start+key.length,key,markdown:true})
        continue
      }
      const {key,count,start,end}=isMarkdown?pictureSource(token):token
      // Markdown examples can contain literal HTML with external URLs.
      if(isMarkdown&&!markers.has(key)&&!/^linkgoasset[a-f0-9]{32}$/.test(key))continue
      if(count!==1||!markers.has(key))throw error()
      slots.push({start,end,key})
    }
    return slots
  }
  const tags=scan(html,false)
  const links=markdown===undefined?undefined:scan(markdown,true)
  if(links&&html.trim()&&(links.length!==tags.length||links.some(({key},i)=>key!==tags[i].key)))
    throw Error(label+'正文和 Markdown 的图片数量或顺序不一致，请返回编辑器检查图片')
  const order=(links??tags).map(slot=>slot.key)
  const used=new Set(order)
  for(const key of markers)if(key!==cover&&!used.has(key))throw Error(label+'正文缺少图片位置，请返回编辑器检查图片')
  function fill(text,slots,urls,verbatim=false){
    const parts=[]
    let at=0
    for(const {start,end,key,markdown} of slots){
      const url=urls.get(key)
      if(!url)throw Error(label+'正文图片未上传完整，已停止写入')
      // Some writers keep the exact Markdown spelling in a receipt. Do
      // not escape it a second time when reconstructing a saved document.
      const address=verbatim?url:markdown?markdownImageAddress(url):url.replaceAll('&','&amp;')
      parts.push(text.slice(at,start),markdown?address:'src="'+address.replaceAll('"','&quot;')+'"')
      at=end
    }
    return parts.join('')+text.slice(at)
  }
  const render=(urls,{verbatimMarkdown=false}={})=>({
    html:fill(html,tags,urls),markdown:links?fill(markdown,links,urls,verbatimMarkdown):undefined
  })
  // An independent cover can also appear in the body. Only real picture
  // slots count towards an editor's list of inline attachments.
  render.inBody=key=>used.has(key)
  render.order=Object.freeze(order)
  return render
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

// A bundled editor can already have the complete file even if the worker
// cannot fetch a data URL. Decode only bounded, canonical FileReader output.
// Never use a failed remote response, or draw an animated image to canvas.
async function inlineRaster(source,signal){
  const header=/^data:image\/(?:png|jpeg|webp|gif|avif|bmp);base64,/i.exec(source)
  if(!header)return
  const encoded=source.slice(header[0].length)
  if(!encoded||encoded.length%4||encoded.length>32*1024*1024||!/^[a-z0-9+/]+={0,2}$/i.test(encoded))return
  const parts=[]
  for(let i=0;i<encoded.length;i+=65536){
    const block=encoded.slice(i,i+65536)
    if(Uint8Array.fromBase64)parts.push(Uint8Array.fromBase64(block))
    else{
      const raw=atob(block),bytes=new Uint8Array(raw.length)
      for(let j=0;j<raw.length;j++)bytes[j]=raw.charCodeAt(j)
      parts.push(bytes)
    }
  }
  const head=parts[0].subarray(0,256)
  const type=imageType('',head)||(head[0]===66&&head[1]===77?'image/bmp':'')
  if(!type)return
  const file=new Blob(parts,{type})
  const preview=await createImageBitmap(file,{resizeWidth:1,resizeHeight:1})
  preview.close()
  signal.throwIfAborted()
  return file
}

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
        if(!retry||delayed||!(response.ok&&partial||[408,500,502,503,504].includes(response.status))){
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
      if(signal.aborted||error.name==='TimeoutError'||!(interruptedRead(error)||error instanceof IncompleteImage))throw error
      if(delayed)throw new ImageBackoff()
      if(!remote&&interruptedRead(error)){
        const local=await inlineRaster(source,signal).catch(()=>null)
        signal.throwIfAborted()
        if(local)return local
        throw new IncompleteImage('本机原图读取失败，请检查图片文件')
      }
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

export async function imageFile(source,options={}) {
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
  return blob
}

// The cache digest still uses the same encoded representation. Keep the
// prepared Blob for uploads in the worker instead of fetching the data URL.
export async function preparedUpload(source,options){
  const file=await imageFile(source,options)
  return {file,data:await dataURL(file)}
}

export async function imageData(source,options){
  return dataURL(await imageFile(source,options))
}
function dataURL(blob){
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new DOMException('读取图片文件失败','NotReadableError'))
    reader.onabort = reader.onerror
    reader.readAsDataURL(blob)
  })
}

// The packaged editor and its worker share Cache Storage. Never fetch this
// synthetic key or accept an arbitrary URL supplied by a message.
const loadingPictures=new Map()
const interruptedRead=error=>error instanceof TypeError||
  ['AbortError','NetworkError','NotReadableError','TimeoutError','UnknownError'].includes(error?.name)
async function cachedPicture(hash,retry=true){
  // Reopen a cold or interrupted cache once, *inside* the shared promise.
  // A missing key, partial response or digest mismatch is definitive.
  // This read completes before any writer can upload or create a draft.
  try{return await readCachedPicture(hash)}
  catch(error){
    if(!retry||!interruptedRead(error))throw error
    await new Promise(resolve=>setTimeout(resolve,250))
    return cachedPicture(hash,false)
  }
}
async function readCachedPicture(hash){
  if(!globalThis.caches)throw new DOMException('','SecurityError')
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
    }catch(error){
      if(['SecurityError','NotAllowedError'].includes(error?.name))
        throw Error('无法访问本机图片，请检查浏览器的存储权限')
      const label='第 '+(images.length+1)+' 张本机图片'
      if(interruptedRead(error))throw Error(label+'读取中断，请稍后重试')
      throw Error(label+'缺失或已损坏，请补回原图后重试')
    }
  }
  return {...message,images}
}
