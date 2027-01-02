import {checkedLocalImage,existingFileCache,filePath,imageFile,localFileReader,storeFile} from './articleFiles'
import {inlineRaster} from './embeddedPicture'
import {pictureAnimation} from '../../extension/imageMetadata.mjs'
import {coverPresets,defaultCrop,outputSize,presetSize,rectangle,type Crop,type SavedCrop,type Size} from './coverGeometry'
import {usesNativeCover} from './deliveryFormats'
import {forTarget} from './variants'
import type {Draft} from './data'
import type {Target} from './tasks'

export type CoverSource={bitmap:ImageBitmap,file:File,animated:boolean}
export type CroppedCover={cover:string,coverCrop:SavedCrop}

export async function loadCover(src:string,signal:AbortSignal,checked?:Blob):Promise<CoverSource>{
  signal.throwIfAborted()
  const path=filePath(src)
  let blob:Blob
  if(checked){
    blob=checked
  }else if(path?.startsWith('/_linkgo/files/image/')){
    // A saved cover can outlive the preview worker that first served it.
    // Reopen an interrupted local read once, keeping integrity failures final.
    const read=localFileReader(existingFileCache)
    blob=await read(path,signal,async stored=>{
      if(!stored)throw Error('无法读取封面原图')
      return checkedLocalImage(stored,path,signal)
    })
  }else if(src==='/assets/city-walk.webp'||/^data:image\//i.test(src)){
    const raster=inlineRaster(src)
    blob=raster?new Blob([raster.decode()],{type:raster.type}):await (await fetch(src,{signal})).blob()
  }else{
    const {remotePicture}=await import('./distributionImages')
    blob=await remotePicture(src,signal)
  }
  signal.throwIfAborted()
  const file=await imageFile(new File([blob],'封面原图',{type:blob.type}))
  const animated=await pictureAnimation(file)
  signal.throwIfAborted()
  const bitmap=await createImageBitmap(file)
  if(signal.aborted||bitmap.width*bitmap.height>64_000_000){
    bitmap.close()
    signal.throwIfAborted()
    throw Error('原图分辨率过高，请先缩小到 6400 万像素以内')
  }
  return {bitmap,file,animated}
}

const limit=2*1024*1024
function encode(canvas:HTMLCanvasElement,type:string,quality?:number){
  return new Promise<Blob>((resolve,reject)=>canvas.toBlob(
    blob=>blob?.size?resolve(blob):reject(Error('无法生成封面，请更换图片')),type,quality))
}

// Render each attempt from the original, never from a previously encoded crop.
async function render(source:CoverSource,crop:Crop,signal:AbortSignal,exact?:Size){
  const {bitmap}=source
  const r=rectangle(bitmap,crop)
  const canvas=document.createElement('canvas')
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  if(!ctx)throw Error('当前浏览器无法裁剪图片')
  let transparent=false
  for(let edge=2048;edge>=256;edge=Math.floor(edge*.75)){
    signal.throwIfAborted()
    const {width,height}=exact??outputSize(r,edge)
    canvas.width=width
    canvas.height=height
    ctx.imageSmoothingQuality='high'
    ctx.drawImage(bitmap,r.left,r.top,r.width,r.height,0,0,width,height)
    if(edge===2048&&source.file.type!=='image/jpeg'){
      const pixels=ctx.getImageData(0,0,width,height).data
      for(let i=3;i<pixels.length;i+=4)if(pixels[i]!==255){transparent=true;break}
    }
    if(transparent||source.file.type==='image/png'&&edge===2048){
      const png=await encode(canvas,'image/png')
      if(png.size<=limit)return new File([png],'封面.png',{type:png.type})
      if(transparent){
        if(exact)throw Error('透明封面按默认尺寸导出超过 2 MB，请换图或选择其他比例')
        continue
      }
    }
    for(const quality of [.92,.82,.72]){
      signal.throwIfAborted()
      const jpg=await encode(canvas,'image/jpeg',quality)
      if(jpg.size<=limit)return new File([jpg],'封面.jpg',{type:jpg.type})
    }
    if(exact)break
  }
  throw Error('封面压缩失败，请缩小图片后再试')
}

export type CoverKey=Target|'general'
export async function saveCovers(source:CoverSource,choices:ReadonlyMap<CoverKey,Crop>,signal:AbortSignal){
  return generateCovers(source,choices,signal,'manual')
}

async function generateCovers<K extends CoverKey>(source:CoverSource,choices:ReadonlyMap<K,Crop>,signal:AbortSignal,mode:'manual'|'automatic'){
  // Pin the original locally even when a URL expires. Commit all article
  // changes together only after every selected crop has been written.
  const original=await storeFile(source.file,signal)
  const copies=new Map<string,string|null>()
  const results=new Map<K,CroppedCover>()
  for(const [id,{ratio,x,y,zoom}] of choices){
    signal.throwIfAborted()
    const crop={ratio,x,y,zoom}
    const exact=presetSize(id==='general'?undefined:id,crop)
    const key=JSON.stringify([rectangle(source.bitmap,crop),exact])
    let cover=copies.get(key)
    if(cover===undefined){
      try{
        const file=await render(source,crop,signal,exact)
        cover=await storeFile(file,signal)
      }catch(error){
        signal.throwIfAborted()
        // Manual edits commit as a batch. Automatic preflight can instead
        // ask approval for the original on just the affected dimensions.
        if(mode==='manual')throw error
        cover=null
      }
      copies.set(key,cover)
    }
    if(cover===null)continue
    results.set(id,{cover,coverCrop:{original,...crop}})
  }
  signal.throwIfAborted()
  return results
}

// Materialize automatic copies for this dispatch only. The editable draft
// keeps the original and any deliberate per-platform choices.
export async function automaticCovers(article:Draft,allowed:Target[],files:ReadonlyMap<string,Blob>,signal:AbortSignal){
  const groups=new Map<string,Map<Target,Crop>>()
  const copies:Partial<Record<Target,CroppedCover>>={}
  const failed:Target[]=[]
  for(const id of allowed){
    if(!usesNativeCover(id)||!coverPresets[id])continue
    const {cover,coverCrop}=forTarget(article,id)
    if(!cover||coverCrop)continue
    const choices=groups.get(cover)??new Map<Target,Crop>()
    choices.set(id,defaultCrop(id))
    groups.set(cover,choices)
  }
  for(const [src,choices] of groups){
    signal.throwIfAborted()
    // Reuse the bytes checked for this distribution. No second download.
    const checked=files.get(src)
    if(!checked&&!filePath(src)&&src!=='/assets/city-walk.webp'&&!/^data:image\//i.test(src)){
      failed.push(...choices.keys())
      continue
    }
    let image:CoverSource|undefined
    try{
      image=await loadCover(src,signal,checked)
      if(image.animated)continue
      const results=await generateCovers(image,choices,signal,'automatic')
      for(const id of choices.keys()){
        const cover=results.get(id)
        if(cover)copies[id]=cover
        else failed.push(id)
      }
    }catch{
      signal.throwIfAborted()
      failed.push(...choices.keys())
    }finally{image?.bitmap.close()}
  }
  return {copies,failed}
}
