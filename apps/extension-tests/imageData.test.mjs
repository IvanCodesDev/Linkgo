import test from 'node:test'
import assert from 'node:assert/strict'
import {imageData} from '../extension/imageData.js'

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
  t.mock.method(globalThis,'fetch',async(url,options)=>{read.push(options.signal);return responses.shift()})
  for(const first of [
    {ok:true,blob:async()=>{throw new TypeError('network stream closed')}},
    new Response('part',{status:206,headers}),new Response('',{headers})
  ]){
    responses.push(first,new Response('whole',{headers}))
    const image=await imageData('https://cdn.example/image.png')
    assert.equal(await image.text(),'whole')
    assert.equal(read.at(-1),read.at(-2))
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
  assert.equal((await imageData(png,{portable:true})).type,'image/png')
  assert.equal(frames.length,0)
  const still=data('webp','524946462000000057454250565038580a00000010')
  assert.equal((await imageData(still,{portable:true})).type,'image/png')
  assert.equal(frames.length,1)
})
