import type {SyntaxNode} from '@lezer/common'
import {parser} from '@lezer/html'
import {cleanBodyElement} from './data'

type Range={from:number,to:number}
type Picture=Range&{address:Range,url:string,label:string}

// Only provide balanced element bounds. The Markdown tree decides which
// opening tags are content, so a fenced HTML example is never imported.
export function pictureGroupEnds(source:string){
  const ends=new Map<number,number>()
  const tag=/<(?:a|figure|picture|center|p|div|pre|code|script|style|textarea|template|samp)[\s>]/i
  if(!tag.test(source))return ends
  parser.parse(source).iterate({enter(node){
    if(node.name!=='Element'||!tag.test(source.slice(node.from,node.from+11)))return
    const close=node.node.lastChild
    if(close?.name==='CloseTag')ends.set(node.from,close.to)
  }})
  return ends
}

// Only opt complete, image-bearing figures into rich Markdown. Keep a
// fragment of an HTML lesson, an unfinished tag, or mixed source literal.
// Attributes and URLs are still checked by the ordinary body sanitizer.
export function figureBlock(text:string){
  if(!/^\s*<figure[\s>]/i.test(text)||!/<\/figure\s*>\s*$/i.test(text)||
    !/<img\s/i.test(text)||/<!--|\x60|~{3}|!\[/.test(text))return false
  let valid=true,images=0
  parser.parse(text).iterate({enter(node){
    if(!valid)return false
    if(node.type.isError){valid=false;return false}
    if(node.name==='Text'&&node.node.parent?.name==='Document'&&text.slice(node.from,node.to).trim())valid=false
    if(node.name!=='Element')return
    const name=text.slice(node.from,node.from+13)
    if(node.node.parent?.name==='Document'&&!/^<figure[\s>]/i.test(name))valid=false
    if(!/^<(?:figure|figcaption|img|a|span|p|br|strong|em|b|i|u|sub|sup|del|mark|code)[\s/>]/i.test(name))valid=false
    if(/^<figure[\s>]/i.test(name)&&node.node.lastChild?.name!=='CloseTag')valid=false
    if(/^<img\s/i.test(name)){
      const tag=node.node.firstChild
      const src=tag&&attributeRange(text,0,tag,'src')
      if(!src||!text.slice(src.from,src.to).trim())valid=false
      for(let parent=node.node.parent;parent;parent=parent.parent){
        if(/^<code[\s>]/i.test(text.slice(parent.from,parent.from+6)))valid=false
      }
      images++
    }
  }})
  return valid&&images>0
}
export const articleHtmlBlock=(text:string)=>/^\s*<(?:table|details|h[1-6])[\s>]/i.test(text)||figureBlock(text)

function attributeRange(html:string,offset:number,tag:SyntaxNode,attribute:string){
  const attrs=tag.getChildren('Attribute').filter(a=>{
    const name=a.getChild('AttributeName')
    return name&&html.slice(name.from,name.to).toLowerCase()===attribute
  })
  if(attrs.length!==1)return
  const value=attrs[0].getChild('AttributeValue')??attrs[0].getChild('UnquotedAttributeValue')
  if(!value)return
  const pad=value.name==='AttributeValue'?1:0
  if(pad&&html[value.from]!==html[value.to-1])return
  return {from:offset+value.from+pad,to:offset+value.to-pad}
}

// Resolve a single HTML attribute exactly as the renderer does. Callers
// may only carry links to images already present in the manuscript.
export function blockLinks(source:string,block:Range){
  const html=source.slice(block.from,block.to)
  const links:(Range&{href:string,open:Range,close?:Range})[]=[]
  if(!articleHtmlBlock(html)||!/<a\s/i.test(html))return links
  const template=document.createElement('template')
  parser.parse(html).iterate({enter(tag){
    if(tag.name!=='OpenTag'||!/^<a\s/i.test(html.slice(tag.from,tag.from+3)))return
    const address=attributeRange(html,block.from,tag.node,'href')
    if(!address)return
    template.innerHTML=html.slice(tag.from,tag.to)
    const href=template.content.querySelector('a')?.getAttribute('href')
    if(href){
      const last=tag.node.parent?.lastChild
      const open={from:block.from+tag.from,to:block.from+tag.to}
      const close=last?.name==='CloseTag'?{from:block.from+last.from,to:block.from+last.to}:undefined
      links.push({...address,href,open,close})
    }
    return false
  }})
  return links
}

// These are the HTML blocks retained by the Markdown renderer. Use Lezer's
// attribute spans so a caption containing '>' or an example in a comment
// cannot shift the next replacement. All offsets refer to the source file.
export function blockPictures(source:string,block:Range){
  const html=source.slice(block.from,block.to)
  const pictures:Picture[]=[]
  if(!articleHtmlBlock(html)||!/<img\b/i.test(html))return pictures
  const template=document.createElement('template')
  parser.parse(html).iterate({enter(tag){
    if(tag.name!=='SelfClosingTag'||!/^<img\s/i.test(html.slice(tag.from,tag.from+5)))return
    const address=attributeRange(html,block.from,tag.node,'src')
    if(!address)return
    template.innerHTML=html.slice(tag.from,tag.to)
    const image=template.content.querySelector('img')
    const url=image?.getAttribute('src')
    if(!image||!url)return
    pictures.push({from:block.from+tag.from,to:block.from+tag.to,url,label:image.alt,address})
    return false
  }})
  return pictures
}

// Editing uses source order, but the import and delivery image lists
// follow the rendered order. A footer can precede the body in the file.
// Map by occurrence, not URL or alt, as either may be duplicated.
export function renderedBlockPictures(source:string,block:Range){
  const pictures=blockPictures(source,block)
  if(pictures.length<2||!/<(?:caption|thead|tfoot)\b/i.test(source.slice(block.from,block.to)))return pictures
  const tagged:string[]=[]
  let offset=block.from
  pictures.forEach(({from,to},i)=>{
    tagged.push(source.slice(offset,from),'<img alt="'+i+'">')
    offset=to
  })
  tagged.push(source.slice(offset,block.to))
  const root=cleanBodyElement(tagged.join(''))
  const indices=Array.from(root.querySelectorAll('img'),img=>img.alt?Number(img.alt):NaN)
  if(indices.length!==pictures.length||new Set(indices).size!==pictures.length||
    indices.some(i=>!Number.isInteger(i)||!pictures[i]))throw Error('表格配图位置不明确，请检查图片标签。')
  return indices.map(i=>pictures[i])
}

// The extension walks Markdown slots in source order. Reorder whole row
// groups on the outgoing copy, leaving the article and neighbouring examples
// untouched. The inert parser materializes optional TBODY tags, so moving
// a footer cannot join two groups and change the scope of rowspan="0".
export function orderPictureTables(html:string){
  if(!articleHtmlBlock(html)||!/<(?:caption|thead|tfoot)\b/i.test(html))return html
  const chunks:string[]=[]
  let cursor=0
  parser.parse(html).iterate({enter(node){
    if(node.name!=='Element'||!/^<table[\s>]/i.test(html.slice(node.from,node.from+7)))return
    if(node.node.lastChild?.name!=='CloseTag')return false
    const original=html.slice(node.from,node.to)
    const template=document.createElement('template')
    template.innerHTML=original
    const root=template.content.firstChild
    if(root?.nodeName!=='TABLE'||root.nextSibling)return false
    const pictures=Array.from(template.content.querySelectorAll('img'))
    if(pictures.length<2)return false
    for(const table of template.content.querySelectorAll('table')){
      const header=table.tHead
      const rank=(el:Element)=>el.tagName==='CAPTION'?0:el.tagName==='COLGROUP'?1:
        el===header?2:el.tagName==='TFOOT'?4:3
      const order=Array.from(table.children).sort((a,b)=>rank(a)-rank(b))
      let index=0
      // Keep whitespace in place. A new blank line could end the HTML block.
      const children=Array.from(table.childNodes,n=>n.nodeType===1?order[index++]:n)
      table.replaceChildren(...children)
    }
    const after=template.content.querySelectorAll('img')
    if(pictures.some((img,i)=>after[i]!==img)){
      const output=template.innerHTML
      chunks.push(html.slice(cursor,node.from),original.includes('\r\n')?output.replaceAll('\n','\r\n'):output)
      cursor=node.to
    }
    return false
  }})
  return cursor?chunks.join('')+html.slice(cursor):html
}

export function pictureTag(url:string,label:string){
  const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  return '<img src="'+escape(url)+'" alt="'+escape(label)+'">'
}
