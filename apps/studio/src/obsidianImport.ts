import {isMap,parseDocument} from 'yaml'
import {convertObsidian,hasObsidianSyntax} from './obsidianSyntax'
import {readMarkdownHeader} from './markdownMetadata'
import {inspectMarkdownSource,readMarkdownFile,relativeName,resolvePath,validatePicture} from './markdownImport'

function properties(source:string){
  if(!source.startsWith('---\n'))return {body:source}
  const header=/^---\n([\s\S]*?)^---[ \t]*(?:\n|$)/m.exec(source)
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
function vaultImages(note:File,files:File[],supplements:Map<string,File>){
  const dir=localName(note).split('/').slice(0,-1)
  const root=dir.length?dir[0]+'/':''
  const index=new Map<string,File>()
  const names=new Map<string,string[]>()
  for(const file of files){
    const name=localName(file)
    if(!name.startsWith(root)||name.slice(root.length).split('/').some(part=>part.startsWith('.')))continue
    if(index.has(name))throw Error('文件路径重复，请检查「'+name+'」')
    index.set(name,file)
    const base=file.name.normalize('NFC')
    const matches=names.get(base)??[]
    matches.push(name)
    names.set(base,matches)
  }
  const ambiguous=new Set<string>()
  function find(raw:string){
    const target=raw.trim().replace(/\\/g,'/').normalize('NFC')
    if(!target||/^(?:\/|[\w+.-]+:)|[\x00-\x1f]/.test(target))throw Error('请使用笔记库内的图片路径')
    const nearby=resolvePath(note,encodePath(target))
    if(/^\.\.?\//.test(target))return nearby
    if(target.split('/').some(part=>part.startsWith('.')))throw Error('不支持隐藏文件或越界路径')
    if(target.includes('/')&&index.has(root+target))return root+target
    const matches=(names.get(target.split('/').at(-1)!)??[]).filter(path=>path===target||path.endsWith('/'+target))
    if(matches.length===1)return matches[0]
    if(matches.length>1){
      // Do not select even a nearby namesake on an ambiguous short link.
      const path=index.has(root+target)?root+'.同名图片/'+target:root+target
      if(!supplements.has(path))ambiguous.add(path)
      return path
    }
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

export async function inspectFolderMarkdown(file:File,selection:File[],supplements=new Map<string,File>(),signal?:AbortSignal,fromPlugin=false){
  const source=await readMarkdownFile(file,signal)
  const pathToNote=localName(file)
  // Only consult file names. A neighbouring vault must not affect unrelated articles.
  const inVault=fromPlugin||selection.some(item=>{
    const name=localName(item)
    const marker=name.indexOf('/.obsidian/')
    return marker>=0&&pathToNote.startsWith(name.slice(0,marker+1))
  })
  if(readMarkdownHeader(source).source!==source||(!inVault&&!hasObsidianSyntax(source))){
    return inspectMarkdownSource(source,file,selection,supplements)
  }
  const meta=properties(source)
  const vault=vaultImages(file,selection,supplements)
  const {body,links}=convertObsidian(meta.body,path=>vault.relative(vault.find(path)))
  const coverName=meta.cover?.replace(/^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/,'$1')
  const path=coverName?vault.find(coverName):undefined
  const plan=inspectMarkdownSource(body,file,[...vault.index.values()],supplements,{
    title:meta.title,
    resolveMissing(src){
      const path=resolvePath(file,src)
      if(vault.ambiguous.has(path))return path
      let raw=src.split(/[?#]/,1)[0]
      try{raw=decodeURIComponent(raw)}catch{/* Literal percent character. */}
      return vault.find(raw)
    }
  })
  if(meta.excerpt)plan.excerpt=meta.excerpt
  const cover=path&&!vault.ambiguous.has(path)?supplements.get(path)??vault.index.get(path):undefined
  if(cover&&path)validatePicture(cover,path)
  if(path&&!cover&&!plan.missing.includes(path))plan.missing.push(path)
  plan.obsidian={cover,links,ambiguous:[...vault.ambiguous]}
  return plan
}
