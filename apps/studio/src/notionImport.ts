import type {CapturedArticle} from './sourceArticle'
import type {Draft} from './data'
import {storeFile} from './articleFiles'
import {isTarget} from './deliveryTargets'
import {removeHiddenContent} from './visibleContent'
import {normalizeClipboardMath} from './clipboardMath'
import {cleanNotionPictureLink,normalizeHtml,readImage} from './notionPaste'
import {ImageBackoff} from '../../extension/imageMetadata.mjs'
import {importImages} from './importImages'
import {pastedMarkdown,renderMarkdown} from './markdown'
import {joinNotionCode} from './notionParagraphs'

export async function prepareNotion(content:CapturedArticle,id:string,completed:Map<string,string>,
  progress:(message:string)=>void,signal:AbortSignal,read=readImage,save=storeFile):Promise<Draft>{
  const {source,html,title,count,cover,excerpt,targets=[]}=content
  if(source.platform!=='notion'||!/^https:\/\/www\.notion\.so\/[a-f0-9]{32}$/.test(source.url)||
    !html||!title.trim()||!Array.isArray(targets)||!targets.every(isTarget))throw Error('Notion 来源或目标平台无效')
  const template=document.createElement('template')
  template.innerHTML=html
  const root=template.content
  for(const node of root.querySelectorAll('base,script,style,iframe,object,embed'))node.remove()
  // Check the transport count before dropping editor chrome, hidden
  // copies and image proxies for editable equations. Retagging a block
  // in normalizeHtml can remove its original data-block-id.
  if(root.querySelectorAll('img').length!==count)throw Error('配图数量不一致，请重新读取页面')
  removeHiddenContent(root)
  normalizeClipboardMath(root)
  const blocks=new WeakMap<HTMLImageElement,string>()
  for(const image of root.querySelectorAll('img')){
    blocks.set(image,image.closest<HTMLElement>('[data-block-id]')?.dataset.blockId||'')
  }
  normalizeHtml(root)
  const images=Array.from(root.querySelectorAll('img'))
  const urls=images.map(img=>img.getAttribute('src')||'')
  const unique=[...new Set(cover?[...urls,cover]:urls)]
  await importImages(unique,signal,async(url,worker)=>{
    if(completed.has(url))return
    const index=urls.indexOf(url)
    const block=blocks.get(images[index])||''
    const label=index<0?'文章封面':'正文第 '+(index+1)+' 张图片'
    let blob:Blob
    try{
      if(!/^(https:\/\/|blob:https:\/\/|data:image\/)/i.test(url))throw Error()
      blob=await read(url,block,'',worker)
    }catch(error){
      worker.throwIfAborted()
      if(error instanceof ImageBackoff)throw new Error(label+'读取受限，请稍后再试')
      const kind=url.startsWith('blob:')?'临时图片':url.startsWith('data:')?'内嵌图片':
        /^https:\/\/[^/]+\/(?:image|signed)\//.test(url)?'Notion 原图':'图片链接'
      throw Error(label+'读取失败，请检查'+kind+'能否在原文打开后重试')
    }
    if(!/^image\/(png|jpeg|gif|webp|avif)$/.test(blob.type)||!blob.size)throw Error(label+'格式不受支持，请更换原图')
    if(blob.size>24*1024*1024)throw Error(label+'超过 24 MB，请压缩后重试')
    try{
      const file=new File([blob],index<0?'Notion 封面':'Notion 配图',{type:blob.type})
      completed.set(url,await save(file,worker))
    }catch{
      worker.throwIfAborted()
      throw Error(label+'未能存入本机，请检查浏览器存储后重试')
    }
  },(done,total)=>progress('读取图片 '+done+' / '+total))
  signal.throwIfAborted()
  images.forEach((img,i)=>{
    cleanNotionPictureLink(img,source.url,urls[i])
    for(const field of Array.from(img.attributes))if(field.name!=='alt')img.removeAttribute(field.name)
    img.setAttribute('src',completed.get(urls[i])!)
  })
  // Use the same text, link and structure check as a direct clipboard paste.
  const markdown=joinNotionCode(pastedMarkdown(template,source.url,undefined,true))
  const body=renderMarkdown(markdown,new Map())
  const preview=document.createElement('template')
  preview.innerHTML=body
  const rendered=Array.from(preview.content.querySelectorAll('img'))
  if(!markdown.trim()||rendered.length!==images.length||rendered.some((img,i)=>img.getAttribute('src')!==completed.get(urls[i])))
    throw Error('Notion 正文或配图转换不完整，已停止分发')
  return {source,title:title.trim(),markdown,body,targets,id,modified:Date.now(),
    ...(cover?{cover:completed.get(cover)}:{}),...(excerpt?.trim()?{excerpt:excerpt.trim()}:{})}
}
