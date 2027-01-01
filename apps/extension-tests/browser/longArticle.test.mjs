import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,title,origin} from './longArticleWriter.mjs'

for(const issue of ['normal','swap','hideTail'])test('xiaohongshu / adjacent photos persist in a fresh Tiptap editor: '+issue,async t=>{
  const options={[issue]:true}
  const {client,deliver,log,saves}=await setup(t,options)
  const result=await deliver()
  assert.equal(saves().length,1,JSON.stringify({result,events:client.events}))
  assert.equal(saves()[0].title,title)
  assert.match(saves()[0].save,/出发.*image-0.*image-1.*结束段落/s)
  assert.deepEqual(log.uploads,[1,0])
  if(issue==='normal'){
    assert.equal(result.mediaId,'local-local-article',JSON.stringify(result))
    assert.match(client.events.find(e=>e.read)?.read||'',/image-0\.png\?sign=new.*image-1\.png\?sign=new/)
  }else{
    assert.match(result.error||'',issue==='swap'?/顺序|配图/:/正文/,JSON.stringify(result))
    await client.restart()
    const again=await deliver({verifyOnly:true})
    assert.ok(again.error)
    options[issue]=false
    const checked=await deliver({verifyOnly:true})
    assert.equal(checked.mediaId,'local-local-article',JSON.stringify(checked))
    assert.deepEqual(log.uploads,[1,0])
    assert.equal(saves().length,1)
  }
  client.assertHealthy()
})

for(const issue of ['switched','alias','invalid','partial','existing','copies','prefill'])
test('xiaohongshu / '+issue+' cannot trigger a save or claim another article',async t=>{
  const other={title,body:'<p>出发</p><p><img src="'+origin+'/image-1.png"><img src="'+origin+'/image-0.png"></p><p>结束段落</p>'}
  const options=issue==='prefill'?{prefill:{title:'已有文章',body:'<p>请保留</p>'}}:
    issue==='existing'||issue==='copies'?{existing:other,copies:issue==='copies'}:{[issue]:true}
  const {client,deliver,log,saves}=await setup(t,options)
  const result=await deliver()
  assert.ok(result.error,JSON.stringify(result))
  assert.ok(!result.mediaId)
  assert.deepEqual(saves(),[])
  if(!['switched','alias'].includes(issue)){
    assert.deepEqual(log.uploads,[])
    assert.ok(!client.events.some(e=>e.body))
  }
  client.assertHealthy()
})
