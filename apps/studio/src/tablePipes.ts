import type {SyntaxNode,Tree} from '@lezer/common'
import {formulas} from './formulaSyntax'

type MarkdownParser={parse(text:string):Tree}

// GFM consumes the escape on a cell's pipe before looking up references.
// Outside a table, the very same backslash can belong to a different key.
export function referenceKey(text:string,node?:SyntaxNode){
  if(node&&text.includes('\\|')){
    for(let current:SyntaxNode|null=node;current;current=current.parent){
      if(current.name==='TableCell'){
        text=text.replace(/\\\|/g,'|')
        break
      }
    }
  }
  return text.trim().replace(/\s+/g,' ').toLowerCase()
}

// GFM splits a row before parsing inline markup. With an unescaped pipe
// in P(A|B), a shell command or a link it silently drops the final column.
// Only repair rows whose surplus separators are all inside inline tokens.
function columns(line:string){
  if(!line.includes('-')||!line.includes('|')||/[^|:>\t \r-]/.test(line))return 0
  const parts=line.replace(/^[\t >]+/,'').trimEnd().replace(/^\||\|$/g,'').split('|')
  return parts.every(part=>/^:?-+:?$/.test(part.trim()))?parts.length:0
}

function repair(line:string,width:number,parser:MarkdownParser,defined:(text:string)=>boolean){
  if(!line.includes('|')||!/[\x60$[\\]/.test(line))return
  const start=/^(?:[ \t]+|>|(?:[-+*]|\d{1,9}[.)])[ \t]+)*/.exec(line)![0].length
  const end=line.trimEnd().length
  const pipes:number[]=[]
  for(let i=start;i<end;i++){
    if(line[i]==='\\')i++
    else if(line[i]==='|'&&i!==start&&i!==end-1)pipes.push(i)
  }
  if(pipes.length<width)return
  const spans:{from:number,to:number}[]=[]
  if(/[\x60[]/.test(line))parser.parse(line).iterate({enter({name,from,to,node}){
    if(name!=='InlineCode'){
      if(name!=='Link'&&name!=='Image')return
      if(!node.getChild('URL')){
        if(!line.slice(from,to).includes('|'))return
        const label=node.getChild('LinkLabel')
        const explicit=label&&line.slice(label.from+1,label.to-1)
        const ref=explicit||line.slice(from+(name==='Image'?2:1),(label?.from??to)-1)
        if(!defined(ref))return
      }
    }
    spans.push({from,to})
    return false
  }})
  // A dollar in an example, URL or escaped literal cannot consume a
  // delimiter from another cell. Search only the gaps between tokens.
  const math:{from:number,to:number}[]=[]
  if(line.includes('$')||line.includes('\\')){
    let offset=0
    for(const {from,to} of [...spans,{from:end,to:end}]){
      const prose=line.slice(offset,from).replace(/\\[\\$]/g,'..')
      for(const match of prose.matchAll(formulas())){
        const pos=offset+match.index
        math.push({from:pos,to:pos+match[0].length})
      }
      offset=to
    }
  }
  const tokens=[...spans,...math].sort((a,b)=>a.from-b.from)
  const edits:number[]=[]
  let i=0
  for(const pipe of pipes){
    while(i<tokens.length&&tokens[i].to<=pipe)i++
    if(tokens[i]?.from<pipe)edits.push(pipe)
  }
  if(pipes.length-edits.length!==width-1)return
  const pieces:string[]=[]
  let offset=0
  for(const at of edits){
    pieces.push(line.slice(offset,at),'\\')
    offset=at
  }
  return {line:pieces.join('')+line.slice(offset),edits}
}

export function tablePipes(source:string,parser:MarkdownParser,positions?:number[]){
  if(!source.includes('|')||!/(?:-[ \t:]*\||\|[ \t:]*-)/.test(source)||!/[\x60$[\\]/.test(source))return source
  let definitions:Set<string>|undefined
  function defined(text:string){
    if(!definitions){
      const names=definitions=new Set<string>()
      if(source.includes(']:'))parser.parse(source).iterate({enter({name,node}){
        if(name!=='LinkReference')return
        const id=node.getChild('LinkLabel')
        if(id)names.add(referenceKey(source.slice(id.from+1,id.to-1)))
        return false
      }})
    }
    return definitions.has(referenceKey(text.replace(/\\\|/g,'|')))
  }
  const lines=source.split('\n')
  const edits=new Map<number,{line:string,edits:number[]}>()
  let width=0
  for(let i=1;i<lines.length;i++){
    const rule=columns(lines[i])
    if(rule)width=rule
    else if(!width||!lines[i].includes('|')){width=0;continue}
    const row=rule?i-1:i
    const fixed=repair(lines[row],width,parser,defined)
    if(fixed)edits.set(row,fixed)
  }
  if(!edits.size)return source
  // Confirm the edited line really parses as a row in its document.
  // This also protects fenced examples, indented code and HTML blocks.
  const candidate=lines.map((line,i)=>edits.get(i)?.line??line)
  const tree=parser.parse(candidate.join('\n'))
  let offset=0,original=0
  for(let i=0;i<lines.length;i++){
    const edit=edits.get(i)
    const length=lines[i].length
    if(edit){
      const cursor=tree.cursorAt(offset+edit.edits[0],1)
      do{
        if(cursor.name==='TableHeader'||cursor.name==='TableRow'){
          lines[i]=edit.line
          if(positions)for(const at of edit.edits)positions.push(original+at)
          break
        }
      }while(cursor.parent())
    }
    offset+=candidate[i].length+1
    original+=length+1
  }
  return lines.join('\n')
}

// The visual table editor and the image panel parse the repaired copy but
// issue changes against CodeMirror's untouched source. Keep UTF-16 offsets
// in both directions, including when several earlier rows gained escapes.
export function tableCoordinates(source:string,parser:MarkdownParser){
  const edits:number[]=[]
  const text=tablePipes(source,parser,edits)
  if(!edits.length)return
  function countBefore(pos:number,repaired:boolean){
    let lo=0,hi=edits.length
    while(lo<hi){
      const mid=(lo+hi)>>>1
      if(edits[mid]+(repaired?mid:0)<pos)lo=mid+1
      else hi=mid
    }
    return lo
  }
  return {text,normalized:(pos:number)=>pos+countBefore(pos,false),original:(pos:number)=>pos-countBefore(pos,true)}
}
