import {digest} from './articleFiles'
import {readRemote} from './clipboardImages'
import {checkConvertedMarkdown,clipboardTemplate,compactDeliveryTables,openMarkdown,renderMarkdown} from './markdown'
import {exportMarkdown,safeName} from './markdownExport'
import {obsidianLink} from './obsidianLink'
import {selectedVault,vaultRecord} from './obsidianVault'
import type {Draft} from './data'
import type {DeliveryProgress} from './deliveryProgress'

type Progress=(value:DeliveryProgress)=>void
type Plan={name:string,hash:string,assetHash?:string,pipeTables?:true,assetPaths?:2}
type Directory=FileSystemDirectoryHandle
const conflict='目标文件已变化，已停止写入。请检查仓库中的笔记和附件。'

async function existing(directory:Directory,name:string){
  try{return await directory.getFileHandle(name)}
  catch(error){
    if((error as DOMException).name==='NotFoundError')return
    throw error
  }
}
async function writeFile(directory:Directory,name:string,data:Blob,hash:string,resume:boolean){
  const prior=await existing(directory,name)
  if(prior){
    if(resume&&await digest(await prior.getFile())===hash)return
    throw Error(conflict)
  }
  const handle=await directory.getFileHandle(name,{create:true})
  if((await handle.getFile()).size)throw Error(conflict)
  let stream:FileSystemWritableFileStream|undefined
  try{
    stream=await handle.createWritable()
    await stream.write(data)
    await stream.close()
  }catch(error){
    await stream?.abort().catch(()=>{})
    // create:true leaves an empty file on disk even if the stream failed.
    // Only remove our own empty placeholder, never a replaced or edited file.
    try{
      const current=await existing(directory,name)
      if(current&&await handle.isSameEntry(current)&&!(await current.getFile()).size)
        await directory.removeEntry(name)
    }catch{/* Preserve the original write error when access has expired. */}
    throw error
  }
  if(await digest(await handle.getFile())!==hash)throw Error('写入后校验失败，请检查仓库剩余空间')
}

async function newName(directory:Directory,base:string){
  for(let n=1;n<=10000;n++){
    const name=base+(n===1?'':' ('+n+')')+'.md'
    try{if(!await existing(directory,name))return name}
    catch(error){if((error as DOMException).name!=='TypeMismatchError')throw error}
  }
  throw Error('同名笔记过多，请更换标题')
}

export async function releaseObsidianPlan(article:Draft,taskId:string){
  const target=article.destinations?.obsidian
  if(target)await vaultRecord('note:'+target.account+':'+taskId,null)
}

export async function saveObsidian(article:Draft,taskId:string,progress:Progress){
  if(!/^[\w-]{1,80}$/.test(taskId))throw Error('本地任务编号无效')
  const destination=article.destinations?.obsidian
  const {root,account}=await selectedVault(destination)
  const key='note:'+account+':'+taskId
  const files=new Map<string,Blob>()
  const folder='assets/'+taskId
  const source=openMarkdown(article)
  // A resumed write must reproduce the bytes reserved by the previous build.
  const plan=await vaultRecord<Plan>(key)
  if(!plan||plan.pipeTables){
    const compact=compactDeliveryTables(source.source)
    if(compact!==source.source){
      checkConvertedMarkdown(clipboardTemplate(renderMarkdown(source.source,new Map())).content,compact)
      source.source=compact
    }
  }
  const {blob}=await exportMarkdown({...source,title:article.title,excerpt:article.excerpt,cover:article.cover},
    new AbortController().signal,label=>progress({percent:20,label}),undefined,
    {folder,files,picture:readRemote,legacyFiles:!!plan&&!plan.assetPaths})
  const hash=await digest(blob)
  // A changed image can still produce the exact same Markdown path. Bind
  // retries to all original bytes, including files not yet written on disk.
  const checksums=new Map<string,string>()
  for(const [path,data] of files){
    progress({percent:25+Math.floor(10*checksums.size/files.size),label:'核对附件 '+(checksums.size+1)+' / '+files.size})
    checksums.set(path,await digest(data))
  }
  const assetHash=files.size?await digest(new Blob([JSON.stringify([...checksums])])):undefined
  const base=safeName(article.title.replace(/[#^[\]]/g,'_')).replace(/^\./,'_')
  // Serialize name selection and creation across Studio tabs. The reservation
  // survives reloads. A retry only accepts byte-identical existing files.
  return window.navigator.locks.request('linkgo-obsidian-write',async()=>{
    const current=await selectedVault(destination)
    if(!await root.isSameEntry(current.root))throw Error('仓库已切换，请重新确认保存位置')
    const dir=await root.getDirectoryHandle('LinkGo',{create:true})
    const prior=await vaultRecord<Plan>(key)
    if(prior&&prior.hash!==hash)throw Error(conflict)
    if(prior?.assetHash&&prior.assetHash!==assetHash)
      throw Error('附件或封面内容已变化，已停止写入。请恢复原文件，或用新内容重新分发。')
    const name=prior?.name??await newName(dir,base)
    const url=obsidianLink(root.name,'LinkGo/'+name)
    if(!prior)await vaultRecord(key,{name,hash,assetHash,pipeTables:true,assetPaths:2})
    if(files.size){
      const assets=await dir.getDirectoryHandle('assets',{create:true})
      const output=await assets.getDirectoryHandle(taskId,{create:true})
      let index=0
      for(const [path,data] of files){
        progress({percent:35+Math.floor(55*index/files.size),label:'保存附件 '+(++index)+' / '+files.size})
        await writeFile(output,path.slice(folder.length+1),data,checksums.get(path)!,!!prior)
      }
    }
    progress({percent:94,label:'写入并核对笔记'})
    await writeFile(dir,name,blob,hash,!!prior)
    return url
  })
}
