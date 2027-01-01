import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from './longArticleWriter.mjs'
import {browserWriter} from './browserHarness.mjs'
import {logger,zhihuWriter,zhId} from './articleTargets.mjs'
import {article,photo,origin,draft,infoqSite} from './infoqWriter.mjs'

for(const rewrite of ['resign','swap']){
  test('InfoQ / a trailing slash after save preserves the original photo check on '+rewrite,async t=>{
    const site=infoqSite({rewrite})
    let visits=0
    const client=await browserWriter(t,{...site,pages:url=>{
      const html=site.pages(url)
      if(url.pathname!==draft||++visits===1)return html
      return '<script>history.replaceState(null,"",location.pathname+"/")</script>'+html
    }})
    const message={...article('<p>正文</p>'+photo(0)+photo(1)+'<p>结尾</p>',client.pictures.slice(0,2)),taskId:'slash-'+rewrite}
    const result=await client.deliver(message)
    if(rewrite==='swap'){
      assert.match(result.error||'',/配图顺序/,JSON.stringify(result))
      await client.restart()
      const checked=await client.deliver({...message,verifyOnly:true,images:[]})
      assert.match(checked.error||'',/配图顺序/,JSON.stringify(checked))
    }else assert.equal(result.url,origin+draft,JSON.stringify(result))
    assert.equal(client.events.filter(e=>e.saved).length,1)
    assert.equal(client.events.filter(e=>'upload' in e).length,2)
    assert.equal(client.visits.filter(path=>path==='/draftbox').length,1)
    client.assertHealthy()
  })
}

test('zhihu / navigation after native save can only verify the one committed editor',async t=>{
  const log=logger(),site=zhihuWriter(log)
  const path='/p/'+zhId+'/edit'
  const client=await browserWriter(t,{...site,pages:url=>{
    const html=site.pages(url)
    if(url.pathname!=='/write')return html
    // The full navigation drops executeScript before its on-page check.
    // The fresh article on the server still has to pass every content check.
    return html.replace('editor.replaceChildren(body.content);history.replaceState(null,"","'+path+'");',
      'editor.innerHTML="<p>加载中</p>";const sent=document.createElement("div");sent.append(body.content);')
      .replace('html:editor.innerHTML','html:sent.innerHTML')
      .replace('})</script>',';location.replace("'+path+'")})</script>')
  }})
  const images=client.pictures.slice(0,2).map(({source},i)=>({marker:'p'+i,source}))
  const html='<p>第一段</p><p><img src="p0"></p><p>第二段</p><p><img src="p1"></p><p>结尾</p>'
  const article={platform:'zhihu',title:'图文保存跳转',html,images,taskId:'navigation-zhihu'}
  const result=await client.deliver(article)
  assert.equal(result.url,site.origin+path,JSON.stringify({result,visits:client.visits}))
  assert.equal(log.writes.length,1)
  assert.deepEqual(log.uploads,[0,1])
  assert.ok(log.reads.length>=2)
  client.assertHealthy()
})

test('xiaohongshu / a frozen post-save gallery restores the exact private draft without restaging',async t=>{
  const {client,deliver,log,saves}=await setup(t,{})
  const freeze=async()=>{
    const event=await client.context.waitForEvent('console',{predicate:e=>e.text().startsWith('writer:{"save":'),timeout:65000})
    const page=event.page()
    const channel=await client.context.newCDPSession(page)
    await channel.send('Page.setWebLifecycleState',{state:'frozen'})
    return page
  }
  const [page,result]=await Promise.all([freeze(),deliver({},175000)])
  assert.ok(page.isClosed())
  assert.equal(result.mediaId,'local-local-article',JSON.stringify(result))
  const reads=()=>client.events.filter(e=>e.read)
  assert.equal(reads().length,1)
  assert.match(reads()[0].read,/出发.*image-0\.png\?sign=new.*image-1\.png\?sign=new.*结束段落/s)
  const visits=client.visits.slice()
  await client.restart()
  const checked=await deliver({verifyOnly:true,images:[]})
  assert.equal(checked.mediaId,result.mediaId,JSON.stringify(checked))
  assert.equal(saves().length,1)
  assert.deepEqual(log.uploads,[1,0])
  // Completed jobs return their persisted result after restart without
  // sending a second delivery or opening the gallery again.
  assert.equal(reads().length,1)
  assert.deepEqual(client.visits,visits)
  client.assertHealthy()
})
