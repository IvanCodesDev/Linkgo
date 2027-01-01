import {techSites} from '../../extension/techSites.mjs'
import {pictureAnimation,imageType} from '../../extension/imageMetadata.mjs'
import type {Compatibility} from './deliveryCompatibility'
import {articleExcerpt} from './articleExcerpt'
import {articleLines} from './articleLines'
import {forTarget} from './variants'
import type {Draft} from './data'
import type {Target} from './tasks'
import {canRestoreImage,checkedLocalImage,filePath,isLocalImage,openFileCache} from './articleFiles'
import {assetMarker,compactDeliveryTables,coverMarkdown,distributionMarkdown,renderDraftBody,startsWithCover} from './markdown'
import {unwrapLocalPictures,unwrapMarkedPictures} from './deliveryPictureLinks'
import {hasFormula} from './formulaSyntax'

type Issue={platform?:Target,message:string,provisional?:true}
export type Preflight={compatibility?:Compatibility,blocked:Issue[],changes:Issue[],allowed:Target[],pictures:string[],missingPictures?:boolean,covers?:Partial<Record<Target,string>>,restoreImages?:string[],remoteIssue?:string,failedRemote?:string[],imageHosts?:string[]}

export function distributionCover(cover:string|undefined,targets:readonly string[]=[]){
  return targets.length&&targets.every(id=>id==='baijiahao')?undefined:cover
}

// Mirror only limits enforced by our writers. Account-dependent constraints
// are still checked in the destination editor at the time of the write.
const titleRules:Partial<Record<Target,[number,number,'字'|'字符']>>={
  modelscope:[1,techSites.modelscope.titleMax,'字符'],aistudio:[1,techSites.aistudio.titleMax,'字符'],
  dingtalk:[1,150,'字符'],tencentdocs:[1,150,'字符'],reddit:[1,300,'字符'],stackoverflow:[15,150,'字符'],
  notion:[1,2000,'字符'],douyin:[1,30,'字'],toutiao:[2,30,'字'],primebot:[1,80,'字'],volcengine:[1,50,'字符'],huawei:[1,60,'字符'],huaweidev:[1,120,'字符']
}

export function titleMeasure(platform:Target,title:string,personal=false){
  const rule=platform==='feishu'&&personal?[1,160,'字符'] as const:titleRules[platform]
  if(!rule)return
  const [min,max,unit]=rule
  const text=title.trim()
  const size=unit==='字'?Array.from(text).length:text.length
  return {min,max,unit,size,invalid:size<min||size>max}
}

// Shared by the preview and the final handoff. The latter may be resuming
// an old saved snapshot, so this must not alter the nodes sent to the writer.
export function missingImageMarkers(doc:DocumentFragment,text=doc.textContent??''){
  if(!text.includes('图片未导入'))return {missingNotion:0,missingClipboard:0}
  // A marker can span bold or link runs, but never a paragraph boundary,
  // an image or an intervening code sample. Avoid cloning the entire article.
  let missingNotion=0,missingClipboard=0
  for(const line of articleLines(doc,true)){
    missingNotion+=line.match(/〔Notion 图片未导入[：〕]/g)?.length??0
    missingClipboard+=line.match(/〔图片未导入[：〕]/g)?.length??0
  }
  return {missingNotion,missingClipboard}
}

// Some imported paragraphs contain only caret placeholders or direction
// marks. Ignore those for presence checks without changing any stored text.
export const visibleText=(value:string)=>/[^\s\p{Default_Ignorable_Code_Point}]/u.test(value)

export function inspectBody(body:string){
  const template=document.createElement('template')
  template.innerHTML=body
  const doc=template.content
  const images=Array.from(doc.querySelectorAll('img'),img=>({src:img.getAttribute('src')||'',alt:img.alt}))
  const pictures=images.map(image=>image.src)
  unwrapLocalPictures(doc)
  const files=doc.querySelectorAll('video,audio,a[download],a[href^="/_linkgo/files/"]').length
  const text=doc.textContent??''
  return {images,pictures,files,count:pictures.length,hasText:visibleText(text),hasTable:!!doc.querySelector('table'),...missingImageMarkers(doc,text)}
}
export type BodyInfo=ReturnType<typeof inspectBody>

// Measure the payload seen by the writer, excluding embedded image bytes.
// The writer checks again once the CDN has assigned the final URLs.
function volcengineLength(article:Draft,render:()=>string){
  if(article.markdown!==undefined&&!article.cover&&!article.markdown.includes('!')&&!article.markdown.includes('<'))return article.markdown.length
  const fragment=document.createElement('template')
  fragment.innerHTML=render()
  const originals=unwrapLocalPictures(fragment.content)
  const prepend=article.cover&&!startsWithCover(fragment.content,article.cover)
  const marker=assetMarker('0'.repeat(32))
  for(const image of fragment.content.querySelectorAll('img'))image.setAttribute('src',marker)
  return compactDeliveryTables(unwrapMarkedPictures(distributionMarkdown(article.markdown,fragment),originals)).length+(prepend?coverMarkdown(marker).length:0)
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

export function inspectArticle(article:Draft,selected:Target[],info?:BodyInfo,rendered?:string):Preflight{
  // Markdown is authoritative for delivery. A restored draft may still
  // have an older HTML preview with different images or missing markers.
  const render=()=>rendered??=renderDraftBody(article)
  info??=inspectBody(render())
  const {pictures,hasText}=info
  const hasTitle=visibleText(article.title)
  const blocked:Issue[]=[],changes:Issue[]=[]
  if(!hasTitle)blocked.push({message:'请填写文章标题'})
  if(!hasText&&!pictures.length)blocked.push({message:'请填写文章正文'})
  if(info.missingNotion)blocked.push({message:'有 '+info.missingNotion+' 张 Notion 图片未导入。请回到编辑器，在「管理文件」中补选原图。'})
  if(info.missingClipboard)blocked.push({message:'有 '+info.missingClipboard+' 处粘贴的图片未导入。请回到编辑器，在「管理文件」中补选原图。'})
  if(info.files){
    const message='稿件包含本地音视频或附件，目标平台无法读取。请改为公开链接或移除。'
    if(!selected.includes('obsidian'))blocked.push({message})
    else for(const platform of selected)if(platform!=='obsidian')blocked.push({platform,message})
  }
  for(const platform of selected){
    const outgoing=forTarget(article,platform)
    const title=outgoing.title.trim()
    if(!visibleText(title)&&hasTitle)blocked.push({platform,message:'请填写平台标题或使用原文标题'})
    const personal=platform==='feishu'&&outgoing.destinations?.feishu?.id==='personal-drive'
    const rule=titleMeasure(platform,title,personal)
    if(personal&&/[\x00-\x1f\\/:*?"<>|]/.test(title))
      blocked.push({platform,message:'飞书个人云盘使用标题作为文件名，请移除换行或以下符号　\\ / : * ? " < > |'})
    if(title&&rule?.invalid){
      const {min,max,unit,size}=rule
      blocked.push({platform,message:'标题需为 '+min+' 至 '+max+' 个'+unit+'，当前 '+size+' 个'+unit})
    }
    const {value:excerpt,truncated}=articleExcerpt(platform,outgoing.excerpt)
    if(truncated)changes.push({platform,message:excerpt?'简介将保留前 '+Array.from(excerpt).length+' 个字':'首个字符超过平台限制，将不发送简介'})
    if(platform==='tencentdocs'||platform==='dingtalk'){
      const filename=outgoing.title.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/\s+/g,' ').replace(/[. ]+$/,'')
      if(!filename)blocked.push({platform,message:'请填写有效的文档标题'})
      else if(filename!==outgoing.title.trim())changes.push({platform,message:'将使用文件名「'+filename+'」导入'})
      changes.push({platform,message:'将图文作为 Word 文档导入个人目录，请打开文档核对排版和配图'})
    }
    if(platform==='reddit'||platform==='stackoverflow'){
      if(!hasText)blocked.push({platform,message:'请填写正文文字'})
      if(hasText){
        const fragment=document.createElement('template')
        fragment.innerHTML=render()
        const text=(fragment.content.textContent||'').trim().replace(/\s+/g,' ')
        if(platform==='reddit'&&text.length>40000)blocked.push({platform,message:'帖子正文最多 40000 个字符'})
        if(platform==='stackoverflow'){
          // Image links are substituted later. Only block when the final
          // Markdown length is known, so media don't exclude a valid post.
          if(!pictures.length&&!outgoing.cover){
            try{
              const size=compactDeliveryTables(distributionMarkdown(outgoing.markdown,fragment)).trim().length
              if(size<220||size>30000)blocked.push({platform,message:'提问正文需为 220 至 30000 个字符，当前 '+size+' 个字符'})
            }catch{
              blocked.push({platform,message:'无法完整转换提问正文，请检查代码、公式或表格'})
            }
          }else if(text.length<220)changes.push({platform,provisional:true,message:'提问正文至少需要 220 个字符，请补充复现步骤、预期和实际结果'})
        }
        if(hasFormula(render()))changes.push({platform,provisional:true,message:'公式保留为 LaTeX 源码，请在草稿中核对显示效果'})
      }
      changes.push({platform,message:platform==='reddit'?'需选择社区或个人资料，只存帖子草稿，发布前请核对版规':'仅保存提问草稿，请使用本人撰写的英文编程问题，勿提交 AI 生成内容'})
      if(pictures.length||outgoing.cover)changes.push({platform,provisional:true,message:'普通 HTTPS 配图保留为链接，本地或带参数的图片用图号标出，请在草稿中补图。不会上传到公共图床'})
    }
    if(platform==='notion'){
      const fragment=document.createElement('template')
      fragment.innerHTML=render()
      if(fragment.content.querySelector('h4,h5,h6'))changes.push({platform,message:'四至六级标题将保留为加粗段落'})
      if(fragment.content.querySelector('table img'))changes.push({platform,message:'表格中的图片将移至表格下方，原单元格保留图号'})
    }
    if(platform==='volcengine'){
      try{
        const length=volcengineLength(outgoing,render)
        // A protected display equation becomes an image. Its final marked
        // size is known only after the formula pass.
        if(length>100000&&!hasFormula(render(),true))blocked.push({platform,message:'Markdown 正文最多 100000 个字符，当前 '+length+' 个字符'})
      }catch{
        blocked.push({platform,message:'无法完整转换为 Markdown，请检查原稿中的公式和排版'})
      }
    }
    if(platform==='douyin')checkDouyinLength(render,blocked,changes)
    if(platform==='x'||platform==='douyin'){
      if(!hasText&&pictures.length)blocked.push({platform,message:'长文需要正文文字'})
      if(info.hasTable)changes.push({platform,message:'表格将按行转成文字，列之间用竖线分隔'})
    }
  }
  const allowed=selected.filter(id=>!blocked.some(item=>!item.platform||item.platform===id))
  const covers=article.variants?plannedCovers(article,allowed):undefined
  return {blocked,changes:changes.filter(item=>item.platform&&allowed.includes(item.platform)),allowed,pictures,...(info.missingClipboard||info.missingNotion?{missingPictures:true}:{}),...(covers?{covers}:{})}
}

export function plannedCovers(article:Draft,allowed:Target[]){
  return Object.fromEntries(allowed.map(id=>[id,id==='baijiahao'?'':forTarget(article,id).cover||'']))
}

// Keep the inspection result in memory. Never put signed image URLs in the route.
export function pictureResults(pictures:string[],failed:string[]){
  const broken=new Set(failed)
  return new Map(pictures.map(src=>[src,!broken.has(src)]))
}

export function imageProblems(pictures:string[],cover:string|undefined,failed:string[]){
  const missing=new Set(failed)
  const positions=pictures.flatMap((src,index)=>missing.has(src)?[index+1]:[])
  const problems:string[]=[]
  if(positions.length)problems.push('正文第 '+positions.join('、')+' 张图片无法读取')
  if(cover&&missing.has(cover))problems.push('封面图片无法读取')
  return problems
}

type PictureInfo={type:string,bytes?:number,width:number,height:number,animated?:boolean}
const animationContainer=/^image\/(?:webp|a?png|avif)$/i
const limitsMB:Partial<Record<Target,number>>={
  cnblogs:techSites.cnblogs.imageMB,modelscope:techSites.modelscope.imageMB,aistudio:techSites.aistudio.imageMB,
  tencent:3,googledev:4,microsoft:4,oschina:5,volcengine:5,huaweidev:5,x:5,douyin:5,sohu:5,notion:5,
  weibo:8,bilibili:8,yuque:8
}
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
function pictureLoader(metadata?:Map<string,PictureInfo>,files?:ReadonlyMap<string,Blob>,measureRemote=false){
  let local:ReturnType<typeof openFileCache>|undefined
  // A full URL, a relative path and several crop fragments can refer to
  // one cached file. Keep just its metadata for this scan. Each distinct
  // view still needs its own decode and dimensions.
  const originals=new Map<string,ReturnType<typeof inspectOriginal>>()
  async function inspectOriginal(path:string,signal:AbortSignal){
    const cache=await (local??=openFileCache())
    signal.throwIfAborted()
    const stored=await cache.match(path)
    if(!stored?.ok)return
    const blob=await checkedLocalImage(stored,path,signal)
    const head=metadata?new Uint8Array(await blob.slice(0,256).arrayBuffer()):undefined
    const type=imageType(blob.type,head)
    const animated=!!head&&animationContainer.test(type)&&await pictureAnimation(blob,head)
    return {type,bytes:blob.size,animated}
  }
  return async (src:string,signal:AbortSignal)=>{
    let type='',bytes:number|undefined,animated=false
    const file=files?.get(src)
    if(file){
      // The upload reader already decoded this Blob. Use the same revision
      // for format checks, even if the external link is now unavailable.
      const info={type:file.type,bytes:file.size,width:0,height:0,
        animated:animationContainer.test(file.type)&&await pictureAnimation(file,new Uint8Array(await file.slice(0,256).arrayBuffer()))}
      metadata?.set(src,info)
      if(!measureRemote)return true
      const url=URL.createObjectURL(file)
      try{
        return await loadImage(url,signal,img=>{info.width=img.naturalWidth;info.height=img.naturalHeight})
      }finally{URL.revokeObjectURL(url)}
    }
    if(isLocalImage(src)){
      try{
        const path=filePath(src)??src
        let pending=originals.get(path)
        if(!pending)originals.set(path,pending=inspectOriginal(path,signal))
        const info=await pending
        if(!info)return false
        type=info.type
        bytes=info.bytes
        animated=info.animated
      }catch{return false}
    }else if(metadata){
      const prefix=/^data:(image\/[\w.+-]+)(?:;[^,]{1,512})?;base64,/i.exec(src)
      if(prefix){
        type=imageType(prefix[1])
        // The data URL decoder ignores ASCII whitespace. Count and sample
        // the same payload, including images wrapped across several lines.
        const raw=src.slice(prefix[0].length)
        const payload=/[\t\n\f\r ]/.test(raw)?raw.replace(/[\t\n\f\r ]/g,''):raw
        try{
          const head=(length:number)=>Uint8Array.from(atob(payload.slice(0,Math.ceil(length/3)*4)),char=>char.charCodeAt(0))
          const sample=head(256)
          type=imageType(type,sample)
          if(animationContainer.test(type))animated=await pictureAnimation(payload,sample)
        }catch{/* The decoder below reports invalid image data. */}
        bytes=Math.floor(payload.length*3/4)-(payload.endsWith('==')?2:payload.endsWith('=')?1:0)
      }
    }
    return loadImage(src,signal,ifLoaded=>{
      metadata?.set(src,{type:type.toLowerCase(),bytes,animated,width:ifLoaded.naturalWidth,height:ifLoaded.naturalHeight})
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
    for(const [src,{bytes,type,width,height,animated}] of metadata){
      const body=positions.get(src)||[]
      const isCover=platform!=='baijiahao'&&src===(plan.covers?.[platform]??cover)
      if(!body.length&&!isCover)continue
      function note(message:string,blocked=false,onlyCover=false){
        const group=groups.get(message)??{blocked,cover:false,body:[]}
        group.cover ||= isCover
        if(!onlyCover)group.body.push(...body)
        groups.set(message,group)
      }
      const coverOnly=platform==='primebot'&&isCover
      const limit=coverOnly?3:limitsMB[platform]
      const tooLarge=!!(limit&&bytes&&(bytes>limit*1024*1024||platform==='huaweidev'&&bytes===limit*1024*1024))
      const pad=platform==='douyin'&&width&&height&&Math.min(width,height)<110
      const convertFile=(platform==='infoq'||platform==='xiaohongshu')&&/^image\/(?:avif|bmp|x-ms-bmp)$/i.test(type)
      const portable=limit||platform==='primebot'||platform==='baijiahao'||convertFile
      if(animated&&portable&&(tooLarge||pad||!/^image\/png$/i.test(type))){
        note('转换后会丢失动画，请换用 GIF 或静态图片',true)
        continue
      }
      if(convertFile)note('将转换为 PNG 后上传')
      const gif=type==='image/gif'
      if(platform==='aistudio'&&isCover&&gif)note('为 GIF，飞桨封面只支持 JPG 或 PNG',true,true)
      if(platform==='huaweidev'&&gif){
        if(isCover)note('为 GIF，华为开发者社区封面只支持 JPG 或 PNG',true,true)
        if(body.length&&bytes&&bytes>=5*1024*1024)note('为 GIF，请更换为小于 5 MB 的图片以保留动画',true)
      }
      if(pad){
        if(gif)note('为 GIF，短边不足 110 像素，请更换图片以保留动画',true)
        else if(!type)note('短边不足 110 像素，静态图将补白，GIF 需要更换')
        else note('短边不足 110 像素，将补白至 110 像素')
      }
      if(tooLarge){
        if(!gif)note('超过 '+limit+' MB，将压缩为 JPEG，透明区域会变白',false,coverOnly)
        else if(coverOnly)note('为 GIF，超过 3 MB，请更换封面',true,true)
        else if(Object.hasOwn(techSites,platform)){
          // A rejected AI Studio cover already has a more specific warning.
          if(platform!=='aistudio'||!isCover||body.length)note('为 GIF，超过 '+limit+' MB，请更换图片以保留动画',true)
        }
        else if(platform==='notion')note('为 GIF，超过 5 MB，请更换图片以保留动画',true)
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

type PictureProgress=(done:number,total:number)=>void
export async function checkDistributionPictures(plan:Preflight,cover:string|undefined,previewed:boolean,signal:AbortSignal,progress?:PictureProgress,files?:ReadonlyMap<string,Blob>){
  cover=distributionCover(cover,plan.allowed)
  const covers=plan.covers?plan.allowed.flatMap(id=>plan.covers?.[id]||[]):cover?[cover]:[]
  const sources=[...plan.pictures,...covers]
  const metadata=new Map<string,PictureInfo>()
  // An already previewed remote image needs no additional download. Douyin
  // requires the dimensions even for remote images.
  const measureRemote=plan.allowed.includes('douyin')
  const required=previewed&&!measureRemote
    ?sources.filter(src=>files?.has(src)||isLocalImage(src)||/^data:/i.test(src)):sources
  const failed=await checkPictures(required,signal,pictureLoader(metadata,files,measureRemote),progress)
  const report=inspectPictureChanges(plan,cover,metadata)
  // Cover failures can be scoped to one target below. Keep the exact local
  // originals available to the review even when body-only targets can send.
  const originals=[...new Set(failed.map(src=>filePath(src)??src).filter(canRestoreImage))]
  if(originals.length)report.restoreImages=originals
  else delete report.restoreImages
  if(plan.covers){
    const missing=new Set(failed)
    const bodyFailed=failed.filter(src=>plan.pictures.includes(src))
    for(const platform of report.allowed){
      if(missing.has(plan.covers[platform]??''))report.blocked.push({platform,message:'封面图片无法读取，请在平台设置中更换'})
    }
    report.allowed=report.allowed.filter(id=>!report.blocked.some(issue=>issue.platform===id))
    report.changes=report.changes.filter(issue=>!issue.platform||report.allowed.includes(issue.platform))
    return {failed:bodyFailed,report}
  }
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
export async function checkPictures(sources:string[],signal:AbortSignal,load=pictureLoader(),progress?:PictureProgress){
  const unique=[...new Set(sources)]
  const failed=new Set<string>()
  let cursor=0,finished=0
  if(unique.length&&!signal.aborted)progress?.(0,unique.length)
  async function check(){
    while(cursor<unique.length&&!signal.aborted){
      const src=unique[cursor++]
      if(!await load(src,signal))failed.add(src)
      if(!signal.aborted)progress?.(++finished,unique.length)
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
  function check(sources:string[],signal:AbortSignal){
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
  // A later delivery probe (e.g. Douyin's dimension check) can fail
  // before a successful preview expires. Retry only the affected URLs.
  check.invalidate=(sources:string[])=>{for(const src of sources)verified.delete(src)}
  return check
}
