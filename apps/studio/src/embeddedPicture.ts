import {imageType} from '../../extension/imageMetadata.mjs'
import {formats,inlinePicture,pictureBytes} from './markdownMetadata'

// Keep the original bytes intact. A fragment belongs to this occurrence,
// whitespace may be escaped, and the MIME label can describe a thumbnail.
// Only sample the header until a caller actually needs the full file.
export function inlineMetadata(src:string){
  const header=/^data:((image\/[\w.+-]+)(?:;[^,<>#]{1,512})?);base64,/i.exec(src)
  if(!header)return
  const fragment=src.indexOf('#',header[0].length)
  let payload=src.slice(header[0].length,fragment<0?undefined:fragment)
  const corrupt='内嵌图片数据损坏，请检查原图后重试'
  if(payload.includes('%')){
    try{payload=decodeURIComponent(payload)}
    catch{throw Error(corrupt)}
  }
  if(/[\t\n\f\r ]/.test(payload))payload=payload.replace(/[\t\n\f\r ]+/g,'')
  if(!payload)throw Error('内嵌图片内容为空，请检查原图后重试')
  if(!/^[a-z\d+/]+={0,2}$/i.test(payload))throw Error(corrupt)
  const tail=payload.length%4
  if(tail===1||tail&&payload.endsWith('='))throw Error(corrupt)
  if(tail)payload+='='.repeat(4-tail)
  const size=payload.length/4*3-(payload.endsWith('==')?2:payload.endsWith('=')?1:0)
  const head=Uint8Array.from(atob(payload.slice(0,344)),ch=>ch.charCodeAt(0)).subarray(0,256)
  const type=imageType(header[2],head)
  return {payload,head,size,type:type==='image/apng'?'image/png':type,declared:header[1]}
}

export function inlineRaster(src:string){
  if(!inlinePicture.test(src))return
  const info=inlineMetadata(src)
  if(!info)return
  const suffix=formats[info.type]
  if(!suffix)throw Error('不支持该内嵌图片格式')
  const {payload,size}=info
  function decode(){
    const bytes=new Uint8Array(size)
    // Split on a Base64 boundary to avoid a second full-size binary string.
    for(let i=0;i<payload.length;i+=65536){
      const binary=atob(payload.slice(i,i+65536))
      const offset=i/4*3
      for(let j=0;j<binary.length;j++)bytes[offset+j]=binary.charCodeAt(j)
    }
    return bytes
  }
  return {...info,suffix,decode}
}

export function embeddedPicture(src:string){
  const picture=inlineRaster(src)
  if(!picture)throw Error('不支持该内嵌图片格式')
  if(picture.size>pictureBytes)throw Error('内嵌图片超过 24 MB，请压缩后再试')
  return {bytes:picture.decode(),type:picture.type,suffix:picture.suffix}
}
