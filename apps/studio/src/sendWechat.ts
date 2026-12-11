export async function imageFile(source:string,svgScale=2){
  const sourceUrl=new URL(source,location.href)
  if(sourceUrl.protocol==='https:' && /(^|\.)csdnimg\.cn$/.test(sourceUrl.hostname))return sourceUrl.href
  const response=await fetch(source,{credentials:'same-origin',referrerPolicy:'no-referrer'})
  if(!response.ok)throw new Error('读取公众号图片失败')
  const blob=await response.blob()
  if(blob.type==='image/png'||blob.type==='image/jpeg')return blob
  const blobUrl=URL.createObjectURL(blob)
  try{
    const image=new Image()
    image.src=blobUrl
    await image.decode()
    const canvas=document.createElement('canvas')
    const scale=blob.type.startsWith('image/svg+xml')?svgScale:1
    canvas.width=image.naturalWidth*scale
    canvas.height=image.naturalHeight*scale
    canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height)
    return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(file=>file?resolve(file):reject(new Error('图片转换失败')),'image/png'))
  }finally{URL.revokeObjectURL(blobUrl)}
}
