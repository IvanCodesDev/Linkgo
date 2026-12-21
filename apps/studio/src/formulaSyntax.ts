import type {TokenizerAndRendererExtension} from 'marked'

// Inside inline TeX a backslash consumes the next character. In particular
// the currency sign in $\text{cost \$5}$ is not a closing delimiter.
export const formulaPattern=/^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([^\n]+?)\\\)|\$(?!\s)((?:[^\\\n$]|\\[^\n])+?)(?<!\s)\$(?!\d))/
export const formulas=()=>new RegExp(formulaPattern.source.slice(1),'g')
export function isDisplay(raw:string){return raw.startsWith('$$')||raw.startsWith('\\[')}

export const mayContainFormula=(html:string)=>/[$\\]|&#|&(?:dollar|bsol);/.test(html)
export function hasFormula(html:string){
  if(!mayContainFormula(html))return false
  const template=document.createElement('template')
  template.innerHTML=html
  const walker=document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT)
  const pattern=formulas()
  while(walker.nextNode()){
    const node=walker.currentNode as Text
    if(!node.parentElement?.closest('pre,code,a[download]')&&pattern.test(node.data))return true
    pattern.lastIndex=0
  }
  return false
}

const escape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
export const mathToken:TokenizerAndRendererExtension={
  name:'latex',level:'inline',
  start(src){return src.search(/\$|\\[[(]/)},
  tokenizer(src){
    const match=formulaPattern.exec(src)
    if(match)return {type:'latex',raw:match[0],text:match[0]}
  },
  renderer(token){return '<span class="article-formula">'+escape(token.raw)+'</span>'}
}
