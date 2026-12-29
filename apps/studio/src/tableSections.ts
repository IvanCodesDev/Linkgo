// Clipboard, HTML files and raw Markdown tables must agree on reading
// order *before* matching pictures or sending cells to document writers.
// Keep these nodes in their original, inert owner document throughout.
export function normalizeTableSections(table:HTMLTableElement){
  const doc=table.ownerDocument
  for(const caption of table.querySelectorAll(':scope > caption')){
    const label=doc.createElement('div')
    while(caption.firstChild)label.append(caption.firstChild)
    table.before(label)
    caption.remove()
  }
  if(table.tHead&&table.tHead!==table.firstElementChild)table.prepend(table.tHead)
  for(const footer of table.querySelectorAll(':scope > tfoot')){
    const rows=doc.createElement('tbody')
    while(footer.firstChild)rows.append(footer.firstChild)
    table.append(rows)
    footer.remove()
  }
  // A zero span in HTML means "to the end of this row group". In Word
  // and Notion the same number is either ignored or crosses into the next.
  if(!table.querySelector('[rowspan]'))return
  for(const section of table.querySelectorAll<HTMLTableSectionElement>(':scope > thead,:scope > tbody')){
    const rows=Array.from(section.rows)
    rows.forEach((row,i)=>{
      for(const cell of row.cells){
        if(!cell.rowSpan||cell.rowSpan>rows.length-i)cell.rowSpan=rows.length-i
      }
    })
  }
}

// Sparse coordinates let every writer check spans before expanding a grid.
// A colspan can start in an empty slot and still cross a vertical merge.
export function tableGeometry(table:HTMLTableElement,format:'51CTO'|'Notion'|'Word'|'魔搭'){
  const source=Array.from(table.rows)
  const occupied:number[]=[]
  let end=0
  const rows=source.map((row,index)=>{
    if(index===end)end+=((row.parentElement as HTMLTableSectionElement).rows?.length||1)
    let column=0
    const cells=Array.from(row.cells,cell=>{
      while(occupied[column]>index)column++
      const left=column,right=column+cell.colSpan
      if(format==='Notion'&&right>100)throw Error('Notion 表格最多支持 100 列')
      // ModelScope writes sparse cells, not a rectangular matrix. Bound
      // its column metadata without rejecting a tall compact table.
      if(format==='魔搭'&&right>1000)throw Error('魔搭表格列数异常，请先检查表格')
      if(format!=='魔搭'&&right*source.length>100000)throw Error(format+' 表格展开后过大，请拆分表格。')
      const height=Math.min(cell.rowSpan||end-index,end-index)
      while(column<right){
        if(occupied[column]>index)throw Error(format+' 表格中的合并区域重叠，请检查单元格。')
        occupied[column++]=index+height
      }
      return {cell,left,height}
    })
    const header=row.parentElement?.tagName==='THEAD'||cells.length>0&&cells.every(({cell})=>cell.tagName==='TH')
    return {row,cells,header}
  })
  if(format==='魔搭'&&!occupied.length)throw Error('魔搭表格列数异常，请先检查表格')
  return {rows,width:occupied.length}
}

export function wordTables(root:ParentNode){
  const grids=new Map<HTMLTableElement,ReturnType<typeof tableGeometry>>()
  for(const table of root.querySelectorAll('table'))grids.set(table,tableGeometry(table,'Word'))
  return grids
}
