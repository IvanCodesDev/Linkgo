import {archiveLimit,storedArchive} from './storedArchive'
import {formats} from './markdownExport'
import {archiveAssets,pictureBytes} from './markdownMetadata'
import {inspectMarkdown} from './markdownImport'
import {linkDestination,markdownParser} from './markdown'

const invalid='无法读取 LinkGo 备份，请检查文件完整性，或解压后选择文章目录。'
const mime=new Map(Object.entries(formats).map(([type,ext])=>[ext,type]))
const asset=/^assets\/file-[1-9]\d*\.[a-z0-9]+$/
const cover=/^cover\.(?:jpg|png|webp|gif|avif|bmp)$/
const documentName=/^[^/\\:\x00-\x1f]+\.md$/i

// Folder selection includes the parent directory. Normalize paths and MIME
// types to the same shape as ZIP entries without reading large media into JS.
function backupEntry(path:string,part:BlobPart){
  const type=mime.get(path.split('.').at(-1)!)??'application/octet-stream'
  const entry=new File([part],path.split('/').at(-1)!,{type})
  Object.defineProperty(entry,'webkitRelativePath',{value:path})
  return entry
}

export async function inspectBackupFolder(files:File[],signal:AbortSignal,supplements=new Map<string,File>()){
  signal.throwIfAborted()
  const root=/^[^/]+\//.exec(files[0]?.webkitRelativePath)?.[0]
  if(!root||files.length<2)return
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
  if(docs.length!==1||byName.size<2)return
  if(covers.length>1)throw new Error('备份目录含多个封面，请只保留一张。')
  for(const [path,file] of byName)byName.set(path,backupEntry(path,file))
  return planBackup(byName,docs[0],covers[0],signal,supplements)
}

// Only accept the flat document + numbered assets emitted by LinkGo. Never
// unpack paths to disk or inflate arbitrary compressed data from a drop.
export async function inspectArchive(file:File,signal:AbortSignal,progress?:(percent:number)=>void){
  signal.throwIfAborted()
  const library='这是文章库备份，请在「我的文章」中选择「备份与恢复」。'
  if(file.size>archiveLimit&&/^LinkGo-文章库-.*\.zip$/i.test(file.name))throw new Error(library)
  if(file.size>archiveLimit)throw new Error('大于 256 MB 的备份请先解压，再选择文章目录。')
  let entries
  try{
    entries=await storedArchive(file,signal,archiveAssets+1,name=>{
      if(name==='linkgo-library.json'||/^files\/\d+$/.test(name))throw new Error(library)
      if(!documentName.test(name)&&!asset.test(name)&&!cover.test(name))throw new Error(invalid)
    },true,progress)
  }catch(error){
    signal.throwIfAborted()
    if(error instanceof Error&&error.message===library)throw error
    throw new Error(invalid)
  }
  const docs=[...entries.keys()].filter(name=>documentName.test(name))
  const covers=[...entries.keys()].filter(name=>cover.test(name))
  if(docs.length!==1||covers.length>1)throw new Error(invalid)
  const byName=new Map<string,File>()
  for(const [path,data] of entries)byName.set(path,backupEntry(path,data))
  return planBackup(byName,docs[0],covers[0],signal)
}

async function planBackup(byName:Map<string,File>,doc:string,coverName:string|undefined,signal:AbortSignal,supplements?:Map<string,File>){
  const plan=await inspectMarkdown(byName.get(doc)!,[...byName.values()],supplements,signal)
  signal.throwIfAborted()
  if(!supplements&&plan.missing.length)throw new Error('备份中缺少正文图片，请重新导出或解压后补选。')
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
