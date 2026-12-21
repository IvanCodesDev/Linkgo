import type {TokenizerAndRendererExtension} from 'marked'
import type {MarkdownConfig} from '@lezer/markdown'

// Do not import arbitrary page IDs into the application DOM. Markdown
// readers can use a normal span ID, while the studio resolves a scoped
// data attribute so that two previews never navigate each other.
export const articleAnchorId=/^lg-(?:ref-[a-f0-9]{12}|note)-\d+(?:-\d+)?$/
export const anchorToken:TokenizerAndRendererExtension={
  name:'articleAnchor',level:'inline',
  start(src){return src.indexOf('<span id="lg-')},
  tokenizer(src){
    const match=/^<span id="(lg-(?:ref-[a-f0-9]{12}|note)-\d+(?:-\d+)?)"><\/span>/.exec(src)
    if(match)return {type:'articleAnchor',raw:match[0],anchor:match[1]}
  },
  renderer(token){return '<span data-lg-anchor="'+token.anchor+'"></span>'}
}

// Marked otherwise interprets a single-word footnote as a reference URL.
// Its block pass collects definitions before inline references are read.
// Keep definitions in place so image numbering follows the article source.
type Note={id:string,label:string,refs:number}
const documents=new WeakMap<object,{notes:Map<string,Note>,count:number,inNote:boolean}>()
const prefixPattern=/^\[\^[\p{L}\p{N}_.:-]{1,100}\]:[ \t]*/u
// Keep source offsets for the editor, archive and uploader. Let Lezer parse
// nested blocks after removing only the note's four columns of indentation.
export const noteSyntax:MarkdownConfig={defineNodes:[{
  name:'ArticleNote',block:true,
  composite(_cx,line){
    if(line.next<0)return true
    if(line.indent<line.baseIndent+4)return false
    line.moveBaseColumn(line.baseIndent+4)
    return true
  }
}],parseBlock:[{
  name:'ArticleNote',
  endLeaf(_cx,line){return line.next===91&&prefixPattern.test(line.text.slice(line.pos))},
  parse(cx,line){
    if(line.next!==91||line.indent-line.baseIndent>=4)return false
    const prefix=prefixPattern.exec(line.text.slice(line.pos))
    if(!prefix)return false
    for(let i=1;i<cx.depth;i++)if(cx.parentType(i).name==='ArticleNote')return false
    cx.startComposite('ArticleNote',line.pos)
    line.moveBase(line.pos+prefix[0].length)
    return null
  }
}]}
export const noteDefinition:TokenizerAndRendererExtension={
  name:'noteDefinition',level:'block',
  start(src){
    const index=src.search(/\n {0,3}\[\^[\p{L}\p{N}_.:-]{1,100}\]:/u)
    return index<0?-1:index+1
  },
  tokenizer(src){
    const match=/^ {0,3}\[\^([\p{L}\p{N}_.:-]{1,100})\]:[ \t]*([^\n]*(?:\n(?: {4}| {0,3}\t)[^\n]*|\n {0,3}(?=\n))*)(?:\n|$)/u.exec(src)
    if(!match||!match[2].trim())return
    const doc=documents.get(this.lexer)??{notes:new Map<string,Note>(),count:0,inNote:false}
    if(doc.inNote)return
    documents.set(this.lexer,doc)
    const label=match[1]
    const note={id:'lg-note-'+(++doc.count),label,refs:0}
    if(!doc.notes.has(label))doc.notes.set(label,note)
    const body=match[2].replace(/\n(?: {4}| {0,3}\t)/g,'\n').replace(/^(?:[ \t]*\n)+/,'').trimEnd()
    const {state}=this.lexer
    const top=state.top
    // Reuse this lexer so links and images can reference definitions later
    // in the article. Keep nested parsing local to the note.
    doc.inNote=true
    state.top=true
    try{
      return {type:'noteDefinition',raw:match[0],note,tokens:this.lexer.blockTokens(body,[])}
    }finally{
      state.top=top
      doc.inNote=false
    }
  },
  renderer(token){
    const {id,label,refs}=token.note as Note
    const back=Array.from({length:refs},(_,i)=>' <a href="#'+id+'-'+(i+1)+'">↩'+(refs>1?i+1:'')+'</a>').join('')
    const mark='<span data-lg-anchor="'+id+'"></span><sup>['+label+']</sup>'
    const content=this.parser.parse(token.tokens!).trimEnd()
    const result=content.startsWith('<p>')?'<p>'+mark+' '+content.slice(3):'<p>'+mark+'</p>\n'+content
    if(!back)return result+'\n'
    return result.endsWith('</p>')?result.slice(0,-4)+back+'</p>\n':result+'\n<p>'+back.trimStart()+'</p>\n'
  }
}
export const noteReferencePattern=/^\[\^([\p{L}\p{N}_.:-]{1,100})\](?!\(|\[(?!\^))/u
export const noteReference:TokenizerAndRendererExtension={
  name:'noteReference',level:'inline',
  tokenizer(src){
    if(!src.startsWith('[^')||this.lexer.state.inLink)return
    const match=noteReferencePattern.exec(src)
    if(!match)return
    const note=documents.get(this.lexer)?.notes.get(match[1])
    if(note)return {type:'noteReference',raw:match[0],note,ref:++note.refs}
  },
  renderer(token){
    const {id,label}=token.note as Note
    return '<span data-lg-anchor="'+id+'-'+token.ref+'"></span><sup><a href="#'+id+'">['+label+']</a></sup>'
  }
}

export function emptyAnchor(node:Element){
  const id=node.getAttribute('data-lg-anchor')
  return node.localName==='span'&&id&&articleAnchorId.test(id)?'<span id="'+id+'"></span>':''
}

// A link card may enclose a heading, thumbnail and several paragraphs.
// Markdown labels cannot contain blank lines. Move the destination into each
// block, keeping neighbouring inline runs together and block boundaries intact.
export function splitArticleCards(root:DocumentFragment){
  const blocks='div,p,h1,h2,h3,h4,h5,h6,section,article,header,main,figure,figcaption,blockquote,ul,ol,li'
  for(const card of root.querySelectorAll('a[href]')){
    if(!card.querySelector(blocks)||card.closest('pre,code,table,details')||
      card.querySelector('a,pre,table,details,video,audio'))continue
    const href=card.getAttribute('href')!
    const pending=[card]
    while(pending.length){
      const parent=pending.pop()!
      let link:Element|undefined
      for(const child of Array.from(parent.childNodes)){
        if(child instanceof Element&&child.matches(blocks)){
          link=undefined
          pending.push(child)
          continue
        }
        if(!link){
          if(child.nodeType===8||child.nodeType===3&&!child.textContent?.trim())continue
          link=root.ownerDocument.createElement('a')
          link.setAttribute('href',href)
          child.before(link)
        }
        link.append(child)
      }
    }
    card.replaceWith(...card.childNodes)
  }
}

function localFragment(href:string,base?:string){
  try{
    if(href.startsWith('#'))return decodeURIComponent(href.slice(1))
    if(!base||!href.includes('#'))return
    const page=new URL(base)
    const link=new URL(href,page)
    const hash=link.hash
    link.hash=page.hash=''
    if(link.href===page.href)return decodeURIComponent(hash.slice(1))
  }catch{ /* Leave malformed or unrelated URLs to the sanitizer. */ }
}

export function restoreArticleAnchors(root:DocumentFragment,base?:string){
  if(!root.querySelector('a[href*="#"]'))return
  const targets=new Map<string,Element>()
  for(const el of root.querySelectorAll('[id],a[name],[data-lg-target]')){
    if(el.closest('pre,code,style,script,math,svg,template'))continue
    const name=el.id||el.getAttribute('name')||el.getAttribute('data-lg-target')
    if(name&&!targets.has(name))targets.set(name,el)
  }
  if(!targets.size)return
  const ids=new Map<Element,string>()
  const prefix='lg-ref-'+crypto.randomUUID().replaceAll('-','').slice(0,12)+'-'
  for(const link of root.querySelectorAll('a[href*="#"]')){
    if(link.closest('pre,code'))continue
    const name=localFragment(link.getAttribute('href')!,base)
    const target=name&&targets.get(name)
    if(!target)continue
    let id=ids.get(target)
    if(!id){
      id=prefix+(ids.size+1)
      ids.set(target,id)
      const marker=root.ownerDocument.createElement('span')
      marker.setAttribute('data-lg-anchor',id)
      // Inserting inside a link, a heading marker, or between LI and P
      // can change the Markdown block structure.
      if(target.matches('li,div,section,article,blockquote,ol,ul,table,tbody,tr,thead,tfoot')){
        const first=target.querySelector('p,h1,h2,h3,h4,h5,h6,td,th')||target
        if(first.matches('ol,ul,table,tbody,tr,thead,tfoot'))target.before(marker)
        else first.prepend(marker)
      }else if(target.matches('p,h1,h2,h3,h4,h5,h6,td,th,summary,figure,figcaption'))target.prepend(marker)
      else target.before(marker)
      target.removeAttribute('data-lg-target')
    }
    link.setAttribute('href','#'+id)
  }
}

// Hash routing belongs to the workspace. Even a missing or clipped
// reference must not take the user out of the current draft.
export function followArticleLink(event:{target:EventTarget|null,currentTarget:HTMLElement,preventDefault():void}){
  if(!(event.target instanceof Element))return
  const link=event.target.closest('a[href^="#"]')
  if(!link)return
  event.preventDefault()
  const hash=localFragment(link.getAttribute('href')!)
  if(!hash)return
  let marker:HTMLElement|null=null
  if(articleAnchorId.test(hash)){
    marker=event.currentTarget.querySelector<HTMLElement>('span[data-lg-anchor="'+hash+'"]')
  }else{
    // Authored Markdown often links directly to a heading. Match only a
    // unique heading in this preview, without feeding arbitrary CSS to DOM.
    const slug=(s:string)=>s.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,'').replace(/\s+/g,'-')
    const matches=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'))
      .filter(h=>h.textContent.trim()===hash||slug(h.textContent)===hash.toLowerCase())
    if(matches.length===1)marker=matches[0]
  }
  if(!marker)return
  for(let el=marker.parentElement;el&&el!==event.currentTarget;el=el.parentElement){
    if(el.localName==='details')el.setAttribute('open','')
  }
  marker.tabIndex=-1
  marker.focus({preventScroll:true})
  marker.scrollIntoView({block:'center',behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
}
