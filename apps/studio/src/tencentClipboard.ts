// Tencent Docs exports Word-like HTML plus an operation stream in a
// sibling div. The HTML has the formatting, but can omit every picture
// and the destinations of links. Never replay edits or import subStory.
type Operation={
  operationType:string
  param?:{text?:string,range?:{gcpBegin:number},property?:{
    inlineKeyword?:{graphic?:{graphicData?:{pic?:{blipFill?:{blip?:{embed?:string}}}}}}
  }}
}
type Line={text:string,pictures:{at:number,src:string}[],links:{at:number,end:number,href:string}[]}
const newLine=():Line=>({text:'',pictures:[],links:[]})

export function tencentImage(url:URL){
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
    /^docimg\d{0,3}\.docs\.qq\.com$/.test(url.hostname)&&/^\/image\/[\w.-]+$/.test(url.pathname)
}

function pictureAddress(value:unknown){
  if(typeof value!=='string'||value.length>8192)return
  try{
    const url=new URL(value)
    if(tencentImage(url))return url.href
  }catch{ /* Keep a placeholder for an unsupported drawing. */ }
}

function readLines(raw:string){
  if(!raw||raw.length>12*1024*1024)return
  let ops:Operation[]
  try{ops=JSON.parse(raw)?.mainStory}catch{return}
  if(!Array.isArray(ops)||ops.length>100000)return
  const drawings=new Map<number,string>()
  for(const op of ops){
    if(op?.operationType!=='ModifyDrawingProp')continue
    const pos=op.param?.range?.gcpBegin
    const src=pictureAddress(op.param?.property?.inlineKeyword?.graphic?.graphicData?.pic?.blipFill?.blip?.embed)
    if(typeof pos==='number'&&src)drawings.set(pos,src)
  }
  const lines:Line[]=[]
  let line=newLine()
  let instruction:string|undefined
  let link:{at:number,href:string}|undefined
  let objects=0
  for(const op of ops){
    if(op?.operationType!=='InsertText')continue
    const text=op.param?.text,pos=op.param?.range?.gcpBegin
    if(typeof text!=='string'||typeof pos!=='number')return
    // Positions are UTF-16 offsets, including hidden Word field commands.
    for(let i=0;i<text.length;i++){
      const char=text[i]
      if(char==='\x13'){
        if(++objects>4096)return
        instruction=''
        link=undefined
      }
      else if(char==='\x14'){
        const href=/^\s*HYPERLINK\s+"?(https?:\/\/[^\s"]+)/i.exec(instruction??'')?.[1]
        if(href)link={at:line.text.length,href}
        instruction=undefined
      }else if(char==='\x15'){
        if(link&&line.text.length>link.at)line.links.push({...link,end:line.text.length})
        link=undefined
        instruction=undefined
      }else if(instruction!==undefined)instruction+=char
      else if(char==='\r'||char==='\x07'){
        lines.push(line)
        line=newLine()
        link=undefined
        if(lines.length>50000)return
      }else if(char==='\x08'||char==='\ufffc'){
        if(++objects>4096)return
        line.pictures.push({at:line.text.length,src:drawings.get(pos+i)??''})
      }else line.text+=char
    }
  }
  if(line.text||line.pictures.length)lines.push(line)
  return lines
}

function restoreLine(block:Element,line:Line){
  const restorePictures=line.pictures.length&&!block.querySelector('img,picture,v\\:imagedata')
  const restoreLinks=line.links.length&&!block.querySelector('a')
  if(!restorePictures&&!restoreLinks)return
  const doc=block.ownerDocument
  const walker=doc.createTreeWalker(block,NodeFilter.SHOW_TEXT)
  const runs:{node:Text,start:number,end:number}[]=[]
  let text=''
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(!node.length)continue
    runs.push({node,start:text.length,end:text.length+node.length})
    text+=node.data
  }
  if(text.replace(/\xa0/g,' ')!==line.text.replace(/\xa0/g,' '))return
  // Build live ranges before editing, so split runs and adjacent pictures
  // keep their original positions, including on either side of a link.
  const links=!restoreLinks?[]:line.links.map(({at,end,href})=>{
    const from=runs.find(run=>run.end>at)!
    const to=runs.find(run=>run.end>=end)!
    const range=doc.createRange()
    range.setStart(from.node,at-from.start)
    range.setEnd(to.node,end-to.start)
    return {range,href}
  })
  if(restorePictures){
    for(const {at,src} of line.pictures.reverse()){
      const img=doc.createElement('img')
      if(src)img.setAttribute('src',src)
      const run=runs.find(run=>run.end>=at)
      if(!run){block.prepend(img);continue}
      const range=doc.createRange()
      range.setStart(run.node,at-run.start)
      range.collapse(true)
      range.insertNode(img)
    }
  }
  for(const {range,href} of links){
    const anchor=doc.createElement('a')
    anchor.setAttribute('href',href)
    anchor.append(range.extractContents())
    range.insertNode(anchor)
  }
}

export function normalizeTencentDocs(root:DocumentFragment){
  const meta=root.querySelector('[tdoc-data-src]')
  if(!meta||meta.closest('pre,code'))return
  const raw=meta.getAttribute('tdoc-data-src')!
  meta.removeAttribute('tdoc-data-src')
  const scope=meta.nextElementSibling?.matches('.document')?meta.nextElementSibling:root
  for(const end of scope.querySelectorAll('o\\:p')){
    if(end.textContent?.trim()||end.children.length)continue
    const parent=end.parentElement
    end.remove()
    if(parent?.localName==='span'&&!parent.hasChildNodes()&&!parent.id)parent.remove()
  }
  for(const span of scope.querySelectorAll<HTMLElement>('h1 span,h2 span,h3 span,h4 span,h5 span,h6 span')){
    span.style.removeProperty('font-weight')
  }
  // A completed copy has a data URI. Only consult the thumbnail when
  // Tencent exported an empty or temporary local address instead.
  for(const image of scope.querySelectorAll('img[thumb]')){
    if(!/^(?:blob:|cid:|file:|$)/i.test(image.getAttribute('src')||''))continue
    const thumb=pictureAddress(image.getAttribute('thumb'))
    if(thumb&&!image.hasAttribute('data-src'))image.setAttribute('data-src',thumb)
  }
  const lines=readLines(raw)
  if(!lines)return
  const blocks=scope.querySelectorAll('h1,h2,h3,h4,h5,h6,p')
  // Never append drawings from unselected paragraphs or guess positions
  // if the HTML and the operation stream are different selections.
  if(blocks.length!==lines.length)return
  blocks.forEach((block,index)=>restoreLine(block,lines[index]))
}
