import {accents,fonts,mathLabel,mathLiteral} from './mathLiterals'
import {wordAttr,wordChild,wordFlag} from './wordTableImport'

// Office Math stores a tree, not TeX. Interpret the visible operands only.
// Unknown nodes must not disappear or concatenate adjacent expressions.
function invalid():never{
  throw Error('Word 公式含有无法完整还原的结构，请将该公式转为 LaTeX 文本或图片')
}
function runText(run:Element){
  const styles=Array.from(run.children).filter(c=>c.localName==='rPr')
  if(styles.some(p=>wordFlag(wordChild(p,'vanish'))||wordFlag(wordChild(p,'webHidden'))))return ''
  const props=styles.find(p=>p.namespaceURI===run.namespaceURI)
  const pieces=Array.from(run.children).filter(c=>c.localName!=='rPr')
  if(pieces.some(c=>c.localName!=='t'||c.children.length))invalid()
  const raw=pieces.map(c=>c.textContent).join('').replace(/[\n\r\t]/g,' ')
  if(!raw)return ''
  if(wordFlag(wordChild(props,'nor')))return mathLabel(raw)
  const text=mathLiteral(raw)
  const style=wordAttr(wordChild(props,'sty'),'val'),script=wordAttr(wordChild(props,'scr'),'val')
  if(/^[a-zA-Z0-9]+$/.test(text)){
    const font=fonts.get(script)
    if(font)return '\\'+font+'{'+text+'}'
    if(style==='p')return '\\mathrm{'+text+'}'
    if(style==='b')return '\\mathbf{'+text+'}'
    if(style==='bi')return '\\boldsymbol{'+text+'}'
  }
  return text
}

const fences=new Map(Object.entries({
  '':'.','(':'(',')':')','[':'[',']':']','{':'\\{','}':'\\}','|':'\\vert ','‖':'\\Vert ','∥':'\\Vert ',
  '⟨':'\\langle ','⟩':'\\rangle ','〈':'\\langle ','〉':'\\rangle ','⌈':'\\lceil ','⌉':'\\rceil ','⌊':'\\lfloor ','⌋':'\\rfloor ',
}))
const operators=new Map(Object.entries({'∑':'sum','∏':'prod','∐':'coprod','∫':'int','∬':'iint','∭':'iiint','∮':'oint','⋂':'bigcap','⋃':'bigcup','⋁':'bigvee','⋀':'bigwedge'}))
const skip=new Set(['bookmarkStart','bookmarkEnd','proofErr','commentRangeStart','commentRangeEnd','del','moveFrom'])
const braces=(s:string)=>'{'+s+'}'

export function wordMath(node:Element){
  let remaining=4096
  function visit(el:Element,depth=0):string{
    if(depth>48||--remaining<0)invalid()
    const type=el.localName
    if(type==='r')return runText(el)
    if(Array.from(el.childNodes).some(n=>n.nodeType===3&&n.textContent?.trim()))invalid()
    const props=wordChild(el,type+'Pr')
    const val=(key:string,fallback:string)=>{
      const prop=wordChild(props,key)
      return prop?wordAttr(prop,'val'):fallback
    }
    const children=Array.from(el.children).filter(c=>c!==props&&!skip.has(c.localName)&&c.localName!=='argPr')
    function requireShape(...names:string[]){
      if(children.length!==names.length||children.some((c,i)=>c.localName!==names[i]))invalid()
    }
    function value(c:Element){
      const tex=visit(c,depth+1).trim()
      if(!tex)invalid()
      return tex
    }
    function group(tag:string){
      if(!children.length||children.some(c=>c.localName!==tag))invalid()
      return children.map(value)
    }
    if(['oMath','num','den','sub','sup','e','deg','fName','lim','ins','moveTo'].includes(type)){
      return children.map(c=>visit(c,depth+1)).join('')
    }
    if(type==='oMathPara'){
      const list=group('oMath')
      return list.length===1?list[0]:'\\begin{gathered}'+list.join('\\\\')+'\\end{gathered}'
    }
    if(type==='f'){
      requireShape('num','den')
      const kind=val('type','bar'),[num,den]=children.map(value)
      if(kind==='noBar')return '{'+num+'\\atop '+den+'}'
      if(kind!=='bar'&&kind!=='skw'&&kind!=='lin')invalid()
      return '\\frac'+braces(num)+braces(den)
    }
    if(type==='rad'){
      if(children.length===1)requireShape('e')
      else requireShape('deg','e')
      const hidden=wordFlag(wordChild(props,'degHide'))
      const degree=children.length===2&&!hidden?visit(children[0],depth+1).trim():''
      if(degree.includes(']'))invalid()
      return '\\sqrt'+(degree?'['+degree+']':'')+braces(value(children.at(-1)!))
    }
    if(['sSub','sSup','sSubSup','sPre'].includes(type)){
      if(type==='sPre'){
        requireShape('sub','sup','e')
        const [sub,sup,base]=children.map(value)
        return '{}_'+braces(sub)+'^'+braces(sup)+braces(base)
      }
      if(type==='sSubSup')requireShape('e','sub','sup')
      else requireShape('e',type==='sSub'?'sub':'sup')
      const [base,a,b]=children.map(value)
      return (/^[A-Za-z0-9]$/.test(base)?base:braces(base))+(type==='sSup'?'^':'_')+braces(a)+(b?'^'+braces(b):'')
    }
    if(type==='d'){
      const open=fences.get(val('begChr','(')),close=fences.get(val('endChr',')'))
      const sep=val('sepChr','|')
      if(!open||!close||!['|','‖',',',';',''].includes(sep))invalid()
      return '\\left'+open+group('e').join(fences.get(sep)&&sep?'\\middle'+fences.get(sep):sep)+'\\right'+close
    }
    if(type==='m'){
      if(!children.length||children.some(c=>c.localName!=='mr'))invalid()
      const width=children[0].children.length
      if(children.some(c=>c.children.length!==width))invalid()
      return '\\begin{matrix}'+children.map(value).join('\\\\')+'\\end{matrix}'
    }
    if(type==='mr')return group('e').join('&')
    if(type==='eqArr')return '\\begin{gathered}'+group('e').join('\\\\')+'\\end{gathered}'
    if(type==='nary'){
      requireShape('sub','sup','e')
      const op=operators.get(val('chr','∫'))
      if(!op)invalid()
      const loc=val('limLoc','')
      const bounds=children.slice(0,2).map((c,i)=>{
        if(wordFlag(wordChild(props,c.localName+'Hide')))return ''
        const v=visit(c,depth+1).trim()
        return v?(i?'^':'_')+braces(v):''
      })
      return '\\'+op+(loc==='undOvr'?'\\limits':loc==='subSup'?'\\nolimits':'')+bounds.join('')+braces(value(children[2]))
    }
    if(type==='func'){
      requireShape('fName','e')
      const [name,arg]=children.map(value)
      return (/^[a-zA-Z]{2,}$/.test(name)?'\\operatorname'+braces(name):name)+braces(arg)
    }
    if(type==='limLow'||type==='limUpp'){
      requireShape('e','lim')
      const [base,limit]=children.map(value)
      if(type==='limLow'&&/^(?:lim|\\mathrm\{lim\})$/.test(base))return '\\lim_'+braces(limit)
      return (type==='limLow'?'\\underset':'\\overset')+braces(limit)+braces(base)
    }
    if(['acc','bar','groupChr','box'].includes(type)){
      requireShape('e')
      const arg=braces(value(children[0]))
      if(type==='box')return arg
      if(type==='bar')return (val('pos','bot')==='top'?'\\overline':'\\underline')+arg
      if(type==='groupChr'){
        const glyph=val('chr','⏟'),top=val('pos','bot')==='top'
        if(glyph===(top?'⏞':'⏟'))return (top?'\\overbrace':'\\underbrace')+arg
        invalid()
      }
      const op=accents.get(val('chr','̂'))
      if(!op)invalid()
      return '\\'+op+arg
    }
    invalid()
  }
  if(node.textContent.length>16384)invalid()
  const tex=visit(node).trim()
  if(!tex||tex.length>32768)invalid()
  return tex
}
