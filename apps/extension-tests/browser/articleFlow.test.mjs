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

for(const mode of ['missing','extra','duplicate','reorder','repeat','valid']){
  test('csdn / image bindings '+mode+' before opening the writer and on corrected retry',async t=>{
    const log=logger(),app=await browserWriter(t,csdnWriter(log))
    const [a,b,c]=app.pictures.slice(0,3).map((file,i)=>({...file,marker:'linkgoasset'+String(i).repeat(32)}))
    const body=mode==='repeat'?[a,b,a]:[a,b]
    const images=mode==='missing'?[a]:mode==='extra'?[a,b,c]:mode==='duplicate'?[a,{...c,marker:a.marker},b]:[a,b]
    const markdown='正文\n\n'+body.map(({marker})=>'![图]('+marker+')').join('\n\n')
    const html=order=>'<p>正文</p>'+order.map(({marker})=>'<img src="'+marker+'">').join('')
    const article={title,platform:'csdn',taskId:'bindings',html:html(mode==='reorder'?[b,a]:body),markdown,images}
    const before=app.visits.slice()
    let result=await app.deliver(article)
    if(!['valid','repeat'].includes(mode)){
      assert.match(result.error||'',/CSDN.*(图片|配图)/)
      assert.deepEqual(app.visits,before)
      assert.deepEqual(log.uploads,[])
      assert.equal(log.writes.length,0)
      result=await app.deliver({...article,attempt:'2',html:html(body),images:[a,b]})
    }
    app.assertHealthy()
    assert.equal(result.url,'https://editor.csdn.net/md/?articleId='+csdnId,JSON.stringify(result))
    assert.deepEqual(log.uploads,[0,1])
    assert.equal(log.writes.length,1)
    assert.deepEqual(log.reads,[csdnId])
    for(const text of [log.writes[0].content,log.writes[0].markdowncontent]){
      assert.doesNotMatch(text,/linkgoasset/)
      assert.deepEqual([...text.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),mode==='repeat'?[0,1,0]:[0,1])
    }
  })
}

for(const mode of ['resume','switch','unknown','read','collision','late']){
  test('csdn / original author and verified pictures survive browser restart / '+mode,async t=>{
    const log=logger(),site=csdnWriter(log)
    let author=mode==='unknown'?'':'alice',first=true
    const app=await browserWriter(t,{...site,pages:url=>{
      const page=site.pages(url)
      if(!page||!author)return page
      const header='<header id="csdn-toolbar"><div class="toolbar-btn-user"><a href="https://blog.csdn.net/'+author+'">作者</a></div></header>'
      if(mode==='late'&&!first)return page+'<script>setTimeout(()=>document.body.insertAdjacentHTML("beforeend",'+JSON.stringify(header)+'),1050)</script>'
      return header+page
    },api:req=>{
      const response=site.api(req)
      if(!first)return response
      if(mode==='read'){
        if(log.reads.length)response.json.statusCode=429
      }else if(req.url.pathname==='/picture'&&log.uploads.length===3){
        if(mode==='collision')response.json.data.data.imageUrl='https://i-blog.csdnimg.cn/image-0.png?stale=1'
        else response.json.success=false
      }
      return response
    }})
    const post=(prefix,extra={})=>{
      const images=app.pictures.slice(0,4).map((file,i)=>({...file,marker:prefix+i}))
      const markdown=images.map(item=>'![图]('+item.marker+')').join('\n\n')
      const html=images.map(item=>'<img src="'+item.marker+'">').join('')
      return app.deliver({taskId:'interrupted',attempt:prefix,platform:'csdn',title,images,markdown,html,...extra})
    }
    const result=await post('first')
    assert.match(result.error||'',mode==='read'?/限制读取/:mode==='collision'?/地址重复/:/上传/)
    const reading=mode==='read'
    assert.equal(log.writes.length,reading?1:0)
    assert.deepEqual(log.uploads,reading?[0,1,2,3]:[0,1,2])
    first=false
    await app.restart()
    const extra=reading?{verifyOnly:true,requireDraftId:true,images:[],html:'',markdown:''}:{}
    if(reading||mode==='switch'){
      author='bob'
      const switched=await post('wrong',extra)
      assert.match(switched.error||'',/账号/,JSON.stringify(switched))
      assert.deepEqual(log.uploads,reading?[0,1,2,3]:[0,1,2])
      assert.deepEqual(log.reads,reading?[csdnId]:[])
      assert.equal(log.writes.length,reading?1:0)
      author='alice'
    }
    const saved=await post('retry',extra)
    app.assertHealthy()
    assert.equal(saved.url,'https://editor.csdn.net/md/?articleId='+csdnId,JSON.stringify(saved))
    assert.deepEqual(log.uploads,reading?[0,1,2,3]:['unknown','collision'].includes(mode)?[0,1,2,0,1,2,3]:[0,1,2,2,3])
    assert.equal(log.writes.length,1)
    assert.deepEqual(log.reads,reading?[csdnId,csdnId]:[csdnId])
    for(const text of [log.writes[0].content,log.writes[0].markdowncontent]){
      assert.deepEqual([...text.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),[0,1,2,3])
    }
  })
}

for(const phase of ['upload','save','read','switch','control']){
  test('csdn / conflicting writer response or account change / '+phase,async t=>{
    const log=logger(),site=csdnWriter(log)
    let fault=true
    const app=await browserWriter(t,{...site,pages:url=>{
      const page=site.pages(url)
      if(!page||phase!=='switch')return page
      // Let the toolbar switch after the synchronous ready probe returns.
      return '<header id="csdn-toolbar"><div class="toolbar-btn-user"><a href="https://blog.csdn.net/alice">作者</a></div></header>'+
        page+'<script>Object.defineProperty(document.querySelector("input"),"maxLength",{get(){'+
        'queueMicrotask(()=>document.querySelector("a").href="https://blog.csdn.net/bob");return 100}})</script>'
    },api:request=>{
      const response=site.api(request)
      if(fault){
        if(phase==='upload'&&request.url.pathname==='/picture')response.json.success=false
        if(phase==='save'&&log.writes.length&&!log.reads.length)response.json.body.statusCode=503
        if(phase==='read'&&log.reads.length)response.json.statusCode=429
      }
      return response
    }})
    const article={title,platform:'csdn',taskId:'reply',html:'<p>正文</p>',markdown:'正文'}
    if(phase==='upload'){
      article.images=[app.pictures[0]]
      article.html+='<img src="picture-0">'
      article.markdown+='\n\n![图](picture-0)'
    }
    const result=await app.deliver(article)
    app.assertHealthy()
    assert.equal(log.writes.length,['upload','switch'].includes(phase)?0:1)
    assert.equal(log.reads.length,['read','control'].includes(phase)?1:0)
    if(phase==='control')assert.ok(result.url)
    else{
      assert.ok(!result.url,JSON.stringify(result))
      assert.match(result.error||'',({switch:/账号/,upload:/图片上传/,save:/核对/,read:/限制读取/})[phase])
    }
    if(phase==='read'){
      assert.equal(result.hasDraftId,true)
      fault=false
      await app.restart()
      const checked=await app.deliver({...article,attempt:'check',requireDraftId:true,verifyOnly:true})
      assert.equal(checked.url,'https://editor.csdn.net/md/?articleId='+csdnId,JSON.stringify(checked))
      assert.deepEqual(log.reads,[csdnId,csdnId])
      assert.equal(log.writes.length,1)
      app.assertHealthy()
    }
  })
}

for(const signed of [false,true])test('csdn / native images keep public transformations and never embed signed previews, signed response '+signed,async t=>{
  const log=logger(),app=await browserWriter(t,csdnWriter(log,{signed}))
  const queries=['?fit=small','?expires=1','?Token=private','?X-Oss-Expires=3600','?expires=4102444800']
  const images=queries.map((query,i)=>({marker:'linkgoasset'+String(i).repeat(32),source:'https://i-blog.csdnimg.cn/image-'+i+'.png'+query}))
  const result=await app.deliver({platform:'csdn',title,images,
    html:'<p>正文</p>'+images.map(({marker})=>'<img src="'+marker+'">').join(''),
    markdown:'正文\n\n'+images.map(({marker})=>'![图]('+marker+')').join('\n\n')})
  app.assertHealthy()
  assert.deepEqual(log.uploads,[1,2,3,4],JSON.stringify(result))
  if(signed){
    assert.equal(log.writes.length,0)
    assert.match(JSON.stringify(result),/长期可用/)
    assert.doesNotMatch(JSON.stringify(result),/temporary|private/)
    return
  }
  assert.equal(log.writes.length,1)
  assert.deepEqual(log.reads,[csdnId])
  for(const body of [log.writes[0].content,log.writes[0].markdowncontent]){
    assert.ok(body.includes(images[0].source))
    assert.doesNotMatch(body,/token|expires|linkgoasset/i)
    assert.deepEqual([...body.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),[0,1,2,3,4])
  }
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

for(const [suffix,valid] of [
  ['?token=temporary',false],['?Expires=4102444800&Signature=test',false],['?x-oss-expires=3600',false],
  ['#token=temporary',false],['?wx_fmt=png&from=appmsg&wx_lazy=1',true],['?wx_fmt=jpeg#imgIndex=1',true]
])test('wechat / public body and cover URL '+suffix,async t=>{
  const log=logger(),site=wechatWriter(log)
  const url='https://mmbiz.qpic.cn/mmbiz_png/abc/0'+suffix
  let first=true
  const app=await browserWriter(t,{...site,api:req=>{
    const response=site.api(req)
    if(req.url.pathname==='/cgi-bin/filetransfer'&&first)response.json.cdn_url=url
    return response
  }})
  const article={title,platform:'wechat',taskId:'links',html:'<p>正文</p><img src="picture-0">',images:[app.pictures[0]],cover:'picture-0'}
  const result=await app.deliver(article)
  app.assertHealthy()
  if(valid){
    assert.equal(result.mediaId,wxId)
    assert.equal(log.writes.length,1)
    assert.equal(log.writes[0].cdn_url0,url)
    assert.ok(log.writes[0].content0.includes(url.replaceAll('&','&amp;')))
    return
  }
  assert.equal(log.writes.length,0)
  assert.equal(result.mediaId,undefined)
  assert.match(result.error,/第 1\/1 张图片.*临时/)
  assert.doesNotMatch(JSON.stringify(result),/token|temporary|mmbiz|Signature/i)
  first=false
  const retried=await app.deliver({...article,attempt:'fixed'})
  app.assertHealthy()
  assert.equal(retried.mediaId,wxId)
  assert.equal(log.writes.length,1)
  assert.deepEqual(log.uploads,[0,0])
  assert.match(log.writes[0].cdn_url0,/image-0\.png/)
  assert.doesNotMatch(log.writes[0].content0,/temporary|Signature|x-oss-expires/)
})

for(const phase of ['upload-code','upload-failed','save-limited','save-code','save-denied','clear-denial','control']){
  test('wechat / upload or save response with conflicting fields / '+phase,async t=>{
    const log=logger(),site=wechatWriter(log)
    let fault=true
    const app=await browserWriter(t,{...site,api:request=>{
      const response=site.api(request)
      if(!fault)return response
      if(request.url.pathname==='/cgi-bin/filetransfer'){
        if(phase==='upload-code')response.json.statusCode=503
        if(phase==='upload-failed')response.json.ok=false
      }else{
        if(phase==='save-limited')response.json.statusCode=429
        if(phase==='save-code')response.json.errCode=503
        if(phase==='save-denied')response.json={base_resp:{ret:200003},statusCode:503}
        if(phase==='clear-denial')response.json={base_resp:{ret:200003},success:false}
      }
      return response
    }})
    const uploading=phase.startsWith('upload')
    const article={title,platform:'wechat',taskId:'responses',html:'<p>正文</p>',images:[]}
    if(uploading){
      article.html+='<img src="picture-0">'
      article.images=[app.pictures[0]]
    }
    const result=await app.deliver(article)
    app.assertHealthy()
    assert.equal(log.writes.length,uploading?0:1)
    assert.deepEqual(log.uploads,uploading?[0]:[])
    fault=false
    if(uploading||phase==='clear-denial'){
      assert.equal(result.uncertain,undefined)
      assert.match(result.error||'',uploading?/未确认第 1\/1 张图片上传结果/:/重新登录/)
      const saved=await app.deliver({...article,attempt:'corrected'})
      assert.equal(saved.mediaId,wxId,JSON.stringify(saved))
      assert.equal(log.writes.length,uploading?1:2)
      assert.deepEqual(log.uploads,uploading?[0,0]:[])
    }else if(phase==='control')assert.equal(result.mediaId,wxId)
    else{
      assert.equal(result.mediaId,undefined)
      assert.equal(result.uncertain,true)
      assert.match(result.error,/核对/)
      assert.doesNotMatch(result.error,/重新登录/)
      const visits=app.visits.slice()
      await app.restart()
      assert.deepEqual(await app.deliver({...article,attempt:'reconnected'}),result)
      assert.deepEqual(app.visits,visits)
      assert.equal(log.writes.length,1)
    }
    app.assertHealthy()
  })
}

for(const mode of ['missing','duplicate','unbound body','shared','separate','no cover']){
  test('wechat / cover marker '+mode+' keeps the intended slots and lets only a valid article through',async t=>{
    const log=logger(),app=await browserWriter(t,wechatWriter(log))
    const [first,second]=app.pictures
    const images=mode==='duplicate'?[first,{...second,marker:first.marker}]:mode==='separate'?[first,second]:[first]
    const cover=mode==='missing'||mode==='separate'?second.marker:mode==='no cover'?undefined:first.marker
    const original='<p>示例代码 src="picture-0"</p>'
    const html=original+'<img alt="a > b" src="picture-0"><img src="picture-0">'+(mode==='unbound body'?'<img src="orphan">':'')
    const article={platform:'wechat',taskId:'marker',title,html,cover,images}
    const before=app.visits.slice()
    const result=await app.deliver(article)
    if(['missing','duplicate','unbound body'].includes(mode)){
      assert.match(result.error||'',/封面|配图|正文.*图片/)
      assert.deepEqual(app.visits,before)
      assert.deepEqual(log.uploads,[])
      assert.equal(log.writes.length,0)
      const fixed=await app.deliver({...article,attempt:'2',cover:first.marker,images:[first],html:original+'<img src="picture-0">'})
      assert.equal(fixed.mediaId,wxId,JSON.stringify(fixed))
      assert.deepEqual(log.uploads,[0])
      assert.equal(log.writes.length,1)
      return
    }
    assert.equal(result.mediaId,wxId,JSON.stringify(result))
    assert.deepEqual(log.uploads,mode==='separate'?[0,1]:[0])
    assert.equal(log.writes.length,1)
    const saved=log.writes[0]
    assert.ok(saved.content0.startsWith(original),saved.content0)
    assert.equal(saved.content0.match(/image-0\.png/g).length,2)
    assert.equal(saved.fileid0,mode==='separate'?'1501':mode==='shared'?'1500':'')
    assert.doesNotMatch(saved.content0,/image-1\.png/)
    app.assertHealthy()
  })
}

for(const coverId of [1500,'0 ','-1','null'])test('wechat / refuses an ambiguous cover ID '+JSON.stringify(coverId),async t=>{
  const log=logger(),problem={coverId}
  const app=await browserWriter(t,{...articleSite('csdn'),options:{bundled:true},otherSites:[wechatWriter(log,problem)]})
  const editor=await importArticle(app,'csdn')
  await pickCover(editor,app)
  await chooseTargets(editor,['wechat'])
  const row=editor.locator('.delivery-row').filter({hasText:names.wechat})
  await row.filter({hasText:/已建稿|封面编号/}).waitFor({timeout:25000})
  assert.match(await row.innerText(),/封面编号/)
  assert.deepEqual(log.uploads,[...positions,'cover'])
  assert.equal(log.writes.length,0)
  problem.coverId='2500'
  await row.getByRole('button',{name:'重试此平台'}).click()
  await row.filter({hasText:'已建稿'}).waitFor({timeout:30000})
  assert.equal(log.writes.length,1)
  assert.equal(log.writes[0].fileid0,'2500')
  assert.match(log.writes[0].cdn_url0,/image-cover\.png/)
  app.assertHealthy()
})

test('Zhihu / a duplicate upload survives reload as a conflict until the original draft is fixed',async t=>{
  const log=logger()
  const app=await browserWriter(t,{...articleSite('csdn'),options:{bundled:true},otherSites:[zhihuWriter(log,{aliasUpload:true})]})
  const editor=await importArticle(app,'csdn')
  await chooseTargets(editor,['zhihu'])
  const row=editor.locator('.delivery-row').filter({hasText:names.zhihu})
  const conflict=async()=>{
    await row.locator('.delivery-status').filter({hasText:/^(已建稿|保存待确认|内容待核对|需要处理)$/}).waitFor({timeout:45000})
    assert.match(await row.innerText(),/第 1、2 张配图指向同一地址/)
    assert.equal(await row.getByRole('button',{name:/重试|再试/}).count(),0)
    assert.doesNotMatch(await row.innerText(),/https:|image-0|base64/)
  }
  const recheck=async()=>{
    const before=log.reads.length
    await row.getByRole('button',{name:/^核对(分发结果|原稿)$/}).click()
    await t.waitFor(()=>assert.ok(log.reads.length>before),{timeout:15000})
  }
  await conflict()
  assert.deepEqual([...log.writes[0].html.matchAll(/image-(\d+)\.png/g)].map(m=>+m[1]),[0,0,2,3,4,5,6])
  await editor.reload()
  await conflict()
  await recheck()
  await conflict()
  // A correction to the saved draft should allow read-only recovery.
  let seen=0
  log.writes[0].html=log.writes[0].html.replace(/image-0\.png/g,()=>seen++?'image-1.png':'image-0.png')
  await recheck()
  await row.filter({hasText:/已建稿/}).waitFor({timeout:17000})
  assert.ok(log.reads.every(id=>id===zhId))
  assert.equal(log.writes.length,1)
  assert.deepEqual(log.uploads,positions)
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
