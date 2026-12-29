import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {hooks,studio} from './studioHooks.mjs'

after(()=>hooks.deregister())
const {zipSync,strToU8,ZipPassThrough}=studio('fflate')
const {storedArchive}=await import('../../studio/src/storedArchive.ts')
const signal=new AbortController().signal
const validate=name=>{if(name.split('/').some(item=>item==='..'))throw Error('路径不合法')}
const read=(data,mode='article')=>storedArchive(new Blob([data]),signal,8,validate,mode)
const view=data=>new DataView(data.buffer,data.byteOffset,data.byteLength)

function unicodeName(original,unicode){
  const check=new ZipPassThrough('name')
  check.ondata=()=>{}
  check.push(strToU8(original),true)
  const text=strToU8(unicode),extra=new Uint8Array(5+text.length)
  extra[0]=1
  view(extra).setUint32(1,check.crc,true)
  extra.set(text,5)
  return extra
}

test('ZIP matches legacy Unicode paths by name CRC and rejects conflicting or unsafe aliases',async()=>{
  const source='img/1.png',name='img/图 一.png'
  const legacy=unicodeName(source,name)
  const image=(bytes,extra={})=>zipSync({[source]:[strToU8('image'),{extra:{0x7075:bytes}}],...extra},{level:0})
  const entries=await read(image(legacy))
  assert.deepEqual([...entries.keys()],[name])
  assert.equal(await entries.get(name).text(),'image')
  assert.deepEqual([...(await read(image(unicodeName('old',name)))).keys()],[source])
  await assert.rejects(read(image(legacy,{[name]:strToU8('other')})))
  await assert.rejects(read(image(unicodeName(source,'../x.png'))))
  const conflict=image(legacy)
  // Change only the local Unicode alias, not the raw name.
  conflict[30+source.length+4+5+4]=50
  await assert.rejects(read(conflict))
  await assert.rejects(read(image(legacy),'library'))
})

test('central directory order is independent of physical order, overlapping records remain invalid',async()=>{
  const data=zipSync({'a.md':strToU8('A'),'b.png':strToU8('B')},{level:0})
  const start=view(data).getUint32(data.length-6,true),split=start+46+4
  const swapped=data.slice()
  swapped.set(data.slice(split,-22),start)
  swapped.set(data.slice(start,split),start+46+5)
  const entries=await read(swapped)
  assert.deepEqual([...entries.keys()],['a.md','b.png'])
  assert.equal(await entries.get('b.png').text(),'B')
  await assert.rejects(read(swapped,'library'))
  for(const pos of [0,1,34,36,0xffffffff]){
    const broken=swapped.slice()
    view(broken).setUint32(start+42,pos,true)
    await assert.rejects(read(broken))
  }
})

test('small Python streaming and seekable archives with ZIP64 local headers keep verified sizes and CRCs',async()=>{
  // zipfile.ZipFile with ZIP_DEFLATED and .open(info,"w",force_zip64=True).
  const fixtures=[
    'UEsDBBQAAAAIAAAAIQBaDa7lHQAAABsAAAAJABQAc291cmNlLm1kAQAQABsAAAAAAAAAHQAAAAAAAABTVihOzC3ISeXiUozOz0uN1SjIyC/J18sqSNcEAFBLAwQUAAAACAAAACEAGIS3FAcAAAAFAAAACQAUAHBob3RvLmpwZwEAEAAFAAAAAAAAAAcAAAAAAAAAK8jIL8kHAFBLAQIUABQAAAAIAAAAIQBaDa7lHQAAABsAAAAJAAAAAAAAAAAAAACAAQAAAABzb3VyY2UubWRQSwECFAAUAAAACAAAACEAGIS3FAcAAAAFAAAACQAAAAAAAAAAAAAAgAFYAAAAcGhvdG8uanBnUEsFBgAAAAACAAIAbgAAAJoAAAAAAA==',
    'UEsDBBQACAAIAAAAIQAAAAAAAAAAAAAAAAAJABQAc291cmNlLm1kAQAQAAAAAAAAAAAAAAAAAAAAAABTVihOzC3ISeXiUozOz0uN1SjIyC/J18sqSNcEAFBLBwhaDa7lHQAAAAAAAAAbAAAAAAAAAFBLAwQUAAgACAAAACEAAAAAAAAAAAAAAAAACQAUAHBob3RvLmpwZwEAEAAAAAAAAAAAAAAAAAAAAAAAK8jIL8kHAFBLBwgYhLcUBwAAAAAAAAAFAAAAAAAAAFBLAQIUABQACAAIAAAAIQBaDa7lHQAAABsAAAAJAAAAAAAAAAAAAACAAQAAAABzb3VyY2UubWRQSwECFAAUAAgACAAAACEAGIS3FAcAAAAFAAAACQAAAAAAAAAAAAAAgAFwAAAAcGhvdG8uanBnUEsFBgAAAAACAAIAbgAAAMoAAAAAAA==',
  ]
  for(const s of fixtures){
    const bytes=new Uint8Array(Buffer.from(s,'base64'))
    const content=await read(bytes)
    assert.equal(await content.get('source.md').text(),'# sample\n\n![one](photo.jpg)')
    assert.equal(await content.get('photo.jpg').text(),'photo')
    await assert.rejects(read(bytes,'library'))
    const bad=bytes.slice()
    const first=30+view(bad).getUint16(26,true)+4
    bad[first+4]=1
    await assert.rejects(read(bad))
  }
})
