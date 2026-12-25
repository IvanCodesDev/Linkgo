import type {TokenizerAndRendererExtension} from 'marked'

// Inside inline TeX a backslash consumes the next character. In particular
// the currency sign in $\text{cost \$5}$ is not a closing delimiter.
export const formulaPattern=/^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([^\n]+?)\\\)|\$(?!\s)((?:[^\\\n$]|\\[^\n])+?)(?<!\s)\$(?!\d))/
export const formulas=()=>new RegExp(formulaPattern.source.slice(1),'g')
export function isDisplay(raw:string){return raw.startsWith('$$')||raw.startsWith('\\[')}

// Nested lists and quotes can alternate. Repeat the quote marks but
// indent past every list marker so continuation lines stay in one item.
export function formulaIndent(prefix:string){
  if(!/^[ \t]*(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*$/.test(prefix))return
  return prefix.replace(/[-+*]|\d+[.)]/g,mark=>' '.repeat(mark.length))
}

export const mayContainFormula=(html:string)=>/[$\\]|&#|&(?:dollar|bsol);/.test(html)
// A plain Markdown editor may consume a Setext underline or list marker
// before its math plugin runs. Only rasterize displays exposed to this risk.
const operatorLine=/\n[ \t]*(?:[=-]+[ \t]*(?=\r?\n|$)|[-+*](?=[ \t\r\n]))/
export function needsDisplayImage(raw:string){
  return isDisplay(raw)&&operatorLine.test(raw)
}
export function hasFormula(html:string,imagesOnly=false){
  if(!mayContainFormula(html)||imagesOnly&&!operatorLine.test(html))return false
  const template=document.createElement('template')
  template.innerHTML=html
  const walker=document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT)
  const pattern=formulas()
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(node.parentElement?.closest('pre,code,a[download]'))continue
    if(imagesOnly){
      if(operatorLine.test(node.data)){
        for(const match of node.data.matchAll(pattern))if(needsDisplayImage(match[0]))return true
      }
    }else if(pattern.test(node.data))return true
  }
  return false
}

const escape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
// Block parsing runs before inline extensions. Without a block rule a
// standalone "=" line becomes a Setext heading, splitting the TeX before
// the inline tokenizer can protect subscripts, commands and line breaks.
const displayLine=/^ {0,3}(\$\$|\\\[)/
function displayAtStart(src:string){
  const opening=displayLine.exec(src)
  if(!opening)return
  const indent=opening[0].length-2
  const expression=formulaPattern.exec(src.slice(indent))?.[0]
  if(!expression||!isDisplay(expression)||!expression.slice(2,-2).trim()||
    /\n {0,3}(?:\x60{3,}|~{3,})/.test(expression))return
  const end=indent+expression.length
  const tail=/^[ \t]*(?:\n|$)/.exec(src.slice(end))
  if(!tail)return
  return {type:'displayLatex',raw:src.slice(0,end+tail[0].length),text:expression}
}
export function nextDisplay(src:string){
  // Bound lookahead to the current paragraph. Scanning the entire rest
  // of a long page once per paragraph would be quadratic.
  const next=src.search(/\n(?:[ \t]*\n| {0,3}(?:\$\$|\\\[))/)
  if(next>=0&&displayAtStart(src.slice(next+1)))return next+1
}
export const displayMathToken:TokenizerAndRendererExtension={
  name:'displayLatex',level:'block',
  start:nextDisplay,
  tokenizer:displayAtStart,
  renderer(token){return '<p><span class="article-formula">'+escape(token.text)+'</span></p>\n'}
}
export const mathToken:TokenizerAndRendererExtension={
  name:'latex',level:'inline',
  start(src){return src.search(/\$|\\[[(]/)},
  tokenizer(src){
    const match=formulaPattern.exec(src)
    if(match)return {type:'latex',raw:match[0],text:match[0]}
  },
  renderer(token){return '<span class="article-formula">'+escape(token.raw)+'</span>'}
}
