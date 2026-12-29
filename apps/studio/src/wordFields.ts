import {wordAttr} from './wordTableImport'

// Read literal links and local bookmark references. Never evaluate a field or
// open the author's path. Unknown switches and incomplete quotes leave the
// displayed result intact as ordinary text.
export function wordFieldLink(code:string,bookmarks:Map<string,string>){
  if(code.length>8192||!/^\s*(?:hyperlink|(?:note|page)?ref)\s/i.test(code))return
  const command=code.trim()
  const token=/\s*(?:"((?:\\.|[^"\\])*)"|([^\s"]+))(?=\s|$)/gy
  const args:string[]=[]
  while(token.lastIndex<command.length){
    const match=token.exec(command)
    if(!match)return
    args.push(match[2]??match[1].replace(/\\(["\\])/g,'$1'))
  }
  if(args[0].toLowerCase()!=='hyperlink'){
    // REF, PAGEREF and NOTEREF have a visible result even without \h.
    const key=bookmarks.get(args[1])
    return key&&args.slice(2).some(arg=>arg.toLowerCase()==='\\h')?'#'+key:undefined
  }
  let address:string|undefined,anchor:string|undefined
  for(let i=1;i<args.length;i++){
    const arg=args[i]
    if(!arg.startsWith('\\')){
      if(address!==undefined)return
      address=arg
      continue
    }
    const flag=arg.toLowerCase()
    if(flag==='\\n'||flag==='\\m')continue
    if(!['\\l','\\t','\\o','\\*'].includes(flag)||++i>=args.length||args[i].startsWith('\\'))return
    if(flag==='\\l'){
      if(anchor!==undefined)return
      anchor=args[i]
    }
  }
  if(!address){
    const key=anchor&&bookmarks.get(anchor)
    return key?'#'+key:undefined
  }
  return wordAddress(address,anchor)
}

// The same validation applies to native text links, field results and
// drawing clicks. No attachment path, executable action or userinfo.
export function wordAddress(address?:string,anchor?:string){
  if(!address||!/^(?:https?:\/\/|mailto:|tel:)\S/i.test(address)||/[\x00-\x1f\\]/.test(address))return
  try{
    const url=new URL(address)
    if(url.username||url.password)return
    if(anchor&&!url.hash)url.hash=anchor
    return url.href
  }catch{return}
}

export function linkableResult(result:DocumentFragment|Element){
  return !result.querySelector('a')&&(!!result.textContent.trim()||!!result.querySelector('img,[data-tex]'))
}

type Field={code:string,invalid?:boolean,separated?:boolean,start?:Comment,href?:string}

// A field instruction and its result can each span several styled runs.
// Match both boundaries within this paragraph. Clone only a complete result
// so an unfinished field cannot absorb a later paragraph or a native link.
export function wordFields(bookmarks:Map<string,string>){
  const stack:Field[]=[]
  function consume(node:Element,out:HTMLElement){
    const field=stack.at(-1)
    if(node.localName==='instrText'){
      if(field&&!field.separated&&!field.invalid){
        field.code+=node.textContent??''
        if(field.code.length>8192)field.invalid=true
      }
      return
    }
    const kind=wordAttr(node,'fldCharType')
    if(kind==='begin'){
      if(field&&!field.separated)field.invalid=true
      if(stack.length>=64)throw Error('Word 域嵌套层次过多')
      stack.push({code:''})
    }else if(field&&kind==='separate'){
      if(field.separated)field.invalid=true
      field.separated=true
      if(field.invalid||out.closest('a,code,pre'))return
      field.href=wordFieldLink(field.code,bookmarks)
      if(field.href){
        field.start=out.ownerDocument.createComment('')
        out.append(field.start)
      }
    }else if(field&&kind==='end'){
      stack.pop()
      const {start,href}=field
      if(!start||!href)return
      try{
        if(field.invalid||start.getRootNode()!==out.getRootNode()||out.closest('a,code,pre'))return
        const range=out.ownerDocument.createRange()
        range.setStartAfter(start)
        range.setEnd(out,out.childNodes.length)
        const result=range.cloneContents()
        if(!linkableResult(result))return
        const link=out.ownerDocument.createElement('a')
        link.setAttribute('href',href)
        link.append(result)
        range.deleteContents()
        range.insertNode(link)
      }finally{start.remove()}
    }
  }
  return {consume,finish(){for(const field of stack)field.start?.remove()}}
}
