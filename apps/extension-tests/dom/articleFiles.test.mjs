import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {canRestoreFile,canRestoreImage,digest,ensureFileService,existingFileCache,repairFiles,restoreImages,resumeFileService,storeFile} from '../../studio/src/articleFiles.ts'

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

// Exercise the actual worker and Cache API response objects without installing
// a registration or touching the browser's normal profile.
function localWorker(t){
  const {entries,cache}=browser(t)
  const listeners={}
  const self={location:new URL(origin),addEventListener:(type,fn)=>{listeners[type]=fn}}
  const worker=readFileSync(new URL('../../studio/public/article-files.js',import.meta.url),'utf8')
  runInNewContext(worker,{self,URL,Response,Headers,caches,setTimeout:fn=>queueMicrotask(fn)})
  cache.match=async url=>entries.get(new URL(url,origin).pathname)?.clone()
  function request(path,range,method='GET',signal){
    let pending
    listeners.fetch({request:new Request(new URL(path,origin),{method,signal,headers:range?{Range:range}:{}}),
      respondWith(value){pending=value}})
    return pending
  }
  return {entries,cache,request}
}

test('local worker never serves partial cache entries as full files or turns them into successful seeks',async t=>{
  const {entries,request,cache}=localWorker(t)
  const key='/_linkgo/files/video/old-clip'
  for(const entry of [
    new Response('bad',{status:206}),
    new Response('bad',{headers:{'Content-Range':'bytes 2-4/100'}}),
    new Response('bad',{headers:{'Content-Range':''}}),
    new Response('bad',{headers:{'Content-Length':'30'}}),
    new Response('bad',{headers:{'Content-Length':'3.0'}}),
    new Response(''),
    new Response('temporary',{status:503}),
    new Response('accepted',{status:202})
  ]){
    entries.set(key,entry)
    for(const range of [undefined,'bytes=0-1']){
      const response=await request(key,range)
      assert.equal(response.status,422)
      assert.equal(response.headers.has('Content-Range'),false)
      assert.equal(response.headers.get('Cache-Control'),'no-store')
    }
    assert.equal(entries.get(key),entry)
  }
  cache.match=async()=>{throw new Error('cache unavailable')}
  assert.equal((await request(key)).status,503)
})

test('local worker reopens a transiently interrupted cache once for preview, metadata and range reads',async t=>{
  const {cache,request}=localWorker(t)
  const key='/_linkgo/files/video/clip'
  const headers={'Content-Type':'video/mp4','Content-Length':'6','Content-Security-Policy':'sandbox'}
  for(const [failure,range,method,status,body] of [
    ['open',undefined,'GET',200,'abcdef'],
    ['match',undefined,'HEAD',200,''],
    ['body','bytes=1-3','GET',206,'bcd']
  ]){
    let attempts=0
    caches.open=async()=>{
      attempts++
      if(failure==='open'&&attempts===1)throw new DOMException('starting','AbortError')
      return cache
    }
    cache.match=async url=>{
      assert.equal(url,origin+key)
      if(failure==='match'&&attempts===1)throw new TypeError('interrupted')
      const data=failure==='body'&&attempts===1?
        new ReadableStream({start(c){c.error(new TypeError('closed'))}}):'abcdef'
      return new Response(data,{headers})
    }
    const response=await request(key,range,method)
    assert.equal(response.status,status,failure)
    assert.equal(attempts,2)
    assert.equal(response.headers.get('Content-Security-Policy'),'sandbox')
    if(range)assert.equal(response.headers.get('Content-Range'),'bytes 1-3/6')
    assert.equal(await response.text(),body)
  }
})

test('cancelled, denied, missing and damaged local files never cause repeated reads',async t=>{
  const {cache,request}=localWorker(t)
  for(const [issue,status,attempts] of [['aborted',503,1],['denied',503,1],['missing',404,1],['broken',422,1],['offline',503,2]]){
    const controller=new AbortController()
    let count=0
    cache.match=async()=>{
      count++
      if(issue==='denied')throw new DOMException('denied','SecurityError')
      if(issue==='missing')return undefined
      if(issue==='broken')return new Response('ab',{headers:{'Content-Length':'4'}})
      if(issue==='aborted')controller.abort()
      throw new DOMException('offline','AbortError')
    }
    const response=await request(path('abcd'),undefined,'GET',controller.signal)
    assert.equal(response.status,status,issue)
    assert.equal(count,attempts,issue)
    assert.equal(response.headers.get('Cache-Control'),'no-store')
  }
})

test('local worker supports metadata requests, media seeks and repaired originals without leaking other routes',async t=>{
  const {entries,request}=localWorker(t)
  const key='/_linkgo/files/video/old-clip'
  assert.equal(request('/article-files.js'),undefined)
  assert.equal(request('https://other.invalid'+key),undefined)
  assert.equal((await request(key)).status,404)
  entries.set(key,new Response('abcdef',{headers:{'Content-Type':'video/mp4','Content-Security-Policy':'sandbox'}}))
  assert.equal((await request(key,undefined,'POST')).status,405)
  const head=await request(key,undefined,'HEAD')
  assert.equal(head.status,200)
  assert.equal(head.headers.get('Content-Length'),'6')
  assert.equal(head.body,null)
  assert.equal(await (await request(key)).text(),'abcdef')
  for(const [range,text,span] of [['bytes=2-3','cd','2-3'],['bytes=-2','ef','4-5'],['bytes=4-','ef','4-5'],
    ['bytes=3-999','def','3-5'],['BYTES=0-0','a','0-0']]){
    const res=await request(key,range)
    assert.equal(res.status,206)
    assert.equal(res.headers.get('Content-Range'),'bytes '+span+'/6')
    assert.equal(res.headers.get('Content-Length'),String(text.length))
    assert.equal(res.headers.get('Accept-Ranges'),'bytes')
    assert.equal(res.headers.get('Content-Security-Policy'),'sandbox')
    assert.equal(res.headers.get('Content-Type'),'video/mp4')
    assert.equal(await res.text(),text)
  }
  for(const range of ['bytes=6-','bytes=4-2','bytes=-0','bytes=-','bytes=0-1,3-4']){
    const res=await request(key,range)
    assert.equal(res.status,416)
    assert.equal(res.headers.get('Content-Range'),'bytes */6')
  }
  const pdf=await storeFile(new File(['original'],'报告.pdf',{type:'application/pdf'}))
  const res=await request(pdf)
  assert.match(res.headers.get('Content-Disposition'),/attachment/)
  assert.equal(res.headers.get('X-Content-Type-Options'),'nosniff')
  assert.equal(await res.text(),'original')
})

test('adding a photo again replaces cached bytes with an empty range header',async t=>{
  const {entries,cache}=browser(t)
  const file=image('photo')
  const key=await storeFile(file)
  const headers=new Headers(entries.get(key).headers)
  headers.set('Content-Range','')
  entries.set(key,new Response(file,{headers}))
  assert.equal(await storeFile(file),key)
  assert.equal(cache.writes,2)
  assert.equal(entries.get(key).headers.has('Content-Range'),false)
})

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

for(const failure of ['open','match'])test('a cold '+failure+' during local import reopens the cache once and keeps the exact original',async t=>{
  const {cache,entries}=browser(t)
  const original=image('local original')
  const url=await storeFile(original)
  let opens=0
  const open=caches.open
  caches.open=async name=>{
    if(++opens===1){
      if(failure==='open')throw new DOMException('waking up','UnknownError')
      return {match:async()=>{throw new TypeError('disconnected')}}
    }
    return open(name)
  }
  assert.equal(await storeFile(original),url)
  assert.equal(opens,2)
  assert.equal(cache.writes,1)
  assert.equal(await entries.get(url).clone().text(),'local original')
})

test('a cancelled, denied or repeatedly interrupted local import does not start a write',async t=>{
  const {cache}=browser(t)
  for(const issue of ['denied','cancelled','offline']){
    const controller=new AbortController()
    let reads=0
    cache.match=async()=>{
      reads++
      if(issue==='denied')throw new DOMException('restricted','SecurityError')
      if(issue==='cancelled')controller.abort()
      throw new DOMException('lost','AbortError')
    }
    await assert.rejects(storeFile(image(issue),controller.signal),issue==='cancelled'?{name:'AbortError'}:/无法保存本地文件/)
    assert.equal(reads,issue==='offline'?2:1)
    assert.equal(cache.writes,0)
  }
})

test('a lost local import acknowledgement verifies the complete content without writing twice',async t=>{
  const {entries,cache}=browser(t)
  const put=cache.put
  let mode,calls=0
  cache.put=async(key,response)=>{
    calls++
    if(mode==='missing')throw new DOMException('disconnected','NetworkError')
    if(mode==='changed')response=new Response('other',{headers:response.headers})
    if(mode==='partial')response=new Response('short',{headers:response.headers,status:206})
    if(mode==='wrong-name')response.headers.set('Content-Disposition',"attachment; filename*=UTF-8''other.pdf")
    await put(key,response)
    throw new DOMException('lost response','AbortError')
  }
  for(mode of ['missing','partial','changed','wrong-name']){
    const file=mode==='wrong-name'?new File(['hello'],'name.pdf',{type:'application/pdf'}):image(mode==='partial'?'short':'hello')
    await assert.rejects(storeFile(file),/无法保存本地文件/)
    entries.clear()
  }
  mode='saved'
  assert.equal(await storeFile(image('hello')),path('hello'))
  assert.equal(calls,5)
  assert.equal(await entries.get(path('hello')).clone().text(),'hello')
})

test('cancelled uploads do not start a cache write while waiting for an existing key',async t=>{
  const {cache}=browser(t)
  const controller=new AbortController()
  cache.match=async()=>{controller.abort()}
  await assert.rejects(storeFile(image('cancel'),controller.signal),{name:'AbortError'})
  assert.equal(cache.writes,0)
})

test('cancelling during a cache write reports cancellation but leaves shared bytes usable on retry',async t=>{
  const {cache,entries}=browser(t)
  const controller=new AbortController()
  const put=cache.put
  cache.put=async(key,response)=>{
    await put(key,response)
    controller.abort()
  }
  const file=image('shared original')
  await assert.rejects(storeFile(file,controller.signal),{name:'AbortError'})
  const key=path('shared original')
  assert.equal(await entries.get(key).clone().text(),'shared original')
  assert.equal(await storeFile(file),key)
  assert.equal(cache.writes,1)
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


test('extension editor keeps portable file paths through cache inventory, preview and export',async t=>{
  const {service,entries,cache}=browser(t)
  const base='chrome-extension://egkcbefkcbmbenjgccnggaadcpfejplj'
  Object.defineProperty(globalThis,'location',{value:{protocol:'chrome-extension:',origin:base},configurable:true})
  service.controller={scriptURL:base+'/bundledWorker.js'}
  cache.keys=async()=>[...entries.keys()].map(key=>new Request(key))
  const path=await storeFile(image('cached bytes'))
  assert.match(path,/^\/_linkgo\/files\/image\/[a-f0-9]{64}$/)
  assert.deepEqual([...entries.keys()],['https://linkgo.invalid'+path])
  const reader=await existingFileCache()
  const [req]=await reader.keys()
  assert.equal(req.url,base+path)
  assert.equal(await (await reader.match(path)).text(),'cached bytes')
  assert.equal(await (await reader.match(req)).text(),'cached bytes')
  const listeners={}
  const self={location:{protocol:'chrome-extension:',origin:base},addEventListener:(type,fn)=>{listeners[type]=fn}}
  // Node's URL implementation treats the browser-only scheme as an opaque origin.
  class ExtensionURL extends URL{get origin(){return this.protocol==='chrome-extension:'?this.protocol+'//'+this.host:super.origin}}
  const worker=readFileSync(new URL('../../studio/public/article-files.js',import.meta.url),'utf8')
  runInNewContext(worker,{self,URL:ExtensionURL,Response,Headers,caches})
  let response
  listeners.fetch({request:req,respondWith:promise=>{response=promise}})
  assert.equal(await (await response).text(),'cached bytes')
})

test('a mislabeled photo pasted into the editor shares the corrected record and never replaces a valid GIF with PNG metadata',async t=>{
  const {cache,entries}=browser(t)
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
  const key=await storeFile(new File([gif],'图.gif',{type:'image/gif'}))
  assert.equal(key,await storeFile(image(gif)))
  assert.equal(cache.writes,1)
  const response=entries.get(key)
  assert.equal(response.headers.get('content-type'),'image/gif')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),gif)
  await assert.rejects(storeFile(image('<html><title>登录</title>')),/图片/)
  assert.equal(cache.writes,1)
})

test('original image repair recognizes untyped raster files by bytes and retains exact legacy attachment identities',async t=>{
  const {entries}=browser(t)
  const bytes=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
  const loose=new File([bytes],'动图.jfif',{type:'application/octet-stream'})
  const legacy=await storeFile(loose)
  assert.match(legacy,/^\/_linkgo\/files\/file\//)
  entries.clear()
  const unmatched=new File(['<html>error</html>'],'伪图片.png')
  const repair=async(missing,files)=>repairFiles(missing,files,new AbortController().signal,()=>{})
  const found=await repair([legacy,path(bytes),path('<html>error</html>')],[unmatched,loose])
  assert.deepEqual(new Set(found),new Set([legacy,path(bytes)]))
  assert.equal(entries.size,2)
  assert.equal(entries.get(legacy).headers.get('content-type'),'application/octet-stream')
  assert.equal(entries.get(path(bytes)).headers.get('content-type'),'image/gif')
  assert.deepEqual(Buffer.from(await entries.get(path(bytes)).arrayBuffer()),bytes)
  entries.clear()
  assert.deepEqual(await repair([path(bytes)],[new File([bytes],'动图.png',{type:'image/png'})]),[path(bytes)])
  assert.equal(entries.get(path(bytes)).headers.get('content-type'),'image/gif')
})
