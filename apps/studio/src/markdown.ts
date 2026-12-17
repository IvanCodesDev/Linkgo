import {mathToken,formulas,formulaPattern,isDisplay} from './formulaSyntax'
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
import {cleanBody,cleanBodyElement,type Draft} from './data'

// Match CodeMirror's Markdown dialect without loading the editor for imports or delivery.
export const markdownParser=commonmark.configure([GFM,Subscript,Superscript,Emoji])
type MarkdownNode=ReturnType<typeof markdownParser.parse>['topNode']
// GFM can emit URL tokens inside the caption as well as the destination.
// A reference-style link can even have a caption URL and no inline address.
export function linkDestination(node:MarkdownNode){
  if(node.name==='LinkReference')return node.getChild('URL')
  const end=node.getChildren('LinkMark')[1]
  return end&&node.getChildren('URL').find(url=>url.from>=end.to)
}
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
  // The clipboard may contain both the typeset view and the original TeX.
  // Restore each formula once before Turndown can escape its math syntax.
  const protectedMath:string[]=[]
  let prefix=''
  function protect(tex:string){
    prefix||='LINKGOMATH'+crypto.randomUUID().replaceAll('-','')
    return prefix+(protectedMath.push(tex)-1)+'Z'
  }
  function protectExpression(tex:string,display:boolean){
    const wrapped=formulaPattern.exec(tex)
    if(wrapped&&wrapped[0]===tex){
      display||=isDisplay(tex)
      tex=wrapped.slice(1).find(Boolean)!.trim()
    }
    const delimiter=display||tex.includes('\n')?'$$':'$'
    return protect(delimiter+tex+delimiter)
  }
  for(const script of fragment.content.querySelectorAll<HTMLScriptElement>('script[type^="math/tex"]')){
    if(script.closest('pre,code'))continue
    const tex=script.textContent.trim()
    if(!tex)continue
    const display=/mode\s*=\s*display/i.test(script.type)
    const output=script.previousElementSibling
    if(output?.matches('.MathJax,.MathJax_Display,.mjx-chtml')&&(script.previousSibling===output||!script.previousSibling?.textContent?.trim())){
      if(output.previousElementSibling?.matches('.MathJax_Preview'))output.previousElementSibling.remove()
      output.remove()
    }
    script.replaceWith(protectExpression(tex,display))
  }
  for(const formula of fragment.content.querySelectorAll('.katex,mjx-container,.MathJax,math,[data-formula],[data-latex],[data-tex]')){
    if(!fragment.content.contains(formula)||formula.closest('pre,code'))continue
    const annotation=formula.querySelector('annotation[encoding="application/x-tex"]')
    const tex=(annotation?.textContent||formula.getAttribute('data-formula')||formula.getAttribute('data-latex')||formula.getAttribute('data-tex'))?.trim()
    if(!tex)continue
    const block='.katex-display,.MathJax_Display,[display="true"],[display="block"]'
    formula.replaceWith(protectExpression(tex,!!(formula.closest(block)||annotation?.closest(block))))
  }
  const walker=document.createTreeWalker(fragment.content,NodeFilter.SHOW_TEXT)
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(!node.parentElement?.closest('pre,code'))node.data=node.data.replace(formulas(),match=>protect(match))
  }
  const source=converter.turndown(cleanBody(fragment.innerHTML))
  if(!prefix)return source
  return source.replace(new RegExp(prefix+'(\\d+)Z','g'),(_,index)=>protectedMath[Number(index)])
}

export function startsWithCover(root:DocumentFragment,cover:string){
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT)
  while(walker.nextNode()){
    const node=walker.currentNode
    if(node.nodeType===Node.TEXT_NODE&&!node.textContent?.trim())continue
    if(node instanceof Element&&!node.matches('img,hr,video,audio,table,pre'))continue
    return node instanceof Element&&node.tagName==='IMG'&&node.getAttribute('src')===cover
  }
  return false
}

export const coverMarkdown=(marker:string)=>'![文章封面]('+marker+')\n\n'
export const assetMarker=(id=crypto.randomUUID().replaceAll('-',''))=>'linkgoasset'+id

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
    const url=linkDestination(node.node)
    if(url)edits.push({from:url.from,to:url.to,insert:image.getAttribute('src')!})
    else{
      const alt=image.alt.replace(/[\\\[\]]/g,'\\$&')
      edits.push({from:node.from,to:node.to,insert:'!['+alt+']('+image.getAttribute('src')+')'})
    }
    return false
  }})
  if(imageIndex!==images.length)return pastedMarkdown(html)
  const parts:string[]=[]
  let cursor=0
  for(const {from,to,insert} of edits){
    parts.push(source.slice(cursor,from),insert)
    cursor=to
  }
  parts.push(source.slice(cursor))
  return parts.join('')
}

// OSC's Markdown preview leaves TeX delimiters visible. Splice only the math
// tokens that were rendered, retaining fenced code, tables and list syntax.
export function renderedMathMarkdown(source:string|undefined,html:string){
  if(source===undefined)return pastedMarkdown(html)
  const template=document.createElement('template')
  template.innerHTML=html
  const replacements=Array.from(template.content.querySelectorAll('span.article-formula'))
  if(!replacements.length)return distributionMarkdown(source,html)
  const protectedRanges:{from:number,to:number}[]=[]
  markdownParser.parse(source).iterate({enter(node){
    if(['FencedCode','CodeBlock','InlineCode','URL','LinkTitle','Image','LinkReference','HTMLBlock','CommentBlock'].includes(node.name)||
      node.name==='Escape'&&source[node.from+1]==='$'){
      protectedRanges.push({from:node.from,to:node.to})
      return false
    }
  }})
  const parts:string[]=[]
  // A dollar sign in a code sample or link cannot pair with a delimiter
  // outside it. Skipping the match afterwards would consume the next token.
  function* expressions(raw:string){
    let begin=0
    for(const {from,to} of [...protectedRanges,{from:raw.length,to:raw.length}]){
      if(from>begin){
        for(const match of raw.slice(begin,from).matchAll(formulas())){
          yield {start:begin+match.index,length:match[0].length}
        }
      }
      begin=to
    }
  }
  let cursor=0,index=0
  for(const {start,length} of expressions(source)){
    let unescaped=start
    while(unescaped>0&&source[unescaped-1]==='\\')unescaped--
    if((start-unescaped)%2)continue
    const span=replacements[index++]
    if(!span)return pastedMarkdown(html)
    const image=span.querySelector('img')
    const text=image?'![数学公式]('+image.getAttribute('src')+')':Array.from(span.childNodes,node=>{
      // Only keep script tags generated by the formula renderer.
      const literal=(node.textContent||'').replace(/[&<>\\|*_~\[\]\x60$]/g,c=>'&#'+c.charCodeAt(0)+';')
      const tag=node.nodeName.toLowerCase()
      return tag==='sub'||tag==='sup'?'<'+tag+'>'+literal+'</'+tag+'>':literal
    }).join('')
    parts.push(source.slice(cursor,start),text)
    cursor=start+length
  }
  if(index!==replacements.length)return pastedMarkdown(html)
  parts.push(source.slice(cursor))
  return distributionMarkdown(parts.join(''),html)
}

// Local images keep a short reference in the editable source and the actual bytes in the saved HTML.
export function openMarkdown(draft:Draft){
  const images=new Map<string,string>()
  if(draft.markdown!==undefined&&!/data:|&#/i.test(draft.body))return {source:draft.markdown,images}
  const content=cleanBodyElement(draft.body)
  for(const image of content.querySelectorAll('img')){
    const src=image.getAttribute('src')||''
    if(!src.startsWith('data:'))continue
    const ref=image.dataset.localImage||'linkgo-image/'+crypto.randomUUID()
    images.set(ref,src)
    image.setAttribute('src',ref)
  }
  return {source:draft.markdown??pastedMarkdown(content.innerHTML),images}
}
export function renderMarkdownElement(source:string,images:Map<string,string>,engine=parser){
  const body=cleanBodyElement(engine.parse(source,{async:false}))
  if(images.size)for(const image of body.querySelectorAll('img')){
    const ref=image.getAttribute('src')||''
    const local=images.get(ref)
    if(local){image.dataset.localImage=ref;image.setAttribute('src',local)}
  }
  const doc=body.ownerDocument
  for(const link of body.querySelectorAll<HTMLAnchorElement>('a[href^="/_linkgo/files/"]')){
    const src=link.getAttribute('href')!
    const kind=src.split('/')[3]
    if(kind==='file'){
      link.className='md-attachment'
      link.download=link.textContent||'附件'
    }else if(kind==='video'||kind==='audio'){
      const media=doc.createElement(kind)
      media.controls=true
      media.preload='metadata'
      media.src=src
      const caption=doc.createElement('span')
      caption.className='md-caption'
      caption.textContent=link.textContent
      const block=doc.createElement('span')
      block.className='md-media'
      block.append(media,caption)
      link.replaceWith(block)
    }
  }
  return body
}
export function renderMarkdown(source:string,images:Map<string,string>,engine=parser){
  return renderMarkdownElement(source,images,engine).innerHTML
}

export function renderDraftBody(article:Draft){
  return article.markdown===undefined?cleanBody(article.body):renderMarkdown(article.markdown,openMarkdown(article).images)
}

// Check the converted payload against the rendered article, including repeated titles in document order.
export function checkHeadingStructure(expected:DocumentFragment,markdown:string){
  const selector='h1,h2,h3,h4,h5,h6'
  if(!expected.querySelector(selector))return
  const rendered=renderMarkdownElement(markdown,new Map())
  function headings(fragment:ParentNode){
    return Array.from(fragment.querySelectorAll(selector),node=>{
      const copy=node.cloneNode(true) as HTMLElement
      for(const image of copy.querySelectorAll('img'))image.replaceWith(image.alt)
      return node.tagName+' '+copy.textContent?.replace(/\s+/g,' ').trim()
    })
  }
  const before=headings(expected)
  const after=headings(rendered)
  if(before.length!==after.length||before.some((heading,i)=>after[i]!==heading)){
    throw new Error('转换后的标题层级或内容与原稿不一致，已停止发送')
  }
}
