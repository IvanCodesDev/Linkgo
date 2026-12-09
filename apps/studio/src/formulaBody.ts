import {mathjax} from 'mathjax-full/js/mathjax.js'
import {TeX} from 'mathjax-full/js/input/tex.js'
import {SVG} from 'mathjax-full/js/output/svg.js'
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js'
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js'
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js'
import {cleanBody} from './data'
import {formulas,isDisplay} from './formulaSyntax'

const adaptor=liteAdaptor()
RegisterHTMLHandler(adaptor)
const doc=mathjax.document('',{InputJax:new TeX({packages:['base','ams']}),OutputJax:new SVG({fontCache:'none'})})
export function formulaBody(body:string){
  const template=document.createElement('template')
  template.innerHTML=cleanBody(body)
  const walker=document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT)
  const nodes:Text[]=[]
  while(walker.nextNode())nodes.push(walker.currentNode as Text)
  for(const node of nodes){
    if(node.parentElement?.closest('pre,code'))continue
    const text=node.data
    const result=document.createDocumentFragment()
    let end=0
    for(const match of text.matchAll(formulas())){
      const display=isDisplay(match[0])
      const tex=match.slice(1).find(Boolean)!
      const svg=adaptor.firstChild(doc.convert(tex,{display}))
      if(!svg)continue
      const image=document.createElement('img')
      image.alt=tex
      image.className=display?'math-display':'math-inline'
      image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(adaptor.outerHTML(svg as ReturnType<typeof adaptor.node>))
      result.append(text.slice(end,match.index),image)
      end=match.index!+match[0].length
    }
    if(end){result.append(text.slice(end));node.replaceWith(result)}
  }
  return template.innerHTML
}
