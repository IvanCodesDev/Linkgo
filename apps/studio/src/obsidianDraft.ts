import {digest} from './articleFiles'
import {readRemote} from './clipboardImages'
import {exportMarkdown,noteSource,safeName} from './markdownExport'
import {obsidianLink} from './obsidianLink'
import {reservedNoteNames,selectedVault,vaultRecord} from './obsidianVault'
import type {Draft} from './data'
import type {DeliveryProgress} from './deliveryProgress'

type Progress=(value:DeliveryProgress)=>void
type Plan={name:string,hash:string,assetHash?:string,pipeTables?:true,assetPaths?:2|3}
type Directory=FileSystemDirectoryHandle
const conflict='目标文件已变化，已停止写入。请检查仓库中的笔记和附件。'

async function existing(directory:Directory,name:string){
  try{return await directory.getFileHandle(name)}
  catch(error){
    if((error as DOMException).name==='NotFoundError')return
    throw error
  }
}
async function matches(directory:Directory,name:string,data:Blob,hash:string,resume:boolean){
  const prior=await existing(directory,name)
  if(!prior)return false
  if(!resume)throw Error(conflict)
  const file=await prior.getFile()
  if(file.size!==data.size||await digest(file)!==hash)throw Error(conflict)
  return true
}
type OutputFile={file:string,data:Blob,hash:string}
async function writeFile(directory:Directory,item:OutputFile,resume:boolean,beforeCommit:()=>Promise<void>){
  const {file:name,data,hash}=item
  if(await matches(directory,name,data,hash,resume))return
  const handle=await directory.getFileHandle(name,{create:true})
  if((await handle.getFile()).size)throw Error(conflict)
  let stream:FileSystemWritableFileStream|undefined
  try{
    stream=await handle.createWritable()
    await stream.write(data)
    // The browser stages changes until close. A sync client or another
    // editor may have filled the placeholder while the stream was open.
    await beforeCommit()
    const current=await existing(directory,name)
    if(!current||!await handle.isSameEntry(current)||(await current.getFile()).size)throw Error(conflict)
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
  if((await handle.getFile()).size!==data.size)throw Error('写入后校验失败，请检查仓库剩余空间')
}

async function newName(directory:Directory,base:string,reserved:Set<string>){
  for(let n=1;n<=10000;n++){
    const name=base+(n===1?'':' ('+n+')')+'.md'
    if(reserved.has(name.normalize('NFC').toLowerCase()))continue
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
  // A resumed write must reproduce the bytes reserved by the previous build.
  const plan=await vaultRecord<Plan>(key)
  const {blob}=await exportMarkdown(noteSource(article,!plan||!!plan.pipeTables),
    new AbortController().signal,label=>progress({percent:20,label}),undefined,
    {folder,files,picture:readRemote,legacyFiles:!!plan&&!plan.assetPaths,originalImageNames:plan?.assetPaths===2})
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
    async function confirmVault(){
      const current=await selectedVault(destination)
      if(!await root.isSameEntry(current.root))throw Error('仓库已切换，请重新确认保存位置')
    }
    await confirmVault()
    const dir=await root.getDirectoryHandle('LinkGo',{create:true})
    const prior=await vaultRecord<Plan>(key)
    if(prior&&prior.hash!==hash)throw Error(conflict)
    if(prior?.assetHash&&prior.assetHash!==assetHash)
      throw Error('附件或封面内容已变化，已停止写入。请恢复原文件，或用新内容重新分发。')
    const name=prior?.name??await newName(dir,base,await reservedNoteNames(account))
    const url=obsidianLink(root.name,'LinkGo/'+name)
    // Inspect every existing path before creating a missing file. A retry
    // after a crash can encounter both a user-edited note and lost media.
    if(prior)await matches(dir,name,blob,hash,true)
    const output=files.size?await (await dir.getDirectoryHandle('assets',{create:true})).getDirectoryHandle(taskId,{create:true}):undefined
    const attachments=[...files].map(([path,data])=>({file:path.slice(folder.length+1),data,hash:checksums.get(path)!}))
    const missing=new Set<string>()
    if(output)for(const item of attachments){
      if(!await matches(output,item.file,item.data,item.hash,!!prior))missing.add(item.file)
    }
    if(!prior)await vaultRecord(key,{name,hash,assetHash,pipeTables:true,assetPaths:3})
    if(output){
      let index=0
      for(const item of attachments){
        if(!missing.has(item.file))continue
        progress({percent:35+Math.floor(50*index/missing.size),label:'保存附件 '+(++index)+' / '+missing.size})
        await confirmVault()
        await writeFile(output,item,false,confirmVault)
      }
    }
    async function confirmPaths(){
      await confirmVault()
      if(!await dir.isSameEntry(await root.getDirectoryHandle('LinkGo')))throw Error(conflict)
      if(!output)return
      const current=await (await dir.getDirectoryHandle('assets')).getDirectoryHandle(taskId)
      if(!await current.isSameEntry(output))throw Error(conflict)
      for(const item of attachments){
        if(!await matches(current,item.file,item.data,item.hash,true))throw Error('笔记附件已移除，已停止写入。请检查仓库后重试。')
      }
    }
    // Check the actual referenced paths immediately before committing a
    // note and once more after the swap, including the resume-only path.
    progress({percent:86,label:output?'核对笔记中的附件':'写入笔记'})
    await confirmVault()
    await writeFile(dir,{file:name,data:blob,hash},!!prior,async()=>{
      await confirmPaths()
      if(output)await confirmVault()
    })
    progress({percent:94,label:'核对笔记和附件'})
    await confirmPaths()
    if(!await matches(dir,name,blob,hash,true))throw Error('写入后找不到笔记，请检查仓库后重试。')
    return url
  })
}
