import type {TokenizerAndRendererExtension} from 'marked'

export const formulaPattern=/^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([^\n]+?)\\\)|\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\d))/
export const formulas=()=>new RegExp(formulaPattern.source.slice(1),'g')
export function isDisplay(raw:string){return raw.startsWith('$$')||raw.startsWith('\\[')}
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
