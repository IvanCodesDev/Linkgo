// Encode each attempt from the original bitmap. Highly detailed screenshots
// can exceed the upload budget even after the first JPEG conversion.
async function fitUpload(blob,{maxBytes,minSide=0,formulaWidth=0}){
  const image=await createImageBitmap(blob)
  try{
    let scale=Math.min(1,3000/Math.max(image.width,image.height))
    for(const quality of [0.9,0.83,0.8,0.76]){
      const w=Math.max(1,Math.round(image.width*scale))
      const h=Math.max(1,Math.round(image.height*scale))
      const canvas=new OffscreenCanvas(Math.max(minSide,formulaWidth,w),Math.max(minSide,h))
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='white'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(image,Math.floor((canvas.width-w)/2),Math.floor((canvas.height-h)/2),w,h)
      const result=await canvas.convertToBlob({type:'image/jpeg',quality})
      if(result.size>0&&result.size<=maxBytes)return result
      scale*=Math.min(0.9,Math.sqrt(maxBytes/result.size))
    }
    throw new Error('图片压缩后仍超过 '+maxBytes/1024/1024+' MB，请缩小原图')
  }finally{image.close()}
}

// Only repeat a transient source read, within the original 30 second budget.
async function readImage(source){
  const signal=AbortSignal.timeout(30000)
  const read=()=>fetch(source,{credentials:'omit',referrerPolicy:'no-referrer',signal})
  if(!/^https:/i.test(source))return read()
  try{
    const result=await read()
    if(![408,502,503,504].includes(result.status)||result.headers?.has?.('retry-after'))return result
    await result.body?.cancel().catch(()=>{})
  }catch(error){
    if(signal.aborted||error.name!=='TypeError')throw error
  }
  await new Promise(resolve=>setTimeout(resolve,400))
  signal.throwIfAborted()
  return read()
}

export async function imageData(source,options={}) {
  if (!/^(https:\/\/|data:image\/)/i.test(source)) throw new Error('图片地址无效')
  const response = await readImage(source)
  if (!response.ok) throw new Error('原图读取失败（HTTP ' + response.status + '）')
  let blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw new Error('原图地址未返回图片')
  if(options.minSide||options.formulaWidth||options.maxSide){
    const bitmap=await createImageBitmap(blob)
    try{
      // Article editors stretch standalone images to column width. Preserve
      // the glyph size and meet minimum upload dimensions by padding instead.
      const scale=Math.min(1,(options.maxSide||Infinity)/Math.max(bitmap.width,bitmap.height))
      const w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale))
      const width=Math.max(w,options.minSide||0,options.formulaWidth||0)
      const height=Math.max(h,options.minSide||0)
      if(width!==bitmap.width||height!==bitmap.height){
        if(blob.type==='image/gif')throw new Error('动图尺寸不符合要求，请调整尺寸后重试')
        const canvas=new OffscreenCanvas(width,height)
        const context=canvas.getContext('2d')
        context.fillStyle='#fff'
        context.fillRect(0,0,width,height)
        context.drawImage(bitmap,Math.floor((width-w)/2),Math.floor((height-h)/2),w,h)
        blob=await canvas.convertToBlob({type:'image/png'})
      }
    }finally{bitmap.close()}
  }
  if(options.portable&&!/^image\/(?:png|jpeg|gif)$/i.test(blob.type)&&(!options.maxBytes||blob.size<=options.maxBytes)){
    const image=await createImageBitmap(blob)
    try{
      const canvas=new OffscreenCanvas(image.width,image.height)
      const ctx=canvas.getContext('2d')
      ctx.drawImage(image,0,0,canvas.width,canvas.height)
      blob=await canvas.convertToBlob({type:'image/png'})
    }finally{image.close()}
  }
  // Padding or converting a compact WebP to PNG can itself exceed the limit.
  // Never flatten an animated GIF to its first frame.
  if(options.maxBytes&&blob.size>options.maxBytes&&blob.type!=='image/gif'){
    blob=await fitUpload(blob,options)
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.readAsDataURL(blob)
  })
}
