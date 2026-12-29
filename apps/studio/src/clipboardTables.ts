import {normalizeTableSections} from './tableSections'

// A desktop selection can start at a cell, row or section. Restore just
// the missing parents, keeping distinct runs and intervening prose apart.
function wrapRuns(root:DocumentFragment,selector:string,parent:string,role?:string){
  let group:Element|undefined
  for(const node of Array.from(root.childNodes)){
    if(node.nodeType===Node.COMMENT_NODE||node.nodeType===Node.TEXT_NODE&&!node.textContent?.trim())continue
    if(!(node instanceof Element)||!node.matches(selector)){group=undefined;continue}
    if(!group){
      group=root.ownerDocument.createElement(parent)
      if(role)group.setAttribute('role',role)
      node.before(group)
    }
    group.append(node)
  }
}

const gridSelector='[role="table"],[role="grid"],[data-block-type="table"]'
const rowSelector='[role="row"],[data-block-type="table_row"],[data-block-type="table-row"]'
const cellSelector='[role="cell"],[role="gridcell"],[role="columnheader"],[role="rowheader"],[data-block-type="table_cell"],[data-block-type="table-cell"]'

// A TD/TH or accessible grid cell is both the formula host and part of
// the table. Move TeX inside it before grid reconstruction or TeX extraction.
// Spreadsheet calculation metadata is not TeX. Keep the displayed value.
function cellEquations(root:DocumentFragment){
  for(const cell of root.querySelectorAll('[data-tex],[data-latex],[data-formula]')){
    if(!cell.matches('td,th,'+cellSelector)||cell.closest('pre,code,.notion-code-block'))continue
    const source=cell.getAttribute('data-tex')?.trim()||cell.getAttribute('data-latex')?.trim()
    const field=cell.getAttribute('data-formula')?.trim()
    for(const key of ['data-tex','data-latex','data-formula'])cell.removeAttribute(key)
    const tex=source||field
    if(!tex||!source&&/^(?:=|[A-Z][A-Z0-9_.]*\s*\(\s*\$?[A-Z]{1,3}\$?\d+)/i.test(tex))continue
    const span=root.ownerDocument.createElement('span')
    span.setAttribute('data-tex',tex)
    if(cell.matches('.katex-display,.MathJax_Display,[display="true"],[display="block"]'))span.setAttribute('display','block')
    span.append(...cell.childNodes)
    cell.append(span)
  }
}

// Clipboard HTML contains inline declarations, not the source stylesheet.
// Read only explicit table layout, never infer cells from a flex/grid layout.
const tableRoles=new Map([
  ['table','table'],['inline-table','table'],['table-row','row'],['table-cell','cell'],['table-caption','caption'],
  ['table-row-group','rowgroup'],['table-header-group','rowgroup'],['table-footer-group','rowgroup'],
  ['tableRow','row'],['tableCell','cell'],['tableHeader','columnheader']
])
function identifyTableParts(root:DocumentFragment){
  for(const node of root.querySelectorAll<HTMLElement>('[style*="table" i],[data-type^="table" i],[data-node-type^="table" i]')){
    if(!node.matches('div,span,section,article')||node.hasAttribute('role')||node.closest('pre,code'))continue
    const role=tableRoles.get(node.dataset.nodeType||'')??tableRoles.get(node.dataset.type||'')??tableRoles.get(node.style.display.toLowerCase())
    if(role)node.setAttribute('role',role)
  }
}

// A grid can lose its outer row and cell wrappers during conversion.
// Materialize soft breaks first, respecting the nearest white-space rule.
function preserveLines(root:DocumentFragment){
  if(!root.querySelector('[style*="white-space" i],[data-testid="tweetText"]'))return
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  const lines:Text[]=[]
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(!node.data.includes('\n')||node.parentElement?.closest('pre,code,math,script,style,textarea,[data-block-type=code],[data-type=code-block],.katex'))continue
    // Formatting whitespace between rows is not a line inside a cell.
    if(!node.data.trim()&&node.parentElement?.matches('table,thead,tbody,tfoot,tr,[role="rowgroup"],'+gridSelector+','+rowSelector))continue
    for(let el=node.parentElement;el;el=el.parentElement){
      const space=el.style?.whiteSpace?.toLowerCase()
      if(el.dataset?.testid==='tweetText'||/^(?:pre|pre-wrap|pre-line|break-spaces)$/.test(space)){
        lines.push(node)
        break
      }
      if(space&&space!=='inherit'&&space!=='unset')break
    }
  }
  for(const node of lines){
    const section=root.ownerDocument.createDocumentFragment()
    for(const [i,line] of node.data.split('\n').entries()){
      if(i)section.append(root.ownerDocument.createElement('br'))
      section.append(line)
    }
    node.replaceWith(section)
  }
}

// Walk through layout wrappers, but never discard text, media or controls
// outside a cell just to produce a rectangular table.
function parts(parent:Element,selector:string){
  const result:Element[]=[]
  const pending=Array.from(parent.childNodes).reverse()
  while(pending.length){
    const node=pending.pop()!
    if(!(node instanceof Element)){
      if(node.nodeType===Node.TEXT_NODE&&node.textContent?.trim())return []
    }else if(node.matches(selector))result.push(node)
    else if(node.matches('div,span,section,article,[role="rowgroup"]')){
      for(let child=node.lastChild;child;child=child.previousSibling)pending.push(child)
    }else return []
  }
  return result
}

function groupOrder(group:Element|null){
  const type=(group as HTMLElement|null)?.style.display
  return type==='table-header-group'?-1:type==='table-footer-group'?1:0
}

// Virtual grids can omit blank cells altogether. Only fill explicit gaps
// within the copied range. Account for merged cells in preceding rows and
// bound expansion even if the clipboard contains enormous column indices.
function fillColumnGaps(table:HTMLTableElement,indices:Map<HTMLTableCellElement,number>){
  if(!indices.size)return
  let base=Infinity
  for(const row of table.rows)base=Math.min(base,indices.get(row.cells[0])??1)
  const gaps:{before:HTMLTableCellElement,count:number}[]=[]
  let budget=2048
  for(const body of table.tBodies){
    const occupied:number[]=[]
    for(const row of body.rows){
      const i=row.sectionRowIndex
      let column=0
      for(const cell of row.cells){
        while(occupied[column]>i)column++
        const index=indices.get(cell)
        const target=index===undefined?column:index-base
        if(target<column||target+cell.colSpan>256)return
        let count=0
        while(column<target)if(!(occupied[column++]>i))count++
        if(count){
          budget-=count
          if(budget<0)return
          gaps.push({before:cell,count})
        }
        for(let j=0;j<cell.colSpan;j++){
          if(occupied[column]>i)return
          occupied[column++]=cell.rowSpan===0?Infinity:i+cell.rowSpan
        }
      }
    }
  }
  for(const {before,count} of gaps){
    for(let i=0;i<count;i++)before.before(table.ownerDocument.createElement('td'))
  }
}

function restoreGrid(grid:Element){
  if(grid.matches('table')||grid.closest('pre,code'))return
  const blocks=parts(grid,rowSelector+',[role="caption"]')
  const rows=blocks.filter(el=>el.matches(rowSelector)).map(row=>({group:row.closest('[role="rowgroup"]'),cells:parts(row,cellSelector)}))
  if(!rows.length||rows.some(row=>!row.cells.length))return
  const table=grid.ownerDocument.createElement('table')
  for(const block of blocks){
    if(block.matches('[role="caption"]')){
      const caption=grid.ownerDocument.createElement('caption')
      caption.append(...block.childNodes)
      table.append(caption)
    }
  }
  rows.sort((a,b)=>groupOrder(a.group)-groupOrder(b.group))
  const indices=new Map<HTMLTableCellElement,number>()
  let body:HTMLTableSectionElement|undefined
  let previous:Element|null=null
  for(const {group,cells} of rows){
    if(!body||previous!==group)body=table.createTBody()
    previous=group
    const tr=body.insertRow()
    for(const source of cells){
      const header=source.matches('[role="columnheader"],[role="rowheader"]')
      const cell=grid.ownerDocument.createElement(header?'th':'td')
      const index=source.getAttribute('aria-colindex')
      if(index&&/^[1-9]\d{0,8}$/.test(index))indices.set(cell,Number(index))
      for(const attr of ['rowspan','colspan']){
        const value=source.getAttribute('aria-'+attr)??source.getAttribute(attr)
        if(value&&/^\d{1,5}$/.test(value))cell.setAttribute(attr,value)
      }
      const align=(source as HTMLElement).style.textAlign||source.getAttribute('align')
      if(align&&/^(left|center|right)$/i.test(align))cell.setAttribute('align',align)
      const style=(source as HTMLElement).style
      cell.style.fontWeight=style.fontWeight
      cell.style.fontStyle=style.fontStyle
      cell.style.textDecoration=style.textDecoration
      cell.append(...source.childNodes)
      tr.append(cell)
    }
  }
  fillColumnGaps(table,indices)
  grid.replaceWith(table)
}

// Run before choosing text/plain vs HTML or rewriting styled spans: a
// display:block span can itself be the only record of a cell boundary.
export function restoreClipboardTableStructure(root:DocumentFragment){
  identifyTableParts(root)
  cellEquations(root)
  preserveLines(root)
  // A partial selection may consist of only cells, rows, or row groups.
  // Keep neighbouring prose and separate grids out of the synthetic table.
  const children=Array.from(root.children)
  if(children.some(el=>el.matches(cellSelector+','+rowSelector+',[role="rowgroup"]')&&!el.matches('tr,td,th,thead,tbody,tfoot'))){
    wrapRuns(root,':is('+cellSelector+'):not(td,th)','div','row')
    wrapRuns(root,':is('+rowSelector+',[role="rowgroup"]):not(tr,thead,tbody,tfoot)','div','table')
  }
  for(const grid of Array.from(root.querySelectorAll(gridSelector)).reverse())restoreGrid(grid)
  if(Array.from(root.children).some(el=>el.matches('td,th,tr,thead,tbody,tfoot'))){
    wrapRuns(root,'td,th','tr')
    wrapRuns(root,'tr','tbody')
    wrapRuns(root,'thead,tbody,tfoot','table')
  }
}

// Notion copies its empty drag handles alongside the editable content. Only
// unwrap a single content leaf: sibling blocks can be separate paragraphs.
function unwrapNotionCell(cell:HTMLTableCellElement){
  const box=cell.querySelector<HTMLElement>(':scope > div.notion-table-cell')
  if(!box)return
  const leaf=box.querySelector<HTMLElement>(':scope > div.notion-table-cell-text')
  if(!leaf)return
  for(const node of box.querySelectorAll(':scope > div.notion-simple-table-selector,:scope > div:not([class])')){
    if(!node.textContent?.trim()&&!node.matches('[id],[data-tex],[data-latex],[data-formula],[data-block-id]')&&
      Array.from(node.querySelectorAll('*')).every(el=>el.matches('div:empty')&&!el.attributes.length))node.remove()
  }
  const only=(parent:Element,child:Element)=>Array.from(parent.childNodes).every(n=>
    n===child||n.nodeType===Node.TEXT_NODE&&!n.textContent?.trim())
  if(!only(cell,box)||!only(box,leaf))return
  if([leaf,box].some(el=>el.matches('[id],[dir],[data-tex],[data-latex],[data-formula]')||
    el.style.fontWeight||el.style.fontStyle||el.style.textDecoration||el.style.whiteSpace))return
  const align=leaf.style.textAlign||box.style.textAlign
  if(align)cell.style.textAlign=align
  cell.replaceChildren(...leaf.childNodes)
}

export function unwrapNotionCells(root:ParentNode){
  for(const box of root.querySelectorAll('td > div.notion-table-cell,th > div.notion-table-cell')){
    unwrapNotionCell(box.parentElement as HTMLTableCellElement)
  }
}

// Pipe tables can express only a single header and uniform column alignment.
// Clipboard import stays conservative. Delivery can supply an inline writer
// when it also checks that the rendered cells still match the source.
export function plainTableMarkdown(table:HTMLTableElement,renderInline?:(cell:HTMLTableCellElement)=>string){
  if(table.id||table.tBodies.length!==1||table.tHead&&table.tHead.rows.length!==1||
    table.querySelector('caption,colgroup,tfoot,table,[id],[rowspan],[colspan]')||
    table.parentElement?.closest('table,details,li,blockquote,pre,code'))return
  const rows=Array.from(table.rows)
  const width=rows[0]?.cells.length
  if(rows.length<2||!width)return
  const aligns=Array.from(rows[0].cells,cell=>cell.getAttribute('align')||'')
  if(aligns.some(a=>a&&!/^(left|right|center)$/.test(a)))return
  const lines:string[]=[]
  for(const [i,row] of rows.entries()){
    if(row.cells.length!==width)return
    const values:string[]=[]
    for(const [j,cell] of Array.from(row.cells).entries()){
      if(cell.tagName!==(i?'TD':'TH')||(cell.getAttribute('align')||'')!==aligns[j])return
      let value=cell.textContent.trim()
      if(cell.childElementCount||/[\r\n\\*_\x60~$<&>\[\]]|LINKGOMATH|https?:|www\.|@/i.test(value)){
        if(!renderInline)return
        value=renderInline(cell).trim()
        if(/[\r\n]/.test(value))return
      }
      values.push(value.replaceAll('|','\\|'))
    }
    lines.push('| '+values.join(' | ')+' |')
    if(!i)lines.push('| '+aligns.map(a=>a==='center'?':---:':a==='right'?'---:':a==='left'?':---':'---').join(' | ')+' |')
  }
  return lines.join('\n')
}

// Both clipboard paste and extension import compare the browser's visual
// order. Normalize before taking either the image list or the text snapshot.
export function normalizeClipboardTables(root:DocumentFragment){
  restoreClipboardTableStructure(root)
  for(const table of root.querySelectorAll('table')){
    if(table.closest('pre,code'))continue
    normalizeTableSections(table)
    for(const row of table.rows){
      if(row.classList.contains('notion-table-row')){
        row.classList.remove('notion-table-row')
        if(!row.className)row.removeAttribute('class')
      }
      for(const cell of row.cells){
        if(cell.childElementCount)unwrapNotionCell(cell)
        const align=cell.style.textAlign
        if(/^(left|center|right)$/i.test(align))cell.setAttribute('align',align)
      }
    }
    // GFM renders its header in THEAD. Canonicalize the equivalent HTML
    // before taking either snapshot so the structural checks stay strict.
    if(!table.tHead&&plainTableMarkdown(table)){
      const header=table.rows[0]
      table.createTHead().append(header)
    }
  }
}
