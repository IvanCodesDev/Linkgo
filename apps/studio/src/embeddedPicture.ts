import {imageType} from '../../extension/imageMetadata.mjs'
import {formats,inlinePicture,pictureBytes} from './markdownMetadata'

// Decode locally, without a data URL fetch or a canvas round trip. The
// declared type may be a thumbnail's type rather than the actual original.
export function embeddedPicture(src:string){
  const match=inlinePicture.test(src)&&/^data:(image\/[\w.+-]+)(?:;[^,<>]{1,512})?;base64,([a-z\d+/=%\s]*)$/i.exec(src)
  if(!match)throw Error('不支持该内嵌图片格式')
  let binary:string,encoded=match[2]
  if(encoded.includes('%')){
    try{encoded=decodeURIComponent(encoded)}
    catch{throw Error('内嵌图片数据损坏，请检查原图后重试')}
  }
  // Reject oversized data before atob allocates a second large string.
  // Line-wrapped Base64 can still represent a picture within the limit.
  const limit=Math.ceil(pictureBytes/3)*4
  if(encoded.length>limit){
    encoded=encoded.replace(/[\t\n\f\r ]+/g,'')
    if(encoded.length>limit)throw Error('内嵌图片超过 24 MB，请压缩后再试')
  }
  try{binary=atob(encoded)}
  catch{throw Error('内嵌图片数据损坏，请检查原图后重试')}
  if(!binary)throw Error('内嵌图片内容为空，请检查原图后重试')
  if(binary.length>pictureBytes)throw Error('内嵌图片超过 24 MB，请压缩后再试')
  const bytes=new Uint8Array(binary.length)
  for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i)
  const declared=imageType(match[1],bytes.subarray(0,256))
  const type=declared==='image/apng'?'image/png':declared
  const suffix=formats[type]
  if(!suffix)throw Error('不支持该内嵌图片格式')
  return {bytes,type,suffix}
}
