import {formulas,isDisplay} from './formulaSyntax'

type Style={bold?:boolean,italic?:boolean,strikethrough?:boolean,underline?:boolean,code?:boolean,color?:string}
type Run={type:'text',text:{content:string,link?:{url:string}},annotations?:Style}|{type:'equation',equation:{expression:string}}
type Block={type:string,[field:string]:unknown}
const block=(type:string,fields:object):Block=>({type,[type]:fields})
const languages=new Set('bash c c# c++ clojure css dart diff docker elixir erlang go graphql haskell html java javascript json julia kotlin latex less lua markdown matlab mermaid objective-c perl php powershell python r ruby rust sass scala scss shell sql swift typescript xml yaml'.split(' '))
const aliases:Record<string,string>={js:'javascript',ts:'typescript',sh:'shell',py:'python',yml:'yaml',cpp:'c++',cs:'c#',golang:'go'}
function text(value:string,annotations?:Style,url?:string):Run[]{
  const parts:Run[]=[]
  // Notion caps each rich-text run. Keep both halves of a surrogate together.
  for(let i=0;i<value.length;){
    let end=Math.min(value.length,i+2000)
    if(end<value.length&&/[\uD800-\uDBFF]/.test(value[end-1]))end--
    parts.push({type:'text',text:{content:value.slice(i,end),...(url?{link:{url}}:{})},annotations})
    i=end
  }
  return parts
}
function equation(source:string){
  const expression=source.trim()
  if(!expression||expression.length>1000)throw Error('Notion 公式需为 1 至 1000 个字符')
  return {expression}
}

export function notionBlocks(root:DocumentFragment){
  const result:Block[]=[]
  function emit(type:string,items:Run[],extra:object={}){
    for(let i=0;i<items.length;i+=100)
      result.push(block(i?'paragraph':type,{rich_text:items.slice(i,i+100),...(!i?extra:{})}))
  }
  const tableImages:HTMLElement[]=[]
  function image(el:HTMLElement,prefix=''){
    result.push(block('image',{marker:el.getAttribute('src'),caption:text(prefix+(el.getAttribute('alt')||''))}))
  }
  function visit(container:ParentNode,kind='paragraph',base:Style={},extra:object={},cell=false):Run[]{
    let runs:Run[]=[]
    function flush(){
      if(cell)return
      if(runs.some(run=>run.type==='equation'||run.text.content.trim())){
        emit(kind,runs,extra)
        kind='paragraph'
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
    function walk(node:Node,style:Style,url?:string){
      if(node.nodeType===3){inline(node.textContent||'',style,url);return}
      if(node.nodeType!==1)return
      const el=node as HTMLElement
      const tag=el.tagName
      if(tag==='BR'){runs.push(...text('\n'));return}
      if(tag==='IMG'){
        if(cell){
          tableImages.push(el)
          runs.push(...text('〔图 '+tableImages.length+'〕'))
          return
        }
        flush()
        image(el)
        return
      }
      if(!cell&&/^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|HR|TABLE|DETAILS|SUMMARY)$/.test(tag)){
        if(tag==='P'&&kind!=='paragraph'){
          for(const child of el.childNodes)walk(child,style,url)
          flush()
          return
        }
        flush()
        if(tag==='HR')result.push(block('divider',{}))
        else if(tag==='PRE'){
          const code=el.querySelector('code')||el
          const lang=code.className.match(/language-([^\s]+)/)?.[1]?.toLowerCase()||''
          const language=languages.has(lang)?lang:Object.hasOwn(aliases,lang)?aliases[lang]:'plain text'
          const items=text(code.textContent||'')
          for(let i=0;i<items.length;i+=100)result.push(block('code',{language,rich_text:items.slice(i,i+100)}))
        }else if(tag==='TABLE'){
          const rows=Array.from((el as HTMLTableElement).rows)
          if(!rows.length)return
          // Notion cannot merge cells. Reserve empty slots so a span never
          // moves the next value into the wrong column.
          const occupied:number[]=[]
          const grid=rows.map((row,r)=>{
            const cells:Run[][]=[]
            let i=0
            for(const field of row.cells){
              while(occupied[i]>r)i++
              if(i+field.colSpan>100)throw Error('Notion 表格最多支持 100 列')
              cells[i]=visit(field,'paragraph',{}, {},true)
              for(let j=0;j<field.colSpan;j++)occupied[i++]=r+(field.rowSpan||rows.length)
            }
            return cells
          })
          const width=occupied.length
          if(!width)throw Error('Notion 表格没有可用的列')
          const children=grid.map(row=>{
            const cells=Array.from({length:width},(_,i)=>row[i]||[])
            if(cells.some(c=>c.length>100))throw Error('Notion 表格单元格内容过长')
            return block('table_row',{cells})
          })
          for(let i=0;i<children.length;i+=100)result.push(block('table',{table_width:width,
            has_column_header:!i&&!!rows[0].querySelector('th'),has_row_header:false,children:children.slice(i,i+100)}))
          tableImages.splice(0).forEach((el,index)=>image(el,'图 '+(index+1)+' '))
        }else if(tag==='LI'){
          const task=el.querySelector(':scope > .notion-task-marker,:scope > .md-check,:scope > p:first-child > .md-check,:scope > input[type=checkbox]')
          if(task)visit(el,'to_do',style,{checked:task.hasAttribute('checked')||/☑|\[x\]/i.test(task.textContent||'')})
          else visit(el,el.parentElement?.tagName==='OL'?'numbered_list_item':'bulleted_list_item',style)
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
    for(const node of container.childNodes)walk(node,base)
    flush()
    return runs
  }
  visit(root)
  if(!result.length)throw Error('没有可保存到 Notion 的正文')
  return result
}
