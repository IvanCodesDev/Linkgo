import {StateEffect,StateField,type Text} from '@codemirror/state'
import {Decoration,EditorView,ViewPlugin,type DecorationSet,type ViewUpdate} from '@codemirror/view'
import {referenceKey,tableCoordinates} from './tablePipes'
import {markdownParser} from './markdown'

type Span={from:number,to:number}
export type Section={from:number,level:number,title:string}

// Use the full Markdown tree, even when CodeMirror has only parsed the viewport.
export function navigationIndex(doc:Text){
  const original=doc.toString()
  const repaired=tableCoordinates(original,markdownParser)
  const source=repaired?.text??original
  const offset=(pos:number)=>repaired?repaired.original(pos):pos
  const sections:Section[]=[],protectedSpans:Span[]=[]
  const tree=markdownParser.parse(source)
  const definitions=new Set<string>()
  // A collapsed reference uses its visible text as the destination key.
  // Its definition may follow the link, so collect keys before indexing it.
  if(source.includes(']:'))tree.iterate({enter(node){
    if(node.name!=='LinkReference')return
    const label=node.node.getChild('LinkLabel')
    if(label)definitions.add(referenceKey(source.slice(label.from+1,label.to-1)))
    return false
  }})
  tree.iterate({enter(token){
    const {name,from,to}=token
    if(definitions.size&&(name==='Link'||name==='Image')){
      const [start,end,open]=token.node.getChildren('LinkMark')
      const label=token.node.getChild('LinkLabel')
      if(start&&end&&!open&&(!label||label.to-label.from===2)&&definitions.has(referenceKey(source.slice(start.to,end.from),token.node))){
        protectedSpans.push({from:offset(from),to:offset(to)})
        return false
      }
    }
    if(/^(URL|LinkReference|LinkLabel|HTMLTag|HTMLBlock|Autolink)$/.test(name)){
      protectedSpans.push({from:offset(from),to:offset(to)})
      return false
    }
    const heading=/^(?:ATX|Setext)Heading([1-6])$/.exec(name)
    if(!heading)return
    const raw=source.slice(from,to)
    const label=name.startsWith('Setext')?raw.replace(/\n[^\n]+$/,''):raw.replace(/^#+[ \t]*/,'').replace(/[ \t]+#+[ \t]*$/,'')
    const title=label.replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/(\*\*|__|~~|\x60)(.+?)\1/g,'$2').replace(/\s+/g,' ').trim()
    sections.push({from:offset(from),level:Number(heading[1]),title:title||'未命名小节'})
  }})
  return {source:original,sections,protectedSpans}
}

export function findPositions(index:ReturnType<typeof navigationIndex>,query:string,exact:boolean){
  const result:number[]=[]
  if(!query)return result
  const {source,protectedSpans}=index
  const pattern=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),exact?'gu':'giu')
  let at=0
  for(const match of source.matchAll(pattern)){
    const pos=match.index
    while(at<protectedSpans.length&&protectedSpans[at].to<=pos)at++
    if(at===protectedSpans.length||pos+query.length<=protectedSpans[at].from)result.push(pos)
  }
  return result
}

export function lowerBound(positions:number[],at:number){
  let start=0,end=positions.length
  while(start<end){
    const mid=(start+end)>>>1
    if(positions[mid]<at)start=mid+1
    else end=mid
  }
  return start
}

type Hits={positions:number[],size:number}
export const showHits=StateEffect.define<Hits|null>()
const hits=StateField.define<Hits|null>({
  create:()=>null,
  update(value,transaction){
    for(const change of transaction.effects)if(change.is(showHits))return change.value
    return transaction.docChanged?null:value
  }
})
const mark=Decoration.mark({class:'md-find-result'})
const current=Decoration.mark({class:'md-find-current'})
function highlights(view:EditorView){
  const matches=view.state.field(hits)
  if(!matches)return Decoration.none
  const {positions,size}=matches
  const selection=view.state.selection.main
  const spans=[]
  let next=0
  for(const {from,to} of view.visibleRanges){
    next=Math.max(next,lowerBound(positions,from-size+1))
    while(next<positions.length&&positions[next]<to){
      const pos=positions[next++]
      const active=selection.from===pos&&selection.to===pos+size
      spans.push((active?current:mark).range(pos,pos+size))
    }
  }
  return Decoration.set(spans)
}
// Only decorate visible text so common terms in long articles stay responsive.
export const searchHighlights=[hits,ViewPlugin.fromClass(class{
  decorations:DecorationSet
  constructor(view:EditorView){this.decorations=highlights(view)}
  update(change:ViewUpdate){
    if(change.viewportChanged||change.selectionSet||change.startState.field(hits)!==change.state.field(hits))
      this.decorations=highlights(change.view)
  }
},{decorations:plugin=>plugin.decorations})]
