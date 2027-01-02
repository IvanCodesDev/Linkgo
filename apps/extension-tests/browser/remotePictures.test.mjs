import test from 'node:test'
import assert from 'node:assert/strict'
import {crc32} from 'node:zlib'
import {browserWriter} from './browserHarness.mjs'
import {chooseTargets,title} from './articleFlow.mjs'
import {csdnWriter,wechatWriter,juejinWriter,zhihuWriter,logger} from './articleTargets.mjs'
import {infoqSite} from './infoqWriter.mjs'
import {huaweiSite} from './huaweiWriter.mjs'

const images=Array.from({length:8},(_,i)=>i)
const blocked='https://pictures.linkgo.test'
const cdn='https://mmbiz.qpic.cn'
async function article(page,host){
  page.setDefaultTimeout(10000)
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill(title)
  await page.locator('.md-source .cm-content').click()
  await page.keyboard.insertText('开始。\n\n'+images.map(i=>'![图片'+i+']('+host+'/image-'+i+'.png?sig=private)').join('\n\n')+'\n\n结束。')
}

test('An image visible in preview but blocked for upload stops ten destinations in one review',async t=>{
  const app=await browserWriter(t,{origin:blocked,options:{bundled:true},pages:()=>''})
  const {page}=app
  await article(page,blocked)
  assert.equal(await page.evaluate(async host=>{
    const img=new Image()
    img.src=host+'/image-0.png?sig=private'
    await img.decode()
    return img.naturalWidth
  },blocked),128)
  const names=['CSDN','微信公众号','稀土掘金','腾讯云开发者社区','51CTO','华为云开发者社区','华为开发者社区','阿里云开发者社区','火山引擎开发者社区','哔哩哔哩']
  for(const name of names)await page.locator('aside label.platform').getByText(name,{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog.review[open]')
  const summary=await review.innerText()
  assert.match(summary,/第 1 张图片（pictures.linkgo.test）.*8 张.*10 个平台/)
  assert.doesNotMatch(summary,/private|image-0|sig=|分发到 10 个平台/)
  assert.equal(await review.getByRole('button',{name:'处理正文图片'}).count(),1)
  assert.deepEqual(app.visits,[])
  app.assertHealthy()
})

async function targets(t,extraSites=[]){
  const logs={csdn:logger(),wechat:logger(),juejin:logger()}
  const app=await browserWriter(t,{...csdnWriter(logs.csdn),options:{bundled:true},
    otherSites:[wechatWriter(logs.wechat),juejinWriter(logs.juejin),...extraSites]})
  return {app,logs}
}

test('A fresh installation repairs eight blocked links in one confirmed edit and distributes the files in manuscript order',async t=>{
  const log=logger()
  const app=await browserWriter(t,{origin:blocked,options:{bundled:true},pages:()=>'',otherSites:[csdnWriter(log)]})
  const {page}=app
  await article(page,blocked)
  await page.locator('aside label.platform').getByText('CSDN',{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  await page.getByRole('button',{name:'处理正文图片'}).click()
  const dialog=page.locator('dialog.resources[open]')
  const files=images.map(i=>({name:'image-'+i+'.png',mimeType:'image/png',
    buffer:Buffer.from(app.pictures[i].source.split(',')[1],'base64')})).reverse()
  await dialog.getByLabel('批量选择原图').setInputFiles(files)
  await dialog.getByText(/匹配到 8 张原图/).waitFor()
  assert.equal(await dialog.locator('li').count(),8)
  assert.doesNotMatch(await dialog.innerText(),/sig=private/)
  assert.deepEqual(log.uploads,[])
  await dialog.getByRole('button',{name:'确认补图'}).click()
  await dialog.getByText(/已补齐 8 处/).waitFor()
  await dialog.getByRole('button',{name:'关闭'}).click()
  await page.getByRole('button',{name:'撤销',exact:true}).click()
  assert.equal((await page.locator('.md-source .cm-content').innerText()).split('sig=private').length,9)
  await page.getByRole('button',{name:'重做',exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  await page.locator('dialog.review[open]').getByRole('button',{name:/^(分发到 1 个平台|确认转换并分发)$/}).click()
  await page.locator('.delivery-row').filter({hasText:'已建稿'}).waitFor({timeout:25000})
  assert.deepEqual(log.uploads,images)
  assert.equal(log.writes.length,1)
  app.assertHealthy()
})
async function distribute({app,logs},additional=[]){
  const {page}=app
  const selected=[...Object.keys(logs),...additional]
  await chooseTargets(page,selected)
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).nth(selected.length-1).waitFor({timeout:additional.length?130000:35000}).catch(async err=>{
    app.assertHealthy()
    throw Error(await page.locator('.delivery-list').innerText(),{cause:err})
  })
  for(const [platform,row] of Object.entries(logs)){
    assert.deepEqual(row.uploads,images,platform)
    assert.equal(row.writes.length,1)
    assert.doesNotMatch(JSON.stringify(row.writes),/sig=private/)
  }
  app.assertHealthy()
}

test('A cold, empty CDN response recovers once for six writers before signed links expire',async t=>{
  const zhihu=logger()
  const job=await targets(t,[zhihuWriter(zhihu),infoqSite({interruptAt:5}),huaweiSite({mode:'late picker'})])
  job.logs.zhihu=zhihu
  const {page,events,visits}=job.app
  const reads=[]
  await page.route(cdn+'/**',route=>{
    const req=route.request()
    if(req.resourceType()!=='fetch'||!req.url().includes('sig=private'))return route.continue()
    const path=new URL(req.url()).pathname
    const attempt=reads.filter(item=>item===path).length+1
    reads.push(path)
    const empty=path==='/image-0.png'
    if(empty&&attempt===1)return route.fulfill({status:200,contentType:'image/png',body:''})
    if(attempt>(empty?2:1))return route.fulfill({status:403,body:'expired'})
    return route.continue()
  })
  await article(page,cdn)
  await distribute(job,['infoq','huawei'])
  await page.reload()
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).nth(5).waitFor({timeout:15000})
  assert.deepEqual(reads.sort(),['/image-0.png',...images.map(i=>'/image-'+i+'.png')])
  assert.deepEqual(events.filter(e=>'upload' in e&&'hidden' in e).map(e=>e.upload),images.toReversed())
  assert.deepEqual(events.filter(e=>e.method==='picker').map(e=>e.upload),images)
  assert.equal(visits.filter(path=>path==='/draftbox').length,1)
  assert.equal(events.filter(e=>e.autosave).length,1)
  const saved=events.filter(e=>e.saved).map(e=>e.saved)
  assert.equal(saved.length,2)
  for(const item of saved){
    const source=item.markdown??item
    assert.deepEqual(Array.from(source.matchAll(/image-(\d+)\.png/g),m=>Number(m[1])),images)
    assert.doesNotMatch(source,/sig=private|_linkgo|blob:/)
  }
  job.app.assertHealthy()
})

test('One source read per picture across review, confirmation and three uploaders',async t=>{
  const job=await targets(t)
  const {page}=job.app
  const reads=[]
  await page.evaluate(()=>{
    window.imageMessages=[]
    const send=chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage=(...args)=>{
      const message=args[1]
      if(['deliveryStart','wechatStart'].includes(message?.type))
        window.imageMessages.push(message.images.map(({cachedHash,source})=>[cachedHash,source.length]))
      return send(...args)
    }
  })
  page.on('request',req=>{
    if(req.resourceType()==='fetch'&&req.url().includes('sig=private'))reads.push(req.url())
  })
  await article(page,cdn)
  await distribute(job)
  assert.equal(reads.length,8)
  assert.equal(new Set(reads).size,8)
  const messages=await page.evaluate(()=>window.imageMessages)
  assert.equal(messages.length,3)
  for(const pictures of messages){
    assert.equal(pictures.length,8)
    assert.equal(new Set(pictures.map(([hash])=>hash)).size,8)
    for(const [hash,length] of pictures){
      assert.match(hash,/^[a-f0-9]{64}$/)
      assert.equal(length,0)
    }
  }
})

test('Three writers survive a cold worker cache read without re-fetching originals or repeating uploads',async t=>{
  const job=await targets(t)
  const {page,context}=job.app
  const worker=context.serviceWorkers().find(w=>new URL(w.url()).host===new URL(page.url()).host)
  const reads=[]
  page.on('request',req=>{
    if(req.resourceType()==='fetch'&&req.url().includes('sig=private'))reads.push(req.url())
  })
  await worker.evaluate(()=>{
    const match=Cache.prototype.match
    self.coldReads=0
    Cache.prototype.match=async function(key,...args){
      if(String(key).startsWith('https://linkgo.invalid/_linkgo/files/image/')&&++self.coldReads===1)
        throw new DOMException('cache starting','AbortError')
      return match.call(this,key,...args)
    }
  })
  await article(page,cdn)
  await distribute(job)
  assert.ok(await worker.evaluate(()=>self.coldReads)>images.length)
  assert.equal(reads.length,images.length)
  assert.equal(new Set(reads).size,images.length)
})

test('Packaged writers can decode local pictures when the worker cannot fetch data URLs',async t=>{
  const job=await targets(t)
  const {page,context}=job.app
  const worker=context.serviceWorkers().find(w=>new URL(w.url()).host===new URL(page.url()).host)
  await article(page,cdn)
  await worker.evaluate(()=>{
    const read=self.fetch.bind(self)
    self.blockedInline=0
    self.fetch=(input,options)=>{
      if(String(input).startsWith('data:image/')){
        self.blockedInline++
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      return read(input,options)
    }
  })
  await distribute(job)
  assert.ok(await worker.evaluate(()=>self.blockedInline)>=images.length)
})

test('CSDN uploads all local pictures when the writing page refuses data URL requests',async t=>{
  const log=logger()
  const app=await browserWriter(t,{...csdnWriter(log),options:{bundled:true},imageHosts:['mmbiz.qpic.cn']})
  await app.context.addInitScript(()=>{
    if(location.origin!=='https://editor.csdn.net')return
    const read=window.fetch.bind(window)
    window.fetch=(input,options)=>String(input).startsWith('data:')?
      Promise.reject(new TypeError('Disabled in writer')):read(input,options)
  })
  await article(app.page,cdn)
  await chooseTargets(app.page,['csdn'])
  const row=app.page.locator('.delivery-row')
  await row.filter({hasText:/已建稿|需要处理|保存待确认/}).waitFor({timeout:25000})
  app.assertHealthy()
  assert.match(await row.innerText(),/已建稿/)
  assert.deepEqual(log.uploads,images)
  assert.equal(log.writes.length,1)
})

test('Bundled editor serves a seek after a cold local cache exception without a page refresh',async t=>{
  const {page,context,assertHealthy}=await browserWriter(t,{origin:blocked,options:{bundled:true},pages:()=>''})
  const worker=context.serviceWorkers().find(w=>new URL(w.url()).host===new URL(page.url()).host)
  const path='/_linkgo/files/video/test-video'
  await worker.evaluate(async path=>{
    const cache=await caches.open('linkgo-article-files-v1')
    const url='https://linkgo.invalid'+path
    await cache.put(url,new Response('abcdef',{headers:{'Content-Type':'video/mp4','Content-Length':'6'}}))
    const match=Cache.prototype.match
    self.reads=0
    Cache.prototype.match=async function(key,...args){
      if(key===url&&++self.reads===1)throw new DOMException('starting','AbortError')
      return match.call(this,key,...args)
    }
  },path)
  const result=await page.evaluate(async path=>{
    const response=await fetch(path,{headers:{Range:'bytes=1-3'}})
    return [response.status,response.headers.get('Content-Range'),await response.text()]
  },path)
  assert.deepEqual(result,[206,'bytes 1-3/6','bcd'])
  assert.equal(await worker.evaluate(()=>self.reads),2)
  assertHealthy()
})

test('51CTO bundled editor restores compact photos on a queued handoff and saves exactly once',async t=>{
  const origin='https://blog.51cto.com'
  const uploads=[],writes=[]
  let ready=false
  const app=await browserWriter(t,{origin,options:{bundled:true},imageHosts:['mmbiz.qpic.cn'],
    pages:url=>url.pathname==='/blogger/publish'&&(ready?
      '<meta name="csrf-token" content="fixture"><form><input id="title"><input type="hidden" name="user_id" value="123"></form>':
      '<title>请求已被拦截</title><p>EdgeOne</p>'),
    api:({url,body})=>{
      if(url.pathname==='/getUploadSign')return {json:{code:0,data:{sign:'fixture'}}}
      if(url.pathname==='/getUploadConfig')return {json:{code:0,data:{url:origin+'/fixtures/upload',
        fields:{key:'images/'+uploads.length+'.png',policy:'fixture','x-amz-signature':'fixture'}}}}
      if(url.pathname==='/fixtures/upload'){
        const bytes=Buffer.from(app.pictures[uploads.length].source.split(',')[1],'base64')
        assert.ok(body.includes(bytes))
        uploads.push(uploads.length)
        return {json:{}}
      }
      if(url.pathname==='/blogger/draft'){
        writes.push(new URLSearchParams(body.toString()).get('content'))
        return {json:{status:1,data:{did:'9876'}}}
      }
    }})
  const {page}=app
  await article(page,cdn)
  await page.locator('aside label.platform').getByText('51CTO',{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  await page.locator('dialog.review[open]').getByRole('button',{name:/^(分发到 1 个平台|确认转换并分发)$/}).click()
  const link=page.getByRole('link',{name:'前往验证'})
  await link.waitFor({timeout:25000})
  const saved=await page.evaluate(async()=>Object.entries(await chrome.storage.session.get(null))
    .find(([key])=>key.startsWith('cto-wait:'))?.[1].message.images)
  assert.equal(saved.length,8)
  assert.ok(saved.every(img=>/^[a-f0-9]{64}$/.test(img.cachedHash)&&img.source===''))
  assert.deepEqual([uploads.length,writes.length],[0,0])
  ready=true
  const opened=app.context.waitForEvent('page')
  await link.click()
  const writer=await opened
  await writer.waitForLoadState()
  await t.waitFor(()=>assert.equal(writes.length,1),{timeout:18000}).catch(async err=>{
    app.assertHealthy()
    throw Error(JSON.stringify({uploads,visits:app.visits,receipt:await page.evaluate(async()=>Object.entries(await chrome.storage.local.get(null))
      .filter(([k])=>k.startsWith('delivery:')).map(([,v])=>v.result))}),{cause:err})
  })
  await page.bringToFront()
  await page.locator('.delivery-row').filter({hasText:'已建稿'}).waitFor({timeout:35000}).catch(async err=>{
    app.assertHealthy()
    throw Error(await page.locator('.delivery-list').innerText(),{cause:err})
  })
  app.assertHealthy()
  assert.deepEqual(uploads,images)
  assert.equal(writes.length,1)
  assert.deepEqual([...writes[0].matchAll(/s2\.51cto\.com\/images\/(\d+)\.png/g)].map(m=>Number(m[1])),images)
  // Simulate the worker stopping after the writer persisted the accepted
  // server ID but before the generic job record reached local storage.
  const savedJob=await page.evaluate(async()=>{
    const [key,job]=Object.entries(await chrome.storage.local.get(null)).find(([key])=>key.startsWith('delivery:')&&key.includes(':51cto:'))
    await chrome.storage.local.set({[key]:{pending:true,attempt:job.attempt}})
    return {taskId:key.split(':').at(-1),attempt:job.attempt}
  })
  await app.restart()
  const recovered=await app.send({type:'deliveryStatus',platform:'51cto',taskId:savedJob.taskId})
  assert.equal(recovered.attempt,savedJob.attempt)
  assert.equal(recovered.result?.url,origin+'/blogger/draft/9876')
  assert.equal(writes.length,1)
})

test('A failed writer can retry all eight original images after a browser restart and link expiry',async t=>{
  const log=logger(),problem={collision:true}
  let expired=false
  const reads=[]
  const app=await browserWriter(t,{...csdnWriter(log,problem),options:{bundled:true},
    otherSites:[{...wechatWriter(logger()),imagePath:path=>{
      reads.push(path)
      return expired?'/expired':path
    }}]})
  await article(app.page,cdn)
  await chooseTargets(app.page,['csdn'])
  await app.page.locator('.delivery-row').filter({hasText:'地址重复'}).waitFor({timeout:25000})
  assert.deepEqual(log.uploads,[0,1])
  assert.equal(log.writes.length,0)
  problem.collision=false
  expired=true
  reads.length=0
  const page=await app.restart()
  await page.getByText('查看本次稿件',{exact:true}).click()
  await page.waitForFunction(()=>document.querySelectorAll('.snapshot .article-body img').length===8)
  const widths=await page.locator('.snapshot .article-body img').evaluateAll(imgs=>
    Promise.all(imgs.map(async img=>{await img.decode();return img.naturalWidth})))
  assert.deepEqual(widths,images.map(i=>128+i))
  await page.getByRole('button',{name:'重试此平台'}).click()
  await page.locator('.delivery-row').filter({hasText:'已建稿'}).waitFor({timeout:30000})
  await page.reload()
  await page.locator('.delivery-row').filter({hasText:'已建稿'}).waitFor()
  const report=await page.locator('.delivery-diagnostics pre').textContent({timeout:4000})
  assert.match(report,/CSDN · 已恢复 · 图片处理 · 图片地址重复/)
  assert.doesNotMatch(report,/private|https?:|_linkgo/)
  assert.deepEqual(reads,[])
  assert.deepEqual(log.uploads,[0,1,...images])
  assert.equal(log.writes.length,1)
  assert.doesNotMatch(JSON.stringify(log.writes),/sig=private|_linkgo/)
  app.assertHealthy()
})

test('A 52 MiB manuscript crosses the packaged editor boundary without an oversized Base64 message',async t=>{
  // Pad the generated fixture PNGs with a valid ancillary chunk. This
  // exercises real file sizes without decoding eight enormous canvases.
  const data=Buffer.alloc(6.5*1024*1024,65)
  data.write('tEXtFixture\0')
  const size=Buffer.alloc(4),check=Buffer.alloc(4)
  size.writeUInt32BE(data.length-4)
  check.writeUInt32BE(crc32(data))
  const log=logger(),reads=[]
  const app=await browserWriter(t,{...csdnWriter(log),options:{bundled:true},otherSites:[{
    origin:cdn,pages:()=>'',api:({url})=>{
      const i=Number(url.pathname.match(/^\/large\/image-(\d+)\.png$/)[1])
      reads.push(i)
      const png=Buffer.from(app.pictures[i].source.split(',')[1],'base64')
      const text=Buffer.concat([png.subarray(0,-12),size,data,check,png.subarray(-12)])
      return {type:'image/png',text}
    }
  }]})
  await article(app.page,cdn+'/large')
  app.page.setDefaultTimeout(30000)
  await chooseTargets(app.page,['csdn'])
  const row=app.page.locator('.delivery-row')
  await row.filter({hasText:/已建稿|需要处理|保存待确认/}).waitFor({timeout:60000})
  assert.match(await row.innerText(),/已建稿/)
  assert.deepEqual(reads.sort(),images)
  assert.deepEqual(log.uploads,images)
  assert.equal(log.writes.length,1)
  app.assertHealthy()
})

test('Offline ZIP transfers eight pictures between fresh profiles without the original host',async t=>{
  const author=await browserWriter(t,{origin:'https://img-blog.csdn.net',options:{bundled:true},pages:()=>''})
  await article(author.page,'https://img-blog.csdn.net')
  // Capture the actual ZIP bytes before Chrome chooses a download folder.
  await author.page.evaluate(()=>{
    HTMLAnchorElement.prototype.click=async function(){
      if(this.download.endsWith('.zip'))window.zip=[...new Uint8Array(await (await fetch(this.href)).arrayBuffer())]
    }
  })
  await author.page.getByRole('button',{name:'媒体与附件'}).click()
  await author.page.getByText('导出离线图文包',{exact:true}).click()
  await author.page.waitForFunction(()=>window.zip?.length)
  const buffer=Buffer.from(await author.page.evaluate(()=>window.zip))
  const job=await targets(t)
  const {page}=job.app
  page.setDefaultTimeout(12000)
  const leaked=[]
  page.on('request',req=>{if(req.url().includes('img-blog.csdn.net'))leaked.push(req.url())})
  await page.getByRole('button',{name:'导入文章'}).click()
  await page.locator('dialog input[accept*=".zip"]').setInputFiles({name:'article.zip',mimeType:'application/zip',buffer})
  await page.getByText('导入并查看',{exact:true}).click()
  await page.getByRole('link',{name:'继续编辑'}).click()
  await page.getByLabel('文章标题').waitFor()
  // Only the worker needs inline bytes. Count actual Base64 conversions
  // in the recipient's editor after import, including the review phase.
  await page.evaluate(()=>{
    window.inlinePhotos=0
    const read=FileReader.prototype.readAsDataURL
    FileReader.prototype.readAsDataURL=function(blob){
      if(blob.type.startsWith('image/'))window.inlinePhotos++
      return read.call(this,blob)
    }
  })
  await distribute(job)
  assert.equal(await page.evaluate(()=>window.inlinePhotos),0)
  assert.deepEqual(leaked,[])
  author.assertHealthy()
})
