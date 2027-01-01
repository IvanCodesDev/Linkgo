import {fileLabel,fileMarkup,filePath,imageFile,markdownFileAddress,pictureInput,storeFile,type FileKind} from './articleFiles'
import {pictureMime} from './markdownMetadata'
import {readRemote} from './clipboardImages'
import {publicPicture} from './imageAccess'
import {imageBatchReader,importImages} from './importImages'
import {referenceKey,tableCoordinates} from './tablePipes'
import {linkDestination,markdownParser} from './markdown'
import {blockLinks,blockPictures,pictureTag} from './htmlPictures'

export type Resource={
  from:number,to:number,markup:string,kind:FileKind,label:string,url:string,image?:Resource,
  suffix:string,line:number,labelEnd:number,address?:{from:number,to:number},missing?:boolean,html?:boolean
}

export const unescapeText=(text:string)=>text.replace(/\\([!-/:-@[-\x60{-~])/g,'$1')
// Markdown preview decodes &amp; once. Match that request in the file
// manager and ZIP, without rebuilding signed query strings via URLSearchParams.
export const resourceAddress=(raw:string)=>/^https:\/\//i.test(raw)?markdownFileAddress(raw):unescapeText(raw)
const imageLabel=(raw:string)=>raw.replace(/\\([!-/:-@[-\x60{-~])|&#(91|93);/g,
  (_,escaped,n)=>escaped??String.fromCharCode(Number(n)))

// Use the editor's syntax tree so offsets exclude code, surrounding links,
// optional titles and any closing parentheses that belong to a URL.
export function articleResources(source:string,tree?:ReturnType<typeof markdownParser.parse>,options:{expandLinks?:boolean}={}){
  const table=tree?undefined:tableCoordinates(source,markdownParser)
  if(!table)return collectResources(source,tree??markdownParser.parse(source),options)
  const {original,text}=table
  function restore(item:Resource):Resource{
    const from=original(item.from),to=original(item.to)
    const relative=(offset:number)=>original(item.from+offset)-from
    const address=item.address&&{from:relative(item.address.from),to:relative(item.address.to)}
    const labelEnd=relative(item.labelEnd)
    const markup=source.slice(from,to)
    const suffix=item.suffix===item.markup.slice(item.labelEnd)?markup.slice(labelEnd):item.suffix
    return {...item,from,to,markup,labelEnd,address,suffix,...(item.image?{image:restore(item.image)}:{})}
  }
  return collectResources(text,markdownParser.parse(text),options).map(restore)
}

function collectResources(source:string,tree:ReturnType<typeof markdownParser.parse>,options:{expandLinks?:boolean}){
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
      const pictures=blockPictures(source,node)
      const wrappers=new Map<number,ReturnType<typeof blockLinks>[number]>()
      if(!options.expandLinks&&pictures.some(p=>p.url.startsWith('/_linkgo/files/image/'))){
        for(const link of blockLinks(source,node)){
          let i=link.open.to
          while(i<node.to&&/\s/.test(source[i]))i++
          if(link.href.startsWith('/_linkgo/files/image/'))wrappers.set(i,link)
        }
      }
      for(const {from,to,url,label,address} of pictures){
        const image:Resource={from,to,markup:source.slice(from,to),kind:'image',label,url,html:true,
          line:lineAt(from),labelEnd:0,suffix:'',address:{from:address.from-from,to:address.to-from}}
        const link=wrappers.get(from)
        if(link?.close&&link.href===url&&link.close.from>=to&&!source.slice(to,link.close.from).trim()){
          const start=link.open.from,end=link.close.to
          items.push({...image,image,from:start,to:end,markup:source.slice(start,end),
            address:{from:link.from-start,to:link.to-start}})
        }else items.push(image)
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
    const target=address?source.slice(address.from,address.to):definitions.get(referenceKey(ref||raw,node.node))
    if(!target)return
    const url=resourceAddress(target.replace(/^<(.+)>$/,'$1'))
    const local=filePath(url)
    if(!image&&!local)return
    // Expand shorthand when renaming so the old reference still resolves.
    const suffix=address||ref?source.slice(end.to,node.to):'['+raw+']'
    const item:Resource={from:node.from,to:node.to,markup:source.slice(node.from,node.to),
      line:lineAt(node.from),labelEnd:end.to-node.from,address:address?{from:address.from-node.from,to:address.to-node.from}:undefined,
      label:image?imageLabel(raw):unescapeText(raw),url,kind:image?'image':local!.split('/')[3] as FileKind,suffix}
    // Replacing an outer file link and its own thumbnail in the same
    // editor transaction would submit overlapping changes. Present one
    // image to the author. Export still needs both physical addresses.
    const outer=items.at(-1)
    if(!options.expandLinks&&image&&local&&outer?.kind==='image'&&outer.url===url&&
      outer.from===node.node.parent?.from&&node.node.parent?.name==='Link'&&
      !source.slice(outer.from+1,item.from).trim()&&!source.slice(item.to,outer.from+outer.labelEnd-1).trim())
      items[items.length-1]={...outer,label:item.label,image:item}
    else items.push(item)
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

export function renameResource(item:Resource,name:string):string{
  if(name===item.label)return item.markup
  if(item.image)return insideLink(item,item.image,renameResource(item.image,name))
  if(item.html)return pictureTag(item.url,name.replace(/[\r\n]/g,' ').trim())
  return (item.kind==='image'&&item.markup.startsWith('!')?'!':'')+
    '['+fileLabel(name,item.kind)+']'+item.suffix
}

function insideLink(item:Resource,image:Resource,markup:string,url?:string){
  const start=image.from-item.from,end=image.to-item.from
  const {address}=item
  if(url&&!address)return '['+markup+']('+url+')'
  let before=item.markup.slice(0,start),after=item.markup.slice(end)
  if(address&&url){
    if(address.to<=start)before=before.slice(0,address.from)+url+before.slice(address.to)
    else after=after.slice(0,address.from-end)+url+after.slice(address.to-end)
  }
  return before+markup+after
}

// Keep the existing caption, optional title and enclosing link. A replacement
// of a reference is local to this occurrence, not the shared definition.
export function replaceResource(item:Resource,url:string):string{
  if(item.image)return insideLink(item,item.image,replaceResource(item.image,url),url)
  if(item.html)return pictureTag(url,item.label)
  if(item.missing)return fileMarkup(item.label,url,'image')
  const {markup,address,labelEnd}=item
  return address?markup.slice(0,address.from)+url+markup.slice(address.to):markup.slice(0,labelEnd)+'('+url+')'
}

export function isRemotePicture(item:Pick<Resource,'url'|'kind'>){
  if(item.kind!=='image'||!/^https:\/\//i.test(item.url)||filePath(item.url))return false
  try{return publicPicture(new URL(item.url))}catch{return false}
}

export type PictureMatch={file:File,items:Resource[]}

// Only pair by an unambiguous filename, never by picker order. Repeated
// occurrences of one address may share a file. Different signed URLs may not.
export function matchOriginals(problems:Resource[],files:File[]){
  const fold=(name:string)=>name.normalize('NFC').toLowerCase()
  const byName=new Map<string,File|null>()
  for(const file of files){
    if(!file.size||!pictureInput(file))continue
    const key=fold(file.name)
    byName.set(key,byName.has(key)?null:file)
  }
  const matches=new Map<File,PictureMatch|null>()
  for(const item of problems){
    if(item.kind!=='image'||!item.missing&&!isRemotePicture(item))continue
    let name=''
    if(!item.missing){
      try{name=decodeURIComponent(new URL(item.url).pathname.split('/').pop()??'')}
      catch{continue}
    }
    if(!pictureMime(name))name=item.label.trim()
    if(!pictureMime(name)||/[/\\\u0000-\u001f]/.test(name))continue
    const file=byName.get(fold(name))
    if(!file)continue
    const group=matches.get(file)
    if(group===undefined)matches.set(file,{file,items:[item]})
    else if(group&&item.url&&group.items[0].url===item.url)group.items.push(item)
    else matches.set(file,null)
  }
  return [...matches.values()].filter((match):match is PictureMatch=>!!match)
}

export async function saveMatchedOriginals(matches:PictureMatch[],signal:AbortSignal,progress:(n:number,total:number)=>void){
  const changes:{from:number,to:number,insert:string}[]=[]
  let failed=0
  await importImages(matches,signal,async({items,file},inner)=>{
    try{
      const original=await imageFile(file)
      const bitmap=await createImageBitmap(original,{resizeWidth:1,resizeHeight:1})
      bitmap.close()
      const path=await storeFile(original,inner)
      for(const item of items)changes.push({from:item.from,to:item.to,insert:replaceResource(item,path)})
    }catch(error){
      inner.throwIfAborted()
      if(error instanceof DOMException&&error.name==='QuotaExceededError')throw error
      failed+=items.length
    }
  },progress)
  return {changes:changes.sort((a,b)=>a.from-b.from),failed}
}

// Retry only linked images. The editor applies these edits in one undo step,
// leaving failed originals and any surrounding links or captions untouched.
export async function saveLinkedPictures(items:Resource[],signal:AbortSignal,
  progress:(done:number,total:number)=>void,read=readRemote,save=storeFile){
  const pictures=items.filter(isRemotePicture)
  const paths=new Map<string,string>()
  const fetchPicture=imageBatchReader(read)
  await importImages([...new Set(pictures.map(item=>item.url))],signal,async(url,inner)=>{
    const file=await fetchPicture(url,inner).catch(()=>{inner.throwIfAborted();return undefined})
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
