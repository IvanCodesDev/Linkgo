import {Zip,ZipPassThrough} from 'fflate'
import {inlineRaster} from './embeddedPicture'
import {assetFragment,canRestoreFile,completeCachedFile,digest,filePath,localFileReader,matchesAsset,originalName} from './articleFiles'
import {blockLinks} from './htmlPictures'
import {articleResources,resourceAddress} from './editorResources'
import {checkConvertedMarkdown,clipboardTemplate,compactDeliveryTables,linkDestination,markdownFormulaRanges,markdownParser,openMarkdown,protectTableCells,renderMarkdown} from './markdown'
import type {Draft} from './data'
import {formulaIndent,isDisplay} from './formulaSyntax'
import {archiveAssets,attachmentSuffix,formats,inlinePicture as inlineImage,markdownBytes,markdownHeader,originalFormats,pictureBytes} from './markdownMetadata'
import {rasterType} from '../../extension/imageMetadata.mjs'
import {payloadLimit} from './storedArchive'

type Snapshot={title:string,source:string,excerpt?:string,cover?:string,images:Map<string,string>,offline?:boolean}
type Progress=(message:string)=>void
const aliases:Record<string,string>={
  'audio/x-wav':'audio/wav','audio/wave':'audio/wav','audio/x-m4a':'audio/mp4','audio/mp3':'audio/mpeg',
  'audio/x-flac':'audio/flac','audio/x-aiff':'audio/aiff','video/avi':'video/x-msvideo'
}
const tooLarge='导出文件超过 256 MB，请拆分稿件后再试。'
class CapacityError extends Error{}
const sample='/assets/city-walk.webp'

export function safeName(title:string){
  const clean=Array.from(title.replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'_')).slice(0,60).join('').trim().replace(/[. ]+$/,'')
  if(/^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(clean))return '_'+clean
  return clean||'未命名文章'
}

export function archiveFileReader(){
  const read=localFileReader()
  return async (src:string,signal:AbortSignal,remaining=payloadLimit)=>{
    signal.throwIfAborted()
    const raster=inlineRaster(src)
    if(raster){
      if(raster.size>remaining)throw new CapacityError(tooLarge)
      // The exporter uses the detected MIME for new archives, but old
      // Obsidian reservations still need their original declared suffix.
      return new Blob([raster.decode()],{type:raster.declared})
    }
    // Never send requests to a URL supplied by a pasted article.
    const local=filePath(src)
    async function consume(response:Response|undefined){
      if(!response?.ok)throw new Error('文件不存在')
      signal.throwIfAborted()
      if(Number(response.headers.get('Content-Length'))>remaining)throw new CapacityError(tooLarge)
      return {response,blob:await response.blob()}
    }
    const {response,blob}=local?await read(local,signal,consume):
      await consume(src===sample||inlineImage.test(src)?await fetch(src,{signal,redirect:'error'}):undefined)
    if(blob.size>remaining)throw new CapacityError(tooLarge)
    if(local&&!completeCachedFile(response,blob))throw new Error('本地文件不完整')
    const name=local?.startsWith('/_linkgo/files/file/')?originalName(response):undefined
    if(local&&canRestoreFile(local)&&!await matchesAsset(local,blob.type,name,await digest(blob,signal),signal)){
      throw new Error('文件校验失败')
    }
    return name?new File([blob],name,{type:blob.type}):blob
  }
}

function extension(blob:Blob,label:string,legacy=false){
  const type=blob.type.split(';')[0]
  // Reproduce an existing Obsidian reservation byte-for-byte after upgrade.
  if(legacy)return originalFormats[type]??/\.(pdf|txt|csv|md|docx|xlsx|pptx|zip|json|mp3|mp4|wav|webm)$/i.exec(label)?.[1].toLowerCase()??'bin'
  const known=formats[aliases[type]??type]
  if(known)return known
  // An editable caption must not turn a generic download into a media
  // player. Use only a safe suffix, never expose the private cache name.
  const name=blob instanceof File?blob.name:label
  return attachmentSuffix(name)??'bin'
}

// Store one slice at a time. Images and audio are already compressed.
export function archive(signal:AbortSignal,limitMessage=tooLarge){
  const chunks:Blob[]=[]
  const zip=new Zip((error,data)=>{
    if(error)throw error
    chunks.push(new Blob([data.slice()]))
  })
  let total=0
  return {
    get remaining(){return payloadLimit-total},
    async add(name:string,blob:Blob){
      signal.throwIfAborted()
      total+=blob.size
      if(total>payloadLimit)throw new CapacityError(limitMessage)
      const entry=new ZipPassThrough(name)
      zip.add(entry)
      const size=1024*1024
      for(let offset=0;offset<blob.size;offset+=size){
        const bytes=await blob.slice(offset,offset+size).arrayBuffer()
        signal.throwIfAborted()
        entry.push(new Uint8Array(bytes),offset+size>=blob.size)
      }
    },
    finish(){
      signal.throwIfAborted()
      zip.end()
      return new Blob(chunks,{type:'application/zip'})
    }
  }
}

// Typora requires the two display fences on separate lines. Keep the TeX
// editable, including any existing alignment, and never split a table cell.
function portableMath(source:string,tree:ReturnType<typeof markdownParser.parse>){
  if(!/\$\$|\\[[(]/.test(source))return source
  const parts:string[]=[]
  let cursor=0
  for(const {start,length} of markdownFormulaRanges(source,tree)){
    const end=start+length
    const raw=source.slice(start,end)
    let replacement:string
    if(isDisplay(raw)){
      const prefix=source.slice(source.lastIndexOf('\n',start-1)+1,start)
      const indent=formulaIndent(prefix)
      if(indent===undefined||!/^[ \t]*(?:\r?\n|$)/.test(source.slice(end)))continue
      const tex=raw.slice(2,-2)
      if(!tex.trim())continue
      const newline='\n'+indent
      const open=/^[ \t]*\r?\n/.test(tex)?'':newline
      const lastLine=/\n([> \t]*)$/.exec(tex)?.[1]
      const close=lastLine!==undefined&&lastLine.split('>').length<=indent.split('>').length?'':newline
      replacement='$$'+open+tex+close+'$$'
    }else if(raw.startsWith('\\(')){
      const tex=raw.slice(2,-2).trim()
      // A dollar followed by a digit is currency in several Markdown readers.
      if(!tex||/\d|\$/.test(source.charAt(end))||source[start-1]==='$'||/(^|[^\\])\$/.test(tex))continue
      replacement='$'+tex+'$'
    }else continue
    if(raw===replacement)continue
    parts.push(source.slice(cursor,start),replacement)
    cursor=end
  }
  return cursor?parts.join('')+source.slice(cursor):source
}

type NoteOutput={folder:string,files:Map<string,Blob>,picture:(src:string,signal:AbortSignal)=>Promise<Blob>,legacyFiles?:boolean,originalImageNames?:boolean}
// Keep recovery of older vault plans byte-compatible. New notes and the
// preflight always use the same compact, position-checked tables.
export function noteSource(article:Draft,pipeTables=true):Snapshot{
  const source=openMarkdown(article)
  if(pipeTables){
    const compact=compactDeliveryTables(source.source)
    if(compact!==source.source){
      checkConvertedMarkdown(clipboardTemplate(renderMarkdown(source.source,new Map())).content,compact)
      source.source=compact
    }
  }
  return {...source,title:article.title,excerpt:article.excerpt,cover:article.cover}
}

// Parse references and reject unsupported paths before opening the vault,
// fetching remote media or allocating a ZIP archive.
function planExport(snapshot:Snapshot,note:boolean){
  const {cover,images}=snapshot
  if(!snapshot.source.trim())throw new Error('请先填写正文。')
  const protectedSource=protectTableCells(snapshot.source)
  const original=markdownParser.parse(protectedSource)
  const source=portableMath(protectedSource,original)
  const title=snapshot.title.trim()
  // Hidden entries are intentionally ignored during ZIP import. Keep the
  // original spelling (for example .NET) in the heading, not the filename.
  const base=safeName(title).replace(/^\./,'_.')
  const resolve=(url:string)=>{
    const src=images.get(url)??url
    return filePath(src)??src
  }
  const coverSrc=cover&&resolve(cover)
  const assets=new Map<string,string>()
  function collect(url:string,label:string){
    const src=resolve(url)
    if((note||snapshot.offline)&&!filePath(src)&&src!==sample&&!inlineImage.test(src)&&!/^https:\/\//i.test(src)){
      throw Error('请先补齐「'+label.slice(0,50)+'」的图片或文件')
    }
    if(note||snapshot.offline||filePath(src)||src===sample||inlineImage.test(src)){
      if(!assets.has(src))assets.set(src,label)
    }else if(images.has(url)||/^data:image\//i.test(src)){
      throw new Error('「'+label.slice(0,50)+'」的图片格式暂不支持导出，请更换为 PNG 或 JPG。')
    }else if(src.startsWith('/_linkgo/')||src.startsWith('linkgo-image/')||src.startsWith('blob:')){
      throw new Error('「'+label.slice(0,50)+'」缺少可导出的本地文件，请重新选择。')
    }
  }
  const tree=source===protectedSource?original:markdownParser.parse(source)
  const resources=articleResources(source,tree,{expandLinks:true})
  const embedded:{from:number,to:number,url:string}[]=[]
  const pictures=resources.filter(item=>item.html&&item.address)
  const linkedImages=new Set(resources.filter(item=>item.kind==='image'&&(item.html||item.markup.startsWith('!')))
    .map(item=>resolve(item.url)))
  let pos=0
  const standalone=new Map<number,{from:number,to:number,url:string}>()
  tree.iterate({enter(node){
    if(node.name==='URL'){
      const parent=node.node.parent?.name
      if(parent==='Link'||parent==='Image'||parent==='LinkReference')return
      const url=source.slice(node.from,node.to)
      if(!filePath(url))return
      const bracket=parent==='Autolink'?1:0
      standalone.set(node.from,{from:node.from-bracket,to:node.to+bracket,url})
      return
    }
    if(node.name!=='HTMLBlock'&&node.name!=='HTMLTag')return
    // Include only links to an image already in the document. An HTML
    // link on its own must never add a private local file to the archive.
    const ranges=blockLinks(source,node).filter(link=>filePath(link.href)&&linkedImages.has(resolve(link.href)))
      .map(({from,to,href})=>({from,to,url:href}))
    while(pos<pictures.length&&pictures[pos].from<node.to){
      const item=pictures[pos++]
      ranges.push({from:item.from+item.address!.from,to:item.from+item.address!.to,url:item.url})
    }
    let start=node.from,html=''
    for(const range of ranges.sort((a,b)=>a.from-b.from)){
      html+=source.slice(start,range.from)
      start=range.to
      embedded.push(range)
    }
    html+=source.slice(start,node.to)
    if(/\b(?:src|href)\s*=\s*["']?(?:\/_linkgo\/|linkgo-image\/|blob:|\/assets\/city-walk\.webp)/i.test(html)||
      [...html.matchAll(/\b(?:src|href)\s*=\s*["']?([^\s"'<>]+)/gi)].some(match=>filePath(match[1]))){
      throw new Error('请先把 HTML 中的本地文件改为 Markdown 图片或链接后再导出。')
    }
  }})
  for(const item of resources)collect(item.url,item.label||'正文图片')
  for(const {url} of standalone.values())collect(url,'正文附件')
  if(cover)collect(cover,'封面')
  return {source,title,base,resolve,coverSrc,assets,tree,embedded,standalone,images}
}

export function inspectNote(article:Draft){
  const {tree,assets}=planExport(noteSource(article),true)
  return {tree,files:assets.size}
}

export async function exportMarkdown(snapshot:Snapshot,signal:AbortSignal,progress:Progress,read=archiveFileReader(),note?:NoteOutput){
  signal.throwIfAborted()
  const {source,title,base,resolve,coverSrc,assets,tree,embedded,standalone,images}=planExport(snapshot,!!note)
  const warnings:string[]=[]
  const zip=(assets.size||snapshot.offline)&&!note?archive(signal):undefined
  let remaining=payloadLimit
  const paths=new Map<string,string>()
  if(zip||note){
    for(const [src,label] of assets){
      signal.throwIfAborted()
      const index=paths.size+1
      progress('正在导出文件 '+index+' / '+assets.size)
      const remote=/^https:\/\//i.test(src)
      const picture=async()=>{
        if(note)return note.picture(src,signal)
        const {remotePicture}=await import('./distributionImages')
        return remotePicture(src,signal)
      }
      let blob=await (remote?picture():read(src,signal,remaining)).catch(reason=>{
        if(reason instanceof CapacityError)throw reason
        return undefined
      })
      signal.throwIfAborted()
      if(!blob?.size){
        if(remote&&snapshot.offline)throw new Error('第 '+index+' 个素材无法读取，请在「管理文件」中替换原图后再导出。')
        throw new Error('无法读取「'+label.slice(0,50)+'」，请补回原文件后再导出。')
      }
      remaining-=blob.size
      if(remaining<0)throw new CapacityError(tooLarge)
      const image=remote||src===coverSrc||src.startsWith('/_linkgo/files/image/')||src===sample||inlineImage.test(src)
      // Old vault reservations include the former suffix in both hashes.
      // Recover them verbatim. New archives follow the actual image bytes.
      const type=image&&!note?.originalImageNames&&!note?.legacyFiles?await rasterType(blob):blob.type.split(';')[0]
      signal.throwIfAborted()
      if(image&&(!type.startsWith('image/')||!formats[type])){
        throw new Error('「'+label.slice(0,50)+'」的图片格式暂不支持导出。')
      }
      if(image&&blob.type!==type)blob=blob.slice(0,blob.size,type)
      if(image&&blob.size>pictureBytes&&!warnings.length)warnings.push('单张图片超过 24 MB')
      const stem=src===coverSrc?'cover':'file-'+index
      const name=(note?note.folder+'/':src===coverSrc?'':'assets/')+stem+'.'+extension(blob,label,note?.legacyFiles)
      if(note)note.files.set(name,blob)
      else await zip!.add(name,blob)
      paths.set(src,name)
    }
  }
  // Edit only the destination nodes. Code examples and remote URLs are literal.
  let cursor=0
  // Backslash-escaped brackets can be parsed as math delimiters on import.
  // GFM autolinks turn URLs/emails into anchors, causing import to treat
  // the exported title as an authored heading and prepend it to the body.
  const heading=title.replace(/[\r\n]/g,' ').replace(/[\\[\]*_\x60<>~&|#$.@:]/g,c=>'&#'+c.charCodeAt(0)+';')
  const parts:string[]=[]
  if(note){
    const properties={title,description:snapshot.excerpt?.trim()||undefined,cover:coverSrc?paths.get(coverSrc):undefined}
    parts.push('---\n')
    for(const [name,value] of Object.entries(properties))if(value)parts.push(name+': '+JSON.stringify(value)+'\n')
    parts.push('---\n\n')
  }else parts.push(markdownHeader(snapshot.excerpt,!title))
  if(title&&!note)parts.push('# '+heading+'\n\n')
  let pos=0
  function outputPath(url:string,markup?:string){
    const path=paths.get(resolve(url))
    if(!path)return
    const original=images.get(url)??url
    if(note?.legacyFiles||!filePath(original))return path
    if(note?.originalImageNames)return path+assetFragment(original,'v2')
    return path+(markup&&original===url?assetFragment(markup,'markdown'):assetFragment(original))
  }
  if(paths.size)tree.iterate({enter(node){
    if(node.name==='HTMLBlock'){
      while(pos<embedded.length&&embedded[pos].from<node.to){
        const item=embedded[pos++]
        const path=outputPath(item.url)
        if(!path)continue
        parts.push(source.slice(cursor,item.from),path)
        cursor=item.to
      }
      return false
    }
    if(node.name!=='URL')return
    const url=source.slice(node.from,node.to).replace(/^<(.+)>$/,'$1')
    const parent=node.node.parent
    if(snapshot.offline&&/^https:\/\//i.test(url)&&parent?.name!=='Image'&&parent?.name!=='LinkReference')return
    if((parent?.name==='Image'||parent?.name==='Link')&&linkDestination(parent)?.from!==node.from)return
    const path=outputPath(resourceAddress(url),url)
    if(!path)return
    const bare=standalone.get(node.from)
    if(bare){
      parts.push(source.slice(cursor,bare.from),'[',bare.url,'](',path,')')
      cursor=bare.to
      return
    }
    parts.push(source.slice(cursor,node.from),path)
    cursor=node.to
  }})
  parts.push(source.slice(cursor))
  const markdown=new Blob(parts,{type:'text/markdown;charset=utf-8'})
  if(markdown.size>markdownBytes)warnings.push('正文文件超过 5 MB')
  // Keep Markdown downloads available for other editors. Only advertise
  // a restorable backup when the workbench can read the output itself.
  const warning=warnings.length?warnings.join('，')+'，无法直接导回文章编辑器。需要完整恢复时请用文章库备份。':
    assets.size>archiveAssets?'素材超过 10000 个，导回文章编辑器时请先解压，再选择文章目录。':undefined
  if(note&&markdown.size>remaining)throw new CapacityError(tooLarge)
  if(!zip)return {filename:base+'.md',blob:markdown,warning}
  await zip.add(base+'.md',markdown)
  return {filename:base+'.zip',blob:zip.finish(),warning}
}

export function downloadMarkdown({blob,filename}:{blob:Blob,filename:string}){
  const url=URL.createObjectURL(blob)
  const link=document.createElement('a')
  link.href=url
  link.download=filename
  try{link.click()}finally{setTimeout(()=>URL.revokeObjectURL(url),30000)}
}
