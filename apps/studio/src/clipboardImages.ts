import {embeddedPicture} from './embeddedPicture'
import {inlinePicture,pictureBytes} from './markdownMetadata'
import {incomingFile,pictureInput,storeFile} from './articleFiles'
import {clipboardImageFields,clipboardImageSource,clipboardTemplate,missingPicture,pastedMarkdown} from './markdown'
import {imageBatchReader,importImages} from './importImages'
import {ImageDenied,isDingTalkImage} from '../scripts/clipboardCdn.mjs'
import {ImageHostNeeded,privateImageUrl} from './imageAccess'
import {tencentImage} from './tencentClipboard'

// Desktop clipboard files often share "image.png". Reserve unambiguous
// matches first, then pair the remaining files in clipboard order only
// when the clipboard contains a complete set of images.
export function matchClipboardImages(urls:string[],files:File[],pairTemporary=false,keepMirrors=false){
  const matches=new Map<number,File>()
  if(!files.length)return matches
  const names=new Map<string,number[]>()
  urls.forEach((url,index)=>{
    if(/^data:/i.test(url))return
    const raw=/^attachment:[^:]+:(.+)$/i.exec(url)?.[1]??url.replace(/^cid:([^@]+)(?:@.*)?$/i,'$1').split(/[?#]/)[0].split(/[\\/]/).at(-1)
    if(!raw)return
    let name=raw
    try{name=decodeURIComponent(raw)}catch{ /* Literal percent in a filename. */ }
    if(!names.has(name))names.set(name,[])
    names.get(name)!.push(index)
  })
  const byName=new Map<string,File[]>()
  for(const file of files){
    if(!byName.has(file.name))byName.set(file.name,[])
    byName.get(file.name)!.push(file)
  }
  // Keep exact spelling authoritative. macOS can supply decomposed file
  // names and Windows clipboard paths can change case. Only fold a name
  // when there is one remaining spelling on each side.
  const fold=(name:string)=>name.normalize('NFC').toLowerCase()
  function aliases(keys:Iterable<string>,reserved:Map<string,unknown>){
    const index=new Map<string,string|null>()
    for(const key of keys){
      if(reserved.has(key))continue
      const alias=fold(key)
      index.set(alias,index.has(alias)?null:key)
    }
    return index
  }
  const fileAliases=aliases(byName.keys(),names)
  const sourceAliases=aliases(names.keys(),byName)
  const used=new Set<File>()
  const reservedFiles=new Set<File>()
  for(const [name,indices] of names){
    const alias=fold(name)
    const alternate=sourceAliases.get(alias)===name&&fileAliases.get(alias)
    const group=byName.get(name)||(alternate?byName.get(alternate):undefined)
    if(!group)continue
    for(const file of group)reservedFiles.add(file)
    if(group.length===indices.length)indices.forEach((index,i)=>matches.set(index,group[i]))
    else{
      // A clipboard may contain one file per distinct original rather
      // than one per occurrence. Match within the filename group only,
      // and require a complete mapping before reusing any of the files.
      if(files.length===urls.length)continue
      const distinct=new Set(indices.map(index=>urls[index]))
      if(distinct.size!==group.length)continue
      const originals=new Map(Array.from(distinct,(url,i)=>[url,group[i]]))
      for(const i of indices)matches.set(i,originals.get(urls[i])!)
    }
    for(const file of group)used.add(file)
  }
  const complete=urls.length===files.length||urls.filter(url=>!embedded.test(url)).length===files.length
  if(complete||pairTemporary){
    // Some applications supply only a subset of the article's files.
    // Reserve named originals (including remote ones) before assigning
    // anonymous screenshots to the remaining file/blob/CID positions.
    const unused=files.filter(file=>!used.has(file))
    if(!complete&&unused.some(file=>reservedFiles.has(file)))return matches
    // A data URI already contains the original. If the clipboard also
    // mirrors *every* image as a file, consume its place in the order but
    // never substitute a different file for those bytes.
    const mirrored=urls.length===files.length
    const slots=urls.flatMap((url,i)=>!matches.has(i)&&(mirrored||!embedded.test(url)&&(complete||temporary.test(url)))?[i]:[])
    if(slots.length===unused.length)slots.forEach((index,i)=>matches.set(index,unused[i]))
    else if(unused.length&&slots.every(i=>urls[i])){
      const unique=new Set(slots.map(i=>urls[i]))
      if(unique.size===unused.length){
        const filesByUrl=new Map(Array.from(unique,(url,i)=>[url,unused[i]]))
        for(const index of slots)matches.set(index,filesByUrl.get(urls[index])!)
      }
    }
  }
  if(!keepMirrors)for(const index of matches.keys())if(embedded.test(urls[index]))matches.delete(index)
  return matches
}

const temporary=/^(file:|blob:|cid:|data:image\/|$)/i
const embedded=/^data:image\//i

// Match a caption only to a private resource actually used as a picture.
// Keep ordinary links even if a different page has a signed query.
export function privatePictureKey(value:string,base?:string){
  if(!value||value.startsWith('#'))return ''
  if(/^file:/i.test(value))return 'file:'+clipboardPath(value.slice(5))
  if(temporary.test(value)||/^attachment:/i.test(value))return value.split('#',1)[0]
  if(!base&&!/^(?:[a-z][\w+.-]*:|\/\/)/i.test(value)){
    const path=clipboardPath(value)
    return path?'local:'+path:''
  }
  if(!value.includes('?')&&!value.includes('@'))return ''
  try{
    const url=new URL(value.startsWith('//')?'https:'+value:value,base)
    if(!/^https?:$/.test(url.protocol)||!privateImageUrl(url))return ''
    url.hash=''
    return url.href
  }catch{return ''}
}
// A copied formula can have a bitmap preview as well as MathML. If its
// preview is replaced with editable math, reserve its original clipboard
// slot before pairing anonymous files with the remaining article pictures.
export function clipboardPictureFiles(root:DocumentFragment,files:File[],allImages=false){
  const unchanged=()=>files
  if(!files.length||!allImages&&!root.querySelector('math,.katex,mjx-container,.MathJax,[data-tex],[data-latex],[data-formula]'))return unchanged
  const before=Array.from(root.querySelectorAll('img'))
  const previews=allImages?before:before.filter(img=>img.closest('math,.katex,mjx-container,.MathJax,[data-tex],[data-latex],[data-formula]'))
  if(!previews.length)return unchanged
  const pictures=files.filter(pictureInput)
  if(!pictures.length)return unchanged
  const urls=before.map(img=>clipboardImageSource(img)||'')
  const previewSet=new Set(previews)
  return ()=>{
    if(previews.every(img=>root.contains(img)))return files
    const matches=matchClipboardImages(urls,pictures,false,true)
    const removed=new Set<File>(),retained=new Set<File>()
    for(const [index,file] of matches){
      const img=before[index]
      if(root.contains(img))retained.add(file)
      else if(previewSet.has(img))removed.add(file)
    }
    // Never reassign an anonymous, unpaired file from a hidden block
    // to the only visible slot left in an incomplete clipboard.
    return files.filter(file=>retained.has(file)||!removed.has(file)&&(!allImages||!pictureInput(file)))
  }
}

// Normalize each segment separately. A literal @ or + and its encoded
// spelling identify one file, but %2F inside a name is never a new folder.
export function clipboardPath(value:string){
  const path=value.split(/[?#]/,1)[0].replace(/\\/g,'/').replace(/^(?:\.\/)+/,'')
  return path.split('/').map(part=>{
    try{part=decodeURIComponent(part)}catch{/* Literal percent in a filename. */}
    return encodeURIComponent(part.normalize('NFC').replace(/[\ud800-\udfff]/gu,'\ufffd'))
  }).join('/')
}

export function temporaryImageLink(href:string,candidates:string[],base?:string){
  if(temporary.test(href))return true
  if(!base&&!/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(href)){
    const key=clipboardPath(href)
    if(key&&candidates.some(src=>clipboardPath(src)===key))return true
  }
  const key=privatePictureKey(href,base)
  return !!key&&candidates.some(src=>src.split('#',1)[0]===key)
}

async function embeddedFile(src:string,signal:AbortSignal){
  signal.throwIfAborted()
  try{
    // Use the same byte checks as Markdown, HTML and ZIP imports. Never
    // retry invalid raster data as a URL or save an error page as an image.
    if(inlinePicture.test(src)&&/;base64,/i.test(src.slice(0,580))){
      // A valid picture can exceed the raw URL budget through line breaks
      // or percent escapes. embeddedPicture checks size before decoding.
      const {bytes,type,suffix}=embeddedPicture(src)
      return new File([bytes],'image.'+suffix,{type})
    }
    // Preserve browser decoding for non-Base64 input and SVG.
    if(src.length>pictureBytes*4/3+1024)return
    const blob=await (await fetch(src,{signal})).blob()
    if(blob.size&&blob.size<=pictureBytes&&blob.type.startsWith('image/'))
      return new File([blob],'image',{type:blob.type})
  }catch{signal.throwIfAborted()}
}

export type RemoteImages=Map<HTMLImageElement,string[]>
// Capture clipboard files and markup synchronously. The DataTransfer is no
// longer readable after the paste handler returns.
export function clipboardImages(html:string|HTMLTemplateElement,files:File[],base?:string,remote?:RemoteImages,serialize?:()=>string){
  const fragment=clipboardTemplate(html)
  const resources:Array<{image:HTMLImageElement,url:string}>=[]
  for(const image of fragment.content.querySelectorAll('img')){
    if(image.closest('pre,code'))continue
    const formula=image.closest('[data-formula],[data-latex],[data-tex],.katex,mjx-container,.MathJax,math')
    if(formula&&(['data-formula','data-latex','data-tex'].some(attr=>formula.getAttribute(attr)?.trim())||
      formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim()))continue
    const url=clipboardImageSource(image)
    if(!temporary.test(url)&&!remote?.has(image))continue
    // An image-only link to its own expiring original is redundant after
    // import. Keep actual article links and links around groups of images.
    const link=image.closest('a[href]')
    if(link){
      const href=link.getAttribute('href')!.trim()
      if(temporary.test(href)||!link.textContent?.trim()&&link.querySelectorAll('img').length===1&&
        temporaryImageLink(href,remote?.get(image)??[url],base))link.removeAttribute('href')
    }
    resources.push({image,url})
  }
  if(!resources.length)return
  const pictures=files.filter(pictureInput)
  const matched=matchClipboardImages(resources.map(item=>item.url),pictures,true)
  const byNode=new Map(Array.from(matched,([index,file])=>[resources[index].image,file]))
  return async(signal:AbortSignal,progress:(done:number,total:number)=>void,save=storeFile,download=readRemote,
    askAccess?:(hosts:string[],signal:AbortSignal)=>Promise<string[]>)=>{
    const saved=new Map<File|string,Promise<string|undefined>>()
    const fetchPicture=imageBatchReader(download)
    const blocked=new Map<string,string>()
    const denied=new Map<string,string>()
    const deniedProviders=new Set<string>()
    const paths=new Map<HTMLImageElement,string>()
    let missing=0,linked=0,unloadedYuque=0,deniedCount=0
    function cache(key:File|string,bytes:()=>Promise<File|undefined>,inner:AbortSignal){
      let local=saved.get(key)
      if(!local){
        local=bytes().then(file=>{
          inner.throwIfAborted()
          if(file?.size)return save(file,inner)
        })
        saved.set(key,local)
      }
      return local
    }
    async function resolve({image,url}:typeof resources[number],inner:AbortSignal){
      const file=byNode.get(image)
      let path=file?await cache(file,()=>incomingFile(file).catch(()=>undefined),inner):undefined
      const candidates=remote?.get(image)??[url]
      for(const src of candidates){
        if(path)break
        if(embedded.test(src))path=await cache(src,()=>embeddedFile(src,inner),inner)
        else if(remote&&/^https:\/\//i.test(src)){
          path=await cache(src,()=>fetchPicture(src,inner).catch(error=>{
            inner.throwIfAborted()
            if(error instanceof ImageHostNeeded)blocked.set(src,error.host)
            if(error instanceof ImageDenied)denied.set(src,error.provider)
            return undefined
          }),inner)
        }
      }
      inner.throwIfAborted()
      if(path)paths.set(image,path)
    }
    await importImages(resources,signal,resolve,progress)
    // A successful alternative needs no extra permission. Keep private
    // links only in this paste until the user chooses whether to retry.
    if(askAccess&&blocked.size){
      const hosts=new Set<string>()
      const pending=resources.filter(({image})=>!paths.has(image))
      for(const {image} of pending)for(const src of remote?.get(image)??[]){
        const host=blocked.get(src)
        if(host)hosts.add(host)
      }
      const granted=new Set(hosts.size?await askAccess([...hosts].sort(),signal):[])
      if(granted.size){
        const retry=new Set<string>()
        for(const [src,host] of blocked)if(granted.has(host)){
          saved.delete(src)
          retry.add(src)
        }
        await importImages(pending.filter(({image})=>remote?.get(image)?.some(src=>retry.has(src))),signal,resolve,progress)
      }
    }
    signal.throwIfAborted()
    for(const {image,url} of resources){
      const file=byNode.get(image)
      let path=paths.get(image)
      if(!path&&remote){
        const candidates=remote.get(image)??[url]
        const refused=candidates.find(src=>denied.has(src))
        if(refused){
          deniedProviders.add(denied.get(refused)!)
          deniedCount++
        }
        // A document-only resource can appear to work for the author but
        // cannot be relied on by readers or other publishing platforms.
        path=candidates.find(src=>{
          if(!/^https?:\/\//i.test(src))return false
          const url=new URL(src)
          return !privateImageUrl(url)&&!isDingTalkImage(url)&&!tencentImage(url)
        })
        if(path)linked++
      }
      if(path){
        for(const name of clipboardImageFields)image.removeAttribute(name)
        image.removeAttribute('srcset')
        image.setAttribute('src',path)
        if(!image.alt&&file)image.alt=file.name
      }else{
        missing++
        if(!url&&!file&&image.closest('ne-card[data-card-name="image"]'))unloadedYuque++
        image.replaceWith(missingPicture(image.alt))
      }
    }
    const deniedProvider=deniedProviders.size===1?[...deniedProviders][0]:'图床'
    return {source:serialize?serialize():pastedMarkdown(fragment,base,undefined,!!remote),missing,linked,unloadedYuque,deniedCount,deniedProvider}
  }
}

export async function readRemote(address:string,signal:AbortSignal){
  const {fetchSourceImage}=await import('./sourceArticle')
  const blob=await fetchSourceImage(address,signal,true)
  const bitmap=await createImageBitmap(blob)
  bitmap.close()
  signal.throwIfAborted()
  return new File([blob],'文章配图',{type:blob.type})
}
