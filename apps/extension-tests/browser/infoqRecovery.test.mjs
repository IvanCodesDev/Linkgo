import test from 'node:test'
import assert from 'node:assert/strict'
import {origin,draft,article,photo,writer,infoqSite} from './infoqWriter.mjs'
import {browserWriter} from './browserHarness.mjs'

test('InfoQ / Tiptap completes consecutive frame-bound previews within one visible phase',async t=>{
  const {deliver,pictures,events,visits,page,assertHealthy}=await writer(t,{needsFrame:true,bundled:true})
  const order=[0,1,2,3]
  const result=await deliver(article('<h2>连续多图</h2>'+order.map(i=>'<p>第 '+i+' 段</p>'+photo(i)).join('')+
    '<p>尾段</p>',pictures.slice(0,order.length)),65000)
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload).reverse(),order)
  assert.ok(events.filter(e=>'replaced' in e).every(e=>!e.hidden))
  assert.equal(events.filter(e=>e.visibility==='visible').length,1)
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(Array.from(events.at(-1).opened.matchAll(/image-(\d+)\.png/g),m=>Number(m[1])),order)
  assert.equal(await page.evaluate(()=>document.hidden),false)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

test('InfoQ / two separate hidden preview stalls in a 15-image article keep the same draft and one upload per slot',async t=>{
  const {deliver,pictures,events,visits,page,assertHealthy}=await writer(t,{frameSlots:[14,10],delayedSlot:13,bundled:true})
  const order=Array.from({length:15},(_,i)=>i)
  const html=order.map(i=>'<p>段落 '+i+'</p>'+photo(i)).join('')+'<p>结尾</p>'
  const result=await deliver(article(html,pictures.slice(0,15)),155000)
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload).reverse(),order)
  assert.equal(events.filter(e=>e.visibility==='visible').length,2)
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(Array.from(events.at(-1).opened.matchAll(/image-(\d+)\.png/g),m=>Number(m[1])),order)
  assert.equal(await page.evaluate(()=>document.hidden),false)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

test('InfoQ / the eleventh of fifteen photos becomes available only when the native preview is scrolled into view',async t=>{
  const {deliver,pictures,events,visits,assertHealthy}=await writer(t,{lazySlot:10,bundled:true})
  const order=Array.from({length:15},(_,i)=>i)
  const html=order.map(i=>'<p>段落 '+i+'</p>'+photo(i)).join('')+'<p>结尾</p>'
  const result=await deliver(article(html,pictures.slice(0,15)),115000)
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(events.filter(e=>'visited' in e).map(e=>e.visited),[10])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload).reverse(),order)
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(Array.from(events.at(-1).opened.matchAll(/image-(\d+)\.png/g),m=>Number(m[1])),order)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

test('InfoQ / plain blob previews without lazy attributes wait for their own viewport only',async t=>{
  const {deliver,pictures,events,visits,assertHealthy}=await writer(t,{viewportSlots:[3,1],bundled:true})
  const order=[0,1,2,3,4]
  const html=order.map(i=>'<p>段落 '+i+'</p>'+photo(i)).join('')+'<p>结束</p>'
  const result=await deliver(article(html,pictures.slice(0,5)),130000)
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(events.filter(e=>'visited' in e).map(e=>e.visited),[3,1])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload).reverse(),order)
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

test('InfoQ / a hidden data URL preview waits for its own viewport without pasting twice',async t=>{
  const {deliver,pictures,events,visits,assertHealthy}=await writer(t,{viewportSlots:[1],dataPreviewSlot:1,bundled:true})
  const html='<p>开头</p>'+photo(0)+'<p>甲</p>'+photo(1)+photo(2)+'<p>结尾</p>'
  const result=await deliver(article(html,pictures.slice(0,3)),45000)
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,visits}))
  assert.deepEqual(events.filter(e=>'visited' in e).map(e=>e.visited),[1])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[2,1,0])
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.match(events.at(-1).opened,/开头.*image-0\.png.*甲.*image-1\.png.*image-2\.png.*结尾/s)
  assert.doesNotMatch(events.at(-1).opened,/data:image|blob:/)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

for(const location of ['local','CSDN'])
test('InfoQ / a single BMP cannot switch a mixed manuscript to inline data URLs: '+location,async t=>{
  // Real 24-bit bitmap, 129 pixels wide like the second test photo.
  const pixels=388*120
  const bmp=Buffer.alloc(54+pixels)
  bmp.write('BM')
  for(const [offset,value] of [[2,bmp.length],[10,54],[14,40],[18,129],[22,120],[34,pixels]])
    bmp.writeUInt32LE(value,offset)
  bmp.writeUInt16LE(1,26)
  bmp.writeUInt16LE(24,28)
  bmp.fill(128,54)
  let reads=0
  const cdn='https://img-blog.csdnimg.cn'
  const {deliver,pictures,events,visits,assertHealthy}=await browserWriter(t,{
    ...infoqSite({bundled:true}),otherSites:[{origin:cdn,pages:()=>'',api:()=>{
      reads++
      return {type:'image/bmp',text:bmp}
    }}]})
  pictures[1].source=location==='local'?'data:image/bmp;base64,'+bmp.toString('base64'):cdn+'/original.bmp'
  const html='<p>开头</p>'+photo(0)+photo(1)+'<p>正文</p>'+photo(1)+photo(2)+'<p>结尾</p>'
  const result=await deliver(article(html,pictures.slice(0,3)))
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,visits}))
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[2,1,1,0])
  assert.equal(reads,location==='local'?0:1)
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

test('InfoQ / a stale upload notice on the complete reopened draft never causes a second paste',async t=>{
  const {deliver,pictures,events,visits,assertHealthy}=await writer(t,{staleProgress:true,bundled:true})
  const result=await deliver(article('<p>开头</p>'+photo(0)+photo(1)+'<p>结尾</p>',pictures.slice(0,2)))
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.equal(events.filter(e=>e.staleProgress).length,1)
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[1,0])
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

test('InfoQ / a frozen blank composer reopens the assigned draft without another creation or repost',async t=>{
  const {context,deliver,events,pictures,visits,assertHealthy}=await writer(t,{freezeFirst:true})
  const freeze=async()=>{
    const ready=await context.waitForEvent('console',{predicate:e=>e.text().startsWith('writer:{"freeze":'),timeout:25000})
    const page=ready.page()
    const channel=await context.newCDPSession(page)
    await channel.send('Page.setWebLifecycleState',{state:'frozen'})
    return page
  }
  const [first,result]=await Promise.all([freeze(),deliver(article('<p>仅写入一次</p>'+photo(0),pictures.slice(0,1)),65000)])
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,visits}))
  assert.equal(first.isClosed(),true)
  assert.deepEqual(visits,['/draftbox',draft,draft,draft])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[0])
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.match(events.at(-1).opened,/仅写入一次.*image-0\.png/s)
})

test('InfoQ / a remounted shell and a nested save label produce just one saved draft',async t=>{
  const {deliver,pictures,events,visits,assertHealthy}=await writer(t,{shell:true,nestedAction:true})
  const result=await deliver(article('<p>正文段落</p>'+photo(0)+'<p>尾段</p>',pictures.slice(0,1)))
  assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.equal(events.filter(e=>e.stub).length,0)
  assert.deepEqual(visits,['/draftbox',draft,draft])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[0])
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.match(events.at(-1).opened,/正文段落.*image-0\.png.*尾段/s)
})

test('InfoQ / photos swapped across paragraphs survive a worker restart as a mismatch until the original returns',async t=>{
  const options={flipped:true}
  const {deliver,pictures,events,visits,restart,assertHealthy}=await writer(t,options)
  const message={taskId:'spaced-order',...article('<p>段落 A</p>'+photo(0)+'<p>段落 B</p>'+photo(1)+'<p>结束</p>',pictures.slice(0,2))}
  const first=await deliver(message)
  assert.match(first.error||'',/配图顺序/,JSON.stringify({first,events,visits}))
  await restart()
  const verify=attempt=>deliver({...message,attempt,verifyOnly:true,images:[]})
  const second=await verify('2')
  assert.match(second.error||'',/配图顺序/,JSON.stringify(second))
  options.flipped=false
  const third=await verify('3')
  assert.equal(third.url,origin+draft,JSON.stringify(third))
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[1,0])
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.equal(visits.filter(path=>path==='/draftbox').length,1)
  assertHealthy()
})

test('InfoQ / twelve remote pictures keep position, code and title when signatures rotate',async t=>{
  const client=await writer(t,{needsFrame:true,bundled:true,rewrite:'signed'})
  const {events,visits}=client
  const images=client.pictures.slice(0,12).map((image,i)=>({...image,marker:'linkgoasset'+String(i).padStart(32,'0')}))
  const html='<h2>技术长文</h2><pre><code>if (value &lt; 0) return 0;\n    return value;</code></pre>'+
    images.map(({marker},i)=>'<p>段落 '+(i+1)+'。</p><p><img src="'+marker+'"></p>').join('')+'<p>末段</p>'
  const result=await client.deliver(article(html,images),100000)
  client.assertHealthy()
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload).reverse(),images.map((_,i)=>i))
  assert.equal(events.filter(e=>e.visibility==='visible').length,1)
  assert.equal(events.filter(e=>e.saved).length,1)
  const body=events.at(-1).opened
  assert.match(body,/0;\n    return value;/)
  assert.deepEqual(Array.from(body.matchAll(/image-(\d+)\.png\?ticket=fresh/g),match=>+match[1]),images.map((_,i)=>i))
  assert.deepEqual(visits,['/draftbox',draft,draft])
})
