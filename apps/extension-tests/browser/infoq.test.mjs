import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {origin,draft,article,photo,writer} from './infoqWriter.mjs'

test('InfoQ / Tiptap repairs a persisted suffix after a real background page reload without resending any file',async t=>{
  const options={interruptAt:2,tailChange:'resign',bundled:true}
  const {deliver,pictures,events,visits}=await writer(t,options)
  const html='<h2>图文</h2><p>前言</p>'+photo(0)+photo(1)+'<p>段落</p>'+photo(2)+'<p>小结</p>'+photo(3)
  const message={...article(html,pictures.slice(0,4)),taskId:'resume-original'}
  const result=await deliver(message,125000)
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.equal(visits.filter(path=>path==='/draftbox').length,1)
  assert.equal(events.filter(e=>'saved' in e).length,1)
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[3,2,1,0])
  assert.match(events.at(-1).opened,/前言.*image-0\.png.*image-1\.png.*段落.*image-2\.png.*小结.*image-3\.png/s)
})

for(const rewrite of ['swap','resign'])test('InfoQ / Tiptap checks adjacent images after the service performs a '+rewrite,async t=>{
  const {deliver,pictures,events,visits}=await writer(t,{rewrite})
  const message={...article('<p>原文</p>'+photo(0)+photo(1)+'<p>正文</p>',pictures.slice(0,2)),taskId:'order-'+rewrite}
  const result=await deliver(message)
  if(rewrite==='swap'){
    assert.match(result.error||'',/配图顺序/)
    assert.ok(!result.url)
    const checked=await deliver({...message,verifyOnly:true,images:[]})
    assert.match(checked.error||'',/配图顺序/)
  }else assert.equal(result.url,origin+draft,JSON.stringify(result))
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.equal(events.filter(e=>'upload' in e).length,2)
  assert.equal(visits.filter(path=>path==='/draftbox').length,1)
})

test('InfoQ / duplicate upload URLs block the save click and survive restart without files',async t=>{
  const {deliver,pictures,events,restart,assertHealthy,visits}=await writer(t,{aliasUpload:1})
  const message={...article('<p>图文</p>'+photo(0)+photo(1)+photo(2)+'<p>正文</p>',pictures.slice(0,3)),taskId:'alias-upload'}
  const result=await deliver(message)
  assert.match(result.error||'',/第 1、2 张配图指向同一地址.*核对草稿箱/)
  assert.doesNotMatch(result.error,/https:|image-0/)
  assert.ok(!result.url)
  await restart()
  const checked=await deliver({...message,attempt:'2',verifyOnly:true,images:[]})
  assert.match(checked.error||'',/第 1、2 张配图指向同一地址.*核对草稿箱/)
  assertHealthy()
  assert.equal(events.filter(e=>e.saved).length,0)
  assert.equal(visits.filter(path=>path==='/draftbox').length,1)
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[2,1,0])
})

test('InfoQ / a repeated first photo cannot replace just the second of three on readback or restart',async t=>{
  const {deliver,pictures,events,restart,assertHealthy}=await writer(t,{rewrite:'partialCollapse'})
  const message={...article('<p>图文</p>'+photo(0)+photo(1)+photo(2)+'<p>正文</p>',pictures.slice(0,3)),taskId:'partial-collapse'}
  const result=await deliver(message,115000)
  assert.match(result.error||'',/配图.*同一地址.*核对草稿箱/)
  assert.doesNotMatch(result.error,/ticket|https:|image-0/)
  assert.ok(!result.url)
  await restart()
  const checked=await deliver({...message,attempt:'2',verifyOnly:true,images:[]})
  assert.match(checked.error||'',/配图.*同一地址.*核对草稿箱/)
  assertHealthy()
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[2,1,0])
})

test('InfoQ / a single repeated URL cannot replace two previously distinct uploads on readback',async t=>{
  const {deliver,pictures,events,visits,assertHealthy}=await writer(t,{rewrite:'collapse',bundled:true})
  const message={...article('<p>原文</p>'+photo(0)+photo(1)+'<p>正文</p>',pictures.slice(0,2)),taskId:'collapsed'}
  const result=await deliver(message,115000)
  assertHealthy()
  assert.match(result.error||'',/配图.*同一地址.*核对草稿箱/)
  assert.doesNotMatch(result.error,/ticket|https:/)
  assert.ok(!result.url)
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[1,0])
  assert.equal(visits.filter(path=>path==='/draftbox').length,1)
})

test('InfoQ / Tiptap completes a preview deferred until the browser paints the writer',async t=>{
  const {deliver,pictures,events,visits,page}=await writer(t,{needsFrame:true,throttle:true,bundled:true})
  const result=await deliver(article('<p>配图</p>'+photo(0),pictures.slice(0,1)),155000)
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(events.filter(e=>'upload' in e),[{upload:0,hidden:true}])
  assert.deepEqual(events.filter(e=>'replaced' in e),[{replaced:0,hidden:false}])
  assert.equal(await page.evaluate(()=>document.hidden),false)
  assert.equal(events.filter(e=>'saved' in e).length,1)
  assert.deepEqual(visits,['/draftbox',draft,draft])
})

test('InfoQ / Tiptap resumes a fourth preview stuck in a twelve-photo draft',async t=>{
  const {deliver,pictures,events,visits,page}=await writer(t,{needsFrameAt:3,bundled:true})
  const order=Array.from({length:12},(_,index)=>index)
  const html=order.map(i=>'<p>段落 '+(i+1)+'</p>'+photo(i)).join('')+'<p>结尾</p>'
  const result=await deliver(article(html,pictures.slice(0,12)),155000)
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(visits,['/draftbox',draft,draft])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload).reverse(),order)
  assert.deepEqual(events.filter(e=>e.upload===3),[{upload:3,hidden:true}])
  assert.deepEqual(events.filter(e=>e.replaced===3),[{replaced:3,hidden:false}])
  assert.equal(events.filter(e=>'saved' in e).length,1)
  assert.deepEqual(Array.from(events.at(-1).opened.matchAll(/image-(\d+)\.png/g),m=>Number(m[1])),order)
  assert.equal(await page.evaluate(()=>document.hidden),false)
})

test('InfoQ / Tiptap never interrupts a reader who has switched to another tab',async t=>{
  const {deliver,pictures,events,context}=await writer(t,{needsFrame:true,fallback:true,bundled:true})
  const switchTab=async()=>{
    const end=Date.now()+30000
    while(!events.some(e=>'upload' in e)&&Date.now()<end)await delay(250)
    const other=await context.newPage()
    await other.bringToFront()
    return other
  }
  const [other,result]=await Promise.all([switchTab(),deliver(article('<p>内容</p>'+photo(0),pictures.slice(0,1)))])
  assert.equal(result.url,origin+draft,JSON.stringify({result,events}))
  assert.deepEqual(events.filter(e=>'replaced' in e),[{replaced:0,hidden:true}])
  assert.equal(await other.evaluate(()=>document.hidden),false)
})

test('InfoQ / Tiptap leaves a reader on their chosen tab during a deferred paint',async t=>{
  const {deliver,pictures,events,context,page}=await writer(t,{needsFrame:true,bundled:true})
  const other=await context.newPage()
  await page.bringToFront()
  const userSwitch=async()=>{
    // Wait for the actual visible paint, not a guessed activation time.
    const painted=await context.waitForEvent('console',{
      predicate:message=>message.text().startsWith('writer:{"replaced":'),
      timeout:60000
    })
    await other.bringToFront()
    assert.equal(await painted.page().evaluate(()=>document.hidden),true)
  }
  const [,result]=await Promise.all([userSwitch(),deliver(article('<p>正文</p>'+photo(0),pictures.slice(0,1)))])
  assert.equal(result.url,origin+draft,JSON.stringify({result,events}))
  assert.equal(await other.evaluate(()=>document.hidden),false)
  assert.equal(await page.evaluate(()=>document.hidden),true)
  assert.deepEqual(events.filter(e=>'replaced' in e),[{replaced:0,hidden:false}])
  assert.equal(events.filter(e=>'upload' in e).length,1)
  assert.equal(events.filter(e=>'saved' in e).length,1)
})

test('InfoQ / Tiptap saves a draft with adjacent files in source order and reopens it',async t=>{
  const {deliver,pictures,events,visits}=await writer(t)
  const html='<h2>本地测试</h2><p>开头</p>'+photo(0)+photo(1)+'<p>中间</p>'+photo(2)+'<p>末尾</p>'
  const result=await deliver(article(html,pictures.slice(0,3)))
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(visits,['/draftbox',draft,draft])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[2,1,0])
  const saves=events.filter(e=>'saved' in e)
  assert.equal(saves.length,1)
  assert.match(saves[0].saved,/开头.*image-0\.png.*image-1\.png.*中间.*image-2\.png.*末尾/s)
  assert.equal(events.at(-1).opened,saves[0].saved)
})

for(const [name,html,order,options] of [
  ['image-only list items','<p>清单</p><ol><li>'+photo(0)+'</li><li>'+photo(1)+'</li></ol><p>结束</p>',[0,1],{inline:true}],
  ['quote and list paragraphs','<p>引言</p><blockquote><p>引用内容<img src="picture-0"></p></blockquote>'+
    '<ul><li><p>清单<strong>第一项</strong><img src="picture-1">的说明</p></li>'+
    '<li><p>第二项</p>'+photo(2)+'</li></ul><h2>结尾</h2>',[0,1,2],{inline:true}],
  ['background timers and slow image previews','<p>段落</p>'+photo(0)+'<p>下一段</p>'+photo(1),[0,1],{throttle:true,uploadTime:1700}],
  ['final inline photo','<h2>项目</h2><p>最后一张图<img src="picture-0"></p>',[0],{inline:true}],
  ['linked boundaries','<p>链接<a href="https://example.test/">旁边</a><img src="picture-0"></p><h2>标题</h2><p>末尾</p>',[0],{inline:true}],
  ['leading and trailing groups',photo(0)+photo(1)+'<h2>正文</h2><p>段落</p>'+photo(2)+photo(3),[0,1,2,3]],
  ['code, shared screenshots and inline math','<h2>公式</h2><p>上文 <strong>前</strong><img src="picture-0">后</p>'+
    photo(1)+'<pre><code># comment\n  x = 3</code></pre>'+photo(0)+'<p>下文</p>',[0,1,0],{inline:true}],
  ['twelve photos and headings',Array.from({length:12},(_,i)=>'<h2>第'+(i+1)+'段</h2><p>配图如下</p>'+photo(i)).join(''),Array.from({length:12},(_,i)=>i)],
]){
  test('InfoQ / Tiptap handles '+name,async t=>{
    const {deliver,pictures,events,visits}=await writer(t,options)
    const result=await deliver(article(html,pictures.slice(0,Math.max(...order)+1)))
    assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
    assert.deepEqual(visits,['/draftbox',draft,draft])
    assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload).reverse(),order)
    assert.deepEqual(Array.from(events.at(-1).opened.matchAll(/image-(\d+)\.png/g),m=>Number(m[1])),order)
    if(html.includes('<a '))assert.match(events.at(-1).opened,/href="https:\/\/example\.test\/"[^>]*>旁边<\/a><img/)
    if(html.includes('<strong>前'))assert.match(events.at(-1).opened,/<strong>前<\/strong><img/)
    if(html.includes('<ol>'))assert.match(events.at(-1).opened,/<li><p><img [^>]*image-0\.png[^>]*><\/p><\/li><li><p><img [^>]*image-1\.png[^>]*><\/p><\/li>/)
    if(html.includes('<blockquote>')){
      assert.match(events.at(-1).opened,/<blockquote><p>引用内容<img [^>]*image-0\.png[^>]*><\/p><\/blockquote>/)
      assert.match(events.at(-1).opened,/<li><p>清单<strong>第一项<\/strong><img [^>]*image-1\.png[^>]*>的说明<\/p><\/li>/)
      assert.match(events.at(-1).opened,/<li><p>第二项<\/p><p><img [^>]*image-2\.png[^>]*><\/p><\/li>/)
    }
    if(options?.throttle)assert.ok(events.filter(e=>'upload' in e).every(e=>e.hidden),JSON.stringify(events))
  })
}

test('InfoQ / a repaired suffix cannot silently swap two saved photos across a restart',async t=>{
  const options={interruptAt:2}
  const {deliver,pictures,events,restart,visits}=await writer(t,options)
  const html='<p>正文</p>'+[0,1,2,3].map(photo).join('')+'<p>末段</p>'
  // Explicit retries remain read-only on interruption and preserve the
  // original suffix for a later manual repair after the browser restarts.
  const message={...article(html,pictures.slice(0,4)),taskId:'suffix-lock',confirmedNoDraft:true}
  const first=await deliver(message)
  assert.match(first.error||'',/已确认尾部配图（2\/4）/)
  const repair={...message,confirmedNoDraft:false,repair:true,imagesOnly:true,expectedSuffix:2,images:pictures.slice(0,2)}
  await restart()
  options.tailChange='swap'
  const changed=await deliver({...repair,attempt:'swap'})
  assert.ok(!changed.url,JSON.stringify(changed))
  assert.match(changed.error||'',/配图顺序|配图已变化/)
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),[3,2])
  assert.equal(events.filter(e=>e.saved).length,0)
  assert.equal(visits.filter(p=>p==='/draftbox').length,1)
})
