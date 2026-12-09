import {Marked} from 'marked'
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

for(const [name,language] of Object.entries({javascript,typescript,python,json,css,xml,bash}))hljs.registerLanguage(name,language)
const escapeHtml=(text:string)=>text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
const parser=new Marked({gfm:true,renderer:{
  html({text}){return /^<table[\s>]/i.test(text)||/^<\/?(?:u|mark|sup|sub|del)>$/i.test(text)?text:escapeHtml(text)},
  checkbox({checked}){return '<span class="md-check">'+(checked?'☑':'☐')+'</span> '},
  code({text,lang}){
    const language=lang?.split(/\s/)[0]||''
    const highlighted=hljs.getLanguage(language)?hljs.highlight(text,{language,ignoreIllegals:true}).value:escapeHtml(text)
    const classAttr=/^[\w+-]+$/.test(language)?' class="language-'+language+'"':''
    return '<pre><code'+classAttr+'>'+highlighted+'</code></pre>'
  }
}})
const converter=new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-'})
converter.keep(['u','mark','sup','sub','del','table'])

export function pastedMarkdown(html:string,sourceUrl?:string){
  const fragment=document.createElement('template')
  fragment.innerHTML=html
  const origin=fragment.content.querySelector('base[href]')?.getAttribute('href')||sourceUrl
  const base=origin && /^https?:\/\//i.test(origin)?origin:undefined
  for(const node of fragment.content.querySelectorAll('img,a[href]')){
    const image=node.tagName==='IMG'
    const attr=image?'src':'href'
    const src=(image && (node.getAttribute('data-original')||node.getAttribute('data-src')||node.getAttribute('data-actualsrc'))) || node.getAttribute(attr)
    if(!src)continue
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
  return converter.turndown(cleanBody(fragment.innerHTML))
}

// Local images keep a short reference in the editable source and the actual bytes in the saved HTML.
export function openMarkdown(draft:Draft){
  const content=document.createElement('template')
  content.innerHTML=cleanBody(draft.body)
  const images=new Map<string,string>()
  for(const image of content.content.querySelectorAll('img')){
    const src=image.getAttribute('src')||''
    if(!src.startsWith('data:'))continue
    const ref=image.dataset.localImage||'linkgo-image/'+crypto.randomUUID()
    images.set(ref,src)
    image.setAttribute('src',ref)
  }
  return {source:draft.markdown??converter.turndown(content.innerHTML),images}
}
export function renderMarkdown(source:string,images:Map<string,string>){
  const template=document.createElement('template')
  template.innerHTML=cleanBody(parser.parse(source,{async:false}))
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
