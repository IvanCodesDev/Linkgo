import {archiveLimit,storedArchive,ZipCapacityError} from './storedArchive'
import {archiveAssets,attachmentSuffix,formats,noteAsset,packedNoteAsset,pictureBytes,readMarkdownHeader} from './markdownMetadata'
import {backupAsset as asset,backupCover as cover,backupDocument as documentName,desktopMetadata} from './markdownMetadata'
import {articleCandidates,inspectMarkdownSource,isMarkdown,readMarkdownFile,relativeName,type ImportOptions} from './markdownImport'
import {attachmentName} from './articleFiles'
import {linkDestination,markdownParser,renderMarkdownElement} from './markdown'
import {hasObsidianSyntax} from './obsidianSyntax'

const invalid='无法读取 ZIP，请检查压缩包或备份是否完整，或解压后选择文章目录。'
const mime=new Map(Object.entries(formats).map(([type,ext])=>[ext,type]))
const packedAsset=(path:string)=>asset.test(path.split('/').slice(-2).join('/'))

// Folder selection includes the parent directory. Normalize paths and MIME
// types to the same shape as ZIP entries without reading large media into JS.
function backupEntry(path:string,part:BlobPart){
  const type=mime.get(path.split('.').at(-1)!.toLowerCase())??'application/octet-stream'
  const entry=new File([part],path.split('/').at(-1)!,{type})
  Object.defineProperty(entry,'webkitRelativePath',{value:path})
  return entry
}

export async function inspectBackupFolder(files:File[],signal:AbortSignal|undefined,supplements=new Map<string,File>(),selected?:{file:File,source:string}){
  signal?.throwIfAborted()
  // Recompressing an extracted backup often wraps its files in one or
  // more directories. A Markdown attachment can precede the manuscript.
  let root='',manuscript:File|undefined
  for(const file of files){
    if(!file.webkitRelativePath||!documentName.test(file.name))continue
    const parent=file.webkitRelativePath.slice(0,-file.name.length)
    if(!manuscript||parent.length<root.length){
      root=parent
      manuscript=file
    }
  }
  if(!manuscript||!root.endsWith('/')||root.split('/').slice(1).some(part=>part.startsWith('.')))return
  const byName=new Map<string,File>()
  const docs:string[]=[],covers:string[]=[]
  for(const file of files){
    if(desktopMetadata.test(file.name))continue
    if(!file.webkitRelativePath?.startsWith(root))return
    const path=file.webkitRelativePath.slice(root.length)
    if(documentName.test(path))docs.push(path)
    else if(cover.test(path))covers.push(path)
    else if(!asset.test(path))return
    if(byName.has(path))throw new Error(invalid)
    byName.set(path,file)
  }
  // Only the exact, single-article layout can supply an independent cover.
  // Loose files, normal article folders and multi-document selections keep
  // their existing import workflow.
  if(docs.length!==1||selected&&selected.file!==manuscript)return
  // A note and its cover.png can look exactly like an extracted backup.
  const source=selected?.source??await readMarkdownFile(manuscript,signal)
  if(selected){
    // In a mixed collection, only explicit LinkGo metadata or a rendered,
    // note-relative asset is evidence of a backup. A code example or a
    // sibling's ../assets path must never select an unrelated cover.
    const body=readMarkdownHeader(source).source
    let recognized=body!==source
    for(const element of renderMarkdownElement(body,new Map()).querySelectorAll('a[href],img[src]')){
      const path=(element.getAttribute('href')??element.getAttribute('src')??'').split('#',1)[0]
      if(asset.test(path))recognized=true
      else if(element.tagName==='IMG'&&!cover.test(path)&&!/^https?:\/\//i.test(path))return
    }
    if(!recognized)return
  }
  if(covers.length>1)throw new Error('备份目录含多个封面，请只保留一张。')
  if(byName.size===1&&!source.includes('assets/file-'))return
  if(byName.size===1+covers.length&&readMarkdownHeader(source).source===source&&hasObsidianSyntax(source))return
  for(const [path,file] of byName)byName.set(path,backupEntry(path,file))
  return {...planBackup(byName,byName.get(docs[0])!,covers[0],source,supplements),manuscript}
}

// Supply the same virtual root as a folder picker. This permits ../images
// from a nested article without allowing references outside the archive.
export async function openArticleZip(file:File,signal:AbortSignal,progress?:(percent:number)=>void){
  signal.throwIfAborted()
  const library='这是文章库备份，请在「我的文章」中选择「备份与恢复」。'
  if(file.size>archiveLimit&&/^LinkGo-文章库-.*\.zip$/i.test(file.name))throw new Error(library)
  if(file.size>archiveLimit)throw new Error('大于 256 MB 的 ZIP 请先解压，再选择文章目录。')
  let entries
  try{
    entries=await storedArchive(file,signal,archiveAssets+1,name=>{
      if(name==='linkgo-library.json'||/^files\/\d+$/.test(name))throw new Error(library)
      if(name==='./')return
      if(/[:\x00-\x1f]/.test(name)||name.replace(/\/$/,'').split('/').some(part=>!part||part==='.'||part==='..'))throw new Error(invalid)
    },'article',progress)
  }catch(error){
    signal.throwIfAborted()
    if(error instanceof ZipCapacityError||error instanceof Error&&error.message===library)throw error
    throw new Error(invalid)
  }
  const root=(file.name.replace(/\.zip$/i,'')||'ZIP')+'/'
  const files:File[]=[]
  const vaults=new Set<string>()
  for(const [path,data] of entries){
    if(path.split('/').some(part=>part==='__MACOSX'||part.startsWith('.')&&part!=='.obsidian'))continue
    // A settings directory identifies an Obsidian vault, even if it contains
    // only JSON. Never offer its plugin templates or images as article files.
    const marker=(root+path).indexOf('/.obsidian/')
    if(marker>=0){
      vaults.add((root+path).slice(0,marker+1))
      continue
    }
    if(path.endsWith('/'))continue
    if(packedAsset(path)||packedNoteAsset(root+path)||/\.(?:md|markdown|jpe?g|png|webp|bmp|gif|avif)$/i.test(path)){
      files.push(backupEntry(root+path,data))
    }
  }
  for(const vault of vaults)files.push(backupEntry(vault+'.obsidian/.marker',''))
  const docs=articleCandidates(files).filter(isMarkdown)
  if(!docs.length)throw new Error('ZIP 中没有找到 .md 或 .markdown 文章，请检查所选文件。')
  const backup=await inspectBackupFolder(files,signal)
  if(backup)return {files,selected:backup.manuscript,plan:backup}
  if(docs.length>1)return {files}
  const {inspectFolderMarkdown}=await import('./obsidianImport')
  const plan=await inspectFolderMarkdown(docs[0],files,new Map(),signal)
  return {files,selected:docs[0],plan}
}

// Non-interactive restores must never choose a manuscript or skip a missing image.
export async function inspectArchive(file:File,signal:AbortSignal,progress?:(percent:number)=>void){
  const {plan}=await openArticleZip(file,signal,progress)
  if(!plan)throw new Error('备份包含多篇文章，请在导入窗口选择一篇。')
  if(plan.missing.length)throw new Error('备份中缺少正文图片，请在导入窗口补选。')
  return plan
}

export function planBackup(byName:Map<string,File>,doc:File,coverName:string|undefined,source:string,supplements:Map<string,File>,note?:ImportOptions){
  const dir=note?relativeName(doc).normalize('NFC').split('/').slice(0,-1).join('/')+'/':''
  const accepts=(path:string)=>note?noteAsset.test(path):asset.test(path)||cover.test(path)
  // Only names already visible in the document can be restored. Conflicting
  // labels, paths and reserved device names keep the numbered archive name.
  const captions=new Map<string,Set<string>>()
  const plan=inspectMarkdownSource(source,doc,[...byName.values()],supplements,{...note,onLink(href,label){
    const path=href.split('#',1)[0]
    if(!accepts(path))return
    const names=captions.get(path)??new Set<string>()
    captions.set(path,names)
    const suffix=attachmentSuffix(path)
    if(suffix&&attachmentSuffix(label)===suffix&&attachmentName(label)&&
      !/^[.]|[<>:"|?*\u007f\u202a-\u202e\u2066-\u2069]|^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(label)){
      names.add(label)
    }
  }})
  const resolved=new Map<string,File>()
  const image=coverName?byName.get(coverName):undefined
  if(image&&!image.size)throw new Error('封面文件为空，请检查备份。')
  if(image&&image.size>pictureBytes)throw new Error('封面超过 24 MB，请压缩后再试。')
  const links:{from:number,to:number,file:File}[]=[]
  const attachments=new Set<File>()
  const obsolete=new Set(plan.obsolete.map(item=>item.from))
  const pictureLinks=new Set(plan.pictureLinks?.map(link=>link.from))
  const pictures=new Set(plan.files)
  markdownParser.parse(plan.source).iterate({enter(node){
    if(node.name!=='Link'&&node.name!=='LinkReference')return
    const url=linkDestination(node.node)
    if(!url||pictureLinks.has(url.from))return
    const path=plan.source.slice(url.from,url.to).replace(/^<(.+)>$/,'$1').split('#',1)[0]
    if(!accepts(path))return
    if(obsolete.has(node.from))return
    // Unused definitions can outlive a deleted link. Keep their Markdown
    // but don't require or store the attachment unless the link renders.
    if(node.name==='LinkReference'&&!captions.has(path))return
    let linked=resolved.get(path)
    if(!linked){
      const original=byName.get(dir+path)
      if(!original?.size)throw new Error('备份中缺少附件「'+path+'」。')
      linked=note?backupEntry(path,original):original
      const names=captions.get(path)
      if(names?.size===1)linked=new File([linked],[...names][0],{type:linked.type})
      resolved.set(path,linked)
    }
    links.push({from:url.from,to:url.to,file:linked})
    if(!pictures.has(linked)&&linked!==image)attachments.add(linked)
  }})
  // No unreferenced files are written. In particular, a ZIP can contain
  // stale assets removed by a later revision of the Markdown.
  if(!note||links.length)plan.archive={cover:image,links,attachments:[...attachments]}
  return plan
}
