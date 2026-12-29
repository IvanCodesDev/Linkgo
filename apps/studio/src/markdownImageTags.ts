import {pictureGroupEnds} from './htmlPictures'
import {assetMarker,clipboardTemplate,markdownParser,pastedMarkdown,pictureLabel} from './markdown'

// A standalone <img> starts a CommonMark HTML block up to the next blank
// line. Reparse just those runs so following Markdown and fences survive.
const inlineParser=markdownParser.configure({remove:['HTMLBlock']})
const groupBlock=/^<(?:figure|div|center|p)[\s>]/i

// A caption can contain a literal image tag as an inline code example.
// Preserve its text before parsing HTML so it never enters the upload list.
function captionCode(raw:string){
  if(!raw.includes('\x60')||!/^<figure[\s>]/i.test(raw))return raw
  const parts:string[]=[]
  let cursor=0
  inlineParser.parse(raw).iterate({enter({name,node,from,to}){
    if(name!=='InlineCode')return
    const marks=node.getChildren('CodeMark')
    if(marks.length!==2)return
    let code=raw.slice(marks[0].to,marks[1].from).replace(/\r?\n/g,' ')
    if(/^ .+ $/.test(code)&&code.trim())code=code.slice(1,-1)
    parts.push(raw.slice(cursor,from),'<code>',code.replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/\x60/g,'&#96;'),'</code>')
    cursor=to
    return false
  }})
  return parts.join('')+raw.slice(cursor)
}

export const clipboardPictureTag=/<(?:img|picture)[\s>]/i
export function markdownImageTags(source:string,base?:string,normalize?:(root:DocumentFragment)=>void){
  const originals=new Map<string,HTMLImageElement>()
  if(!clipboardPictureTag.test(source))return {source,originals}
  const ends=pictureGroupEnds(source)
  const paragraph=source.includes('\r\n')?'\r\n\r\n':'\n\n'
  const parts:string[]=[]
  let cursor=0,skipUntil=0
  function capture(image:HTMLImageElement){
    // Keep lazy URLs and clipboard metadata only on the inert element.
    // The resulting Markdown contains just a literal caption and src.
    const marker=assetMarker()
    originals.set(marker,image)
    return '!['+pictureLabel(image.alt)+']('+marker+')'
  }
  function group(from:number,to:number,nested:boolean){
    const raw=captionCode(source.slice(from,to))
    if(!clipboardPictureTag.test(raw)||/<!--|!\[|\x60|~{3}/.test(raw))return false
    const fragment=clipboardTemplate(raw)
    const root=fragment.content
    if(root.querySelector(':not(a,figure,picture,source,img,figcaption,p,div,center,span,br,b,strong,em,i,u,del,s,sub,sup,mark,code),code img,code picture'))return false
    normalize?.(root)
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
    // Turndown trims both ends of each group. Adjacent block illustrations
    // still need separate paragraphs. Inside a list, quote or table a blank
    // line would end the container, so keep the caption on a hard break.
    const block=groupBlock.test(raw)
    const before=source.slice(cursor,from)
    parts.push(before)
    if(block&&!nested&&/\S$/.test(before))parts.push(paragraph)
    parts.push(nested?converted.replace(/\r?\n(?:[ \t]*\r?\n)*/g,'<br>'):converted)
    if(block&&to<source.length){
      if(nested&&groupBlock.test(source.slice(to,to+9)))parts.push('<br>')
      else if(!nested&&/\S/.test(source[to]))parts.push(paragraph)
    }
    cursor=to
    return true
  }
  function scan(text:string,offset:number,inline:boolean,container=false){
    const parser=inline?inlineParser:markdownParser
    parser.parse(text).iterate({enter(node){
      const {name,from,to}=node
      if(name==='Image'||name==='LinkReference')return false
      if(name!=='HTMLTag'&&name!=='HTMLBlock')return
      let nested=container
      for(let ancestor=node.node.parent;ancestor&&!nested;ancestor=ancestor.parent){
        nested=/^(?:ListItem|Blockquote|TableCell|Link|ATXHeading[1-6])$/.test(ancestor.name)
      }
      if(name==='HTMLBlock'){
        if(!inline&&/^<(?:a|figure|picture|center|p|div|img)[\s>]/i.test(text.slice(from,from+10)))
          scan(text.slice(from,to),offset+from,true,nested)
        return false
      }
      const start=offset+from
      if(start<cursor||start<skipUntil)return false
      const end=ends.get(start)
      if(end&&/^<(?:pre|code|script|style|textarea|template|samp)[\s>]/i.test(text.slice(from,from+11))){
        skipUntil=end
        return false
      }
      if(end&&group(start,end,nested))return false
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
