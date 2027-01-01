import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {articleSite,importArticle,chooseTargets,title,names,code,reference,positions} from './articleFlow.mjs'
import {logger,csdnWriter,wechatWriter,juejinWriter,zhihuWriter,wxId,csdnId,jjId,zhId} from './articleTargets.mjs'

for(const platform of ['wechat','csdn'])test(platform+' / actual popup imports a seven-image article even with a stale placeholder',async t=>{
  const app=await browserWriter(t,{...articleSite(platform,{stale:true}),options:{bundled:true}})
  await importArticle(app,platform)
  app.assertHealthy()
})

function checkText(body){
  const plain=body.replace(/<\/?span\b[^>]*>/g,'')
  assert.match(plain,/图注0.*开头段落.*参考链接.*图注1.*图注2.*运行流程.*if ready:.*write\(\).*finish\(\).*图注3.*图间说明.*图注4.*图注5.*图注6.*收尾段落/s)
  assert.ok(plain.includes(code),plain.slice(0,800))
  assert.ok(body.replaceAll('&amp;','&').includes(reference),body.slice(0,500))
  assert.doesNotMatch(body,/linkgoasset|_linkgo\/files|data:image|blob:|复制代码|tracking/)
}

async function pickCover(editor,app){
  const [picker]=await Promise.all([editor.waitForEvent('filechooser'),editor.getByRole('button',{name:'上传封面'}).click()])
  await picker.setFiles({name:'cover.png',mimeType:'image/png',buffer:Buffer.from(app.pictures[0].source.split(',')[1],'base64')})
  await editor.getByRole('button',{name:'移除封面'}).waitFor()
}

for(const from of ['wechat','csdn'])for(const order of [positions,[0,1,2,3,0,1,0]]){
  const label=order===positions?'seven original images':'reused images with separate captions'
  test(from+' / popup to cross-platform drafts preserves '+label+' and one article per target',t=>crossPlatform(t,from,order))
}

async function crossPlatform(t,from,order){
  const log={wechat:logger(),csdn:logger(),juejin:logger(),zhihu:logger()}
  const target=from==='wechat'?'csdn':'wechat'
  const sites=[target==='wechat'?wechatWriter(log.wechat,{cold:true,hidden:true}):csdnWriter(log.csdn),
    juejinWriter(log.juejin,{repeat:true}),zhihuWriter(log.zhihu,{placeholder:from==='csdn'})]
  const app=await browserWriter(t,{...articleSite(from,{order}),options:{bundled:true,throttle:order!==positions},otherSites:sites})
  const editor=await importArticle(app,from)
  const selected=[target,'juejin','zhihu']
  editor.setDefaultTimeout(12000)
  await pickCover(editor,app)
  await chooseTargets(editor,selected)
  const statuses=editor.locator('.delivery-status')
  const allDone=async()=>{
    await statuses.filter({hasText:/^(已建稿|保存待确认|需要处理|需登录|平台拒绝|编辑器未就绪|简介待核对)$/})
      .nth(selected.length-1).waitFor({timeout:45000}).catch(async error=>{
        app.assertHealthy()
        t.diagnostic(JSON.stringify({visits:app.visits,statuses:await statuses.allTextContents()}))
        throw error
      })
    app.assertHealthy()
    assert.deepEqual(await statuses.allTextContents(),selected.map(()=>'已建稿'),(await editor.locator('.delivery-list').innerText()).slice(0,600))
  }
  await allDone()
  for(const id of selected){
    const data=log[id]
    // Zhihu receives all the pictures via one paste. The three upload
    // APIs may reuse the same file at multiple positions in the article.
    const unique=[...new Set(order)]
    assert.deepEqual(data.uploads,id==='zhihu'?order:id==='csdn'?unique:[...unique,'cover'],id)
    assert.equal(data.writes.length,1)
    const saved=data.writes[0]
    assert.equal(saved.title??saved.title0,title)
    const body=saved.markdowncontent??saved.mark_content??saved.content0??saved.html
    checkText(id==='zhihu'?decodeURIComponent(body):body)
    const images=id==='juejin'?[...body.matchAll(/73owjymdk6\/(\d+)/g)].map(m=>Number(m[1])-1):
      [...body.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1]))
    assert.deepEqual(images,order,id)
    if(id==='csdn')checkText(saved.content)
    if(id==='wechat')assert.match(saved.cdn_url0,/image-cover\.png/)
    if(id==='juejin')assert.ok(saved.cover_image.includes('73owjymdk6/'+(unique.length+1)+'~'))
  }
  await editor.reload()
  await allDone()
  for(const id of selected){
    const row=editor.locator('.delivery-row').filter({hasText:names[id]})
    const link=row.getByText('打开草稿编辑页',{exact:true})
    const [view]=await Promise.all([editor.context().waitForEvent('page',{timeout:12000}),link.click()])
    const selector={wechat:'#js_editor_insertarea',csdn:'main',juejin:'.CodeMirror',zhihu:'.public-DraftEditor-content'}[id]
    await view.locator(selector).waitFor({timeout:10000})
    const text=await view.locator(selector).textContent()
    assert.match(text,/图注0.*运行流程.*图注3.*图注6.*收尾段落/s)
    if(id!=='juejin')assert.equal(await view.locator(selector+' img').count(),7)
    await view.close()
    const expected={csdn:csdnId,wechat:wxId,juejin:jjId,zhihu:zhId}[id]
    assert.ok(log[id].reads.length&&log[id].reads.every(read=>read===expected))
    assert.equal(log[id].writes.length,1)
  }
  app.assertHealthy()
}

for(const target of ['csdn','wechat'])test(target+' / two different uploads returning one object block the save and a corrected retry starts clean',async t=>{
  const from=target==='wechat'?'csdn':'wechat'
  const log=logger(),problem={collision:true}
  const site=target==='wechat'?wechatWriter(log,problem):csdnWriter(log,problem)
  const app=await browserWriter(t,{...articleSite(from),options:{bundled:true},otherSites:[site]})
  const editor=await importArticle(app,from)
  await pickCover(editor,app)
  await chooseTargets(editor,[target])
  const row=editor.locator('.delivery-row').filter({hasText:names[target]})
  await row.filter({hasText:/已建稿|地址重复|保存待确认|需要处理/}).waitFor({timeout:25000})
  assert.match(await row.innerText(),new RegExp('第 2/'+(target==='wechat'?8:7)+' 张图片.*第 1 张.*地址重复'))
  assert.deepEqual(log.uploads,[0,1])
  assert.equal(log.writes.length,0)
  problem.collision=false
  await row.getByRole('button',{name:'重试此平台'}).click()
  await row.filter({hasText:'已建稿'}).waitFor({timeout:30000}).catch(async err=>{
    app.assertHealthy()
    throw Error(await row.innerText(),{cause:err})
  })
  assert.deepEqual(log.uploads,[0,1,...positions,...(target==='wechat'?['cover']:[])])
  assert.equal(log.writes.length,1)
  const saved=log.writes[0].content0??log.writes[0].content
  assert.deepEqual([...saved.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),positions)
  app.assertHealthy()
})

test('Zhihu / rechecking a swapped photo pair after reload reuses the original draft and visits a lazy final picture',async t=>{
  const log=logger(),problem={swap:true,lazy:true}
  const app=await browserWriter(t,{...articleSite('csdn'),options:{bundled:true},otherSites:[zhihuWriter(log,problem)]})
  const editor=await importArticle(app,'csdn')
  await chooseTargets(editor,['zhihu'])
  const row=editor.locator('.delivery-row').filter({hasText:names.zhihu})
  const swapped=()=>row.filter({hasText:/配图顺序与保存前不符/}).waitFor({timeout:33000}).catch(async e=>{
    app.assertHealthy()
    throw Error(await row.innerText(),{cause:e})
  })
  await swapped()
  const recheck=()=>row.getByRole('button',{name:/^核对(分发结果|原稿)$/}).click()
  await editor.reload()
  await swapped()
  const initial=log.reads.length
  await recheck()
  await t.waitFor(()=>assert.ok(log.reads.length>initial),{timeout:12000})
  await swapped()
  problem.swap=false
  await recheck()
  await row.filter({hasText:/已建稿/}).waitFor({timeout:16000})
  assert.ok(log.reads.every(id=>id===zhId))
  assert.equal(log.writes.length,1)
  assert.deepEqual(log.uploads,positions)
  app.assertHealthy()
})

for(const from of ['wechat','csdn'])test(from+' / conflicting receipts and Zhihu edits stay unconfirmed across reloads without repeating a write',async t=>{
  const target=from==='wechat'?'csdn':'wechat'
  const log={[target]:logger(),zhihu:logger()}
  const problem={limited:true,partial:true,changedLink:from==='wechat',preview:from==='csdn'}
  const sites=[target==='wechat'?wechatWriter(log.wechat,problem):csdnWriter(log.csdn,problem),zhihuWriter(log.zhihu,problem)]
  const app=await browserWriter(t,{...articleSite(from),options:{bundled:true},otherSites:sites})
  const editor=await importArticle(app,from)
  editor.setDefaultTimeout(12000)
  await pickCover(editor,app)
  await chooseTargets(editor,[target,'zhihu'])
  const row=id=>editor.locator('.delivery-row').filter({hasText:names[id]})
  const waitFor=async(id,pattern,timeout=48000)=>{
    await row(id).filter({hasText:pattern}).waitFor({timeout}).catch(async error=>{
      app.assertHealthy()
      throw Error((await editor.locator('.delivery-list').innerText()).slice(0,690),{cause:error})
    })
    app.assertHealthy()
  }
  const uncertain=async()=>{
    await waitFor(target,target==='wechat'?/尚未确认结果|保存待确认/:/暂时限制读取/)
    await waitFor('zhihu',problem.preview?/第 1 张配图仍为临时预览/:/链接目标或位置不符/)
    assert.equal(await editor.getByText('已建稿',{exact:true}).count(),0)
    assert.equal(await editor.getByText('重试此平台',{exact:true}).count(),0)
    if(target==='csdn')assert.deepEqual(log.csdn.reads,[csdnId])
    for(const id of [target,'zhihu']){
      const action=id==='csdn'?'核对原稿':'核对分发结果'
      assert.equal(await row(id).getByRole('button',{name:action,exact:true}).count(),1)
      assert.equal(log[id].writes.length,1)
      assert.deepEqual(log[id].uploads,id==='wechat'?[...positions,'cover']:positions)
    }
  }
  await uncertain()
  await editor.reload()
  await uncertain()
  Object.assign(problem,{changedLink:false,preview:false,limited:false})
  for(const id of target==='wechat'?['zhihu']:['zhihu','csdn']){
    await row(id).getByRole('button',{name:/^核对(分发结果|原稿)$/}).click()
    await waitFor(id,/已建稿/,18000)
    const expected=id==='csdn'?csdnId:zhId
    assert.ok(log[id].reads.length>1&&log[id].reads.every(value=>value===expected))
  }
  if(target==='wechat')await waitFor('wechat',/尚未确认结果|保存待确认/)
  for(const id of [target,'zhihu']){
    assert.equal(log[id].writes.length,1)
    assert.deepEqual(log[id].uploads,id==='wechat'?[...positions,'cover']:positions)
  }
  app.assertHealthy()
})
