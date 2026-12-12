export async function imageData(source,options={}) {
  if (!/^(https:\/\/|data:image\/)/i.test(source)) throw new Error('图片地址无效')
  const response = await fetch(source, {credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000)})
  if (!response.ok) throw new Error('原图读取失败（HTTP ' + response.status + '）')
  let blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw new Error('原图地址未返回图片')
  const oversized=options.maxBytes&&blob.size>options.maxBytes&&blob.type!=='image/gif'
  if(options.minSide||options.formulaWidth){
    const bitmap=await createImageBitmap(blob)
    try{
      // Article editors stretch standalone images to column width. Preserve
      // the glyph size and meet minimum upload dimensions by padding instead.
      const width=Math.max(bitmap.width,options.minSide||0,options.formulaWidth||0)
      const height=Math.max(bitmap.height,options.minSide||0)
      if(width>bitmap.width||height>bitmap.height){
        if(blob.type==='image/gif')throw new Error('动图尺寸太小，请使用宽高至少 100 像素的图片')
        const canvas=new OffscreenCanvas(width,height)
        const context=canvas.getContext('2d')
        context.fillStyle='#fff'
        context.fillRect(0,0,width,height)
        context.drawImage(bitmap,Math.floor((width-bitmap.width)/2),Math.floor((height-bitmap.height)/2))
        blob=await canvas.convertToBlob({type:'image/png'})
      }
    }finally{bitmap.close()}
  }
  if(oversized||options.portable&&!/^image\/(?:png|jpeg|gif)$/i.test(blob.type)){
    const image=await createImageBitmap(blob)
    try{
      const ratio=oversized?Math.min(1,3000/Math.max(image.width,image.height)):1
      const canvas=new OffscreenCanvas(Math.max(1,Math.round(image.width*ratio)),Math.max(1,Math.round(image.height*ratio)))
      const ctx=canvas.getContext('2d')
      if(oversized){
        ctx.fillStyle='white'
        ctx.fillRect(0,0,canvas.width,canvas.height)
      }
      ctx.drawImage(image,0,0,canvas.width,canvas.height)
      blob=await canvas.convertToBlob(oversized?{type:'image/jpeg',quality:0.9}:{type:'image/png'})
    }finally{image.close()}
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.readAsDataURL(blob)
  })
}
