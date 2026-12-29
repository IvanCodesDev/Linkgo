import {articleText} from './articleText'
import {unzipSync} from 'fflate'
import {wordAttr as attr} from './wordTableImport'

type Relation={target:string,external:boolean}
export const wordElements=(node:Document|Element|undefined,key:string)=>Array.from(node?.getElementsByTagNameNS('*',key)??[])
export const firstWordElement=(node:Document|Element|undefined,key:string)=>node?.getElementsByTagNameNS('*',key)[0]

// Resolve package parts by name, never as a URL on the workbench origin.
// URI-escaped names in relationships and Unicode ZIP entries are both common.
function imageName(path:string){
  const raw=path.replace(/^\/word\//,'')
  if(!raw.startsWith('media/'))return
  let name=raw.slice(6)
  try{name=decodeURIComponent(name)}catch{/* A literal percent in a filename. */}
  if(!/^[^/\\:\u0000-\u001f]+\.(a?png|jpe?g|jfif|gif|webp|bmp|avif)$/i.test(name))return
  return name.normalize('NFC')
}

export function wordParts(data:Uint8Array,media:File[]){
  let count=0,total=0
  const names=new Set<string>(),pictures=new Map<string,string>()
  const entries=unzipSync(data,{filter:f=>{
    if(++count>3000)throw Error('Word 文档包含过多文件')
    if(!f.name.startsWith('word/'))return false
    const part=f.name.slice(5)
    const image=part.startsWith('media/')?imageName(part):undefined
    if(!image&&!/^(?:(?:document|numbering|styles|footnotes|endnotes)\.xml|_rels\/(?:document|footnotes|endnotes)\.xml\.rels)$/.test(part))return false
    if(names.has(f.name)||image&&pictures.has(image)||(total+=f.originalSize)>96*1024*1024||f.originalSize>24*1024*1024)
      throw Error('Word 文档内容过大或附件重复')
    names.add(f.name)
    if(image)pictures.set(image,f.name)
    return true
  }})
  function xml(path:string){
    const bytes=entries['word/'+path]
    if(!bytes)return
    const value=articleText(bytes)
    if(/<!DOCTYPE|<!ENTITY/i.test(value))throw Error('不支持含外部声明的 Word 文档')
    const doc=new DOMParser().parseFromString(value,'application/xml')
    if(doc.querySelector('parsererror'))throw Error('Word 文档格式损坏')
    return doc
  }
  // Each part has its own ID namespace. A footnote may reuse a relation
  // number from the main document for a completely different picture.
  const relations=new Map<Document,Map<string,Relation>>()
  const used=new Map<string,string>()
  const relation=(node:Element,id:string)=>relations.get(node.ownerDocument)?.get(id)
  function image(node:Element){
    const id=attr(firstWordElement(node,'blip'),'embed')||attr(firstWordElement(node,'imagedata'),'id')
    const rel=id&&relation(node,id)
    const name=rel&&!rel.external&&imageName(rel.target)
    return name&&pictures.has(name)?name:undefined
  }
  function src(node:Element){
    const imageId=image(node)
    if(!imageId)throw Error('Word 内含外链图片或不支持的图形，请先转成内嵌位图')
    let name=used.get(imageId)
    if(!name){
      // Do not put a path, query or Markdown metacharacters in the draft.
      name='word-image-'+(used.size+1)+imageId.slice(imageId.lastIndexOf('.'))
      media.push(new File([new Uint8Array(entries[pictures.get(imageId)!])],name))
      used.set(imageId,name)
    }
    return name
  }
  function part(name:string){
    const doc=xml(name+'.xml')
    if(!doc)return
    const links=new Map<string,Relation>()
    for(const node of wordElements(xml('_rels/'+name+'.xml.rels'),'Relationship')){
      const id=attr(node,'Id')
      if(!id||links.has(id))throw Error('Word 文档的链接或配图编号无效或重复')
      links.set(id,{target:attr(node,'Target'),external:/^external$/i.test(attr(node,'TargetMode'))})
    }
    relations.set(doc,links)
    // Choice and Fallback are alternative representations of one item.
    // Prefer the first supported bitmap, then use only one text branch.
    for(const alt of wordElements(doc,'AlternateContent').reverse()){
      const options=Array.from(alt.children).filter(item=>/^(Choice|Fallback)$/.test(item.localName))
      const selected=options.find(item=>image(item))??options[0]
      if(!selected)throw Error('Word 文档内含无法识别的兼容内容')
      while(selected.firstChild)alt.before(selected.firstChild)
      alt.remove()
    }
    return doc
  }
  return {part,xml,src,relation}
}
