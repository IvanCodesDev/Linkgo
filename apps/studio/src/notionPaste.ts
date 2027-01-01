import {ImageBackoff,readImageResponse} from '../../extension/imageMetadata.mjs'
import {matchClipboardImages,clipboardPictureFiles} from './clipboardImages'
import {privateImageUrl} from './imageAccess'
import {removeHiddenContent,hiddenCandidates} from './visibleContent'
import {clipboardSelection} from './clipboardSelection'
import {normalizeClipboardMath} from './clipboardMath'
import {desktopImageUrl} from '../../extension/notionAttachment.mjs'
import {readNotionImage} from './extensionClient'
import {incomingFile,pictureInput,storeFile} from './articleFiles'
import {clipboardImageFields,pastedMarkdown,renderMarkdown} from './markdown'
import {notionClipboardBlocks} from './notionBlocks'
import {imageBatchReader,importImages} from './importImages'

const notionSite = /(^|\.)notion\.(so|site|com)$/i
const formulaAttributes=['data-tex','data-latex','data-formula']
const formulaSource=formulaAttributes.map(name=>'['+name+']').join(',')
const marker = /<!--\s*notionvc:|class=["'][^"']*\bnotion-|data-notion-/i
const mediaMarker = /(?:\b(?:src|data-src|data-original)=["']|!\[[^\]\n]*\]\(<?)(?:attachment:|\/(?:image|signed)\/attachment%3a|(?:https?:\/\/|\/)[^\s"'<>]*(?:notion\.(?:so|site)\/|notion-static\.com|prod-files-secure|\/image\/attachment%3a))/i

function urlOf(value:string, base:string){
  try {return new URL(value,base)} catch {return undefined}
}

// A temporary download link can outlive its preview in a saved draft.
// Keep ordinary public image URLs as a fallback, never signed credentials.
function temporaryImage(value:string,base:string){
  const url=urlOf(value,base)
  if(!url||!/^https?:$/.test(url.protocol))return false
  return privateImageUrl(url)
}

// The lightbox preview and the article linked from a picture are
// different destinations. Never keep temporary URLs in a saved article.
export function cleanNotionPictureLink(image:HTMLImageElement,base:string,src:string){
  const link=image.closest('a[href]')
  if(!link)return
  const href=link.getAttribute('href')!.trim()
  const target=urlOf(href,base)
  if(!target||!href||!/^https?:$/.test(target.protocol)||temporaryImage(href,base)||
    !link.textContent?.trim()&&link.querySelectorAll('img').length===1&&src&&
    target.href.split('#',1)[0]===urlOf(src,base)?.href.split('#',1)[0])link.removeAttribute('href')
}

// A web selection can begin in the middle of a numbered list. Capture
// the non-editable gutter before hidden decorations and wrappers disappear.
// A child list owns its own ordinal, even when its parent has no editable text.
function notionListMarkers(root:DocumentFragment){
  const groups='.notion-bulleted_list-block,.notion-numbered_list-block,.notion-bulleted-list-block,.notion-numbered-list-block'
  for(const block of root.querySelectorAll(groups)){
    if(block.closest('pre,code')||block.matches('li,ul,ol'))continue
    const label=block.querySelector('[contenteditable=true]')
    if(!label||label.closest(groups)!==block)continue
    const ordered=block.matches('.notion-numbered_list-block,.notion-numbered-list-block')
    for(let node:Element|null=label;node&&node!==block;node=node.parentElement){
      const gutter=node.previousElementSibling
      if(!gutter)continue
      if(!gutter.matches('[contenteditable=false],[aria-hidden=true],[role=presentation],.notion-list-number')||
        gutter.matches('p,h1,h2,h3,h4,h5,h6,pre,code,a,[data-block-id]')||
        gutter.querySelector('[contenteditable=true],[data-block-id],img,a,code'))break
      const text=gutter.textContent.trim()
      const number=/^(\d{1,9})[.)]$/.exec(text)?.[1]
      if(ordered&&number)block.setAttribute('start',number)
      if(ordered?number:/^[•◦▪]$/.test(text))gutter.remove()
      break
    }
  }
}

export function normalizeHtml(root:DocumentFragment){
  function retag(node:Element,tag:string){
    const result=document.createElement(tag)
    result.append(...node.childNodes)
    node.replaceWith(result)
    return result
  }
  notionListMarkers(root)
  for(const node of root.querySelectorAll('[aria-hidden=true],.notion-block-handle'))node.remove()
  for(const button of root.querySelectorAll('button')){
    if(button.matches('[role=checkbox][aria-checked]')&&button.closest('.notion-to_do-block,.notion-to-do-block')){
      const mark=document.createElement('span')
      mark.setAttribute('role','checkbox')
      mark.setAttribute('aria-checked',button.getAttribute('aria-checked')!)
      button.replaceWith(mark)
      continue
    }
    if(!button.matches(formulaSource)&&!button.querySelector(formulaSource+',math')){button.remove();continue}
    const span=retag(button,'span')
    for(const name of formulaAttributes)if(button.hasAttribute(name))span.setAttribute(name,button.getAttribute(name)!)
    if(button.matches('.notion-equation-block,.katex-display'))span.classList.add('katex-display')
  }
  for(const block of root.querySelectorAll('.notion-equation-block'))block.classList.add('katex-display')
  // Notion uses inline divs around styled runs. Preserve that distinction
  // before sanitizing CSS, otherwise Turndown inserts two paragraph breaks.
  for(const div of root.querySelectorAll<HTMLElement>('div')){
    if(div.closest('pre,code,.notion-code-block')||div.hasAttribute('data-block-id')||
      div.matches(formulaSource+',.katex-display'))continue
    if(!/^inline(?:-block|-flex)?$/.test(div.style.display)&&
      !(div.closest('[contenteditable=true]')&&div.querySelector('code')&&!div.matches('[contenteditable=true]')))continue
    if(div.querySelector('p,table,pre,ul,ol,h1,h2,h3,h4,h5,h6,[data-block-id]'))continue
    const span=retag(div,'span')
    span.style.cssText=div.style.cssText
  }
  for(const span of root.querySelectorAll<HTMLElement>('span[style],mark[class]')){
    const style=span.style
    const tone=[...span.classList].map(cls=>/^highlight[-_](gray|brown|orange|yellow|green|blue|purple|pink|red)([-_]background)?$/.exec(cls)).find(Boolean)
    if(tone && span.tagName==='MARK')span.className='notion-tone-'+tone[1]+(tone[2]?'_background':'')
    const tags:string[]=[]
    if(style.fontWeight==='bold'||Number(style.fontWeight)>=600)tags.push('strong')
    if(style.fontStyle==='italic')tags.push('em')
    if(style.textDecoration.includes('line-through'))tags.push('del')
    if(style.textDecoration.includes('underline'))tags.push('u')
    if(span.tagName!=='MARK' && style.backgroundColor && !['transparent','rgba(0, 0, 0, 0)'].includes(style.backgroundColor))tags.push('mark')
    for(const tag of tags){
      const inner=document.createElement(tag)
      inner.append(...span.childNodes)
      span.append(inner)
    }
  }
  for(const block of Array.from(root.querySelectorAll('[class*="notion-"][class*="-block"]')).reverse()){
    const type=[...block.classList].map(c=>/^notion-([\w-]+)-block$/.exec(c)?.[1]).find(Boolean)
    // The web editor can repeat a block's ID on an empty child container.
    // Retagging it would invent a nested list or quote which Markdown drops.
    const id=block.getAttribute('data-block-id')
    if(id&&block.localName==='div'&&!block.childElementCount&&!block.textContent.replace(/[\s\u200b\ufeff]/g,'')&&
      !block.matches('[role=checkbox],[data-tex],[data-latex],[data-formula]')&&
      block.parentElement?.closest('[data-block-id]')?.getAttribute('data-block-id')===id){
      block.remove()
      continue
    }
    const heading=({header:1,'sub-header':2,sub_header:2,'sub-sub-header':3,sub_sub_header:3} as Record<string,number>)[type||'']
    if(heading && !block.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]')){
      const text=block.querySelector('[contenteditable=true]')||block
      retag(text,'h'+heading)
    }else if(type==='code'&&!block.querySelector('pre')){
      const text=block.querySelector('[contenteditable=true],code')||block
      for(const br of text.querySelectorAll('br'))br.replaceWith('\n')
      for(const line of text.querySelectorAll('div + div'))line.prepend('\n')
      const pre=document.createElement('pre'), code=document.createElement('code')
      code.textContent=text.textContent
      pre.append(code)
      block.replaceWith(pre)
    }else if((type==='quote'||type==='callout')&&!block.querySelector('blockquote')){
      retag(block,'blockquote')
    }else if(['bulleted_list','bulleted-list','numbered_list','numbered-list','to_do','to-do'].includes(type||'') && !block.matches('li,ol,ul')){
      const list=document.createElement(type?.startsWith('numbered')?'ol':'ul')
      const start=block.getAttribute('start')
      if(list.localName==='ol'&&start&&/^\d{1,9}$/.test(start))list.setAttribute('start',start)
      const li=retag(block,'li')
      li.replaceWith(list)
      list.append(li)
    }
  }
  for(const checkbox of root.querySelectorAll('.checkbox-on,.checkbox-off,[role=checkbox]')){
    if(checkbox.closest('pre,code'))continue
    checkbox.setAttribute('role','checkbox')
    if(!checkbox.hasAttribute('aria-checked'))checkbox.setAttribute('aria-checked',String(checkbox.classList.contains('checkbox-on')))
  }
  for(const list of root.querySelectorAll('ol,ul')){
    const prev=list.previousElementSibling
    let between=list.previousSibling
    while(between?.nodeType===Node.TEXT_NODE && !between.textContent?.trim())between=between.previousSibling
    if(prev && between===prev && prev.tagName===list.tagName && (!list.hasAttribute('start') || Number(list.getAttribute('start'))===Number(prev.getAttribute('start')||1)+prev.children.length)){
      prev.append(...list.children)
      list.remove()
    }
  }
  for(const s of root.querySelectorAll('s,strike'))retag(s,'del')
  for(const aside of root.querySelectorAll('aside'))retag(aside,'blockquote')
}

export async function readImage(url:string,id:string,spaceId:string,signal:AbortSignal){
  function deadline(ms:number){
    const timeout=AbortSignal.timeout(ms)
    return AbortSignal.any?AbortSignal.any([signal,timeout]):timeout
  }
  signal.throwIfAborted()
  const desktop=url.startsWith('attachment:') && id && spaceId && globalThis.location?.protocol!=='chrome-extension:'
  if(desktop||/^(https:\/\/|data:image\/|blob:)/i.test(url)){
    try{
      const pending=deadline(desktop?20000:6500)
      const response=desktop?
        await fetch('/_linkgo/notion-image',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({address:url,blockId:id,spaceId}),signal:pending}):
        await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:pending})
      return await readImageResponse(response,{signal:pending,localReader:!!desktop,rasterOnly:false})
    }catch(error){
      // An open source tab may have access to a private file. A cooldown
      // must apply to all representations of the same image.
      if(error instanceof ImageBackoff)throw error
    }
  }
  signal.throwIfAborted()
  const data=await readNotionImage(url,id,spaceId,signal)
  return readImageResponse(await fetch(data,{signal}),{signal,localReader:true,rasterOnly:false})
}

export function notionPaste(data:DataTransfer){
  const html=data.getData('text/html'), plain=data.getData('text/plain')
  const type=Array.from(data.types).find(t=>/^(?:web )?text\/_notion-blocks-v\d+-/.test(t))
  const uri=data.getData('text/uri-list').split(/\r?\n/).find(line=>/^https?:/.test(line))
  if(!type && !marker.test(html) && !mediaMarker.test(html||plain) && !notionSite.test(urlOf(uri||'','https://invalid.local')?.hostname||''))return
  const fragment=clipboardSelection(html)
  const origin=fragment.content.querySelector('base[href]')?.getAttribute('href') || uri || 'https://www.notion.so/'
  let pageSpace=''
  const pageType=Array.from(data.types).find(t=>/^(?:web )?text\/_notion-page-source-/.test(t))
  if(pageType){
    try{pageSpace=JSON.parse(data.getData(pageType)).spaceId||''}catch{ /* Optional clipboard metadata. */ }
  }
  let pictures=Array.from(data.files).filter(pictureInput)
  let hidden=false
  if(fragment.content.querySelector(hiddenCandidates)){
    const keep=clipboardPictureFiles(fragment.content,pictures,true)
    hidden=removeHiddenContent(fragment.content)
    if(hidden)pictures=keep()
  }
  const keptFiles=clipboardPictureFiles(fragment.content,pictures)
  const bound=new WeakMap<HTMLImageElement,File>()
  const imageField=(image:HTMLImageElement)=>clipboardImageFields.map(attr=>image.getAttribute(attr)).find(Boolean) || image.getAttribute('srcset')?.split(/\s+/)[0] || ''
  if(type){
    notionListMarkers(fragment.content)
    // The OS supplies same-name files in preview order. Structured data
    // can reorder these previews or replace a bitmap with editable math.
    if(pictures.length){
      const previews=Array.from(fragment.content.querySelectorAll('img'))
      for(const [i,file] of matchClipboardImages(previews.map(imageField),pictures))bound.set(previews[i],file)
    }
  }
  const rich=type && notionClipboardBlocks(data.getData(type),fragment.content,pageSpace)
  if(rich)fragment.content.replaceChildren(rich)
  if(!fragment.innerHTML.trim() || !fragment.content.textContent?.trim() && !fragment.content.querySelector('img,hr,table,math,'+formulaSource)){
    if(hidden)return async()=>{throw Error('选中内容已隐藏，未插入正文。')}
    if(!plain)return
    const attachments=new Map<string,string>()
    const markdown=plain.replace(/(!\[[^\]\n]*\]\(<?)(attachment:[^)>\n]+)(>?\))/gi,(_,open,url,close)=>{
      const temp='linkgo-notion-'+crypto.randomUUID()
      attachments.set(temp,url)
      return open+temp+close
    })
    fragment.innerHTML=renderMarkdown(markdown,new Map())
    for(const image of fragment.content.querySelectorAll('img')){
      const original=attachments.get(image.getAttribute('src')||'')
      if(original)image.setAttribute('src',original)
    }
  }
  const base=urlOf(origin,'https://www.notion.so/')?.href||'https://www.notion.so/'
  normalizeClipboardMath(fragment.content)
  const files=keptFiles()
  const images=Array.from(fragment.content.querySelectorAll('img'))
  const resources=images.map(image=>{
    const id=image.closest('[data-block-id]')?.getAttribute('data-block-id')||image.closest('[id]')?.id||''
    const spaceId=image.closest<HTMLElement>('[data-notion-space]')?.dataset.notionSpace || pageSpace
    const value=imageField(image)
    const url=value && urlOf(value,base)?.href || ''
    cleanNotionPictureLink(image,base,value)
    for(const field of [...clipboardImageFields,'srcset'])image.removeAttribute(field)
    return {image,url:value?.startsWith('attachment:')?value:url,id,spaceId,file:rich?bound.get(image):undefined}
  })
  const used=new Set(resources.map(item=>item.file))
  const remaining=resources.filter(item=>!item.file)
  const matched=matchClipboardImages(remaining.map(item=>item.url),files.filter(file=>!used.has(file)))
  for(const [i,file] of matched)remaining[i].file=file
  if(!images.length && files.length){
    for(const file of files){
      const image=document.createElement('img')
      image.alt=file.name
      fragment.content.append(image)
      resources.push({image,url:'',id:'',spaceId:'',file})
    }
  }
  normalizeHtml(fragment.content)
  return async (signal:AbortSignal,progress:(done:number,total:number)=>void)=>{
    signal.throwIfAborted()
    const stored=new Map<string|File,Promise<string>>()
    const fetchPicture=imageBatchReader(readImage)
    let failed=0, linked=0
    async function save({image,url,id,spaceId,file}:typeof resources[number],signal:AbortSignal){
      if(!fragment.content.contains(image))return
      try{
        const key=file||JSON.stringify([spaceId,id,url])
        let local=stored.get(key)
        if(!local){
          local=(async()=>{
            const blob=file?await incomingFile(file):await fetchPicture(url,id,spaceId,signal)
            signal.throwIfAborted()
            return storeFile(blob instanceof File?blob:new File([blob],image.alt||'Notion 图片',{type:blob.type}),signal)
          })()
          stored.set(key,local)
        }
        const path=await local
        signal.throwIfAborted()
        image.setAttribute('src',path)
      }catch(error){
        signal.throwIfAborted()
        if(error instanceof DOMException&&error.name==='QuotaExceededError')throw error
        // A static/older studio can still display the stable Notion URL when
        // CORS prevents reading its bytes. Never persist the expiring CDN URL.
        const remote=desktopImageUrl(url,id,spaceId)
        if(remote&&!(error instanceof ImageBackoff)){
          const probe=new Image()
          probe.referrerPolicy='no-referrer'
          probe.src=remote.href
          let timer:number|undefined
          let cancel:()=>void
          const deadline=new Promise<never>((_,reject)=>{
            cancel=()=>reject(signal.reason)
            signal.addEventListener('abort',cancel,{once:true})
            timer=window.setTimeout(reject,12000)
          })
          try{
            await Promise.race([probe.decode(),deadline])
            signal.throwIfAborted()
            image.setAttribute('src',remote.href)
            linked++
            return
          }catch{signal.throwIfAborted()}
          finally{
            window.clearTimeout(timer)
            signal.removeEventListener('abort',cancel!)
            probe.removeAttribute('src')
          }
        }
        failed++
        if(/^https:\/\//i.test(url)&&!temporaryImage(url,base))image.setAttribute('src',url)
        else image.replaceWith('〔Notion 图片未导入'+(image.alt?'：'+image.alt:'')+'〕')
      }
    }
    await importImages(resources,signal,save,progress)
    return {source:pastedMarkdown(fragment,base,undefined,true),failed,linked}
  }
}
