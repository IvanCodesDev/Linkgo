import {clipboardSelection} from './clipboardSelection'
import {normalizeClipboardMath} from './clipboardMath'
import {normalizeClipboardTables} from './clipboardTables'
import {clipboardStyles,pastedMarkdown} from './markdown'
import {removeHiddenContent} from './visibleContent'
import type {Alignment,Grid} from './editorBlocks'

const unsupported='这张表格包含合并单元格、图片或复杂排版，请直接粘贴到文章正文。'
const tableMarkup=/<(?:table|tr|td|th|thead|tbody|tfoot)\b|(?:role|data-(?:node-|block-)?type)\s*=\s*["']?(?:table|grid|row|cell|columnheader)|display\s*:\s*(?:inline-)?table/i

// Spreadsheets tend to wrap every number in a span. Once inline styles
// are normalized, a single run of ordinary text needs no document parser.
function simpleRun(cell:HTMLTableCellElement){
  let node:Element=cell,delimiter=''
  while(node.childElementCount){
    if(node.childNodes.length!==1)return
    node=node.firstElementChild!
    if(node.hasAttribute('id')||node.hasAttribute('data-tex')||node.hasAttribute('data-latex')||
      node.hasAttribute('data-formula')||node.hasAttribute('data-lg-anchor'))return
    if(/^(SPAN|P|DIV)$/.test(node.tagName))continue
    if(delimiter)return
    if(/^(STRONG|B)$/.test(node.tagName))delimiter='**'
    else if(/^(EM|I)$/.test(node.tagName))delimiter='_'
    else return
  }
  const text=node.textContent?.trim()||''
  if(!text)return ''
  if(/^[\p{L}\p{N} .,+%:，。；、（）()｜|/-]*$/u.test(text)&&!/\bwww\./i.test(text))return delimiter+text+delimiter
}

// Copying a table from the browser often produces lines of prose in
// text/plain. Use the actual cells, without fetching anything or pasting
// a partial result over the current grid.
export function clipboardTable(html='',origin?:string):Grid|undefined{
  if(!html.includes('<')||!tableMarkup.test(html))return
  const root=clipboardSelection(html).content
  for(const item of root.querySelectorAll('script:not([type^="math/tex"]),style,link,meta,noscript,template'))item.remove()
  const hadTable=!!root.querySelector('table,tr,td,th,[role="grid"],[role="table"]')
  const hidden=removeHiddenContent(root)
  normalizeClipboardMath(root)
  normalizeClipboardTables(root)
  // Some sites represent editable TeX with a bitmap. Only allow a
  // preview whose source survives; ordinary images need the body importer.
  for(const image of root.querySelectorAll('img')){
    const formula=image.closest('[data-tex],[data-latex],[data-formula]')
    if(!formula||formula.closest('pre,code'))continue
    const tex=['data-formula','data-latex','data-tex'].map(key=>formula.getAttribute(key)?.trim()).find(Boolean)
    if(!tex)continue
    if(formula===image){
      const span=root.ownerDocument.createElement('span')
      span.setAttribute('data-tex',tex)
      if(image.matches('[display="true"],[display="block"],.katex-display,.MathJax_Display'))span.setAttribute('display','block')
      image.replaceWith(span)
    }else image.remove()
  }
  const tables=root.querySelectorAll('table')
  if(!tables.length){
    if(hidden&&hadTable)throw Error('选中的表格已隐藏，未粘贴。')
    return
  }
  if(tables.length!==1||root.querySelector('caption,pre,ol,ul,blockquote,details,iframe,audio,video,img,svg,picture,object,embed,math,hr'))
    throw Error(unsupported)
  const table=tables[0]
  clipboardStyles(root)
  const base=root.querySelector('base[href]')?.getAttribute('href')||origin?.split(/\r?\n/).find(url=>/^https?:\/\//i.test(url))
  table.remove()
  if(root.textContent?.trim())throw Error('请只选中一张表格，或将整段内容粘贴到文章正文。')
  const rows=Array.from(table.rows)
  const width=rows[0]?.cells.length
  if(!width||rows.some(row=>row.cells.length!==width))throw Error(unsupported)
  if(width*rows.length>5000)throw Error('单张表格最多 5000 个单元格，请拆成多张表格。')
  const align:Alignment[]=Array(width).fill('')
  const seen=new Map<string,string>()
  const cells=rows.map(row=>Array.from(row.cells,(cell,j)=>{
    if(cell.rowSpan!==1||cell.colSpan!==1)throw Error(unsupported)
    const side=cell.getAttribute('align')?.toLowerCase()
    if(!align[j]&&(side==='left'||side==='right'||side==='center'))align[j]=side
    const text=simpleRun(cell)
    if(text!==undefined)return text
    const markup=cell.innerHTML
    const cached=seen.get(markup)
    if(cached!==undefined)return cached
    const md=pastedMarkdown(markup,base,undefined,true)
    if(/^\$\$[\s\S]*\n/.test(md))throw Error(unsupported)
    const value=md.replace(/ *\n+/g,'<br>')
    seen.set(markup,value)
    return value
  }))
  return {cells,align}
}
