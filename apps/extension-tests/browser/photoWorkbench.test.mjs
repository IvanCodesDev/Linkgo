import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {infoqSite} from './infoqWriter.mjs'
import {huaweiSite} from './huaweiWriter.mjs'

const title='分发笔记与多图校对'
const urls=body=>Array.from(body.matchAll(/image-(\d+)\.png/g),match=>Number(match[1]))

// Go through the installed editor, including the upload dialog and its
// randomly assigned image markers. Only the two publisher sites are local.
async function start(page,pictures){
  page.setDefaultTimeout(15000)
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill(title)
  const body=page.locator('.md-source .cm-content')
  await body.click()
  await page.keyboard.insertText('## 第一段\n\n多图正文开始。\n\n')
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByLabel('上传图片',{exact:true}).click()])
  await picker.setFiles(pictures.map(({source},index)=>({
    name:'photo-'+index+'.png',mimeType:'image/png',buffer:Buffer.from(source.split(',')[1],'base64')
  })))
  await body.getByText('photo-'+(pictures.length-1)).first().waitFor()
  await body.press('Control+End')
  await page.keyboard.insertText('\n\n最后一段。')
  for(const name of ['InfoQ','华为云开发者社区'])await page.locator('aside label.platform').getByText(name,{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  await page.locator('dialog[open]').getByRole('button',{name:/^(分发到 2 个平台|确认转换并分发)$/}).click()
  await page.locator('.delivery-status').nth(1).waitFor()
}

for(const [scenario,n,options] of [
  ['one reload recovers without a manual retry',9,{interruptAt:6}],
  ['restart before repairing the suffix',9,{interruptSlots:[8,7,6,5]}],
  ['fourth preview and late picker',12,{needsFrameAt:3}]
]){
  test('Workbench / InfoQ and Huawei Cloud in one task, '+scenario,async t=>{
    const client=await browserWriter(t,{...infoqSite({bundled:true,...options}),
      otherSites:[huaweiSite({mode:'late picker'})]})
    const {visits,events}=client
    const order=Array.from({length:n},(_,i)=>i)
    let page=client.page
    const completed=()=>page.locator('.delivery-status').filter({hasText:'已建稿'})
    const control=()=>page.getByRole('button',{name:'补齐原稿配图',exact:true})
    const infoq=()=>events.filter(e=>'upload' in e&&'hidden' in e).map(e=>e.upload)
    const huawei=()=>events.filter(e=>e.method==='picker').map(e=>e.upload)
    const wait=async()=>{
      await page.locator('.delivery-status').filter({hasText:/^(已建稿|保存待确认|需要处理|需登录|平台拒绝|编辑器未就绪|简介待核对)$/}).nth(1).waitFor({timeout:160000})
      client.assertHealthy()
    }
    try{
      await start(page,client.pictures.slice(0,n))
      await wait()
      const task=page.url()
      if(options.interruptSlots){
        // Each interruption persists one more photo. After three automatic
        // continuations the user must still be able to resume the same draft.
        assert.equal(await completed().count(),1)
        assert.deepEqual(infoq(),options.interruptSlots)
        assert.deepEqual(huawei(),order)
        await control().waitFor()
        page=await client.restart()
        page.setDefaultTimeout(15000)
        assert.equal(page.url(),task)
        await control().click()
        await completed().nth(1).waitFor({timeout:100000})
      }
      assert.equal(await completed().count(),2)
      assert.ok(events.some(e=>e.available))
      assert.ok(!events.some(e=>e.stuck||e.unexpected))
      if(options.needsFrameAt!==undefined)assert.ok(events.some(e=>e.replaced===3&&e.hidden===false))
      else assert.equal(events.filter(e=>e.autosave).length,options.interruptSlots?.length??1)
      await page.reload()
      await wait()
      assert.equal(await completed().count(),2)
      assert.equal(await page.evaluate(()=>document.hidden),false)
      assert.deepEqual(huawei(),order)
      assert.deepEqual(infoq(),order.toReversed())
      assert.equal(visits.filter(path=>path==='/draftbox').length,1)
      const saved=events.filter(e=>e.saved).map(e=>e.saved)
      assert.equal(saved.length,2)
      const markdown=saved.find(e=>e.markdown)
      const html=saved.find(e=>typeof e==='string')
      assert.equal(markdown.title,title)
      for(const source of [markdown.markdown,html]){
        assert.match(source,/多图正文开始。.*最后一段。/s)
        assert.deepEqual(urls(source),order)
        assert.doesNotMatch(source,/linkgoasset|blob:|_linkgo\/files/)
      }
      client.assertHealthy()
    }catch(error){
      t.diagnostic(JSON.stringify({visits,infoq:infoq(),huawei:huawei(),text:(await page.locator('body').innerText()).slice(-720)}))
      throw error
    }
  })
}
