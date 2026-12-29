import {clipboardPictureTag,markdownImageTags} from './markdownImageTags'
import {clipboardImageFields,linkDestination,markdownParser,responsiveSources} from './markdown'

type Selected=(path:string)=>boolean

function address(value:string){
  // Keep existing percent escapes and the literal query string. A raw
  // parenthesis, bracket or pipe could change the surrounding Markdown.
  return encodeURI(value.replace(/\\/g,'/')).replace(/%25([\da-f]{2})/gi,'%$1')
    .replace(/\(/g,'%28').replace(/\)/g,'%29').replace(/&(?=(?:[a-z]\w{1,31}|#\d{1,7}|#x[\da-f]{1,6});)/gi,'&amp;')
}

// A saved web page can retain its original signed URL and a broken
// thumbnail in addition to the actual archived file. Resolve candidates
// against the same selection as a Markdown picture, never by basename.
export function archivedPicture(image:Element,selected:Selected){
  const values=[...new Set([
    ...clipboardImageFields.map(field=>image.getAttribute(field)?.trim()||''),
    ...responsiveSources(image,true)
  ].filter(value=>value&&!/^(?:false|true|lazy|0|1|null|undefined)$/i.test(value)))]
  for(const value of values){
    const local=literalHash(value,selected)
    if(selected(local))return {local,values}
  }
  return {values}
}

// Only rewrite an image-only link pointing at one of the picture's own
// sources. Some sites use data-url for the article page, not the image.
export function originalPictureLink(image:Element,values:string[]){
  const link=image.closest('a[href]')
  if(!link||link.textContent?.trim()||link.querySelectorAll('img').length!==1)return
  const href=link.getAttribute('href')!.trim()
  if(href===image.getAttribute('data-url')?.trim()&&href!==image.getAttribute('src')?.trim())return
  return values.includes(href)?link:undefined
}

// Convert actual image tags, not HTML examples inside fenced/inline code.
// Use the same image-group and caption parser as a paste. Files resolve
// against the manuscript's directory, never the workbench origin.
function importedTags(source:string,selected:Selected){
  if(!clipboardPictureTag.test(source))return source
  const group=(root:DocumentFragment)=>{
    for(const image of root.querySelectorAll('a[href] img')){
      const {local,values}=archivedPicture(image,selected)
      if(local)originalPictureLink(image,values)?.setAttribute('href',local)
    }
    for(const el of root.querySelectorAll('a[href]')){
      const href=el.getAttribute('href')!
      if(href&&!/^(?:[a-z][\w+.-]*:|[\/#])/i.test(href))el.setAttribute('href',address(href))
    }
  }
  const {source:converted,originals}=markdownImageTags(source,undefined,group)
  if(!originals.size)return source
  return converted.replace(/linkgoasset[a-f0-9]{32}/g,marker=>{
    const image=originals.get(marker)
    if(!image)return marker
    const {local,values}=archivedPicture(image,selected)
    const src=image.getAttribute('src')?.trim()
    const value=local||(src&&values.includes(src)?src:values[0])
    if(!value||/[\u0000-\u001f]/.test(value))throw Error('HTML 图片缺少有效的文件路径，请检查原图。')
    if(/^https?:/i.test(value)){
      const url=new URL(value)
      if(url.username||url.password)throw Error('请移除 HTML 图片地址中的账号信息。')
    }
    return address(value)
  })
}

function literalHash(value:string,selected:Selected){
  if(!value.includes('#')||value.includes('&#')||!/\.(?:jpe?g|jfif|a?png|bmp|webp|gif|avif)$/i.test(value)||
    /^(?:[a-z][\w+.-]*:|[\/#])/i.test(value)||selected(value))return value
  const escaped=value.replaceAll('#','%23')
  return selected(escaped)?escaped:value
}

// Unquoted spaces are not valid Markdown. Only repair a balanced local
// destination if that exact file exists in the selected archive/folder.
// Never guess a basename, consume the next line, or change a remote link.
function spacedPath(source:string,open:number,selected:Selected){
  let depth=1
  const end=Math.min(open+4096,source.length)
  for(let i=open+1;i<end;i++){
    const c=source[i]
    if(c==='\n'||c==='\r')return
    if(c==='\\'&&/[()]/.test(source[i+1])){i++;continue}
    if(c==='(')depth++
    if(c!==')')continue
    if(--depth)continue
    const raw=source.slice(open+1,i)
    const path=raw.trim().replace(/[ \t]+(?:"[^"]*"|'[^']*')$/,'')
    if(!/[ \t]/.test(path)||/[<>"]/.test(path)||!/\.(?:jpe?g|jfif|a?png|bmp|webp|gif|avif)(?:[?#]|$)/i.test(path))return
    const value=literalHash(path.replace(/\\([()])/g,'$1'),selected)
    if(!selected(value))return
    const from=open+1+raw.indexOf(path)
    return {from,to:from+path.length,insert:address(value)}
  }
}

export function importPictureSyntax(source:string,selected:Selected){
  source=importedTags(source,selected)
  if(!source.includes('!['))return source
  // Skip a second full Markdown parse on normal exported articles. An H1
  // and spaces in prose are not evidence of a filename needing repair.
  const hashes=/#[^#\r\n<>]*\.(?:jpe?g|jfif|a?png|bmp|webp|gif|avif)\b/i.test(source)
  if(!hashes&&(!source.includes('](')||!/[ \t][^ \t\r\n]*\.(?:jpe?g|jfif|a?png|bmp|webp|gif|avif)\b/i.test(source)))return source
  const edits:{from:number,to:number,insert:string}[]=[]
  markdownParser.parse(source).iterate({enter(node){
    if(node.name!=='Image'&&node.name!=='Link'&&node.name!=='LinkReference')return
    const dest=linkDestination(node.node)
    if(dest){
      if(!hashes)return
      const raw=source.slice(dest.from,dest.to)
      const value=raw.replace(/^<(.+)>$/,'$1')
      const next=literalHash(value,selected)
      if(next!==value)edits.push({from:dest.from,to:dest.to,insert:raw.replaceAll('#','%23')})
      return
    }
    if(source[node.to]!=='(')return
    const edit=spacedPath(source,node.to,selected)
    if(edit)edits.push(edit)
  }})
  if(!edits.length)return source
  const parts:string[]=[]
  let pos=0
  for(const edit of edits.sort((a,b)=>a.from-b.from)){
    if(edit.from<pos)throw Error('图片路径与其他链接重叠，请检查含空格的文件名。')
    parts.push(source.slice(pos,edit.from),edit.insert)
    pos=edit.to
  }
  return parts.join('')+source.slice(pos)
}
