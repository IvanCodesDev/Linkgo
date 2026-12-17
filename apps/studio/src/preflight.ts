import type {Draft} from './data'
import type {Target} from './tasks'
import {isLocalImage,openFileCache} from './articleFiles'
import {assetMarker,coverMarkdown,distributionMarkdown,renderDraftBody,startsWithCover} from './markdown'
import {hasFormula} from './formulaSyntax'

type Issue={platform?:Target,message:string}
export type Preflight={blocked:Issue[],changes:Issue[],allowed:Target[],pictures:string[]}

export function distributionCover(cover:string|undefined,targets:readonly string[]=[]){
  return targets.length&&targets.every(id=>id==='baijiahao')?undefined:cover
}

// Mirror only limits enforced by our writers. Account-dependent constraints
// are still checked in the destination editor at the time of the write.
const titleRules:Partial<Record<Target,[number,number,'字'|'字符']>>={
  douyin:[1,30,'字'],toutiao:[2,30,'字'],primebot:[1,80,'字'],volcengine:[1,50,'字符'],huawei:[1,60,'字符']
}

export function inspectBody(body:string){
  const template=document.createElement('template')
  template.innerHTML=body
  const doc=template.content
  const images=Array.from(doc.querySelectorAll('img'),img=>({src:img.getAttribute('src')||'',alt:img.alt}))
  const pictures=images.map(image=>image.src)
  const files=doc.querySelectorAll('video,audio,a[download],a[href^="/_linkgo/files/"]').length
  const text=doc.textContent??''
  let missingNotion=0
  if(text.includes('〔Notion 图片未导入')){
    doc.querySelectorAll('pre,code').forEach(node=>node.remove())
    missingNotion=doc.textContent?.match(/〔Notion 图片未导入[：〕]/g)?.length??0
  }
  return {images,pictures,files,count:pictures.length,hasText:!!text.trim(),hasTable:!!doc.querySelector('table'),missingNotion}
}
export type BodyInfo=ReturnType<typeof inspectBody>

// Measure the payload seen by the writer, excluding embedded image bytes.
// The writer checks again once the CDN has assigned the final URLs.
function volcengineLength(article:Draft,render:()=>string){
  if(article.markdown!==undefined&&!article.cover&&!article.markdown.includes('!')&&!article.markdown.includes('<'))return article.markdown.length
  const fragment=document.createElement('template')
  fragment.innerHTML=render()
  const prepend=article.cover&&!startsWithCover(fragment.content,article.cover)
  const marker=assetMarker('0'.repeat(32))
  for(const image of fragment.content.querySelectorAll('img'))image.setAttribute('src',marker)
  return distributionMarkdown(article.markdown,fragment.innerHTML).length+(prepend?coverMarkdown(marker).length:0)
}

function checkDouyinLength(render:()=>string,blocked:Issue[],changes:Issue[]){
  const html=render().trim()
  const fragment=document.createElement('template')
  fragment.innerHTML=html
  const text=fragment.content.textContent||''
  if(text.length<=20000)return
  const size=Array.from(text).length
  if(size<=20000)return
  // Tables, code indentation and formula images can shorten the final text.
  if(fragment.content.querySelector('table,pre')||hasFormula(html)){
    changes.push({platform:'douyin',message:'正文转换前超过 20000 字，转换后将再次检查字数'})
  }else blocked.push({platform:'douyin',message:'正文最多 20000 字，当前 '+size+' 字'})
}

export function inspectArticle(article:Draft,selected:Target[],info=inspectBody(article.body)):Preflight{
  const {pictures,hasText}=info
  const title=article.title.trim()
  const blocked:Issue[]=[],changes:Issue[]=[]
  if(!title)blocked.push({message:'请填写文章标题'})
  if(!hasText&&!pictures.length)blocked.push({message:'请填写文章正文'})
  if(info.missingNotion)blocked.push({message:'有 '+info.missingNotion+' 张 Notion 图片未导入。请补上图片并删除对应占位文字。'})
  if(info.files){
    blocked.push({message:'稿件包含本地音视频或附件，目标平台无法读取。请改为公开链接或移除。'})
  }
  const excerpt=article.excerpt?.trim()||''
  let rendered:string|undefined
  const render=()=>rendered??=renderDraftBody(article)
  for(const platform of selected){
    const rule=titleRules[platform]
    if(title&&rule){
      const [min,max,unit]=rule
      const size=unit==='字'?Array.from(title).length:title.length
      if(size<min||size>max)blocked.push({platform,message:'标题需为 '+min+' 至 '+max+' 个'+unit+'，当前 '+size+' 个'+unit})
    }
    if(platform==='huawei'&&excerpt.length>200)blocked.push({platform,message:'摘要最多 200 个字符，当前 '+excerpt.length+' 个字符'})
    if(platform==='volcengine'){
      const length=volcengineLength(article,render)
      if(length>100000)blocked.push({platform,message:'Markdown 正文最多 100000 个字符，当前 '+length+' 个字符'})
    }
    if(platform==='douyin')checkDouyinLength(render,blocked,changes)
    if(platform==='x'||platform==='douyin'){
      if(!hasText&&pictures.length)blocked.push({platform,message:'长文需要正文文字'})
      if(info.hasTable)changes.push({platform,message:'表格将按行转成文字，列之间用竖线分隔'})
      if(platform==='douyin'&&Array.from(excerpt).length>30)changes.push({platform,message:'摘要仅保留前 30 个字'})
    }
  }
  const allowed=selected.filter(id=>!blocked.some(item=>!item.platform||item.platform===id))
  return {blocked,changes:changes.filter(item=>item.platform&&allowed.includes(item.platform)),allowed,pictures}
}

export function imageProblems(pictures:string[],cover:string|undefined,failed:string[]){
  const missing=new Set(failed)
  const positions=pictures.flatMap((src,index)=>missing.has(src)?[index+1]:[])
  const problems:string[]=[]
  if(positions.length)problems.push('正文第 '+positions.join('、')+' 张图片无法读取')
  if(cover&&missing.has(cover))problems.push('封面图片无法读取')
  return problems
}

type PictureInfo={type:string,bytes?:number,width:number,height:number}
function loadImage(src:string,signal:AbortSignal,measure?:(image:HTMLImageElement)=>void){
  if(!src||signal.aborted)return Promise.resolve(false)
  return new Promise<boolean>(resolve=>{
    const img=new Image()
    const finish=(ok:boolean)=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
      img.onload=null
      img.onerror=null
      if(!ok)img.removeAttribute('src')
      resolve(ok)
    }
    const stop=()=>finish(false)
    const timer=setTimeout(stop,12000)
    img.onload=()=>{
      if(img.naturalWidth>0)measure?.(img)
      finish(img.naturalWidth>0)
    }
    img.onerror=stop
    img.referrerPolicy='no-referrer'
    signal.addEventListener('abort',stop,{once:true})
    img.src=src
  })
}

// Browsers may still display a decoded image after the underlying file has
// been evicted. A later upload needs the original bytes as well as a preview.
function pictureLoader(metadata?:Map<string,PictureInfo>){
  let local:Promise<Cache>|undefined
  return async (src:string,signal:AbortSignal)=>{
    let type='',bytes:number|undefined
    if(isLocalImage(src)){
      try{
        local??=openFileCache()
        const cache=await local
        if(signal.aborted)return false
        const stored=await cache.match(src)
        if(!stored)return false
        type=stored.headers.get('content-type')?.split(';')[0]||''
        bytes=Number(stored.headers.get('content-length'))||undefined
      }catch{return false}
    }else if(metadata){
      const prefix=/^data:(image\/[\w.+-]+);base64,/i.exec(src)
      if(prefix){
        type=prefix[1]
        bytes=Math.floor((src.length-prefix[0].length)*3/4)-(src.endsWith('==')?2:src.endsWith('=')?1:0)
      }
    }
    return loadImage(src,signal,ifLoaded=>{
      metadata?.set(src,{type:type.toLowerCase(),bytes,width:ifLoaded.naturalWidth,height:ifLoaded.naturalHeight})
    })
  }
}

// Match the conversion policies in imageData and each writer. Only use
// dimensions from the decoded image and sizes we actually have locally.
export function inspectPictureChanges(plan:Preflight,cover:string|undefined,metadata:Map<string,PictureInfo>):Preflight{
  const blocked=[...plan.blocked],changes=[...plan.changes]
  const positions=new Map<string,number[]>()
  plan.pictures.forEach((src,index)=>{
    if(!positions.has(src))positions.set(src,[])
    positions.get(src)!.push(index+1)
  })
  for(const platform of plan.allowed){
    const groups=new Map<string,{blocked:boolean,cover:boolean,body:number[]}>()
    for(const [src,{bytes,type,width,height}] of metadata){
      const body=positions.get(src)||[]
      const isCover=platform!=='baijiahao'&&src===cover
      if(!body.length&&!isCover)continue
      function note(message:string,blocked=false,onlyCover=false){
        const group=groups.get(message)??{blocked,cover:false,body:[]}
        group.cover ||= isCover
        if(!onlyCover)group.body.push(...body)
        groups.set(message,group)
      }
      const gif=type==='image/gif'
      if(platform==='douyin'&&width&&height&&Math.min(width,height)<110){
        if(gif)note('为 GIF，短边不足 110 像素，请更换图片以保留动画',true)
        else if(!type)note('短边不足 110 像素，静态图将补白，GIF 需要更换')
        else note('短边不足 110 像素，将补白至 110 像素')
      }
      const coverOnly=platform==='primebot'&&isCover
      const column=platform==='weibo'||platform==='bilibili'
      const limit=column?8:platform==='tencent'||coverOnly?3:['oschina','volcengine','x','douyin'].includes(platform)?5:0
      if(limit&&bytes&&bytes>limit*1024*1024){
        if(!gif)note('超过 '+limit+' MB，将压缩为 JPEG，透明区域会变白',false,coverOnly)
        else if(coverOnly)note('为 GIF，超过 3 MB，请更换封面',true,true)
        else if(platform==='bilibili')note('为 GIF，超过 8 MB，请更换图片以保留动画',true)
      }
    }
    for(const [reason,group] of groups){
      const body=group.body.length?'正文第 '+group.body.sort((a,b)=>a-b).join('、')+' 张图片':''
      const position=[body,group.cover?'封面':''].filter(Boolean).join('和')
      ;(group.blocked?blocked:changes).push({platform,message:position+reason})
    }
  }
  const allowed=plan.allowed.filter(id=>!blocked.some(item=>item.platform===id))
  return {...plan,allowed,blocked,changes:changes.filter(item=>!item.platform||allowed.includes(item.platform))}
}

export async function checkDistributionPictures(plan:Preflight,cover:string|undefined,previewed:boolean,signal:AbortSignal){
  cover=distributionCover(cover,plan.allowed)
  const sources=cover?[...plan.pictures,cover]:plan.pictures
  const metadata=new Map<string,PictureInfo>()
  // An already previewed remote image needs no additional download. Douyin
  // requires the dimensions even for remote images.
  const required=previewed&&!plan.allowed.includes('douyin')
    ?sources.filter(src=>isLocalImage(src)||src.startsWith('data:')):sources
  const failed=await checkPictures(required,signal,pictureLoader(metadata))
  const report=inspectPictureChanges(plan,cover,metadata)
  // A missing cover must not block a body-only destination. If the author
  // also embedded it in the article, the regular missing-image rule applies.
  if(cover&&failed.length===1&&failed[0]===cover&&!plan.pictures.includes(cover)&&report.allowed.includes('baijiahao')){
    for(const platform of report.allowed){
      if(platform!=='baijiahao')report.blocked.push({platform,message:'封面图片无法读取'})
    }
    report.allowed=['baijiahao']
    report.changes=report.changes.filter(change=>change.platform==='baijiahao')
    return {failed:[],report}
  }
  return {failed,report}
}

// Shared by article preview, target selection and the editor shortcut.
export async function checkPictures(sources:string[],signal:AbortSignal,load=pictureLoader()){
  const unique=[...new Set(sources)]
  const failed=new Set<string>()
  let cursor=0
  async function check(){
    while(cursor<unique.length&&!signal.aborted){
      const src=unique[cursor++]
      if(!await load(src,signal))failed.add(src)
    }
  }
  await Promise.all(Array.from({length:Math.min(unique.length,4)},check))
  signal.throwIfAborted()
  return unique.filter(src=>failed.has(src))
}

// Scope successes to one mounted article. A cover change or retry shouldn't
// restart every download, and a failed or cancelled check must never count.
export function createPictureCheck(load?:typeof loadImage){
  const verified=new Map<string,number>()
  return (sources:string[],signal:AbortSignal)=>{
    const active=new Set(sources)
    const now=Date.now()
    for(const [src,expires] of verified){
      if(!active.has(src)||expires<=now)verified.delete(src)
    }
    const probe=load??pictureLoader()
    return checkPictures(sources.filter(src=>!verified.has(src)),signal,async(src,signal)=>{
      const ok=await probe(src,signal)
      if(ok&&!signal.aborted&&!isLocalImage(src))verified.set(src,Date.now()+60_000)
      return ok
    })
  }
}
