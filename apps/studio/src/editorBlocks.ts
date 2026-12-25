import {markdownParser,markdownFormulaRanges} from './markdown'
import {formulaIndent,isDisplay} from './formulaSyntax'
import {insideCode} from './pasteReferences'

export type Alignment='left'|'center'|'right'|''
export type Grid={cells:string[][],align:Alignment[]}
type Range={from:number,to:number}
type Content={kind:'formula',value:string,display:boolean,inCell?:boolean}|{kind:'table',grid:Grid}|{kind:'code',value:string,language:string}
export type Block=Content&Range&{editing:boolean}
const blank=(count:number)=>Array<string>(count).fill('')

export function pasteGrid(grid:Grid,row:number,col:number,source:string):Grid{
  const data=source.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n').map(line=>line.split('\t'))
  const width=data.reduce((max,line)=>Math.max(max,col+line.length),grid.align.length)
  const height=Math.max(grid.cells.length,row+data.length)
  if(width*height>5000)throw Error('单张表格最多 5000 个单元格，请拆成多张表格。')
  const cells=Array.from({length:height},(_,i)=>{
    const line=grid.cells[i]??[]
    return line.concat(blank(width-line.length))
  })
  data.forEach((line,i)=>cells[row+i].splice(col,line.length,...line))
  return {cells,align:[...grid.align,...Array<Alignment>(width-grid.align.length).fill('')]}
}

function splitRow(line:string){
  const cells=['']
  for(const c of line.trim()){
    const value=cells[cells.length-1]
    if(c==='|'&&!/\\$/.test(value))cells.push('')
    else if(c==='|')cells[cells.length-1]=value.slice(0,-1)+'|'
    else cells[cells.length-1]+=c
  }
  if(cells[0]==='')cells.shift()
  if(cells.at(-1)==='')cells.pop()
  return cells.map(cell=>cell.trim())
}
export function readGrid(source:string):Grid{
  const [header,separator,...rows]=source.split('\n').map(splitRow)
  const align=separator.map<Alignment>(s=>s.startsWith(':')?s.endsWith(':')?'center':'left':s.endsWith(':')?'right':'')
  const cells=[header,...rows]
  if(!align.length||cells.some(row=>row.length>align.length)||align.length!==header.length||separator.some(s=>!/^:?-+:?$/.test(s)))
    throw Error('表格列数或分隔符不一致，请先检查 Markdown 原文。')
  if(align.length*cells.length>5000)throw Error('较大表格请直接编辑 Markdown 原文。')
  return {cells:cells.map(row=>row.concat(blank(align.length-row.length))),align}
}

export function gridMarkdown({cells,align}:Grid){
  const line=(row:string[])=>'| '+row.map(v=>v.trim().replaceAll('|','\\|')).join(' | ')+' |'
  const markers={'':'---',left:':---',center:':---:',right:'---:'}
  return [line(cells[0]),line(align.map(a=>markers[a])),...cells.slice(1).map(line)].join('\n')
}

export function openBlock(kind:Block['kind'],source:string,selection:Range):Block{
  const {from,to}=selection
  const selected=source.slice(from,to)
  const tree=markdownParser.parse(source)
  let inCell=false
  for(const side of [1,-1] as const){
    for(let node=tree.resolve(from,side);node.parent;node=node.parent){
      if(node.to<to)continue
      const range={from:node.from,to:node.to,editing:true}
      if(node.name==='Table'){
        inCell=true
        if(kind==='code')throw Error('表格内请使用行内代码。')
      }
      if(node.name==='Table'&&kind==='table'){
        if(node.parent.name!=='Document')throw Error('嵌套表格请直接编辑 Markdown 原文。')
        return {...range,kind,grid:readGrid(source.slice(node.from,node.to))}
      }
      if(kind==='code'&&node.name==='FencedCode'){
        const marks=node.getChildren('CodeMark')
        if(marks.length!==2||node.parent.name!=='Document')throw Error('请先检查代码块的缩进和结束标记。')
        const [head,...lines]=source.slice(node.from,node.to).split('\n')
        return {...range,kind,language:head.slice(marks[0].to-node.from).trim(),value:lines.slice(0,-1).join('\n')}
      }
    }
  }
  if(insideCode(tree,selection))throw Error('请将光标放在代码之外再插入。')
  const range={from,to,editing:false}
  if(kind==='formula'){
    for(const {start,length} of markdownFormulaRanges(source,tree)){
      if(start>from)break
      if(start+length<to)continue
      const raw=source.slice(start,start+length)
      const size=raw.startsWith('$')&&!raw.startsWith('$$')?1:2
      const display=isDisplay(raw)
      const indent=display&&formulaIndent(source.slice(source.lastIndexOf('\n',start-1)+1,start))
      let value=raw.slice(size,-size)
      if(indent){
        // Strip only the Markdown container, leaving TeX comparisons intact.
        const quotes=indent.split('>').length-1
        value=value.split('\n').map((line,i)=>{
          if(!i)return line
          if(line.startsWith(indent))return line.slice(indent.length)
          for(let n=0;n<quotes;n++)line=line.replace(/^[ \t]*>[ \t]?/,'')
          return line
        }).join('\n')
      }
      return {from:start,to:start+length,editing:true,kind,value:value.trim(),display,inCell}
    }
    const lineStart=from?source.lastIndexOf('\n',from-1)+1:0
    const lineEnd=source.indexOf('\n',to)
    const alone=formulaIndent(source.slice(lineStart,from))!==undefined&&!source.slice(to,lineEnd<0?undefined:lineEnd).trim()
    if(inCell&&/[\n|]/.test(selected))throw Error('请在一个单元格内插入公式。')
    return {...range,kind,value:selected.trim(),display:!inCell&&(alone||selected.includes('\n')),inCell}
  }
  if(kind==='code')return {...range,kind,value:selected,language:''}
  const grid:Grid={align:['','',''],cells:[blank(3),blank(3),blank(3)]}
  return {...range,kind,grid:selected?pasteGrid({cells:[['']],align:['']},0,0,selected):grid}
}

export function blockMarkdown(block:Block,after=''){
  if(block.kind==='table')return gridMarkdown(block.grid)
  if(block.kind==='formula'){
    const value=block.value.trim()
    if(block.display)return '$$\n'+value+'\n$$'
    return /^\d/.test(after)?'\\('+value+'\\)':'$'+value+'$'
  }
  // Keep literal fences in examples, including Markdown tutorials.
  let length=3
  for(const match of block.value.matchAll(/^ {0,3}(~+)/gm))length=Math.max(length,match[1].length+1)
  const fence='~'.repeat(length)
  return fence+block.language+'\n'+block.value+'\n'+fence
}

export function blockChange(source:string,block:Block){
  const {from,to}=block
  const before=source.slice(0,from),after=source.slice(to)
  let content=blockMarkdown(block,after)
  const indent=block.kind==='formula'&&block.display&&/^[ \t]*(?:\r?\n|$)/.test(after)
    &&formulaIndent(before.slice(before.lastIndexOf('\n')+1))
  if(indent)content=content.replaceAll('\n','\n'+indent)
  const inline=block.kind==='formula'&&!block.display
  const pad=!indent&&!inline&&(!block.editing||block.kind==='formula'&&!isDisplay(source.slice(from,to)))
  const left=pad&&before&&!before.endsWith('\n\n')?before.endsWith('\n')?'\n':'\n\n':''
  const right=pad&&!after.startsWith('\n\n')?after.startsWith('\n')?'\n':'\n\n':''
  const insert=left+content+right
  return {changes:{from,to,insert},selection:{anchor:from+insert.length},scrollIntoView:true}
}
