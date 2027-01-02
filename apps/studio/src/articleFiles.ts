import {pictureMime} from './markdownMetadata.ts'
import {rasterType} from '../../extension/imageMetadata.mjs'
import {cacheInterrupted,cacheName,ensureFileService,fileCacheKey} from './fileService.ts'
export {ensureFileService,existingFileCache,localFileReader,openFileCache,resumeFileService} from './fileService.ts'

export type FileKind='image'|'video'|'audio'|'file'
export const fileKinds:Record<FileKind,string>={image:'图片',video:'视频',audio:'音频',file:'附件'}
export function kindOf(file:Pick<File,'type'>):FileKind{
  for(const kind of ['image','video','audio'] as const)if(file.type.startsWith(kind+'/'))return kind
  return 'file'
}
// The native file picker and Windows clipboard may omit a MIME type.
// Use the suffix to reserve a slot only. imageFile must still recognize
// the bytes before storage. Never reclassify old attachment identities.
export function pictureInput(file:File){
  return file.type.startsWith('image/')||(!file.type||file.type==='application/octet-stream')&&!!pictureMime(file.name)
}
export async function incomingFile(file:File){
  return pictureInput(file)?imageFile(file):file
}
// Match the browser's single attribute decoding pass on rendered image
// sources. Only isolated character references enter this inert template.
const entities=new Map<string,string>()
function decodeEntity(token:string){
  const cached=entities.get(token)
  if(cached!==undefined)return cached
  const template=document.createElement('template')
  template.innerHTML='<span data-char="'+token+'"></span>'
  const value=template.content.firstElementChild!.getAttribute('data-char')!
  if(entities.size<256)entities.set(token,value)
  return value
}
export function markdownFileAddress(raw:string){
  return raw.replace(/^<(.+)>$/,'$1').replace(/\\([!-/:-@[-\x60{-~])/g,'$1')
    .replace(/&(?:#\d{1,10}|#x[\da-f]{1,8}|[a-z][\da-z]{0,31});/gi,decodeEntity)
}

// Page, time and crop fragments belong to the occurrence, never the asset.
// HTML and rendered attributes have already been decoded once. A Markdown
// destination still has escapes. Old vault reservations require exact bytes.
export function assetFragment(raw:string,syntax:'url'|'markdown'|'v2'='url'){
  const index=raw.indexOf('#')
  if(index<0)return ''
  const value=raw.slice(index)
  if(syntax==='v2')return value.replace(/[\s"'<>\\()\x60]/g,c=>
    /['()]/.test(c)?'%'+c.charCodeAt(0).toString(16):encodeURIComponent(c))
  const fragment=syntax==='markdown'?markdownFileAddress(value):value
  return fragment.replace(/[^\x21-\x7e]|["'<>\\()\x60|\[\]^{}]/gu,c=>{
    if(/['()]/.test(c))return '%'+c.charCodeAt(0).toString(16)
    return encodeURIComponent(/^[\ud800-\udfff]$/.test(c)?'\ufffd':c)
  }).replace(/&(?=(?:#\d{1,10}|#x[\da-f]{1,8}|[a-z][\da-z]{0,31});)/gi,'%26')
}
// Identify local media without following URLs from the document.
export function filePath(raw:string|null|undefined){
  if(!raw?.includes('/_linkgo/files/'))return
  try{
    const origin=globalThis.location?.origin??document.location.origin
    const url=new URL(raw,origin)
    if(url.origin===origin&&!url.username&&!url.password&&!url.search&&/^\/_linkgo\/files\/(?:image|file|audio|video)\/[\w-]+$/.test(url.pathname))return url.pathname
  }catch{ /* Ignore malformed links in older drafts. */ }
}
// Keep the same SHA-256 as existing images and ZIPs. WebCrypto needs one
// contiguous buffer, so feed large blobs to an incremental hash instead.
export async function digest(blob:Blob,signal?:AbortSignal,progress?:(percent:number)=>void){
  signal?.throwIfAborted()
  const chunk=2*1024*1024
  let result:Uint8Array
  if(blob.size<=chunk){
    const bytes=await blob.arrayBuffer()
    signal?.throwIfAborted()
    result=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  }else{
    const {sha256}=await import('@noble/hashes/sha2.js')
    const hash=sha256.create()
    let previous=-1
    for(let offset=0;offset<blob.size;offset+=chunk){
      signal?.throwIfAborted()
      const bytes=await blob.slice(offset,offset+chunk).arrayBuffer()
      signal?.throwIfAborted()
      hash.update(new Uint8Array(bytes))
      const percent=Math.floor((offset+bytes.byteLength)*100/blob.size)
      if(progress&&percent>previous){
        progress(percent)
        previous=percent
      }
    }
    result=hash.digest()
  }
  signal?.throwIfAborted()
  return Array.from(result,byte=>byte.toString(16).padStart(2,'0')).join('')
}
export function attachmentName(name:unknown){
  if(typeof name!=='string'||name.length>255||/[\\/\x00-\x1f]/.test(name)||/^\.+$/.test(name))return
  return name||undefined
}
export function originalName(response:Response){
  const value=response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  try{return value?attachmentName(decodeURIComponent(value)):undefined}catch{return}
}
// Only for raw, local cache entries. A digest calculated from a truncated
// legacy file would otherwise make the incomplete copy look authoritative.
export function validCacheHeaders(response:Response){
  const length=response.headers.get('Content-Length')
  return response.ok&&response.status===200&&!response.headers.has('Content-Range')&&
    (length===null||/^\d+$/.test(length)&&Number.isSafeInteger(Number(length))&&Number(length)>0)
}
export function completeCachedFile(response:Response,blob:Blob){
  const length=response.headers.get('Content-Length')
  return validCacheHeaders(response)&&blob.size>0&&(length===null||Number(length)===blob.size)
}
function storedType(file:Pick<File,'type'>){
  return kindOf(file)==='file'?'application/octet-stream':file.type.split(';')[0]
}
// These are the same identities used by version 1 library restores. Media
// needs its MIME type and downloaded attachments also need the original name.
export async function assetKey(type:string,name:string|undefined,hash:string,signal?:AbortSignal){
  const kind=kindOf({type})
  if(kind==='image')return hash
  if(kind==='file'&&!attachmentName(name))throw new Error('附件名称无效，请重新选择。')
  return digest(new Blob([JSON.stringify([storedType({type}),kind==='file'?name:'',hash])]),signal)
}
async function assetPath(file:File,hash:string,signal?:AbortSignal){
  return '/_linkgo/files/'+kindOf(file)+'/'+await assetKey(file.type,file.name,hash,signal)
}
export async function imagePath(file:Blob){
  return '/_linkgo/files/image/'+await digest(file)
}
export function canRestoreFile(src:string){
  return /^\/_linkgo\/files\/(?:image|video|audio|file)\/[0-9a-f]{64}$/.test(src)
}
export async function matchesAsset(path:string,type:string,name:string|undefined,hash:string,signal:AbortSignal){
  const kind=kindOf({type})
  if(!canRestoreFile(path)||kind!==path.split('/')[3]||kind==='file'&&!attachmentName(name))return false
  return path.endsWith('/'+await assetKey(type,name,hash,signal))
}
export function canRestoreImage(src:string){
  return /^\/_linkgo\/files\/image\/[0-9a-f]{64}$/.test(src)
}
// Preview and dispatch must agree on the bytes, including on legacy URLs
// where there is no content hash. A decoder can display a partial JPEG.
export class ChangedImage extends Error {}
export async function checkedLocalImage(response:Response,path:string,signal:AbortSignal){
  signal.throwIfAborted()
  // The file worker rejects partial entries with 422 before serving any bytes.
  if(!response.ok&&response.status!==422)throw new Error('无法读取稿件图片')
  if(!validCacheHeaders(response))throw new ChangedImage('不完整，请补回原图后再分发')
  const blob=await response.blob()
  signal.throwIfAborted()
  if(!completeCachedFile(response,blob)||!blob.type.startsWith('image/'))throw new ChangedImage('不完整，请补回原图后再分发')
  if(canRestoreImage(path)&&!path.endsWith('/'+await digest(blob,signal)))throw new ChangedImage('与保存时的原图不符，请补回原图后再分发')
  return blob
}
export function isLocalImage(src:string){
  return src.startsWith('/_linkgo/files/image/')||!!filePath(src)?.startsWith('/_linkgo/files/image/')
}
// Image keys depend only on their bytes. Normalize the metadata on new
// writes so another import of the same photo cannot change its decoder.
// A validated File is immutable and can go straight from preview to storage.
const labeledPictures=new WeakSet<File>()
export async function imageFile(file:File,declared=file.type){
  if(labeledPictures.has(file)&&file.type===declared)return file
  const type=await rasterType(file,declared)
  if(!type)throw Error('无法识别图片格式，请重新选择')
  const result=file.type===type?file:new File([file],file.name,{type,lastModified:file.lastModified})
  labeledPictures.add(result)
  return result
}
export async function storeFile(file:File,signal?:AbortSignal){
  signal?.throwIfAborted()
  if(!file.size)throw new Error('文件为空，请重新选择。')
  await ensureFileService()
  const kind=kindOf(file)
  if(kind==='image')file=await imageFile(file)
  const hash=await digest(file,signal)
  return writeFile(file,kind,await assetPath(file,hash,signal),signal,hash)
}
// Restore destinations are computed locally from verified bytes and metadata,
// never supplied by a ZIP entry. Concurrent restores can share the same key.
export async function storeBackupAsset(file:File,key:string,signal?:AbortSignal){
  if(!file.size||!/^[a-f0-9]{64}$/.test(key))throw new Error('备份文件无效。')
  const kind=kindOf(file)
  return writeFile(file,kind,'/_linkgo/files/'+kind+'/'+key,signal)
}
async function writeFile(file:File,kind:FileKind,url:string,signal?:AbortSignal,reuseHash?:string){
  signal?.throwIfAborted()
  const headers=new Headers({'Content-Type':storedType(file),'Accept-Ranges':'bytes',
    'Content-Length':String(file.size),'X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"})
  if(kind==='file')headers.set('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name))
  const key=fileCacheKey(url)
  async function inspect(){
    signal?.throwIfAborted()
    const cache=await caches.open(cacheName)
    signal?.throwIfAborted()
    if(reuseHash){
      const existing=await cache.match(key)
      signal?.throwIfAborted()
      if(existing?.ok&&existing.headers.get('Content-Length')===String(file.size)&&
        existing.headers.get('Content-Type')===storedType(file)&&(kind!=='file'||originalName(existing)===file.name)){
        // A valid-looking cache key and byte count do not prove the stored
        // content survived intact. A fresh original can heal that exact key.
        const cached=await existing.blob().catch(()=>undefined)
        if(cached&&completeCachedFile(existing,cached)&&await digest(cached,signal)===reuseHash)return {cache,matched:true}
      }
    }
    return {cache,matched:false}
  }
  try{
    // Reopen a cold handle once, before writing. A miss is a valid lookup.
    const {cache,matched}=await inspect().catch(async error=>{
      signal?.throwIfAborted()
      if(!cacheInterrupted(error))throw error
      await new Promise(resolve=>setTimeout(resolve,150))
      return inspect()
    })
    signal?.throwIfAborted()
    if(matched)return url
    try{
      await cache.put(key,new Response(file,{headers}))
    }catch(error){
      // A lost acknowledgement can follow a successful local commit. Only
      // exact readback of the original is proof. Never send a second put.
      signal?.throwIfAborted()
      if(!reuseHash||!cacheInterrupted(error)||!(await inspect()).matched)throw error
    }
    // Cache.put cannot be interrupted. Never delete a content-addressed
    // file shared by other drafts, but stop the cancelled caller here.
    signal?.throwIfAborted()
  }catch(error){
    signal?.throwIfAborted()
    if((error instanceof Error||error instanceof DOMException)&&error.name==='QuotaExceededError')
      throw new DOMException('浏览器存储空间不足，请腾出空间后重试。','QuotaExceededError')
    throw new Error('无法保存本地文件，请检查浏览器存储设置。')
  }
  return url
}

// Restore only exact originals so all references, including immutable task
// snapshots, continue to resolve without rewriting any Markdown or receipts.
export async function repairFiles(missing:string[],files:File[],signal:AbortSignal,progress:(count:number)=>void){
  const needed=new Set(missing.filter(canRestoreFile))
  const kinds=new Set([...needed].map(path=>path.split('/')[3]))
  const restored:string[]=[]
  for(const [index,file] of files.entries()){
    signal.throwIfAborted()
    if(!needed.size)break
    progress(index+1)
    const kind=kindOf(file)
    const picture=kinds.has('image')&&pictureInput(file)
    if(!file.size||!kinds.has(kind)&&!picture)continue
    const hash=await digest(file,signal)
    const matches:[string,File][]=[]
    if(kind!=='image'&&kinds.has(kind)){
      const url=await assetPath(file,hash,signal)
      if(needed.has(url))matches.push([url,file])
    }
    const src='/_linkgo/files/image/'+hash
    if(picture&&needed.has(src)){
      const typed=await imageFile(file).catch(()=>undefined)
      if(typed)matches.push([src,typed])
    }
    signal.throwIfAborted()
    if(!matches.length)continue
    await ensureFileService()
    for(const [url,original] of matches){
      signal.throwIfAborted()
      await writeFile(original,kindOf(original),url,signal)
      restored.push(url)
      needed.delete(url)
    }
  }
  return restored
}
export function restoreImages(missing:string[],files:File[],signal:AbortSignal,progress:(count:number)=>void){
  return repairFiles(missing.filter(canRestoreImage),files,signal,progress)
}
// Marked removes bracket escapes before parsing the contents of an image
// label. Prevent nested links, footnotes or reference labels from changing
// the literal caption. Keep simple brackets readable in Markdown.
export function pictureLabel(value:string){
  const nested=/\]\s*[(\[]|\[\^/.test(value)
  return value.replace(/[\r\n]/g,' ').replace(/[\\[\]$*_\x60<>~&|]/g,c=>
    nested&&(c==='['||c===']')?'&#'+c.charCodeAt(0)+';':'\\'+c)
}
export function fileLabel(label:string,kind:FileKind){
  const text=label.replace(/[\r\n]/g,' ').trim()||fileKinds[kind]
  if(kind==='image')return pictureLabel(text)
  return text.replace(/[\\[\]*_`<>~&|]/g,'\\$&')
}

export function fileMarkup(label:string,url:string,kind:FileKind){
  return (kind==='image'?'!':'')+'['+fileLabel(label,kind)+']('+url+')'
}

export function formatBytes(bytes:number){
  const units=['B','KiB','MiB','GiB','TiB']
  let index=0
  while(bytes>=1024&&index<units.length-1){bytes/=1024;index++}
  return Number(bytes.toFixed(1))+' '+units[index]
}
