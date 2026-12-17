import {mathjax} from 'mathjax-full/js/mathjax.js'
import {TeX} from 'mathjax-full/js/input/tex.js'
import {SVG} from 'mathjax-full/js/output/svg.js'
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js'
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js'
import {STATE} from 'mathjax-full/js/core/MathItem.js'
import type {AbstractMmlTokenNode,MmlNode} from 'mathjax-full/js/core/MmlTree/MmlNode.js'
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js'

export const adaptor=liteAdaptor()
RegisterHTMLHandler(adaptor)
export const output=new SVG({fontCache:'none'})
export const input=new TeX({packages:['base','ams']})
export const doc=mathjax.document('',{InputJax:input,OutputJax:output})

// Primebot puts every image on a separate line. Read the compiled MathML so
// equivalent TeX spellings and nested groups give the same inline characters.
type Script='sub'|'sup'
type Run=string|{script:Script,text:string}
const scripts={
  sub:['0123456789+−=()aehijklmnoprstuvxβγρφχ','₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓᵦᵧᵨᵩᵪ'],
  sup:['0123456789+−=()abcdefghijklmnoprstuvwxyz','⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ']
}
function scriptRun(script:Script,text:string):Run{
  const [plain,raised]=scripts[script]
  const chars=Array.from(text,c=>raised[plain.indexOf(c)])
  // Don't silently drop indices without a Unicode equivalent (e.g. capital T).
  return chars.every(Boolean)?chars.join(''):{script,text}
}

const capitals:Record<string,string[]>={
  'double-struck':Array.from('𝔸𝔹ℂ𝔻𝔼𝔽𝔾ℍ𝕀𝕁𝕂𝕃𝕄ℕ𝕆ℙℚℝ𝕊𝕋𝕌𝕍𝕎𝕏𝕐ℤ'),
  '-tex-calligraphic':Array.from('𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵')
}
const accents:Record<string,string>={'^':'\u0302','¯':'\u0304','~':'\u0303','→':'\u20d7','˙':'\u0307','¨':'\u0308'}
function inlineRuns(node:MmlNode,inScript=false):Run[]|undefined{
  if(['mi','mo','mn','mtext'].includes(node.kind)){
    const text=(node as AbstractMmlTokenNode).getText()
    const variant=String(node.attributes.getExplicit('mathvariant')||'normal')
    if(capitals[variant])return /^[A-Z]$/.test(text)?[capitals[variant][text.charCodeAt(0)-65]]:undefined
    if(variant==='bold'&&/^[a-zA-Z0-9]+$/.test(text)){
      return [Array.from(text,c=>{
        const [start,first]=c>='a'?['a','𝐚']:c>='A'?['A','𝐀']:['0','𝟎']
        return String.fromCodePoint(first.codePointAt(0)!+c.charCodeAt(0)-start.charCodeAt(0))
      }).join('')]
    }
    if(!['normal','italic'].includes(variant))return
    return [text==='='&&!inScript?' = ':text]
  }
  if(node.kind==='mover'){
    const [base,mark]=node.childNodes as MmlNode[]
    const value=inlineRuns(base,inScript)
    const accent=mark.isToken&&accents[(mark as AbstractMmlTokenNode).getText()]
    if(accent&&value?.length===1&&typeof value[0]==='string'&&Array.from(value[0]).length===1)return [value[0]+accent]
    return
  }
  if(node.kind==='mspace')return [' ']
  const group=['math','inferredMrow','mrow','TeXAtom','mstyle'].includes(node.kind)
  // Fractions, radicals, arrays and other two-dimensional layouts stay with
  // MathJax. Never flatten only the supported parts of a formula.
  if(!group&&(inScript||!['msub','msup','msubsup'].includes(node.kind)))return
  const runs:Run[]=[]
  for(const [i,child] of node.childNodes.entries()){
    const parts=inlineRuns(child as MmlNode,inScript||(!group&&i>0))
    if(!parts)return
    if(group||i===0)runs.push(...parts)
    else{
      if(parts.some(part=>typeof part!=='string'))return
      runs.push(scriptRun(i===2||node.kind==='msup'?'sup':'sub',parts.join('')))
    }
  }
  return runs
}
export function primebotInline(tex:string){
  const root=doc.convert(tex,{display:false,end:STATE.COMPILED}) as MmlNode
  const runs=inlineRuns(root)
  if(runs?.length)return runs
}
