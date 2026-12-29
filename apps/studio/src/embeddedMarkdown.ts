import {assetFragment,markdownFileAddress} from './articleFiles'
import {embeddedPicture} from './embeddedPicture'
import {blockLinks} from './htmlPictures'
import {linkDestination,markdownParser,sourcePictures} from './markdown'

type Range={from:number,to:number}

// Shorten data URLs before the renderer expands shared references.
// An embedded original has no directory entry. Give it a private,
// per-import address that cannot satisfy an unrelated missing filename.
export function embeddedMarkdown(source:string,register:(address:string,file:File)=>void){
  if(!/data:/i.test(source))return source
  const tree=markdownParser.parse(source)
  const {pictures,definitions}=sourcePictures(source,tree)
  const originals=new Map<string,string>()
  const edits=new Map<number,{to:number,insert:string}>()
  function visit({from,to}:Range,picture:boolean,literal?:string){
    if(edits.has(from))return
    const url=literal??markdownFileAddress(source.slice(from,to))
    if(!/^data:/i.test(url))return
    const raw=url.split('#',1)[0]
    let path=originals.get(raw)
    if(!path){
      if(!picture)return
      const {bytes,type,suffix}=embeddedPicture(raw)
      path='linkgoembedded'+crypto.randomUUID().replaceAll('-','')+'.'+suffix
      register(path,new File([bytes],'embedded-'+originals.size+'.'+suffix,{type}))
      originals.set(raw,path)
    }
    edits.set(from,{to,insert:path+assetFragment(url)})
  }
  for(const picture of pictures){
    const address=picture.reference?definitions.get(picture.reference)?.address:picture.address
    if(address)visit(address,true)
  }
  if(!edits.size)return source
  // Only relink an anchor when the very same original is visible in the
  // article. Do not import an arbitrary data link, an example or a comment.
  tree.iterate({enter(node){
    if(node.name==='HTMLBlock'){
      for(const link of blockLinks(source,node))visit(link,false,link.href)
      return false
    }
    if(node.name!=='Link'&&node.name!=='LinkReference')return
    const url=linkDestination(node.node)
    if(url)visit(url,false)
  }})
  const parts:string[]=[]
  let start=0
  for(const [from,{to,insert}] of [...edits].sort(([a],[b])=>a-b)){
    parts.push(source.slice(start,from),insert)
    start=to
  }
  parts.push(source.slice(start))
  return parts.join('')
}
