import {cleanBody} from './data'
import {formulas,isDisplay} from './formulaSyntax'
import {adaptor,doc,output,primebotInline} from './formulaRenderer'

// MathJax expresses its SVG box and baseline in TeX ex units. Image-only exports receive
// a bitmap, so export both its intrinsic pixel size and its text-relative size.
const exportEm=16
const texXHeight=output.font.params.x_height
function sizeExportFormula(image:HTMLImageElement,svg:ReturnType<typeof adaptor.node>,display:boolean){
  const svgWidth=adaptor.getAttribute(svg,'width')
  // Tagged equations can have a percentage width and a measured minimum width.
  const widthEx=parseFloat(svgWidth.endsWith('%')?adaptor.getStyle(svg,'min-width'):svgWidth)
  const heightEx=parseFloat(adaptor.getAttribute(svg,'height'))
  const widthEm=widthEx*texXHeight, heightEm=heightEx*texXHeight
  if(!Number.isFinite(widthEm)||!Number.isFinite(heightEm))throw new Error('无法确定公式尺寸')
  const width=Math.max(1,Math.round(widthEm*exportEm)), height=Math.max(1,Math.round(heightEm*exportEm))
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
export function formulaBody(body:string,target?:'wechat'|'primebot'|'toutiao'|'baijiahao'|'infoq'|'xiaohongshu'|'douyin'|'x'){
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
      if(target&&target!=='wechat'&&!display){
        const inline=primebotInline(tex)
        if(inline){
          result.append(text.slice(end,match.index))
          for(const run of inline){
            if(typeof run==='string')result.append(run)
            else{
              const script=document.createElement(run.script)
              script.textContent=run.text
              result.append(script)
            }
          }
          end=match.index!+match[0].length
          continue
        }
      }
      const svg=adaptor.firstChild(doc.convert(tex,target?{display,em:exportEm,ex:exportEm*texXHeight}:{display}))
      if(!svg)continue
      const image=document.createElement('img')
      image.alt=target&&target!=='wechat'?'数学公式':tex
      image.className=display?'math-display':'math-inline'
      if(target)sizeExportFormula(image,svg as ReturnType<typeof adaptor.node>,display)
      image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(adaptor.outerHTML(svg as ReturnType<typeof adaptor.node>))
      result.append(text.slice(end,match.index),image)
      end=match.index!+match[0].length
    }
    if(end){result.append(text.slice(end));node.replaceWith(result)}
  }
  return template.innerHTML
}
