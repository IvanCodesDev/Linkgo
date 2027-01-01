const marker='[data-clipboard-cangjie],[data-cangjie-content],[data-cangjie-leaf-block]'

// Cangjie can also put the selection in a ["root", attributes, ...children]
// tree. Rebuild only known content, never arbitrary tags, CSS or handlers.
function decodeSelection(doc:Document,raw:string){
  if(!raw||raw.length>2*1024*1024)return
  let tree:unknown
  try{tree=JSON.parse(raw)}catch{return}
  if(!Array.isArray(tree)||tree[0]!=='root')return
  let remaining=30000
  function build(value:unknown,depth:number):Node|undefined{
    if(--remaining<0||depth>48)return
    if(typeof value==='string')return doc.createTextNode(value)
    if(!Array.isArray(value))return
    const [name,attrs,...children]=value
    if(typeof name!=='string'||!attrs||typeof attrs!=='object')return
    const tag=name==='root'?'div':name==='tc'?'td':name
    if(!/^(div|section|p|h[1-6]|span|strong|b|em|i|u|del|s|sup|sub|mark|a|br|hr|img|figure|figcaption|blockquote|code|pre|ul|ol|li|table|caption|thead|tbody|tfoot|tr|th|td)$/.test(tag))return
    // A merged cell still has a hidden placeholder for each covered slot.
    if(name==='tc'&&attrs.hidden===true)return doc.createDocumentFragment()
    const node=doc.createElement(tag)
    if(tag==='a'&&typeof attrs.href==='string')node.setAttribute('href',attrs.href)
    if(tag==='img'){
      if(typeof attrs.src==='string')node.setAttribute('src',attrs.src)
      if(typeof attrs.alt==='string')node.setAttribute('alt',attrs.alt)
      for(const key of ['data-original','data-src']){
        if(typeof attrs[key]==='string'&&attrs[key].length<=8192)node.setAttribute(key,attrs[key])
      }
      return node
    }
    if(tag==='pre'||tag==='code'){
      const language=attrs.language??attrs.lang??attrs['data-language']
      if(typeof language==='string'&&/^[\w+#-]{1,40}$/.test(language))node.dataset.language=language
    }
    if(tag==='ol'||tag==='li'){
      const key=tag==='ol'?'start':'value'
      if(Number.isInteger(attrs[key])&&Math.abs(attrs[key])<=999999999)node.setAttribute(key,String(attrs[key]))
      if(tag==='ol'&&attrs.reversed===true)node.setAttribute('reversed','')
    }
    if(tag==='td'||tag==='th')for(const key of ['rowSpan','colSpan']){
      if(Number.isInteger(attrs[key])&&attrs[key]>1&&attrs[key]<=1000)node.setAttribute(key,String(attrs[key]))
    }
    if(tag==='span'){
      node.dataset.type='text'
      if(attrs.bold===true)node.style.fontWeight='bold'
      if(attrs.italic===true)node.style.fontStyle='italic'
      const underline=attrs.underline===true||attrs.underline?.value==='single'
      node.style.textDecoration=[underline?'underline':'',attrs.strike===true?'line-through':''].join(' ').trim()
    }
    for(const child of children){
      const content=build(child,depth+1)
      if(!content)return // Do not import a partial article on an unknown format.
      node.append(content)
    }
    if(tag==='span'&&attrs['data-type']==='text'&&node.children.length&&!node.style.cssText){
      const runs=doc.createDocumentFragment()
      runs.append(...node.childNodes)
      return runs
    }
    const list=attrs.list
    if(tag==='p'&&Number.isInteger(list?.level)&&list.level>=0&&!list.hideSymbol){
      const row=doc.createElement('div')
      Object.assign(row.dataset,{testid:'list',level:list.level,isordered:list.isOrdered===true,
        istasklist:list.isTaskList===true,ischecked:list.isChecked===true,listid:typeof list.listId==='string'?list.listId:''})
      node.dataset.type='paragraph'
      row.append(node)
      return row
    }
    return node
  }
  return build(tree,0)
}

// Template contents live in a separate DocumentFragment. Expose them to
// the selection walker, without inserting clipboard HTML into the live DOM.
export function unwrapDingTalk(root:DocumentFragment){
  const templates=root.querySelectorAll<HTMLTemplateElement>('template')
  for(const template of templates){
    if(template.closest('pre,code')||!template.content)continue
    const wrapper=template.closest('[data-clipboard-cangjie]')
    // Do not concatenate the template fallback and the rendered selection.
    // A fragment explicitly marked inside the template still takes priority.
    if(wrapper&&(wrapper.textContent?.replace(/[\u200b\ufeff]/g,'').trim()||wrapper.querySelector('img,table,pre,svg'))&&
      !/<!--\s*StartFragment\s*-->[\s\S]*<!--\s*EndFragment\s*-->/i.test(template.innerHTML)){
      template.remove()
      continue
    }
    const standalone=templates.length===1&&!root.textContent?.trim()&&!root.querySelector('img,table,pre,svg')&&
      (template.parentNode===root||root.querySelector(marker))
    if(!wrapper&&!standalone&&!template.content.querySelector(marker))continue
    template.replaceWith(template.content)
  }
  // Do this before cutting CF_HTML. An empty element left after cutting
  // must never be refilled with text outside the user's selection.
  const article=root.querySelector('[data-clipboard-cangjie]')
  if(article&&!root.textContent?.trim()&&!root.querySelector('img,table,pre,math,svg')&&
    Array.from(article.childNodes).every(node=>node.nodeType===Node.TEXT_NODE)){
    const content=decodeSelection(root.ownerDocument,article.getAttribute('data-clipboard-cangjie')!)
    if(content)article.append(content)
  }
  return !!root.querySelector(marker)
}

// In a browser selection each row is a sibling with a zero-based level.
// Only group adjacent rows. A selection starting midway through a list
// must never synthesize empty parents for the omitted levels.
function restoreRows(root:DocumentFragment){
  const stack:{level:number,list:HTMLElement,id?:string}[]=[]
  let last:HTMLElement|undefined
  for(const row of root.querySelectorAll<HTMLElement>('[data-testid="list"][data-level][data-isordered]')){
    if(row.closest('pre,code,li')||!row.querySelector('[data-type], [data-testid="group-list-container"]'))continue
    const doc=row.ownerDocument
    const level=Number(row.dataset.level)
    if(!Number.isInteger(level)||level<0)continue
    const task=row.dataset.istasklist==='true'
    const tag=!task&&row.dataset.isordered==='true'?'ol':'ul'
    const id=row.dataset.listid
    let previous=row.previousSibling
    while(previous?.nodeType===Node.TEXT_NODE&&!previous.textContent?.trim())previous=previous.previousSibling
    if(previous!==last)stack.length=0
    const symbol=row.querySelector('[data-testid="list-symbol-wrapper"],.list-symbol-wrapper')
    const number=symbol?.textContent?.trim().match(/(\d+)[.)、]?$/)?.[1]
    symbol?.remove()
    while(stack.length&&stack.at(-1)!.level>level)stack.pop()
    const top=stack.at(-1)
    if(top?.level===level&&(top.list.localName!==tag||top.id!==id))stack.pop()
    if(stack.at(-1)?.level!==level){
      const list=doc.createElement(tag)
      if(tag==='ol'&&number&&number!=='1')list.setAttribute('start',number)
      const parent=stack.at(-1)?.list.lastElementChild
      if(parent)parent.append(list)
      else row.before(list)
      stack.push({level,list,id})
    }
    const item=doc.createElement('li')
    if(task)item.dataset.checked=String(row.dataset.ischecked==='true')
    item.append(...row.childNodes)
    stack.at(-1)!.list.append(item)
    last=stack[0].list
    row.remove()
  }
}

export function normalizeDingTalk(root:DocumentFragment){
  for(const el of root.querySelectorAll('[data-clipboard-cangjie]'))el.removeAttribute('data-clipboard-cangjie')
  for(const el of root.querySelectorAll('[data-cangjie-zero-width],[data-cangjie-leaf]')){
    if(!el.textContent?.replace(/[\u200b\ufeff]/g,'')&&!el.children.length)el.remove()
  }
  restoreRows(root)
  // Cangjie splits words on every color/size change. Collapse adjacent
  // runs with the same Markdown formatting before the common converter.
  let previous:HTMLElement|undefined
  let previousStyle=''
  for(const span of root.querySelectorAll<HTMLElement>('span[data-type="text"],span[data-cangjie-leaf]')){
    if(span.childElementCount||span.closest('pre,code,a,[data-formula]')||span.id)continue
    if(span.parentElement?.matches('h1,h2,h3,h4,h5,h6'))span.style.removeProperty('font-weight')
    const {fontWeight,fontStyle,textDecoration,textDecorationLine,verticalAlign}=span.style
    const style=[fontWeight,fontStyle,textDecoration,textDecorationLine,verticalAlign].join('|')
    if(previous&&span.previousSibling===previous&&style===previousStyle){
      previous.append(...span.childNodes)
      span.remove()
    }else{
      previous=span
      previousStyle=style
    }
  }
}
