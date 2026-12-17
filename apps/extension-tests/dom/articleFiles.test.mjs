import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {canRestoreFile,canRestoreImage,digest,ensureFileService,repairFiles,restoreImages,resumeFileService,storeFile} from '../../studio/src/articleFiles.ts'

const origin='http://127.0.0.1:5176'
const active={scriptURL:origin+'/article-files.js'}
const path=data=>'/_linkgo/files/image/'+createHash('sha256').update(data).digest('hex')
const image=(data,name='原图.png')=>new File([data],name,{type:'image/png'})
function browser(t){
  const service=new EventTarget()
  service.controller=active
  const entries=new Map()
  const cache={
    writes:0,
    match:async key=>entries.get(key)?.clone(),
    put:async(key,response)=>{cache.writes++;entries.set(key,response)}
  }
  const storage={has:async name=>name==='linkgo-article-files-v1'&&entries.size>0,open:async()=>cache}
  for(const [target,key,value] of [[navigator,'serviceWorker',service],[globalThis,'location',new URL(origin)],[globalThis,'caches',storage]]){
    const previous=Object.getOwnPropertyDescriptor(target,key)
    Object.defineProperty(target,key,{value,configurable:true})
    t.after(()=>previous?Object.defineProperty(target,key,previous):Reflect.deleteProperty(target,key))
  }
  return {service,entries,cache}
}

test('existing media reattaches the local worker on startup and parallel requests wait for control',async t=>{
  const {service,entries}=browser(t)
  service.controller=null
  let calls=0
  let requested
  service.register=async script=>{
    calls++
    assert.equal(script,'/article-files.js')
    return {active:{postMessage:message=>{requested=message}}}
  }
  await resumeFileService()
  assert.equal(calls,0)
  entries.set(path('existing'),new Response('existing'))
  let ready=false
  const startup=resumeFileService().then(()=>{ready=true})
  const upload=storeFile(image('new'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1)
  assert.equal(requested,'linkgo:claim-files')
  assert.equal(ready,false)
  assert.equal(entries.size,1)
  service.controller=active
  service.dispatchEvent(new Event('controllerchange'))
  await startup
  assert.equal(await upload,path('new'))
  await resumeFileService()
  assert.equal(calls,1)
})

test('hung registration and failed activation do not lock later uploads',async t=>{
  const {service}=browser(t)
  service.controller=null
  t.mock.timers.enable({apis:['setTimeout']})
  service.register=()=>new Promise(()=>{})
  const pending=assert.rejects(ensureFileService(),/未就绪/)
  t.mock.timers.tick(8000)
  await pending
  service.register=()=>{throw Error('blocked')}
  await assert.rejects(ensureFileService(),/启动失败/)
  service.register=async()=>{service.controller=active}
  await ensureFileService()
})

test('local images share stable addresses across filenames but attachments retain download metadata',async t=>{
  const {entries,cache}=browser(t)
  assert.equal(await storeFile(image('a')),path('a'))
  assert.equal(await storeFile(image('a','改名.png')),path('a'))
  assert.equal(await storeFile(image('b')),path('b'))
  assert.equal(cache.writes,2)
  assert.equal(entries.get(path('a')).headers.get('content-type'),'image/png')
  const pdf=await storeFile(new File(['a'],'说明.pdf',{type:'application/pdf'}))
  assert.ok(pdf.startsWith('/_linkgo/files/file/'))
  assert.ok(entries.get(pdf).headers.get('content-disposition').includes(encodeURIComponent('说明.pdf')))
  assert.equal(canRestoreImage(pdf),false)
  await assert.rejects(storeFile(image('')),/文件为空/)
  cache.put=async()=>{throw new DOMException('full','QuotaExceededError')}
  await assert.rejects(storeFile(image('c')),{name:'QuotaExceededError',message:/存储空间不足/})
})

test('repair matches original bytes only, restores repeated references once and ignores unrelated files',async t=>{
  const {entries,cache}=browser(t)
  const legacy='/_linkgo/files/image/'+crypto.randomUUID()
  const missing=[legacy,'https://example.org/'+path('other'),path('a'),path('a'),path('b')]
  const files=[image('other'),image('a','改名.png'),image('a'),new File(['b'],'文件.txt',{type:'text/plain'}),image('b'),image('skip')]
  const progress=[]
  const matched=await restoreImages(missing,files,new AbortController().signal,n=>progress.push(n))
  assert.deepEqual(matched,[path('a'),path('b')])
  assert.deepEqual(progress,[1,2,3,4,5])
  assert.deepEqual([...entries.keys()],matched)
  assert.equal(cache.writes,2)
  assert.equal(await entries.get(path('b')).text(),'b')
  assert.deepEqual(await restoreImages([legacy],files,new AbortController().signal,()=>assert.fail()),[])
})

test('leaving the page while matching does not write stale files',async t=>{
  const {entries}=browser(t)
  const controller=new AbortController()
  await assert.rejects(restoreImages([path('a')],[image('a')],controller.signal,()=>controller.abort()),{name:'AbortError'})
  assert.equal(entries.size,0)
})

test('same-name replacements cannot overwrite cached attachments, repeated originals deduplicate and preserve metadata',async t=>{
  const {entries,cache}=browser(t)
  const pdf=new File(['report'],'记录.pdf',{type:'application/pdf'})
  const rename=new File([pdf],'另一个.pdf',{type:pdf.type})
  const similar=new File(['REPORT'],pdf.name,{type:pdf.type})
  const audio=new File(['song'],'音频.ogg',{type:'audio/ogg; codecs=opus'})
  const clip=new File(['song'],'视频.ogg',{type:'video/ogg'})
  const files=[pdf,rename,similar,audio,clip]
  const urls=[]
  for(const file of files){
    const url=await storeFile(file)
    assert.equal(canRestoreFile(url),true)
    assert.equal(await storeFile(file),url)
    urls.push(url)
  }
  assert.equal(new Set(urls).size,files.length)
  assert.equal(cache.writes,files.length)
  entries.clear()
  const signal=new AbortController().signal
  const missing=[urls[0],urls[3],urls[4],'/_linkgo/files/file/'+crypto.randomUUID()]
  assert.deepEqual(await repairFiles(missing,[rename,similar],signal,()=>{}),[])
  assert.equal(entries.size,0)
  const restored=await repairFiles(missing,[clip,pdf,audio],signal,()=>{})
  assert.deepEqual(restored,[urls[4],urls[0],urls[3]])
  assert.equal(entries.get(urls[3]).headers.get('Content-Type'),'audio/ogg')
  assert.equal(entries.get(urls[0]).headers.get('Content-Type'),'application/octet-stream')
  assert.ok(entries.get(urls[0]).headers.get('Content-Disposition').includes(encodeURIComponent(pdf.name)))
})

test('large file hashing stays compatible with existing SHA-256 and cancellation stops after the current slice',async()=>{
  const bytes=Buffer.alloc(5*1024*1024+173,0x86)
  bytes[bytes.length-1]=0x03
  const blob=new Blob([bytes])
  blob.arrayBuffer=()=>assert.fail('must not read entire file')
  assert.equal(await digest(blob),createHash('sha256').update(bytes).digest('hex'))
  const controller=new AbortController()
  let reads=0
  blob.slice=(start,end)=>{
    reads++
    controller.abort()
    return Blob.prototype.slice.call(blob,start,end)
  }
  await assert.rejects(digest(blob,controller.signal),{name:'AbortError'})
  assert.equal(reads,1)
})

test('cancelled uploads do not start a cache write while waiting for an existing key',async t=>{
  const {cache}=browser(t)
  const controller=new AbortController()
  cache.match=async()=>{controller.abort()}
  await assert.rejects(storeFile(image('cancel'),controller.signal),{name:'AbortError'})
  assert.equal(cache.writes,0)
})

test('adding an original again heals a corrupt same-size cached object while keeping the stable URL',async t=>{
  const {cache,entries}=browser(t)
  for(const original of [image('hello'),new File(['hello'],'讲义.pdf',{type:'application/pdf'})]){
    const url=await storeFile(original)
    const before=cache.writes
    entries.set(url,new Response('other',{headers:entries.get(url).headers}))
    assert.equal(await storeFile(original),url)
    assert.equal(cache.writes,before+1)
    assert.equal(await entries.get(url).clone().text(),'hello')
    assert.equal(await storeFile(original),url)
    assert.equal(cache.writes,before+1)
  }
})
