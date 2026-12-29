import {GlyphsRequired} from './formulaGlyphs'
import {cleanBody} from './data'
import {formulas,isDisplay,mayContainFormula,needsDisplayImage} from './formulaSyntax'
import {adaptor,doc,input,output,primebotInline} from './formulaRenderer'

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
type FormulaTarget='modelscope'|'dingtalk'|'tencentdocs'|'markdown'|'netease'|'sohu'|'googledev'|'microsoft'|'huaweidev'|'oschina'|'feishu'|'weibo'|'bilibili'|'wechat'|'primebot'|'toutiao'|'baijiahao'|'infoq'|'xiaohongshu'|'douyin'|'x'
type Output={node:Node,cost:number}

function convert(tex:string,display:boolean,target?:FormulaTarget):Output|undefined{
  if(target&&target!=='wechat'&&!display&&!/\\(?:tag|label)\b/.test(tex)){
    const inline=primebotInline(tex)
    if(input.parseOptions.error||input.parseOptions.tags.redo)return
    if(inline){
      const fragment=document.createDocumentFragment()
      for(const run of inline){
        if(typeof run==='string')fragment.append(run)
        else{
          const script=document.createElement(run.script)
          script.textContent=run.text
          fragment.append(script)
        }
      }
      return {node:fragment,cost:tex.length+inline.length*32}
    }
  }
  const svg=adaptor.firstChild(doc.convert(tex,target?{display,em:exportEm,ex:exportEm*texXHeight}:{display}))
  // MathJax normally typesets syntax errors and unresolved references as
  // ordinary SVG images. Don't export the diagnostic as a successful formula.
  if(!svg||input.parseOptions.error||input.parseOptions.tags.redo)return
  const image=document.createElement('img')
  image.alt=target&&target!=='wechat'?'数学公式':tex
  image.className=display?'math-display':'math-inline'
  if(target)sizeExportFormula(image,svg as ReturnType<typeof adaptor.node>,display)
  image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(adaptor.outerHTML(svg as ReturnType<typeof adaptor.node>))
  return {node:image,cost:tex.length+image.src.length}
}

// One cache per preview, never shared with a different export format. Only
// retain formulas still in the current document, and bound SVG storage.
export function createFormulaRenderer(target?:FormulaTarget){
  let previous=new Map<string,Output>()
  return (body:string)=>{
    const html=cleanBody(body)
    if(!mayContainFormula(html)){
      previous.clear()
      return html
    }
    const template=document.createElement('template')
    template.innerHTML=html
    const current=new Map<string,Output>()
    let remaining=2*1024*1024
    // A render is synchronous. Start a fresh numbering and reference scope,
    // including on a retry after loading additional glyphs.
    input.reset()
    const definitions=/\\(?:(?:g|e|x)?def|let|(?:re)?newcommand|newenvironment)\b/.test(body)
    const references:Array<{placeholder:Text,tex:string,display:boolean,position:number}>=[]
    function render(tex:string,display:boolean,position:number){
      const key=(display?'block:':'inline:')+tex
      const reusable=!definitions&&!/\\(?:label|(?:eq)?ref|tag|begin|end)\b/.test(tex)
      let value=current.get(key)??(reusable?previous.get(key):undefined)
      if(!value){
        try{value=convert(tex,display,target)}
        catch(error){
          if(error instanceof GlyphsRequired)throw error
          // Keep the source visible in preview, including neighboring formulas.
        }
      }
      if(!value){
        if(target)throw new Error('第 '+position+' 处公式转换失败，请检查原文后再分发。')
        return
      }
      if(reusable&&!current.has(key)&&current.size<256&&value.cost<=remaining){
        current.set(key,value)
        remaining-=value.cost
      }
      // Appending a DocumentFragment consumes it. Keep the cached nodes inert.
      return value.node.cloneNode(true)
    }
    const walker=document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT)
    const nodes:Text[]=[]
    while(walker.nextNode()){
      const node=walker.currentNode as Text
      if(/[$\\]/.test(node.data)&&!node.parentElement?.closest('pre,code,a[download]'))nodes.push(node)
    }
    let position=0
    for(const node of nodes){
      const text=node.data
      const result=document.createDocumentFragment()
      let end=0
      for(const match of text.matchAll(formulas())){
        position++
        if(target==='markdown'&&!needsDisplayImage(match[0]))continue
        const display=isDisplay(match[0])
        const tex=match.slice(1).find(Boolean)!
        // Resolve standalone references after their equations, even when the
        // text mentions a formula before introducing it.
        if(/\\(?:eq)?ref\b/.test(tex)&&!/\\(?:tag|label)\b/.test(tex)){
          const placeholder=document.createTextNode(match[0])
          references.push({placeholder,tex,display,position})
          result.append(text.slice(end,match.index),placeholder)
        }else{
          const value=render(tex,display,position)
          if(!value)continue
          result.append(text.slice(end,match.index),value)
        }
        end=match.index+match[0].length
      }
      if(end){result.append(text.slice(end));node.replaceWith(result)}
    }
    for(const {placeholder,tex,display,position} of references){
      const value=render(tex,display,position)
      if(value)placeholder.replaceWith(value)
    }
    previous=current
    return template.innerHTML
  }
}

export function formulaBody(body:string,target?:FormulaTarget){
  return createFormulaRenderer(target)(body)
}
