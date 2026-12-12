import {mathToken,formulas} from './formulaSyntax'
import {Marked} from 'marked'
import {parser as commonmark,GFM,Subscript,Superscript,Emoji} from '@lezer/markdown'
import TurndownService from 'turndown'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import json from 'highlight.js/lib/languages/json'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import bash from 'highlight.js/lib/languages/bash'
import {cleanBody, type Draft} from './data'

// Match CodeMirror's Markdown dialect without loading the editor for imports or delivery.
export const markdownParser=commonmark.configure([GFM,Subscript,Superscript,Emoji])
for(const [name,language] of Object.entries({javascript,typescript,python,json,css,xml,bash}))hljs.registerLanguage(name,language)
const escapeHtml=(text:string)=>text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
function highlightCode(text:string,language:string){
  return hljs.getLanguage(language)?hljs.highlight(text,{language,ignoreIllegals:true}).value:escapeHtml(text)
}
const createParser=(highlight=highlightCode)=>new Marked({extensions:[mathToken],gfm:true,breaks:true,renderer:{
  html({text}){return /^<mark class="notion-tone-(?:gray|brown|orange|yellow|green|blue|purple|pink|red)(?:_background)?">$/.test(text)||/^<(?:table|details|h[1-6])[\s>]/i.test(text)||/^<\/?(?:h[1-6]|u|mark|sup|sub|del)>$/i.test(text)?text:escapeHtml(text)},
  checkbox({checked}){return '<span class="md-check">'+(checked?'☑':'☐')+'</span> '},
  code({text,lang}){
    const language=lang?.split(/\s/)[0]||''
    const highlighted=highlight(text,language)
    const classAttr=/^[\w+-]+$/.test(language)?' class="language-'+language+'"':''
    return '<pre><code'+classAttr+'>'+highlighted+'</code></pre>'
  }
}})
const parser=createParser()

// Reuse unchanged code blocks only for the lifetime of this editor's current document.
export function createEditorRenderer(highlight=highlightCode){
  let previous=new Map<string,string>()
  let current=new Map<string,string>()
  const engine=createParser((text,language)=>{
    const key=language+'\n'+text
    const html=current.get(key)??previous.get(key)??highlight(text,language)
    current.set(key,html)
    return html
  })
  return (source:string,images:Map<string,string>)=>{
    current=new Map()
    const html=renderMarkdown(source,images,engine)
    previous=current
    return html
  }
}
const converter=new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-'})
// A line break or inline formatting can split the number from its following
// space. Escape literal paragraph numbers only; Turndown emits real list markers separately.
const escapeText=converter.escape.bind(converter)
converter.escape=text=>escapeText(text).replace(/^(\s*\d{1,9})([.)])(?=\s|$)/,'$1\\$2')
converter.addRule('disclosure',{filter:'details',replacement:(_,node)=>
  '\n\n'+(node as HTMLElement).outerHTML.replace(/\r?\n/g,'&#10;')+'\n\n'})
converter.addRule('notionHighlight',{filter:'mark',replacement:(content,node)=>{
  const tone=Array.from((node as HTMLElement).classList).find(cls=>/^notion-tone-(gray|brown|orange|yellow|green|blue|purple|pink|red)(_background)?$/.test(cls))
  return (tone?'<mark class="'+tone+'">':'<mark>')+content+'</mark>'
}})
converter.addRule('notionTask',{filter:node=>node.nodeName==='SPAN' && node.classList.contains('notion-task-marker'),
  replacement:(_,node)=>(node.textContent==='[x]'?'[x] ':'[ ] ')})
converter.keep(['u','mark','sup','sub','del','table','details'])

export function pastedMarkdown(html:string,sourceUrl?:string,plainText?:string){
  const fragment=document.createElement('template')
  fragment.innerHTML=html
  for(const node of fragment.content.querySelectorAll('[role="heading"][aria-level]')){
    const level=node.getAttribute('aria-level')!
    if(!/^[1-6]$/.test(level))continue
    const heading=document.createElement('h'+level)
    heading.append(...node.childNodes)
    node.replaceWith(heading)
  }
  // Some source editors copy highlighted spans as HTML, but put the actual Markdown in text/plain.
  const clipboard=fragment.content
  const editorLines=clipboard.querySelector('.cm-line,.CodeMirror-line,.view-lines .view-line,.cledit-section')
  if(plainText && (editorLines || !clipboard.querySelector('h1,h2,h3,h4,h5,h6,img,table,ol,ul,pre code'))
    && /^ {0,3}#{1,6}[ \t]+\S/m.test(plainText)){
    return plainText.replace(/\r\n?/g,'\n')
  }
  // Preserve block boundaries before sanitizing tags that have no styling in LinkGo.
  for(const block of fragment.content.querySelectorAll('section,article,header,main,figure,figcaption')){
    const div=document.createElement('div')
    div.append(...block.childNodes)
    block.replaceWith(div)
  }
  const origin=fragment.content.querySelector('base[href]')?.getAttribute('href')||sourceUrl
  const base=origin && /^https?:\/\//i.test(origin)?origin:undefined
  for(const node of fragment.content.querySelectorAll('img,a[href]')){
    const image=node.tagName==='IMG'
    const attr=image?'src':'href'
    const src=(image && (node.getAttribute('data-original')||node.getAttribute('data-src')||node.getAttribute('data-actualsrc'))) || node.getAttribute(attr)
    if(!src || (image && /^\/_linkgo\/files\/image\/[\da-f-]+$/.test(src)))continue
    try {
      const url=new URL(src.startsWith('//')?'https:'+src:src,base)
      if(['https:','http:'].includes(url.protocol))node.setAttribute(attr,url.href)
    } catch { /* Relative paths require a source URL from the clipboard. */ }
  }
  for(const pre of fragment.content.querySelectorAll('pre')){
    const lines=pre.querySelectorAll('ol > li')
    if(lines.length){
      const code=pre.querySelector('code')||document.createElement('code')
      code.textContent=Array.from(lines,line=>line.textContent).join('\n')
      pre.replaceChildren(code)
    }
  }
  const protectedMath=new Map<string,string>()
  function protect(tex:string){
    const key='LINKGOMATH'+crypto.randomUUID().replaceAll('-','')
    protectedMath.set(key,tex)
    return key
  }
  for(const formula of fragment.content.querySelectorAll('.katex')){
    const tex=formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent
    if(tex){
      const delimiter=formula.closest('.katex-display')?'$$':'$'
      formula.replaceWith(protect(delimiter+tex+delimiter))
    }
  }
  const walker=document.createTreeWalker(fragment.content,NodeFilter.SHOW_TEXT)
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(!node.parentElement?.closest('pre,code'))node.data=node.data.replace(formulas(),match=>protect(match))
  }
  let source=converter.turndown(cleanBody(fragment.innerHTML))
  for(const [key,tex] of protectedMath)source=source.replaceAll(key,()=>tex)
  return source
}

// Preserve authored whitespace and heading syntax. Only image destinations need to change in transit.
export function distributionMarkdown(source:string|undefined,html:string){
  if(source===undefined)return pastedMarkdown(html)
  const fragment=document.createElement('template')
  fragment.innerHTML=html
  const images=Array.from(fragment.content.querySelectorAll('img'))
  if(!images.length)return source
  const edits:{from:number,to:number,insert:string}[]=[]
  let imageIndex=0
  markdownParser.parse(source).iterate({enter(node){
    if(node.name!=='Image')return
    const image=images[imageIndex++]
    if(!image)return
    const url=node.node.getChild('URL')
    if(url)edits.push({from:url.from,to:url.to,insert:image.getAttribute('src')!})
    else{
      const alt=image.alt.replace(/[\\\[\]]/g,'\\$&')
      edits.push({from:node.from,to:node.to,insert:'!['+alt+']('+image.getAttribute('src')+')'})
    }
    return false
  }})
  if(imageIndex!==images.length)return pastedMarkdown(html)
  let result=source
  for(const {from,to,insert} of edits.reverse())result=result.slice(0,from)+insert+result.slice(to)
  return result
}

// Local images keep a short reference in the editable source and the actual bytes in the saved HTML.
export function openMarkdown(draft:Draft){
  const images=new Map<string,string>()
  if(draft.markdown!==undefined&&!/data:|&#/i.test(draft.body))return {source:draft.markdown,images}
  const content=document.createElement('template')
  content.innerHTML=cleanBody(draft.body)
  for(const image of content.content.querySelectorAll('img')){
    const src=image.getAttribute('src')||''
    if(!src.startsWith('data:'))continue
    const ref=image.dataset.localImage||'linkgo-image/'+crypto.randomUUID()
    images.set(ref,src)
    image.setAttribute('src',ref)
  }
  return {source:draft.markdown??pastedMarkdown(content.innerHTML),images}
}
export function renderMarkdown(source:string,images:Map<string,string>,engine=parser){
  const html=cleanBody(engine.parse(source,{async:false}))
  if(!images.size&&!html.includes('/_linkgo/files/'))return html
  const template=document.createElement('template')
  template.innerHTML=html
  for(const image of template.content.querySelectorAll('img')){
    const ref=image.getAttribute('src')||''
    const local=images.get(ref)
    if(local){image.dataset.localImage=ref;image.setAttribute('src',local)}
  }
  for(const link of template.content.querySelectorAll<HTMLAnchorElement>('a[href^="/_linkgo/files/"]')){
    const src=link.getAttribute('href')!
    const kind=src.split('/')[3]
    if(kind==='file'){
      link.className='md-attachment'
      link.download=link.textContent||'附件'
    }else if(kind==='video'||kind==='audio'){
      const media=document.createElement(kind)
      media.controls=true
      media.preload='metadata'
      media.src=src
      const caption=document.createElement('span')
      caption.className='md-caption'
      caption.textContent=link.textContent
      const block=document.createElement('span')
      block.className='md-media'
      block.append(media,caption)
      link.replaceWith(block)
    }
  }
  return template.innerHTML
}

export function renderDraftBody(article:Draft){
  return article.markdown===undefined?cleanBody(article.body):renderMarkdown(article.markdown,openMarkdown(article).images)
}

// Check the converted payload against the rendered article, including repeated titles in document order.
export function checkHeadingStructure(expected:DocumentFragment,markdown:string){
  const selector='h1,h2,h3,h4,h5,h6'
  if(!expected.querySelector(selector))return
  const rendered=document.createElement('template')
  rendered.innerHTML=renderMarkdown(markdown,new Map())
  function headings(fragment:DocumentFragment){
    return Array.from(fragment.querySelectorAll(selector),node=>{
      const copy=node.cloneNode(true) as HTMLElement
      for(const image of copy.querySelectorAll('img'))image.replaceWith(image.alt)
      return node.tagName+' '+copy.textContent?.replace(/\s+/g,' ').trim()
    })
  }
  const before=headings(expected)
  const after=headings(rendered.content)
  if(before.length!==after.length||before.some((heading,i)=>after[i]!==heading)){
    throw new Error('转换后的标题层级或内容与原稿不一致，已停止发送')
  }
}
