import test from 'node:test'
import assert from 'node:assert/strict'
import {imageData,expandTaskPictures} from '../extension/imageData.js'
import {createHash} from 'node:crypto'

test('task image keys can only resolve complete, byte-identical local files and never reach a writer',async t=>{
  fixture(t,[])
  const hash=createHash('sha256').update('image').digest('hex')
  let reads=0,body='image',status=200
  globalThis.caches={open:async name=>{
    assert.equal(name,'linkgo-article-files-v1')
    return {match:async key=>{
      reads++
      assert.equal(key,'https://linkgo.invalid/_linkgo/files/image/'+hash)
      return new Response(body,{status,headers:{'Content-Type':'image/png'}})
    }}
  }}
  t.after(()=>{delete globalThis.caches})
  t.mock.method(globalThis,'fetch',()=>assert.fail('network fallback'))
  const message={images:[{marker:'a',cachedHash:hash,source:''},{marker:'b',source:'unchanged'},
    {marker:'c',cachedHash:hash,source:'',bodyPositions:[3,5]}]}
  const [one,two]=await Promise.all([expandTaskPictures(message),expandTaskPictures(message)])
  assert.equal(reads,1)
  assert.equal(await one.images[0].source.text(),'image')
  assert.equal(one.images[0].source,two.images[0].source)
  assert.ok(!('cachedHash' in one.images[0]))
  assert.equal(one.images[1].source,'unchanged')
  assert.deepEqual(one.images[2],{marker:'c',source:one.images[0].source,bodyPositions:[3,5]})
  assert.equal(message.images[0].source,'')
  body='wrong'
  await assert.rejects(expandTaskPictures(message),/已损坏/)
  body='image'
  status=206
  await assert.rejects(expandTaskPictures(message),/已损坏/)
  for(const cachedHash of ['../file','https://example.com/'+hash,hash+'0',null]){
    await assert.rejects(expandTaskPictures({images:[{cachedHash,source:''}]}),/引用无效/)
  }
  assert.equal(reads,3)
})

function fixture(t,sizes){
  const frames=[],closed=[]
  globalThis.createImageBitmap=async blob=>({width:4000,height:2000,close(){closed.push(blob.type)}})
  globalThis.OffscreenCanvas=class{
    constructor(width,height){Object.assign(this,{width,height})}
    getContext(){return {drawImage(){},fillRect(){}}}
    async convertToBlob({type,quality}){
      frames.push({width:this.width,height:this.height,type,quality})
      return new Blob([new Uint8Array(sizes.shift())],{type})
    }
  }
  globalThis.FileReader=class{readAsDataURL(blob){this.result=blob;this.onload()}}
  t.after(()=>{
    delete globalThis.createImageBitmap
    delete globalThis.OffscreenCanvas
    delete globalThis.FileReader
  })
  return {frames,closed}
}

test('upload budget applies after portable conversion, with bounded retries from one bitmap',async t=>{
  const {frames,closed}=fixture(t,[900,400,180])
  const output=await imageData('data:image/webp;base64,AA==',{portable:true,maxBytes:200})
  assert.equal(output.size,180)
  assert.equal(output.type,'image/jpeg')
  assert.deepEqual(frames.map(item=>item.type),['image/png','image/jpeg','image/jpeg'])
  assert.equal(frames[1].width,3000)
  assert.ok(frames[2].width<3000&&frames[2].quality<frames[1].quality)
  assert.deepEqual(closed,['image/webp','image/png'])
})

test('an oversized still image stops after four attempts without submitting an over-limit result',async t=>{
  const {frames,closed}=fixture(t,[40,30,20,10])
  await assert.rejects(imageData('data:image/png;base64,AAAA',{maxBytes:2}),/压缩后仍超过/)
  assert.equal(frames.length,4)
  assert.deepEqual(closed,['image/png'])
})

test('dimension repair pads tiny formulas and proportionately fits very large pictures',async t=>{
  const {frames}=fixture(t,[100,80])
  await imageData('data:image/png;base64,AAAA',{minSide:320,maxSide:2400})
  globalThis.createImageBitmap=async()=>({width:72,height:18,close(){}})
  await imageData('data:image/png;base64,AAAA',{minSide:160,formulaWidth:1000})
  assert.deepEqual(frames.map(({width,height})=>[width,height]),[[2400,1200],[1000,160]])
  await assert.rejects(imageData('data:image/gif;base64,AAAA',{minSide:320}),/动图/)
})

test('animation and small compatible files are never re-encoded',async t=>{
  const {frames}=fixture(t,[])
  const gif=await imageData('data:image/gif;base64,AAAA',{portable:true,maxBytes:2})
  const png=await imageData('data:image/png;base64,AAAA',{portable:true,maxBytes:3})
  assert.equal(gif.type,'image/gif')
  assert.equal(png.type,'image/png')
  assert.deepEqual(frames,[])
})

test('a disrupted body, HTTP 206 or empty image retries only the source read with the same deadline',async t=>{
  fixture(t,[])
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  const headers={'content-type':'image/png'}
  const read=[]
  const responses=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{read.push(options);return responses.shift()})
  for(const first of [
    {ok:true,blob:async()=>{throw new TypeError('network stream closed')}},
    new Response('part',{status:206,headers}),new Response('',{headers})
  ]){
    responses.push(first,new Response('whole',{headers}))
    const image=await imageData('https://cdn.example/image.png')
    assert.equal(await image.text(),'whole')
    assert.equal(read.at(-1).signal,read.at(-2).signal)
    assert.equal(read.at(-2).cache,undefined)
    assert.equal(read.at(-1).cache,'reload')
  }
  assert.equal(read.length,6)
  responses.push(new Response('partial',{status:206,headers:{...headers,'retry-after':'60'}}))
  await assert.rejects(imageData('https://cdn.example/image.png'),/206/)
  assert.equal(read.length,7)
  responses.push(new Response('',{headers}),new Response('',{headers}))
  await assert.rejects(imageData('https://cdn.example/image.png'),/原图为空/)
  assert.equal(read.length,9)
})

test('canvas conversion never silently turns WebP, AVIF or APNG animations into one frame',async t=>{
  const {frames}=fixture(t,[2])
  const data=(format,hex)=>'data:image/'+format+';base64,'+Buffer.from(hex,'hex').toString('base64')
  const webp=data('webp','524946462000000057454250565038580a00000002')
  const avif=data('avif','0000001466747970617669660000000061766973')
  const png=data('png','89504e470d0a1a0a000000086163544c000000020000000000000000')
  for(const source of [webp,avif,png]){
    assert.ok((await imageData(source)).size)
    await assert.rejects(imageData(source,{maxSide:2000}),/丢失动画/)
    await assert.rejects(imageData(source,{maxBytes:4}),/丢失动画/)
  }
  await assert.rejects(imageData(webp,{portable:true}),/丢失动画/)
  assert.equal((await imageData(webp,{portable:true,allowWebp:true})).type,'image/webp')
  assert.equal((await imageData(png,{portable:true})).type,'image/png')
  assert.equal(frames.length,0)
  const still=data('webp','524946462000000057454250565038580a00000010')
  assert.equal((await imageData(still,{portable:true})).type,'image/png')
  assert.equal(frames.length,1)
})

const gifBytes='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const pngBytes='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('parameters on a raster MIME type never force a compatible GIF, PNG or JPEG through canvas',async t=>{
  const {frames}=fixture(t,[150,150,150])
  for(const [mime,base64,type] of [
    ['gif;charset=binary',gifBytes,'image/gif'],['png;name=cover.png',pngBytes,'image/png'],
    ['jpeg;charset=UTF-8','/9j/4AAQSkZJRgABAQEASABIAAD/2Q==','image/jpeg']
  ]){
    const source='data:image/'+mime+';base64,'+base64
    const result=await imageData(source,{portable:true,maxBytes:200,limitGif:true})
    assert.equal(result.type,type)
    assert.equal(Buffer.from(await result.arrayBuffer()).toString('base64'),base64)
  }
  assert.deepEqual(frames,[])
})

test('a GIF served as a still picture keeps the original bytes and the GIF-specific size guard',async t=>{
  const {frames}=fixture(t,[1])
  for(const mime of ['gif;name=chart.gif','png','jpeg']){
    const source='data:image/'+mime+';base64,'+gifBytes
    await assert.rejects(imageData(source,{portable:true,maxBytes:22,limitGif:true}),/GIF 超过/)
    assert.equal((await imageData(source,{portable:true})).type,'image/gif')
  }
  assert.deepEqual(frames,[])
})

test('an animated WebP served as PNG or with MIME parameters is never flattened or sent as a PNG',async t=>{
  const {frames}=fixture(t,[150,100])
  const bytes=Buffer.from('524946462000000057454250565038580a00000002','hex')
  for(const type of ['webp;charset=UTF-8','png','jpeg']){
    const uri='data:image/'+type+';base64,'+bytes.toString('base64')
    await assert.rejects(imageData(uri,{portable:true}),/转换图片会丢失动画/)
  }
  assert.deepEqual(frames,[])
})

test('a download labeled as binary needs an identifiable raster header, never an HTML sign-in page or SVG',async t=>{
  fixture(t,[])
  const payloads=[
    [Buffer.from(gifBytes,'base64'),'application/octet-stream'],
    [Buffer.from(pngBytes,'base64'),''],
    [Buffer.from('not an image'),'application/octet-stream'],
    [Buffer.from('<svg></svg>'),'application/octet-stream'],
    [Buffer.from('<html>login</html>'),'text/html'],
    [Buffer.from(pngBytes,'base64'),'text/html']
  ]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.credentials,'omit')
    const [body,type]=payloads.shift()
    return new Response(body,{headers:{'Content-Type':type}})
  })
  const read=()=>imageData('https://cdn.example.org/a/download',{portable:true})
  assert.equal((await read()).type,'image/gif')
  assert.equal((await read()).type,'image/png')
  while(payloads.length)await assert.rejects(read(),/未返回图片/)
})

test('binary CDN responses must decode before a renamed raster can leave the worker',async t=>{
  const {frames,closed}=fixture(t,[])
  let reads=0
  const png=Buffer.from(pngBytes,'base64')
  t.mock.method(globalThis,'fetch',async()=>new Response(++reads===1?png.subarray(0,8):png,
    {headers:{'Content-Type':'application/octet-stream; name=file'}}))
  const decode=globalThis.createImageBitmap
  t.mock.method(globalThis,'createImageBitmap',async file=>{
    if(file.size===8)throw new TypeError('header only')
    return decode(file)
  })
  const read=()=>imageData('https://cdn.example.org/download',{portable:true})
  await assert.rejects(read(),/原图数据不完整/)
  assert.equal(reads,1)
  const file=await read()
  assert.equal(file.type,'image/png')
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),png)
  assert.deepEqual(closed,['image/png'])
  assert.deepEqual(frames,[])
})

test('a successful HTTP response containing a login form or a JSON error cannot be uploaded as a raster',async t=>{
  fixture(t,[])
  const svg=await imageData('data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E')
  assert.equal(svg.type,'image/svg+xml;charset=utf-8')
  const rejected=['\ufeff  \n<!doctype html><html>登录</html>',' <html><form></form></html>','  {"error":"expired"}','<svg></svg>']
  let reads=0
  t.mock.method(globalThis,'fetch',async()=>new Response(rejected[reads++],{headers:{'Content-Type':'image/png'}}))
  for(const _ of rejected)await assert.rejects(imageData('https://cdn.example.org/file'),/未返回图片/)
  assert.equal(reads,rejected.length)
})

test('upload never forwards a partial range sent under HTTP 200 or retries against Retry-After',async t=>{
  const headers={'content-type':'image/png','content-range':'bytes 0-1/12'}
  const replies=[new Response('ab',{headers}),new Response('ab',{headers:{...headers,'retry-after':'30'}})]
  const requests=[]
  t.mock.method(globalThis,'fetch',async url=>{requests.push(url);return replies.shift()})
  await assert.rejects(imageData('https://cdn.example/g.png'),/未传输完整|读取失败/)
  assert.equal(requests.length,2)
})

test('upload readers respect Retry-After when a successful response later stops streaming',async t=>{
  fixture(t,[])
  let requests=0
  t.mock.method(globalThis,'fetch',async()=>{
    requests++
    return new Response(new ReadableStream({start(c){c.error(new TypeError('closed'))}}),
      {headers:{'Content-Type':'image/png','Retry-After':'45'}})
  })
  await assert.rejects(imageData('https://cdn.example/photo.png'),/受限|稍后/)
  assert.equal(requests,1)
})

test('an upload source with a visible length mismatch must never reach the platform',async t=>{
  fixture(t,[])
  const headers={'content-type':'image/png','content-length':'5'}
  const replies=[new Response('ab',{headers}),new Response('whole',{headers})]
  t.mock.method(globalThis,'fetch',async()=>replies.shift())
  const image=await imageData('https://cdn.example/test.png')
  assert.equal(await image.text(),'whole')
  assert.equal(replies.length,0)
  const compressed=new Response('expanded',{headers:{...headers,'content-encoding':'br'}})
  replies.push(compressed)
  assert.equal(await (await imageData('https://cdn.example/test.png')).text(),'expanded')
})

test('large PNG metadata and a split animation control cannot turn an APNG into a still on upload',async t=>{
  const {annotatedPng}=await import('./fixturePng.mjs')
  const {frames}=fixture(t,[256])
  const url=bytes=>'data:image/png;base64,'+bytes.toString('base64')
  // acTL begins immediately after a 57-byte prefix plus comment text.
  for(const size of [256-57-13,256-57-2,256-57,65536-57-13,65536-57-2,65536-57,150001]){
    const bytes=annotatedPng(size)
    const original=await imageData(url(bytes),{portable:true,maxBytes:bytes.length})
    assert.deepEqual(Buffer.from(await original.arrayBuffer()),bytes)
    await assert.rejects(imageData(url(bytes),{maxBytes:bytes.length-1}),/丢失动画/)
    await assert.rejects(imageData(url(bytes),{maxSide:500}),/丢失动画/)
  }
  assert.equal(frames.length,0)
  const still=await imageData(url(annotatedPng(150000,false)),{maxBytes:1024})
  assert.equal(still.type,'image/jpeg')
  assert.equal(frames.length,1)
})

test('media metadata skips large PNG comments without decoding their contents and honors the actual first pixel boundary',async()=>{
  const {annotatedPng}=await import('./fixturePng.mjs')
  const {pictureAnimation}=await import('../extension/imageMetadata.mjs')
  for(const animated of [false,true]){
    const png=annotatedPng(2**20+17,animated)
    const tail=annotatedPng(2,true)
    const blob=new Blob([png,tail],{type:'image/png'})
    const slices=[]
    const read={size:blob.size,slice:(from,to)=>{slices.push([from,to]);return blob.slice(from,to)}}
    assert.equal(await pictureAnimation(read),animated)
    assert.equal(slices.length,2)
    assert.ok(slices[1][0]>2**20)
    assert.ok(slices.reduce((n,[a,b])=>n+b-a,0)<5*1024)
    assert.equal(await pictureAnimation(png.toString('base64')),animated)
  }
})

test('compatible AVIF brands are detected behind the generic container name without inspecting pixels',async t=>{
  const {imageType}=await import('../extension/imageMetadata.mjs')
  const {frames}=fixture(t,[1024])
  const image=Buffer.from('00000018667479706d696631000000006176696661766973','hex')
  const renamed='data:image/png;base64,'+image.toString('base64')
  assert.equal(imageType('image/png',image),'image/avif')
  assert.equal(imageType('application/octet-stream',image),'image/avif')
  await assert.rejects(imageData(renamed,{portable:true}),/丢失动画/)
  image.writeUInt32BE(16)
  assert.equal(imageType('application/octet-stream',image),'')
  assert.equal(frames.length,0)
})
