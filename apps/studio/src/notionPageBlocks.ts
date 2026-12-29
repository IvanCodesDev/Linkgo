import {tableGeometry} from './tableSections'
import {formulas,isDisplay} from './formulaSyntax'

type Style={bold?:boolean,italic?:boolean,strikethrough?:boolean,underline?:boolean,code?:boolean,color?:string}
type Run={type:'text',text:{content:string,link?:{url:string}},annotations?:Style}|{type:'equation',equation:{expression:string}}
type Block={type:string,[field:string]:unknown}
const block=(type:string,fields:object):Block=>({type,[type]:fields})
const languages=new Set('bash c c# c++ clojure css dart diff docker elixir erlang go graphql haskell html java javascript json julia kotlin latex less lua markdown matlab mermaid objective-c perl php powershell python r ruby rust sass scala scss shell sql swift typescript xml yaml'.split(' '))
const aliases:Record<string,string>={js:'javascript',ts:'typescript',sh:'shell',py:'python',yml:'yaml',cpp:'c++',cs:'c#',golang:'go'}
function text(value:string,annotations?:Style,url?:string,preferLines=false):Run[]{
  const parts:Run[]=[]
  // Notion caps each rich-text run. Keep both halves of a surrogate together.
  for(let i=0;i<value.length;){
    let end=Math.min(value.length,i+2000)
    if(preferLines&&end<value.length){
      const line=value.slice(i,end).lastIndexOf('\n')
      if(line>=0)end=i+line+1
    }
    if(end<value.length&&/[\uD800-\uDBFF]/.test(value[end-1]))end--
    parts.push({type:'text',text:{content:value.slice(i,end),...(url?{link:{url}}:{})},annotations})
    i=end
  }
  return parts
}
// The worker allows 440,000 encoded bytes per request. Leave room for
// block metadata, prefixes and brackets. Count JSON escapes as well as
// multibyte text and keep every table row and rich-text run indivisible.
const maxPayload=437000
const encoder=new TextEncoder()
function groups<T>(items:T[],measure:boolean){
  const result:T[][]=[]
  let current:T[]=[],size=0
  for(const [i,item] of items.entries()){
    const bytes=measure?encoder.encode(JSON.stringify(item)).length+1:0
    if(bytes>maxPayload)throw Error('Notion 表格第 '+(i+1)+' 行内容过大，请拆成多行')
    if(current.length===100||size+bytes>maxPayload){
      result.push(current)
      current=[]
      size=0
    }
    current.push(item)
    size+=bytes
  }
  if(current.length)result.push(current)
  return result
}

// A clipboard can split one styled word across hundreds of spans. Only
// coalesce where the run ceiling matters. Never join two equations.
function compactRuns(items:Run[]){
  if(items.length<=100)return items
  const result:Run[]=[]
  let previous='',last:Extract<Run,{type:'text'}>|undefined
  const chunks:string[]=[]
  function flush(){
    if(last)result.push(...text(chunks.join(''),last.annotations,last.text.link?.url))
    last=undefined
    chunks.length=0
  }
  for(const run of items){
    if(run.type==='equation'){flush();result.push(run);continue}
    const key=JSON.stringify([run.annotations??{},run.text.link?.url])
    if(last&&previous!==key)flush()
    previous=key
    last=run
    chunks.push(run.text.content)
  }
  flush()
  return result
}
function equation(source:string){
  const expression=source.trim()
  if(!expression||expression.length>1000)throw Error('Notion 公式需为 1 至 1000 个字符')
  return {expression}
}

function codeText(pre:HTMLElement){
  if(!pre.querySelector('br'))return pre.textContent||''
  const copy=pre.cloneNode(true) as HTMLElement
  for(const br of copy.querySelectorAll('br'))br.replaceWith('\n')
  return copy.textContent||''
}

// A normal numbered list starts at one. Spell out the ordinal only where
// automatic numbering would change it. Keep one level of native children
// per write. Deep, very wide or table-containing lists retain visible
// indentation without creating another level of nested API payloads.
type ListLine={group:boolean,prefix:string,indent:string,depth:number,flat:boolean}
function listLines(root:DocumentFragment){
  const lines=new Map<Element,ListLine>()
  for(const list of root.querySelectorAll('ul,ol')){
    if(list.closest('table'))continue
    const ancestor=list.parentElement?.closest('li')
    const parent=ancestor?lines.get(ancestor):undefined
    const depth=parent?parent.depth+1:0
    const items=Array.from(list.children).filter(el=>el.tagName==='LI')
    const ordered=list.tagName==='OL'
    const reversed=ordered&&list.hasAttribute('reversed')
    let ordinal=ordered&&list.hasAttribute('start')?(list as HTMLOListElement).start:reversed?items.length:1
    const flat=parent?.flat??items.some(item=>item.querySelector('table')||
      item.querySelectorAll('li,p,img,pre,hr,h1,h2,h3,h4,h5,h6').length>100)
    const indent='　'.repeat(Math.max(0,depth-(flat?0:1)))
    const explicit=ordered&&(flat||reversed||ordinal!==1||!!indent||items.some(el=>el.hasAttribute('value'))||
      depth>0&&!!list.querySelector('ol,ul,pre,img'))
    for(const item of items){
      if(ordered&&item.hasAttribute('value'))ordinal=(item as HTMLLIElement).value
      const prefix=indent+(explicit?ordinal+'. ':indent?'• ':'')
      lines.set(item,{depth,flat,indent,prefix,group:!flat&&!parent})
      ordinal+=reversed?-1:1
    }
  }
  return lines
}

export function notionBlocks(root:DocumentFragment,outline=true){
  const result:Block[]=[]
  const lines=outline?listLines(root):undefined
  function finishItem(from:number,kind:string,extra:object,plan:ListLine){
    const first=result[from]
    // An image-only item still needs its parent bullet or checkbox.
    if(first?.type!==kind)result.splice(from,0,block(kind,{rich_text:[],...extra}))
    const head=result[from][kind] as {rich_text:Run[],children?:Block[]}
    const prefix=kind==='to_do'&&plan.prefix.endsWith('• ')?plan.indent:plan.prefix
    if(prefix){
      head.rich_text.unshift(...text(prefix))
      if(kind!=='to_do')result[from]=block('paragraph',head)
      if(head.rich_text.length>100)result.splice(from+1,0,block('paragraph',{rich_text:head.rich_text.splice(100)}))
    }
    const count=result.length-from-1
    if(plan.group&&count&&count<=100){
      // A child cannot be split across API calls. Keep oversized groups
      // sequential at the top level and retain their complete contents.
      const encoded=JSON.stringify(result.slice(from),(key,v)=>key==='marker'?'x'.repeat(96):v)
      if(encoder.encode(encoded).length<=maxPayload)head.children=result.splice(from+1)
    }
  }
  function emit(type:string,items:Run[],extra:object={}){
    for(const [i,piece] of groups(outline?compactRuns(items):items,outline).entries()){
      const kind=i&&!(outline&&type==='quote')?'paragraph':type
      result.push(block(kind,{rich_text:piece,...(!i?extra:{})}))
    }
  }
  const tableImages:HTMLElement[]=[]
  function image(el:HTMLElement,prefix=''){
    const caption=text(prefix+(el.getAttribute('alt')||''))
    if(outline&&(caption.length>100||encoder.encode(JSON.stringify(caption)).length>maxPayload))
      throw Error('Notion 图注过长，请将部分说明移到正文')
    result.push(block('image',{marker:el.getAttribute('src'),caption}))
  }
  function visit(container:ParentNode,kind='paragraph',base:Style={},extra:object={},cell=false,link?:string):Run[]{
    let runs:Run[]=[]
    function flush(){
      if(cell)return
      if(runs.some(run=>run.type==='equation'||run.text.content.trim())){
        emit(kind,runs,extra)
        if(!outline||kind!=='quote')kind='paragraph'
        extra={}
      }
      runs=[]
    }
    function inline(value:string,style:Style,link?:string){
      if(style.code){runs.push(...text(value,style,link));return}
      let last=0
      for(const match of value.matchAll(formulas())){
        runs.push(...text(value.slice(last,match.index),style,link))
        const data=equation(match.slice(1).find(v=>v!==undefined)!)
        if(!cell&&isDisplay(match[0])){flush();result.push(block('equation',data))}
        else runs.push({type:'equation',equation:data})
        last=match.index+match[0].length
      }
      runs.push(...text(value.slice(last),style,link))
    }
    // A Notion cell only accepts inline runs. Delimit its block children
    // without adding a spurious newline at either edge or parsing TeX in PRE.
    let pendingBreak=false
    const list=cell&&container.nodeName==='OL'?container as HTMLOListElement:null
    const reverse=outline&&list?.hasAttribute('reversed')
    let number=reverse&&!list?.hasAttribute('start')?list!.querySelectorAll(':scope > li').length:list?.start??1
    function separate(){
      const last=runs.at(-1)
      if(pendingBreak&&last&&(last.type!=='text'||!last.text.content.endsWith('\n')))runs.push(...text('\n'))
      pendingBreak=false
    }
    function walk(node:Node,style:Style,url?:string){
      if(node.nodeType===3){
        const value=node.textContent||''
        if(cell&&(!runs.length||pendingBreak)&&!value.trim())return
        if(outline&&!cell&&!value.trim()&&node.parentNode===container&&(!runs.length||!node.nextSibling||
          /^(P|DIV|UL|OL|LI|BLOCKQUOTE|PRE|HR|TABLE|DETAILS|SUMMARY|H[1-6])$/.test(node.nextSibling.nodeName)))return
        separate()
        inline(value,style,url)
        return
      }
      if(node.nodeType!==1)return
      const el=node as HTMLElement
      const tag=el.tagName
      if(tag==='BR'){pendingBreak=false;runs.push(...text('\n'));return}
      if(tag==='IMG'){
        if(cell){
          separate()
          tableImages.push(el)
          runs.push(...text('〔图 '+tableImages.length+'〕'))
          return
        }
        flush()
        image(el)
        return
      }
      if(/^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|HR|TABLE|DETAILS|SUMMARY)$/.test(tag)){
        if(cell){
          if(tag==='TABLE')throw Error('Notion 表格不支持嵌套表格，请将内层表格单独放置。')
          if(tag==='HR'){pendingBreak=true;return}
          const items=tag==='PRE'?text(codeText(el),{...style,code:true}):visit(el,'paragraph',style,{},true,url)
          if(outline&&tag==='LI'&&list&&el.hasAttribute('value'))number=(el as HTMLLIElement).value
          const prefix=tag==='LI'?list?number+'. ':'• ':''
          if(tag==='LI')number+=reverse?-1:1
          if(items.length||prefix){
            pendingBreak=true
            separate()
            if(prefix)runs.push(...text(prefix))
            runs.push(...items)
            pendingBreak=true
          }
          return
        }
        if(tag==='P'&&kind!=='paragraph'){
          for(const child of el.childNodes)walk(child,style,url)
          flush()
          return
        }
        flush()
        if(outline&&(tag==='UL'||tag==='OL')&&/^(?:bulleted_list_item|numbered_list_item|to_do)$/.test(kind)){
          // An empty parent with a same-kind sublist is still a separate item.
          result.push(block(kind,{rich_text:[],...extra}))
          kind='paragraph'
          extra={}
        }
        if(tag==='HR')result.push(block('divider',{}))
        else if(tag==='PRE'){
          const code=el.querySelector('code')||el
          const lang=code.className.match(/language-([^\s]+)/)?.[1]?.toLowerCase()||''
          const language=languages.has(lang)?lang:Object.hasOwn(aliases,lang)?aliases[lang]:'plain text'
          const items=text(codeText(el),undefined,undefined,outline)
          for(const rich_text of groups(items,outline))result.push(block('code',{language,rich_text}))
        }else if(tag==='TABLE'){
          const {rows,width}=tableGeometry(el as HTMLTableElement,'Notion')
          if(!rows.length)return
          if(!width)throw Error('Notion 表格没有可用的列')
          const columns=rows[0].header
          const data=columns?rows.slice(1):rows
          const headers=!!data.length&&data.every(({cells})=>cells[0]?.left===0&&cells[0].cell.tagName==='TH')
          const children=rows.map(row=>{
            // A span is represented by its top-left value and blank cells.
            const cells=Array.from({length:width},()=>[] as Run[])
            for(const {cell,left} of row.cells){
              cells[left]=visit(cell,'paragraph',{}, {},true)
              if(cells[left].length>100)throw Error('Notion 表格单元格内容过长')
            }
            return block('table_row',{cells})
          })
          for(const [i,rows] of groups(children,outline).entries())result.push(block('table',{table_width:width,
            has_column_header:!i&&columns,has_row_header:headers,children:rows}))
          tableImages.splice(0).forEach((el,index)=>image(el,'图 '+(index+1)+' '))
        }else if(tag==='LI'){
          const task=el.querySelector(':scope > .notion-task-marker,:scope > .md-check,:scope > p:first-child > .md-check,:scope > input[type=checkbox]')
          const kind=task?'to_do':el.parentElement?.tagName==='OL'?'numbered_list_item':'bulleted_list_item'
          const extra=task?{checked:task.hasAttribute('checked')||/☑|\[x\]/i.test(task.textContent||'')}:{}
          const start=result.length
          visit(el,kind,style,extra)
          const plan=lines?.get(el)
          if(plan)finishItem(start,kind,extra,plan)
        }else if(/^H[1-3]$/.test(tag))visit(el,'heading_'+tag[1],style)
        else if(/^H[4-6]$/.test(tag)||tag==='SUMMARY')visit(el,'paragraph',{...style,bold:true})
        else visit(el,tag==='BLOCKQUOTE'||kind==='quote'?'quote':'paragraph',style)
        return
      }
      if(kind==='to_do'&&el.matches('.notion-task-marker,.md-check'))return
      const next={...style}
      if(tag==='STRONG'||tag==='B')next.bold=true
      if(tag==='EM'||tag==='I')next.italic=true
      if(tag==='S'||tag==='DEL')next.strikethrough=true
      if(tag==='U')next.underline=true
      if(tag==='CODE')next.code=true
      if(tag==='MARK')next.color='yellow_background'
      if(tag==='A'){
        const href=el.getAttribute('href')||''
        if(/^(https?:\/\/|mailto:)/i.test(href)){
          if(href.length>2000)throw Error('Notion 链接超过 2000 个字符，请缩短链接')
          url=href
        }
      }
      for(const child of el.childNodes)walk(child,next,url)
    }
    for(const node of container.childNodes)walk(node,base,link)
    flush()
    return outline&&cell?compactRuns(runs):runs
  }
  visit(root)
  if(!result.length)throw Error('没有可保存到 Notion 的正文')
  return result
}
