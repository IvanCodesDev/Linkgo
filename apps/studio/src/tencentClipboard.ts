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
    if(typeof pos==='number'&&Number.isSafeInteger(pos)&&pos>=0&&src){
      // Conflicting objects at the same offset do not identify a photo.
      const before=drawings.get(pos)
      drawings.set(pos,before===undefined||before===src?src:'')
    }
  }
  const lines:Line[]=[]
  let line=newLine()
  let instruction:string|undefined
  let link:{at:number,href:string}|undefined
  let objects=0
  let previousCR=false
  for(const op of ops){
    if(op?.operationType!=='InsertText')continue
    const text=op.param?.text,pos=op.param?.range?.gcpBegin
    if(typeof text!=='string'||typeof pos!=='number'||!Number.isSafeInteger(pos)||pos<0)return
    // Positions are UTF-16 offsets, including hidden Word field commands.
    for(let i=0;i<text.length;i++){
      const char=text[i]
      const pair=previousCR&&char==='\n'
      previousCR=char==='\r'
      if(pair)continue
      if(char==='\x13'){
        if(++objects>4096)return
        instruction=''
        link=undefined
      }
      else if(char==='\x14'){
        const href=/^\s*HYPERLINK\s+"?(https?:\/\/[^\s"]+)/i.exec(instruction??'')?.[1]
        if(href){
          try{
            const url=new URL(href)
            if(!url.username&&!url.password)link={at:line.text.length,href}
          }catch{/* Keep the label as ordinary text. */}
        }
        instruction=undefined
      }else if(char==='\x15'){
        if(link&&line.text.length>link.at)line.links.push({...link,end:line.text.length})
        link=undefined
        instruction=undefined
      }else if(instruction!==undefined)instruction+=char
      else if(char==='\r'||char==='\n'||char==='\x07'){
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
  if(!line.pictures.length&&!line.links.length)return
  const doc=block.ownerDocument
  const walker=doc.createTreeWalker(block,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT)
  const runs:{node:Text,start:number,end:number}[]=[]
  const present=new Map<number,Element[]>()
  const linked:{at:number,end:number}[]=[]
  let text=''
  while(walker.nextNode()){
    if(walker.currentNode.nodeType===Node.ELEMENT_NODE){
      const el=walker.currentNode as Element
      if(el.localName==='img'){
        const list=present.get(text.length)??[]
        list.push(el)
        present.set(text.length,list)
      }
      if(el.localName==='a')linked.push({at:text.length,end:text.length+(el.textContent?.length??0)})
      continue
    }
    const node=walker.currentNode as Text
    if(!node.length)continue
    runs.push({node,start:text.length,end:text.length+node.length})
    text+=node.data
  }
  if(text.replace(/\xa0/g,' ')!==line.text.replace(/\xa0/g,' '))return
  // Build live ranges before editing, so split runs and adjacent pictures
  // keep their original positions, including on either side of a link.
  const links=line.links.filter(({at,end})=>!linked.some(old=>old.at<end&&old.end>at)).map(({at,end,href})=>{
    const from=runs.find(run=>run.end>at)!
    const to=runs.find(run=>run.end>=end)!
    const range=doc.createRange()
    range.setStart(from.node,at-from.start)
    range.setEnd(to.node,end-to.start)
    return {range,href}
  })
  if(line.pictures.length&&!block.querySelector('picture,v\\:imagedata')&&
    [...present.keys()].every(at=>line.pictures.some(pic=>pic.at===at))){
    // A fast copy may have bytes for only some drawings. Match positions
    // before inserting anything. Two photos sharing a text boundary cannot
    // be paired reliably when only one was copied, so leave that group alone.
    const counts=new Map<number,number>()
    for(const {at} of line.pictures)counts.set(at,(counts.get(at)??0)+1)
    for(const {at,src} of [...line.pictures].reverse()){
      const rendered=present.get(at)
      if(rendered){
        if(rendered.length!==counts.get(at))continue
        const image=rendered.pop()!
        counts.set(at,rendered.length)
        if(src&&/^(?:blob:|cid:|file:|$)/i.test(image.getAttribute('src')?.trim()||'')&&
          !image.matches('[data-original],[data-src]'))image.setAttribute('data-src',src)
        continue
      }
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
