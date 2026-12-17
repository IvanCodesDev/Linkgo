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
