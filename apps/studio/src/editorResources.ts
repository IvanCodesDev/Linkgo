import {fileLabel,fileMarkup,filePath,storeFile,type FileKind} from './articleFiles'
import {readRemote} from './clipboardImages'
import {importImages} from './importImages'
import {linkDestination,markdownParser} from './markdown'
import {blockPictures,pictureTag} from './htmlPictures'

export type Resource={
  from:number,to:number,markup:string,kind:FileKind,label:string,url:string,
  suffix:string,line:number,labelEnd:number,address?:{from:number,to:number},missing?:boolean,html?:boolean
}

const referenceKey=(text:string)=>text.trim().replace(/\s+/g,' ').toLowerCase()
export const unescapeText=(text:string)=>text.replace(/\\([!-/:-@[-\x60{-~])/g,'$1')
const imageLabel=(raw:string)=>raw.replace(/\\([!-/:-@[-\x60{-~])|&#(91|93);/g,
  (_,escaped,n)=>escaped??String.fromCharCode(Number(n)))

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
  function lineAt(from:number){
    while(nextLine>=0&&nextLine<from){
      line++
      nextLine=source.indexOf('\n',nextLine+1)
    }
    return line
  }
  tree.iterate({enter(node){
    if(node.name==='HTMLBlock'){
      for(const {from,to,url,label,address} of blockPictures(source,node)){
        items.push({from,to,markup:source.slice(from,to),kind:'image',label,url,html:true,
          line:lineAt(from),labelEnd:0,suffix:'',address:{from:address.from-from,to:address.to-from}})
      }
      return false
    }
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
    items.push({from:node.from,to:node.to,markup:source.slice(node.from,node.to),
      line:lineAt(node.from),labelEnd:end.to-node.from,address:address?{from:address.from-node.from,to:address.to-node.from}:undefined,
      label:image?imageLabel(raw):unescapeText(raw),url,kind:image?'image':local!.split('/')[3] as FileKind,suffix})
    if(!image&&node.node.getChild('Image'))return
    return false
  }})
  if(source.includes('图片未导入')){
    let line=1,start=0
    for(const match of source.matchAll(/〔(?:Notion )?图片未导入(?:：([^\n〕]*))?〕/g)){
      const from=match.index,to=from+match[0].length
      let node=tree.resolveInner(from,1)
      while(node.parent&&!/^(?:InlineCode|FencedCode|CodeBlock|LinkReference|URL|Image|HTMLBlock|HTMLTag|HTMLCommentBlock)$/.test(node.name))node=node.parent
      if(node.parent&&node.name!=='HTMLBlock')continue
      for(;start<from;start++)if(source[start]==='\n')line++
      const html=node.name==='HTMLBlock'
      const raw=match[1]||''
      // Verified rich pastes can use numeric references to keep punctuation
      // literal. Decode once so a replacement recovers the original alt.
      const label=html?raw.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&'):
        raw.replace(/\\([!-/:-@[-\x60{-~])|&#(\d{1,3});/g,(token,escaped,n)=>
          escaped??(Number(n)>=33&&Number(n)<=126?String.fromCharCode(Number(n)):token))
      items.push({from,to,line,markup:match[0],label,kind:'image',url:'',suffix:'',labelEnd:0,missing:true,html})
    }
    items.sort((a,b)=>a.from-b.from)
  }
  return items
}

export function renameResource(item:Resource,name:string){
  if(name===item.label)return item.markup
  if(item.html)return pictureTag(item.url,name.replace(/[\r\n]/g,' ').trim())
  return (item.kind==='image'&&item.markup.startsWith('!')?'!':'')+
    '['+fileLabel(name,item.kind)+']'+item.suffix
}

// Keep the existing caption, optional title and enclosing link. A replacement
// of a reference is local to this occurrence, not the shared definition.
export function replaceResource(item:Resource,url:string){
  if(item.html)return pictureTag(url,item.label)
  if(item.missing)return fileMarkup(item.label,url,'image')
  const {markup,address,labelEnd}=item
  return address?markup.slice(0,address.from)+url+markup.slice(address.to):markup.slice(0,labelEnd)+'('+url+')'
}

export function isRemotePicture(item:Resource){
  if(item.kind!=='image'||!/^https:\/\//i.test(item.url)||filePath(item.url))return false
  try{
    const url=new URL(item.url)
    return !url.port&&!url.username&&!url.password&&url.hostname.includes('.')&&
      !/^(?:\d+\.|.*\.(?:local|localhost|internal)$)/i.test(url.hostname)
  }catch{return false}
}

// Retry only linked images. The editor applies these edits in one undo step,
// leaving failed originals and any surrounding links or captions untouched.
export async function saveLinkedPictures(items:Resource[],signal:AbortSignal,
  progress:(done:number,total:number)=>void,read=readRemote,save=storeFile){
  const pictures=items.filter(isRemotePicture)
  const paths=new Map<string,string>()
  await importImages([...new Set(pictures.map(item=>item.url))],signal,async(url,inner)=>{
    const file=await read(url,inner).catch(()=>{inner.throwIfAborted();return undefined})
    inner.throwIfAborted()
    if(file?.size)paths.set(url,await save(file,inner))
  },progress)
  signal.throwIfAborted()
  const changes=pictures.flatMap(item=>{
    const path=paths.get(item.url)
    return path?[{from:item.from,to:item.to,insert:replaceResource(item,path)}]:[]
  })
  return {changes,failed:pictures.length-changes.length}
}
