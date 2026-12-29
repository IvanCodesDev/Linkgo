// Read table properties only on the current row or cell. A descendant
// query can accidentally borrow the merge flags of a nested table.
export function wordChild(node:Element|undefined,name:string){
  return node&&Array.from(node.children).find(child=>child.localName===name)
}

export function wordAttr(node:Element|undefined,name:string){
  return Array.from(node?.attributes??[]).find(a=>a.localName===name)?.value??''
}

export function wordFlag(node:Element|undefined){
  return !!node&&!/^(?:none|false|off|0)$/i.test(wordAttr(node,'val'))
}

function* entries(node:Element,name:string,depth=0):Generator<Element>{
  if(depth>30)throw Error('Word 表格嵌套层次过多')
  for(const child of node.children){
    if(child.localName===name)yield child
    else if(['sdt','sdtContent','ins','customXml','moveTo'].includes(child.localName))yield*entries(child,name,depth+1)
  }
}

function columns(el:Element|undefined,base:number){
  if(!el)return base
  const value=wordAttr(el,'val')
  if(!/^\d+$/.test(value)||+value<base||+value>1000)throw Error('Word 表格列数无效，请检查合并单元格')
  return +value
}

export function wordTable(node:Element,doc:Document,read:(cell:Element,out:HTMLTableCellElement)=>void){
  const table=doc.createElement('table')
  let previous=new Map<number,HTMLTableCellElement>()
  let width=0
  for(const row of entries(node,'tr')){
    const props=wordChild(row,'trPr')
    const header=wordFlag(wordChild(props,'tblHeader'))
    const tr=table.insertRow()
    const continuation=new Map<number,HTMLTableCellElement>()
    let column=0
    function add(span:number){
      const field=doc.createElement(header?'th':'td')
      if(span>1)field.colSpan=span
      tr.append(field)
      return field
    }
    // Some Word rows omit empty cells at the edges. Preserve their slots
    // so the following vMerge is compared at the correct logical column.
    const before=columns(wordChild(props,'gridBefore'),0)
    if(before){add(before);column=before}
    for(const cell of entries(row,'tc')){
      const props=wordChild(cell,'tcPr')
      const span=columns(wordChild(props,'gridSpan'),1)
      const merge=wordChild(props,'vMerge')
      const mode=merge?wordAttr(merge,'val')||'continue':''
      if(mode==='continue'){
        const field=previous.get(column)
        if(!field||field.colSpan!==span||field.rowSpan>=65534)throw Error('Word 表格合并范围不一致，请检查原表格')
        field.rowSpan++
        continuation.set(column,field)
        // Normally this is just an empty paragraph. Preserve any notes
        // or pictures left in a continuation by another office editor.
        const part=doc.createElement('td')
        read(cell,part)
        if(part.textContent.trim()||part.querySelector('img,table,pre,hr'))while(part.firstChild)field.append(part.firstChild)
      }else{
        if(mode&&mode!=='restart')throw Error('Word 表格合并标记无效')
        const field=add(span)
        if(mode==='restart')continuation.set(column,field)
        read(cell,field)
        const alignments=new Set(Array.from(entries(cell,'p'),p=>wordAttr(wordChild(wordChild(p,'pPr'),'jc'),'val')))
        const [align]=alignments
        if(alignments.size===1&&/^(left|right|center)$/.test(align))field.setAttribute('align',align)
      }
      column+=span
    }
    const after=columns(wordChild(props,'gridAfter'),0)
    if(after){add(after);column+=after}
    previous=continuation
    width=Math.max(width,column)
    if(width*table.rows.length>100000)throw Error('Word 表格展开后过大，请拆分表格。')
  }
  return table
}
