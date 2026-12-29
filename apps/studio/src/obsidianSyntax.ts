import {markdownFormulaRanges,markdownParser} from './markdown'
import {assetFragment} from './articleFiles'

const escapeLabel=(value:string)=>value.replace(/[\\[\]*_\x60~<>|#!$&=]/g,'\\$&')

function protectedSpans(source:string){
  const protectedRanges:{from:number,to:number}[]=[]
  const tree=markdownParser.parse(source)
  tree.iterate({enter(node){
    if(['FencedCode','CodeBlock','InlineCode','HTMLBlock','HTMLTag','URL','LinkTitle','Comment','CommentBlock'].includes(node.name)){
      protectedRanges.push({from:node.from,to:node.to})
      return false
    }
  }})
  // A delimiter inside a code example or link must not pair with a
  // later equation and shield a private comment in the middle.
  for(const {start,length} of markdownFormulaRanges(source,tree))protectedRanges.push({from:start,to:start+length})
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
    let escape=start
    while(escape>0&&source[escape-1]==='\\')escape--
    if((start-escape)%2){
      tokens.lastIndex=start+2
      continue
    }
    yield match
  }
}

// Match both ends in prose. A comparison inside an equation, an
// inline code example or a URL cannot close a surrounding highlight.
function* highlights(source:string){
  let start=-1
  for(const marker of proseMatches(source,/(?<!=)==(?!=)/g)){
    const i=marker.index
    if(start!==-1&&source.slice(start+2,i).includes('\n'))start=-1
    if(start!==-1&&!/\s/.test(source[i-1])){
      yield {start,end:i}
      start=-1
    }else if(/\S/.test(source[i+2]||''))start=i
  }
}

// A selected subfolder may not include the vault's .obsidian directory.
// Only use syntax in prose as evidence, never examples inside code or equations.
export function hasObsidianSyntax(source:string){
  const markers=/!?\[\[[^\]\n]+\]\](?!\()|%%[\s\S]+?%%/g
  return !proseMatches(source,markers).next().done||source.includes('==')&&!highlights(source).next().done
}

// A standalone [[name]] can also be a template placeholder. For an
// unidentified clipboard require an embed, named alias, section, note
// path or another Obsidian marker, and only outside literal examples.
export function isObsidianPaste(source:string){
  if(!source.includes('[['))return false
  for(const match of proseMatches(source,/(!?)\[\[([^\[\]\n]+)\]\](?!\()/g)){
    if(match[1])return true
    const value=match[2]
    if(value===value.trim()&&(/[|/#]|\.md$/i.test(value)||source.includes('%%')))return true
  }
  return false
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
export function withoutComments(source:string){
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
      const path=target.replace(/(\.(?:a?png|jpe?g|jfif|gif|webp|bmp|avif))#.*$/i,'$1')
      if(!/\.(a?png|jpe?g|jfif|gif|webp|bmp|avif)$/i.test(path))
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
  if(body.includes('==')){
    const parts:string[]=[]
    let offset=0
    for(const {start,end} of highlights(body)){
      parts.push(body.slice(offset,start),'<mark>',body.slice(start+2,end),'</mark>')
      offset=end+2
    }
    if(offset)body=parts.join('')+body.slice(offset)
  }
  return {body,links}
}
