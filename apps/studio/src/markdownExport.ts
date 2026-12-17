import {Zip,ZipPassThrough} from 'fflate'
import {canRestoreFile,digest,filePath,matchesAsset,openFileCache,originalName} from './articleFiles'
import {articleResources} from './editorResources'
import {linkDestination,markdownParser} from './markdown'
import {payloadLimit} from './storedArchive'

type Snapshot={title:string,source:string,cover?:string,images:Map<string,string>}
type Progress=(message:string)=>void
export const formats:Record<string,string>={
  'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp','image/avif':'avif','image/bmp':'bmp',
  'audio/mpeg':'mp3','audio/ogg':'ogg','audio/wav':'wav','audio/mp4':'m4a','audio/webm':'weba','audio/flac':'flac','audio/aac':'aac',
  'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/ogg':'ogv'
}
const tooLarge='导出文件超过 256 MB，请拆分稿件后再试。'
class CapacityError extends Error{}
const sample='/assets/city-walk.webp'
const inlineImage=/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,]/i

function safeName(title:string){
  const clean=Array.from(title.replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'_')).slice(0,60).join('').trim().replace(/[. ]+$/,'')
  if(/^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(clean))return '_'+clean
  return clean||'未命名文章'
}

function fileReader(){
  let cache:Promise<Cache>|undefined
  return async (src:string,signal:AbortSignal,remaining=payloadLimit)=>{
    // Never send requests to a URL supplied by a pasted article.
    const response=filePath(src)?await (await (cache??=openFileCache())).match(src):
      src===sample||inlineImage.test(src)?await fetch(src,{signal,redirect:'error'}):undefined
    if(!response?.ok)throw new Error('文件不存在')
    signal.throwIfAborted()
    if(Number(response.headers.get('Content-Length'))>remaining)throw new CapacityError(tooLarge)
    const blob=await response.blob()
    if(blob.size>remaining)throw new CapacityError(tooLarge)
    if(canRestoreFile(src)&&!await matchesAsset(src,blob.type,originalName(response),await digest(blob,signal),signal)){
      throw new Error('文件校验失败')
    }
    return blob
  }
}

function extension(blob:Blob,label:string){
  const known=formats[blob.type.split(';')[0]]
  if(known)return known
  // Derive only a safe suffix from a caption. Never use it as an archive path.
  return /\.(pdf|txt|csv|md|docx|xlsx|pptx|zip|json|mp3|mp4|wav|webm)$/i.exec(label)?.[1].toLowerCase()??'bin'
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

export async function exportMarkdown(snapshot:Snapshot,signal:AbortSignal,progress:Progress,read=fileReader()){
  signal.throwIfAborted()
  const {source,cover,images}=snapshot
  if(!source.trim())throw new Error('请先填写正文。')
  const title=snapshot.title.trim()
  const base=safeName(title)
  const resolve=(url:string)=>{
    const src=images.get(url)??url
    return filePath(src)??src
  }
  const coverSrc=cover&&resolve(cover)
  const assets=new Map<string,string>()
  function collect(url:string,label:string){
    const src=resolve(url)
    if(filePath(src)||src===sample||inlineImage.test(src)){
      if(!assets.has(src))assets.set(src,label)
    }else if(images.has(url)||/^data:image\//i.test(src)){
      throw new Error('「'+label.slice(0,50)+'」的图片格式暂不支持导出，请更换为 PNG 或 JPG。')
    }else if(src.startsWith('/_linkgo/')||src.startsWith('linkgo-image/')||src.startsWith('blob:')){
      throw new Error('「'+label.slice(0,50)+'」缺少可导出的本地文件，请重新选择。')
    }
  }
  const tree=markdownParser.parse(source)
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
    const html=source.slice(node.from,node.to)
    if(/\b(?:src|href)\s*=\s*["']?(?:\/_linkgo\/|linkgo-image\/|blob:|\/assets\/city-walk\.webp)/i.test(html)||
      [...html.matchAll(/\b(?:src|href)\s*=\s*["']?([^\s"'<>]+)/gi)].some(match=>filePath(match[1]))){
      throw new Error('请先把 HTML 中的本地文件改为 Markdown 图片或链接后再导出。')
    }
  }})
  for(const item of articleResources(source,tree))collect(item.url,item.label||'正文图片')
  for(const {url} of standalone.values())collect(url,'正文附件')
  if(cover)collect(cover,'封面')
  const zip=assets.size?archive(signal):undefined
  const paths=new Map<string,string>()
  if(zip){
    for(const [src,label] of assets){
      signal.throwIfAborted()
      const index=paths.size+1
      progress('正在导出文件 '+index+' / '+assets.size)
      const blob=await read(src,signal,zip.remaining).catch(reason=>{
        if(reason instanceof CapacityError)throw reason
        return undefined
      })
      signal.throwIfAborted()
      if(!blob?.size)throw new Error('无法读取「'+label.slice(0,50)+'」，请补回原文件后再导出。')
      const type=blob.type.split(';')[0]
      const image=src===coverSrc||src.startsWith('/_linkgo/files/image/')||src===sample||inlineImage.test(src)
      if(image&&(!type.startsWith('image/')||!formats[type])){
        throw new Error('「'+label.slice(0,50)+'」的图片格式暂不支持导出。')
      }
      const name=(src===coverSrc?'cover':'assets/file-'+index)+'.'+extension(blob,label)
      await zip.add(name,blob)
      paths.set(src,name)
    }
  }
  // Edit only the destination nodes. Code examples and remote URLs are literal.
  let cursor=0
  // Backslash-escaped brackets can be parsed as math delimiters on import.
  const heading=title.replace(/[\r\n]/g,' ').replace(/[\\[\]*_\x60<>~&|#$]/g,c=>'&#'+c.charCodeAt(0)+';')
  const parts:string[]=title?['# '+heading+'\n\n']:[]
  if(paths.size)tree.iterate({enter(node){
    if(node.name!=='URL')return
    const url=source.slice(node.from,node.to).replace(/^<(.+)>$/,'$1')
    const parent=node.node.parent
    if((parent?.name==='Image'||parent?.name==='Link')&&linkDestination(parent)?.from!==node.from)return
    const path=paths.get(resolve(url))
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
  if(!zip)return {filename:base+'.md',blob:markdown}
  await zip.add(base+'.md',markdown)
  return {filename:base+'.zip',blob:zip.finish()}
}

export function downloadMarkdown({blob,filename}:{blob:Blob,filename:string}){
  const url=URL.createObjectURL(blob)
  const link=document.createElement('a')
  link.href=url
  link.download=filename
  try{link.click()}finally{setTimeout(()=>URL.revokeObjectURL(url),30000)}
}
