import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {csdnWriter,juejinWriter,logger,wechatWriter} from './articleTargets.mjs'
import {title} from './articleFlow.mjs'

const button=(root,name)=>root.getByRole('button',{name,exact:true})
const pickTarget=(page,name)=>page.locator('aside label.platform').getByText(name,{exact:true}).click()
const cover=page=>page.locator('main .cover-upload img')
const shape=img=>img.evaluate(async el=>{await el.decode();return [el.naturalWidth,el.naturalHeight]})
async function selectPlatform(modal,name){
  await button(modal,'选择封面平台').click()
  await modal.getByRole('option',{name,exact:true}).click()
}
async function article(page,source){
  page.setDefaultTimeout(10000)
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill(title)
  await page.locator('.md-source .cm-content').click()
  await page.keyboard.insertText('这篇文章有独立的封面，正文没有插图。')
  await page.locator('main .cover-upload input').setInputFiles({name:'cover.png',mimeType:'image/png',buffer:Buffer.from(source.split(',')[1],'base64')})
  await button(page,'调整封面').waitFor()
}
async function dialog(page){
  await button(page,'调整封面').click()
  const modal=page.getByRole('dialog',{name:'调整封面'})
  await modal.locator('.crop-frame').waitFor()
  return modal
}

test('cover / editing only the Baijiahao title keeps its manual cover reminder and the original article',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  await article(page,app.pictures[0].source)
  const original=await cover(page).getAttribute('src')
  await pickTarget(page,'百家号')
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog.review[open]')
  const row=review.locator('[data-platform=baijiahao]')
  const reminder=row.getByText('封面 · 请在百家号编辑页自行选择',{exact:true})
  await row.locator('.review-target summary').click()
  assert.equal(await reminder.count(),1)
  await row.getByLabel('百家号本次标题').fill('这是百家号的临时标题')
  await button(review,'重新检查').click()
  await review.getByRole('button',{name:/^(分发到 1 个平台|确认转换并分发)$/}).waitFor()
  assert.equal(await reminder.count(),1)
  assert.equal(await row.locator('.review-cover').count(),0)
  await button(review,'返回编辑').click()
  assert.equal(await page.getByLabel('文章标题').inputValue(),title)
  assert.equal(await cover(page).getAttribute('src'),original)
  app.assertHealthy()
})

for(const mode of ['cold','partial','wrong','cancel'])test('cover / a disconnected local preview does not prevent safe original reads on '+mode,async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  await article(page,app.pictures[0].source)
  const original=await cover(page).getAttribute('src')
  await page.evaluate(({original,mode})=>{
    const fetch=window.fetch,match=Cache.prototype.match
    const counts=window.cropIO={preview:0,cache:0}
    window.fetch=async function(input,...args){
      if(String(input).includes(original)){
        counts.preview++
        throw TypeError('preview unavailable')
      }
      return fetch.call(this,input,...args)
    }
    Cache.prototype.match=async function(input,...args){
      if(String(input).endsWith(original)&&++counts.cache===1){
        if(mode==='cold')throw new DOMException('cold cache','AbortError')
        if(mode==='partial')return new Response('a',{status:206,headers:{'Content-Type':'image/png'}})
        if(mode==='wrong'){
          const file=await match.call(this,input,...args)
          return new Response(new Blob([await file.blob(),'x']),{headers:{'Content-Type':'image/png'}})
        }
        await new Promise(resolve=>{window.finishCrop=resolve})
        throw new DOMException('interrupted','AbortError')
      }
      return match.call(this,input,...args)
    }
  },{original,mode})
  await button(page,'调整封面').click()
  const modal=page.getByRole('dialog',{name:'调整封面'})
  if(mode==='cancel'){
    await page.waitForFunction(()=>typeof window.finishCrop==='function')
    await button(modal,'取消').click()
    await page.evaluate(()=>window.finishCrop?.())
    await page.waitForTimeout(250)
  }else{
    await modal.locator('.crop-frame,[role=alert]').first().waitFor()
    if(mode!=='cold'){
      assert.equal(await modal.locator('.crop-frame').count(),0)
      assert.deepEqual(await page.evaluate(()=>window.cropIO),{preview:0,cache:1})
      await button(modal,'重新读取').click()
    }
    await modal.locator('.crop-frame').waitFor()
    assert.match(await modal.innerText(),/原图 128 × 120/)
    await button(modal,'取消').click()
  }
  assert.deepEqual(await page.evaluate(()=>window.cropIO),{preview:0,cache:mode==='cancel'?1:2})
  assert.equal(await cover(page).getAttribute('src'),original)
  app.assertHealthy()
})

test('cover / first import survives a cold cache and a lost write response with one local write',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  const source=await page.evaluate(()=>{
    const match=Cache.prototype.match,put=Cache.prototype.put
    const picture=key=>String(key).startsWith('https://linkgo.invalid/_linkgo/files/image/')
    window.coverIO={reads:0,writes:0}
    Cache.prototype.match=async function(key,...args){
      if(picture(key)&&++window.coverIO.reads===1)throw new DOMException('starting','AbortError')
      return match.call(this,key,...args)
    }
    Cache.prototype.put=async function(key,...args){
      await put.call(this,key,...args)
      if(picture(key)&&++window.coverIO.writes===1)throw new DOMException('ack lost','NetworkError')
    }
    const canvas=document.createElement('canvas')
    canvas.width=480;canvas.height=240
    canvas.getContext('2d').fillRect(0,0,480,240)
    return canvas.toDataURL()
  })
  await article(page,source)
  assert.deepEqual(await shape(cover(page)),[480,240])
  const io=await page.evaluate(()=>window.coverIO)
  assert.equal(io.writes,1)
  assert.ok(io.reads>=3)
  const src=await cover(page).getAttribute('src')
  assert.match(src,/\/_linkgo\/files\/image\/[a-f0-9]{64}$/)
  await page.reload()
  await button(page,'调整封面').waitFor()
  assert.equal(await cover(page).getAttribute('src'),src)
  assert.deepEqual(await shape(cover(page)),[480,240])
  app.assertHealthy()
})

test('cover / the crop remains editable from the original across reloads and can be cancelled or restored',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  const source=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=1200;canvas.height=600
    const c=canvas.getContext('2d')
    c.fillStyle='#438ae3';c.fillRect(0,0,600,600)
    c.fillStyle='#139576';c.fillRect(600,0,600,600)
    return canvas.toDataURL()
  })
  await article(page,source)
  const original=await cover(page).getAttribute('src')
  const modal=await dialog(page)
  await button(modal,'1:1').click()
  const frame=modal.locator('.crop-frame')
  const rect=await frame.boundingBox()
  assert.ok(rect.width>150)
  assert.ok(Math.abs(rect.width-rect.height)<1)
  await page.mouse.move(rect.x+rect.width/2,rect.y+30)
  await page.mouse.down()
  await page.mouse.move(rect.x-10,rect.y+30,{steps:5})
  await page.mouse.up()
  await button(modal,'确认').click()
  await modal.waitFor({state:'detached'})
  assert.deepEqual(await shape(cover(page)),[600,600])
  const green=await cover(page).evaluate(el=>{
    const c=document.createElement('canvas').getContext('2d')
    c.drawImage(el,-30,-30)
    return [...c.getImageData(0,0,1,1).data]
  })
  assert.deepEqual(green,[19,149,118,255])
  const cropped=await cover(page).getAttribute('src')
  assert.notEqual(original,cropped)
  await page.reload()
  await button(page,'恢复原图').waitFor()
  assert.equal(await cover(page).getAttribute('src'),cropped)
  await dialog(page)
  assert.match(await modal.innerText(),/原图 1200 × 600/)
  assert.equal(await button(modal,'1:1').getAttribute('aria-pressed'),'true')
  await modal.getByRole('slider').press('End')
  assert.match(await modal.innerText(),/输出 200 × 200/)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  assert.equal(await cover(page).getAttribute('src'),cropped)
  await button(page,'恢复原图').click()
  assert.deepEqual(await shape(cover(page)),[1200,600])
  assert.equal(await cover(page).getAttribute('src'),original)
  app.assertHealthy()
})

test('cover / switching platforms uses the displayed size, keeps adjustments and resets one platform at a time',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  await page.setViewportSize({width:1280,height:800})
  await article(page,app.pictures[0].source)
  for(const name of ['微信公众号','抖音','X','Notion','CSDN','百家号','飞书'])await pickTarget(page,name)
  const modal=await dialog(page)
  const picker=button(modal,'选择封面平台')
  const check=async(name,size,ratio,aspect)=>{
    assert.equal(await picker.innerText(),name)
    assert.ok((await modal.locator('.crop-spec').innerText()).includes(size))
    const active=button(modal,ratio)
    assert.equal(await active.getAttribute('aria-pressed'),'true')
    assert.equal(await active.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)')
    const rect=await modal.locator('.crop-frame').boundingBox()
    assert.ok(Math.abs(rect.width/rect.height-aspect)<.002)
  }
  await check('微信公众号','900 × 383 px','2.35:1',2.35)
  await picker.click()
  assert.equal(await modal.getByRole('option',{name:'百家号'}).count(),0)
  const selected=modal.getByRole('option',{selected:true})
  assert.equal(await selected.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)')
  await page.keyboard.press('Escape')
  await button(modal,'1:1').click()
  await button(modal,'放大').click()
  await selectPlatform(modal,'X')
  await check('X','1250 × 500 px','5:2',2.5)
  await selectPlatform(modal,'Notion')
  await check('Notion','1500 × 500 px','3:1',3)
  await page.setViewportSize({width:320,height:568})
  assert.ok(await modal.locator('.crop-content').evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.setViewportSize({width:1280,height:800})
  await selectPlatform(modal,'飞书')
  await check('飞书','默认原比例','原比例',128/120)
  await selectPlatform(modal,'CSDN')
  await check('CSDN','1280 × 720 px','16:9',16/9)
  assert.match(await modal.innerText(),/正文首图/)
  await selectPlatform(modal,'微信公众号')
  await check('微信公众号','900 × 383 px','1:1',1)
  assert.equal(await modal.getByRole('slider').inputValue(),'1.1')
  await button(modal,'重置').click()
  await check('微信公众号','900 × 383 px','2.35:1',2.35)
  assert.equal(await modal.getByRole('slider').inputValue(),'1')
  await selectPlatform(modal,'抖音')
  await check('抖音','1080 × 1440 px','3:4',.75)
  await button(modal,'确认').click()
  await page.getByText('2 个平台已单独裁剪').waitFor()
  assert.equal(await page.locator('aside input[type=checkbox]:checked').count(),7)
  await page.getByLabel('平台组合与单独设置').click()
  const settings=page.locator('dialog.studio-options')
  assert.deepEqual(await shape(settings.locator('.cover-upload img')),[900,383])
  await button(settings,'选择平台').click()
  await settings.getByRole('option',{name:/抖音/}).click()
  assert.deepEqual(await shape(settings.locator('.cover-upload img')),[1080,1440])
  await button(settings,'关闭').click()
  assert.deepEqual(await shape(cover(page)),[128,120])
  app.assertHealthy()
})

test('cover / a single batch sends distinct native covers without changing a first-image destination',async t=>{
  const logs={wechat:logger(),juejin:logger(),csdn:logger()}
  const sizes={}
  function inspect(key,site){
    const api=site.api
    return {...site,api:req=>{
      const png=req.body.indexOf(Buffer.from('89504e470d0a1a0a','hex'))
      if(png>=0)sizes[key]=[req.body.readUInt32BE(png+16),req.body.readUInt32BE(png+20)]
      return api(req)
    }}
  }
  const app=await browserWriter(t,{...inspect('wechat',wechatWriter(logs.wechat)),options:{bundled:true},
    otherSites:[inspect('juejin',juejinWriter(logs.juejin)),inspect('csdn',csdnWriter(logs.csdn))]})
  const {page}=app
  await article(page,app.pictures[0].source)
  for(const name of ['微信公众号','稀土掘金','CSDN'])await pickTarget(page,name)
  // Distribution must also adapt covers without a trip through the crop UI.
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog.review[open]')
  const row=review.locator('[data-platform=wechat]')
  await row.locator('.review-target summary').click()
  const carry=row.getByRole('checkbox',{name:/本次带上封面/})
  assert.equal(await row.locator('.review-crop').innerText(),'2.35:1')
  await carry.uncheck()
  assert.equal(await row.locator('.review-crop').count(),0)
  await carry.check()
  assert.deepEqual(await shape(row.locator('.review-crop img')),[900,383])
  await button(review,'重新检查').click()
  await review.getByRole('button',{name:/^(分发到 3 个平台|确认转换并分发)$/}).click()
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).nth(2).waitFor({timeout:35000}).catch(async err=>{
    app.assertHealthy()
    throw Error(await page.locator('.delivery-list').innerText(),{cause:err})
  })
  assert.deepEqual(sizes,{wechat:[900,383],juejin:[1280,720],csdn:[128,120]})
  for(const [id,log] of Object.entries(logs)){
    assert.equal(log.writes.length,1)
    assert.deepEqual(log.uploads,[id==='csdn'?0:'cover'])
  }
  assert.match(logs.wechat.writes[0].cdn_url0,/image-cover/)
  assert.match(logs.juejin.writes[0].cover_image,/73owjymdk6/)
  assert.doesNotMatch(logs.wechat.writes[0].content0,/<img/)
  assert.match(logs.csdn.writes[0].markdowncontent,/image-0.*正文/s)
  app.assertHealthy()
})

test('cover / review recovers the first interrupted read of the automatic crop without rewriting it',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  await article(page,app.pictures[0].source)
  const original=await cover(page).getAttribute('src')
  await pickTarget(page,'微信公众号')
  await page.evaluate(()=>{
    const put=Cache.prototype.put,match=Cache.prototype.match
    const counts=window.reviewIO={writes:0,reads:0}
    let crop
    Cache.prototype.put=async function(key,...args){
      await put.call(this,key,...args)
      if(String(key).startsWith('https://linkgo.invalid/_linkgo/files/image/')){
        crop=String(key)
        counts.writes++
      }
    }
    Cache.prototype.match=async function(key,...args){
      if(String(key)===crop&&++counts.reads===1)throw new DOMException('cold','AbortError')
      return match.call(this,key,...args)
    }
  })
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog.review[open]')
  await review.waitFor()
  assert.deepEqual(await page.evaluate(()=>window.reviewIO),{writes:1,reads:2})
  assert.doesNotMatch(await review.textContent(),/无法读取|补回原图/)
  const target=review.locator('[data-platform=wechat]')
  await target.locator('summary').click()
  assert.deepEqual(await shape(target.locator('.review-crop img')),[900,383])
  await button(review,'关闭').click()
  assert.equal(await cover(page).getAttribute('src'),original)
  app.assertHealthy()
})

test('cover / a per-platform upload adapts without a shared cover and preflight never overwrites the draft',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  await article(page,app.pictures[0].source)
  await button(page,'移除封面').click()
  await pickTarget(page,'微信公众号')
  await pickTarget(page,'稀土掘金')
  const settings=page.locator('dialog.studio-options')
  await page.getByLabel('平台组合与单独设置').click()
  assert.match(await settings.innerText(),/900 × 383 px/)
  await settings.locator('.cover-upload input').setInputFiles({name:'cover.png',mimeType:'image/png',
    buffer:Buffer.from(app.pictures[1].source.split(',')[1],'base64')})
  await button(settings,'调整封面').waitFor()
  const original=await shape(settings.locator('.cover-upload img'))
  await button(settings,'应用设置').click()
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog.review[open]')
  await review.locator('[data-platform=wechat] summary').click()
  assert.deepEqual(await shape(review.locator('[data-platform=wechat] .review-crop img')),[900,383])
  assert.equal(await review.locator('[data-platform=juejin] .review-cover').count(),0)
  await button(review,'关闭').click()
  await page.getByLabel('平台组合与单独设置').click()
  assert.deepEqual(await shape(settings.locator('.cover-upload img')),original)
  assert.equal(await cover(page).count(),0)
  app.assertHealthy()
})

test('cover / one failed automatic size leaves other platform crops ready and sends only after confirmation',async t=>{
  const wechat=logger(),juejin=logger()
  const site=juejinWriter(juejin)
  const sizes=[]
  const app=await browserWriter(t,{...wechatWriter(wechat),options:{bundled:true},otherSites:[{...site,api:req=>{
    const offset=req.body.indexOf(Buffer.from('89504e470d0a1a0a','hex'))
    if(offset>=0)sizes.push([req.body.readUInt32BE(offset+16),req.body.readUInt32BE(offset+20)])
    return site.api(req)
  }}]})
  const {page}=app
  await article(page,app.pictures[0].source)
  await pickTarget(page,'微信公众号')
  await pickTarget(page,'稀土掘金')
  await page.evaluate(()=>{
    const toBlob=HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob=function(callback,...args){
      if(this.width===900&&this.height===383)return callback(null)
      return toBlob.call(this,callback,...args)
    }
  })
  await button(page,'一键分发').click()
  const review=page.locator('dialog.review[open]')
  await review.waitFor()
  const failed=review.locator('[data-platform=wechat]')
  const ready=review.locator('[data-platform=juejin]')
  assert.match(await failed.textContent(),/自动调整封面未完成/)
  assert.doesNotMatch(await ready.textContent(),/自动调整封面未完成/)
  await ready.locator('summary').click()
  assert.deepEqual(await shape(ready.locator('.review-crop img')),[1280,720])
  assert.deepEqual([wechat.uploads,juejin.uploads],[[],[]])
  await button(review,'确认转换并分发').click()
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).nth(1).waitFor({timeout:35000})
  assert.deepEqual(wechat.uploads,[0])
  assert.deepEqual(sizes,[[1280,720]])
  app.assertHealthy()
})

test('cover / an encoder failure requires explicit confirmation and keeps the approved original on send',async t=>{
  const log=logger()
  const app=await browserWriter(t,{...wechatWriter(log),options:{bundled:true}})
  const {page}=app
  await article(page,app.pictures[0].source)
  await pickTarget(page,'微信公众号')
  await page.evaluate(()=>{
    const toBlob=HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob=function(callback,...args){
      if(this.width!==900||this.height!==383)return toBlob.call(this,callback,...args)
      HTMLCanvasElement.prototype.toBlob=toBlob
      callback(null)
    }
  })
  await button(page,'一键分发').click()
  const review=page.locator('dialog.review[open]')
  await review.locator('[data-platform=wechat] summary').click()
  assert.match(await review.innerText(),/自动调整封面未完成，本次将使用原封面/)
  assert.deepEqual(log.uploads,[])
  await button(review,'确认转换并分发').click()
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).waitFor({timeout:30000})
  assert.deepEqual(log.uploads,[0])
  assert.match(log.writes[0].cdn_url0,/image-0/)
  app.assertHealthy()
})

test('cover / platform controls stage changes until applied and batch never silently replaces them',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  await article(page,app.pictures[0].source)
  await pickTarget(page,'微信公众号')
  await pickTarget(page,'稀土掘金')
  const settings=page.locator('dialog.studio-options')
  const open=()=>page.getByLabel('平台组合与单独设置').click()
  await open()
  await button(settings,'调整封面').click()
  const modal=page.locator('.cover-crop')
  await button(modal,'1:1').click()
  await button(modal,'确认').click()
  await modal.waitFor({state:'detached'})
  assert.deepEqual(await shape(settings.locator('.cover-upload img')),[120,120])
  assert.deepEqual(await shape(cover(page)),[128,120])
  await button(settings,'关闭').click()
  await open()
  assert.deepEqual(await shape(settings.locator('.cover-upload img')),[128,120])
  await button(settings,'调整封面').click()
  await button(modal,'3:4').click()
  await button(modal,'确认').click()
  await button(settings,'应用设置').click()
  await page.getByText('1 个平台已单独裁剪').waitFor()
  await dialog(page)
  assert.equal(await button(modal,'3:4').getAttribute('aria-pressed'),'true')
  await selectPlatform(modal,'稀土掘金')
  assert.equal(await button(modal,'16:9').getAttribute('aria-pressed'),'true')
  await button(modal,'确认').click()
  await page.getByText('2 个平台已单独裁剪').waitFor()
  await open()
  assert.deepEqual(await shape(settings.locator('.cover-upload img')),[90,120])
  await button(settings,'恢复通用封面').click()
  await button(settings,'应用设置').click()
  await page.getByText('1 个平台已单独裁剪').waitFor()
  app.assertHealthy()
})

test('cover / transparent pixels, bounded output, and a cancelled write leave the original intact',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  const source=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=3000;canvas.height=1500
    const c=canvas.getContext('2d')
    c.fillStyle='#2f8cfa';c.fillRect(800,0,2000,1500)
    return canvas.toDataURL()
  })
  await article(page,source)
  const original=await cover(page).getAttribute('src')
  const modal=await dialog(page)
  await button(modal,'原比例').click()
  await page.evaluate(()=>{
    const put=Cache.prototype.put
    Cache.prototype.put=async function(...args){
      Cache.prototype.put=put
      await new Promise(resolve=>{window.resumeCoverWrite=resolve})
      try{return await put.apply(this,args)}finally{window.stored=true}
    }
  })
  await button(modal,'确认').click()
  await page.waitForFunction(()=>!!window.resumeCoverWrite)
  await button(modal,'取消').click()
  await page.evaluate(()=>window.resumeCoverWrite())
  await page.waitForFunction(()=>window.stored)
  assert.equal(await cover(page).getAttribute('src'),original)
  await dialog(page)
  await button(modal,'原比例').click()
  await button(modal,'确认').click()
  await button(page,'恢复原图').waitFor()
  assert.deepEqual(await shape(cover(page)),[2048,1024])
  const out=await cover(page).evaluate(async img=>{
    const file=await (await fetch(img.src)).blob()
    const ctx=document.createElement('canvas').getContext('2d')
    ctx.drawImage(img,0,0)
    return {alpha:ctx.getImageData(0,0,1,1).data[3],type:file.type,bytes:file.size}
  })
  assert.equal(out.alpha,0)
  assert.equal(out.type,'image/png')
  assert.ok(out.bytes>0&&out.bytes<=2*1024*1024)
  await button(page,'恢复原图').click()
  assert.deepEqual(await shape(cover(page)),[3000,1500])
  app.assertHealthy()
})

test('cover / storage failure keeps the previous cover and the same crop can be retried with compression',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  const source=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=1280;canvas.height=1024
    const c=canvas.getContext('2d')
    const pixels=c.createImageData(canvas.width,canvas.height)
    let seed=2026
    for(let i=0;i<pixels.data.length;i++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0
      pixels.data[i]=i%4===3?255:seed>>>24
    }
    c.putImageData(pixels,0,0)
    return canvas.toDataURL()
  })
  assert.ok(Buffer.from(source.split(',')[1],'base64').length>2*1024*1024)
  await article(page,source)
  const original=await cover(page).getAttribute('src')
  const modal=await dialog(page)
  await button(modal,'1:1').click()
  await page.evaluate(()=>{
    const put=Cache.prototype.put
    Cache.prototype.put=async function(){
      Cache.prototype.put=put
      throw new DOMException('full','QuotaExceededError')
    }
  })
  await button(modal,'确认').click()
  await modal.getByRole('alert').filter({hasText:'浏览器存储空间不足'}).waitFor()
  assert.equal(await cover(page).getAttribute('src'),original)
  await button(modal,'确认').click()
  await modal.waitFor({state:'detached'})
  assert.deepEqual(await shape(cover(page)),[1024,1024])
  const out=await cover(page).evaluate(async img=>{
    const file=await (await fetch(img.src)).blob()
    return {type:file.type,bytes:file.size}
  })
  assert.equal(out.type,'image/jpeg')
  assert.ok(out.bytes>0&&out.bytes<=2*1024*1024)
  app.assertHealthy()
})

test('cover / a legacy embedded original can be cropped and restored without fetching a data URL',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  page.setDefaultTimeout(7000)
  const url=app.pictures[0].source
  await page.getByText('新建文章',{exact:true}).click()
  await page.getByLabel('文章标题').fill(title)
  await page.locator('.md-source .cm-content').click()
  await page.keyboard.insertText('本机配图\n\n![图]('+url+')')
  await page.getByLabel('我的文章').click()
  await page.locator('.article-name').filter({hasText:title}).click()
  await page.locator('.article-options summary').click()
  await button(page,'文章封面').click()
  await page.getByRole('option',{name:/正文第 1 张图/}).click()
  assert.equal(await cover(page).getAttribute('src'),url)
  await page.evaluate(()=>{
    const read=window.fetch
    window.inlineFetches=0
    window.fetch=async function(url,...rest){
      if(String(url).startsWith('data:image/')){
        window.inlineFetches++
        throw new TypeError('Failed to fetch')
      }
      return read.call(this,url,...rest)
    }
  })
  const modal=await dialog(page)
  await button(modal,'1:1').click()
  await button(modal,'确认').click()
  await modal.waitFor({state:'detached'})
  assert.deepEqual(await shape(cover(page)),[120,120])
  await button(page,'恢复原图').click()
  assert.deepEqual(await shape(cover(page)),[128,120])
  assert.equal(await page.evaluate(()=>window.inlineFetches),0)
  app.assertHealthy()
})

test('cover / an external body image used for the cover can be cropped again from local bytes',async t=>{
  const origin='https://photos-1250000000.cos.ap-shanghai.myqcloud.com'
  const app=await browserWriter(t,{origin,options:{bundled:true},pages:()=>''})
  const {page}=app
  page.setDefaultTimeout(10000)
  const url=origin+'/image-0.png'
  await page.getByText('新建文章',{exact:true}).click()
  await page.getByLabel('文章标题').fill(title)
  await page.locator('.md-source .cm-content').click()
  await page.keyboard.insertText('外链配图\n\n![图]('+url+')')
  await page.getByLabel('我的文章').click()
  await page.locator('.article-name').filter({hasText:title}).click()
  await page.locator('.article-options summary').click()
  await button(page,'文章封面').click()
  await page.getByRole('option',{name:/正文第 1 张图/}).click()
  assert.equal(await cover(page).getAttribute('src'),url)
  const modal=await dialog(page)
  await button(modal,'1:1').click()
  await button(modal,'确认').click()
  await modal.waitFor({state:'detached'})
  assert.deepEqual(await shape(cover(page)),[120,120])
  await page.route(url,route=>route.abort())
  await dialog(page)
  assert.match(await modal.innerText(),/原图 128 × 120/)
  await button(modal,'取消').click()
  await button(page,'恢复原图').click()
  assert.match(await cover(page).getAttribute('src'),/^\/_linkgo\/files\/image\//)
  assert.deepEqual(await shape(cover(page)),[128,120])
  app.assertHealthy()
})

test('cover / only commit a batch after all selected copies have been stored',async t=>{
  const app=await browserWriter(t,{origin:'https://example.test',options:{bundled:true},pages:()=>''})
  const {page}=app
  await article(page,app.pictures[0].source)
  await pickTarget(page,'微信公众号')
  await pickTarget(page,'稀土掘金')
  const original=await cover(page).getAttribute('src')
  const modal=await dialog(page)
  await button(modal,'重置').click()
  await selectPlatform(modal,'稀土掘金')
  await page.evaluate(()=>{
    const put=Cache.prototype.put
    let count=0
    Cache.prototype.put=async function(...args){
      if(++count===2){
        Cache.prototype.put=put
        throw new DOMException('full','QuotaExceededError')
      }
      return put.apply(this,args)
    }
  })
  await button(modal,'确认').click()
  await modal.getByRole('alert').filter({hasText:'存储空间不足'}).waitFor()
  await button(modal,'取消').click()
  await page.reload()
  await button(page,'调整封面').waitFor()
  assert.equal(await cover(page).getAttribute('src'),original)
  assert.equal(await page.getByText(/个平台已单独裁剪/).count(),0)
  await dialog(page)
  await button(modal,'重置').click()
  await selectPlatform(modal,'稀土掘金')
  await button(modal,'确认').click()
  await page.getByText('2 个平台已单独裁剪').waitFor()
  assert.equal(await cover(page).getAttribute('src'),original)
  app.assertHealthy()
})
