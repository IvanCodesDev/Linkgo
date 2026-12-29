import {completeImageBlob} from '../../extension/imageMetadata.mjs'

export async function imageFile(source:string,svgScale=2){
  const sourceUrl=new URL(source,location.href)
  if(sourceUrl.protocol==='https:' && /(^|\.)csdnimg\.cn$/.test(sourceUrl.hostname))return sourceUrl.href
  const response=await fetch(source,{credentials:'same-origin',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(22000)})
  const blob=await completeImageBlob(response)
  if(blob.type==='image/png'||blob.type==='image/jpeg')return blob
  const canvas=document.createElement('canvas')
  const blobUrl=URL.createObjectURL(blob)
  try{
    const image=new Image()
    image.src=blobUrl
    await image.decode()
    const {naturalWidth:w,naturalHeight:h}=image
    if(!w||!h)throw new Error('图片尺寸无效')
    // Keep the intended formula size. Bound raster memory for large diagrams
    // when several platforms are converting uploaded SVGs in parallel.
    const requested=blob.type.startsWith('image/svg+xml')?svgScale:1
    const scale=Math.min(requested,8192/Math.max(w,h),Math.sqrt((16*1024*1024)/(w*h)))
    canvas.width=Math.max(1,Math.floor(w*scale))
    canvas.height=Math.max(1,Math.floor(h*scale))
    const context=canvas.getContext('2d')
    if(!context)throw new Error('图片转换失败')
    context.drawImage(image,0,0,canvas.width,canvas.height)
    return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(file=>file?resolve(file):reject(new Error('图片转换失败')),'image/png'))
  }finally{
    canvas.width=canvas.height=0
    URL.revokeObjectURL(blobUrl)
  }
}
