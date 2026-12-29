import type {Text} from '@codemirror/state'
import {articleAnchorId,noteReferencePattern} from './articleAnchors'
import {formulaPattern} from './formulaSyntax'
import {referenceKey as markdownKey} from './tablePipes'
import {markdownParser} from './markdown'
import {hasPasteDefinitions,separatePastedBlocks} from './editorImports'

type Range={from:number,to:number}
type Reference=Range&{key:string,shortcut?:boolean}
const referenceKey=(label:string)=>'link:'+markdownKey(label)

// Pasting an example into a code block must never start an image import.
// Include blank lines and the end of a fence still being written.
export function insideCode(tree:ReturnType<typeof markdownParser.parse>,{from,to}:Range){
  for(const side of [-1,1] as const){
    for(let node=tree.resolve(from,side);node.parent;node=node.parent){
      if(to>node.to)continue
      if(node.name==='CodeBlock')return true
      if(node.name!=='FencedCode'&&node.name!=='InlineCode')continue
      const [open,close]=node.getChildren('CodeMark')
      if(open&&from>=open.to&&(!close||to<=close.from))return true
    }
  }
  return false
}

// Adjacent citations are separate footnotes, but the standard Markdown
// parser treats [^1][^2] as one reference link. Match the preview dialect.
const parser=markdownParser.configure({
  defineNodes:['NoteCitation','PasteMath'],
  parseInline:[{
    name:'NoteCitation',before:'Link',
    parse(cx,ch,pos){
      if(ch!==91||cx.char(pos+1)!==94)return -1
      const ref=noteReferencePattern.exec(cx.slice(pos,pos+206))
      return ref?cx.addElement(cx.elt('NoteCitation',pos,pos+ref[0].length)):-1
    }
  },{
    name:'PasteMath',before:'Escape',
    parse(cx,ch,pos){
      if(ch!==36&&!(ch===92&&(cx.char(pos+1)===40||cx.char(pos+1)===91)))return -1
      const math=formulaPattern.exec(cx.slice(pos,cx.end))
      return math?cx.addElement(cx.elt('PasteMath',pos,pos+math[0].length)):-1
    }
  }]
})

function references(text:string,replaced?:Range){
  const definitions=new Set<string>()
  const spans:Reference[]=[]
  function define(key:string,from:number,to:number){
    if(replaced&&from>=replaced.from&&to<=replaced.to)return
    definitions.add(key)
    spans.push({key,from,to})
  }
  parser.parse(text).iterate({enter(node){
    const {name,from,to}=node
    if(name==='ArticleNote'){
      const end=text.indexOf(']',from)
      define('note:'+text.slice(from+2,end),from+2,end)
    }else if(name==='NoteCitation'){
      for(let p=node.node.parent;p;p=p.parent)if(p.name==='Link'||p.name==='Image')return
      spans.push({key:'note:'+text.slice(from+2,to-1),from:from+2,to:to-1})
    }else if(name==='LinkReference'){
      const label=node.node.getChild('LinkLabel')
      if(label)define(referenceKey(text.slice(label.from+1,label.to-1)),label.from+1,label.to-1)
    }else if(name==='Link'||name==='Image'){
      const label=node.node.getChild('LinkLabel')
      const marks=node.node.getChildren('LinkMark')
      if(marks.length!==2)return
      const explicit=label&&text.slice(label.from+1,label.to-1)
      const key='link:'+markdownKey(explicit||text.slice(marks[0].to,marks[1].from),node.node)
      if(label)spans.push({key,from:label.from+1,to:label.to-1})
      else spans.push({key,from:to,to,shortcut:true})
    }else if(name==='HTMLTag'&&text.startsWith('<span id="lg-',from)){
      const id=text.slice(from+10,to-2)
      if(articleAnchorId.test(id)&&text.startsWith('</span>',to))define('id:'+id,from+10,to-2)
    }else if(name==='URL'&&text[from]==='#'&&articleAnchorId.test(text.slice(from+1,to))){
      spans.push({key:'id:'+text.slice(from+1,to),from:from+1,to})
    }
  }})
  return {definitions,spans}
}

// Only rewrite names defined by both documents. A fragment containing
// just a citation may intentionally refer to a definition in the host.
function isolateReferences(original:string,range:Range,incoming:string){
  const pasted=references(incoming)
  if(!pasted.definitions.size)return incoming
  const current=references(original,range)
  const reserved=new Set([...current.spans,...pasted.spans].map(item=>item.key))
  const names=new Map<string,string>()
  let nextNumber=1,nextLink=1
  for(const key of pasted.definitions){
    if(!current.definitions.has(key))continue
    let name:string
    if(key.startsWith('note:')){
      const label=key.slice(5)
      if(/^\d+$/.test(label)){
        while(reserved.has('note:'+nextNumber))nextNumber++
        name=String(nextNumber++)
      }else{
        const base=Array.from(label).slice(0,90).join('')
        let index=2
        do{name=base+'-'+index++}while(reserved.has('note:'+name))
      }
      reserved.add('note:'+name)
    }else if(key.startsWith('id:')){
      name='lg-ref-'+crypto.randomUUID().replaceAll('-','').slice(0,12)+'-1'
    }else{
      do{name='ref-'+nextLink++}while(reserved.has(referenceKey(name)))
      reserved.add(referenceKey(name))
    }
    names.set(key,name)
  }
  if(!names.size)return incoming
  const parts:string[]=[]
  let cursor=0
  for(const {key,from,to,shortcut} of pasted.spans.sort((a,b)=>a.from-b.from)){
    const name=names.get(key)
    if(!name)continue
    parts.push(incoming.slice(cursor,from),shortcut?'['+name+']':name)
    cursor=to
  }
  return parts.join('')+incoming.slice(cursor)
}

export function prepareEditorPaste(doc:Text,range:Range,source:string){
  if(hasPasteDefinitions(source)){
    source=source.replace(/\r\n?/g,'\n')
    if(doc.length>range.to-range.from){
      const original=doc.toString()
      if(hasPasteDefinitions(original))source=isolateReferences(original,range,source)
    }
  }
  return separatePastedBlocks(doc,range,source)
}
