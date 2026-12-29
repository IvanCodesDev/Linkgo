export function firstListNumber(list:HTMLOListElement){
  if(list.hasAttribute('reversed')&&!/^[+-]?\d+/.test(list.getAttribute('start')?.trim()||''))return list.querySelectorAll(':scope > li').length
  return list.start
}

export function orderedItems(list:HTMLOListElement){
  const reversed=list.hasAttribute('reversed')
  let index=firstListNumber(list)
  return Array.from(list.querySelectorAll<HTMLLIElement>(':scope > li'),item=>{
    const value=item.getAttribute('value')?.trim()
    if(value&&/^[+-]?\d+$/.test(value))index=item.value
    const number=index
    index+=reversed?-1:1
    return {item,number}
  })
}

// Markdown reads only the first number of an ordered list. Split exactly
// where the visible sequence stops counting up, including reversed lists.
export function normalizeListStarts(root:DocumentFragment|Element){
  for(const list of root.querySelectorAll('ol')){
    if(list.closest('pre,code'))continue
    const reversed=list.hasAttribute('reversed')
    if(!reversed&&!list.hasAttribute('start')&&!list.querySelector(':scope > li[value]'))continue
    const items=orderedItems(list)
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
    // Some editors place captions, images or sublists beside the LI.
    // Move a whole run in one pass so these siblings stay with their item.
    let group=list,i=0
    for(const node of Array.from(list.childNodes)){
      if(node===items[i]?.item){
        const {item,number}=items[i]
        item.removeAttribute('value')
        if(i&&number!==items[i-1].number+1){
          const next=document.createElement('ol')
          next.start=number
          group.after(next)
          group=next
        }
        i++
      }
      if(group!==list)group.append(node)
    }
  }
}
