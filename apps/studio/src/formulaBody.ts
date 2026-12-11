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
const output=new SVG({fontCache:'none'})
const doc=mathjax.document('',{InputJax:new TeX({packages:['base','ams']}),OutputJax:output})

// MathJax expresses its SVG box and baseline in TeX ex units. WeChat receives
// a bitmap, so export both its intrinsic pixel size and its text-relative size.
const wechatEm=16
const texXHeight=output.font.params.x_height
function sizeWechatFormula(image:HTMLImageElement,svg:ReturnType<typeof adaptor.node>,display:boolean){
  const svgWidth=adaptor.getAttribute(svg,'width')
  // Tagged equations can have a percentage width and a measured minimum width.
  const widthEx=parseFloat(svgWidth.endsWith('%')?adaptor.getStyle(svg,'min-width'):svgWidth)
  const heightEx=parseFloat(adaptor.getAttribute(svg,'height'))
  const widthEm=widthEx*texXHeight, heightEm=heightEx*texXHeight
  if(!Number.isFinite(widthEm)||!Number.isFinite(heightEm))throw new Error('无法确定公众号公式尺寸')
  const width=Math.max(1,Math.round(widthEm*wechatEm)), height=Math.max(1,Math.round(heightEm*wechatEm))
  adaptor.setAttribute(svg,'width',width+'px')
  adaptor.setAttribute(svg,'height',height+'px')
  image.width=width
  image.height=height
  image.style.width=widthEm+'em'
  image.style.height='auto'
  image.style.maxWidth='100%'
  image.style.display=display?'block':'inline-block'
  image.style.margin=display?'0.8em auto':'0'
  if(!display)image.style.verticalAlign=(parseFloat(adaptor.getStyle(svg,'vertical-align'))||0)*texXHeight+'em'
}
export function formulaBody(body:string,target?:'wechat'){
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
      const svg=adaptor.firstChild(doc.convert(tex,target==='wechat'?{display,em:wechatEm,ex:wechatEm*texXHeight}:{display}))
      if(!svg)continue
      const image=document.createElement('img')
      image.alt=tex
      image.className=display?'math-display':'math-inline'
      if(target==='wechat')sizeWechatFormula(image,svg as ReturnType<typeof adaptor.node>,display)
      image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(adaptor.outerHTML(svg as ReturnType<typeof adaptor.node>))
      result.append(text.slice(end,match.index),image)
      end=match.index!+match[0].length
    }
    if(end){result.append(text.slice(end));node.replaceWith(result)}
  }
  return template.innerHTML
}
