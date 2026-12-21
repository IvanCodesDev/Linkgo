export function firstListNumber(list:HTMLOListElement){
  if(list.hasAttribute('reversed')&&!list.hasAttribute('start'))return list.querySelectorAll(':scope > li').length
  return list.start
}

// Some editors put all visible rows in the same container and express
// nesting solely through aria-level. A clipped selection may begin at any
// depth. Use only parents actually present in the selection.
function restoreLevels(list:Element){
  const items=Array.from(list.children)
  if(!items.length||!items.every(item=>item.localName==='li'&&/^[1-9]\d*$/.test(item.getAttribute('aria-level')||''))||
    list.querySelector('li[data-list],ol,ul'))return
  const path:{level:number,item:Element,children?:Element}[]=[]
  for(const item of items){
    const level=Number(item.getAttribute('aria-level'))
    while(path.length&&path.at(-1)!.level>=level)path.pop()
    const parent=path.at(-1)
    if(parent){
      if(!parent.children){
        parent.children=document.createElement(list.localName)
        parent.item.append(parent.children)
      }
      parent.children.append(item)
    }
    path.push({level,item})
  }
}

// A list copied from the middle of an editor can arrive with no parent.
// Only group consecutive items. Keep surrounding paragraphs independent.
export function restoreClipboardLists(root:DocumentFragment){
  for(const quote of root.querySelectorAll('[role="blockquote"]:not(blockquote)')){
    if(quote.closest('pre,code'))continue
    const block=document.createElement('blockquote')
    block.append(...quote.childNodes)
    quote.replaceWith(block)
  }
  const containers=root.querySelectorAll('[role="list"],[data-type="orderedList"],[data-type="bulletList"],[data-type="taskList"]')
  for(const node of Array.from(containers).reverse()){
    if(node.closest('pre,code'))continue
    const children=Array.from(node.children)
    if(!children.length||!children.every(child=>child.matches('li,[role="listitem"],[data-type="listItem"],[data-type="taskItem"]'))||
      Array.from(node.childNodes).some(child=>child.nodeType===3&&child.textContent?.trim()))continue
    const ordered=node.matches('ol,[data-type="orderedList"]')
    const list=node.matches('ol,ul')?node:document.createElement(ordered?'ol':'ul')
    if(list!==node){
      const start=node.getAttribute('start')??node.getAttribute('data-start')
      if(ordered&&start&&/^-?\d+$/.test(start))list.setAttribute('start',start)
      node.replaceWith(list)
      list.append(...children)
    }
    for(const item of children){
      if(item.localName==='li')continue
      const li=document.createElement('li')
      for(const attr of ['data-checked','aria-checked','aria-level','value']){
        if(item.hasAttribute(attr))li.setAttribute(attr,item.getAttribute(attr)!)
      }
      li.append(...item.childNodes)
      item.replaceWith(li)
    }
  }
  if(!root.querySelector('li'))return
  let list:Element|undefined
  for(const node of Array.from(root.childNodes)){
    if(node.nodeType===8||node.nodeType===3&&!node.textContent?.trim())continue
    if(!(node instanceof Element)||node.localName!=='li'){list=undefined;continue}
    if(!list){
      list=document.createElement(node.hasAttribute('value')?'ol':'ul')
      node.before(list)
    }
    list.append(node)
  }
  if(root.querySelector('li[aria-level]')){
    for(const list of root.querySelectorAll('ol,ul'))if(!list.closest('pre,code'))restoreLevels(list)
  }
}

function marker(checked:boolean){
  const node=document.createElement('span')
  node.className='notion-task-marker'
  node.textContent=checked?'[x]':'[ ]'
  return node
}

function firstContent(parent:Element){
  for(const child of parent.childNodes){
    if(child.nodeType===8||child.nodeType===3&&!child.textContent?.trim())continue
    if(child instanceof Element&&child.matches('label,span')&&!child.textContent?.trim()&&!child.querySelector('img,br,math'))continue
    return child
  }
}

// Task editors often put the checkbox in a label beside the body div.
// GFM needs it on the same line as the first paragraph, outside any link
// or emphasis. Do not pull a checkbox out of the middle of a sentence.
function placeMarker(mark:Element){
  const item=mark.closest('li')
  let first=item&&firstContent(item)
  while(first instanceof Element&&first!==mark&&first.matches('div,p,label,span'))first=firstContent(first)
  // The cloned input can retain its original checked attribute even after
  // the editor has updated the serialized state on the enclosing task.
  const state=item&&first===mark?(item.getAttribute('data-checked')??item.getAttribute('aria-checked')):null
  if(state==='true'||state==='false')mark.textContent=state==='true'?'[x]':'[ ]'
  const checked=mark.textContent==='[x]'
  if(item&&first===mark&&!mark.closest('table,details')){
    mark.remove()
    let block:Element=item
    let content=firstContent(block)
    while(content instanceof Element&&content.matches('div,p')){
      block=content
      content=firstContent(block)
    }
    block.prepend(mark)
    if(content&&!(content instanceof Element&&content.matches('ul,ol,blockquote,pre,table,hr,br,h1,h2,h3,h4,h5,h6')))return
  }
  // Retained HTML, empty tasks and standalone controls have no GFM
  // checkbox syntax. Preserve their visible state as a readable symbol.
  mark.className='md-check'
  mark.textContent=checked?'☑ ':'☐ '
}

export function normalizeClipboardTasks(root:DocumentFragment){
  const controls='input[type="checkbox"],[role="checkbox"][aria-checked]'
  for(const box of root.querySelectorAll(controls)){
    if(box.closest('pre,code'))continue
    if(box.querySelector(controls))continue
    const checked=box.hasAttribute('checked')||box.getAttribute('aria-checked')==='true'
    const mark=marker(checked)
    if(box.matches('li'))box.prepend(mark)
    else box.replaceWith(mark,...box.childNodes)
  }
  const marked=new Set<Element>()
  for(const mark of root.querySelectorAll('span.notion-task-marker')){
    if(mark.closest('pre,code'))continue
    const item=mark.closest('li')
    if(item)marked.add(item)
    placeMarker(mark)
  }
  for(const item of root.querySelectorAll('li[data-checked],li[aria-checked]')){
    if(marked.has(item)||item.closest('pre,code'))continue
    const state=item.getAttribute('data-checked')??item.getAttribute('aria-checked')
    if(state!=='true'&&state!=='false')continue
    const mark=marker(state==='true')
    item.prepend(mark)
    placeMarker(mark)
  }
}

// Markdown reads only the first number of an ordered list. Split exactly
// where the visible sequence stops counting up, including reversed lists.
export function normalizeListStarts(root:DocumentFragment){
  for(const list of root.querySelectorAll('ol')){
    if(list.closest('pre,code'))continue
    const reversed=list.hasAttribute('reversed')
    if(!reversed&&!list.hasAttribute('start')&&!list.querySelector(':scope > li[value]'))continue
    let index=firstListNumber(list)
    const items=Array.from(list.querySelectorAll<HTMLLIElement>(':scope > li'),item=>{
      const value=item.getAttribute('value')?.trim()
      if(value&&/^-?\d+$/.test(value))index=item.value
      const number=index
      index+=reversed?-1:1
      return {item,number}
    })
    if(!items.length)continue
    // Markdown has no signed or ten-digit list marker. Retain the actual
    // numbers as text instead of silently displaying a different sequence.
    if(items.some(({number})=>number<0||number>999999999)){
      for(const {item,number} of items){
        const line=document.createElement('div')
        line.append(...item.childNodes)
        const first=line.firstElementChild
        const target=first===line.firstChild&&first?.matches('p,div')?first:line
        target.prepend(number+'. ')
        item.replaceWith(line)
      }
      list.replaceWith(...list.childNodes)
      continue
    }
    list.removeAttribute('reversed')
    list.start=items[0].number
    let group=list
    for(const [i,{item,number}] of items.entries()){
      if(i&&number!==items[i-1].number+1){
        const next=document.createElement('ol')
        next.start=number
        group.after(next)
        group=next
      }
      if(group!==list)group.append(item)
    }
  }
}
