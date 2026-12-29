import {tableGeometry} from './tableSections'
import {cleanBodyElement} from './data'
import {markdownParser,pastedMarkdown} from './markdown'
import {normalizeClipboardTables,plainTableMarkdown} from './clipboardTables'

// 51CTO displays raw HTML tables as text. Older drafts can still contain
// Notion's cell wrappers even after clipboard normalization was added.
// Work on the marked delivery copy only, never on the saved article.
export function ctoMarkdown(source:string,expected:DocumentFragment){
  const chunks:string[]=[]
  let cursor=0
  markdownParser.parse(source).iterate({enter({name,from,to,node}){
    // Spreadsheet cells can also bring line breaks into an existing GFM
    // table. Never change a literal example, URL or surrounding paragraph.
    if(name==='HTMLTag'&&/^<br[ \t]*\/?>$/i.test(source.slice(from,to))){
      for(let parent=node.parent;parent;parent=parent.parent){
        if(parent.name==='TableCell'){
          chunks.push(source.slice(cursor,from),' / ')
          cursor=to
          break
        }
      }
      return false
    }
    if(name!=='HTMLBlock')return
    const block=source.slice(from,to)
    if(!/^<table[\s>]/i.test(block))return
    const prefix=source.slice(source.lastIndexOf('\n',from-1)+1,from)
    const indent=prefix.replace(/(?:[-+*]|\d+[.)])\s+$/,m=>' '.repeat(m.length))
    for(const match of block.matchAll(/<table(?=[\s>])[\s\S]*?<\/table\s*>/gi)){
      const start=from+match.index
      const html=match[0]
      const root=cleanBodyElement(html)
      const table=root.querySelector('table')
      if(!table||table.querySelector('table'))throw Error('51CTO 不支持嵌套表格，请将内层表格单独放置。')
      // ctoTable moves the table to its own fragment. Keep its caption
      // (including images and links) immediately before the pipe table.
      const converted=ctoTable(table)
      const caption=root.childElementCount?pastedMarkdown(root.innerHTML,undefined,undefined,true).trim():''
      const md=caption?caption+'\n\n'+converted:converted
      const before=source.slice(cursor,start)
      chunks.push(before)
      // Unlike HTML, a pipe table cannot interrupt a paragraph.
      if(start!==from)chunks.push('\n\n'+indent)
      else if(!prefix&&before.trim()&&!/\n\s*\n$/.test(before))chunks.push('\n')
      chunks.push(md.replaceAll('\n','\n'+indent))
      cursor=start+html.length
      if(cursor<to&&!/^<table[\s>]/i.test(source.slice(cursor,cursor+7)))chunks.push('\n'+indent)
    }
    return false
  }})
  if(!chunks.length)return source
  // Pipe tables always have one header row, even if the HTML used TD
  // throughout. Retain the independent text, link and image checks.
  for(const table of expected.querySelectorAll('table'))projectTable(table)
  return chunks.join('')+source.slice(cursor)
}

// GFM has one header row and one alignment per column. Keep the content
// in the top-left cell of each span. Fill covered coordinates without
// repeating text, images or links. Code fences cannot live inside a row.
function projectTable(table:HTMLTableElement){
  const {rows:layout,width}=tableGeometry(table,'51CTO')
  const rows=layout.map(item=>item.row)
  const grid=layout.map(({cells})=>{
    const fields:HTMLTableCellElement[]=[]
    for(const {cell,left} of cells)fields[left]=cell
    return fields
  })
  const doc=table.ownerDocument
  const notes=doc.createDocumentFragment()
  let code=0
  for(const pre of table.querySelectorAll('pre')){
    const label='表内代码 '+(++code)
    const title=doc.createElement('p')
    title.textContent=label
    pre.replaceWith(label)
    notes.append(title,pre)
  }
  for(const br of table.querySelectorAll('br'))br.replaceWith(' / ')
  // Clipboard editors also represent a soft break as two sibling paragraphs.
  const blocks=table.querySelectorAll('td p,th p,td div,th div')
  for(const block of blocks){
    const next=block.nextElementSibling
    if(next?.matches('p,div')&&block.textContent?.trim()&&next.textContent?.trim())block.after(' / ')
  }
  for(const block of blocks)block.replaceWith(...block.childNodes)
  for(let j=0;j<width;j++){
    const align=grid.find(row=>row[j]?.hasAttribute('align'))?.[j]?.getAttribute('align')?.toLowerCase()
    for(const [i,row] of rows.entries()){
      const tag=i?'td':'th'
      const original=grid[i][j]
      const cell=doc.createElement(tag)
      if(original)cell.append(...original.childNodes)
      if(align)cell.setAttribute('align',align)
      if(!j)row.replaceChildren()
      row.append(cell)
    }
  }
  table.after(notes)
}

function ctoTable(table:HTMLTableElement){
  const root=table.ownerDocument.createDocumentFragment()
  root.append(table)
  normalizeClipboardTables(root)
  projectTable(table)
  const notes=Array.from(root.children).slice(1).map(el=>pastedMarkdown(el.outerHTML))
  const suffix=notes.length?'\n\n'+notes.join('\n\n'):''
  const plain=plainTableMarkdown(table)
  if(plain)return plain+suffix
  const rows=Array.from(table.rows)
  const lines:string[]=[]
  for(const [i,row] of rows.entries()){
    const cells=Array.from(row.cells,cell=>{
      const value=pastedMarkdown(cell.innerHTML).trim()
      if(/[\r\n]/.test(value))throw Error('51CTO 表格单元格内有多行内容，请拆成多行表格。')
      return value.replaceAll('|','\\|')
    })
    lines.push('| '+cells.join(' | ')+' |')
    if(!i)lines.push('| '+Array.from(row.cells,cell=>{
      const align=cell.getAttribute('align')?.toLowerCase()
      return align==='center'?':---:':align==='right'?'---:':align==='left'?':---':'---'
    }).join(' | ')+' |')
  }
  return lines.join('\n')+suffix
}
