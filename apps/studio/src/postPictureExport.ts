import {readIntegrity} from '../../extension/deliveryIntegrity.mjs'
import {postImageLink} from '../../extension/draftLinks.mjs'
import {filePath} from './articleFiles'
import {renderDraftBody,startsWithCover} from './markdown'
import {archive,archiveFileReader} from './markdownExport'
import {formats,pictureBytes} from './markdownMetadata'
import {fetchSourceImage} from './sourceArticle'
import type {LocalTask,Target} from './tasks'
import {forTarget} from './variants'

// Reconstruct the composer's numbering from the frozen copy. A code sample
// isn't a picture and a cover already at the start gets just one number.
function missingPictures(task:LocalTask,id:Target){
  const result=task[id]
  if(task.cancelledAt||result?.state!=='created'||result.verificationWarning||result.contentReviewed)return
  const plan=readIntegrity(result.integrity,id)?.picturePlan
  if(!plan||!/[pt]/.test(plan))return
  const article=forTarget(task.article,id)
  const template=document.createElement('template')
  template.innerHTML=renderDraftBody(article)
  const images=Array.from(template.content.querySelectorAll('img'),img=>img.getAttribute('src')||'')
  if(article.cover&&!startsWithCover(template.content,article.cover))images.unshift(article.cover)
  if(images.length!==plan.length)return
  const missing=new Map<string,number[]>()
  for(let i=0;i<plan.length;i++){
    if(plan[i]==='l')continue
    const src=filePath(images[i])??images[i]
    const indices=missing.get(src)??[]
    indices.push(i+1)
    missing.set(src,indices)
  }
  return missing
}

async function pictureFile(src:string,signal:AbortSignal,read:ReturnType<typeof archiveFileReader>){
  let blob:Blob
  if(/^https:\/\//i.test(src)){
    const url=new URL(src)
    // A signed address may be read on request. Never copy it to a filename
    // or issue a request to a network share, credentialed URL or local site.
    if(url.username||url.password||url.origin===location.origin||!postImageLink(url.origin+'/'))return
    blob=await fetchSourceImage(src,signal)
  }else{
    const path=filePath(src)
    if(path&&!path.startsWith('/_linkgo/files/image/'))return
    blob=await read(src,signal,pictureBytes)
  }
  signal.throwIfAborted()
  const mime=blob.type.split(';')[0].toLowerCase().replace(/^image\/jpg$/,'image/jpeg')
  if(!mime.startsWith('image/')||!formats[mime]||!blob.size||blob.size>pictureBytes)return
  const bitmap=await createImageBitmap(blob)
  bitmap.close()
  return {blob,ext:formats[mime]}
}

export async function postPictureZip(task:LocalTask,id:Target,signal:AbortSignal,progress:(message:string)=>void){
  signal.throwIfAborted()
  const groups=missingPictures(task,id)
  if(!groups?.size)return {message:'本次稿件和图号不符，请在原稿中核对。'}
  const read=archiveFileReader()
  const zip=archive(signal)
  const failed:number[]=[]
  let saved=0
  // Read each source once, keeping separate numbered files for every
  // occurrence and releasing decoded images before moving to the next one.
  for(const [src,numbers] of groups){
    signal.throwIfAborted()
    progress('正在读取配图 '+numbers[0])
    const picture=await pictureFile(src,signal,read).catch(()=>undefined)
    signal.throwIfAborted()
    for(const n of numbers){
      if(!picture||picture.blob.size>zip.remaining){failed.push(n);continue}
      await zip.add('配图 '+n+'.'+picture.ext,picture.blob)
      saved++
    }
  }
  const gaps=failed.sort((a,b)=>a-b).slice(0,10).join('、')+(failed.length>10?' 等 '+failed.length+' 张':'')
  const message=failed.length?(saved?'已打包 '+saved+' 张。':'')+'配图 '+gaps+' 未打包，请在「查看本次稿件」核对原图。':
    '已打包 '+saved+' 张，请按图号补到原草稿。'
  if(!saved)return {message}
  const filename=(id==='reddit'?'Reddit':'Stack Overflow')+'-待补配图.zip'
  return {message,file:{blob:zip.finish(),filename}}
}
