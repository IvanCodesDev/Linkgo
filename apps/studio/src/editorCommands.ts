import type {EditorState,TransactionSpec} from '@codemirror/state'

const container=/^[ \t]*(?:>[ \t]?[ \t]*)*/
const list=/^(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/
const heading=/^(#{1,6})(?:[ \t]+|$)/

export function headingLevel(text:string){
  return String(text.slice(container.exec(text)![0].length).match(heading)?.[1].length||0)
}

// Replace a list marker in place, keeping indentation, block quotes and
// checked tasks. Reapplying the same style to the entire range removes it.
export function lineFormat(state:EditorState,prefix:string):TransactionSpec{
  const {doc}=state
  const {from,to}=state.selection.main
  const first=doc.lineAt(from).number
  const end=doc.lineAt(to)
  const last=to>from&&end.from===to?end.number-1:end.number
  const isHeading=!prefix||prefix.startsWith('#')
  const quote=prefix==='> '
  const lines=[]
  for(let i=first;i<=last;i++){
    const line=doc.line(i)
    if(first!==last&&!line.text.trim())continue
    const indent=(quote?/^[ \t]*/:container).exec(line.text)![0].length
    const text=line.text.slice(indent)
    const marker=quote?/^>[ \t]?/:isHeading?heading:list
    const old=marker.exec(text)?.[0]??''
    const current=quote?old?'> ':'':!old?'':/\[[ xX]\]/.test(old)?'- [ ] ':/^\d/.test(old)?'1. ':'- '
    lines.push({from:line.from+indent,to:line.from+indent+old.length,old,current,indent})
  }
  const remove=!isHeading&&lines.every(row=>row.current===prefix)
  const numbering=new Map<number,number>()
  const changes=state.changes(lines.map(({from,to,old,current,indent})=>{
    let insert=remove?'':prefix
    if(insert==='1. '){
      for(const depth of numbering.keys())if(depth>indent)numbering.delete(depth)
      const next=(numbering.get(indent)??0)+1
      numbering.set(indent,next)
      insert=next+'. '
    }else if(!isHeading&&!remove&&current===prefix)insert=old
    return {from,to,insert}
  }))
  return {changes,selection:from===to?{anchor:changes.mapPos(from,1)}:undefined,scrollIntoView:true}
}

export function inlineFormat(state:EditorState,left:string,right:string,hint:string):TransactionSpec{
  let {from,to}=state.selection.main
  const text=state.sliceDoc(from,to)||hint
  const tick=String.fromCharCode(96)
  if(left===tick&&text.includes(tick)){
    const longest=(text.match(/\x60+/g)??[]).reduce((n,m)=>Math.max(m.length,n),0)
    const marks=tick.repeat(longest+1)
    const gap=text.startsWith(tick)||text.endsWith(tick)?' ':''
    left=marks+gap
    right=gap+marks
  }else if(left==='\n\n~~~\n'&&text.includes('~~~')){
    const longest=(text.match(/~+/g)??[]).reduce((n,m)=>Math.max(m.length,n),0)
    const fence='~'.repeat(longest+1)
    left='\n\n'+fence+'\n'
    right='\n'+fence+'\n\n'
  }
  const delimited=left===right||left.startsWith('<')||left.startsWith(tick)||left.startsWith('\n\n~~~')
  // Distinguish one * from the two markers in bold text. A second click
  // should undo the same format, not remove one star from each side.
  if(delimited&&from!==to&&from>=left.length&&to+right.length<=state.doc.length&&
    state.sliceDoc(from-left.length,from)===left&&state.sliceDoc(to,to+right.length)===right){
    const before=state.sliceDoc(Math.max(0,from-left.length-1),from-left.length)
    const after=state.sliceDoc(to+right.length,to+right.length+1)
    if(left!=='*'||before!=='*'||after!=='*'||state.sliceDoc(Math.max(0,from-3),from)==='***'){
      from-=left.length
      to+=right.length
      left=right=''
    }
  }
  const anchor=from+left.length
  return {changes:{from,to,insert:left+text+right},selection:{anchor,head:anchor+text.length},scrollIntoView:true}
}
