import {markdownParser} from './markdown'
import {formulas} from './formulaSyntax'
import {assetFragment} from './articleFiles'

const escapeLabel=(value:string)=>value.replace(/[\\[\]*_\x60~<>|#!$&=]/g,'\\$&')

function protectedSpans(source:string){
  const protectedRanges:{from:number,to:number}[]=[]
  markdownParser.parse(source).iterate({enter(node){
    if(['FencedCode','CodeBlock','InlineCode','HTMLBlock','HTMLTag','URL'].includes(node.name)){
      protectedRanges.push({from:node.from,to:node.to})
      return false
    }
  }})
  for(const match of source.matchAll(formulas()))protectedRanges.push({from:match.index,to:match.index+match[0].length})
  return protectedRanges.sort((a,b)=>a.from-b.from)
}

function* proseMatches(source:string,tokens:RegExp){
  let spans:ReturnType<typeof protectedSpans>|undefined
  let i=0
  for(let match; (match=tokens.exec(source));){
    spans??=protectedSpans(source)
    const start=match.index
    while(i<spans.length&&spans[i].to<=start)i++
    if(spans[i]?.from<=start){
      tokens.lastIndex=spans[i].to
      continue
    }
    if(source[start-1]==='\\'){
      tokens.lastIndex=start+2
      continue
    }
    yield match
  }
}

// A selected subfolder may not include the vault's .obsidian directory.
// Only use syntax in prose as evidence, never examples inside code or equations.
export function hasObsidianSyntax(source:string){
  const markers=/!?\[\[[^\]\n]+\]\](?!\()|%%[\s\S]+?%%|(?<![=])==(?=\S)[^=\n]+(?<!\s)==(?!=)/g
  return !proseMatches(source,markers).next().done
}

// Work outside code examples, URLs and formulas. Recalculate offsets after
// each pass so comments and links can also occur inside a highlighted phrase.
function replaceInProse(source:string,tokens:RegExp,replace:(match:RegExpExecArray)=>string){
  const chunks:string[]=[]
  let offset=0
  for(const match of proseMatches(source,tokens)){
    chunks.push(source.slice(offset,match.index),replace(match))
    offset=match.index+match[0].length
  }
  return chunks.join('')+source.slice(offset)
}

// Check both delimiters in prose. A literal %% in an example must never
// end the comment early and expose the following private text or embeds.
function withoutComments(source:string){
  const visible:string[]=[]
  let start=0,hidden=false
  for(const marker of proseMatches(source,/%%/g)){
    if(hidden)start=marker.index+2
    else visible.push(source.slice(start,marker.index))
    hidden=!hidden
  }
  if(hidden)throw Error('笔记中有未闭合的 %% 注释，请检查后再导入')
  return visible.join('')+source.slice(start)
}

export function convertObsidian(body:string,image:(path:string)=>string){
  let links=0
  if(body.includes('%%'))body=withoutComments(body)
  if(body.includes('[['))body=replaceInProse(body,/(!?)\[\[([^\]\n]+)\]\](?!\()/g,match=>{
    const [raw,alias]=match[2].replace(/\\\|/g,'|').split('|')
    const target=raw.trim()
    if(match[1]){
      const path=target.replace(/(\.(?:png|jpe?g|gif|webp|bmp|avif))#.*$/i,'$1')
      if(!/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(path))
        throw Error('暂不支持嵌入「'+target+'」，请展开笔记或替换为图片后再导入')
      const alt=alias&&!/^\d+(?:x\d+)?$/i.test(alias)?escapeLabel(alias):''
      return '!['+alt+']('+image(path)+assetFragment(target.slice(path.length))+')'
    }
    // Never read linked notes or emit private vault paths as URLs.
    const [note,heading]=target.split('#')
    const label=alias?.trim()||heading||note.split('/').at(-1)?.replace(/\.md$/i,'')
    if(!label)throw Error('笔记中有空的双向链接，请检查后再导入')
    links++
    return escapeLabel(label)
  })
  if(body.includes('=='))body=replaceInProse(body,/==([^=\n]+)==/g,match=>'<mark>'+match[1]+'</mark>')
  return {body,links}
}
