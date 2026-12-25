import {unzipSync} from 'fflate'
import {clipboardTemplate,pastedMarkdown,clipboardImageSource} from './markdown'
import {inspectMarkdown,relativeName,resolvePath} from './markdownImport'

function word(data:Uint8Array,media:File[]){
  let count=0,total=0
  const names=new Set<string>()
  const entries=unzipSync(data,{filter:f=>{
    if(++count>3000)throw Error('Word 文档包含过多文件')
    if(!/^word\/(?:document\.xml|numbering\.xml|styles\.xml|_rels\/document\.xml\.rels|media\/[\w.-]+)$/i.test(f.name))return false
    if(names.has(f.name)||(total+=f.originalSize)>96*1024*1024||f.originalSize>24*1024*1024)throw Error('Word 文档内容过大或附件重复')
    names.add(f.name)
    return true
  }})
  function xml(path:string){
    const bytes=entries['word/'+path]
    if(!bytes)return
    const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    if(/<!DOCTYPE|<!ENTITY/i.test(value))throw Error('不支持含外部声明的 Word 文档')
    const doc=new DOMParser().parseFromString(value,'application/xml')
    if(doc.querySelector('parsererror'))throw Error('Word 文档格式损坏')
    return doc
  }
  const all=(node:Document|Element|undefined,key:string)=>Array.from(node?.getElementsByTagNameNS('*',key)??[])
  const first=(node:Document|Element|undefined,key:string)=>all(node,key)[0]
  const attr=(node:Element|undefined,name:string)=>Array.from(node?.attributes??[]).find(a=>a.localName===name)?.value??''
  const val=(node:Element|undefined,key:string)=>attr(first(node,key),'val')
  const body=first(xml('document.xml'),'body')
  if(!body)throw Error('未找到 Word 正文，请使用未加密的 .docx 文件')
  if(first(body,'oMath')||first(body,'object')||first(body,'altChunk'))throw Error('文档包含 Word 原生公式或嵌入对象，请先转为图片或 LaTeX 文本')
  const relations=new Map(all(xml('_rels/document.xml.rels'),'Relationship').map(n=>[attr(n,'Id'),attr(n,'Target')]))
  const styles=new Map(all(xml('styles.xml'),'style').map(n=>[attr(n,'styleId'),val(n,'name')]))
  const numbering=xml('numbering.xml')
  const formats=new Map(all(numbering,'abstractNum').map(n=>[attr(n,'abstractNumId'),all(n,'lvl').map(l=>val(l,'numFmt'))]))
  const lists=new Map(all(numbering,'num').map(n=>[attr(n,'numId'),formats.get(val(n,'abstractNumId'))]))
  const template=document.createElement('template')
  const used=new Set<string>()
  function inline(node:Element,out:HTMLElement,depth=0){
    if(depth>80)throw Error('Word 正文嵌套层次过多')
    const type=node.localName
    if(['del','moveFrom','pPr','rPr','instrText'].includes(type))return
    if(type==='t'){out.append(node.textContent??'');return}
    if(type==='tab'){out.append('\t');return}
    if(type==='br'||type==='cr'){out.append(document.createElement('br'));return}
    if(type==='drawing'||type==='pict'){
      const id=attr(first(node,'blip'),'embed')||attr(first(node,'imagedata'),'id')
      const path=relations.get(id)?.replace(/^\/word\//,'')
      if(!path||!/^media\/[\w.-]+\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(path)||!entries['word/'+path])throw Error('Word 内含外链图片或不支持的图形，请先转成内嵌位图')
      if(!used.has(path)){used.add(path);media.push(new File([new Uint8Array(entries['word/'+path])],path.slice(6)))}
      const img=document.createElement('img')
      img.setAttribute('src',path.slice(6))
      img.alt=attr(first(node,'docPr'),'descr')
      out.append(img)
      return
    }
    if(type==='hyperlink'){
      const href=relations.get(attr(node,'id'))
      if(href&&/^https?:\/\//i.test(href)){const a=document.createElement('a');a.href=href;out.append(a);out=a}
    }
    if(type==='r'){
      const props=first(node,'rPr')
      for(const [key,tag] of [['b','strong'],['i','em'],['strike','del'],['u','u']]){
        if(!first(props,key)||/^(?:none|false|0)$/.test(val(props,key)))continue
        const wrap=document.createElement(tag);out.append(wrap);out=wrap
      }
    }
    for(const child of node.children)inline(child,out,depth+1)
  }
  function blocks(parent:Element,container:ParentNode,depth=0){
    if(depth>30)throw Error('表格嵌套层次过多')
    let stack:{id:string,list:HTMLElement}[]=[]
    for(const node of parent.children){
      if(node.localName==='p'){
        const props=first(node,'pPr'),style=val(props,'pStyle')
        const name=styles.get(style)||style
        const level=/^(?:heading|标题)\s*([1-6])$/i.exec(name)?.[1]||(/^[0-5]$/.test(val(props,'outlineLvl'))?Number(val(props,'outlineLvl'))+1:0)
        const p=document.createElement(level?'h'+level:/^(?:title|标题)$/i.test(name)?'h1':'p')
        inline(node,p)
        const id=val(props,'numId')
        if(id&&id!=='0'){
          const index=Math.min(stack.length,Math.max(0,Number(val(props,'ilvl'))||0))
          stack.length=Math.min(stack.length,index+1)
          if(stack[index]?.id!==id){
            const list=document.createElement(lists.get(id)?.[index]==='bullet'?'ul':'ol')
            const owner=stack[index-1]?.list.lastElementChild??container
            owner.append(list);stack[index]={id,list}
          }
          const item=document.createElement('li');item.append(...p.childNodes);stack[index].list.append(item)
        }else{stack=[];container.append(p)}
      }else if(node.localName==='tbl'){
        stack=[]
        const table=document.createElement('table')
        for(const row of node.children)if(row.localName==='tr'){
          const tr=table.insertRow()
          for(const cell of row.children)if(cell.localName==='tc')blocks(cell,tr.insertCell(),depth+1)
        }
        container.append(table)
      }else if(['sdt','sdtContent','ins','customXml'].includes(node.localName))blocks(node,container,depth+1)
    }
  }
  blocks(body,template.content)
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
  try{template=docx?word(new Uint8Array(bytes),media):clipboardTemplate(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
  catch(e){throw Error(docx?(e instanceof Error&&/[\u4e00-\u9fa5]/.test(e.message)?e.message:'无法读取 Word 文档，请选择未加密的 .docx 文件'):'请使用 UTF-8 编码的 HTML 文件')}
  const fragment=template.content
  const title=fragment.querySelector('title')?.textContent?.trim()
  const excerpt=fragment.querySelector('meta[name=description i]')?.getAttribute('content')?.trim()
  fragment.querySelectorAll('base,script,style,template,object,iframe,form,embed,noscript,link,meta,title').forEach(n=>n.remove())
  const folder=relativeName(file).slice(0,-file.name.length)
  // Reserve even missing external files before assigning names to data URLs.
  // An embedded image must never satisfy a different, unresolved picture.
  const reserved=new Set(selection.map(item=>relativeName(item).normalize('NFC')))
  const embedded=new Map<string,string>()
  const inline: [Element,string][]=[]
  for(const img of fragment.querySelectorAll('img')){
    const src=clipboardImageSource(img)
    if(!src)throw Error('文档含有空图片地址')
    if(/^data:/i.test(src))inline.push([img,src])
    else if(!/^https?:\/\//i.test(src)){
      try{reserved.add(resolvePath(file,src))}catch{/* Markdown inspection validates retained paths. */}
    }
  }
  let index=0
  for(const [img,src] of inline){
    const match=/^data:image\/(png|jpeg|gif|webp|bmp|avif);base64,([\w+/=\s]+)$/i.exec(src)
    if(!match)throw Error('不支持该内嵌图片格式')
    let name=embedded.get(src)
    if(!name){
      const binary=atob(match[2])
      do{name='embedded-'+(index++)+'.'+match[1]}while(reserved.has(folder.normalize('NFC')+name))
      embedded.set(src,name)
      media.push(new File([Uint8Array.from(binary,c=>c.charCodeAt(0))],name))
    }
    for(const attr of [...img.attributes])if(attr.name!=='alt')img.removeAttribute(attr.name)
    img.setAttribute('src',name)
  }
  const source=pastedMarkdown(template)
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
