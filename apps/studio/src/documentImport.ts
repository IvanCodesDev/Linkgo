import {removeHiddenContent} from './visibleContent'
import {embeddedPicture} from './embeddedPicture'
import {articleText} from './articleText'
import {wordMath} from './wordMath'
import {linkableResult,wordAddress,wordFieldLink,wordFields} from './wordFields'
import {wordNumbering} from './wordNumbering'
import {wordStyles,wordValue as val} from './wordStyles'
import {wordChild,wordAttr as attr,wordFlag,wordTable} from './wordTableImport'
import {firstWordElement as first,wordElements as all,wordParts} from './wordParts'
import {archivedPicture,originalPictureLink} from './importPictureSyntax'
import {clipboardTemplate,pastedMarkdown,clipboardImageFields,clipboardImageSource} from './markdown'
import {foldPicturePath,inspectMarkdown,pictureSelection,relativeName,resolvePath} from './markdownImport'

function word(data:Uint8Array,media:File[]){
  const {part,xml,src,relation}=wordParts(data,media)
  const body=first(part('document'),'body')
  if(!body)throw Error('未找到 Word 正文，请使用未加密的 .docx 文件')
  function checkBody(section:Element){
    if(first(section,'object')||first(section,'altChunk'))throw Error('文档包含嵌入对象，请先转为图片或文本')
  }
  checkBody(body)
  const {paragraphStyles,styleName,runFormat}=wordStyles(xml('styles.xml'))
  const listItem=wordNumbering(xml('numbering.xml'))
  const template=document.createElement('template')
  const doc=template.content.ownerDocument
  const bookmarks=new Map<string,string>()
  for(const mark of all(body,'bookmarkStart')){
    const name=attr(mark,'name')
    if(name&&!bookmarks.has(name))bookmarks.set(name,'word-bookmark-'+bookmarks.size)
  }
  const definitions=new Map<string,Map<string,Element>>()
  const notes=new Map<string,{target:Element,number:number}>()
  function noteRef(node:Element,out:HTMLElement){
    const kind=node.localName==='footnoteReference'?'footnote':'endnote'
    const id=attr(node,'id')
    const key=kind+'-'+id
    const label=kind==='footnote'?'脚注':'尾注'
    if(node.ownerDocument!==body!.ownerDocument)throw Error('不支持 Word 注释中的嵌套注释')
    if(!definitions.has(kind)){
      const entries=new Map<string,Element>()
      for(const note of all(part(kind+'s'),kind)){
        if(attr(note,'type')&&!/^normal$/i.test(attr(note,'type')))continue
        const id=attr(note,'id')
        if(entries.has(id))throw Error('Word '+label+'编号重复')
        entries.set(id,note)
      }
      definitions.set(kind,entries)
    }
    const target=definitions.get(kind)!.get(id)
    if(!target||!/^\d+$/.test(id))throw Error('Word '+label+'缺少对应内容，请检查原文档')
    if(!notes.has(key))notes.set(key,{target,number:notes.size+1})
    const ref=doc.createElement('sup'),link=doc.createElement('a')
    link.setAttribute('href','#'+key)
    link.textContent=String(notes.get(key)!.number)
    ref.append(link)
    out.append(ref)
  }
  function task(out:HTMLElement,checked:boolean){
    const mark=doc.createElement('span')
    mark.className='notion-task-marker'
    mark.textContent=checked?'[x]':'[ ]'
    out.append(mark)
  }
  function inline(node:Element,out:HTMLElement,depth=0,fields=wordFields(bookmarks)){
    if(depth>80)throw Error('Word 正文嵌套层次过多')
    const type=node.localName
    if(['del','moveFrom','pPr','rPr'].includes(type))return
    if(type==='instrText'||type==='fldChar')return fields.consume(node,out)
    if(type==='fldSimple'&&!out.closest('pre,code,a')){
      const destination=wordFieldLink(attr(node,'instr'),bookmarks)
      if(destination){
        const link=doc.createElement('a')
        link.setAttribute('href',destination)
        out.append(link)
        for(const child of node.children)inline(child,link,depth+1,fields)
        if(!linkableResult(link))link.replaceWith(...link.childNodes)
        return
      }
    }
    if(type==='sdt'){
      const content=wordChild(node,'sdtContent')
      if(!content)return
      const checkbox=wordChild(wordChild(node,'sdtPr'),'checkbox')
      const state=wordChild(checkbox,'checked')
      if(!state||out.closest('pre,code'))return inline(content,out,depth+1,fields)
      // A native Word checkbox usually contains one visible run plus
      // deleted or hidden copies. Never discard surrounding authored text.
      const holder=doc.createElement('span')
      inline(content,holder,depth+1,fields)
      const glyph=holder.textContent.trim()
      const custom=['checkedState','uncheckedState'].some(key=>{
        const value=val(checkbox,key)
        return /^[0-9a-f]{4,6}$/i.test(value)&&glyph.codePointAt(0)===parseInt(value,16)
      })
      if(!holder.querySelector('img,br,a,[data-tex],[data-lg-target]')&&Array.from(glyph).length===1&&
        (custom||/^[☐☑☒]$/.test(glyph)))task(out,wordFlag(state))
      else out.append(...holder.childNodes)
      return
    }
    if(type==='oMath'||type==='oMathPara'){
      const tex=wordMath(node)
      if(out.closest('code,pre')){
        const delimiter=type==='oMathPara'?'$$':'$'
        out.append(delimiter+tex+delimiter)
        return
      }
      const span=doc.createElement('span')
      span.setAttribute('data-tex',tex)
      if(type==='oMathPara')span.setAttribute('display','block')
      out.append(span)
      return
    }
    if(type==='bookmarkStart'){
      const target=bookmarks.get(attr(node,'name'))
      if(target){
        const marker=doc.createElement('span')
        marker.setAttribute('data-lg-target',target)
        out.append(marker)
      }
      return
    }
    if(type==='footnoteReference'||type==='endnoteReference'){noteRef(node,out);return}
    if(type==='noBreakHyphen'||type==='softHyphen'){out.append(type==='noBreakHyphen'?'\u2011':'\u00ad');return}
    if(type==='t'){out.append(node.textContent??'');return}
    if(type==='tab'){out.append('\t');return}
    if(type==='br'||type==='cr'){out.append(doc.createElement('br'));return}
    if(type==='drawing'||type==='pict'){
      // Word stores clicks on either the frame or the picture itself.
      // A surrounding native hyperlink owns the entire result. Never
      // nest links or interpret hover/tooltips as click destinations.
      const frame=first(node,'docPr'),picture=first(node,'cNvPr')
      if([frame,picture].some(el=>/^(?:1|true|on)$/i.test(attr(el,'hidden'))))return
      const img=doc.createElement('img')
      img.setAttribute('src',src(node))
      img.alt=attr(frame,'descr')||attr(picture,'descr')||attr(frame,'title')||attr(picture,'title')
      const click=wordChild(frame,'hlinkClick')??wordChild(picture,'hlinkClick')
      if(click&&!attr(click,'action')&&!out.closest('a,pre,code')){
        const ref=relation(click,attr(click,'id'))
        const href=ref?.external?wordAddress(ref.target):undefined
        if(href){
          const link=doc.createElement('a')
          link.setAttribute('href',href)
          link.append(img)
          out.append(link)
          return
        }
      }
      out.append(img)
      return
    }
    if(type==='hyperlink'){
      const id=attr(node,'id')
      const target=relation(node,id)?.target
      const anchor=attr(node,'anchor')
      // External Word links may split the URL fragment from the relationship.
      const internal=!id&&bookmarks.get(anchor)
      const href=internal?'#'+internal:wordAddress(target,anchor)
      if(href&&!out.closest('a,pre,code')){
        const a=doc.createElement('a')
        a.setAttribute('href',href)
        out.append(a)
        out=a
      }
    }
    if(type==='r'){
      const {style,flag,vertical}=runFormat(node)
      if(flag('vanish')||flag('webHidden'))return
      if(style==='LinkGoCheck'&&node.children.length===2){
        const text=wordChild(node,'t')?.textContent
        if(text==='☑'||text==='☐'){
          task(out,text==='☑')
          return
        }
      }
      const code=/^(?:LinkGoInlineCode|(?:inline\s*code|行内代码))$/i.test(styleName(style))
      function wrap(tag:string){
        const element=doc.createElement(tag)
        out.append(element)
        out=element
      }
      for(const [key,tag] of [['b','strong'],['i','em'],['strike','del'],['u','u']]){
        if(flag(key))wrap(tag)
      }
      if(vertical==='superscript')wrap('sup')
      if(vertical==='subscript')wrap('sub')
      if(code)wrap('code')
    }
    for(const child of node.children)inline(child,out,depth+1,fields)
    if(!depth)fields.finish()
  }
  function blocks(parent:Element,root:ParentNode,depth=0){
    if(depth>30)throw Error('表格嵌套层次过多')
    let stack:{id:string,list:HTMLElement,next?:number,quote:number,level:number}[]=[]
    const quotes:HTMLElement[]=[]
    for(const node of parent.children){
      const props=node.localName==='p'?wordChild(node,'pPr'):undefined
      const rawStyle=node.localName==='tbl'?attr(wordChild(wordChild(node,'tblPr'),'tblStyle'),'val'):val(props,'pStyle')
      const matched=/^LinkGoQuote([1-9])(?:-(.+))?$/.exec(rawStyle)
      const base=matched?matched[2]||'':rawStyle
      const continued=/^LinkGoListBody([0-8])(?:-(.+))?$/.exec(base)
      const style=continued?continued[2]||'':base
      const name=styleName(style)
      const quoteDepth=matched?Number(matched[1]):Number(/^(?:(?:intense\s*)?quote|引用|明显引用|强烈引用|引文)$/i.test(name))
      const chain=paragraphStyles(rawStyle)
      const ordered=/^LinkGoOrdered([0-8])(?:-Heading[1-6])?$/.exec(style)
      let info=props&&!continued&&!ordered?listItem(props,chain):undefined
      // Nested items within a quoted continuation belong to that quote.
      // Find the parent before adjusting the top-level quotation stack.
      const nested=ordered?+ordered[1]:info?.index??0
      // A clipped list can start at level 2 and continue at level 5.
      // Only actual ancestors contribute to the rendered indentation.
      let index=0
      while(index<stack.length&&stack[index].level<nested)index++
      const itemLevel=continued?stack.findIndex(row=>row.level===+continued[1]):index-1
      const itemList=stack[itemLevel]
      const owner=itemList?.list.lastElementChild
      let container:ParentNode
      if(owner){
        // A code sample, quotation or table can be a continuation of the
        // previous item, including in a nested list inside an outer quote.
        if(continued)stack.length=itemLevel+1
        container=owner
        for(let n=itemList.quote;n<quoteDepth;n++){
          const last=container.lastElementChild
          if(last?.tagName==='BLOCKQUOTE')container=last
          else{
            const quote=doc.createElement('blockquote')
            container.append(quote)
            container=quote
          }
        }
      }else{
        if(quoteDepth!==quotes.length)stack=[]
        if(quotes.length>quoteDepth)quotes.length=quoteDepth
        while(quotes.length<quoteDepth){
          const quote=doc.createElement('blockquote')
          const parent=quotes.at(-1)??root
          parent.append(quote)
          quotes.push(quote)
        }
        container=quotes.at(-1)??root
      }
      if(node.localName==='oMathPara'||node.localName==='oMath'){
        const p=doc.createElement('p')
        inline(node,p)
        container.append(p)
        stack=[]
      }else if(node.localName==='p'){
        const code=/^LinkGoCode(?:-([\w+#-]{1,40}))?$/.exec(style)
        if(code||/^(?:source\s*code|code(?:\s*block)?|源代码|代码块)$/i.test(name)){
          const pre=doc.createElement('pre')
          if(code?.[1])pre.dataset.lang=code[1]
          inline(node,pre)
          if(!owner)stack=[]
          container.append(pre)
          continue
        }
        const outline=val(props,'outlineLvl')||val(chain.find(node=>wordChild(node,'outlineLvl')),'outlineLvl')
        const level=outline?(/^[0-5]$/.test(outline)?Number(outline)+1:0):/^(?:heading|标题)\s*([1-6])$/i.exec(name)?.[1]
        const p=doc.createElement(level?'h'+level:/^(?:title|标题)$/i.test(name)?'h1':'p')
        inline(node,p)
        if(style==='LinkGoRule'&&!p.childNodes.length){
          if(!owner)stack=[]
          container.append(doc.createElement('hr'))
          continue
        }
        if(continued&&owner){container.append(p);continue}
        const start=ordered&&p.firstChild?.nodeType===3&&/^(-?\d{1,10})\. /.exec(p.firstChild.textContent||'')
        if(ordered&&start){
          info={id:'linkgo',index:+ordered[1],number:+start[1]}
          const prefix=p.firstChild as Text
          prefix.deleteData(0,start[0].length)
        }
        if(info){
          const {id,number}=info
          stack.length=Math.min(stack.length,index+1)
          const row=stack[index]
          if(row?.id!==id||row.level!==nested||row.next!==number||row.list.parentNode!==container){
            const list=doc.createElement(number===undefined?'ul':'ol')
            if(number!==undefined&&number!==1)list.setAttribute('start',String(number))
            container.append(list)
            stack[index]={id,list,quote:quoteDepth,level:nested}
          }
          const item=doc.createElement('li')
          if(/^H[1-6]$/.test(p.tagName))item.append(p)
          else while(p.firstChild)item.append(p.firstChild)
          stack[index].list.append(item)
          if(number!==undefined)stack[index].next=number+1
        }else{stack=[];container.append(p)}
      }else if(node.localName==='tbl'){
        if(!owner)stack=[]
        container.append(wordTable(node,doc,(cell,field)=>blocks(cell,field,depth+1)))
      }else if(['sdt','sdtContent','ins','moveTo','customXml'].includes(node.localName))blocks(node,container,depth+1)
      else if(!['del','moveFrom'].includes(node.localName)&&first(node,'oMath')){
        throw Error('Word 公式所在的位置暂不支持，请将它放在正文段落中')
      }
    }
  }
  blocks(body,template.content)
  // Only import notes actually referenced in the visible body. Editorial
  // comments, deleted annotations and unused media stay outside the draft.
  for(const [key,{target,number}] of notes){
    checkBody(target)
    const note=doc.createElement('div')
    blocks(target,note)
    const p=note.firstElementChild?.tagName==='P'?note.firstElementChild:doc.createElement('p')
    if(!p.parentNode)note.prepend(p)
    p.setAttribute('data-lg-target',key)
    p.prepend('['+number+'] ')
    template.content.append(note)
  }
  // A hidden revision can still declare bookmarks in the source XML.
  // Resolve only the anchors left in the visible, imported document.
  if(bookmarks.size){
    const targets=new Set(Array.from(template.content.querySelectorAll('[data-lg-target]'))
      .filter(el=>!el.closest('code,pre')).map(el=>el.getAttribute('data-lg-target')))
    for(const link of template.content.querySelectorAll('a[href^="#word-bookmark-"]')){
      if(!targets.has(link.getAttribute('href')!.slice(1)))link.replaceWith(...link.childNodes)
    }
  }
  return template
}

export async function inspectDocument(file:File,selection:File[],supplements:Map<string,File>,signal:AbortSignal){
  signal.throwIfAborted()
  const docx=/\.docx$/i.test(file.name)
  if(file.size>(docx?64:8)*1024*1024)throw Error(docx?'Word 文件超过 64 MB':'HTML 文件超过 8 MB')
  const bytes=await file.arrayBuffer()
  signal.throwIfAborted()
  const media:File[]=[]
  let template:HTMLTemplateElement
  try{template=docx?word(new Uint8Array(bytes),media):clipboardTemplate(articleText(new Uint8Array(bytes),true))}
  catch(e){throw Error(docx?(e instanceof Error&&/[\u4e00-\u9fa5]/.test(e.message)?e.message:'无法读取 Word 文档，请选择未加密的 .docx 文件'):'请使用 UTF-8 编码的 HTML 文件')}
  const fragment=template.content
  const title=fragment.querySelector('title')?.textContent?.trim()
  const excerpt=fragment.querySelector('meta[name=description i]')?.getAttribute('content')?.trim()
  fragment.querySelectorAll('base,script,style,template,object,iframe,form,embed,noscript,link,meta,title').forEach(n=>n.remove())
  if(!docx)removeHiddenContent(fragment)
  const folder=relativeName(file).slice(0,-file.name.length)
  // Reserve even missing external files before assigning names to data URLs.
  // An embedded image must never satisfy a different, unresolved picture.
  const {index:entries,selected}=pictureSelection(file,docx?media:selection,supplements)
  const reserved=new Set([...entries.keys(),...supplements.keys()].map(foldPicturePath))
  const embedded=new Map<string,string>()
  const inline: [Element,string,Element|undefined][]=[]
  for(const img of fragment.querySelectorAll('img')){
    signal.throwIfAborted()
    const {local,values}=archivedPicture(img,selected)
    const original=clipboardImageSource(img)
    const src=local||(values.includes(original)?original:values[0])
    if(!src)throw Error('文档含有空图片地址')
    const self=originalPictureLink(img,values)
    for(const field of [...clipboardImageFields,'srcset','data-srcset'])img.removeAttribute(field)
    if(/^data:/i.test(src))inline.push([img,src,self])
    else{
      img.setAttribute('src',src)
      if(local&&self)self.setAttribute('href',src)
      if(!/^https?:\/\//i.test(src)){
        try{reserved.add(foldPicturePath(resolvePath(file,src)))}catch{/* Markdown inspection validates retained paths. */}
      }
    }
  }
  let index=0
  for(const [img,src,self] of inline){
    signal.throwIfAborted()
    let name=embedded.get(src)
    if(!name){
      const {bytes,type,suffix}=embeddedPicture(src)
      do{name='embedded-'+(index++)+'.'+suffix}while(reserved.has(foldPicturePath(folder.normalize('NFC')+name)))
      embedded.set(src,name)
      media.push(new File([bytes],name,{type}))
    }
    img.setAttribute('src',name)
    if(self)self.setAttribute('href',name)
  }
  const source=pastedMarkdown(template,undefined,undefined,true)
  if(!source.trim())throw Error('没有可导入的正文')
  const converted=new File([source],file.name.replace(/\.[^.]+$/,'.md'))
  if(folder){
    for(const item of [converted,...media])Object.defineProperty(item,'webkitRelativePath',{value:folder+item.name})
  }
  const plan=await inspectMarkdown(converted,docx?media:[...selection,...media],supplements,signal)
  if(title&&plan.title===converted.name.slice(0,-3))plan.title=title
  if(excerpt)plan.excerpt=excerpt
  return plan
}
