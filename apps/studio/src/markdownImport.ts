import {referenceKey} from './tablePipes'
import {embeddedMarkdown} from './embeddedMarkdown'
import {articleText} from './articleText'
import {importPictureSyntax} from './importPictureSyntax'
import {markdownBytes,packedNoteAsset,pictureBytes,pictureMime,readMarkdownHeader} from './markdownMetadata'
import {backupAsset,backupCover,backupDocument,desktopMetadata} from './markdownMetadata'
import type {Draft} from './data'
import {assetFragment,imageFile,markdownFileAddress,pictureLabel,storeFile} from './articleFiles'
import {linkDestination,markdownParser,protectTableCells,referenceSpan,renderMarkdownElement} from './markdown'
import {blockLinks,renderedBlockPictures} from './htmlPictures'

export const isMarkdown=(file:File)=>/\.(?:md|markdown)$/i.test(file.name)
export const isArticleName=(name:string)=>/\.(?:md|markdown|docx|html?)$/i.test(name)&&!/^~\$.*\.docx$/i.test(name)
export const isArticleDocument=(file:File)=>isArticleName(file.name)&&
  !file.webkitRelativePath?.split('/').slice(1).some(part=>part.startsWith('.'))
export const relativeName=(file:File)=>file.webkitRelativePath||file.name

// Filter only candidates which belong to an identifiable backup. A loose
// Markdown attachment remains selectable if its manuscript is gone.
export function articleCandidates(files:File[]){
  const parents=new Set<string>()
  const backups=new Set<string>(),documents=new Set<string>(),vaults=new Set<string>()
  for(const file of files){
    const path=relativeName(file)
    if(isMarkdown(file)&&/(?:^|\/)LinkGo\/[^/]+$/.test(path))parents.add(path.slice(0,path.lastIndexOf('/')))
    const marker=path.indexOf('/.obsidian/')
    if(marker>=0)vaults.add(path.slice(0,marker+1))
    const base=path.lastIndexOf('/assets/')+1
    if(base&&backupAsset.test(path.slice(base))&&/\.(?:md|markdown|docx|html?)$/i.test(file.name))backups.add(path.slice(0,base))
  }
  // Inspect path metadata only. Avoid building an index of every ancestor
  // of every file in a deep archive. Extra files or a second document
  // disqualify that directory, without changing a sibling's candidates.
  for(const file of files){
    if(!backups.size)break
    const path=file.webkitRelativePath
    if(!path||desktopMetadata.test(file.name))continue
    for(let i=path.lastIndexOf('/');i>0;i=path.lastIndexOf('/',i-1)){
      const root=path.slice(0,i+1)
      if(!backups.has(root))continue
      const name=path.slice(i+1)
      if(backupDocument.test(name)&&!documents.has(root))documents.add(root)
      else if(!backupAsset.test(name)&&!backupCover.test(name))backups.delete(root)
    }
  }
  return files.filter(file=>{
    const path=relativeName(file)
    const root=path.slice(0,path.lastIndexOf('/assets/')+1)
    if(backups.has(root)&&documents.has(root)&&backupAsset.test(path.slice(root.length))){
      for(let i=root.length-1;i>0;i=root.lastIndexOf('/',i-1))if(vaults.has(root.slice(0,i+1)))return true
      return false
    }
    return !packedNoteAsset(path)||!parents.has(path.split('/').slice(0,-3).join('/'))
  })
}

// Resolve against the selected document's directory, never against the
// workbench URL or a similarly named file in a different directory.
export function resolvePath(documentFile:File,src:string){
  let path=src.split(/[?#]/,1)[0]
  // A literal percent in one filename must not disable decoding the
  // entire path, including encoded directory separators and parent steps.
  path=path.replace(/(?:%[\da-f]{2})+/gi,group=>{
    try{return decodeURIComponent(group)}catch{return group}
  })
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
type Definition=Range&{address?:Range,titled:boolean}
type Picture={range:Range,src:string,file?:File,missingPath?:string,alt?:string,preserve?:Definition}
type PictureLink=Range&{index:number,href:string}
export type MarkdownPlan={title:string,excerpt?:string,source:string,pictures:Picture[],missing:string[],files:File[],obsolete:Range[],
  pictureLinks?:PictureLink[],
  obsidian?:{cover?:File,missingCover?:string,ambiguous:string[],links:number},archive?:{cover?:File,links:(Range&{file:File})[],attachments:File[]}}

export async function readMarkdownFile(file:File,signal?:AbortSignal){
  signal?.throwIfAborted()
  if(!isMarkdown(file))throw new Error('请选择 .md 或 .markdown 文件')
  if(file.size>markdownBytes)throw new Error('Markdown 文件超过 5 MB，请拆分后导入')
  const bytes=await file.arrayBuffer()
  // Selection can change while a file is being read. Avoid parsing a discarded article.
  signal?.throwIfAborted()
  let source:string
  try{source=articleText(new Uint8Array(bytes)).replace(/\r\n?/g,'\n')}
  catch{throw new Error('请将文章另存为 UTF-8 编码后重试')}
  if(!source.trim()||source.includes('\0'))throw new Error('文件为空或不是有效的 Markdown 文本')
  return source
}

// ZIP entries and selected folders must take the same route for a given
// manuscript, including Obsidian detection and Word's private image store.
export async function inspectArticleFile(file:File,selection:File[],signal:AbortSignal){
  signal.throwIfAborted()
  const inspect=!isMarkdown(file)?(await import('./documentImport')).inspectDocument:
    file.webkitRelativePath?(await import('./obsidianImport')).inspectFolderMarkdown:inspectMarkdown
  return inspect(file,selection,new Map(),signal)
}

export async function inspectMarkdown(file:File,selection:File[],supplements=new Map<string,File>(),signal?:AbortSignal):Promise<MarkdownPlan>{
  return inspectMarkdownSource(await readMarkdownFile(file,signal),file,selection,supplements)
}

export type ImportOptions={title?:string,validatePath?:(path:string)=>void,resolveMissing?:(src:string,kind:'image'|'link')=>string,
  onLink?:(href:string,label:string)=>void}
export const foldPicturePath=(value:string)=>value.replace(/[A-Z]/g,c=>c.toLowerCase())
// Only resolve benign filename escapes, never a new folder or a dot
// segment, and never decode a URL for a second time.
function fileAliases(path:string){
  const normal=foldPicturePath(path)
  return new Set([normal,normal.replace(/%(20|23|28|29|5b|5d)/g,(_,byte)=>String.fromCharCode(parseInt(byte,16)))])
}

// Common on Windows and in re-compressed exports. Match only a unique
// complete relative path. Exact spelling always takes precedence. A file
// named chart%201.png can be a literal filename in an older export.
function localPictureLookup(index:Map<string,File>,supplements:Map<string,File>){
  let aliases:Map<string,string|null>|undefined
  return (path:string)=>{
    if(index.has(path)||supplements.has(path))return path
    if(!aliases){
      aliases=new Map()
      for(const key of index.keys()){
        if(!pictureMime(key))continue
        for(const name of fileAliases(key)){
          aliases.set(name,aliases.has(name)?null:key)
        }
      }
    }
    return aliases.get(foldPicturePath(path))??path
  }
}

export function pictureSelection(file:File,selection:File[],supplements:Map<string,File>){
  const index=new Map<string,File>()
  for(const item of selection){
    const path=relativeName(item).normalize('NFC')
    if(index.has(path)&&item!==index.get(path))throw new Error('存在同名文件「'+path+'」，请选择它们的上级文件夹')
    index.set(path,item)
  }
  const lookup=localPictureLookup(index,supplements)
  const selected=(value:string)=>{
    if(!value||/^(?:[a-z][\w+.-]*:|[\/])/i.test(value))return false
    try{
      const path=lookup(resolvePath(file,value))
      return !!pictureMime(path)&&(supplements.has(path)||index.has(path))
    }catch{return false}
  }
  return {index,lookup,selected}
}

export function inspectMarkdownSource(source:string,file:File,selection:File[],supplements:Map<string,File>,options:ImportOptions={}):MarkdownPlan{
  const {source:body,excerpt,untitled}=readMarkdownHeader(source)
  const {index,lookup,selected}=pictureSelection(file,selection,supplements)
  source=importPictureSyntax(protectTableCells(body),selected)
  source=embeddedMarkdown(source,(address,picture)=>index.set(resolvePath(file,address),picture))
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
  if(options.onLink)for(const link of content.querySelectorAll('a[href]')){
    options.onLink(link.getAttribute('href')!,link.textContent?.trim()??'')
  }
  const images=Array.from(content.querySelectorAll('img'))
  if(!content.textContent?.trim()&&!images.length)throw new Error('没有可导入的正文')
  const ranges:{range:Range,reference?:string}[]=[]
  const links:(Range&{href?:string})[]=[]
  const definitions=new Map<string,Definition>()
  markdownParser.parse(source).iterate({enter(node){
    if(images.length&&(node.name==='Link'||node.name==='LinkReference')){
      const url=linkDestination(node.node)
      if(url)links.push({from:url.from,to:url.to})
    }
    if(node.name==='LinkReference'){
      const name=node.node.getChild('LinkLabel')
      if(name){
        const key=referenceKey(source.slice(name.from+1,name.to-1))
        const url=linkDestination(node.node)
        if(!definitions.has(key))definitions.set(key,{...referenceSpan(source,node),
          address:url?{from:url.from,to:url.to}:undefined,titled:!!node.node.getChild('LinkTitle')})
      }
      return false
    }
    if(node.name==='HTMLBlock'||node.name==='HTMLTag'){
      if(images.length&&node.name==='HTMLBlock')links.push(...blockLinks(source,node))
      const html=source.slice(node.from,node.to)
      if(!/<img\b/i.test(html))return
      const pictures=node.name==='HTMLBlock'?renderedBlockPictures(source,node):[]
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
    const reference=url?undefined:referenceKey(explicit||source.slice(node.from+2,(ref?.from??node.to)-1),node.node)
    ranges.push({range:{from,to},reference})
    return false
  }})
  if(ranges.length!==images.length)throw new Error('图片数量与预览不符，请检查图片语法和引用定义')
  const missing=new Set<string>(),used=new Set<File>()
  const obsolete=new Set<Definition>()
  const pictureAt=new Map<string,number>()
  const linked=definitions.size?new Set(Array.from(content.querySelectorAll('a[href]'),a=>a.getAttribute('href'))):undefined
  // Match short vault names and explicit paths only after resolving both.
  function resourcePath(src:string,kind:'image'|'link'){
    const requested=resolvePath(file,src)
    options.validatePath?.(requested)
    const path=lookup(requested)
    if(path!==requested)options.validatePath?.(path)
    return options.resolveMissing&&!supplements.has(path)&&!index.has(path)?options.resolveMissing(src,kind):path
  }
  const pictures=images.map((img,i)=>{
    const src=img.getAttribute('src')??''
    const {range,reference}=ranges[i]
    if(/^https?:\/\//i.test(src))return {src,range}
    const path=resourcePath(src,'image')
    pictureAt.set(path,i)
    const picture=supplements.get(path)??index.get(path)
    const definition=reference?definitions.get(reference):undefined
    if(reference){
      if(!definition)throw new Error('没有找到图片引用「'+reference+'」的定义')
      obsolete.add(definition)
    }
    if(!picture)missing.add(path)
    else{
      validatePicture(picture,path)
      used.add(picture)
    }
    const preserve=definition?.titled||linked?.has(src)?definition:undefined
    return {range,src,file:picture,...(!picture?{missingPath:path}:{}),alt:reference?img.alt:undefined,preserve}
  })
  // Only localize links to images already selected by the body. A link
  // alone cannot pull an unrelated file from a folder or a private vault.
  // Address offsets stay valid even when a missing picture is replaced.
  const definitionsInUse=new Set([...obsolete].map(def=>def.address?.from))
  const pictureLinks:PictureLink[]=[]
  if(pictureAt.size)for(const {from,to,href:literal} of links){
    if(definitionsInUse.has(from))continue
    const href=literal??markdownFileAddress(source.slice(from,to))
    if(!href||/^(?:[\/?#]|[a-z][\w+.-]*:)/i.test(href))continue
    let path:string
    try{path=resourcePath(href,'link')}catch{continue}
    const index=pictureAt.get(path)
    if(index!==undefined)pictureLinks.push({from,to,href,index})
  }
  return {title,...(excerpt!==undefined?{excerpt}:{}),source,pictures,missing:[...missing],files:[...used],obsolete:[...obsolete],pictureLinks}
}

export function validatePicture(file:File,path:string){
  if(!pictureMime(file.name))throw new Error('不支持图片「'+path+'」，请使用 PNG、JPG、WebP、GIF、BMP 或 AVIF')
  if(!file.size||file.size>pictureBytes)throw new Error('图片为空或超过 24 MB，请检查「'+path+'」')
}

// Preserve the exact inspected manuscript. Re-reading it can pick up another
// revision from disk, or rebuild a ZIP as a plain folder with no attachments.
export function supplyImportPictures(plan:MarkdownPlan,additions:Map<string,File>):MarkdownPlan{
  const missing=plan.missing.filter(path=>{
    const file=additions.get(path)
    if(file)validatePicture(file,path)
    return !file
  })
  const pictures=plan.pictures.map(picture=>{
    const {missingPath,...rest}=picture
    const file=missingPath&&additions.get(missingPath)
    return file?{...rest,file}:picture
  })
  const files=new Set<File>()
  for(const {file} of pictures)if(file)files.add(file)
  const obsidian=plan.obsidian&&{...plan.obsidian,ambiguous:plan.obsidian.ambiguous.filter(path=>!additions.has(path))}
  if(obsidian?.missingCover&&additions.has(obsidian.missingCover)){
    obsidian.cover=additions.get(obsidian.missingCover)
    delete obsidian.missingCover
  }
  return {...plan,missing,pictures,files:[...files],...(obsidian?{obsidian}:{})}
}

export function matchImportPictures(plan:MarkdownPlan,doc:File,selection:File[]){
  const needed=new Set(plan.missing)
  for(const path of plan.obsidian?.ambiguous??[])needed.delete(path)
  const manuscript=relativeName(doc).normalize('NFC')
  // A selected directory may sit next to the note or next to one of
  // its parents (../media). Strip only real common ancestors. The
  // remaining path must include a folder, never just a shared basename.
  const candidates=new Map<string,string|null>()
  function remember(name:string,path:string){
    const key=foldPicturePath(name)
    candidates.set(key,candidates.has(key)&&candidates.get(key)!==path?null:path)
  }
  for(const path of needed){
    remember(path,path)
    const last=path.lastIndexOf('/')
    for(let i=path.indexOf('/');i>=0&&i<last;i=path.indexOf('/',i+1)){
      if(!manuscript.startsWith(path.slice(0,i+1)))break
      remember(path.slice(i+1),path)
    }
  }
  // Supplying another folder must not silently attach a neighbouring
  // vault's namesake. Use only path metadata, never read its settings.
  const excluded=new Set<string>()
  for(const file of selection){
    const name=relativeName(file).normalize('NFC')
    const marker=name.indexOf('/.obsidian/')
    if(marker<0)continue
    const root=name.slice(0,marker+1)
    if(!manuscript.startsWith(root))excluded.add(root)
  }
  function outside(path:string){
    for(let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1)){
      if(excluded.has(path.slice(0,i+1)))return true
    }
    return false
  }
  const additions=new Map<string,File>()
  for(const file of selection){
    const name=relativeName(file).normalize('NFC')
    if(name.split('/').some(part=>!part||part.startsWith('.'))||outside(name))continue
    for(const alias of fileAliases(name)){
      const path=candidates.get(alias)
      if(path===undefined)continue
      if(!path||additions.has(path)&&additions.get(path)!==file)
        throw Error('存在同名图片，请使用对应图片旁的「补选」')
      additions.set(path,file)
      break
    }
  }
  if(!additions.size)throw Error(plan.missing.length?'没有匹配的图片，请使用对应图片旁的「补选」':'当前文章的配图已齐全')
  return supplyImportPictures(plan,additions)
}

export class PictureDecodeError extends Error{
  file:File
  constructor(file:File){
    super('无法解码图片「'+relativeName(file)+'」')
    this.file=file
  }
}

// Keep identity across repeated pictures, a reused cover and download links.
// Do not rebuild a ZIP or re-read unrelated files to repair one bad image.
export function repairImportPicture(plan:MarkdownPlan,original:File,replacement:File):MarkdownPlan{
  const replace=(file:File)=>file===original?replacement:file
  const {archive,obsidian}=plan
  return {...plan,
    files:[...new Set(plan.files.map(replace))],
    pictures:plan.pictures.map(p=>p.file===original?{...p,file:replacement}:p),
    ...(archive?{archive:{...archive,cover:archive.cover&&replace(archive.cover),
      links:archive.links.map(link=>({...link,file:replace(link.file)}))}}:{}),
    ...(obsidian?{obsidian:{...obsidian,cover:obsidian.cover&&replace(obsidian.cover)}}:{})
  }
}

// Check all images before the first persistent write. File instances are
// immutable snapshots. Reuse successes only for that exact object, never a
// name or path, so a single repair doesn't decode the whole article again.
const checkedPictures=new WeakMap<File,File>()
async function checkPictures(files:File[],cover:File|undefined,signal:AbortSignal,progress:(label:string)=>void){
  const pending=new Set(files)
  if(cover)pending.add(cover)
  let index=0
  for(const file of pending){
    index++
    signal.throwIfAborted()
    if(checkedPictures.has(file))continue
    progress('检查图片 '+index+' / '+pending.size)
    signal.throwIfAborted()
    try{
      const picture=await imageFile(file,pictureMime(file.name))
      signal.throwIfAborted()
      const bitmap=await createImageBitmap(picture)
      bitmap.close()
      signal.throwIfAborted()
      checkedPictures.set(file,picture)
    }catch{
      signal.throwIfAborted()
      throw new PictureDecodeError(file)
    }
  }
}

function saveImage(file:File,signal:AbortSignal){
  const picture=checkedPictures.get(file)
  if(!picture)throw new PictureDecodeError(file)
  return storeFile(picture,signal)
}

export async function importMarkdown(plan:MarkdownPlan,signal:AbortSignal,progress:(label:string)=>void,save=saveImage,saveAttachment=storeFile):Promise<Draft>{
  if(plan.missing.length)throw new Error('请先补齐文章图片')
  const archive=plan.archive
  const cover=archive?.cover??plan.obsidian?.cover
  if(save===saveImage)await checkPictures(plan.files,cover,signal,progress)
  const urls=new Map<File,string>()
  for(const file of plan.files){
    signal.throwIfAborted()
    progress('保存图片 '+(urls.size+1)+' / '+plan.files.length)
    urls.set(file,await save(file,signal))
  }
  signal.throwIfAborted()
  const edits:(Range&{replacement:string})[]=[]
  const changes=new Map<string,string>()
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
    for(const {from,to,file} of archive.links){
      const href=plan.source.slice(from,to).replace(/^<(.+)>$/,'$1')
      const replacement=urls.get(file)!+assetFragment(href,'markdown')
      edits.push({from,to,replacement})
      changes.set(href,replacement)
    }
  }
  const restored=new Set<number>()
  for(const {from,to,index,href} of plan.pictureLinks??[]){
    const file=plan.pictures[index].file
    if(!file)throw Error('请先补齐文章图片')
    const replacement=urls.get(file)!+assetFragment(href)
    edits.push({from,to,replacement})
    changes.set(href,replacement)
    changes.set(encodeURI(href).replace(/%25([\da-f]{2})/gi,'%$1'),replacement)
  }
  for(const {range,file,alt,preserve,src} of plan.pictures){
    if(!file)continue
    const url=urls.get(file)!+assetFragment(src)
    // A shared definition can serve several pictures and an "open
    // original" link. Rewrite only its URL, retaining the optional title.
    if(preserve?.address){
      if(!restored.has(preserve.from)){
        edits.push({...preserve.address,replacement:url})
        restored.add(preserve.from)
        changes.set(src,url)
      }
      continue
    }
    const replacement=alt===undefined?url:'!['+pictureLabel(alt)+']('+url+')'
    edits.push({...range,replacement})
  }
  for(const {from,to} of plan.obsolete)if(!restored.has(from))edits.push({from,to,replacement:''})
  let markdown='',start=0
  for(const edit of edits.sort((a,b)=>a.from-b.from)){
    markdown+=plan.source.slice(start,edit.from)+edit.replacement
    start=edit.to
  }
  markdown+=plan.source.slice(start)
  const rendered=render(markdown)
  const images=Array.from(rendered.querySelectorAll('img'))
  if(images.length!==plan.pictures.length||plan.pictures.some(({file,src,alt},i)=>
    images[i].getAttribute('src')!==(file?urls.get(file)!+assetFragment(src):src)||alt!==undefined&&images[i].alt!==alt)){
    throw new Error('图片引用转换不完整，已停止导入')
  }
  if(plan.obsolete.length||plan.pictureLinks?.length){
    // A reference definition may double as a text link. Never delete that link silently.
    const links=(root:Element)=>Array.from(root.querySelectorAll('a,audio,video'),a=>a.getAttribute('href')??a.getAttribute('src'))
    const before=links(render(plan.source))
    if(JSON.stringify(before.map(path=>path&&changes.get(path)||path))!==JSON.stringify(links(rendered))){
      throw new Error('图片和文字链接共用本地引用，请先将文字链接改为公开网址')
    }
  }
  return {id:'source-'+crypto.randomUUID(),...(cover?{cover:urls.get(cover)}:{}),title:plan.title,...(plan.excerpt!==undefined?{excerpt:plan.excerpt}:{}),body:rendered.innerHTML,markdown,source:{platform:plan.obsidian?'obsidian':'markdown'},targets:[],modified:Date.now()}
}
