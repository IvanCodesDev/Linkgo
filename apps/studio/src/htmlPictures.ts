import {parser} from '@lezer/html'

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

// These are the HTML blocks retained by the Markdown renderer. Use Lezer's
// attribute spans so a caption containing '>' or an example in a comment
// cannot shift the next replacement. All offsets refer to the source file.
export function blockPictures(source:string,block:Range){
  const html=source.slice(block.from,block.to)
  const pictures:Picture[]=[]
  if(!/^\s*<(?:table|details|h[1-6])[\s>]/i.test(html)||!/<img\b/i.test(html))return pictures
  const template=document.createElement('template')
  parser.parse(html).iterate({enter(tag){
    if(tag.name!=='SelfClosingTag'||!/^<img\s/i.test(html.slice(tag.from,tag.from+5)))return
    const attrs=tag.node.getChildren('Attribute').filter(a=>{
      const name=a.getChild('AttributeName')
      return name&&html.slice(name.from,name.to).toLowerCase()==='src'
    })
    if(attrs.length!==1)return
    const value=attrs[0].getChild('AttributeValue')??attrs[0].getChild('UnquotedAttributeValue')
    if(!value)return
    const pad=value.name==='AttributeValue'?1:0
    if(pad&&html[value.from]!==html[value.to-1])return
    template.innerHTML=html.slice(tag.from,tag.to)
    const image=template.content.querySelector('img')
    const url=image?.getAttribute('src')
    if(!image||!url)return
    pictures.push({from:block.from+tag.from,to:block.from+tag.to,url,label:image.alt,
      address:{from:block.from+value.from+pad,to:block.from+value.to-pad}})
    return false
  }})
  return pictures
}

export function pictureTag(url:string,label:string){
  const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  return '<img src="'+escape(url)+'" alt="'+escape(label)+'">'
}
