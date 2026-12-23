import {archiveLimit,storedArchive,ZipCapacityError} from './storedArchive'
import {formats} from './markdownExport'
import {archiveAssets,pictureBytes,readMarkdownHeader} from './markdownMetadata'
import {inspectMarkdownSource,isMarkdown,readMarkdownFile} from './markdownImport'
import {linkDestination,markdownParser} from './markdown'
import {hasObsidianSyntax} from './obsidianSyntax'

const invalid='无法读取 ZIP，请检查压缩包或备份是否完整，或解压后选择文章目录。'
const mime=new Map(Object.entries(formats).map(([type,ext])=>[ext,type]))
const asset=/^assets\/file-[1-9]\d*\.[a-z0-9]+$/
const cover=/^cover\.(?:jpg|png|webp|gif|avif|bmp)$/
const documentName=/^[^/\\:\x00-\x1f]+\.md$/i

// Folder selection includes the parent directory. Normalize paths and MIME
// types to the same shape as ZIP entries without reading large media into JS.
function backupEntry(path:string,part:BlobPart){
  const type=mime.get(path.split('.').at(-1)!.toLowerCase())??'application/octet-stream'
  const entry=new File([part],path.split('/').at(-1)!,{type})
  Object.defineProperty(entry,'webkitRelativePath',{value:path})
  return entry
}

export async function inspectBackupFolder(files:File[],signal:AbortSignal,supplements=new Map<string,File>()){
  signal.throwIfAborted()
  const root=/^[^/]+\//.exec(files[0]?.webkitRelativePath)?.[0]
  if(!root)return
  const byName=new Map<string,File>()
  const docs:string[]=[],covers:string[]=[]
  for(const file of files){
    if(!file.webkitRelativePath.startsWith(root))return
    const path=file.webkitRelativePath.slice(root.length)
    if(/^(?:assets\/)?(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(path))continue
    if(documentName.test(path))docs.push(path)
    else if(cover.test(path))covers.push(path)
    else if(!asset.test(path))return
    if(byName.has(path))throw new Error(invalid)
    byName.set(path,file)
  }
  // Only the exact, single-article layout can supply an independent cover.
  // Loose files, normal article folders and multi-document selections keep
  // their existing import workflow.
  if(docs.length!==1)return
  if(covers.length>1)throw new Error('备份目录含多个封面，请只保留一张。')
  // A note and its cover.png can look exactly like an extracted backup.
  const source=await readMarkdownFile(byName.get(docs[0])!,signal)
  if(byName.size===1&&!source.includes('assets/file-'))return
  if(byName.size===1+covers.length&&readMarkdownHeader(source).source===source&&hasObsidianSyntax(source))return
  for(const [path,file] of byName)byName.set(path,backupEntry(path,file))
  return planBackup(byName,docs[0],covers[0],source,supplements)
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
  for(const [path,data] of entries){
    if(path.endsWith('/')||path.split('/').some(part=>part==='__MACOSX'||part.startsWith('.')&&part!=='.obsidian'))continue
    if(asset.test(path)||/\.(?:md|markdown|jpe?g|png|webp|bmp|gif|avif)$/i.test(path)){
      files.push(backupEntry(root+path,data))
    }
  }
  const docs=files.filter(f=>isMarkdown(f)&&!f.webkitRelativePath.includes('/.obsidian/'))
  if(!docs.length)throw new Error('ZIP 中没有找到 .md 或 .markdown 文章，请检查所选文件。')
  const backup=await inspectBackupFolder(files,signal)
  if(backup)return {files,selected:docs.find(f=>f.webkitRelativePath.slice(root.length)===f.name),plan:backup}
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

function planBackup(byName:Map<string,File>,doc:string,coverName:string|undefined,source:string,supplements:Map<string,File>){
  const plan=inspectMarkdownSource(source,byName.get(doc)!,[...byName.values()],supplements)
  const image=coverName?byName.get(coverName):undefined
  if(image&&!image.size)throw new Error('封面文件为空，请检查备份。')
  if(image&&image.size>pictureBytes)throw new Error('封面超过 24 MB，请压缩后再试。')
  const links:{from:number,to:number,file:File}[]=[]
  const attachments=new Set<File>()
  const obsolete=new Set(plan.obsolete.map(item=>item.from))
  const pictures=new Set(plan.files)
  markdownParser.parse(plan.source).iterate({enter(node){
    if(node.name!=='Link'&&node.name!=='LinkReference')return
    const url=linkDestination(node.node)
    if(!url)return
    const path=plan.source.slice(url.from,url.to).replace(/^<(.+)>$/,'$1')
    if(!asset.test(path)&&!cover.test(path))return
    if(obsolete.has(node.from))return
    const linked=byName.get(path)
    if(!linked?.size)throw new Error('备份中缺少附件「'+path+'」。')
    links.push({from:url.from,to:url.to,file:linked})
    if(!pictures.has(linked)&&linked!==image)attachments.add(linked)
  }})
  // No unreferenced files are written. In particular, a ZIP can contain
  // stale assets removed by a later revision of the Markdown.
  plan.archive={cover:image,links,attachments:[...attachments]}
  return plan
}
