import {crc32,deflateSync} from 'node:zlib'

function uint(value){
  const b=Buffer.alloc(4)
  b.writeUInt32BE(value)
  return b
}
function chunk(name,data){
  const content=Buffer.concat([Buffer.from(name),data])
  return Buffer.concat([uint(data.length),content,uint(crc32(content))])
}
// Defaults to 512 x 512 RGBA PNG files, ~1 MiB each. Uncompressed
// DEFLATE makes the memory load deterministic even for flat test colors.
export function photo(i,size=512){
  const stride=1+size*4
  const pixels=Buffer.alloc(size*stride,i*20+55)
  for(let y=0;y<size;y++)pixels[y*stride]=0
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([uint(size),uint(size),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',deflateSync(pixels,{level:0})),chunk('IEND',Buffer.alloc(0))])
}

// A real two-frame, 1 px RGBA APNG with room for a metadata block
// before the animation control. A still can also mention acTL in text.
export function annotatedPng(length,animate=true){
  const pixel=red=>deflateSync(Buffer.from([0,red,100,200,255]))
  const frame=seq=>chunk('fcTL',Buffer.concat([uint(seq),uint(1),uint(1),uint(0),uint(0),Buffer.from([0,1,0,10,0,0])]))
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([uint(1),uint(1),Buffer.from([8,6,0,0,0])])),
    chunk('tEXt',Buffer.concat([Buffer.from('Comment\0acTL'),Buffer.alloc(length,65)])),
    ...(animate?[chunk('acTL',Buffer.concat([uint(2),uint(0)])),frame(0)]:[]),
    chunk('IDAT',pixel(50)),
    ...(animate?[frame(1),chunk('fdAT',Buffer.concat([uint(2),pixel(210)]))]:[]),
    chunk('IEND',Buffer.alloc(0))
  ])
}
