import {formulas,needsDisplayImage} from './formulaSyntax'
import {tableGeometry} from './tableSections'
import {driveTextLinks} from './driveReadback'
import {startsWithCover} from './markdown'

// Count the same occurrences before dispatch and after receiving a receipt.
// Keep repeated images in order. Literal TeX in code is not an equation.
export function deliverySnapshot(body:string){
  const template=document.createElement('template')
  template.innerHTML=body
  const root=template.content
  const pictures=root.querySelectorAll('img')
  const firstSource=pictures[0]?.getAttribute('src')
  const leading=firstSource&&startsWithCover(root,firstSource)?firstSource:undefined
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  const pattern=formulas()
  let math=0,protectedMath=0
  while(walker.nextNode()){
    const text=walker.currentNode as Text
    if(text.parentElement?.closest('pre,code,a[download]'))continue
    for(const match of text.data.matchAll(pattern)){
      math++
      if(needsDisplayImage(match[0]))protectedMath++
    }
  }
  const grids=root.querySelectorAll('table'),programs=root.querySelectorAll('pre')
  const tables=grids.length,code=programs.length
  // Ordinals from an older extension may refer to a different version of
  // the document. Resolve them lazily against the saved source, never
  // against the editor that happens to be open now.
  function hasCell(index:number,row:number,column:number){
    const table=grids[index-1]
    if(!table)return false
    try{return !!tableGeometry(table,'Word').rows[row-1]?.cells.some(cell=>cell.left+1===column)}
    catch{return false}
  }
  function hasLine(index:number,line:number){
    const pre=programs[index-1]
    if(!pre)return false
    return line<=1+pre.querySelectorAll('br').length+((pre.textContent||'').match(/\n/g)?.length||0)
  }
  let characters=0
  for(const char of root.textContent||'')if(!/\s/.test(char))characters++
  const images=pictures.length
  const summary=[characters+' 个非空白字符',images+' 处配图',tables+' 张表格',math+' 处公式',code+' 段代码'].join(' · ')
  const headings=root.querySelectorAll('h1,h2,h3,h4,h5,h6').length
  return {summary,images,tables,math,protectedMath,code,headings,hasCell,hasLine,links:driveTextLinks(root).length,first:(cover:string)=>!!cover&&cover===leading}
}

function numbered(values:number[]){
  const ranges:string[]=[]
  for(let i=0;i<values.length;i++){
    const start=values[i]
    while(values[i+1]===values[i]+1)i++
    ranges.push(start===values[i]?String(start):start+'–'+values[i])
  }
  return ranges.join('、')
}

// A cover prepended to a forum post occupies number 1 but isn't a body
// image. A reused opening image belongs to both sections with the same number.
export function postPictureSummary(plan:string,offset:number){
  const gaps:number[]=[],labelsOnly:number[]=[]
  for(let i=offset;i<plan.length;i++){
    if(plan[i]==='p')gaps.push(i+1)
    else if(plan[i]==='t')labelsOnly.push(i+1)
  }
  const linked=plan.length-offset-gaps.length-labelsOnly.length
  const message=[
    gaps.length?'待补配图 '+numbered(gaps):'',
    labelsOnly.length?'配图 '+numbered(labelsOnly)+' 仅保留图号，请补图':'',
    linked?linked+' 处保留为链接':''
  ].filter(Boolean).join('，')
  return {message,missing:gaps.length+labelsOnly.length}
}
