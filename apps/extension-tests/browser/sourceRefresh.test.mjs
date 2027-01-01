import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {articleSite,importArticle,chooseTargets,positions,title,sourceOrigins} from './articleFlow.mjs'
import {logger,juejinWriter} from './articleTargets.mjs'

async function openPopup(t,platform){
  const app=await browserWriter(t,{...articleSite(platform),options:{bundled:true}})
  const popup=await app.context.newPage()
  const original=await app.context.newPage()
  await original.goto(sourceOrigins[platform]+(platform==='wechat'?'/s/local-test':'/writer/article/details/2839401'))
  await original.bringToFront()
  await popup.goto(new URL('popup.html',app.page.url()).href)
  const button=popup.locator('#open:not([hidden]):enabled')
  await button.waitFor({timeout:5000})
  assert.equal(await button.textContent(),'导入到文章编辑器')
  return {app,popup,original,button}
}

for(const platform of ['csdn','wechat']){
  test(platform+' / the popup reads late paragraphs when clicked, without modifying the page',async t=>{
    const {app,button,original}=await openPopup(t,platform)
    const root=original.locator('#content_views,#js_content')
    await root.evaluate(node=>node.insertAdjacentHTML('afterbegin','<p>原文补齐的首段</p>'))
    const before=await root.innerHTML()
    const [editor]=await Promise.all([app.context.waitForEvent('page',{timeout:8000}),button.evaluate(el=>el.click())])
    await editor.getByLabel('文章标题').waitFor({timeout:14000})
    assert.equal(await editor.getByLabel('文章标题').inputValue(),title)
    await editor.locator('.md-source .cm-line').first().waitFor({timeout:5000})
    assert.match((await editor.locator('.md-source .cm-line').allTextContents()).join('\n'),/原文补齐的首段/)
    assert.equal(await root.innerHTML(),before)
    app.assertHealthy()
  })

  for(const change of ['paywall','replaced','otherTitle']){
    test(platform+' / no stale import after '+change+' appears on the same URL',async t=>{
      const {app,popup,button,original}=await openPopup(t,platform)
      const before=app.context.pages().length
      if(change==='replaced')await original.reload()
      if(change==='paywall')await original.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<section class="paywall">仅显示预览</section>'))
      if(change==='otherTitle')await original.locator('#articleContentId,#activity-name').evaluate(h=>h.textContent='切换后的另一篇')
      await button.evaluate(el=>el.click())
      await button.waitFor({timeout:4000})
      assert.equal(app.context.pages().length,before)
      assert.equal(await button.textContent(),'重新读取')
      assert.match(await popup.locator('#summary').textContent(),change==='paywall'?/部分正文/:/已切换|已变化/)
      app.assertHealthy()
    })
  }

  test(platform+' / expired lazy links, responsive sets and placeholder images reach a single Juejin draft in order',async t=>{
    const site=articleSite(platform)
    const host='https://'+site.imageHosts[0]
    const log=logger(),reads=[]
    function pages(url){
      const html=site.pages(url)
      if(!html)return
      return html.replace(/<img alt="照片(\d+)"[^>]*>/g,(tag,n)=>{
        const src=host+'/image-'+n+'.png'
        const placeholder='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
        const attrs=[
          'data-original="'+host+'/expired.png" data-src="'+src+'"',
          'data-actualsrc="'+src+'" data-src="'+host+'/placeholder.png"',
          'data-srcset="'+host+'/image-10.png 100w, '+src+'?format=webp,w_1600 1600w"',
          'width="1" height="1" data-original-url="'+src+'"',
          'data-lazyload="'+src+'"',
          'data-original-src="'+src+'" data-url="undefined"',
          'data-origin-src="'+src+'"'
        ][n]
        return '<img alt="照片'+n+'" src="'+placeholder+'" '+attrs+'>'
      })
    }
    const app=await browserWriter(t,{...site,pages,imagePath:path=>{reads.push(path);return path},options:{bundled:true},otherSites:[juejinWriter(log)]})
    const editor=await importArticle(app,platform)
    assert.equal(reads.filter(path=>path==='/expired.png').length,1)
    assert.deepEqual(reads.filter(path=>path!=='/expired.png').sort(),positions.map(n=>'/image-'+n+'.png'))
    await chooseTargets(editor,['juejin'])
    await editor.locator('.delivery-status').filter({hasText:/已建稿|需要处理|保存待确认/}).waitFor({timeout:30000})
    assert.equal(await editor.locator('.delivery-status').textContent(),'已建稿')
    assert.deepEqual(log.uploads,positions)
    assert.equal(log.writes.length,1)
    const saved=log.writes[0].mark_content
    assert.match(saved,/图注0.*图注1.*图注2.*运行流程.*图注3.*图注4.*图注5.*图注6.*收尾段落/s)
    assert.doesNotMatch(saved,/expired|placeholder|data:image|_linkgo|csdnimg\.cn|qpic\.cn/)
    app.assertHealthy()
  })
}
