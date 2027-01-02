import test from 'node:test'
import assert from 'node:assert/strict'
import {articlePicturePlan,imageData,expandTaskPictures} from '../extension/imageData.js'
import {createHash} from 'node:crypto'
import {runInNewContext} from 'node:vm'
import {uploadCto} from '../extension/upload51cto.js'
import {oscRequest} from '../extension/oschinaDraft.js'
import {primebotEditor} from '../extension/primebotDraft.js'

const key='linkgoasset'+'a'.repeat(32)
const tag='<img alt="sample" src="'+key+'">'
const literal='![demo]('+key+')'
const hosted='https://example.org/new.png'
const urls=new Map([[key,hosted]])
const planFor=(markdown,html=tag)=>articlePicturePlan('测试',{html,markdown,images:[{marker:key}]})
for(const [name,prefix] of Object.entries({
  fenced:'~~~md\n'+literal+'\n~~~',
  listFence:'12. ~~~md\n    '+literal+'\n    ~~~',
  indentedListCode:'- item\n\n      '+literal,
  tableSample:'<table><tr><td>'+literal+'</td></tr></table>',
  quoted:'> \x60\x60\x60html\r\n> '+tag+'\r\n> \x60\x60\x60',
  indent:'    '+literal,
  inline:'\x60'+literal+'\x60',
  multiline:'示例 \x60\x60开头\n'+tag+' '+literal+'\x60\x60 结束',
  escaped:'\\'+literal,
  escapedTag:'\\'+tag,
  comment:'<!-- '+tag+' '+literal+' -->',
  raw:'<pre><code>'+literal+'</code></pre>',
  attribute:'<div data-label="'+literal+'">正文</div>',
  title:'[网址](https://example.org/ "'+literal+'")',
  link:'[图示]('+key+')'
})){
  test('literal image syntax in '+name+' cannot supply an attachment or steal one from the next paragraph',()=>{
    assert.throws(()=>planFor(prefix,''),/图片位置/)
    const markdown=prefix+'\r\n\r\n'+literal
    const plan=planFor(markdown)
    assert.deepEqual(plan.order,[key])
    assert.equal(plan(urls).markdown,prefix+'\r\n\r\n'+literal.replace(key,hosted))
  })
}

test('unclosed image destinations and stray brackets cannot stand in for an uploaded file',()=>{
  for(const target of [key+' ','<'+key+')',key+'>)',key+' text)',key+' "title)',key+'\n\n)']){
    assert.throws(()=>planFor('![alt]('+target),/不一致/,target)
  }
})

test('valid image destinations survive nested labels, code spans, escaped characters and titles',()=>{
  for(const syntax of ['\\\\'+literal,'sample \x60 '+literal,'1. Intro\n\n    '+literal,
    '\x60\x60\x60inline\x60\x60\x60 '+literal,'- intro\n  details\n\n    '+literal,
    '> ~~~md\n> code\n'+literal,'- ~~~md\n  code\n\n'+literal,
    'foo\x60\n'+literal+'\n# title\x60','text \x60 '+literal+'\n~~~txt\n\x60\n~~~',
    '<table><tr><td>\x60</td><td>'+tag+'</td><td>\x60</td></tr></table>',
    '![text [nested] label](<'+key+'> "hello")','![label \x60]\x60]('+key+' (a title))',
    '![line\r\ncaption]('+key+' "a \\"quoted\\" title")',"![alt]("+key+" 'title words')",
    '[![photo]('+key+')](https://example.org/)','<table><tr><td><img alt="a > b"\r\nsrc="'+key+'"></td></tr></table>']){
    const result=planFor(syntax)(urls)
    assert.equal(result.markdown,syntax.replace(key,hosted),syntax)
  }
})

for(const [platform,url,fn] of [
  ['51cto','https://blog.51cto.com/blogger/publish',uploadCto],
  ['oschina','https://my.oschina.net/',oscRequest],
  ['primebot','https://dev.primebot.com/submit/article',primebotEditor],
])for(const native of [false,true]){
  test(platform+' uploads a large local picture without a per-byte JS array, native='+native,async()=>{
    const image=Buffer.alloc(2*1024*1024+1)
    for(let i=0;i<image.length;i++)image[i]=i%251
    const data='data:image/png;base64,'+image.toString('base64')
    const files=[]
    const hosted='https://cdn.example/picture.png'
    class Bytes extends Uint8Array{
      static from(input,...args){
        assert.notEqual(typeof input,'string','avoid expanding every byte into an iterator element')
        return super.from(input,...args)
      }
    }
    Bytes.fromBase64=native?input=>new Bytes(Buffer.from(input,'base64')):undefined
    const writer=runInNewContext('('+fn.toString()+')',{
      URL,URLSearchParams,File,Blob,FormData,AbortSignal,crypto,Uint8Array:Bytes,
      location:new URL(url),atob:native?()=>assert.fail('use the native base64 decoder'):atob,
      window:{__QIYUAN_USER__:{userId:'author'},__QIYUAN_API__:async(_path,{body})=>{
        files.push(body.get('file'))
        return {code:200,data:{url:hosted}}
      }},
      fetch:async(path,{body})=>{
        if(path==='/getUploadSign')return Response.json({code:0,data:{sign:'test'}})
        if(path==='/getUploadConfig')return Response.json({code:0,data:{url:'https://example.org/upload',
          fields:{key:'img/photo.png',policy:'fixture','x-amz-signature':'fixture'}}})
        files.push(body.get('file'))
        return Response.json({success:true,result:{url:hosted}})
      },
    })
    const result=platform==='51cto'?await writer(data,0):
      await writer(platform==='oschina'?'image':'upload',{data,index:1,marker:'photo'})
    assert.ok(result.url||result.src,result.error)
    assert.equal(files.length,1)
    assert.equal(files[0].type,'image/png')
    assert.deepEqual(Buffer.from(await files[0].arrayBuffer()),image)
  })
}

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

test('a cold local read is retried once inside the shared worker lookup without sending the key to a server',async t=>{
  fixture(t,[])
  const cachedHash=createHash('sha256').update('picture').digest('hex')
  const row={cachedHash,source:'',marker:'body'}
  const job={images:[row,{...row,marker:'cover'}]}
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network fallback'))
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  t.after(()=>{delete globalThis.caches})
  for(const failure of ['open','match','body','offline','denied','missing','changed']){
    let attempts=0
    globalThis.caches={open:async()=>{
      attempts++
      if(failure==='open'&&attempts===1)throw new DOMException('cold cache','AbortError')
      if(failure==='denied')throw new DOMException('secret','SecurityError')
      return {match:async key=>{
        assert.equal(key,'https://linkgo.invalid/_linkgo/files/image/'+cachedHash)
        if(failure==='missing')return undefined
        if(failure==='match'&&attempts===1||failure==='offline')throw new TypeError('secret '+key)
        const bytes=failure==='body'&&attempts===1?
          new ReadableStream({start(controller){controller.error(new TypeError('closed'))}}):
          failure==='changed'?'different':'picture'
        return new Response(bytes,{headers:{'Content-Type':'image/png'}})
      }}
    }}
    const results=await Promise.allSettled([expandTaskPictures(job),expandTaskPictures(job)])
    assert.equal(attempts,['denied','missing','changed'].includes(failure)?1:2,failure)
    for(const result of results){
      if(['open','match','body'].includes(failure)){
        assert.equal(result.status,'fulfilled',failure)
        const [body,cover]=result.value.images
        assert.equal(await body.source.text(),'picture')
        assert.equal(body.source,cover.source)
        assert.ok(!('cachedHash' in body))
      }else{
        assert.equal(result.status,'rejected')
        assert.match(result.reason.message,failure==='offline'?/本机图片读取中断/:
          failure==='denied'?/无法访问本机图片/:/本机图片缺失或已损坏/)
        assert.doesNotMatch(result.reason.message,/secret|https:|[a-f0-9]{64}/)
      }
    }
  }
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

test('cold HTTP 500 reads recover within one deadline while denial and backoff never trigger a second fetch',async t=>{
  fixture(t,[])
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  const queue=[],calls=[]
  t.mock.method(globalThis,'fetch',async(_,options)=>{calls.push(options);return queue.shift()})
  const source='https://cdn.example/one.png'
  queue.push(new Response('busy',{status:500}),new Response('ok',{headers:{'content-type':'image/png'}}))
  assert.equal(await (await imageData(source)).text(),'ok')
  assert.equal(calls.length,2)
  assert.equal(calls[0].signal,calls[1].signal)
  assert.equal(calls[1].cache,'reload')
  for(const status of [401,403,429,500]){
    const count=calls.length
    queue.push(new Response('denied',{status,headers:status===500?{'Retry-After':'90'}:{}}))
    await assert.rejects(imageData(source),new RegExp('HTTP '+status))
    assert.equal(calls.length,count+1)
  }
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

test('blocked data URL reads decode canonical local raster bytes without another fetch or losing GIF animation',async t=>{
  const {frames}=fixture(t,[])
  let attempts=0
  t.mock.method(globalThis,'fetch',async()=>{
    attempts++
    throw new TypeError('Failed to fetch')
  })
  const run=async()=>{
    const png=Buffer.concat([Buffer.from(pngBytes,'base64'),Buffer.alloc(300000,17)])
    for(const [payload,type] of [[png.toString('base64'),'image/png'],[gifBytes,'image/gif']]){
      const result=await imageData('data:image/png;base64,'+payload,{portable:true})
      assert.equal(result.type,type)
      assert.equal(Buffer.from(await result.arrayBuffer()).toString('base64'),payload)
    }
  }
  await run()
  if(Uint8Array.fromBase64)t.mock.property(Uint8Array,'fromBase64',undefined)
  else{
    Uint8Array.fromBase64=block=>new Uint8Array(Buffer.from(block,'base64'))
    t.after(()=>{delete Uint8Array.fromBase64})
  }
  await run()
  assert.deepEqual(frames,[])
  for(const bad of ['%%%','',Buffer.from('<html>login</html>').toString('base64'),pngBytes+'A']){
    await assert.rejects(imageData('data:image/png;base64,'+bad),/原图/)
  }
  assert.equal(attempts,8)
  t.mock.method(globalThis,'createImageBitmap',async()=>{throw Error('invalid raster')})
  await assert.rejects(imageData('data:image/png;base64,iVBORw0KGgo='),/本机原图读取失败/)
  assert.equal(attempts,9)
})

test('interrupted network streams recover once, retain their deadline and honor a retry delay',async t=>{
  fixture(t,[])
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  const headers={'content-type':'image/png'}
  const reads=[]
  const queue=[]
  t.mock.method(globalThis,'fetch',async(_url,options)=>{reads.push(options);return queue.shift()()})
  const broken=name=>()=>{throw new DOMException('connection interrupted',name)}
  const read=()=>imageData('https://cdn.example/image.png')
  for(const error of ['NetworkError','AbortError','NotReadableError']){
    queue.push(broken(error),()=>new Response('whole',{headers}))
    assert.equal(await (await read()).text(),'whole')
    assert.equal(reads.at(-1).signal,reads.at(-2).signal)
  }
  queue.push(()=>({ok:true,headers:new Headers({'Retry-After':'4'}),blob:broken('AbortError')}))
  await assert.rejects(read(),/受限/)
  assert.equal(reads.length,7)
})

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
