import {firstListNumber} from './clipboardLists'
import {normalizeDingTalk,unwrapDingTalk} from './dingTalkClipboard'
import {normalizeTencentDocs} from './tencentClipboard'

// Desktop clipboard HTML may carry both the surrounding document and the
// selected fragment. Do this before matching files, resolving links or
// scheduling downloads. Never apply selection markers to imported files.
export function clipboardSelection(html:string){
  const fragment=document.createElement('template')
  const header=/^\uFEFF?Version:\s*\d+(?:\.\d+)?[ \t]*\r?\n(?:(?:StartHTML|EndHTML|StartFragment|EndFragment|StartSelection|EndSelection|SourceURL):[^\r\n]*\r?\n)+/i.exec(html)?.[0]
  fragment.innerHTML=header?html.slice(header.length):html
  const root=fragment.content
  const dingTalk=unwrapDingTalk(root)
  const base=root.querySelector('base[href]')?.getAttribute('href')||header?.match(/^SourceURL:[ \t]*([^\r\n]+)/im)?.[1].trim()||
    (dingTalk?'https://alidocs.dingtalk.com/':undefined)
  if(/<!--\s*StartFragment/i.test(html)){
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_COMMENT)
    let start:Node|undefined,end:Node|undefined
    while(walker.nextNode()){
      const marker=walker.currentNode.nodeValue?.trim().toLowerCase()
      if(marker==='startfragment'&&!start)start=walker.currentNode
      if(marker==='endfragment'&&start){end=walker.currentNode;break}
    }
    if(start&&end){
      // In a full HTML/BODY context the browser drops bare TR/TD tags
      // before the selection can be cut. Parse that exact run in template
      // context, which retains the cells for normalizeClipboardTables.
      const bare=!root.querySelector('table,tr,td,th')&&!start.parentElement?.closest('pre,code')&&
        /<!--\s*StartFragment\s*-->\s*(<(?:thead|tbody|tfoot|tr|td|th)(?=[\s>])[\s\S]*?)<!--\s*EndFragment\s*-->/i.exec(html)?.[1]
      // Keep the ancestors of both boundaries, including partial headings,
      // links and nested lists. cloneContents alone drops common ancestors.
      for(let el=start.parentElement;el;el=el.parentElement){
        if(el.localName!=='ol')continue
        const list=el as HTMLOListElement
        const reversed=list.hasAttribute('reversed')
        let number=firstListNumber(list)
        for(const item of list.children){
          if(item.localName!=='li')continue
          if(item.contains(start)||start.compareDocumentPosition(item)&Node.DOCUMENT_POSITION_FOLLOWING)break
          if(item.hasAttribute('value'))number=(item as HTMLLIElement).value
          number+=reversed?-1:1
        }
        if(reversed||number!==list.start)list.start=number
      }
      const range=root.ownerDocument.createRange()
      range.selectNodeContents(root)
      range.setStartBefore(end)
      range.deleteContents()
      range.selectNodeContents(root)
      range.setEndAfter(start)
      range.deleteContents()
      if(bare)fragment.innerHTML=bare
    }
  }
  if(dingTalk)normalizeDingTalk(root)
  if(html.includes('tdoc-data-src'))normalizeTencentDocs(root)
  if(base&&!root.querySelector('base[href]')){
    try{
      const url=new URL(base)
      if(/^https?:$/.test(url.protocol)&&!url.username&&!url.password){
        const node=root.ownerDocument.createElement('base')
        node.href=url.href
        root.prepend(node)
      }
    }catch{ /* A local path is not a web base URL. */ }
  }
  return fragment
}
