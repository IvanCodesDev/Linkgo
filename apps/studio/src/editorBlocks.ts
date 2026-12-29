import {markdownParser,markdownFormulaRanges,protectTableCells} from './markdown'
import {formulaIndent,isDisplay} from './formulaSyntax'
import {tableCoordinates} from './tablePipes'
import {insideCode} from './pasteReferences'

export type Alignment='left'|'center'|'right'|''
export type Grid={cells:string[][],align:Alignment[]}
type Range={from:number,to:number}
type Content={kind:'formula',value:string,display:boolean,inCell?:boolean}|{kind:'table',grid:Grid}|{kind:'code',value:string,language:string}
export type Block=Content&Range&{editing:boolean}
const blank=(count:number)=>Array<string>(count).fill('')

const tooManyCells='单张表格最多 5000 个单元格，请拆成多张表格。'

// Spreadsheets quote fields containing tabs, quotes or line breaks. A
// simple split moves the remainder of the row under the wrong headings.
function clipboardGrid(source:string):Grid{
  const text=source.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').replace(/\n$/,'')
  // A browser selection often includes the blank line on either side of
  // a Markdown table. Never trim the TSV input: empty cells are positions.
  if(!text.includes('\t')&&text.includes('|')){
    const markdown=text.trim()
    const rule=markdown.split('\n',2)[1]
    if(rule?.includes('|')&&/^[ |:-]+$/.test(rule)&&rule.includes('-')){
      // Each non-separator row takes at least one cell. Bound very tall
      // selections before constructing the Markdown syntax tree.
      let lines=1
      for(let i=markdown.indexOf('\n');i>=0;i=markdown.indexOf('\n',i+1)){
        if(++lines>5001)throw Error(tooManyCells)
      }
      return readGrid(protectTableCells(markdown))
    }
  }
  const cells:string[][]=[[]]
  const quoted=/"((?:[^"]|"")*)"(?=\t|\n|$)/y
  let count=0
  for(let offset=0;offset<=text.length;offset++){
    if(++count>5000)throw Error(tooManyCells)
    let value:string
    quoted.lastIndex=offset
    const field=text[offset]==='"'&&quoted.exec(text)
    if(field){
      value=field[1].replaceAll('""','"').replaceAll('\n','<br>')
      offset=quoted.lastIndex
    }else{
      const start=offset
      while(offset<text.length&&text[offset]!=='\t'&&text[offset]!=='\n')offset++
      value=text.slice(start,offset)
    }
    cells[cells.length-1].push(value)
    if(text[offset]==='\n')cells.push([])
  }
  return {cells,align:[]}
}

export function pasteGrid(grid:Grid,row:number,col:number,source:string|Grid):Grid{
  const {cells:data,align:incoming}=typeof source==='string'?clipboardGrid(source):source
  const width=data.reduce((max,line)=>Math.max(max,col+line.length),grid.align.length)
  const height=Math.max(grid.cells.length,row+data.length)
  if(width*height>5000)throw Error(tooManyCells)
  const cells=Array.from({length:height},(_,i)=>{
    const line=grid.cells[i]??[]
    return line.concat(blank(width-line.length))
  })
  data.forEach((line,i)=>cells[row+i].splice(col,line.length,...line))
  const align=Array.from({length:width},(_,i)=>grid.align[i]??incoming[i-col]??'')
  return {cells,align}
}

function splitRow(line:string){
  const cells=['']
  let escaped=false
  for(const c of line.trim()){
    if(c==='|'&&!escaped){
      // A leading and a trailing pipe can each add an empty sentinel.
      if(cells.length>=5002)throw Error(tooManyCells)
      cells.push('')
    }
    else if(c==='|')cells[cells.length-1]=cells[cells.length-1].slice(0,-1)+'|'
    else cells[cells.length-1]+=c
    escaped=c==='\\'&&!escaped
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

// A plain bar needs the GFM escape. TeX \| denotes a double bar; use
// its named equivalent to avoid an even slash count splitting a cell.
function cellFormula(value:string){
  return value.replace(/(\\*)\|/g,(_,slashes:string,index:number)=>
    slashes.length%2?slashes.slice(1)+'\\Vert'+(/[a-z]/i.test(value[index+slashes.length+1]||'')?' ':''):slashes+'\\|')
}

function gridCell(raw:string){
  const value=raw.trim()
  if(!value.includes('\\|'))return value.replaceAll('|','\\|')
  const prose=(text:string)=>text.replace(/(\\*)\|/g,(_,slashes:string)=>slashes+(slashes.length%2?'\\\\|':'\\|'))
  const parts:string[]=[]
  let offset=0
  for(const {start,length} of markdownFormulaRanges(value)){
    parts.push(prose(value.slice(offset,start)),cellFormula(value.slice(start,start+length)))
    offset=start+length
  }
  return parts.join('')+prose(value.slice(offset))
}

export function gridMarkdown({cells,align}:Grid){
  const line=(row:string[])=>'| '+row.map(gridCell).join(' | ')+' |'
  const markers={'':'---',left:':---',center:':---:',right:'---:'}
  return [line(cells[0]),line(align.map(a=>markers[a])),...cells.slice(1).map(line)].join('\n')
}

export function openBlock(kind:Block['kind'],source:string,selection:Range):Block{
  const table=tableCoordinates(source,markdownParser)
  if(!table)return blockAt(kind,source,selection)
  const {normalized,original,text}=table
  const block=blockAt(kind,text,{from:normalized(selection.from),to:normalized(selection.to)})
  return {...block,from:original(block.from),to:original(block.to)}
}

// Keep the first marker in place. Continuation lines repeat quote
// markers but replace list markers with indentation. A compact ">" still
// consumes one optional space, which must not come from a code sample.
function continuation(source:string,from:number){
  const start=from?source.lastIndexOf('\n',from-1)+1:0
  return formulaIndent(source.slice(start,from))?.replace(/>$/,'> ')
}

function blockAt(kind:Block['kind'],source:string,selection:Range):Block{
  const {from,to}=selection
  const selected=source.slice(from,to)
  const tree=markdownParser.parse(source)
  let inCell=false
  for(const side of [1,-1] as const){
    for(let node=tree.resolve(from,side);node.parent;node=node.parent){
      if(node.to<to)continue
      // Lezer masks CR as a space. Leave both bytes of the newline
      // following the final row or closing fence outside the edit.
      const end=source.slice(node.to-1,node.to+1)==='\r\n'?node.to-1:node.to
      const range={from:node.from,to:end,editing:true}
      if(node.name==='Table'){
        inCell=true
        if(kind==='code')throw Error('表格内请使用行内代码。')
      }
      if(node.name==='Table'&&kind==='table'){
        if(continuation(source,node.from)===undefined)throw Error('请先检查表格的缩进。')
        // Parse only the row spans. The siblings between them include
        // quote markers which would otherwise end up in the first cell.
        const lines:string[]=[]
        for(let row=node.firstChild;row;row=row.nextSibling){
          if(/^Table(?:Row|Header|Delimiter)$/.test(row.name))lines.push(source.slice(row.from,row.to))
        }
        return {...range,kind,grid:readGrid(lines.join('\n'))}
      }
      if(kind==='code'&&node.name==='FencedCode'){
        const marks=node.getChildren('CodeMark')
        const indent=continuation(source,node.from)
        if(marks.length!==2||indent===undefined)throw Error('请先检查代码块的缩进和结束标记。')
        const [head,...lines]=source.slice(node.from,end).split(/\r?\n/)
        lines.pop()
        // Lezer knows where compact quotes or irregular list indents
        // stop. For uniform blocks also remove the fence's own indentation.
        const value=lines.every(line=>line.startsWith(indent)||!line.trim())?
          lines.map(line=>line.slice(indent.length)).join('\n'):
          node.getChildren('CodeText').map(part=>source.slice(part.from,part.to)).join('').replace(/\r(?=\n|$)/g,'')
        return {...range,kind,language:head.slice(marks[0].to-node.from).trim(),value}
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
      if(inCell)value=value.replaceAll('\\|','|')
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

// Indent each selected line once. When the selection ends at column
// zero it includes the preceding newline, not the next line's contents.
export function indentCode(value:string,start:number,end:number,back:boolean){
  if(!back&&start===end){
    return {value:value.slice(0,start)+'    '+value.slice(start),start:start+4,end:end+4}
  }
  const first=start?value.lastIndexOf('\n',start-1)+1:0
  const newline=value.indexOf('\n',Math.max(start,end-1))
  const stop=newline<0?value.length:newline
  let from=start,to=end,offset=first,shift=0
  const lines=value.slice(first,stop).split('\n').map(line=>{
    const next=back?line.replace(/^(?:\t| {1,4})/,''):line?'    '+line:line
    const delta=next.length-line.length
    if(offset===first&&(start!==first||start===end))from=Math.max(first,start+delta)
    to=Math.max(offset+shift,to+delta)
    shift+=delta
    offset+=line.length+1
    return next
  })
  if(!shift)return
  return {value:value.slice(0,first)+lines.join('\n')+value.slice(stop),start:from,end:to}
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
  if(block.kind==='formula'&&block.inCell)content=cellFormula(content)
  const standalone=/^[ \t]*(?:\r?\n|$)/.test(after)
  const indent=(block.kind==='formula'?block.display&&standalone:block.editing||standalone)&&continuation(source,from)
  if(indent)content=content.replaceAll('\n','\n'+indent)
  const inline=block.kind==='formula'&&!block.display
  const pad=!indent&&!inline&&(!block.editing||block.kind==='formula'&&!isDisplay(source.slice(from,to)))
  const left=pad&&before&&!before.endsWith('\n\n')?before.endsWith('\n')?'\n':'\n\n':''
  const right=pad&&!after.startsWith('\n\n')?after.startsWith('\n')?'\n':'\n\n':''
  const value=left+content+right
  const insert=source.includes('\r\n')?value.replace(/\r?\n/g,'\r\n'):value
  return {changes:{from,to,insert},selection:{anchor:from+insert.length},scrollIntoView:true}
}
