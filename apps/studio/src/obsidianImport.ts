import {isMap,parseDocument} from 'yaml'
import {convertObsidian,hasObsidianSyntax,withoutComments} from './obsidianSyntax'
import {readMarkdownHeader} from './markdownMetadata'
import {inspectMarkdownSource,readMarkdownFile,relativeName,resolvePath,validatePicture,type ImportOptions} from './markdownImport'

function properties(source:string){
  if(!/^---[ \t]*\n/.test(source))return {body:source}
  const header=/^---[ \t]*\n([\s\S]*?)^---[ \t]*(?:\n|$)/m.exec(source)
  if(!header||header[1].length>65536)throw Error('请检查笔记开头的属性区和结束分隔线')
  const doc=parseDocument(header[1],{schema:'failsafe',strict:true})
  if(doc.errors.length||doc.contents&&!isMap(doc.contents))throw Error('笔记属性格式有误，请检查开头的 YAML')
  function text(key:string){
    const value=doc.get(key)
    if(typeof value==='string')return value.trim()||undefined
  }
  const cover=text('cover')
  if(doc.has('cover')&&doc.get('cover')&&!cover)throw Error('请用引号包住封面路径，例如 cover: "[[封面.png]]"')
  return {body:source.slice(header[0].length).replace(/^(?:[ \t]*\n)+/,''),title:text('title'),excerpt:text('description')??text('summary'),cover}
}

const localName=(file:File)=>relativeName(file).normalize('NFC')
const encodePath=(path:string)=>path.split('/').map(x=>encodeURIComponent(x).replaceAll('(','%28').replaceAll(')','%29')).join('/')

// Resolve paths within the selected folder. A short name is only usable
// when unique, unless the note refers to an explicit path.
function vaultImages(note:File,files:File[],supplements:Map<string,File>,vaultFor:(path:string)=>string|undefined){
  const dir=localName(note).split('/').slice(0,-1)
  const vault=vaultFor(localName(note))
  const root=vault??(dir.length?dir[0]+'/':'')
  const belongs=(name:string)=>name.startsWith(root)&&vaultFor(name)===vault
  const index=new Map<string,File>()
  const names=new Map<string,string[]>()
  for(const file of files){
    const name=localName(file)
    if(!belongs(name)||name.slice(root.length).split('/').some(part=>part.startsWith('.')))continue
    if(index.has(name))throw Error('文件路径重复，请检查「'+name+'」')
    index.set(name,file)
    const base=file.name.normalize('NFC')
    const matches=names.get(base)??[]
    matches.push(name)
    names.set(base,matches)
  }
  const ambiguous=new Set<string>()
  function find(raw:string,kind:'image'|'link'='image'){
    const target=raw.trim().replace(/\\/g,'/').normalize('NFC')
    if(!target||/^(?:\/|[\w+.-]+:)|[\x00-\x1f]/.test(target))throw Error('请使用笔记库内的图片路径')
    const nearby=resolvePath(note,encodePath(target))
    if(/^\.\.?\//.test(target)){
      if(!belongs(nearby))throw Error('请使用当前笔记库内的图片路径')
      return nearby
    }
    if(target.split('/').some(part=>part.startsWith('.')))throw Error('不支持隐藏文件或越界路径')
    if(target.includes('/')&&index.has(root+target))return root+target
    const matches=(names.get(target.split('/').at(-1)!)??[]).filter(path=>path===target||path.endsWith('/'+target))
    if(matches.length===1)return matches[0]
    if(matches.length>1){
      // Do not select even a nearby namesake on an ambiguous short link.
      const path=index.has(root+target)?root+'.同名图片/'+target:root+target
      if(kind==='image'&&!supplements.has(path))ambiguous.add(path)
      return path
    }
    if(!belongs(nearby))throw Error('请使用当前笔记库内的图片路径')
    return nearby
  }
  function relative(path:string){
    const parts=path.split('/')
    let common=0
    while(common<dir.length&&dir[common]===parts[common])common++
    return '../'.repeat(dir.length-common)+encodePath(parts.slice(common).join('/'))
  }
  return {find,relative,index,ambiguous}
}

export async function inspectFolderMarkdown(file:File,selection:File[],supplements=new Map<string,File>(),signal?:AbortSignal,plugin?:{onLink:NonNullable<ImportOptions['onLink']>}){
  const source=await readMarkdownFile(file,signal)
  const pathToNote=localName(file)
  // Only consult file names. A neighbouring vault must not affect unrelated articles.
  const roots=new Set<string>()
  for(const item of selection){
    const name=localName(item)
    const marker=name.indexOf('/.obsidian/')
    if(marker>=0)roots.add(name.slice(0,marker+1))
  }
  function vaultFor(path:string){
    for(let i=path.lastIndexOf('/');i>0;i=path.lastIndexOf('/',i-1)){
      const parent=path.slice(0,i+1)
      if(roots.has(parent))return parent
    }
  }
  const currentVault=vaultFor(pathToNote)
  const inVault=plugin||currentVault
  // A ZIP or directory can contain several independently exported articles.
  // Restore only the chosen subtree, retaining its own cover and files.
  const header=readMarkdownHeader(source)
  const hasHeader=header.source!==source
  if(!inVault&&file.webkitRelativePath&&(hasHeader||source.includes('assets/file-'))){
    const root=file.webkitRelativePath.slice(0,-file.name.length)
    const group=selection.filter(item=>item.webkitRelativePath?.startsWith(root))
    const {inspectBackupFolder}=await import('./markdownArchive')
    const backup=await inspectBackupFolder(group,signal,supplements,{file,source})
    if(backup)return backup
  }
  // Picking just the LinkGo directory leaves the vault's settings behind.
  // Require the exported header as well as the reserved parent directory.
  const delivered=!plugin&&pathToNote.split('/').at(-2)==='LinkGo'&&
    /^---\ntitle: "[^\n]*"\n(?:description: "[^\n]*"\n)?(?:cover: "assets\/[\w-]{1,80}\/cover\.[a-z0-9]+"\n)?---(?:\n|$)/.test(source)
  if((hasHeader&&!plugin)||(!inVault&&!delivered&&!hasObsidianSyntax(source))){
    // A LinkGo header selects Markdown syntax, but the selected folder can
    // still contain separate Obsidian vaults and private plugin assets.
    // In a confirmed vault even an exported file can have subsequently
    // authored private comments. Keep the LinkGo header, description and
    // literal wiki examples intact and exclude hidden files before indexing.
    const visible=currentVault&&hasHeader&&header.source.includes('%%')?
      source.slice(0,source.length-header.source.length)+withoutComments(header.source):source
    return inspectMarkdownSource(visible,file,selection,supplements,{validatePath(path){
      if(vaultFor(path)!==currentVault)throw Error('请使用当前笔记库内的图片路径')
      if(inVault&&path.slice(currentVault?.length??0).split('/').some(part=>part.startsWith('.')))
        throw Error('不支持隐藏文件或越界路径')
    }})
  }
  // The desktop plugin sends an active Obsidian note even if it began as
  // a Markdown export. Only convert the body and preserve the exact header
  // for inspectMarkdownSource, including the explicit untitled flag.
  const meta=hasHeader?{body:header.source}:properties(source)
  const vault=vaultImages(file,selection,supplements,vaultFor)
  const {body:converted,links}=convertObsidian(meta.body,path=>vault.relative(vault.find(path)))
  const body=hasHeader?source.slice(0,source.length-header.source.length)+converted:converted
  const coverName=meta.cover?.replace(/^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/,'$1')
  // Generated paths are always note-relative. A same-named file at the
  // vault root or in a sibling task must not stand in for a missing asset.
  const path=coverName?(delivered?resolvePath(file,coverName):vault.find(coverName)):undefined
  const options:ImportOptions={
    title:meta.title,
    onLink:plugin?.onLink,
    resolveMissing(src,kind){
      const path=resolvePath(file,src)
      if(delivered&&src.startsWith('assets/')||vault.ambiguous.has(path))return path
      let raw=src.split(/[?#]/,1)[0]
      try{raw=decodeURIComponent(raw)}catch{/* Literal percent character. */}
      return vault.find(raw,kind)
    }
  }
  const plan=delivered&&body.includes('assets/')?
    (await import('./markdownArchive')).planBackup(vault.index,file,undefined,body,supplements,options):
    inspectMarkdownSource(body,file,[...vault.index.values()],supplements,options)
  if(meta.excerpt)plan.excerpt=meta.excerpt
  const cover=path&&!vault.ambiguous.has(path)?supplements.get(path)??vault.index.get(path):undefined
  if(cover&&path)validatePicture(cover,path)
  if(path&&!cover&&!plan.missing.includes(path))plan.missing.push(path)
  plan.obsidian={cover,links,ambiguous:[...vault.ambiguous],...(path&&!cover?{missingCover:path}:{})}
  return plan
}
