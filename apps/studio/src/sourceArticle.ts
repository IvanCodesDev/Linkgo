import {articleSource} from '../../extension/articleSource.js'
import {isArticleCdn} from '../../extension/articleCdn.mjs'
import {storeFile} from './articleFiles'
import {pastedMarkdown,renderMarkdown} from './markdown'
import type {Draft,ArticleSource} from './data'

export type CapturedArticle={title:string,html:string,count:number,source:ArticleSource}
type Localize=(src:string,signal:AbortSignal)=>Promise<string>

export async function fetchSourceImage(address:string,signal:AbortSignal){
  const url=new URL(address)
  if(url.protocol!=='https:'||url.port||url.username||url.password)throw new Error('图片地址无效')
  // Only the two known public CDNs can use the local cross-origin reader.
  // Other authors' hosts must explicitly allow a browser CORS read.
  const timeout=AbortSignal.timeout(22000)
  const options:RequestInit={credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.any?AbortSignal.any([signal,timeout]):timeout}
  const response=isArticleCdn(url)?
    await fetch('/_linkgo/article-image',{...options,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({address})}):
    await fetch(url,options)
  const limit=24*1024*1024
  if(!response.ok||Number(response.headers.get('Content-Length'))>limit)throw new Error('无法获取原图')
  const blob=await response.blob()
  if(!/^image\/(?:jpeg|png|webp|gif|avif)$/.test(blob.type)||!blob.size||blob.size>limit)throw new Error('图片格式或大小不符合要求')
  return blob
}
async function localImage(address:string,signal:AbortSignal){
  const blob=await fetchSourceImage(address,signal)
  const bitmap=await createImageBitmap(blob)
  bitmap.close()
  signal.throwIfAborted()
  return storeFile(new File([blob],'文章配图',{type:blob.type}),true)
}

function checkConversion(before:DocumentFragment,after:DocumentFragment){
  const text=(el:Node)=>el.textContent?.replace(/[\s\u200b\ufeff]+/g,'')??''
  function compare(selector:string,description:string,describe:(el:Element)=>string){
    const expected=Array.from(before.querySelectorAll(selector),describe)
    const actual=Array.from(after.querySelectorAll(selector),describe)
    if(expected.length!==actual.length||expected.some((s,i)=>s!==actual[i])){
      throw new Error(description+'转换不完整，已停止导入')
    }
  }
  compare('h1,h2,h3,h4,h5,h6','标题',el=>el.tagName+text(el))
  compare('pre','代码块',el=>el.textContent?.replace(/\r\n?/g,'\n').replace(/\n$/,'')??'')
  compare('th,td','表格',el=>el.tagName+text(el))
  // GFM may linkify bare URLs or email addresses. Only allow extra links
  // whose destination is explicitly present in the visible text.
  const links=Array.from(before.querySelectorAll('a[href]'))
  let index=0
  for(const link of after.querySelectorAll('a[href]')){
    const href=link.getAttribute('href')!
    const expected=links[index]
    if(expected&&href===expected.getAttribute('href')&&text(link)===text(expected)){index++;continue}
    const label=link.textContent?.trim()
    if(!label||![label,'mailto:'+label,'http://'+label].includes(href))throw new Error('链接目标发生变化，已停止导入')
  }
  if(index!==links.length)throw new Error('链接转换不完整，已停止导入')
  compare('img','图片',el=>el.getAttribute('src')||'')
  function sequence(root:DocumentFragment){
    const copy=root.cloneNode(true) as DocumentFragment
    for(const image of copy.querySelectorAll('img'))image.replaceWith('\ufffc')
    return text(copy)
  }
  if(sequence(before)!==sequence(after))throw new Error('正文或图片位置发生变化，已停止导入')
}

// Download each original once. Keep every occurrence and caption in order.
// The map belongs to one open import, so retry only requests unfinished files.
export async function prepareImport(content:CapturedArticle,id:string,completed:Map<string,string>,
  progress:(label:string)=>void,signal:AbortSignal,save:Localize=localImage):Promise<Draft>{
  const source=articleSource(content?.source?.url)
  if(!source||source.platform!==content.source.platform||!content.title?.trim()||!content.html?.trim()){
    throw new Error('没有读到有效的来源文章，请回到原文重新读取')
  }
  const template=document.createElement('template')
  template.innerHTML=content.html
  const root=template.content
  const pictures=Array.from(root.querySelectorAll('img'))
  if(pictures.length!==content.count||!pictures.length&&!root.textContent?.trim())throw new Error('正文或图片数量不符，请从原文重新读取')
  const originals=pictures.map(img=>img.getAttribute('src')||'')
  const unique=[...new Set(originals)]
  let cursor=0,done=0
  const failed=new Set<string>()
  async function consume(){
    while(cursor<unique.length){
      signal.throwIfAborted()
      const src=unique[cursor++]
      try{
        if(!completed.has(src))completed.set(src,await save(src,signal))
      }catch(error){
        signal.throwIfAborted()
        if(error instanceof DOMException&&error.name==='QuotaExceededError')throw new Error('本地存储空间不足，请清理空间后重试')
        failed.add(src)
      }
      progress('读取原图 '+(++done)+' / '+unique.length)
    }
  }
  if(unique.length)progress('读取原图 0 / '+unique.length)
  await Promise.all(Array.from({length:Math.min(4,unique.length)},consume))
  signal.throwIfAborted()
  if(failed.size){
    const positions=originals.flatMap((src,i)=>failed.has(src)?[i+1]:[])
    throw new Error('正文第 '+positions.join('、')+' 张图片无法存入本机，请检查原图和网络后重试。')
  }
  pictures.forEach((img,i)=>img.setAttribute('src',completed.get(originals[i])!))
  progress('核对正文与排版')
  const markdown=pastedMarkdown(template.innerHTML,source.url)
  const body=renderMarkdown(markdown,new Map())
  const rendered=document.createElement('template')
  rendered.innerHTML=body
  checkConversion(root,rendered.content)
  return {id,title:content.title.trim(),body,markdown,targets:[],source,modified:Date.now()}
}
