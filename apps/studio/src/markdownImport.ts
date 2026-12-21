import {markdownBytes,pictureBytes,readMarkdownHeader} from './markdownMetadata'
import type {Draft} from './data'
import {pictureLabel,storeFile} from './articleFiles'
import {linkDestination,markdownParser,renderMarkdownElement} from './markdown'
import {blockPictures} from './htmlPictures'

export const isMarkdown=(file:File)=>/\.(?:md|markdown)$/i.test(file.name)
export const relativeName=(file:File)=>file.webkitRelativePath||file.name
const formats:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',avif:'image/avif',bmp:'image/bmp'}
const format=(file:File)=>formats[/\.([a-z]+)$/i.exec(file.name)?.[1].toLowerCase()??'']

// Resolve against the selected document's directory, never against the
// workbench URL or a similarly named file in a different directory.
export function resolvePath(documentFile:File,src:string){
  let path=src.split(/[?#]/,1)[0]
  try{path=decodeURIComponent(path)}catch{/* A literal percent in a filename. */}
  path=path.replace(/\\/g,'/')
  const parts=relativeName(documentFile).split('/').slice(0,-1)
  const floor=parts.length?1:0
  const invalid=()=>new Error('请使用所选文件夹内的相对图片路径，检查「'+path+'」')
  if(!path||/^(\/|[a-z][\w+.-]*:)/i.test(path)||path.includes('\0'))throw invalid()
  for(const part of path.split('/')){
    if(!part||part==='.')continue
    if(part==='..'){
      if(parts.length<=floor)throw invalid()
      parts.pop()
    }else parts.push(part)
  }
  return parts.join('/').normalize('NFC')
}

function render(source:string){
  return renderMarkdownElement(source,new Map())
}
type Range={from:number,to:number}
type Picture={range:Range,src:string,file?:File,alt?:string}
export type MarkdownPlan={title:string,excerpt?:string,source:string,pictures:Picture[],missing:string[],files:File[],obsolete:Range[],
  obsidian?:{cover?:File,ambiguous:string[],links:number},archive?:{cover?:File,links:(Range&{file:File})[],attachments:File[]}}

export async function readMarkdownFile(file:File,signal?:AbortSignal){
  signal?.throwIfAborted()
  if(!isMarkdown(file))throw new Error('请选择 .md 或 .markdown 文件')
  if(file.size>markdownBytes)throw new Error('Markdown 文件超过 5 MB，请拆分后导入')
  const bytes=await file.arrayBuffer()
  // Selection can change while a file is being read. Avoid parsing a discarded article.
  signal?.throwIfAborted()
  let source:string
  try{source=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\r\n?/g,'\n')}
  catch{throw new Error('请将文章另存为 UTF-8 编码后重试')}
  if(!source.trim()||source.includes('\0'))throw new Error('文件为空或不是有效的 Markdown 文本')
  return source
}

export async function inspectMarkdown(file:File,selection:File[],supplements=new Map<string,File>(),signal?:AbortSignal):Promise<MarkdownPlan>{
  return inspectMarkdownSource(await readMarkdownFile(file,signal),file,selection,supplements)
}

type ImportOptions={title?:string,resolveMissing?:(src:string)=>string}
export function inspectMarkdownSource(source:string,file:File,selection:File[],supplements:Map<string,File>,options:ImportOptions={}):MarkdownPlan{
  const {source:body,excerpt,untitled}=readMarkdownHeader(source)
  source=body
  let title=options.title||(untitled?'':file.name.replace(/\.(md|markdown)$/i,'').trim()||'未命名文章')
  const heading=/^(?:[ \t]*\n)* {0,3}#[ \t]+[^\n]*(?:\n|$)/.exec(source)
  if(!untitled&&heading&&source.slice(heading[0].length).trim()){
    const h=render(heading[0]).querySelector('h1')
    if(h?.textContent?.trim()&&!h.querySelector('img,a')&&(!options.title||options.title===h.textContent.trim())){
      title=h.textContent.trim()
      source=source.slice(heading[0].length).replace(/^(?:[ \t]*\n)+/,'')
    }
  }
  const content=render(source)
  const images=Array.from(content.querySelectorAll('img'))
  if(!content.textContent?.trim()&&!images.length)throw new Error('没有可导入的正文')
  const label=(value:string)=>value.trim().replace(/\s+/g,' ').toLowerCase()
  const ranges:{range:Range,reference?:string}[]=[]
  const definitions=new Map<string,Range>()
  markdownParser.parse(source).iterate({enter(node){
    if(node.name==='LinkReference'){
      const name=node.node.getChild('LinkLabel')
      if(name){
        const key=label(source.slice(name.from+1,name.to-1))
        if(!definitions.has(key))definitions.set(key,{from:node.from,to:node.to})
      }
      return false
    }
    if(node.name==='HTMLBlock'||node.name==='HTMLTag'){
      const html=source.slice(node.from,node.to)
      if(!/<img\b/i.test(html))return
      const pictures=node.name==='HTMLBlock'?blockPictures(source,node):[]
      if(!pictures.length)throw new Error('请把 HTML 图片改为 Markdown 图片语法后导入')
      for(const picture of pictures)ranges.push({range:picture.address})
      return false
    }
    if(node.name!=='Image')return
    const url=linkDestination(node.node)
    if(!url&&source[node.to]==='(')throw new Error('图片路径格式不正确，含空格的路径请用尖括号包住，例如 <图 1.png>')
    const {from,to}=url??node
    const ref=node.node.getChild('LinkLabel')
    const explicit=ref&&source.slice(ref.from+1,ref.to-1)
    const reference=url?undefined:label(explicit||source.slice(node.from+2,(ref?.from??node.to)-1))
    ranges.push({range:{from,to},reference})
    return false
  }})
  if(ranges.length!==images.length)throw new Error('图片数量与预览不符，请检查图片语法和引用定义')
  const index=new Map<string,File>()
  for(const item of selection){
    const path=relativeName(item).normalize('NFC')
    if(index.has(path)&&item!==index.get(path))throw new Error('存在同名文件「'+path+'」，请选择它们的上级文件夹')
    index.set(path,item)
  }
  const missing=new Set<string>(),used=new Set<File>()
  const obsolete=new Set<Range>()
  const pictures=images.map((img,i)=>{
    const src=img.getAttribute('src')??''
    const {range,reference}=ranges[i]
    if(/^https?:\/\//i.test(src))return {src,range}
    let path=resolvePath(file,src)
    if(options.resolveMissing&&!supplements.has(path)&&!index.has(path))path=options.resolveMissing(src)
    const picture=supplements.get(path)??index.get(path)
    if(reference){
      const definition=definitions.get(reference)
      if(!definition)throw new Error('没有找到图片引用「'+reference+'」的定义')
      obsolete.add(definition)
    }
    if(!picture)missing.add(path)
    else{
      validatePicture(picture,path)
      used.add(picture)
    }
    return {range,src,file:picture,alt:reference?img.alt:undefined}
  })
  return {title,...(excerpt!==undefined?{excerpt}:{}),source,pictures,missing:[...missing],files:[...used],obsolete:[...obsolete]}
}

export function validatePicture(file:File,path:string){
  if(!format(file))throw new Error('不支持图片「'+path+'」，请使用 PNG、JPG、WebP、GIF、BMP 或 AVIF')
  if(!file.size||file.size>pictureBytes)throw new Error('图片为空或超过 24 MB，请检查「'+path+'」')
}

async function saveImage(file:File,signal:AbortSignal){
  const bitmap=await createImageBitmap(file).catch(()=>{throw new Error('无法解码图片「'+relativeName(file)+'」')})
  bitmap.close()
  signal.throwIfAborted()
  const type=format(file)
  return storeFile(file.type===type?file:new File([file],file.name,{type}),signal)
}

export async function importMarkdown(plan:MarkdownPlan,signal:AbortSignal,progress:(label:string)=>void,save=saveImage,saveAttachment=storeFile):Promise<Draft>{
  if(plan.missing.length)throw new Error('请先补齐文章图片')
  const urls=new Map<File,string>()
  for(const file of plan.files){
    signal.throwIfAborted()
    progress('保存图片 '+(urls.size+1)+' / '+plan.files.length)
    urls.set(file,await save(file,signal))
  }
  signal.throwIfAborted()
  const edits=plan.obsolete.map(range=>({...range,replacement:''}))
  const archive=plan.archive
  const cover=archive?.cover??plan.obsidian?.cover
  if(cover&&!urls.has(cover)){
    progress('保存封面')
    urls.set(cover,await save(cover,signal))
    signal.throwIfAborted()
  }
  if(archive){
    for(const [i,file] of archive.attachments.entries()){
      signal.throwIfAborted()
      progress('保存附件 '+(i+1)+' / '+archive.attachments.length)
      urls.set(file,await saveAttachment(file,signal))
    }
    signal.throwIfAborted()
    for(const {from,to,file} of archive.links)edits.push({from,to,replacement:urls.get(file)!})
  }
  for(const {range,file,alt} of plan.pictures){
    if(!file)continue
    const url=urls.get(file)!
    const replacement=alt===undefined?url:'!['+pictureLabel(alt)+']('+url+')'
    edits.push({...range,replacement})
  }
  let markdown='',start=0
  for(const edit of edits.sort((a,b)=>a.from-b.from)){
    markdown+=plan.source.slice(start,edit.from)+edit.replacement
    start=edit.to
  }
  markdown+=plan.source.slice(start)
  const rendered=render(markdown)
  const images=Array.from(rendered.querySelectorAll('img'))
  if(images.length!==plan.pictures.length||plan.pictures.some(({file,src,alt},i)=>
    images[i].getAttribute('src')!==(file?urls.get(file):src)||alt!==undefined&&images[i].alt!==alt)){
    throw new Error('图片引用转换不完整，已停止导入')
  }
  if(plan.obsolete.length){
    // A reference definition may double as a text link. Never delete that link silently.
    const links=(root:Element)=>Array.from(root.querySelectorAll('a,audio,video'),a=>a.getAttribute('href')??a.getAttribute('src'))
    const before=links(render(plan.source))
    const changes=new Map(archive?.links.map(({file})=>[relativeName(file),urls.get(file)]))
    if(JSON.stringify(before.map(path=>path&&changes.get(path)||path))!==JSON.stringify(links(rendered))){
      throw new Error('图片和文字链接共用本地引用，请先将文字链接改为公开网址')
    }
  }
  return {id:'source-'+crypto.randomUUID(),...(cover?{cover:urls.get(cover)}:{}),title:plan.title,...(plan.excerpt!==undefined?{excerpt:plan.excerpt}:{}),body:rendered.innerHTML,markdown,source:{platform:plan.obsidian?'obsidian':'markdown'},targets:[],modified:Date.now()}
}
