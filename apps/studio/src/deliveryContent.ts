import type {Draft} from './data'
import type {Target} from './tasks'
import {postImageLink} from '../../extension/draftLinks.mjs'
import {deliveryFormat,usesNativeCover,usesPipeTables} from './deliveryFormats'
import {unwrapLocalPictures,unwrapMarkedPictures} from './deliveryPictureLinks'
import {missingImageMarkers} from './preflight'
import {ctoMarkdown} from './ctoTables'
import {tableGeometry} from './tableSections'
import {unwrapNotionCells} from './clipboardTables'
import {assetMarker,checkConvertedMarkdown,compactDeliveryTables,coverMarkdown,distributionMarkdown,renderedMathMarkdown,sourcePictures,startsWithCover} from './markdown'

type Options={verifyOnly?:boolean,digestOnly?:boolean,compactTables?:boolean,zhihuCover?:boolean}

// Shared by read-only preflight and the actual writer. Work only on a detached
// copy. Keep the original addresses in memory and outside the review text.
export function prepareContent(article:Draft,platform:Target,preparedBody:string,options:Options={}){
  const {verifyOnly,digestOnly}=options
  const {formulaTarget,renderMath,mathMarkdown,textPost}=deliveryFormat(article,platform)
  const fragment=document.createElement('template')
  fragment.innerHTML=preparedBody
  if(!verifyOnly){
    if(platform==='modelscope'){
      if(fragment.content.querySelector('pre img'))throw Error('魔搭代码块中包含图片，请将图片移到代码块外')
      for(const table of fragment.content.querySelectorAll('table'))tableGeometry(table,'魔搭')
    }
    const {missingNotion,missingClipboard}=missingImageMarkers(fragment.content)
    const gaps=missingNotion+missingClipboard
    if(gaps)throw new Error('本次稿件有 '+gaps+' 处图片缺失，请返回文章补齐原图并删除占位文字，再创建分发任务。')
  }
  if(platform==='wechat'){
    for(const el of fragment.content.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')){
      el.style.cssText='display:block;font-weight:600;line-height:1.45;margin:1.4em 0 .6em;font-size:'+['1.65em','1.4em','1.2em','1.12em','1.06em','1em'][Number(el.tagName.slice(1))-1]
    }
    for(const el of fragment.content.querySelectorAll<HTMLElement>('p'))el.style.cssText='margin:0 0 1em;line-height:1.8'
  }
  const originals=unwrapLocalPictures(fragment.content)
  if(!verifyOnly && fragment.content.querySelector('video,audio,a[download],a[href^="/_linkgo/files/"]'))throw new Error('当前平台暂不支持此稿件中的本地音视频或附件')
  const markers=new Map<string,string>()
  function marker(src:string){
    if(!src)throw new Error('正文含空图片地址')
    if(!markers.has(src))markers.set(src,assetMarker())
    return markers.get(src)!
  }
  const protectDisplays=formulaTarget==='markdown'&&!!fragment.content.querySelector('img.math-display[width]')
  const formulas=new Set<string>()
  const positions=new Map<string,number[]>()
  let pictureIndex=0
  for(const image of fragment.content.querySelectorAll('img')){
    const src=image.getAttribute('src')||''
    if((renderMath||protectDisplays) && image.matches('.math-inline[width],.math-display[width]'))formulas.add(src)
    else{
      if(!positions.has(src))positions.set(src,[])
      positions.get(src)!.push(++pictureIndex)
    }
    image.setAttribute('src',marker(src))
  }
  const cover=platform!=='baijiahao'&&article.cover?marker(article.cover):undefined
  let markdown=digestOnly||platform==='notion'?'':mathMarkdown||protectDisplays?renderedMathMarkdown(article.markdown,fragment.innerHTML):
    renderMath?'':distributionMarkdown(article.markdown,fragment)
  markdown=unwrapMarkedPictures(markdown,originals)
  const nativeCover=usesNativeCover(platform,options.zhihuCover)
  let coverFirst=false
  if(cover&&!digestOnly){
    coverFirst=startsWithCover(fragment.content,cover)
    if(!nativeCover && !coverFirst){
      const paragraph=document.createElement('p'), image=document.createElement('img')
      image.alt='文章封面'
      image.setAttribute('src',cover)
      paragraph.append(image)
      fragment.content.prepend(paragraph)
      markdown=coverMarkdown(cover)+markdown
    }
  }
  let expected=fragment.content
  let convertedTables=false
  if(platform==='51cto'&&/<(?:table[\s>]|br[ \t]*\/?>)/i.test(markdown)&&expected.querySelector('table')){
    expected=expected.cloneNode(true) as DocumentFragment
    markdown=ctoMarkdown(markdown,expected)
  }else if(usesPipeTables(platform)&&(!verifyOnly||options.compactTables)){
    const compact=compactDeliveryTables(markdown)
    convertedTables=compact!==markdown
    markdown=compact
  }
  if(platform!=='notion'&&!digestOnly&&(!renderMath||mathMarkdown)&&markdown!==article.markdown)
    checkConvertedMarkdown(expected,markdown,!verifyOnly)
  // CSDN also stores a rendered HTML companion alongside markdowncontent.
  if(platform==='csdn'&&!verifyOnly)unwrapNotionCells(fragment.content)
  // Carry syntax ranges, not a naive search for the nearest "![". Images
  // can have titles, be linked, appear in an HTML table or repeat in code.
  const postPictures=textPost&&!verifyOnly&&markers.size?sourcePictures(markdown).pictures.map(({from,to,html,wrapper,linkEnd})=>
    ({from,to,...(linkEnd?{linkEnd}:{}),...(html?{html:true}:{}),...(wrapper?{wrapper:{...wrapper,href:postImageLink(wrapper.href)}}:{})})):undefined
  const publicLinks=postPictures?Array.from(fragment.content.querySelectorAll('a[href] img'),img=>
    img.closest('a')?.getAttribute('href')||'').filter(href=>postImageLink(href)):undefined
  return {fragment,markers,positions,formulas,cover,nativeCover,coverFirst,markdown,convertedTables,postPictures,publicLinks}
}
