import {clipboardImageFields} from './markdown'

type Run = [string, [string,string?][]?]
type Block = {
  type:string, id:string, space_id?:string, properties?:Record<string,Run[]>, content?:string[],
  format?:{display_source?:string,block_icon?:string,table_block_column_order?:string[],table_block_header?:boolean}
}
type Entry = {blockId:string,blockSubtree?:{block?:Record<string,{value?:Block}>}}

// The clipboard's structured records keep rich text, while the selected
// HTML can carry the visible ordinal. Only correlate exact block identities,
// never an index in a flattened list of descendants.
const keyOf=(id:string)=>/^[0-9a-f]{8}(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/i.test(id)?id.replaceAll('-','').toLowerCase():id
function listOrdinals(html:DocumentFragment){
  const numbers=new Map<string,number>()
  const ambiguous=new Set<string>()
  function remember(el:Element,n:number){
    const key=keyOf(el.getAttribute('data-block-id')||el.id||'')
    if(!key||ambiguous.has(key)||!Number.isSafeInteger(n))return
    if(numbers.has(key)&&numbers.get(key)!==n){
      numbers.delete(key)
      ambiguous.add(key)
    }else numbers.set(key,n)
  }
  for(const block of html.querySelectorAll('.notion-numbered_list-block[start],.notion-numbered-list-block[start]')){
    const n=block.getAttribute('start')
    if(n&&/^\d{1,9}$/.test(n))remember(block,Number(n))
  }
  for(const list of html.querySelectorAll('ol')){
    const items=list.querySelectorAll<HTMLLIElement>(':scope > li')
    let next=list.reversed&&!list.hasAttribute('start')?items.length:list.start
    for(const item of items){
      if(item.hasAttribute('value'))next=item.value
      remember(item,next)
      if(items.length===1)remember(list,next)
      next+=list.reversed?-1:1
    }
  }
  return numbers
}

// A subtree is a lookup table. Its insertion order includes unselected
// records and need not follow the selection. Resolve identified previews
// first, then pair the rest only in the selection's actual reading order.
function clipboardPictures(html:DocumentFragment,records:Map<string,Block>,pageSpace:string){
  const byId=new Map<string,Block>()
  const bySource=new Map<string,Block|null>()
  for(const block of records.values()){
    if(block.type!=='image')continue
    byId.set(keyOf(block.id),block)
    for(const src of [block.properties?.source?.[0]?.[0],block.format?.display_source]){
      if(src)bySource.set(src,bySource.has(src)&&bySource.get(src)!==block?null:block)
    }
  }
  const named=new Map<string,HTMLImageElement>()
  const anonymous:HTMLImageElement[]=[]
  for(const image of html.querySelectorAll('img')){
    if(image.closest('.notion-page-icon,.notion-emoji,math,.katex,mjx-container,.MathJax,[data-tex],[data-latex],[data-formula]'))continue
    const id=image.closest('[data-block-id]')?.getAttribute('data-block-id')||image.closest('[id]')?.id||''
    const source=clipboardImageFields.map(field=>image.getAttribute(field)).find(Boolean)
    const block=byId.get(keyOf(id))||bySource.get(source||'')
    if(!block){anonymous.push(image);continue}
    // Retain metadata in case a missing record forces an HTML fallback.
    image.dataset.blockId=block.id
    image.dataset.notionSpace=block.space_id||pageSpace
    if(!named.has(block.id))named.set(block.id,image)
  }
  return {named,anonymous}
}

export function notionClipboardBlocks(raw:string,html:DocumentFragment,pageSpace:string){
  // Copy only the selected roots and their children, in Notion's document order.
  try{
    const entries:Entry[]=JSON.parse(raw).blocks
    if(!Array.isArray(entries) || !entries.length)return
    const records=new Map<string,Block>()
    for(const entry of entries){
      // A Notion selection can end with a bare blockId. Collect all usable
      // attachment IDs first, even when the full tree needs an HTML fallback.
      for(const [id,record] of Object.entries(entry?.blockSubtree?.block??{})){
        if(record?.value?.id)records.set(id,record.value)
      }
    }
    const ordinals=listOrdinals(html)
    const doc=html.ownerDocument
    const visited=new Set<string>()
    function inline(runs:Run[]=[]){
      const fragment=doc.createDocumentFragment()
      for(const [value,annotations=[]] of runs){
        let node:Node=doc.createTextNode(value)
        for(const [mark,argument] of annotations){
          if(mark==='e' && argument){node=doc.createTextNode('$'+argument+'$');continue}
          const tag=({b:'strong',i:'em',s:'del',_:'u',c:'code',a:'a',h:'mark'} as Record<string,string>)[mark]
          if(!tag)continue
          const wrapper=doc.createElement(tag)
          if(mark==='h' && /^(gray|brown|orange|yellow|green|blue|purple|pink|red)(_background)?$/.test(argument||'')){
            wrapper.className='notion-tone-'+argument
          }
          if(mark==='a'&&argument)wrapper.setAttribute('href',argument)
          wrapper.append(node)
          node=wrapper
        }
        fragment.append(node)
      }
      return fragment
    }
    const {named,anonymous}=clipboardPictures(html,records,pageSpace)
    const pending:{image:HTMLImageElement,block:Block}[]=[]
    function children(ids:string[],parent:DocumentFragment|HTMLElement){
      for(const id of ids){
        if(visited.has(id))continue
        visited.add(id)
        const block=records.get(id)
        if(!block)throw new Error()
        const props=block.properties||{}, format=block.format||{}, nested=block.content||[]
        const text=(key:string)=>(props[key]||[]).map(run=>run[0]).join('')
        const type=block.type
        if(type==='table'){
          const table=doc.createElement('table')
          const columns=format.table_block_column_order
          if(!columns)throw new Error()
          nested.forEach((rowId,index)=>{
            const row=records.get(rowId)
            if(!row)throw new Error()
            const tr=table.insertRow()
            for(const key of columns){
              const cell=doc.createElement(index===0&&format.table_block_header?'th':'td')
              cell.append(inline(row.properties?.[key]));tr.append(cell)
            }
          })
          parent.append(table);continue
        }
        if(type==='bulleted_list'||type==='numbered_list'||type==='to_do'){
          const tag=type==='numbered_list'?'ol':'ul'
          let list=parent.lastElementChild
          if(list?.localName!==tag){list=doc.createElement(tag);parent.append(list)}
          const item=doc.createElement('li')
          const n=ordinals.get(keyOf(id))
          if(tag==='ol'&&n!==undefined){
            if(list.childElementCount)item.value=n
            else list.setAttribute('start',String(n))
          }
          if(type==='to_do'){
            const mark=doc.createElement('span')
            mark.className='notion-task-marker'
            mark.textContent=text('checked')==='Yes'?'[x]':'[ ]'
            item.append(mark)
          }
          item.append(inline(props.title));list.append(item);children(nested,item);continue
        }
        if(type==='image'){
          const figure=doc.createElement('figure')
          figure.dataset.blockId=id
          figure.dataset.notionSpace=block.space_id||pageSpace
          const img=doc.createElement('img')
          img.setAttribute('src',format.display_source||text('source'))
          img.alt=text('caption')
          pending.push({image:img,block})
          figure.append(img)
          if(props.caption){
            const caption=doc.createElement('figcaption')
            caption.append(inline(props.caption));figure.append(caption)
          }
          parent.append(figure);continue
        }
        if(type==='toggle'){
          const details=doc.createElement('details'),summary=doc.createElement('summary')
          summary.append(inline(props.title));details.append(summary)
          children(nested,details);parent.append(details);continue
        }
        if(type==='code'){
          const pre=doc.createElement('pre'),code=doc.createElement('code')
          const lang=text('language').toLowerCase()
          if(/^[\w+-]+$/.test(lang))code.className='language-'+lang
          code.textContent=text('title');pre.append(code);parent.append(pre);continue
        }
        const tag=({header:'h1',sub_header:'h2',sub_sub_header:'h3',text:'p',quote:'blockquote',callout:'blockquote',
          divider:'hr',column_list:'div',column:'div',equation:'p'} as Record<string,string>)[type]
        // Retain the complete standard HTML when a newer block type is present.
        if(!tag)throw new Error()
        const el=doc.createElement(tag)
        if(type==='equation')el.textContent='$$'+text('title')+'$$'
        else{
          if(type==='callout'&&format.block_icon&&!/[:/]/.test(format.block_icon))el.append(format.block_icon+' ')
          el.append(inline(props.title))
        }
        parent.append(el);children(nested,tag==='blockquote'?el:parent)
      }
    }
    const fragment=doc.createDocumentFragment()
    children(entries.map(entry=>entry.blockId),fragment)
    const unnamed=pending.filter(({block})=>!named.has(block.id))
    if(anonymous.length>unnamed.length&&anonymous.some(image=>
      image.closest('figure,.notion-image-block')||image.getAttribute('src')?.startsWith('attachment:')))return
    if(unnamed.length===anonymous.length)unnamed.forEach(({block},i)=>named.set(block.id,anonymous[i]))
    for(const {image,block} of pending){
      // Transfer only after the complete tree passed validation. Keeping
      // the same element preserves any original clipboard file binding.
      const img=named.get(block.id)
      if(!img)continue
      img.dataset.blockId=block.id
      img.dataset.notionSpace=block.space_id||pageSpace
      if(!img.getAttribute('src'))img.setAttribute('src',image.getAttribute('src')||'')
      img.alt ||= image.alt
      // Retain an explicit picture destination even when structured
      // clipboard blocks reorder the original HTML thumbnails.
      const link=img.closest('a[href]')
      if(link&&!link.textContent?.trim()&&link.querySelectorAll('img').length===1){
        const anchor=doc.createElement('a')
        anchor.setAttribute('href',link.getAttribute('href')!)
        anchor.append(img)
        image.replaceWith(anchor)
      }else image.replaceWith(img)
    }
    return fragment
  }catch{return undefined}
}
