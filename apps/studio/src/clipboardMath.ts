import {accents,fonts,mathLabel,mathLiteral} from './mathLiterals'

const largeOperator=/^\\(?:sum|prod|int|oint)\s*$/

// Some renderers copy only the accessible presentation MathML. Translate
// complete expressions only. An unsupported child must not disappear from
// a fraction or turn a formula into a different, valid expression.
function presentationTex(math:Element){
  let remaining=2048
  function read(node:Element,depth=0):string|undefined{
    if(depth>48||--remaining<0)return
    const tag=node.localName
    if(tag==='semantics'){
      const [main,...extra]=Array.from(node.children)
      if(!main||extra.some(e=>!['annotation','annotation-xml'].includes(e.localName)))return
      return read(main,depth+1)
    }
    if(tag==='mspace'){
      if(node.children.length||node.textContent.trim()||node.getAttribute('linebreak')==='newline')return
      const width=node.getAttribute('width')?.trim()||'0'
      if(width==='0')return '{}'
      const name=/^(?:very)*(?:thin|medium|thick)mathspace$/.test(width)
      if(name)return width.includes('thick')?'\\;':width.includes('medium')?'\\:':'\\,'
      if(/^-?(?:\d{1,2}(?:\.\d{1,8})?|\.\d{1,8})(?:em|ex|mu|pt|px)$/.test(width)){
        if(parseFloat(width)===0)return '{}'
        if(Math.abs(parseFloat(width))>8)return
        if(width.endsWith('mu'))return '\\mkern'+width+' '
        if(!width.endsWith('px'))return '\\hspace{'+width+'}'
        return '\\hspace{'+parseFloat(width)/16+'em}'
      }
      return
    }
    if(['mi','mn','mo','mtext'].includes(tag)){
      if(node.children.length)return
      const text=node.textContent.trim()
      if(tag==='mtext'&&node.textContent)return mathLabel(node.textContent.replace(/\s+/g,' '))
      if(!text||/[\x00-\x1f]/.test(text))return
      const glyph=mathLiteral(text)
      const variant=node.getAttribute('mathvariant')||node.closest('mstyle[mathvariant]')?.getAttribute('mathvariant')
      const font=variant&&fonts.get(variant)
      if(font)return '\\'+font+'{'+glyph+'}'
      if(variant==='bold')return '\\mathbf{'+glyph+'}'
      if(variant==='bold-italic')return '\\boldsymbol{'+glyph+'}'
      if(variant==='normal'||!variant&&tag==='mi'&&/^[a-z]{2,}$/i.test(text))return '\\mathrm{'+glyph+'}'
      if(variant&&variant!=='italic')return
      return glyph
    }
    if(tag==='mtd'&&['rowspan','columnspan'].some(key=>node.hasAttribute(key)&&node.getAttribute(key)!=='1'))return
    if(Array.from(node.childNodes).some(n=>n.nodeType===3&&n.textContent?.trim()))return
    const parts:string[]=[]
    for(const child of node.children){
      const value=read(child,depth+1)
      if(value===undefined)return
      parts.push(value)
    }
    const [a,b,c]=parts
    if(!parts.length)return
    if(tag==='math'||tag==='mrow'||tag==='mstyle'||tag==='mtd')return parts.join('')
    if(tag==='mtr'&&Array.from(node.children).every(el=>el.localName==='mtd'))return parts.join('&')
    if(tag==='mtable'&&Array.from(node.children).every(el=>el.localName==='mtr')){
      return '\\begin{matrix}'+parts.join('\\\\')+'\\end{matrix}'
    }
    if(tag==='mfenced'){
      const open=node.getAttribute('open')??'(',close=node.getAttribute('close')??')'
      const separator=node.getAttribute('separators')??','
      if(!['(','[','|','{'].includes(open)||![')',']','|','}'].includes(close)||!/^[,;]?$/.test(separator))return
      return '\\left'+(open==='{'?'\\{':open)+parts.join(separator)+'\\right'+(close==='}'?'\\}':close)
    }
    if(tag==='msqrt')return '\\sqrt{'+parts.join('')+'}'
    if(parts.length===2){
      if(tag==='mfrac'&&!node.hasAttribute('linethickness')&&node.getAttribute('bevelled')!=='true')return '\\frac{'+a+'}{'+b+'}'
      if(tag==='mroot'&&!b.includes(']'))return '\\sqrt['+b+']{'+a+'}'
      if(tag==='mover'||tag==='munder'){
        const mark=node.lastElementChild!
        const accent=tag==='mover'?'accent':'accentunder'
        if((node.getAttribute(accent)??mark.getAttribute('accent'))==='true'){
          const name=mark.textContent.trim()
          if(['¯','‾','_','̲'].includes(name))return (tag==='mover'?'\\overline':'\\underline')+'{'+a+'}'
          const command=tag==='mover'&&accents.get(name)
          if(command)return '\\'+command+'{'+a+'}'
        }
        if(largeOperator.test(a))return a.trim()+'\\limits'+(tag==='mover'?'^':'_')+'{'+b+'}'
        return (tag==='mover'?'\\overset':'\\underset')+'{'+b+'}{'+a+'}'
      }
    }
    const base=largeOperator.test(a)?a.trim():a.length===1?a:'{'+a+'}'
    if(parts.length===2&&tag==='msub')return base+'_{'+b+'}'
    if(parts.length===2&&tag==='msup')return base+'^{'+b+'}'
    if(parts.length===3&&tag==='msubsup')return base+'_{'+b+'}^{'+c+'}'
    if(parts.length===3&&tag==='munderover')return (largeOperator.test(a)?a.trim():'\\mathop{'+a+'}')+'\\limits_{'+b+'}^{'+c+'}'
  }
  if(math.textContent.length>16384)return
  return read(math)
}

export function normalizeClipboardMath(root:DocumentFragment,format:'marker'|'source'='marker'){
  for(const math of root.querySelectorAll('math')){
    if(!root.contains(math)||math.closest('pre,code,.notion-code-block'))continue
    const wrapper=math.closest('.katex,mjx-container,.MathJax,.MathJax_Display')
    const host=wrapper?.querySelectorAll('math').length===1?wrapper:math
    // The sibling script is handled together with its preview in pastedMarkdown.
    if(host.nextElementSibling?.matches('script[type^="math/tex"]'))continue
    const original=Array.from(math.querySelectorAll('annotation[encoding="application/x-tex" i],annotation[encoding="application/x-latex" i]'),el=>el.textContent.trim()).find(Boolean)
    const tex=original||[host,math].flatMap(el=>['data-tex','data-latex','data-formula','alttext'].map(key=>el.getAttribute(key)?.trim())).find(Boolean)||presentationTex(math)
    if(!tex){
      if(format==='source')throw Error('正文中的公式结构无法完整还原，已停止导入')
      const src=math.getAttribute('altimg')?.trim()
      if(src){
        const image=root.ownerDocument.createElement('img')
        image.setAttribute('src',src)
        image.alt='数学公式'
        host.replaceWith(image)
      }else if(host!==math&&host.querySelectorAll('img').length===1){
        host.replaceWith(host.querySelector('img')!)
      }
      continue
    }
    const display=math.closest('.katex-display,.MathJax_Display,[display="true"],[display="block"]')
    if(format==='source'){
      host.replaceWith(display?'$$'+tex+'$$':'\\('+tex+'\\)')
      continue
    }
    const span=root.ownerDocument.createElement('span')
    span.setAttribute('data-tex',tex)
    if(display)span.setAttribute('display','block')
    host.replaceWith(span)
  }
}
