import {fileLabel,filePath,type FileKind} from './articleFiles'
import {linkDestination,markdownParser} from './markdown'

export type Resource={
  from:number,to:number,markup:string,kind:FileKind,label:string,url:string,
  suffix:string,line:number,labelEnd:number,address?:{from:number,to:number}
}

const referenceKey=(text:string)=>text.trim().replace(/\s+/g,' ').toLowerCase()
const unescapeText=(text:string)=>text.replace(/\\([!-/:-@[-\x60{-~])/g,'$1')

// Use the editor's syntax tree so offsets exclude code, surrounding links,
// optional titles and any closing parentheses that belong to a URL.
export function articleResources(source:string,tree=markdownParser.parse(source)){
  const definitions=new Map<string,string>()
  tree.iterate({enter(node){
    if(node.name!=='LinkReference')return
    const ref=node.node.getChild('LinkLabel')
    const url=node.node.getChild('URL')
    if(ref&&url){
      const key=referenceKey(source.slice(ref.from+1,ref.to-1))
      if(!definitions.has(key))definitions.set(key,source.slice(url.from,url.to))
    }
    return false
  }})
  const items:Resource[]=[]
  let line=1,nextLine=source.indexOf("\n")
  tree.iterate({enter(node){
    const image=node.name==='Image'
    if(!image&&node.name!=='Link')return
    const [start,end]=node.node.getChildren('LinkMark')
    if(!start||!end)return
    const raw=source.slice(start.to,end.from)
    const reference=node.node.getChild('LinkLabel')
    const ref=reference&&source.slice(reference.from+1,reference.to-1)
    const address=linkDestination(node.node)
    const target=address?source.slice(address.from,address.to):definitions.get(referenceKey(ref||raw))
    if(!target)return
    const url=unescapeText(target.replace(/^<(.+)>$/,'$1'))
    const local=filePath(url)
    if(!image&&!local)return
    // Expand shorthand when renaming so the old reference still resolves.
    const suffix=address||ref?source.slice(end.to,node.to):'['+raw+']'
    while(nextLine>=0&&nextLine<node.from){
      line++
      nextLine=source.indexOf('\n',nextLine+1)
    }
    items.push({from:node.from,to:node.to,markup:source.slice(node.from,node.to),
      line,labelEnd:end.to-node.from,address:address?{from:address.from-node.from,to:address.to-node.from}:undefined,
      label:unescapeText(raw),url,kind:image?'image':local!.split('/')[3] as FileKind,suffix})
    if(!image&&node.node.getChild('Image'))return
    return false
  }})
  return items
}

export function renameResource(item:Resource,name:string){
  if(name===item.label)return item.markup
  return (item.kind==='image'&&item.markup.startsWith('!')?'!':'')+
    '['+fileLabel(name,item.kind)+']'+item.suffix
}

// Keep the existing caption, optional title and enclosing link. A replacement
// of a reference is local to this occurrence, not the shared definition.
export function replaceResource(item:Resource,url:string){
  const {markup,address,labelEnd}=item
  return address?markup.slice(0,address.from)+url+markup.slice(address.to):markup.slice(0,labelEnd)+'('+url+')'
}
