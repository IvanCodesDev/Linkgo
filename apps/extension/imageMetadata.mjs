// Canvas encodes only one frame. Check the container, not the filename or
// a byte pattern in compressed pixel data. Limit the work for large uploads.
export const headerLimit=64*1024
export function animatedImage(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const word=offset=>view.getUint32(offset)
  if(bytes.length<12)return false
  // RIFF / WEBP / VP8X. The animation flag lives in the first feature byte.
  if(word(0)===0x52494646&&word(8)===0x57454250)
    return bytes.length>=21&&word(12)===0x56503858&&!!(bytes[20]&2)
  // PNG animation control precedes the first IDAT chunk.
  if(word(0)===0x89504e47&&word(4)===0x0d0a1a0a){
    for(let i=8;i+12<=bytes.length;i+=12+word(i)){
      if(word(i+4)===0x49444154)break
      if(word(i+4)===0x6163544c&&word(i)===8&&i+20<=bytes.length)return word(i+8)>1
    }
  }
  // AVIF sequence brand, either major or compatible. Skip minor version.
  if(word(4)===0x66747970){
    for(let i=8;i+4<=Math.min(word(0),bytes.length);i+=4){
      if(i!==12&&word(i)===0x61766973)return true
    }
  }
  return false
}
