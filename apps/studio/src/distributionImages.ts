import {ImageBackoff,IncompleteImage,MissingImage} from '../../extension/imageMetadata.mjs'
import {imageBatchReader,importImages} from './importImages'
import {fetchSourceImage,needsSourceReader} from './sourceArticle'
import {ImageDenied,storageProvider} from '../scripts/clipboardCdn.mjs'
import {ImageHostNeeded} from './imageAccess'
import type {Target} from './tasks'
import type {Preflight} from './preflight'
import {isRemotePicture} from './editorResources'
import {storeFile} from './articleFiles'

// A displayed <img> says nothing about whether an uploader can read the
// original. Keep bytes in memory until the user confirms the review.
export async function remotePicture(src:string,signal:AbortSignal){
  if(!isRemotePicture({url:src,kind:'image'}))throw Error('请使用公开的 HTTPS 图片')
  const blob=await fetchSourceImage(src,signal,true,true)
  signal.throwIfAborted()
  const bitmap=await createImageBitmap(blob,{resizeWidth:1,resizeHeight:1})
  bitmap.close()
  signal.throwIfAborted()
  return blob
}

// Pin by content, never by domain or filename. An expiring URL or a new file
// at the same URL must not change a task after it reaches a destination.
export async function pinOriginals(files:ReadonlyMap<string,Blob>,signal:AbortSignal,save=storeFile){
  const paths=new Map<string,string>()
  let full=false
  await importImages([...files],signal,async([url,blob],inner)=>{
    if(full)return
    try{
      const path=await save(new File([blob],'文章配图',{type:blob.type}),inner)
      inner.throwIfAborted()
      paths.set(url,path)
    }catch(error){
      inner.throwIfAborted()
      // The checked bytes are still available to this send. Never point a
      // retry at a partial entry when this browser cannot retain the file.
      if(error instanceof DOMException&&error.name==='QuotaExceededError')full=true
    }
  },()=>{})
  return paths
}

function needsFile(id:Target,url:URL,cover:boolean){
  if(id==='reddit'||id==='stackoverflow'||id==='obsidian')return false
  // Keep native link import where the writer already has a link path.
  return cover||id!=='infoq'&&id!=='zhihu'||needsSourceReader(url)||url.hostname.endsWith('.csdnimg.cn')
}

export async function scanOriginals(sources:Iterable<string>,signal:AbortSignal,
  files=new Map<string,Blob>(),progress:(count:number,total:number)=>void=()=>{},read=remotePicture,hosts=new Set<string>()){
  const failures=new Map<string,string>()
  const load=imageBatchReader(read)
  await importImages([...new Set(sources)].filter(src=>!files.has(src)),signal,async(src,inner)=>{
    try{
      const blob=await load(src,inner)
      inner.throwIfAborted()
      files.set(src,blob)
    }catch(error){
      inner.throwIfAborted()
      if(error instanceof ImageHostNeeded)hosts.add(error.host)
      failures.set(src,error instanceof ImageDenied||error instanceof ImageHostNeeded?error.message:
        error instanceof ImageBackoff?'图床暂时限制请求':
        error instanceof MissingImage?'原图链接已失效':error instanceof IncompleteImage?'原图传输未完成':
        error instanceof DOMException&&error.name==='TimeoutError'?'读取原图超时':'无法直接读取原图')
    }
  },progress)
  signal.throwIfAborted()
  return failures
}

export async function prepareOriginals(plan:Preflight,cover:string|undefined,files:Map<string,Blob>,
  signal:AbortSignal,progress:(count:number,total:number)=>void,read=remotePicture){
  const work=new Map<string,{label:string,targets:Set<Target>,body:Set<Target>}>()
  function add(src:string|undefined,label:string,targets:Target[],isCover=false){
    if(!src||!/^https:\/\//i.test(src))return
    let url:URL
    try{url=new URL(src)}catch{return}
    for(const id of targets){
      if(!needsFile(id,url,isCover))continue
      const entry=work.get(src)??{label,targets:new Set<Target>(),body:new Set<Target>()}
      entry.targets.add(id)
      if(!isCover)entry.body.add(id)
      work.set(src,entry)
    }
  }
  plan.pictures.forEach((src,i)=>add(src,'正文第 '+(i+1)+' 张图片',plan.allowed))
  for(const id of plan.allowed)if(id!=='baijiahao')add(plan.covers?plan.covers[id]:cover,'封面',[id],true)
  for(const src of files.keys())if(!work.has(src))files.delete(src)
  const hosts=new Set<string>()
  const failures=await scanOriginals(work.keys(),signal,files,progress,read,hosts)
  if(!failures.size)return plan
  const affected=new Set<Target>(),bodyFailures=new Set<Target>()
  let first=''
  for(const [src,{label,targets,body}] of work){
    if(!failures.has(src))continue
    if(!first){
      const url=new URL(src)
      // Bucket names can contain the author's account ID.
      first=label+'（'+(storageProvider(url)??url.hostname)+'）'+failures.get(src)
    }
    for(const id of targets)affected.add(id)
    for(const id of body)bodyFailures.add(id)
  }
  const remoteIssue=first+'。'+(failures.size>1?'共 '+failures.size+' 张外链图片未读到。':'')+
    '已暂停 '+affected.size+' 个平台。可重新检查，或在编辑器中换成本地图片。'
  return {...plan,remoteIssue,...(hosts.size?{imageHosts:[...hosts].sort()}:{}),failedRemote:[...failures.keys()],allowed:plan.allowed.filter(id=>!affected.has(id)),
    blocked:plan.blocked.concat([...affected].map(platform=>({platform,message:bodyFailures.has(platform)?
      '需要可读取的原图':'封面图片无法读取，可取消本次封面或返回编辑'}))),
    changes:plan.changes.filter(item=>!item.platform||!affected.has(item.platform))}
}
