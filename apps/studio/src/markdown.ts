import {displayMathToken,nextDisplay,mathToken,formulas,formulaPattern,hasFormula,isDisplay} from './formulaSyntax'
import {normalizeClipboardMath} from './clipboardMath'
import {referenceKey,tablePipes} from './tablePipes'
import {articleLines} from './articleLines'
import {checkDeliveryStructure} from './deliveryStructure'
import {anchorToken,articleAnchorId,emptyAnchor,noteDefinition,noteReference,noteSyntax,restoreArticleAnchors,splitArticleCards} from './articleAnchors'
import {normalizeClipboardTables,plainTableMarkdown,unwrapNotionCells} from './clipboardTables'
import {normalizeClipboardTasks,restoreClipboardLists} from './clipboardLists'
import {normalizeListStarts} from './orderedLists'
export {normalizeClipboardTables} from './clipboardTables'
import {Marked,type Token} from 'marked'
import {parser as commonmark,GFM,Subscript,Superscript,Emoji,type MarkdownExtension} from '@lezer/markdown'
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
import {articleHtmlBlock,figureBlock,orderPictureTables,renderedBlockPictures,pictureTag} from './htmlPictures'
import {markdownFileAddress,pictureLabel} from './articleFiles'
export {pictureLabel} from './articleFiles'

// Match CodeMirror's Markdown dialect without loading the editor for imports or delivery.
// Lezer splits on LF and treats CR as text. Mask CR in Windows line
// endings for parsing only. Offsets still address the original characters
// in images, link definitions, captions, code samples and export edits.
function sourceParser(parser:typeof commonmark){
  return {
    parse(text:string){return parser.parse(text.includes('\r')?text.replace(/\r(?=\n)/g,' '):text)},
    configure(extension:MarkdownExtension){return sourceParser(parser.configure(extension))}
  }
}
export const markdownParser=sourceParser(commonmark.configure([GFM,Subscript,Superscript,Emoji,noteSyntax]))
export const protectTableCells=(source:string)=>tablePipes(source,markdownParser)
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
// Marked calls extension renderers even in its plain-text alt renderer.
// TeX in a caption is literal text, never a span inside an attribute.
function literalCaption(tokens:Token[]){
  for(const [index,token] of tokens.entries()){
    if(token.type==='latex')tokens[index]={type:'text',raw:token.raw,text:token.raw}
    else if('tokens' in token&&token.tokens)literalCaption(token.tokens)
  }
}
const createParser=(highlight=highlightCode)=>new Marked({extensions:[displayMathToken,mathToken,anchorToken,noteDefinition,noteReference],gfm:true,breaks:true,
  tokenizer:{
    // Marked checks a Setext heading before asking extensions where a
    // paragraph ends. A preceding sentence can otherwise absorb the math.
    lheading(src){
      const heading=this.rules.block.lheading.exec(src)
      if(!heading)return
      const start=nextDisplay(src)
      if(start===undefined||start>=heading[1].length)return false
    }
  },renderer:{
  text(token){
    // Keep a literal dollar in its own text node. Otherwise the later
    // DOM formula pass can pair two Markdown escapes into a new formula.
    return token.type==='escape'&&token.raw==='\\$'?'<span class="md-literal-dollar">$</span>':false
  },
  image(token){
    if(token.tokens&&/[$\\]/.test(token.text))literalCaption(token.tokens)
    return false
  },
  html({text}){return /^<br[ \t]*\/?>$/i.test(text)||/^<mark class="notion-tone-(?:gray|brown|orange|yellow|green|blue|purple|pink|red)(?:_background)?">$/.test(text)||articleHtmlBlock(text)||/^<\/?(?:h[1-6]|u|mark|sup|sub|del|strong|em)>$/i.test(text)?text:escapeHtml(text)},
  checkbox({checked}){return '<span class="md-check">'+(checked?'☑':'☐')+'</span> '},
  code({text,lang}){
    const language=lang?.split(/\s/)[0]||''
    const highlighted=highlight(text,language)
    const classAttr=/^[\w+#-]+$/.test(language)?' class="language-'+language+'"':''
    return '<pre><code'+classAttr+'>'+highlighted+'</code></pre>'
  }
}})
const parser=createParser()

type RenderCache={raw:string,safe:string,images:Map<string,string>}
const plainParagraph=/^<p>[\p{L}\p{N} \-，、。；：“”（）,.?？]+<\/p>\n$/u
// Parse the full source first. Only splice a single, unambiguous text-only
// paragraph when everything else (including references and images) is identical.
function updateParagraph(hit:RenderCache,raw:string){
  if(raw===hit.raw)return hit.safe
  let offset=0
  const limit=Math.min(raw.length,hit.raw.length)
  while(offset<limit&&hit.raw.charCodeAt(offset)===raw.charCodeAt(offset))offset++
  const start=hit.raw.lastIndexOf('<p>',offset)
  if(start<0||start>0&&hit.raw[start-1]!=='\n')return
  const end=hit.raw.indexOf('</p>\n',start)
  if(end<offset)return
  const after=end+5
  const nextEnd=after+raw.length-hit.raw.length
  if(nextEnd<start||!raw.endsWith(hit.raw.slice(after)))return
  const before=hit.raw.slice(start,after),next=raw.slice(start,nextEnd)
  if(!plainParagraph.test(before)||!plainParagraph.test(next))return
  // The sanitizer may rewrite or remove preceding elements. Do not assume
  // offsets in raw Markdown HTML are valid in the sanitized representation.
  const at=hit.safe.indexOf(before)
  if(at<0||at>0&&hit.safe[at-1]!=='\n'||hit.safe.lastIndexOf(before)!==at||
    hit.raw.indexOf(before)!==start||hit.raw.lastIndexOf(before)!==start)return
  return hit.safe.slice(0,at)+next+hit.safe.slice(at+before.length)
}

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
  let cache:RenderCache|undefined
  return (source:string,images:Map<string,string>)=>{
    current=new Map()
    const raw=engine.parse(protectTableCells(source),{async:false})
    previous=current
    if(raw.length<4096){
      cache=undefined
      return prepareMarkup(raw,images).innerHTML
    }
    const hit=cache
    if(hit&&images.size===hit.images.size&&Array.from(images).every(([key,value])=>hit.images.get(key)===value)){
      const safe=updateParagraph(hit,raw)
      if(safe!==undefined){
        cache={raw,safe,images:hit.images}
        return safe
      }
    }
    const safe=prepareMarkup(raw,images).innerHTML
    cache={raw,safe,images:new Map(images)}
    return safe
  }
}
const converter=new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-',preformattedCode:true,
  blankReplacement:(_,node)=>{
    // A tab or space can itself be the sample in a technical article.
    if(node.nodeName==='TABLE')return retainedBlock(node as HTMLTableElement)
    if(node.nodeName==='CODE'&&node.textContent&&!node.textContent.includes('\n'))return '`'+node.textContent+'`'
    if(node.nodeName==='PRE'){
      const language=(node as Element).firstElementChild?.className.match(/^language-([\w+#-]+)$/)?.[1]||''
      return '\n\n```'+language+'\n'+(node.textContent||'').replace(/\n$/,'')+'\n```\n\n'
    }
    return 'isBlock' in node&&node.isBlock?'\n\n':emptyAnchor(node as Element)
  }})
// A line break or inline formatting can split the number from its following
// space. Escape literal paragraph numbers only; Turndown emits real list markers separately.
const escapeText=converter.escape.bind(converter)
converter.escape=text=>escapeText(text).replace(/^(\s*\d{1,9})([.)])(?=\s|$)/,'$1\\$2')
// A closing fence can be indented by up to three spaces. Account for
// example fences inside the copied code, even in lists and quotes.
converter.addRule('exampleFence',{
  filter:node=>node.nodeName==='PRE'&&node.firstElementChild?.nodeName==='CODE'&&/^ {1,3}`{3,}/m.test(node.textContent||''),
  replacement:(_,node)=>{
    const code=(node as Element).firstElementChild!
    const value=code.textContent.replace(/\n$/,'')
    const language=/^language-([\w+#-]+)$/.exec(code.className)?.[1]||''
    let size=3
    for(const match of value.matchAll(/^ {0,3}(`{3,})/gm))size=Math.max(size,match[1].length+1)
    const fence='`'.repeat(size)
    return '\n\n'+fence+language+'\n'+value+'\n'+fence+'\n\n'
  }
})
// Markdown decodes character references in destinations. Preserve a
// literal query string such as "&copy;=2" through exactly one decode.
const entityAddress=/&(?=(?:[a-z]\w{1,31}|#\d{1,7}|#x[\da-f]{1,6});)/i
function escapeAddress(value:string){
  return value.replace(new RegExp(entityAddress,'gi'),'&amp;')
}
// Desktop editors sometimes use the absolute file path or the expiring
// source URL as alt text. Never turn those values into readable draft text.
export function missingPicture(alt:string){
  const label=alt.trim().replace(/\s+/g,' ')
  return label&&label.length<=160&&!/[〔〕]|(?:https?|blob|file|data|cid):|[/\\]|(?:token|signature|key)=/i.test(label)
    ?'〔图片未导入：'+label+'〕':'〔图片未导入〕'
}
converter.addRule('literalLink',{
  filter:node=>node.nodeName==='A'&&entityAddress.test(node.getAttribute('href')||''),
  replacement:(content,node)=>{
    const href=escapeAddress((node as Element).getAttribute('href')!).replace(/[<>()]/g,'\\$&')
    return '['+content+']('+(/\s/.test(href)?'<'+href+'>':href)+')'
  }
})
converter.addRule('literalCaption',{
  filter:node=>node.nodeName==='IMG'&&(/[$~<>&|\[\]]/.test(node.getAttribute('alt')||'')||entityAddress.test(node.getAttribute('src')||'')),
  replacement:(_,node)=>{
    const image=node as HTMLImageElement
    const alt=pictureLabel(image.alt)
    const src=escapeAddress(image.getAttribute('src')||'').replace(/[()]/g,'\\$&')
    return '!['+alt+']('+(/\s/.test(src)?'<'+src+'>':src)+')'
  }
})
// A literal blank line ends a Markdown HTML block, including when the
// line belongs to a code example inside a table cell.
function retainedBlock(node:HTMLElement){
  const table=node.nodeName==='TABLE'?node as HTMLTableElement:undefined
  const compact=table?.tHead?plainTableMarkdown(table):undefined
  return '\n\n'+(compact??node.outerHTML.replace(/\r?\n/g,'&#10;'))+'\n\n'
}
converter.addRule('retainedBlocks',{filter:['details','table'],replacement:(_,node)=>retainedBlock(node as HTMLElement)})
converter.addRule('literalDollar',{
  filter:node=>node.matches('span.md-literal-dollar')&&!node.childElementCount&&node.textContent==='$',
  replacement:()=>'\\$'
})
converter.addRule('notionHighlight',{filter:'mark',replacement:(content,node)=>{
  const tone=Array.from((node as HTMLElement).classList).find(cls=>/^notion-tone-(gray|brown|orange|yellow|green|blue|purple|pink|red)(_background)?$/.test(cls))
  return (tone?'<mark class="'+tone+'">':'<mark>')+content+'</mark>'
}})
converter.addRule('notionTask',{filter:node=>node.nodeName==='SPAN' && node.classList.contains('notion-task-marker'),
  replacement:(_,node)=>(node.textContent==='[x]'?'[x] ':'[ ] ')})
// Asterisks next to CJK punctuation or adjacent emphasis can become
// literal text. Only use attribute-free tags when Markdown failed validation.
converter.addRule('unambiguousEmphasis',{
  filter:node=>/^(STRONG|B|EM|I)$/.test(node.nodeName)&&(node.hasAttribute('data-linkgo-emphasis')||
    /LINKGOMATH[a-f0-9]{32}\d+Z/.test(node.textContent||'')),
  replacement:(content,node)=>/^(STRONG|B)$/.test(node.nodeName)?'<strong>'+content+'</strong>':'<em>'+content+'</em>'
})
converter.keep(['u','mark','sup','sub','del'])
// Retaining the outerHTML of a superscript would embed a raw A tag,
// which the Markdown renderer (correctly) treats as literal input.
converter.addRule('linkedInline',{
  filter:node=>node.matches('sup,sub,u,del,mark')&&!!node.querySelector('a[href],img,code,[data-lg-anchor]')&&!node.matches('mark[class^="notion-tone-"]'),
  replacement:(content,node)=>'<'+node.nodeName.toLowerCase()+'>'+content+'</'+node.nodeName.toLowerCase()+'>'
})

// Blank lines alone do not separate same-kind Markdown lists. Alternate
// the marker on adjacent lists without touching indented children or code.
const alternateLists=new WeakSet<Element>()
converter.addRule('separateLists',{
  filter:node=>{
    if(!node.matches('ol,ul'))return false
    let prev=node.previousSibling
    while(prev&&(prev.nodeType===8||prev.nodeType===3&&!prev.textContent?.trim()))prev=prev.previousSibling
    if(prev&&prev.nodeName===node.nodeName&&!alternateLists.has(prev as Element))alternateLists.add(node)
    return true
  },
  replacement:(content,node)=>{
    const rows=!alternateLists.has(node)?content:node.nodeName==='OL'?content.replace(/^(\d{1,9})\.(?= )/gm,'$1)'):content.replace(/^-(?= )/gm,'+')
    // A nested ordered list starting above 1 cannot interrupt a paragraph.
    // A trailing text node after a child list must return to its parent.
    const tight=node.parentNode?.nodeName==='LI'&&node.parentNode.lastChild===node&&
      (node.nodeName!=='OL'||(node as HTMLOListElement).start===1)
    return tight?'\n'+rows:'\n\n'+rows+'\n\n'
  }
})

// Highlighted code often arrives as rows of tokens. Flatten the code only
// after restoring its line boundaries; a pre by itself is not a Turndown fence.
function clipboardCode(pre:HTMLPreElement){
  for(const ui of pre.querySelectorAll('button,script,style,.line-numbers-rows,.hljs-button,.copy-code-btn,.code-snippet__line-index,.code-snippet__line-number,.code-snippet__line-numbers,.hljs-ln-numbers,.linenumber,.line-number,.code-copy-btn'))ui.remove()
  const codes=Array.from(pre.querySelectorAll(':scope > code'))
  const language=[pre,...codes].map(el=>el.getAttribute('data-lang')||el.getAttribute('data-language')||
    /(?:^|\s)(?:language-|lang-|code-snippet__)([\w+#-]+)(?:\s|$)/.exec(el.className)?.[1]).find(Boolean)
  for(const br of pre.querySelectorAll('br'))br.replaceWith('\n')
  // Resolve nested row wrappers inside out. A selection may begin or end
  // halfway through a row, leaving real text outside the line elements.
  const selector='div,p,ol,ol>li,tr,.line,.code-line,.hljs-ln-line,.token-line,.cm-line,.CodeMirror-line,.view-line'
  const rows=new Set(pre.querySelectorAll(selector))
  if(codes.length>1&&Array.from(pre.childNodes).every(n=>n.nodeName==='CODE'||!n.textContent?.trim())){
    for(const code of codes)rows.add(code)
  }
  const parents=new Set<Element>(Array.from(rows,n=>n.parentElement!))
  for(const parent of [pre,...pre.querySelectorAll('*')].reverse()){
    if(!parents.has(parent))continue
    const lines:string[]=[]
    let run=''
    const flush=()=>{
      if(run.trim())lines.push(run.replace(/^\n|\n$/g,''))
      run=''
    }
    for(const child of parent.childNodes){
      if(rows.has(child as Element)){
        flush()
        lines.push(child.textContent?.replace(/\n$/,'')||'')
      }else run+=child.textContent||''
    }
    flush()
    parent.textContent=lines.join('\n')
  }
  const value=pre.textContent
  const code=document.createElement('code')
  if(language&&/^[\w+#-]{1,40}$/.test(language))code.className='language-'+language
  code.textContent=value.replace(/\u00a0/g,' ')
  pre.replaceChildren(code)
}

// Some editors copy the CODE element without its outer PRE. An inline
// Markdown code span folds newlines into spaces, so restore standalone
// examples as blocks and keep explicit breaks in the middle of prose.
export function normalizeClipboardCode(root:DocumentFragment){
  clipboardSamples(root)
  clipboardStyles(root)
  for(const pre of root.querySelectorAll('pre'))clipboardCode(pre)
  for(const code of root.querySelectorAll('code')){
    if(code.closest('pre')||code.parentElement?.closest('code')||code.querySelector('img,video,audio,a[href]'))continue
    if(!code.textContent.includes('\n')&&!code.querySelector('br,div,p,.line,.code-line,.hljs-ln-line,.token-line,.cm-line,.CodeMirror-line,.view-line'))continue
    const container=code.parentElement
    const alone=container?.matches('p')&&container.children.length===1&&
      Array.from(container.childNodes).every(n=>n===code||n.nodeType===8||!n.textContent?.trim())
    const betweenBlocks=(!container||container.matches('div,section,article,li,blockquote,td,th,details'))&&
      [code.previousSibling,code.nextSibling].every((neighbour,index)=>{
        while(neighbour&&(neighbour.nodeType===8||neighbour.nodeType===3&&!neighbour.textContent?.trim())){
          neighbour=index===0?neighbour.previousSibling:neighbour.nextSibling
        }
        return !neighbour||neighbour instanceof Element&&neighbour.matches('p,div,section,article,h1,h2,h3,h4,h5,h6,ol,ul,blockquote,pre,table,hr,figure')
      })
    const pre=root.ownerDocument.createElement('pre')
    const block=alone||betweenBlocks
    if(block)(alone?container!:code).replaceWith(pre)
    pre.append(block?code:code.cloneNode(true))
    clipboardCode(pre)
    if(block)continue
    const inline=root.ownerDocument.createDocumentFragment()
    for(const [i,line] of pre.textContent.split('\n').entries()){
      if(i)inline.append(root.ownerDocument.createElement('br'))
      if(line){
        const span=root.ownerDocument.createElement('code')
        span.textContent=line
        inline.append(span)
      }
    }
    code.replaceWith(inline)
  }
}

// Keep technical samples inside any surrounding emphasis or hyperlinks.
// A code run wrapped around an anchor would turn the link syntax into text.
function clipboardSamples(root:DocumentFragment){
  // Some sites put links or formatting *inside* inline CODE. Markdown
  // cannot parse links inside backticks. Move the code down to text runs
  // while leaving genuine source blocks to the line-aware code importer.
  for(const code of root.querySelectorAll('code')){
    if(code.closest('pre')||code.parentElement?.closest('code')||
      !code.querySelector('a[href],b,strong,em,i,del,u,sub,sup,mark')||
      code.textContent.includes('\n')||code.querySelector('br,div,p,img,video,audio,.line,.code-line,.token-line'))continue
    const sample=document.createElement('samp')
    sample.append(...code.childNodes)
    code.replaceWith(sample)
  }
  for(const sample of root.querySelectorAll<HTMLElement>('kbd,samp,tt,var,ins,span[style],span.inline-code')){
    if(sample.closest('pre,code,.katex,mjx-container,.MathJax,math,[data-tex],[data-formula],[data-latex]'))continue
    if(sample.matches('kbd')&&sample.querySelector('kbd')){
      sample.replaceWith(...sample.childNodes)
      continue
    }
    if(sample.tagName==='SPAN'&&!sample.classList.contains('inline-code')&&
      !/(?:^|,)\s*["']?(?:monospace|ui-monospace|consolas|menlo|monaco|courier new|sfmono-regular)["']?\s*(?:,|$)/i.test(sample.style.fontFamily))continue
    const tag=sample.tagName==='VAR'?'em':sample.tagName==='INS'?'u':'code'
    if(tag==='code'&&sample.querySelector('img,video,audio,table,pre,div,p'))continue
    if(tag==='code'&&sample.querySelector('a,em,i,strong,b,u,del,mark,sub,sup,kbd,samp,code')){
      const walker=document.createTreeWalker(sample,NodeFilter.SHOW_TEXT)
      const runs:Text[]=[]
      while(walker.nextNode()){
        const run=walker.currentNode as Text
        if(run.data.trim()&&!run.parentElement?.closest('code,pre'))runs.push(run)
      }
      for(const run of runs){
        const code=document.createElement('code')
        run.replaceWith(code)
        code.append(run)
      }
    }else{
      const inner=document.createElement(tag)
      inner.append(...sample.childNodes)
      sample.append(inner)
    }
    if(sample.tagName!=='SPAN')sample.replaceWith(...sample.childNodes)
  }
}

// Translate common desktop editor styles before sanitizing inline CSS.
export function clipboardStyles(root:DocumentFragment){
  for(const span of root.querySelectorAll<HTMLElement>('span[style],td[style],th[style]')){
    if(!span.textContent?.trim()||span.closest('pre,code,.katex,mjx-container,.MathJax,math,[data-tex],[data-formula],[data-latex]')||
      span.querySelector('img,table,pre,div,p'))continue
    const style=span.style
    const decoration=style.textDecoration+' '+style.textDecorationLine
    function wrap(tag:string,selector=tag){
      if(span.closest(selector)||span.querySelector(selector))return
      const inner=document.createElement(tag)
      inner.append(...span.childNodes)
      span.append(inner)
    }
    if(style.fontWeight==='bold'||Number(style.fontWeight)>=600)wrap('strong','strong,b')
    if(style.fontStyle==='italic')wrap('em','em,i')
    if(decoration.includes('line-through'))wrap('del','del,s')
    if(decoration.includes('underline')&&!span.closest('a'))wrap('u')
    if(span.tagName==='SPAN'&&style.verticalAlign==='super')wrap('sup','sup,sub')
    if(span.tagName==='SPAN'&&style.verticalAlign==='sub')wrap('sub','sup,sub')
  }
  // Join adjacent syntax-highlight tokens before serializing backticks.
  for(const code of root.querySelectorAll('code')){
    if(code.closest('pre'))continue
    let span=code.parentElement
    while(span?.matches('span')&&span.childNodes.length===1&&!span.hasAttribute('data-lg-anchor')){
      span.replaceWith(code)
      span=code.parentElement
    }
    const prev=code.previousSibling
    if(prev?.nodeName==='CODE'&&!code.childElementCount&&!(prev as Element).childElementCount&&
      !code.textContent.includes('\n')&&!prev.textContent?.includes('\n')){
      prev.appendChild(root.ownerDocument.createTextNode(code.textContent))
      code.remove()
    }
  }
}

// The caller can pass an owned, inert template to avoid serializing and
// reparsing a whole article after localizing the clipboard images.
export function clipboardTemplate(html:string|HTMLTemplateElement){
  if(typeof html!=='string')return html
  const fragment=document.createElement('template')
  fragment.innerHTML=html
  return fragment
}

export function sourceEditorSelection(root:DocumentFragment){
  // A rendered article may embed CodeMirror as one of its examples.
  // Its text/plain fallback has no headings, links or original image data.
  return !!root.querySelector('.cm-line,.CodeMirror-line,.view-lines .view-line,.cledit-section,.HyperMD-codeblock')&&
    !root.querySelector('p,h1,h2,h3,h4,h5,h6,pre:not(.CodeMirror-line),table,ol,ul,blockquote,figure,img,picture,a[href],[role=heading],[data-block-type],[data-type="code-block"],.ql-code-block-container,ne-card')
}

export const clipboardImageFields=['data-original','data-actualsrc','data-original-src','data-origin-src','data-original-url','data-actual-src','data-src','data-lazy-src','data-lazyload','data-lazy','data-echo','data-url','src']
// Commas inside a data URI or a CDN resize query belong to the URL.
// Only a trailing comma or one following a descriptor ends a candidate.
function responsiveUrls(set:string,largestFirst:boolean){
  const ranked:{src:string,weight:number}[]=[]
  let i=0
  while(i<set.length){
    while(i<set.length&&/[\s,]/.test(set[i]))i++
    const start=i
    while(i<set.length&&!/\s/.test(set[i]))i++
    const token=set.slice(start,i)
    if(!token)break
    if(token.endsWith(',')){
      ranked.push({src:token.replace(/,+$/,''),weight:1})
      continue
    }
    const end=set.indexOf(',',i)
    const descriptor=set.slice(i,end<0?set.length:end).trim()
    if(!descriptor||/^(?:\d+w|(?:\d*\.)?\d+x)$/.test(descriptor)){
      ranked.push({src:token,weight:parseFloat(descriptor)||1})
    }
    i=end<0?set.length:end+1
  }
  if(largestFirst)ranked.sort((a,b)=>b.weight-a.weight)
  return ranked.map(item=>item.src)
}

// Only prefer the largest variant when the caller can actually download
// it and try the others. Link-only imports keep the author's first choice.
export function* responsiveSources(image:Element,largestFirst=false){
  for(const el of [image,...(image.closest('picture')?.querySelectorAll('source')??[])]){
    for(const field of ['data-srcset','srcset']){
      const set=el.getAttribute(field)
      if(set)yield* responsiveUrls(set,largestFirst)
    }
  }
}

export function clipboardImageSource(image:Element){
  const candidates=clipboardImageFields.map(name=>image.getAttribute(name)?.trim()||'').filter(Boolean)
  // Some web pages put only a one-pixel placeholder in src. Use an
  // explicit HTTP candidate if the original is a desktop-only reference.
  const first=candidates[0]||''
  if(first&&!/^(?:file:|blob:|cid:|data:|about:|javascript:)/i.test(first))return first
  for(const src of responsiveSources(image))candidates.push(src)
  return candidates.find(url=>/^(?:https?:)?\/\//i.test(url))||
    candidates.find(url=>/^data:image\//i.test(url))||candidates[0]||''
}

// Compare rendered content, not Markdown punctuation. A text-only comparison
// would miss an image moved between paragraphs or a heading turned into prose.
function pasteSignature(body:Element){
  // Marked encodes Chinese characters and spaces even in a relative
  // path. Compare that representation without touching the source path
  // used for matching files, or decoding a literal percent a second time.
  function address(raw:string|null){
    if(!raw)return raw
    try{return encodeURI(raw).replace(/%25/g,'%')}catch{return raw}
  }
  for(const box of body.querySelectorAll('.notion-task-marker'))box.textContent=box.textContent==='[x]'?'☑ ':'☐ '
  const captions=Array.from(body.querySelectorAll('img'),image=>{
    image.replaceWith('\ufffc'+address(image.getAttribute('src'))+'\ufffc')
    return image.alt.replace(/[\r\n]/g,' ')
  })
  const text=(node:Node)=>node.textContent?.replace(/\s+/g,'')
  // Equal text alone misses "**甲：**乙**丙**" attaching the emphasis
  // to 乙. Record spans by text offset, merging adjacent equivalent runs.
  const emphasis:number[][]=[]
  const anchors:[string,number][]=[]
  const links=new Map<number,{end:number,href:string}>()
  const hasAnchors=body.querySelector('span[data-lg-anchor]')
  if(hasAnchors||body.querySelector('b,strong,i,em,a[href],code,del,u,sup,sub,mark')){
    const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT|(hasAnchors?NodeFilter.SHOW_ELEMENT:0))
    let pos=0
    let lastLink:Element|null=null
    let start=0
    while(walker.nextNode()){
      const node=walker.currentNode
      if(node.nodeType===1){
        const id=(node as Element).getAttribute('data-lg-anchor')
        if(id)anchors.push([id,pos])
        continue
      }
      const length=text(node)?.length??0
      if(!length)continue
      const parent=node.parentElement
      const link=parent?.closest('a[href]')??null
      if(link){
        if(lastLink!==link)start=pos
        links.set(start,{end:pos+length,href:address(link.getAttribute('href'))!})
      }
      lastLink=link
      const style=(parent?.closest('strong,b')?1:0)+(parent?.closest('em,i')?2:0)+(parent?.closest('code')?4:0)+
        (parent?.closest('del')?8:0)+(parent?.closest('u')?16:0)+(parent?.closest('sup')?32:0)+
        (parent?.closest('sub')?64:0)+(parent?.closest('mark')?128:0)
      if(style&&!parent?.closest('pre')){
        const prev=emphasis.at(-1)
        if(prev&&prev[1]===pos&&prev[2]===style)prev[1]+=length
        else emphasis.push([pos,pos+length,style])
      }
      pos+=length
    }
  }
  const blocks=Array.from(body.querySelectorAll('h1,h2,h3,h4,h5,h6,table,tr,td,th,pre,blockquote,ol,ul,li'),el=>{
    if(el.matches('ol,ul'))return [el.tagName,(el as HTMLOListElement).start,el.children.length]
    if(el.matches('table,tr'))return [el.tagName,el.children.length]
    if(el.matches('td,th')){
      const cell=el as HTMLTableCellElement
      return [el.tagName,cell.rowSpan,cell.colSpan,cell.getAttribute('align'),text(el)]
    }
    return [el.tagName,el.tagName==='PRE'?el.textContent.replace(/\n$/,''):text(el)]
  })
  return {lines:articleLines(body),emphasis,anchors,captions,blocks,links}
}

// Report only the position, never article text or private image/link URLs.
function pasteDifference(expected:ReturnType<typeof pasteSignature>,actual:ReturnType<typeof pasteSignature>){
  function first(a:unknown[],b:unknown[]){
    for(let i=0;i<Math.max(a.length,b.length);i++){
      if(a[i]!==b[i]&&JSON.stringify(a[i])!==JSON.stringify(b[i]))return i
    }
    return -1
  }
  const caption=first(expected.captions,actual.captions)
  if(caption>=0)return '第 '+(caption+1)+' 张图片的说明'
  const line=first(expected.lines,actual.lines)
  if(line>=0)return '正文第 '+(line+1)+' 行附近的文字或图片位置'
  const block=first(expected.blocks,actual.blocks)
  if(block>=0){
    const tag=String((expected.blocks[block]??actual.blocks[block])[0])
    const label:Record<string,string>={OL:'有序列表',UL:'无序列表',LI:'列表项',PRE:'代码块',BLOCKQUOTE:'引用',
      TABLE:'表格',TR:'表格行',TH:'表头单元格',TD:'表格单元格'}
    const index=expected.blocks.slice(0,block).filter(row=>row[0]===tag).length+1
    return '第 '+index+' 个'+(label[tag]??tag+' 标题')
  }
  const style=first(expected.emphasis,actual.emphasis)
  if(style>=0)return '第 '+(style+1)+' 处行内格式'
  const anchor=first(expected.anchors,actual.anchors)
  if(anchor>=0)return '第 '+(anchor+1)+' 个页内锚点'
  // Allow extra GFM auto-links without losing or moving an existing link.
  let index=0
  for(const [start,link] of expected.links){
    index++
    const found=actual.links.get(start)
    if(found?.end!==link.end||found.href!==link.href)return '第 '+index+' 个链接'
  }
}

function verifiedMarkdown(clean:string,source:string){
  const expected=pasteSignature(cleanBodyElement(clean))
  const difference=(value:string)=>pasteDifference(expected,pasteSignature(renderMarkdownElement(value,new Map())))
  const problem=difference(source)
  if(!problem)return source
  // Text such as a literal <tag>, ~~ or a pipe-separated line can be
  // mistaken for markup. Escape punctuation in text runs only on retry.
  const body=cleanBodyElement(clean)
  const emphasis=body.querySelectorAll('strong,b,em,i')
  if(emphasis.length){
    for(const el of emphasis)if(!el.closest('table,details,u,del,sup,sub'))el.setAttribute('data-linkgo-emphasis','')
    const formatted=converter.turndown(body.innerHTML)
    if(!difference(formatted))return formatted
  }
  const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT)
  const prefix='LGCHAR'+crypto.randomUUID().replaceAll('-','')
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(!node.parentElement?.closest('pre,code,table,details,u,del,sup,sub'))
      node.data=node.data.replace(/[!-/:-@[-\x60{-~]/g,x=>prefix+x.charCodeAt(0)+'Z')
  }
  const retry=converter.turndown(body.innerHTML).replace(new RegExp(prefix+'(\\d+)Z','g'),'&#$1;')
  if(!difference(retry))return retry
  throw Error(problem+'未能完整还原，请检查原文对应位置后重试。')
}

export function pastedMarkdown(html:string|HTMLTemplateElement,sourceUrl?:string,plainText?:string,verify=false){
  const fragment=clipboardTemplate(html)
  for(const node of fragment.content.querySelectorAll('[role="heading"][aria-level]')){
    const level=node.getAttribute('aria-level')!
    if(!/^[1-6]$/.test(level))continue
    const heading=document.createElement('h'+level)
    if(node.id)heading.id=node.id
    heading.append(...node.childNodes)
    node.replaceWith(heading)
  }
  // Some source editors copy highlighted spans as HTML, but put the actual Markdown in text/plain.
  const clipboard=fragment.content
  normalizeClipboardMath(clipboard)
  // Authors sometimes leave an empty heading at the end of a section.
  // Only drop empty shells, never an image, equation or named section.
  for(const heading of clipboard.querySelectorAll('h1,h2,h3,h4,h5,h6')){
    if(!heading.textContent?.replace(/[\s\u200b\ufeff]/g,'')&&!heading.querySelector('img,math,svg,[data-formula],[data-tex],[data-latex]'))heading.remove()
  }
  if(plainText && (sourceEditorSelection(clipboard) || !clipboard.querySelector('h1,h2,h3,h4,h5,h6,img,table,ol,ul,pre,a[href],blockquote,figure,picture,[data-block-type]'))
    && /^ {0,3}#{1,6}[ \t]+\S/m.test(plainText)){
    return plainText.replace(/\r\n?/g,'\n')
  }
  // Preserve block boundaries before sanitizing tags that have no styling in LinkGo.
  normalizeClipboardTables(clipboard)
  restoreClipboardLists(clipboard)
  normalizeListStarts(clipboard)
  const origin=fragment.content.querySelector('base[href]')?.getAttribute('href')||sourceUrl
  const base=origin && /^https?:\/\//i.test(origin)?origin:undefined
  restoreArticleAnchors(clipboard,base)
  splitArticleCards(clipboard)
  for(const block of fragment.content.querySelectorAll('section,article,header,main,figure,figcaption')){
    const div=document.createElement('div')
    div.append(...block.childNodes)
    block.replaceWith(div)
  }
  for(const node of fragment.content.querySelectorAll('img,a[href]')){
    const image=node.tagName==='IMG'
    const attr=image?'src':'href'
    const src=image?clipboardImageSource(node):node.getAttribute(attr)
    if(!src)continue
    if(!image&&src.startsWith('#')&&articleAnchorId.test(src.slice(1)))continue
    if(image && /^\/_linkgo\/files\/image\/[\da-f-]+$/.test(src)){
      node.setAttribute(attr,src)
      continue
    }
    try {
      const url=new URL(src.startsWith('//')?'https:'+src:src,base)
      if(url.username||url.password)node.removeAttribute(attr)
      else if(['https:','http:'].includes(url.protocol))node.setAttribute(attr,url.href)
    } catch { /* Relative paths require a source URL from the clipboard. */ }
  }
  normalizeClipboardTasks(clipboard)
  normalizeClipboardCode(clipboard)
  for(const node of clipboard.querySelectorAll('s,strike')){
    if(node.closest('pre,code'))continue
    const del=document.createElement('del')
    del.append(...node.childNodes)
    node.replaceWith(del)
  }
  // WeChat frequently wraps a spacer in <strong><br></strong>. Emphasis
  // around just a line break becomes literal asterisks in Markdown.
  for(const run of clipboard.querySelectorAll('strong,b,em,i')){
    if(!run.closest('pre,code')&&!run.textContent?.trim()&&run.querySelector('br')&&
      !run.querySelector('img,math,svg,[data-tex],[data-formula],[data-latex]'))run.replaceWith(...run.childNodes)
  }
  // The clipboard may contain both the typeset view and the original TeX.
  // Restore each formula once before Turndown can escape its math syntax.
  const protectedMath:{tex:string,html:boolean}[]=[]
  let prefix=''
  function protect(tex:string,owner:Element|null){
    prefix||='LINKGOMATH'+crypto.randomUUID().replaceAll('-','')
    const html=!!owner?.closest('table,details')
    return prefix+(protectedMath.push({tex,html})-1)+'Z'
  }
  function protectExpression(tex:string,display:boolean,owner:Element){
    const wrapped=formulaPattern.exec(tex)
    if(wrapped&&wrapped[0]===tex){
      display||=isDisplay(tex)
      tex=wrapped.slice(1).find(Boolean)!.trim()
    }
    if(display||tex.includes('\n'))return protect('$$'+tex+'$$',owner)
    // A literal dollar inside TeX would terminate a dollar-delimited run.
    return protect(tex.includes('$')?'\\('+tex+'\\)':'$'+tex+'$',owner)
  }
  for(const script of fragment.content.querySelectorAll<HTMLScriptElement>('script[type^="math/tex"]')){
    if(script.closest('pre,code'))continue
    const tex=script.textContent.trim()
    if(!tex)continue
    const display=/mode\s*=\s*display/i.test(script.type)
    const output=script.previousElementSibling
    if(output?.matches('.MathJax,.MathJax_Display,.mjx-chtml,mjx-container')&&(script.previousSibling===output||!script.previousSibling?.textContent?.trim())){
      if(output.previousElementSibling?.matches('.MathJax_Preview'))output.previousElementSibling.remove()
      output.remove()
    }
    script.replaceWith(protectExpression(tex,display,script))
  }
  for(const formula of fragment.content.querySelectorAll('.katex,mjx-container,.MathJax,math,[data-formula],[data-latex],[data-tex]')){
    if(!fragment.content.contains(formula)||formula.closest('pre,code'))continue
    const annotation=formula.querySelector('annotation[encoding="application/x-tex"]')
    const tex=annotation?.textContent.trim()||formula.getAttribute('data-formula')?.trim()||
      formula.getAttribute('data-latex')?.trim()||formula.getAttribute('data-tex')?.trim()
    if(!tex)continue
    const block='.katex-display,.MathJax_Display,[display="true"],[display="block"]'
    formula.replaceWith(protectExpression(tex,!!(formula.closest(block)||annotation?.closest(block)),formula))
  }
  // The sanitizer drops MathML entirely. Do not report a successful paste
  // when an expression has neither a usable representation nor a fallback.
  for(const math of fragment.content.querySelectorAll('math')){
    if(!math.closest('pre,code')&&(math.children.length||math.textContent.trim())){
      throw Error('选区中有无法完整还原的数学公式，请复制该公式的 TeX 源码或图片。')
    }
  }
  const walker=document.createTreeWalker(fragment.content,NodeFilter.SHOW_TEXT)
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(!node.parentElement?.closest('pre,code'))node.data=node.data.replace(formulas(),match=>protect(match,node.parentElement))
  }
  const clean=cleanBody(fragment.innerHTML)
  let source=converter.turndown(clean)
  if(verify)source=verifiedMarkdown(clean,source)
  if(!prefix)return source
  return source.replace(new RegExp(prefix+'(\\d+)Z','g'),(token,index,offset)=>{
    let {tex,html}=protectedMath[Number(index)]
    // A dollar directly before a digit is a currency delimiter to the
    // parser. Keep both surrounding words and the number unmodified.
    if(tex.startsWith('$')&&!tex.startsWith('$$')&&/\d/.test(source.charAt(offset+token.length))){
      tex='\\('+tex.slice(1,-1)+'\\)'
    }
    return html?escapeHtml(tex):tex
  })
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

type Range={from:number,to:number}
// The parser includes a masked CR in the end of reference definitions.
// Do not leave an orphan LF when a now-unused definition is removed.
export function referenceSpan(source:string,{from,to}:Range){
  return {from,to:source[to-1]==='\r'&&source[to]==='\n'?to-1:to}
}
type PictureRange=Range&{address?:Range,html?:boolean,reference?:string,linkEnd?:number,wrapper?:Range&{href:string}}

// Markdown and the HTML retained for merged cells and disclosures can
// coexist. Map them in one pass, in the same order as the rendered images.
export function sourcePictures(source:string,tree=markdownParser.parse(source)){
  const pictures:PictureRange[]=[]
  const definitions=new Map<string,Range&{address?:Range}>()
  const linked=new Map<string,(Range&{image?:number,labelEnd:number})[]>()
  const textLinks:(Range&{address:Range,labelEnd:number})[]=[]
  tree.iterate({enter(node){
    const {name,from,to}=node
    if(name==='HTMLBlock'){
      for(const image of renderedBlockPictures(source,node))pictures.push({...image,html:true})
      return false
    }
    if(name!=='Image'&&name!=='Link'&&name!=='LinkReference')return
    const label=node.node.getChild('LinkLabel')
    const explicit=label&&source.slice(label.from+1,label.to-1)
    if(name==='LinkReference'){
      if(explicit&&!definitions.has(referenceKey(explicit)))definitions.set(referenceKey(explicit),{...referenceSpan(source,node),address:linkDestination(node.node)??undefined})
      return false
    }
    const address=linkDestination(node.node)
    const reference=address?undefined:referenceKey(explicit||source.slice(from+(name==='Image'?2:1),(label?.from??to)-1),node.node)
    if(name==='Link'){
      if(reference){
        const image=node.node.getChild('Image')
        const sole=image&&from+1===image.from&&source[image.to]===']'
        if(!linked.has(reference))linked.set(reference,[])
        linked.get(reference)!.push({from,to,labelEnd:(label?.from??to)-1,...(sole?{image:image.from}:{})})
      }else if(address){
        const end=node.node.getChildren('LinkMark')[1]
        const image=node.node.getChild('Image')
        if(end&&(!image||image.from!==from+1||image.to!==end.from))textLinks.push({from,to,address,labelEnd:end.from})
      }
      return
    }
    const parent=node.node.parent
    const link=parent?.name==='Link'&&parent.from+1===from&&source[to]===']'?linkDestination(parent):undefined
    const wrapper=parent&&link?{from:parent.from,to:parent.to,href:source.slice(link.from,link.to).replace(/^<(.+)>$/,'$1')}:undefined
    // A text link may wrap one or more images. A forum cannot put an
    // anchor inside that link, so remember where a sibling link can go.
    let enclosing=parent
    while(enclosing&&enclosing.name!=='Link')enclosing=enclosing.parent
    const linkEnd=!wrapper&&enclosing?enclosing.to:undefined
    pictures.push({from,to,address:address??undefined,reference,wrapper,linkEnd})
    return false
  }})
  // Lezer also recognizes undefined shortcuts like literal "![example]".
  const resolved=pictures.filter(item=>!item.reference||definitions.has(item.reference))
  const used=new Set(resolved.map(item=>item.reference))
  const obsolete:Range[]=Array.from(definitions,([id,range])=>used.has(id)&&!linked.has(id)?[range]:[]).flat()
  return {pictures:resolved,obsolete,definitions,linked,textLinks}
}

export function replacePictures(source:string,plan:ReturnType<typeof sourcePictures>,images:readonly (HTMLImageElement|{missing:string})[]){
  const edits=plan.obsolete.map(range=>({...range,insert:''}))
  plan.pictures.forEach(({from,to,address,html},index)=>{
    const image=images[index]
    if('missing' in image){
      const marker=missingPicture(image.missing)
      edits.push({from,to,insert:html?escapeHtml(marker):pictureLabel(marker)})
      return
    }
    const src=image.getAttribute('src')||''
    if(html){
      edits.push({from,to,insert:pictureTag(src,image.alt)})
    }else{
      // Leave an author's existing public link byte-for-byte intact when
      // no local copy replaced it, including angle brackets and entities.
      if(address&&/^https:\/\//i.test(src)&&markdownFileAddress(source.slice(address.from,address.to))===src)return
      // Markdown escaping preserves literal parentheses in an object key.
      // Replacing them with %28/%29 can invalidate a signed image URL.
      const dest=escapeAddress(src).replace(/[()]/g,'\\$&')
      if(address)edits.push({from:address.from,to:address.to,insert:dest})
      else edits.push({from,to,insert:'!['+pictureLabel(image.alt)+']('+dest+')'})
    }
  })
  const parts:string[]=[]
  let cursor=0
  for(const {from,to,insert} of edits.sort((a,b)=>a.from-b.from)){
    parts.push(source.slice(cursor,from),insert)
    cursor=to
  }
  return parts.join('')+source.slice(cursor)
}

// Preserve authored whitespace and heading syntax. Only image destinations need to change in transit.
export function distributionMarkdown(source:string|undefined,html:string|HTMLTemplateElement){
  // Delivery already has the sanitized, marked template. Read directly from
  // it on the common path. Only the fallback converter needs a mutable copy.
  const fallback=()=>pastedMarkdown(typeof html==='string'?html:html.innerHTML,undefined,undefined,true)
  if(source===undefined)return fallback()
  source=protectTableCells(source)
  const fragment=clipboardTemplate(html)
  const images=Array.from(fragment.content.querySelectorAll('img'))
  if(!images.length)return source
  const plan=sourcePictures(source)
  if(plan.pictures.length!==images.length)return fallback()
  const marked=replacePictures(source,plan,images)
  const reorder=plan.pictures.some((picture,i)=>i>0&&picture.from<plan.pictures[i-1].from)
  if(!reorder&&!/<figure[\s>]/i.test(marked))return marked
  // Keep working Markdown outside the group byte-for-byte, including
  // fences with HTML samples. Convert uploaded, sanitized images only.
  const parts:string[]=[]
  let cursor=0
  markdownParser.parse(marked).iterate({enter({name,from,to,node}){
    if(name!=='HTMLBlock')return
    const block=marked.slice(from,to)
    if(reorder&&/<table[\s>]/i.test(block)){
      const ordered=orderPictureTables(block)
      if(ordered!==block){
        parts.push(marked.slice(cursor,from),ordered)
        cursor=to
        return
      }
    }
    if(node.parent?.name!=='Document'||!figureBlock(block))return
    const converted=pastedMarkdown(cleanBody(block),undefined,undefined,true)
    const before=marked.slice(cursor,from)
    parts.push(before)
    const eol=before.endsWith('\r\n')||block.endsWith('\r')?'\r\n':'\n'
    if(before.trim()&&!/\n\s*\n$/.test(before))parts.push(eol)
    parts.push(converted.replace(/\r?\n/g,eol))
    if(block.endsWith('\r'))parts.push('\r')
    cursor=to
  }})
  return cursor?parts.join('')+marked.slice(cursor):marked
}

// Old Notion imports can contain a full editor subtree in every cell. Work
// after replacing image URLs, on the outgoing copy only. A pipe table has
// exactly one header row and cannot express spans or multiple paragraphs.
function deliveryTable(html:string){
  if(/<(?:caption|colgroup|tfoot)\b/i.test(html))return html
  const root=cleanBodyElement(html)
  const table=root.querySelector('table')
  if(!table||root.firstElementChild!==table||root.childElementCount!==1||table.querySelector('table'))return html
  const notion=table.querySelector('.notion-table-cell')
  if(notion)unwrapNotionCells(table)
  const multiline=table.querySelector('pre,br,ol,ul,details,h1,h2,h3,h4,h5,h6')
  const markdown=!multiline&&plainTableMarkdown(table,cell=>{
    // Preserve TeX delimiters and commands rather than escaping them as prose.
    if(hasFormula(cell.innerHTML))return pastedMarkdown(cell.innerHTML)
    if(!cell.childElementCount)return converter.escape(escapeHtml(cell.textContent)).replaceAll('~','\\~')
    return converter.turndown(cell)
  })
  if(markdown){
    const copy=renderMarkdownElement(markdown,new Map())
    const sent=copy.querySelector('table')
    // A literal pipe, link, or piece of code can change meaning in a cell.
    // Validate each candidate independently so a complex neighbour stays intact.
    if(sent&&copy.childElementCount===1&&tableContents(table)===tableContents(sent)&&
      !pasteDifference(pasteSignature(table.cloneNode(true) as Element),pasteSignature(sent)))return markdown
  }
  // Even a merged Notion table can shed its empty editor handles.
  if(notion){
    const compact=table.outerHTML.replace(/\r?\n/g,'&#10;')
    if(compact.length<html.length)return compact
  }
  return html
}

export function compactDeliveryTables(source:string){
  if(!/<table[\s>]/i.test(source))return source
  const parts:string[]=[]
  let cursor=0
  markdownParser.parse(source).iterate({enter({name,node,from,to}){
    if(name!=='HTMLBlock'||node.parent?.name!=='Document'||from&&source[from-1]!=='\n')return
    const block=source.slice(from,to)
    if(!/^<table[\s>]/i.test(block))return
    const tables:string[]=[]
    let end=0
    for(const match of block.matchAll(/<table(?=[\s>])[\s\S]*?<\/table\s*>/gi)){
      if(block.slice(end,match.index).trim()||/<table[\s>]/i.test(match[0].slice(1)))return
      tables.push(match[0])
      end=match.index+match[0].length
    }
    if(block.slice(end).trim())return
    const converted=tables.map(deliveryTable)
    if(converted.every((value,i)=>value===tables[i]))return
    const before=source.slice(cursor,from)
    parts.push(before)
    // Unlike HTML, a Markdown table cannot interrupt the preceding paragraph.
    const eol=before.endsWith('\r\n')||source[to-1]==='\r'?'\r\n':'\n'
    if(before.trim()&&!/\n\s*\n$/.test(before))parts.push(eol)
    parts.push(converted.join('\n\n').replace(/\r?\n/g,eol))
    if(source[to-1]==='\r')parts.push('\r')
    cursor=to
  }})
  return cursor?parts.join('')+source.slice(cursor):source
}

// Raw HTML has no Markdown math tokens. Find its exact position in the
// original render before reading the corresponding converted block. A GFM
// table or fenced HTML example earlier in the document must not shift it.
function spliceHtmlMath(source:string,converted:DocumentFragment){
  if(!/<(?:table|details|figure|h[1-6])[\s>]/i.test(source))return source
  const edits:Range[]=[]
  markdownParser.parse(source).iterate({enter({name,from,to}){
    if(name!=='HTMLBlock')return
    const block=source.slice(from,to)
    if(articleHtmlBlock(block)&&hasFormula(block))edits.push({from,to})
  }})
  if(!edits.length)return source
  const selector='table,details,figure,h1,h2,h3,h4,h5,h6'
  const before=renderMarkdownElement(source,new Map()).querySelectorAll(selector)
  const after=converted.querySelectorAll(selector)
  if(before.length!==after.length)return
  const parts:string[]=[]
  let cursor=0,index=0
  for(const {from,to} of edits){
    const block=cleanBodyElement(source.slice(from,to))
    // Only rewrite complete blocks. If the parsers disagree about boundaries,
    // the caller falls back to a verified conversion of the rendered document.
    if(!block.children.length||Array.from(block.childNodes).some(n=>n.nodeType===3&&n.textContent?.trim()))return
    const nodes:string[]=[]
    for(const el of block.children){
      if(!el.matches(selector))return
      while(index<before.length&&!before[index].isEqualNode(el))index++
      const result=after[index]
      if(!result||result.tagName!==el.tagName||result.querySelector('.article-formula'))return
      nodes.push(cleanBody(result.outerHTML).replace(/\r?\n/g,'&#10;'))
      index+=1+el.querySelectorAll(selector).length
    }
    parts.push(source.slice(cursor,from),nodes.join(''))
    cursor=to
  }
  return parts.join('')+source.slice(cursor)
}

// Keep formula offsets in the original Markdown, excluding literal examples.
export function* markdownFormulaRanges(source:string,tree=markdownParser.parse(source)){
  const protectedRanges:{from:number,to:number}[]=[]
  tree.iterate({enter(node){
    // Marked unescapes square brackets in a link label before tokenizing
    // its contents. A citation like [\[1\]](#note) is not display math.
    let linkBracket=false
    if(node.name==='Escape'&&/[\[\]]/.test(source[node.from+1])){
      for(let parent=node.node.parent;parent;parent=parent.parent){
        if(parent.name==='Link'){linkBracket=true;break}
      }
    }
    if(['FencedCode','CodeBlock','InlineCode','URL','LinkTitle','Image','LinkReference','HTMLBlock','HTMLTag','CommentBlock','Comment'].includes(node.name)||
      linkBracket){
      protectedRanges.push({from:node.from,to:node.to})
      return false
    }
  }})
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
  // Mask escaped dollars and literal backslash pairs without shifting
  // offsets. Rejecting a match afterwards would let a literal \\( consume
  // the next real expression. An odd final slash still opens a delimiter.
  yield* expressions(source.replace(/\\[\\$]/g,'..'))
}

// OSC's Markdown preview leaves TeX delimiters visible. Splice only the math
// tokens that were rendered, retaining fenced code, tables and list syntax.
export function renderedMathMarkdown(markdown:string|undefined,html:string){
  if(markdown===undefined)return distributionMarkdown(undefined,html)
  const template=clipboardTemplate(html)
  const source=spliceHtmlMath(protectTableCells(markdown),template.content)
  if(source===undefined)return distributionMarkdown(undefined,html)
  const replacements=Array.from(template.content.querySelectorAll('span.article-formula'))
  if(!replacements.length)return distributionMarkdown(source,html)
  const parts:string[]=[]
  let cursor=0,index=0
  for(const {start,length} of markdownFormulaRanges(source)){
    const span=replacements[index++]
    if(!span)return pastedMarkdown(html,undefined,undefined,true)
    const image=span.querySelector('img')
    // A native Markdown destination may only need the fragile displays
    // replaced. Keep untouched inline TeX and its original delimiters.
    if(!image&&span.textContent===source.slice(start,start+length))continue
    const text=image?'![数学公式]('+image.getAttribute('src')+')':Array.from(span.childNodes,node=>{
      // Only keep script tags generated by the formula renderer.
      const literal=(node.textContent||'').replace(/[&<>\\|*_~\[\]\x60$]/g,c=>'&#'+c.charCodeAt(0)+';')
      const tag=node.nodeName.toLowerCase()
      return tag==='sub'||tag==='sup'?'<'+tag+'>'+literal+'</'+tag+'>':literal
    }).join('')
    parts.push(source.slice(cursor,start),text)
    cursor=start+length
  }
  if(index!==replacements.length)return pastedMarkdown(html,undefined,undefined,true)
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
  return prepareMarkup(engine.parse(protectTableCells(source),{async:false}),images)
}
function prepareMarkup(raw:string,images:Map<string,string>){
  const body=cleanBodyElement(raw)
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

// Compare logical rows, ignoring whether an editor emitted an explicit
// THEAD. An image moved to another cell keeps its URL and global order.
function tableContents(table:HTMLTableElement){
  return JSON.stringify(Array.from(table.rows,row=>Array.from(row.cells,cell=>{
    const content=cell.querySelector('img')?cell.cloneNode(true) as Element:cell
    if(content!==cell)for(const image of content.querySelectorAll('img'))image.replaceWith('\ufffc')
    return [cell.tagName,cell.rowSpan,cell.colSpan,cell.getAttribute('align')?.toLowerCase(),articleLines(content)]
  })))
}

// Check all transformed blocks with one render. The comparison is positional:
// sets and counts miss repeated headings, code snippets and reordered assets.
export function checkConvertedMarkdown(expected:DocumentFragment,markdown:string,checkContent=true){
  const selector='h1,h2,h3,h4,h5,h6'
  if(!checkContent&&!expected.querySelector(selector))return
  const rendered=renderMarkdownElement(markdown,new Map())
  if(checkContent){
    const code=(node?:HTMLElement)=>node?.textContent.replace(/\r\n?/g,'\n').replace(/\n$/,'')
    const originalCode=expected.querySelectorAll('pre'),sentCode=rendered.querySelectorAll('pre')
    for(let i=0;i<Math.max(originalCode.length,sentCode.length);i++){
      if(code(originalCode[i])!==code(sentCode[i]))
        throw new Error('转换后第 '+(i+1)+' 个代码块的内容或缩进发生变化，请检查该处代码。')
    }
    const originalTables=expected.querySelectorAll('table'),sentTables=rendered.querySelectorAll('table')
    for(let i=0;i<Math.max(originalTables.length,sentTables.length);i++){
      if(!originalTables[i]||!sentTables[i]||tableContents(originalTables[i])!==tableContents(sentTables[i]))
        throw new Error('转换后第 '+(i+1)+' 张表格的内容或布局发生变化，请检查该处表格。')
    }
  }
  function headings(fragment:ParentNode){
    return Array.from(fragment.querySelectorAll(selector),node=>{
      const copy=node.cloneNode(true) as HTMLElement
      for(const image of copy.querySelectorAll('img'))image.replaceWith(image.alt)
      return node.tagName+' '+copy.textContent?.replace(/\s+/g,' ').trim()
    })
  }
  const before=headings(expected)
  const after=headings(rendered)
  for(let i=0;i<Math.max(before.length,after.length);i++){
    if(before[i]!==after[i])throw new Error('转换后第 '+(i+1)+' 个标题的层级或内容与原稿不一致，请检查该处标题格式。')
  }
  if(checkContent)checkDeliveryStructure(expected,rendered)
}

// Standalone diagnostic pages compare a source document with a marked-up
// payload; the image URLs there are intentionally different.
export function checkHeadingStructure(expected:DocumentFragment,markdown:string){
  checkConvertedMarkdown(expected,markdown,false)
}
