type Run = [string, [string,string?][]?]
type Block = {
  type:string, id:string, space_id?:string, properties?:Record<string,Run[]>, content?:string[],
  format?:{display_source?:string,block_icon?:string,table_block_column_order?:string[],table_block_header?:boolean}
}
type Entry = {blockId:string,blockSubtree?:{block?:Record<string,{value?:Block}>}}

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
    const imageBlocks=[...records.values()].filter(block=>block.type==='image')
    const htmlImages=Array.from(html.querySelectorAll('img'))
    const attachmentBlocks=new Map<string,Block>()
    for(const block of imageBlocks){
      for(const src of [block.properties?.source?.[0]?.[0],block.format?.display_source]){
        if(src)attachmentBlocks.set(src,block)
      }
    }
    for(const image of htmlImages){
      const block=attachmentBlocks.get(image.getAttribute('src')||'')
      if(block){
        image.dataset.blockId=block.id
        image.dataset.notionSpace=block.space_id||pageSpace
      }
    }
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
          const match=htmlImages.find(image=>image.closest('[data-block-id]')?.getAttribute('data-block-id')===id)||
            (imageBlocks.length===htmlImages.length?htmlImages[imageBlocks.indexOf(block)]:undefined)
          const img=match?.cloneNode(true) as HTMLImageElement|undefined || doc.createElement('img')
          if(!img.getAttribute('src'))img.setAttribute('src',format.display_source||text('source'))
          img.alt ||= text('caption')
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
    return fragment
  }catch{return undefined}
}
