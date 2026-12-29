import {referenceKey} from './tablePipes'
import {blockLinks} from './htmlPictures'
import {linkDestination,markdownParser,referenceSpan} from './markdown'

type Range={from:number,to:number}

// An image linking to the very same local file is a preview affordance.
// Keep it in the editor, backups and notes. Only unwrap it in a detached
// publishing copy, never an attachment or a link with a visible caption.
export function unwrapLocalPictures(root:DocumentFragment){
  const originals=new Set<string>()
  for(const link of root.querySelectorAll('a[href^="/_linkgo/files/image/"]:not([download])')){
    const url=link.getAttribute('href')!
    if(!/^\/_linkgo\/files\/image\/[\w-]+(?:#.*)?$/.test(url)||link.childElementCount!==1||link.textContent?.trim())continue
    const child=link.firstElementChild!
    if(child.tagName!=='IMG'||child.getAttribute('src')!==url)continue
    originals.add(url)
    link.replaceWith(...link.childNodes)
  }
  return originals
}

// At this point image references have already been replaced by their
// upload markers. Remove only the outer link delimiters. The original
// spelling, title, code examples and all public URLs stay intact.
export function unwrapMarkedPictures(source:string,originals:Set<string>){
  if(!source||!originals.size)return source
  const tree=markdownParser.parse(source)
  const cuts:Range[]=[]
  const definitions=new Map<string,Range>()
  const label=(range:Range)=>source.slice(range.from+1,range.to-1)
  const address=(range:Range)=>source.slice(range.from,range.to).replace(/^<(.+)>$/,'$1').replace(/\\([!-/:-@[-\x60{-~])/g,'$1')
  tree.iterate({enter(node){
    if(node.name==='LinkReference'){
      const url=linkDestination(node.node)
      const ref=node.node.getChild('LinkLabel')
      if(ref&&url&&originals.has(address(url))){
        const key=referenceKey(label(ref))
        if(!definitions.has(key))definitions.set(key,referenceSpan(source,node))
      }
      return false
    }
    if(node.name==='HTMLBlock'){
      for(const {href,open,close} of blockLinks(source,node))if(close&&originals.has(href))cuts.push(open,close)
      return false
    }
  }})
  const consumed=new Set<Range>()
  tree.iterate({enter(node){
    if(node.name!=='Link')return
    const image=node.node.getChild('Image')
    if(!image)return
    const end=node.node.getChildren('LinkMark')[1]
    if(!end||source.slice(node.from+1,image.from).trim()||source.slice(image.to,end.from).trim())return
    const url=linkDestination(node.node)
    const ref=node.node.getChild('LinkLabel')
    const definition=!url&&ref&&definitions.get(referenceKey(label(ref),ref))
    if(definition)consumed.add(definition)
    else if(!url||!originals.has(address(url)))return
    cuts.push({from:node.from,to:node.from+1},{from:end.from,to:node.to})
    return false
  }})
  const parts:string[]=[]
  let cursor=0
  for(const {from,to} of cuts.concat([...consumed]).sort((a,b)=>a.from-b.from)){
    parts.push(source.slice(cursor,from))
    cursor=to
  }
  return parts.join('')+source.slice(cursor)
}
