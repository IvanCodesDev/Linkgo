import {articleBlock} from './articleLines'

type Span={from:number,to:number}
type Destination=Span&{href:string}
type List=Span&{tag:string,start:number,depth:number,items:Span[]}
type Picture={src:string|null,alt:string,at:number,left:boolean,right:boolean}

function destination(href:string){
  // A clipboard URL may have been normalized by the browser or by Marked.
  // Keep fragment-only targets scoped to this article.
  if(/^https?:\/\//i.test(href)){
    try{return new URL(href).href}catch{ /* compare malformed values literally */ }
  }
  return href
}

// Measure positions in visible content, independent of syntax highlighting,
// whitespace between tags and the paragraphs added around loose list items.
function snapshot(root:ParentNode){
  const pictures:Picture[]=[],links:Destination[]=[],lists:List[]=[]
  const anchors:{id:string,at:number}[]=[]
  const stack:List[]=[]
  const pieces:string[]=[]
  let pos=0,boundary=true,previous:Picture|undefined
  function add(value:string){
    if(!value)return
    if(previous)previous.right=boundary
    previous=undefined
    boundary=false
    pieces.push(value)
    pos+=value.length
  }
  let node:Node|null=root.firstChild
  while(node){
    const tag=node.nodeName
    if(articleBlock.test(tag))boundary=true
    if(node.nodeType===3)add(node.textContent!.replace(/[\s\u200b\ufeff]+/g,''))
    if(tag==='SPAN'){
      const id=(node as Element).getAttribute('data-lg-anchor')
      if(id)anchors.push({id,at:pos})
    }else if(tag==='IMG'){
      const image=node as HTMLImageElement
      const picture={src:image.getAttribute('src'),alt:image.alt.replace(/[\r\n]/g,' '),at:pos,left:boundary,right:true}
      add('\ufffc')
      pictures.push(picture)
      previous=picture
    }else if(tag==='A'&&(node as Element).hasAttribute('href')){
      links.push({href:destination((node as Element).getAttribute('href')!),from:pos,to:pos})
    }else if(tag==='OL'||tag==='UL'){
      const list={tag,start:tag==='OL'?(node as HTMLOListElement).start:1,depth:stack.length,items:[],from:pos,to:pos}
      lists.push(list)
      stack.push(list)
    }else if(tag==='LI')stack.at(-1)?.items.push({from:pos,to:pos})
    if(node.firstChild){node=node.firstChild;continue}
    while(node&&node!==root){
      const name=node.nodeName
      if(articleBlock.test(name))boundary=true
      if(name==='A'&&(node as Element).hasAttribute('href'))links.at(-1)!.to=pos
      if(name==='UL'||name==='OL')stack.pop()!.to=pos
      if(name==='LI'&&stack.length)stack.at(-1)!.items.at(-1)!.to=pos
      if(node.nextSibling)break
      node=node.parentNode
    }
    node=node&&node!==root?node.nextSibling:null
  }
  // One card can become separate links on its thumbnail, heading and summary.
  const runs:Destination[]=[]
  for(const link of links){
    if(link.to===link.from)continue
    const last=runs.at(-1)
    if(last&&last.to===link.from&&last.href===link.href)last.to=link.to
    else runs.push(link)
  }
  return {pictures,lists,anchors,links:runs,text:pieces.join('')}
}

function automaticLink(label:string,href:string){
  if(/^https?:\/\//i.test(label))return destination(label)===href
  if(/^www\./i.test(label))return destination('http://'+label)===href
  return /^[^@]+@[^@]+\.[^@]+$/.test(label)&&href==='mailto:'+label
}

export function checkDeliveryStructure(original:ParentNode,rendered:ParentNode){
  const before=snapshot(original),after=snapshot(rendered)
  const sameText=before.text===after.text
  for(let i=0;i<Math.max(before.pictures.length,after.pictures.length);i++){
    const a=before.pictures[i],b=after.pictures[i]
    if(!a||!b||a.src!==b.src||a.alt!==b.alt||a.at!==b.at||a.left!==b.left||a.right!==b.right)
      throw Error('转换后正文第 '+(i+1)+' 张图片与原稿不一致，请检查图片位置和说明。')
  }
  for(let i=0;i<Math.max(before.lists.length,after.lists.length);i++){
    const a=before.lists[i],b=after.lists[i]
    if(!a||!b||JSON.stringify(a)!==JSON.stringify(b)||!sameText&&before.text.slice(a.from,a.to)!==after.text.slice(b.from,b.to))
      throw Error('转换后第 '+(i+1)+' 个列表的编号、层级或内容发生变化，请检查该处列表。')
  }
  let index=0
  for(const link of after.links){
    const expected=before.links[index]
    const label=after.text.slice(link.from,link.to)
    if(expected&&expected.href===link.href&&expected.from===link.from&&expected.to===link.to&&
      before.text.slice(expected.from,expected.to)===label){index++;continue}
    // GFM may add an autolink only where the original visibly spells it out.
    if((!expected||link.to<=expected.from)&&label===before.text.slice(link.from,link.to)&&
      automaticLink(label,link.href))continue
    throw Error('转换后第 '+(index+1)+' 个链接的地址或位置发生变化，请检查该处链接。')
  }
  if(index<before.links.length)throw Error('转换后缺少第 '+(index+1)+' 个链接，请检查该处链接。')
  // An unchanged href alone cannot prove the corresponding note or
  // backlink still lands at the same point in visible text.
  for(let i=0;i<Math.max(before.anchors.length,after.anchors.length);i++){
    const a=before.anchors[i],b=after.anchors[i]
    if(!a||!b||a.id!==b.id||a.at!==b.at)
      throw Error('转换后第 '+(i+1)+' 个文内跳转目标缺失或位置发生变化，请检查脚注和引用。')
  }
  if(!sameText)throw Error('转换后正文文字与原稿不一致，已停止本次分发。')
}
