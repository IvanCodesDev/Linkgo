import {filePath} from './articleFiles'
import {articleAnchorId} from './articleAnchors'
import {hasPasteDefinitions} from './editorImports'
import {pictureGroupEnds} from './htmlPictures'
import {normalizeClipboardMath} from './clipboardMath'
import {restoreClipboardTableStructure} from './clipboardTables'
import {restoreClipboardLists} from './clipboardLists'
import {convertObsidian} from './obsidianSyntax'
import {clipboardImages,temporaryImageLink,type RemoteImages} from './clipboardImages'
import {assetMarker,clipboardImageFields,clipboardImageSource,clipboardTemplate,markdownParser,pastedMarkdown,pictureLabel,renderMarkdownElement,replacePictures,responsiveSources,sourceEditorSelection,sourcePictures} from './markdown'

function retag(node:Element,tag:string){
  const next=document.createElement(tag)
  next.append(...node.childNodes)
  node.replaceWith(next)
  return next
}

// Lake renders paragraphs and headings as custom elements. The OCR overlay
// duplicates text from screenshots and the list controls repeat their labels.
function normalizeLake(root:DocumentFragment){
  for(const ui of root.querySelectorAll('ne-heading-ext,ne-heading-anchor,ne-heading-fold,ne-list-fold,ne-uli-i,ne-oli-i,.ne-list-symbol,.ne-viewer-b-filler,.ne-ui-image-ocr-mask,.ne-ui-image-ocr-text,.ne-ui-image-inner-button-wrap')){
    if(!ui.closest('pre,code'))ui.remove()
  }
  for(const run of root.querySelectorAll('ne-text')){
    if(run.closest('pre,code'))continue
    for(const [attr,tag] of [['bold','strong'],['italic','em'],['underline','u'],['strikethrough','del'],['code','code']]){
      if(run.getAttribute('ne-'+attr)!=='true'||run.querySelector(tag))continue
      const wrap=document.createElement(tag)
      wrap.append(...run.childNodes)
      run.append(wrap)
    }
  }
  for(const node of root.querySelectorAll('ne-h1,ne-h2,ne-h3,ne-h4,ne-h5,ne-h6,ne-p,ne-quote')){
    const tag=node.localName.slice(3)
    retag(node,tag==='quote'?'blockquote':tag==='p'&&node.querySelector('div,ne-card')?'div':tag)
  }
  for(const line of root.querySelectorAll('ne-uli,ne-oli')){
    const tag=line.localName==='ne-uli'?'ul':'ol'
    let previous=line.previousSibling
    while(previous?.nodeType===Node.TEXT_NODE&&!previous.textContent?.trim())previous=previous.previousSibling
    const list=previous instanceof Element&&previous.localName===tag?previous:document.createElement(tag)
    if(!list.parentNode)line.before(list)
    list.append(retag(line,'li'))
  }
}

function normalizeFeishu(root:DocumentFragment){
  for(const end of root.querySelectorAll('[data-enter=true],[data-zero-space=true]')){
    if(!end.textContent?.replace(/[\u200b\ufeff]/g,'')&&!end.children.length)end.remove()
  }
  for(const line of root.querySelectorAll('.ace-line')){
    if(line.closest('pre,code'))continue
    const level=/(?:^|\s)heading-h([1-6])(?:\s|$)/.exec(line.className)?.[1]
    if(level){
      const wrapper=line.querySelector(':scope > [data-line-wrapper]')
      if(wrapper)wrapper.replaceWith(...wrapper.childNodes)
      retag(line,'h'+level)
    }
  }
  // Feishu wraps each bullet in its own list. Restore the list tree only
  // across consecutive rows. Indented image rows belong to the prior item.
  let last:Element|undefined
  const levels:Element[]=[]
  for(const line of root.querySelectorAll('.ace-line.list-div')){
    const list=line.querySelector(':scope > div > ul.r-list,:scope > div > ol.r-list')
    const item=list?.firstElementChild
    const type=list&&/(?:^|\s)list-(bullet|number|indent)(\d+)(?:\s|$)/.exec(list.className)
    if(!list||!item||!type||list.children.length!==1||item.localName!=='li'||line.closest('pre,code'))continue
    let prev=line.previousSibling
    while(prev?.nodeType===Node.TEXT_NODE&&!prev.textContent?.trim())prev=prev.previousSibling
    if(!last||prev!==last)levels.length=0
    if(type[1]==='indent'){
      const parent=levels.at(-1)?.lastElementChild
      if(parent){
        const block=document.createElement('div')
        block.append(...item.childNodes)
        parent.append(block)
        line.remove()
      }else line.replaceWith(...item.childNodes)
      continue
    }
    const depth=Math.max(0,Math.min(Number(type[2])-1,levels.length))
    levels.length=Math.min(levels.length,depth+1)
    if(levels[depth]?.localName===list.localName){
      levels[depth].append(item)
      line.remove()
    }else{
      if(depth){
        levels[depth-1].lastElementChild!.append(list)
        line.remove()
      }else{
        line.replaceWith(list)
        last=list
      }
      levels[depth]=list
    }
  }
}

// A looping photo carousel renders a copy of its last and first slides at
// opposite ends. A partial selection may include only a clone: keep it then.
function normalizeRednote(root:DocumentFragment){
  for(const wrapper of root.querySelectorAll('.swiper-wrapper')){
    if(!wrapper.querySelector('.note-slider-img')||wrapper.closest('pre,code'))continue
    const original=new Map<string,string>()
    for(const slide of wrapper.querySelectorAll(':scope > .swiper-slide:not(.swiper-slide-duplicate)[data-swiper-slide-index]')){
      const image=slide.querySelector('img')
      if(image)original.set(slide.getAttribute('data-swiper-slide-index')!,clipboardImageSource(image))
    }
    for(const slide of wrapper.querySelectorAll(':scope > .swiper-slide-duplicate[data-swiper-slide-index]')){
      const src=original.get(slide.getAttribute('data-swiper-slide-index')!)
      const images=slide.querySelectorAll('img')
      if(src&&images.length===1&&clipboardImageSource(images[0])===src&&!slide.textContent?.trim())slide.remove()
    }
  }
  for(const title of root.querySelectorAll('div#detail-title')){
    if(!title.closest('pre,code')&&title.parentElement?.querySelector('#detail-desc .note-text'))retag(title,'h1')
  }
}

// Embedded editors include their own gutters, selectors and toolbars.
// Extract only the actual code rows, leaving copied article siblings alone.
function normalizeEditorExamples(root:DocumentFragment){
  for(const host of root.querySelectorAll<HTMLElement>('.cm-editor,.CodeMirror,.ql-code-block-container,.monaco-editor')){
    if(host.closest('pre,code'))continue
    const rows=host.querySelectorAll<HTMLElement>('.cm-content .cm-line,.CodeMirror-code .CodeMirror-line,.ql-code-block,.view-lines .view-line')
    if(!rows.length)continue
    const pre=document.createElement('pre')
    const lang=host.dataset.language||rows[0].dataset.language
    if(lang)pre.dataset.language=lang
    for(const row of rows){
      const div=document.createElement('div')
      div.append(...row.childNodes)
      pre.append(div)
    }
    host.replaceWith(pre)
  }
}

// Quill stores every level as a sibling LI. The list tag alone cannot
// distinguish ordered items, bullets and completion states.
function normalizeQuillLists(root:DocumentFragment){
  for(const source of root.querySelectorAll('ol,ul')){
    if(source.closest('pre,code')||!source.querySelector(':scope > li[data-list]'))continue
    const items=Array.from(source.children)
    if(!items.every(item=>item.matches('li[data-list="ordered"],li[data-list="bullet"],li[data-list="checked"],li[data-list="unchecked"]')))continue
    const output=document.createDocumentFragment()
    const levels:Element[]=[]
    for(const item of items){
      const kind=item.getAttribute('data-list')
      const tag=kind==='ordered'?'ol':'ul'
      const depth=Math.min(levels.length,Number(/(?:^|\s)ql-indent-(\d+)/.exec(item.className)?.[1]??0))
      levels.length=Math.min(depth+1,levels.length)
      if(levels[depth]?.localName!==tag){
        const list=document.createElement(tag)
        if(!depth&&tag==='ol'&&!output.firstChild&&source.hasAttribute('start'))list.setAttribute('start',source.getAttribute('start')!)
        const parent=depth?levels[depth-1].lastElementChild!:output
        parent.append(list)
        levels[depth]=list
      }
      for(const ui of item.querySelectorAll(':scope > .ql-ui'))ui.remove()
      if((kind==='checked'||kind==='unchecked')&&!item.querySelector(':scope > input[type=checkbox],:scope > [role=checkbox]')){
        const marker=document.createElement('input')
        marker.type='checkbox'
        if(kind==='checked')marker.setAttribute('checked','')
        item.prepend(marker)
      }
      levels[depth].append(item)
    }
    source.replaceWith(output)
  }
}

// Clipboard fragments rarely include the source hostname. Use the markup
// itself, so the same selection also works in a desktop app or a mirror.
function normalize(root:DocumentFragment){
  normalizeEditorExamples(root)
  normalizeQuillLists(root)
  normalizeClipboardMath(root)
  if(root.querySelector('.ne-viewer-body,ne-p,ne-card,ne-text,ne-heading-content,ne-uli,ne-oli'))normalizeLake(root)
  if(root.querySelector('.ace-line,[data-zone-container]'))normalizeFeishu(root)
  if(root.querySelector('.note-slider-img,#detail-desc .note-text'))normalizeRednote(root)
  for(const ui of root.querySelectorAll('style,iframe,button.copy-code,.copy-code-btn,.hljs-button,.code-block-extension-header,[data-slate-zero-width],.ProseMirror-trailingBreak')){
    if(ui.matches('[data-slate-zero-width]')&&ui.querySelector('br'))ui.replaceWith(document.createElement('br'))
    else ui.remove()
  }
  // Document editors may put the original in a serialized card and copy
  // only a placeholder in the rendered node. Read known fields as text.
  for(const el of root.querySelectorAll<HTMLElement>('[data-card-value],[cardvalue],ne-card[value],card[value]')){
    if(el.closest('pre,code')||el.querySelector('pre,table'))continue
    const kind=el.dataset.cardName||el.dataset.cardKey||el.getAttribute('name')||el.dataset.cardType
    const raw=el.dataset.cardValue||el.getAttribute('cardvalue')||el.getAttribute('value')
    if(!raw||raw.length>1024*1024)continue
    try{
      const value=raw.replace(/^data:/,'')
      const card=JSON.parse(value.startsWith('{')?value:decodeURIComponent(value))
      if(kind==='image'&&typeof card?.src==='string'){
        const image=el.querySelector('img')??document.createElement('img')
        if(!image.hasAttribute('data-original'))image.setAttribute('data-original',card.src)
        if(!image.alt&&typeof card.alt==='string')image.alt=card.alt
        if(!image.parentNode)el.prepend(image)
      }else if(kind==='codeblock'&&typeof card?.code==='string'&&!el.textContent?.trim()){
        const code=document.createElement('pre')
        code.textContent=card.code
        if(typeof card.mode==='string')code.dataset.language=card.mode
        el.replaceWith(code)
      }else if(kind==='math'||kind==='formula'){
        const tex=card?.code??card?.formula??card?.latex
        if(typeof tex==='string'&&tex.trim()){
          el.dataset.tex=tex
          if(card.displayMode===true||card.display===true||el.dataset.cardType==='block')el.setAttribute('display','block')
        }
      }
    }catch{ /* Use the visible fragment if the editor used another format. */ }
  }
  for(const card of root.querySelectorAll('ne-card[data-card-name="image"]')){
    if(!card.querySelector('img')&&!card.closest('pre,code'))card.prepend(document.createElement('img'))
  }
  for(const el of root.querySelectorAll<HTMLElement>('div,section,span,article')){
    if(el.closest('pre,code,math,.katex,mjx-container'))continue
    const type=el.dataset.blockType||el.dataset.type||el.dataset.nodeType||''
    const level=/^(?:heading|header)[_-]?([1-6])$/i.exec(type)?.[1]||
      (/^(heading|header)$/i.test(type)?el.dataset.level:undefined)||
      /(?:^|\s)(?:heading|header|ql-header)[_-]([1-6])(?:\s|$)/i.exec(el.className)?.[1]
    if(level&&/^[1-6]$/.test(level)&&!el.querySelector('h1,h2,h3,h4,h5,h6')){
      retag(el,'h'+level)
    }else if(/^(?:code[_-]?block|codeBlock)$/i.test(type)&&!el.querySelector('pre')){
      const pre=retag(el,'pre')
      if(el.dataset.language)pre.dataset.language=el.dataset.language
    }else if(/^(?:blockquote|quote)$/.test(type)&&!el.querySelector('blockquote')){
      retag(el,'blockquote')
    }else if(el.tagName==='DIV'&&/^inline(?:-block|-flex)?$/.test(el.style.display)&&!el.querySelector('div,p,table,pre,ol,ul')){
      retag(el,'span').style.cssText=el.style.cssText
    }else if(el.tagName==='SPAN'&&el.style.display==='block'&&!el.closest('h1,h2,h3,h4,h5,h6')&&!el.querySelector('img')){
      retag(el,'div')
    }
  }
  for(const img of root.querySelectorAll<HTMLImageElement>('img[alt]')){
    if(img.matches('.emoji,.emoticon,.emojicon,[data-emoji],.emoticon-img')||/\/(?:emoji|twemoji)\//i.test(img.getAttribute('src')||'')){
      if(img.alt)img.replaceWith(img.alt)
    }else if(img.matches('.ztext-math,.math-formula,.math-svg,[data-math]')&&img.alt&&!img.dataset.tex){
      img.dataset.tex=img.alt
    }
  }
  for(const el of root.querySelectorAll<HTMLElement>('[data-math],[data-equation],.ql-formula[data-value]')){
    const tex=el.dataset.math||el.dataset.equation||el.dataset.value
    if(tex&&!el.dataset.tex)el.dataset.tex=tex
  }
  for(const el of Array.from(root.querySelectorAll<HTMLElement>('[role=img][style],figure[style],[data-block-type=image],[data-type=image],picture')).reverse()){
    if(el.matches('img')||el.querySelector('img')||el.closest('pre,code'))continue
    const url=el.dataset.src||el.dataset.original||
      /^url\(["']?(.+?)["']?\)$/.exec(el.style.backgroundImage)?.[1]
    if(!url&&!el.matches('[data-block-type=image],[data-type=image],picture'))continue
    const img=document.createElement('img')
    if(url)img.setAttribute('src',url)
    img.alt=el.getAttribute('aria-label')||''
    el.prepend(img)
  }
  for(const node of root.querySelectorAll('v\\:imagedata[src]')){
    const image=document.createElement('img')
    image.setAttribute('src',node.getAttribute('src')!)
    node.replaceWith(image)
  }
  // Adjacent styled runs in rich editors can otherwise produce **a****b**.
  for(const node of root.querySelectorAll('b,strong,i,em,del,u,code')){
    const previous=node.previousSibling
    if(previous instanceof Element&&previous.nodeName===node.nodeName&&!node.closest('pre')){
      previous.append(...node.childNodes)
      node.remove()
    }
  }
}

function urls(image:HTMLImageElement,base?:string){
  const sources=clipboardImageFields.filter(name=>name!=='src').map(name=>image.getAttribute(name)?.trim())
    .filter((value):value is string=>!!value&&!/^(?:true|false|lazy|1|0)$/i.test(value))
  for(const url of responsiveSources(image,true))sources.push(url)
  const original=image.getAttribute('src')?.trim()
  if(original)sources.push(original)
  // An image viewer may only expose the full file via its enclosing
  // anchor. Never treat a chapter link or a gallery link as an image.
  const link=image.closest('a[href]')
  const full=link?.getAttribute('href')?.trim()
  if(link&&full&&/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(full.split(/[?#]/,1)[0])&&
    !link.textContent?.trim()&&link.querySelectorAll('img').length===1)sources.push(full)
  const values=new Set<string>()
  for(const src of sources){
    // A lazy-load token (for example on Sohu) is not a relative URL.
    if(/^[A-Za-z0-9+/]{64,}={0,2}$/.test(src)&&!src.startsWith('/'))continue
    if(/^data:image\//i.test(src)){values.add(src);continue}
    try{
      const url=new URL(src.startsWith('//')?'https:'+src:src,base)
      if(!/^https?:$/.test(url.protocol)||url.username||url.password||url.port||
        !url.hostname.includes('.')||/^(?:\d+\.|.*\.(?:local|localhost|internal)$)/i.test(url.hostname))continue
      values.add(url.href)
    }catch{ /* Unresolved relative path. Match a clipboard file below. */ }
  }
  const all=[...values]
  // Lazy loaders may use an inline transparent GIF or a loading asset.
  const placeholder=(url:string)=>/^data:image\/gif;|\/(?:blank|loading|placeholder|spacer|transparent)\.\w+(?:\?|$)/i.test(url)
  const real=all.filter(url=>!placeholder(url))
  if(!real.length)return all.slice(0,1)
  // Reserve the last slot for the fallback src or original file even
  // when the source set contains many sizes of an unavailable format.
  return real.length>4?[...real.slice(0,3),real[real.length-1]]:real
}

function prepareImages(root:DocumentFragment|HTMLImageElement[],base?:string){
  const remote:RemoteImages=new Map()
  for(const image of Array.isArray(root)?root:root.querySelectorAll('img')){
    if(image.closest('pre,code'))continue
    const original=image.getAttribute('src')?.trim()||''
    const local=filePath(original)
    const candidates=local?[]:urls(image,base)
    for(const name of [...clipboardImageFields,'srcset','data-srcset'])image.removeAttribute(name)
    if(local){
      image.setAttribute('src',local)
      continue
    }
    if(candidates.length)remote.set(image,candidates)
    // Keep a filename only until matchClipboardImages has assigned files.
    // A desktop editor may include both the local original and an unrelated
    // CDN thumbnail. Pair files by the original name, even when lazy URLs
    // are available. The download list still contains only validated URLs.
    const desktop=/^(?:blob:|cid:|file:)/i.test(original)
    const fallback=original?'cid:'+original.split('/').at(-1):''
    image.setAttribute('src',desktop?original:candidates[0]??fallback)
  }
  // Keep only the validated candidates. Re-reading SOURCE during file
  // pairing would replace a CID or local placeholder with a rejected URL.
  if(!Array.isArray(root))for(const source of root.querySelectorAll('picture > source'))source.remove()
  return remote
}

// A standalone <img> starts a CommonMark HTML block up to the next blank
// line. Reparse just those runs so following Markdown and fences survive.
const inlineParser=markdownParser.configure({remove:['HTMLBlock']})
export const clipboardPictureTag=/<(?:img|picture)[\s>]/i
function markdownImageTags(source:string,base?:string){
  const originals=new Map<string,HTMLImageElement>()
  if(!clipboardPictureTag.test(source))return {source,originals}
  const ends=pictureGroupEnds(source)
  const parts:string[]=[]
  let cursor=0,skipUntil=0
  function capture(image:HTMLImageElement){
    // Keep lazy URLs and clipboard metadata only on the inert element.
    // The resulting Markdown contains just a literal caption and src.
    const marker=assetMarker()
    originals.set(marker,image)
    return '!['+pictureLabel(image.alt)+']('+marker+')'
  }
  function group(from:number,to:number){
    const raw=source.slice(from,to)
    if(!clipboardPictureTag.test(raw)||/<!--|!\[|\x60|~{3}/.test(raw))return false
    const fragment=clipboardTemplate(raw)
    const root=fragment.content
    if(root.querySelector(':not(a,figure,picture,source,img,figcaption,p,div,center,span,br,b,strong,em,i,u,del,s,sub,sup,mark,code),code img,code picture'))return false
    normalize(root)
    const images=Array.from(root.querySelectorAll('img'))
    if(!images.length)return false
    // Convert captions and links through the rich paste path. Keep the
    // original picture/source trees intact until URL selection is done.
    const token=assetMarker()
    const copy=clipboardTemplate('')
    copy.content.append(root.cloneNode(true))
    for(const [i,image] of copy.content.querySelectorAll('img').entries()){
      image.replaceWith(token+i+'Z')
    }
    const text=pastedMarkdown(copy,base,undefined,true)
    let count=0
    const converted=text.replace(new RegExp(token+'(\\d+)Z','g'),(_,i)=>{
      if(Number(i)!==count)throw Error('图组中的图片顺序发生变化，请检查原图和图注。')
      return capture(images[count++])
    })
    if(count!==images.length)throw Error('图组中的图片未能完整还原，请检查原图和图注。')
    parts.push(source.slice(cursor,from),converted)
    cursor=to
    return true
  }
  function scan(text:string,offset:number,inline:boolean){
    const parser=inline?inlineParser:markdownParser
    parser.parse(text).iterate({enter(node){
      const {name,from,to}=node
      if(name==='Image'||name==='LinkReference')return false
      if(name!=='HTMLTag'&&name!=='HTMLBlock')return
      if(name==='HTMLBlock'){
        if(!inline&&/^<(?:a|figure|picture|center|p|div|img)[\s>]/i.test(text.slice(from,from+10)))
          scan(text.slice(from,to),offset+from,true)
        return false
      }
      const start=offset+from
      if(start<cursor||start<skipUntil)return false
      const end=ends.get(start)
      if(end&&/^<(?:pre|code|script|style|textarea|template|samp)[\s>]/i.test(text.slice(from,from+11))){
        skipUntil=end
        return false
      }
      if(end&&group(start,end))return false
      if(!/^<img\s/i.test(text.slice(from,from+5)))return false
      const image=clipboardTemplate(text.slice(from,to)).content.querySelector('img')
      if(image){
        parts.push(source.slice(cursor,start),capture(image))
        cursor=offset+to
      }
      return false
    }})
  }
  scan(source,0,false)
  return {source:cursor?parts.join('')+source.slice(cursor):source,originals}
}

// Keep Markdown source exact apart from image tags and destinations.
function markdownPaste(source:string,files:File[],base?:string){
  if(!source.includes('![')&&!clipboardPictureTag.test(source))return
  const {source:markdown,originals}=markdownImageTags(source,base)
  const fragment=document.createElement('template')
  const preview=Array.from(renderMarkdownElement(markdown,new Map()).querySelectorAll('img'))
  const images=preview.map(image=>originals.get(image.getAttribute('src')!)??image)
  if(!images.length)return
  const plan=sourcePictures(markdown)
  const rendered=new Set(images)
  if(plan.pictures.length!==images.length||Array.from(originals.values()).some(image=>!rendered.has(image)))
    throw Error('图片位置与 Markdown 预览不符，请检查图片语法和引用定义。')
  for(const [i,{address,reference,wrapper,from,to}] of plan.pictures.entries()){
    const image=images[i]
    // Sanitization strips file/blob URLs. Use those names for clipboard
    // pairing only, never for fetching or inserting a desktop path.
    const range=address??(reference?plan.definitions.get(reference)?.address:undefined)
    if(!image.getAttribute('src')&&range){
      const original=markdown.slice(range.from,range.to).replace(/^<(.+)>$/,'$1')
      if(/^(?:file|blob|cid):/i.test(original))image.setAttribute('src',original)
    }
    if(wrapper){
      const href=preview[i].closest('a')?.getAttribute('href')??wrapper.href
      if(temporaryImageLink(href,urls(image,base),base)){
        plan.obsolete.push({from:wrapper.from,to:from},{from:to,to:wrapper.to})
      }
    }
  }
  const remote=prepareImages(images,base)
  fragment.content.append(...images)
  const serialize=()=>replacePictures(markdown,plan,images.map(image=>image.parentNode?image:{missing:image.alt}))
  return clipboardImages(fragment,files,base,remote,serialize)??(originals.size?serialize():undefined)
}

export function platformPaste(fragment:HTMLTemplateElement,plain:string,files:File[],uri?:string){
  const root=fragment.content
  restoreClipboardTableStructure(root)
  restoreClipboardLists(root)
  const origin=root.querySelector('base[href]')?.getAttribute('href')||uri?.split(/\r?\n/).find(line=>/^https?:\/\//i.test(line))
  const base=origin&&/^https?:\/\//i.test(origin)?origin:undefined
  if(plain&&(!root.childNodes.length||sourceEditorSelection(root)||
    !root.querySelector('h1,h2,h3,h4,h5,h6,img,picture,pre,table,ol,ul,figure,blockquote,a[href],[role=heading],[data-block-type],ne-card')&&
    (/^(?: {0,3}#{1,6}[ \t]+\S|!\[[^\]]*\]\()/m.test(plain)||(clipboardPictureTag.test(plain)||hasPasteDefinitions(plain))&&!root.querySelector('code')))){
    let source=plain.replace(/\r\n?/g,'\n')
    // Some desktop apps supply only plain text plus U+FFFC object slots.
    // Do not let the editor's file-only fallback discard the whole article.
    if(!root.childNodes.length&&source.includes('\ufffc')&&files.some(file=>file.type.startsWith('image/'))){
      const tree=markdownParser.parse(source)
      let slot=0
      source=source.replaceAll('\ufffc',(token,index)=>{
        const node=tree.resolveInner(index,1)
        if(/^(?:InlineCode|FencedCode|CodeBlock|CodeText|CodeMark|URL|HTMLTag|HTMLBlock)$/.test(node.name))return token
        return '![](cid:linkgo-paste-'+(++slot)+')'
      })
      if(!slot)return source
    }
    const markdown=source.includes('![[')?convertObsidian(source,path=>encodeURIComponent(path.split(/[\\/]/).at(-1)!)
      .replaceAll('(','%28').replaceAll(')','%29')).body:source
    return markdownPaste(markdown,files,base)??(root.childNodes.length||markdown!==source||hasPasteDefinitions(markdown)?markdown:undefined)
  }
  normalize(root)
  // A copied preview may already contain LinkGo's scoped markers. Let
  // restoreArticleAnchors assign this paste its own IDs, just like a web
  // clipping. Keep IDs stable on the separate delivery conversion path.
  for(const marker of root.querySelectorAll('span[data-lg-anchor]')){
    const id=marker.getAttribute('data-lg-anchor')!
    if(!articleAnchorId.test(id)||marker.closest('pre,code'))continue
    marker.setAttribute('data-lg-target',id)
    marker.removeAttribute('data-lg-anchor')
  }
  if(files.some(file=>file.type.startsWith('image/'))){
    // Some editors provide a file plus an object-replacement character.
    // Only pair them when every position is present.
    const nodes:Text[]=[]
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
    while(walker.nextNode()){
      const node=walker.currentNode as Text
      if(node.data.includes('\ufffc')&&!node.parentElement?.closest('pre,code'))nodes.push(node)
    }
    const count=nodes.reduce((n,node)=>n+node.data.split('\ufffc').length-1,0)
    const pictures=files.filter(file=>file.type.startsWith('image/')).length
    if(count&&(count===pictures||count+root.querySelectorAll('img').length===pictures)){
      for(const node of nodes){
        const content=document.createDocumentFragment()
        for(const [i,text] of node.data.split('\ufffc').entries()){
          if(i)content.append(document.createElement('img'))
          content.append(text)
        }
        node.replaceWith(content)
      }
    }
  }
  const remote=prepareImages(root,base)
  return clipboardImages(fragment,files,base,remote)??pastedMarkdown(fragment,base,undefined,true)
}
