import {archiveLimit,payloadLimit as limit,storedArchive} from './storedArchive'
import {assetFragment,assetKey,attachmentName,canRestoreFile,completeCachedFile,digest,ensureFileService,existingFileCache,filePath,kindOf,localFileReader,matchesAsset,originalName,storeBackupAsset} from './articleFiles'
import {cleanBody,platforms,type Draft} from './data'
import {markdownParser} from './markdown'
import {inlinePicture,isObsidianNoteId} from './markdownMetadata'
import {archive} from './markdownExport'
import {references} from './storageUsage'
import {validCrop,type SavedCrop} from './coverGeometry.ts'
import {articleSource} from '../../extension/articleSource.js'

const invalid='文章库备份不完整或格式不受支持。请使用 LinkGo 生成的原始备份。'
const tooLarge='备份超过 256 MB，请分批备份。'
const maxFiles=10000
const known=new Set<string>(platforms.map(([id])=>id))
const manifest='linkgo-library.json'
const checksum='linkgo-library.sha256'
type Progress=(text:string)=>void
type Resource={path:string,type:string,digest:string,name?:string}
type Saved=Omit<Draft,'id'|'recovered'>
type Plan={articles:Saved[],files:Map<string,{file:File,digest:string}>}

function validCover(src?:string){
  return !src||!!filePath(src)||src==='/assets/city-walk.webp'||/^https?:\/\//i.test(src)||inlinePicture.test(src)
}

function copyCrop(c:SavedCrop,cover?:string):SavedCrop{
  if(!validCrop(c)||!cover||!filePath(cover)?.startsWith('/_linkgo/files/image/'))throw new Error(invalid)
  const {original,ratio,x,y,zoom}=c
  return {original,ratio,x,y,zoom}
}

function articleCopy(value:Saved):Saved{
  if(typeof value?.title!=='string'||typeof value.body!=='string'||!Array.isArray(value.targets)||
    [value.markdown,value.excerpt,value.cover].some(v=>v!==undefined&&typeof v!=='string'))throw new Error(invalid)
  const {title,markdown,excerpt,modified,cover,source}=value
  const article:Saved={title,body:cleanBody(value.body),markdown,excerpt,cover,
    targets:[...new Set(value.targets.filter(id=>known.has(id)))]}
  if(modified!==undefined&&Number.isSafeInteger(modified)&&Math.abs(modified)<=8.64e15)article.modified=modified
  if(!validCover(cover))throw new Error(invalid)
  if(value.coverCrop!==undefined)article.coverCrop=copyCrop(value.coverCrop,cover)
  if(value.variants!==undefined){
    if(!value.variants||typeof value.variants!=='object'||Array.isArray(value.variants))throw new Error(invalid)
    article.variants={}
    for(const [id,v] of Object.entries(value.variants)){
      if(!known.has(id)||!v||typeof v!=='object'||Array.isArray(v)||
        [v.title,v.excerpt,v.cover].some(field=>field!==undefined&&typeof field!=='string')||
        !validCover(v.cover))throw new Error(invalid)
      article.variants[id]={title:v.title,excerpt:v.excerpt,cover:v.cover}
      if(v.coverCrop!==undefined)article.variants[id].coverCrop=copyCrop(v.coverCrop,v.cover)
    }
  }
  if(source?.platform==='markdown')article.source={platform:'markdown'}
  else if(source?.platform==='obsidian'){
    article.source=isObsidianNoteId(source.noteId)?{platform:'obsidian',noteId:source.noteId}:{platform:'obsidian'}
  }
  else if(source?.platform==='notion'&&typeof source.url==='string'&&/^https:\/\/www\.notion\.so\/[a-f0-9]{32}$/.test(source.url)){
    article.source={platform:'notion',url:source.url}
  }else if(source&&typeof source.url==='string'){
    const info=articleSource(source.url)
    if(info&&info.platform===source.platform)article.source=info
  }
  return article
}

export async function backupLibrary(drafts:Draft[],signal:AbortSignal,progress:Progress){
  signal.throwIfAborted()
  if(!drafts.length)throw new Error('没有可备份的文章。')
  const articles:Saved[]=[],resources:Resource[]=[]
  const paths=new Map<string,string>()
  for(const draft of drafts){
    signal.throwIfAborted()
    const article=articleCopy(draft)
    const local=references({...article,id:draft.id})
    // A backup made on localhost can be read on 127.0.0.1 or another device.
    articles.push(local.size?remap(article,path=>path):article)
    for(const path of local)if(!paths.has(path))paths.set(path,article.title||'未命名文章')
    if(articles.length%32===0){
      progress('正在整理文章 '+articles.length+' / '+drafts.length)
      await new Promise(resolve=>setTimeout(resolve,0))
    }
  }
  if(paths.size>maxFiles)throw new Error('文件数量超过 10000 个，请分批备份。')
  const zip=archive(signal,tooLarge)
  const read=localFileReader(existingFileCache)
  let total=0
  for(const [path,title] of paths){
    signal.throwIfAborted()
    const step='正在备份文件 '+(resources.length+1)+' / '+paths.size
    progress(step)
    const missing='《'+title.slice(0,60)+'》缺少本地文件，请补回后再备份。'
    const {response,blob}=await read(path,signal,async response=>{
      if(!response?.ok)throw new Error(missing)
      // Reject large video attachments before materializing their payload.
      if(Number(response.headers.get('Content-Length'))>limit-total)throw new Error(tooLarge)
      return {response,blob:await response.blob()}
    })
    if(!blob.size)throw new Error(missing)
    if(!completeCachedFile(response,blob))throw new Error('《'+title.slice(0,60)+'》的本地文件不完整，请补回原文件后再备份。')
    total+=blob.size
    if(total>limit)throw new Error(tooLarge)
    const hash=await digest(blob,signal,percent=>progress(step+' · 校验 '+percent+'%'))
    const type=blob.type.split(';')[0]||'application/octet-stream'
    if(kindOf({type})!==path.split('/')[3])throw new Error('《'+title.slice(0,60)+'》的本地文件类型不符，请重新添加。')
    const name=originalName(response)
    if(canRestoreFile(path)&&!await matchesAsset(path,type,name,hash,signal)){
      const reason=kindOf({type})==='image'?'本地图片校验失败，请补回原图。':'本地文件校验失败，请补回原文件。'
      throw new Error('《'+title.slice(0,60)+'》的'+reason)
    }
    resources.push({path,type,digest:hash,name})
    await zip.add('files/'+resources.length,blob)
  }
  signal.throwIfAborted()
  const index=new Blob([JSON.stringify({version:1,articles,resources})])
  if(total+index.size+64>limit)throw new Error(tooLarge)
  const hash=await digest(index,signal)
  await zip.add(manifest,index)
  await zip.add(checksum,new Blob([hash]))
  const blob=zip.finish()
  const now=new Date()
  const stamp=new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,19).replace(/[T:]/g,'-')
  return {blob,filename:'LinkGo-文章库-'+stamp+'.zip'}
}

// This format only stores numbered files, without compression. Reject
// arbitrary archives before inflation. Nothing is extracted to the filesystem.
export async function inspectLibrary(file:Blob,signal:AbortSignal,progress:Progress):Promise<Plan>{
  signal.throwIfAborted()
  if(file.size>archiveLimit)throw new Error(tooLarge)
  if(file.size<22)throw new Error(invalid)
  const single='这是单篇 Markdown 备份，请在文章编辑器选择「导入」。'
  try{
    const entries=await storedArchive(file,signal,maxFiles+2,name=>{
      if(/^(?:assets\/file-\d+\.|cover\.|[^/\\]+\.md$)/i.test(name))throw new Error(single)
      if(name!==manifest&&name!==checksum&&!/^files\/[1-9]\d{0,4}$/.test(name))throw new Error(invalid)
    },'library')
    const data=(name:string)=>{
      const entry=entries.get(name)
      if(!entry)throw new Error(invalid)
      return entry
    }
    const index=data(manifest)
    if(data(checksum).size!==64||await digest(index,signal)!==await data(checksum).text())throw new Error(invalid)
    signal.throwIfAborted()
    const saved=JSON.parse(await index.text())
    if(saved?.version!==1||!Array.isArray(saved.articles)||!saved.articles.length||
      !Array.isArray(saved.resources)||saved.resources.length!==entries.size-2)throw new Error(invalid)
    const articles:Saved[]=[]
    const expected=new Set<string>()
    for(const value of saved.articles){
      const article=articleCopy(value)
      articles.push(article)
      for(const path of references({...article,id:''}))expected.add(path)
      if(articles.length%32===0){
        progress('正在校验文章 '+articles.length+' / '+saved.articles.length)
        await new Promise(resolve=>setTimeout(resolve,0))
        signal.throwIfAborted()
      }
    }
    const files:Plan['files']=new Map()
    for(const [i,info] of saved.resources.entries()){
      signal.throwIfAborted()
      const step='正在校验文件 '+(i+1)+' / '+saved.resources.length
      progress(step)
      const {path,type,digest:hash,name}=info as Resource
      if(!expected.delete(path)||typeof type!=='string'||!/^[-\w.+]+\/[-\w.+]+$/.test(type))throw new Error(invalid)
      const asset=new File([data('files/'+(i+1))],attachmentName(name)??path.split('/').at(-1)!,{type})
      if(kindOf(asset)!==path.split('/')[3]||await digest(asset,signal,percent=>progress(step+' · '+percent+'%'))!==hash)throw new Error(invalid)
      if(canRestoreFile(path)&&!await matchesAsset(path,asset.type,attachmentName(name),hash,signal))throw new Error(invalid)
      files.set(path,{file:asset,digest:hash})
    }
    if(expected.size)throw new Error(invalid)
    return {articles,files}
  }catch(error){
    signal.throwIfAborted()
    if(error instanceof Error&&error.message===single)throw error
    throw new Error(invalid)
  }
}

// A repair never imports articles or trusts the archive's paths. Only reuse
// digests of immutable File snapshots verified by this inspection.
export async function repairFromBackup(backup:Blob,missing:string[],signal:AbortSignal,progress:Progress){
  const plan=await inspectLibrary(backup,signal,progress)
  const needed=new Set(missing.filter(canRestoreFile))
  const repaired:string[]=[]
  for(const {file,digest:hash} of plan.files.values()){
    signal.throwIfAborted()
    if(!needed.size)break
    const key=await assetKey(file.type,file.name,hash,signal)
    const path='/_linkgo/files/'+kindOf(file)+'/'+key
    if(!needed.delete(path))continue
    progress('正在补回文件 '+(repaired.length+1))
    signal.throwIfAborted()
    if(!repaired.length)await ensureFileService()
    signal.throwIfAborted()
    repaired.push(await storeBackupAsset(file,key,signal))
  }
  return repaired
}

function remap(article:Saved,resolve:(path:string)=>string):Saved{
  const restored=(raw:string,syntax:'url'|'markdown'='url')=>{
    const path=filePath(raw)
    return path?resolve(path)+assetFragment(raw,syntax):raw
  }
  const draft={...article}
  if(draft.cover)draft.cover=restored(draft.cover)
  if(article.variants)draft.variants=Object.fromEntries(Object.entries(article.variants).map(([id,v])=>
    [id,{...v,cover:v.cover?restored(v.cover):v.cover}]))
  for(const item of [draft,...Object.values(draft.variants??{})]){
    if(item.coverCrop)item.coverCrop={...item.coverCrop,original:restored(item.coverCrop.original)}
  }
  function html(text:string){
    if(!text.includes('/_linkgo/files/'))return text
    const content=document.createElement('template')
    content.innerHTML=text
    let changed=false
    for(const el of content.content.querySelectorAll('img[src],video[src],audio[src],a[href]')){
      const attr=el.tagName==='A'?'href':'src'
      const raw=el.getAttribute(attr)!
      const next=restored(raw)
      if(next===raw)continue
      el.setAttribute(attr,next)
      changed=true
    }
    return changed?content.innerHTML:text
  }
  draft.body=html(draft.body)
  const source=draft.markdown
  if(source?.includes('/_linkgo/files/')){
    let cursor=0
    const parts:string[]=[]
    markdownParser.parse(source).iterate({enter(node){
      const block=node.name==='HTMLBlock'
      if(!block&&node.name!=='URL')return
      const parent=node.node.parent
      const link=parent?.name==='Link'||parent?.name==='Image'
      // GFM may parse the link label itself as a second URL.
      if(link&&node.from<(parent.getChildren('LinkMark')[1]?.to??0))return
      const raw=source.slice(node.from,node.to)
      const dest=raw.replace(/^<(.+)>$/,'$1')
      // Lezer treats tables and disclosure blocks as opaque HTML. Only
      // change real media attributes, never text or fenced code examples.
      const next=block?html(raw):restored(dest,'markdown')
      if(next===(block?raw:dest))return
      if(!block&&!link&&parent?.name!=='LinkReference'){
        const bracket=parent?.name==='Autolink'?1:0
        parts.push(source.slice(cursor,node.from-bracket),'[',raw,'](',next,')')
        cursor=node.to+bracket
        return
      }
      parts.push(source.slice(cursor,node.from),!block&&raw!==dest?'<'+next+'>':next)
      cursor=node.to
    }})
    draft.markdown=parts.join('')+source.slice(cursor)
  }
  return draft
}

// Share a verified existing file if possible. Repeated imports of the same
// backup reuse content-addressed assets even if a prior import was interrupted.
async function restoreAssets(plan:Plan,signal:AbortSignal,progress:Progress){
  const urls=new Map<string,string>()
  if(!plan.files.size)return urls
  const read=localFileReader()
  const pending=new Map<string,File>()
  let bytes=0
  for(const [path,{file,digest:hash}] of plan.files){
    signal.throwIfAborted()
    progress('正在检查本地文件 '+(urls.size+1)+' / '+plan.files.size)
    const kind=kindOf(file)
    const key=await assetKey(file.type,file.name,hash,signal)
    const target='/_linkgo/files/'+kind+'/'+key
    let reuse=false
    for(const candidate of new Set([path,target])){
      const entry=await read(candidate,signal,async stored=>stored?{stored,blob:await stored.blob()}:undefined)
      if(!entry)continue
      const {stored,blob}=entry
      if(completeCachedFile(stored,blob)&&blob.type.split(';')[0]===file.type&&blob.size===file.size&&await digest(blob,signal)===hash&&
        (kind!=='file'||(originalName(stored)??candidate.split('/').at(-1))===file.name)){
        urls.set(path,candidate)
        reuse=true
        break
      }
      if(candidate===target)throw new Error('本地文件与备份校验不符，已停止恢复，未覆盖原文件。')
    }
    if(!reuse){
      urls.set(path,target)
      if(!pending.has(key)){pending.set(key,file);bytes+=file.size}
    }
  }
  if(bytes&&navigator.storage?.estimate){
    // Estimates may be unavailable in private windows. Cache writes and the
    // final IndexedDB transaction still handle actual quota errors.
    const storage=await navigator.storage.estimate().catch(()=>undefined)
    if(storage?.quota&&storage.usage!==undefined&&bytes>storage.quota-storage.usage){
      throw new Error('可用空间不足以恢复本地文件，请腾出空间后再试。')
    }
  }
  let done=0
  for(const [key,file] of pending){
    signal.throwIfAborted()
    progress('正在恢复文件 '+(++done)+' / '+pending.size)
    signal.throwIfAborted()
    await storeBackupAsset(file,key,signal)
  }
  return urls
}

export async function restoreLibrary(plan:Plan,signal:AbortSignal,progress:Progress){
  signal.throwIfAborted()
  const urls=await restoreAssets(plan,signal,progress)
  signal.throwIfAborted()
  const copies:Draft[]=[]
  for(const article of plan.articles){
    const copy=urls.size?remap(article,path=>urls.get(path)??path):article
    copies.push({...copy,id:crypto.randomUUID(),recovered:true})
    if(copies.length%32===0){
      progress('正在恢复文章 '+copies.length+' / '+plan.articles.length)
      await new Promise(resolve=>setTimeout(resolve,0))
      signal.throwIfAborted()
    }
  }
  return copies
}
