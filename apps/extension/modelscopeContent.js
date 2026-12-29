// Executed in the isolated world. The community editor uses Cangjie JSONML,
// including a text/leaf pair inside every inline and block. Only construct
// known document nodes. Never submit pasted HTML or Markdown as rich text.
export function modelscopeContent(html,pictures){
  if(location.origin!=='https://www.modelscope.cn')return
  const template=document.createElement('template')
  template.innerHTML=html
  const assets=new Map(pictures.map(item=>[item.marker,item]))
  const uuid=()=>crypto.randomUUID().replaceAll('-','').slice(0,20)
  const leaf=(text='',style={})=>['span',{'data-type':'text'},['span',{'data-type':'leaf',...style},text]]
  const block=/^(?:P|DIV|H[1-6]|PRE|OL|UL|LI|BLOCKQUOTE|TABLE|HR|DETAILS|SUMMARY|FIGURE|FIGCAPTION)$/
  const styles={STRONG:{bold:true},B:{bold:true},I:{italic:true},EM:{italic:true},S:{strike:true},DEL:{strike:true},
    U:{underline:true},MARK:{highlight:'#ffed98'},SUP:{vertAlign:'superscript'},SUB:{vertAlign:'subscript'}}
  function inline(node,style={}){
    if(node.nodeType===3){
      // HTML formatting newlines between blocks are not paragraphs. Marked
      // may also emit a newline after <br>, which already owns the break.
      let text=node.data
      if(node.previousSibling?.nodeName==='BR')text=text.replace(/^\r?\n/,'')
      if(node.parentNode?.nodeName!=='CODE')text=text.replace(/[\r\n]+/g,' ')
      return text?[leaf(text,style)]:[]
    }
    if(node.nodeType!==1)return []
    const tag=node.tagName
    if(tag==='BR')return [leaf('\n',style)]
    if(tag==='IMG'){
      const file=assets.get(node.getAttribute('src'))
      if(!file?.url)throw Error('魔搭正文缺少已上传的配图')
      // Preserve a single explicit side without stretching the photo or
      // shrinking the other side of a long equation to zero pixels.
      const scaled=(size,from,to)=>size&&from&&to?Math.max(1,Math.round(size*to/from)):to
      const width=node.width||scaled(node.height,file.height,file.width)
      const height=node.height||scaled(node.width,file.width,file.height)
      return [['img',{uuid:uuid(),src:file.url,alt:node.getAttribute('alt')||'',...(width&&height?{width,height}:{})},leaf()]]
    }
    const next=styles[tag]?{...style,...styles[tag]}:style
    const children=[...node.childNodes].flatMap(child=>inline(child,next))
    if(!children.length)return []
    if(tag==='A'){
      const href=(node.getAttribute('href')||'').trim()
      if(/^(?:https?:\/\/|mailto:|#)/i.test(href))return [['a',{href,uuid:uuid()},...pad(children)]]
    }
    if(tag==='CODE')return [['inlineCode',{uuid:uuid()},...children]]
    return children
  }
  // Adjacent void/inline elements need a text caret on both sides.
  function pad(nodes){
    const result=[]
    for(const child of nodes){
      if(child[0]!=='span'&&result.at(-1)?.[0]!=='span')result.push(leaf())
      result.push(child)
    }
    if(result.at(-1)?.[0]!=='span')result.push(leaf())
    return result
  }
  function table(el){
    let columns=0,end=0
    const spans=[]
    const rows=Array.from(el.rows,(row,index)=>{
      // A zero or oversized rowspan ends with this thead/tbody/tfoot.
      // The editor has one flat row list, so resolve that boundary here.
      if(index===end)end+=row.parentElement?.rows?.length||1
      let col=0
      const cells=Array.from(row.cells,cell=>{
        while(spans[col]>index)col++
        const rowSpan=Math.min(cell.rowSpan||end-index,end-index),colSpan=cell.colSpan
        if(col+colSpan>1000)throw Error('魔搭表格列数异常，请先检查表格')
        for(let i=0;i<colSpan;i++){
          if(spans[col]>index)throw Error('魔搭表格中的合并区域重叠，请检查单元格。')
          spans[col++]=index+rowSpan
        }
        columns=Math.max(columns,col)
        // The rich editor stores cell alignment on each paragraph.
        const props=alignment(cell)
        const content=blocks(cell.childNodes,props,0,cell.tagName==='TH'?{bold:true}:{})
        return ['tc',{rowSpan,colSpan},...content.length?content:[['p',props,leaf()]]]
      })
      return ['tr',{},...cells]
    })
    if(!columns)throw Error('魔搭表格列数异常，请先检查表格')
    return ['table',{colsWidth:Array(columns).fill(Math.max(80,Math.floor(820/columns)))},...rows]
  }
  function alignment(node){
    const jc=node.getAttribute('align')?.toLowerCase()
    return /^(?:left|right|center|justify)$/.test(jc)?{jc}:{}
  }
  const first=el=>[...el.childNodes].find(n=>n.nodeType===1||n.nodeType===3&&n.data.trim())
  function listBlocks(node,props,depth,style){
    const listId=uuid(),isOrdered=node.tagName==='OL',result=[]
    const listStyle={align:'left',format:isOrdered?'decimal':'bullet',text:isOrdered?'%'+(depth+1)+'.':'•'}
    // Some paste sources place notes, images or the nested list beside
    // the LI. Keep each run of these siblings in order, without counting
    // it as an extra item or restarting the parent list.
    const reversed=isOrdered&&node.hasAttribute('reversed')
    let number=reversed&&!/^[+-]?\d+/.test(node.getAttribute('start')?.trim()||'')?
      node.querySelectorAll(':scope > li').length:node.start
    let started=false,loose=[]
    function flushLoose(){
      if(loose.length)result.push(...blocks(loose,props,depth+1,style))
      loose=[]
    }
    for(const child of node.childNodes){
      if(child.tagName!=='LI'){
        loose.push(child)
        continue
      }
      flushLoose()
      // Only a leading, explicit task marker becomes a native checkbox.
      // Ordinary glyphs in a sentence and checkboxes in nested lists stay put.
      const lead=first(child)
      const mark=lead?.nodeName==='P'?first(lead):lead
      const glyph=mark?.textContent?.trim()
      const task=!isOrdered&&/^[☑☐]$/.test(glyph)&&mark.matches?.('span.md-check,span.notion-task-marker')
      if(task){
        const space=mark.nextSibling
        if(space?.nodeType===3)space.data=space.data.replace(/^ /,'')
        mark.remove()
      }
      const list={listId,level:depth,isOrdered,isTaskList:!!task,isChecked:!!task&&glyph==='☑',...(!task?{listStyle}:{})}
      // The editor counts up. Only restart ascending sequences at explicit
      // jumps. Reverse lists need a number per item, even when it is one.
      if(isOrdered){
        const reset=/^[+-]?\d+$/.test(child.getAttribute('value')?.trim()||'')
        if(reset)number=child.value
        if(reversed||reset||!started&&number!==1)list.start=number
        number+=reversed?-1:1
        started=true
      }
      const items=blocks(child.childNodes,props,depth+1,style)
      if(!items.length||items[0][1].list||!/^(?:p|h[1-6])$/.test(items[0][0]))
        items.unshift(['p',{...props},leaf()])
      items[0][1].list=list
      result.push(...items)
    }
    flushLoose()
    return result
  }
  function blocks(nodes,props={},depth=0,style={}){
    const result=[]
    let line=[]
    function flush(){
      if(line.some(node=>node[0]!=='span'||node[2][2].trim()||node[2][2]==='\n'))
        result.push(['p',{...props},...pad(line)])
      line=[]
    }
    for(const node of nodes){
      const tag=node.tagName
      if(!block.test(tag)){
        line.push(...inline(node,style))
        continue
      }
      flush()
      if(tag==='PRE'){
        const code=node.querySelector('code')
        const syntax=(code?.className||node.className).match(/(?:^|\s)(?:language|lang)-([\w+#.-]+)/)?.[1]||'text'
        if(node.querySelector('img'))throw Error('魔搭代码块中包含图片，请将图片移到代码块外')
        for(const br of node.querySelectorAll('br'))br.replaceWith('\n')
        const source=node.textContent.replace(/\r\n?/g,'\n')
        result.push(['code',{uuid:uuid(),syntax,theme:'default',code:source,hideHeader:true},leaf(source)])
      }else if(tag==='TABLE'){
        if(node.caption)result.push(...blocks(node.caption.childNodes,props,depth,style))
        result.push(table(node))
      }else if(tag==='UL'||tag==='OL'){
        result.push(...listBlocks(node,props,depth,style))
      }else if(tag==='HR'){
        result.push(['p',{...props},leaf('────────')])
      }else if(/^H[1-6]$/.test(tag)||tag==='SUMMARY'){
        result.push([tag==='SUMMARY'?'p':tag.toLowerCase(),{...props,...alignment(node)},
          ...pad([...node.childNodes].flatMap(child=>inline(child,tag==='SUMMARY'?{...style,bold:true}:style)))])
      }else{
        const options={...props,...alignment(node),...(tag==='BLOCKQUOTE'?{blockquote:true}:{})}
        const contents=blocks(node.childNodes,options,depth,style)
        if(tag==='P'&&!contents.length)contents.push(['p',options,leaf()])
        result.push(...contents)
      }
    }
    flush()
    return result
  }
  const body=blocks(template.content.childNodes)
  if(!body.length)throw Error('魔搭正文为空')
  return JSON.stringify(['root',{},...body])
}
