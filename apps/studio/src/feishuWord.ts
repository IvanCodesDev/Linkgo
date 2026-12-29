import {orderedItems} from './orderedLists'
import {wordTables} from './tableSections'
import {Bookmark,BorderStyle,Document,ExternalHyperlink,HeadingLevel,ImageRun,ImportedXmlComponent,InternalHyperlink,Packer,Paragraph,Table,TableCell,TableRow,TextRun,WidthType,type IRunOptions,type ParagraphChild} from 'docx'
import {fetchSourceImage} from './sourceArticle'
import {articleAnchorId} from './articleAnchors'

const headings=[HeadingLevel.HEADING_1,HeadingLevel.HEADING_2,HeadingLevel.HEADING_3,HeadingLevel.HEADING_4,HeadingLevel.HEADING_5,HeadingLevel.HEADING_6]
type Picture={data:Uint8Array,type:'jpg'|'png'|'gif',width:number,height:number}

// Keep code selectable even in importers that drop custom paragraph styles.
// Use the editor's existing highlight.js tokens, never run the lexer twice.
const syntax:Record<string,string>={
  keyword:'724788',literal:'724788','selector-tag':'724788',
  string:'266454',attr:'266454',attribute:'266454',
  title:'2A6093',name:'2A6093',built_in:'2A6093',number:'94562C',comment:'637584'
}
function codeRuns(node:Node,color='253546',italics=false):TextRun[]{
  if(node.nodeType===3){
    const lines=(node.textContent??'').replace(/\r\n?/g,'\n').split('\n')
    return lines.map((line,i)=>new TextRun({
      font:'Consolas',size:20,color,italics,break:i?1:0,text:line.replace(/\t/g,'    ')
    }))
  }
  if(node.nodeName==='BR')return [new TextRun({break:1})]
  if(node.nodeType!==1)return []
  for(const cls of (node as Element).classList){
    if(!cls.startsWith('hljs-'))continue
    const kind=cls.slice(5)
    if(Object.hasOwn(syntax,kind))color=syntax[kind]
    if(kind==='comment')italics=true
  }
  return Array.from(node.childNodes).flatMap(child=>codeRuns(child,color,italics))
}

async function picture(source:string):Promise<Picture>{
  const blob=source.startsWith('data:image/')?await (await fetch(source)).blob():await fetchSourceImage(source,AbortSignal.timeout(22000))
  const bitmap=await createImageBitmap(blob)
  try{
    const {width,height}=bitmap
    if(!width||!height||width*height>48000000)throw Error('图片尺寸不适合文档导入')
    if(['image/jpeg','image/png','image/gif'].includes(blob.type)){
      const type=blob.type==='image/jpeg'?'jpg':blob.type==='image/gif'?'gif':'png'
      return {type,width,height,data:new Uint8Array(await blob.arrayBuffer())}
    }
    const canvas=new OffscreenCanvas(width,height)
    const ctx=canvas.getContext('2d')
    if(!ctx)throw Error('无法转换文档配图')
    ctx.drawImage(bitmap,0,0)
    return {type:'png',width,height,data:new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer())}
  }finally{bitmap.close()}
}

// The web document importers only receive this in-memory file. Never use linked
// images, local blob URLs or a public image host for the private document.
export async function feishuWord(root:DocumentFragment,images:{source:string,marker:string}[],load=picture){
  const grids=wordTables(root)
  const codeStyles=new Set<string>()
  const listStyles=new Set<string>()
  const paragraphStyles=new Map<string,string>()
  const tableStyles=new Set<string>()
  const media=new Map<string,Picture>()
  const bookmarks=new Map<string,string>()
  for(const marker of root.querySelectorAll('span[data-lg-anchor]')){
    const id=marker.getAttribute('data-lg-anchor')!
    if(articleAnchorId.test(id))bookmarks.set('#'+id,'LinkGo_'+(bookmarks.size+1))
  }
  for(const {marker,source} of images)media.set(marker,await load(source))
  function inline(node:Node,style:IRunOptions={}):ParagraphChild[]{
    if(node.nodeType===3)return [new TextRun({...style,text:node.textContent??''})]
    if(node.nodeType!==1)return []
    const el=node as HTMLElement
    const tag=el.tagName
    if(tag==='BR')return [new TextRun({break:1})]
    if(!style.style&&(tag==='INPUT'&&(el as HTMLInputElement).type==='checkbox'||
      tag==='SPAN'&&el.matches('.md-check,.notion-task-marker')&&/^(?:[☐☑]|\[[x ]\])$/.test(el.textContent?.trim()||''))){
      const checked=tag==='INPUT'?(el as HTMLInputElement).checked:/☑|\[x\]/.test(el.textContent||'')
      return [new TextRun({...style,style:'LinkGoCheck',text:checked?'☑':'☐'})]
    }
    if(tag==='IMG'){
      const image=media.get(el.getAttribute('src')||'')
      if(!image)throw Error('文档配图位置丢失')
      const width=Math.min(590,Number(el.getAttribute('width'))||image.width)
      const height=Math.max(1,Math.round(image.height*width/image.width))
      const name=el.getAttribute('alt')||'配图'
      return [new ImageRun({type:image.type,data:image.data,transformation:{width,height},altText:{name,title:name,description:name}})]
    }
    const props={...style}
    if(tag==='STRONG'||tag==='B')props.bold=true
    if(tag==='EM'||tag==='I')props.italics=true
    if(tag==='DEL'||tag==='S')props.strike=true
    if(tag==='U')props.underline={}
    if(tag==='SUB')props.subScript=true
    if(tag==='SUP')props.superScript=true
    if(tag==='CODE'){
      props.style='LinkGoInlineCode'
      props.font='Consolas'
      props.shading={fill:'F1F4F8'}
    }
    const children=Array.from(el.childNodes).flatMap(child=>inline(child,props))
    const link=el.getAttribute('href')||''
    if(tag==='A'&&/^(?:https?:\/\/|mailto:|tel:)/i.test(link))return [new ExternalHyperlink({link,children})]
    if(tag==='A'&&bookmarks.has(link))return [new InternalHyperlink({anchor:bookmarks.get(link)!,children})]
    if(tag==='SPAN'&&el.dataset.lgAnchor){
      const id=bookmarks.get('#'+el.dataset.lgAnchor)
      if(id)return [new Bookmark({id,children})]
    }
    return children
  }
  function blocks(parent:ParentNode,level=0,list?:{number?:number,used?:boolean},quote=0):(Paragraph|Table)[]{
    const out:(Paragraph|Table)[]=[]
    const cell=parent.nodeType===1?(parent as Element).closest('td,th'):null
    const header=cell?.tagName==='TH'
    const align=cell?.getAttribute('align')?.toLowerCase()
    const alignment=align==='left'||align==='right'||align==='center'?align:header?'center':undefined
    const textStyle=header?{bold:true}:undefined
    // Keep quotes visible when the cloud editor drops custom styles. The
    // style name also allows a local DOCX import to restore nested quotes.
    const border=quote?{left:{style:BorderStyle.SINGLE,size:12,space:9,color:'B5CADD'}}:undefined
    function styleFor(base?:string,part=false){
      let id=base
      if(part&&list)id='LinkGoListBody'+Math.min(8,level)+(id?'-'+id:'')
      if(quote)id='LinkGoQuote'+Math.min(quote,9)+(id?'-'+id:'')
      if(id&&id!==base){
        if(base==='LinkGoTable')tableStyles.add(id)
        else paragraphStyles.set(id,base||'Normal')
      }
      return id
    }
    const offset=Math.min(quote,9)*360
    let run:ParagraphChild[]=[]
    function paragraph(children:ParagraphChild[],heading?:typeof headings[number]){
      if(!list){
        out.push(new Paragraph({children,alignment,...(quote?{style:styleFor(heading),border,indent:{left:offset}}:{heading})}))
        return
      }
      const first=!list.used
      list.used=true
      const bullet=first&&list.number===undefined
      const depth=Math.min(8,level)
      if(first&&!bullet)children.unshift(new TextRun(String(list.number)+'. '))
      // Cloud importers may drop custom numbering. Keep the visible
      // number with its text, plus a style for lossless local re-import.
      const style=bullet?undefined:(first?'LinkGoOrdered':'LinkGoListBody')+depth+(heading?'-'+heading:'')
      if(style&&heading)paragraphStyles.set(style,heading)
      else if(style)listStyles.add(style)
      out.push(new Paragraph({children,border,heading:quote||style?undefined:heading,style:styleFor(style??(quote?heading:undefined)),
        outlineLevel:heading?headings.indexOf(heading):undefined,
        ...(bullet?{bullet:{level:depth}}:{indent:{left:offset+360*(depth+1)}})}))
    }
    const flush=()=>{if(run.length)paragraph(run);run=[]}
    for(const node of Array.from(parent.childNodes)){
      if(node.nodeType===3&&!run.length&&!node.textContent?.trim())continue
      const el=node as HTMLElement
      const tag=el.tagName||''
      if(!/^(H[1-6]|P|PRE|BLOCKQUOTE|UL|OL|TABLE|HR|DIV|SECTION|FIGURE|FIGCAPTION|DETAILS|SUMMARY)$/.test(tag)){
        run.push(...inline(node,textStyle))
        continue
      }
      flush()
      if(list&&!list.used&&/^(TABLE|UL|OL|PRE|HR|BLOCKQUOTE)$/.test(tag))paragraph([])
      if(tag==='TABLE'){
        let inHeader=true
        const rows=grids.get(el as HTMLTableElement)!.rows.map(({cells,header})=>{
          inHeader=inHeader&&header
          return new TableRow({tableHeader:inHeader||undefined,children:cells.map(({cell,height})=>{
            const content=blocks(cell)
            return new TableCell({children:content.length?content:[new Paragraph('')],columnSpan:cell.colSpan,rowSpan:height})
          })})
        })
        const style=quote||list?styleFor('LinkGoTable',true):undefined
        if(rows.length)out.push(new Table({rows,style,width:{size:100,type:WidthType.PERCENTAGE}}))
      }else if(tag==='UL'||tag==='OL'){
        const items=tag==='OL'?orderedItems(el as HTMLOListElement):
          Array.from(el.querySelectorAll(':scope > li'),item=>({item,number:undefined}))
        for(const {item,number} of items)out.push(...blocks(item,level+(list?1:0),{number},quote))
      }else if(tag==='PRE'){
        // Keep a named style as a round-trip hint. The explicit font,
        // shading and colors also work in importers that discard styles.
        const language=el.querySelector('code')?.className.match(/(?:^|\s)language-([\w+#-]{1,40})(?:\s|$)/)?.[1]
        const style='LinkGoCode'+(language?'-'+language:'')
        codeStyles.add(style)
        out.push(new Paragraph({style:styleFor(style,true),border,children:codeRuns(el),shading:{fill:'F5F7FA'},
          spacing:{before:100,after:100,line:288},indent:{left:offset+180+(list?360*(level+1):0),right:180}}))
      }else if(tag==='HR'){
        listStyles.add('LinkGoRule')
        out.push(new Paragraph({style:styleFor('LinkGoRule',true),thematicBreak:true}))
      }else if(['DIV','SECTION','BLOCKQUOTE','FIGURE','DETAILS'].includes(tag)){
        out.push(...blocks(el,level,list,quote+Number(tag==='BLOCKQUOTE')))
      }
      else paragraph(inline(el,textStyle),headings[Number(tag[1])-1])
    }
    flush()
    return out
  }
  const children=blocks(root)
  if(!children.length)throw Error('导入文档正文为空')
  const styles={
    importedStyles:Array.from(tableStyles,id=>{
      const style=new ImportedXmlComponent('w:style',{'w:type':'table','w:styleId':id})
      style.push(new ImportedXmlComponent('w:name',{'w:val':id}))
      return style
    }),
    paragraphStyles:[
      ...Array.from(codeStyles,id=>({id,name:id,basedOn:'Normal',next:'Normal',run:{font:'Consolas',size:20}})),
      ...Array.from(listStyles,id=>({id,name:id,basedOn:'Normal',next:'Normal'})),
      ...Array.from(paragraphStyles,([id,basedOn])=>({id,name:id,basedOn,next:'Normal'}))
    ],
    characterStyles:[
      {id:'LinkGoInlineCode',name:'LinkGoInlineCode',run:{font:'Consolas'}},
      {id:'LinkGoCheck',name:'LinkGoCheck',run:{font:'Segoe UI Symbol'}}
    ]
  }
  const file=await Packer.toBase64String(new Document({styles,sections:[{children}]}))
  if(file.length>48*1024*1024)throw Error('导入图文过大，请压缩配图后重试')
  return file
}
