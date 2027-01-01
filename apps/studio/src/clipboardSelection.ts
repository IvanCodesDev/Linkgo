import {firstListNumber} from './orderedLists'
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
      // CF_HTML can put Tencent's operation stream immediately before
      // StartFragment. Carry it across the cut only when the entire exported
      // document is inside the selection, never for a selected paragraph.
      const metadata=root.querySelectorAll('[tdoc-data-src]')
      const meta=metadata.length===1?metadata[0]:null
      const scope=meta?.nextElementSibling
      let story:string|null=null
      if(meta&&scope?.matches('.document')&&!meta.closest('pre,code,template')){
        const complete=!scope.contains(start)&&!scope.contains(end)&&
          !!(start.compareDocumentPosition(scope)&Node.DOCUMENT_POSITION_FOLLOWING)&&
          !!(scope.compareDocumentPosition(end)&Node.DOCUMENT_POSITION_FOLLOWING)
        if(complete&&(meta.compareDocumentPosition(start)&Node.DOCUMENT_POSITION_FOLLOWING)&&
          !meta.contains(start)&&!meta.childElementCount&&!meta.textContent?.trim())story=meta.getAttribute('tdoc-data-src')
        if(!complete)meta.removeAttribute('tdoc-data-src')
      }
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
      else if(story&&scope&&root.contains(scope)&&!root.querySelector('[tdoc-data-src]')){
        const marker=root.ownerDocument.createElement('div')
        marker.setAttribute('tdoc-data-src',story)
        scope.before(marker)
      }
    }
  }
  if(dingTalk)normalizeDingTalk(root)
  if(/tdoc-data-src/i.test(html))normalizeTencentDocs(root)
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
