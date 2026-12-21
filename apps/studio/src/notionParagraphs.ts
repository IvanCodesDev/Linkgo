import type {Draft} from './data'
import {markdownParser,openMarkdown,renderMarkdown} from './markdown'

// Read older imports in the same form for editing, confirmation and dispatch.
// Opening a page must never rewrite a user's stored draft.
export function readableNotionDraft(draft:Draft):Draft{
  if(draft.source?.platform!=='notion'||!draft.markdown)return draft
  const markdown=joinNotionCode(draft.markdown)
  if(markdown===draft.markdown)return draft
  return {...draft,markdown,body:renderMarkdown(markdown,openMarkdown(draft).images)}
}

// Old web captures sometimes produced one paragraph per inline code run.
// Only repair a sentence around an isolated token. Fences, tables, lists,
// headings, hard breaks and complete paragraphs are kept as written.
export function joinNotionCode(source:string){
  if(!source.includes('`'))return source
  const parts:string[]=[]
  let cursor=0
  const doc=markdownParser.parse(source)
  for(let node=doc.topNode.firstChild;node;node=node.nextSibling){
    if(node.name!=='Paragraph')continue
    const code=node.firstChild
    if(!code||code.name!=='InlineCode'||node.from!==code.from||node.to!==code.to)continue
    const before=node.prevSibling,after=node.nextSibling
    if(before?.name!=='Paragraph'||after?.name!=='Paragraph')continue
    if(!/^\r?\n\r?\n$/.test(source.slice(before.to,node.from))||!/^\r?\n\r?\n$/.test(source.slice(node.to,after.from)))continue
    const left=source.slice(before.from,before.to),right=source.slice(after.from,after.to)
    if(/[。！？!?：:；;.]$/.test(left)||/[\r\n]/.test(left+right)||/^(?:!\[|\$\$|`)/.test(right))continue
    if(!/[\p{Script=Han}，、（]$/u.test(left)&&!/^[，。；：、！？）]|^(和|与|或|为|是|表示|分别)/.test(right))continue
    parts.push(source.slice(cursor,before.to),/[（(，、]$/.test(left)?'':' ',source.slice(node.from,node.to),
      /^[，。；：、！？）,.!?:;)]/.test(right)?'':' ')
    cursor=after.from
  }
  return parts.length?parts.join('')+source.slice(cursor):source
}
