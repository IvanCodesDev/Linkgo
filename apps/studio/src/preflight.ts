import type {Draft} from './data'
import type {Target} from './tasks'

type Issue={platform?:Target,message:string}
export type Preflight={blocked:Issue[],changes:Issue[],allowed:Target[],pictures:string[]}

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
  return {images,pictures,files,count:pictures.length,hasText:!!doc.textContent?.trim(),hasTable:!!doc.querySelector('table')}
}
export type BodyInfo=ReturnType<typeof inspectBody>

export function inspectArticle(article:Draft,selected:Target[],info=inspectBody(article.body)):Preflight{
  const {pictures,hasText}=info
  const title=article.title.trim()
  const blocked:Issue[]=[],changes:Issue[]=[]
  if(!title)blocked.push({message:'请填写文章标题'})
  if(!hasText&&!pictures.length)blocked.push({message:'请填写文章正文'})
  if(info.files){
    blocked.push({message:'稿件包含本地音视频或附件，目标平台无法读取。请改为公开链接或移除。'})
  }
  const excerpt=article.excerpt?.trim()||''
  for(const platform of selected){
    const rule=titleRules[platform]
    if(title&&rule){
      const [min,max,unit]=rule
      const size=unit==='字'?Array.from(title).length:title.length
      if(size<min||size>max)blocked.push({platform,message:'标题需为 '+min+' 至 '+max+' 个'+unit+'，当前 '+size+' 个'+unit})
    }
    if(platform==='huawei'&&excerpt.length>200)blocked.push({platform,message:'摘要最多 200 个字符，当前 '+excerpt.length+' 个字符'})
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

function loadImage(src:string,signal:AbortSignal){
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
    img.onload=()=>finish(img.naturalWidth>0)
    img.onerror=stop
    img.referrerPolicy='no-referrer'
    signal.addEventListener('abort',stop,{once:true})
    img.src=src
  })
}

// Shared by article preview, target selection and the editor shortcut.
export async function checkPictures(sources:string[],signal:AbortSignal,load=loadImage){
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
export function createPictureCheck(load=loadImage){
  const verified=new Map<string,number>()
  return (sources:string[],signal:AbortSignal)=>{
    const active=new Set(sources)
    const now=Date.now()
    for(const [src,expires] of verified){
      if(!active.has(src)||expires<=now)verified.delete(src)
    }
    return checkPictures(sources.filter(src=>!verified.has(src)),signal,async(src,signal)=>{
      const ok=await load(src,signal)
      if(ok&&!signal.aborted)verified.set(src,Date.now()+60_000)
      return ok
    })
  }
}
