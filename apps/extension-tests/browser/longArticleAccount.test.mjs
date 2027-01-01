import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,title} from './longArticleWriter.mjs'

for(const mode of ['guest','errorProfile','blocked','partialAccount','latePartial','lateLimit','lateError','dualTitle','lockTitle','dualSave','wrongSave','nested']){
  test('Xiaohongshu / check long article writer on '+mode,async t=>{
    const {client,deliver,log,saves}=await setup(t,{[mode]:true})
    const withImages=mode.startsWith('late')
    const result=await deliver(withImages?{}:{images:[],html:'<p>含有标题与正文的文章</p>'})
    client.assertHealthy()
    assert.equal(client.events.some(e=>e.unexpected),false)
    if(mode==='nested'){
      assert.equal(result.mediaId,'local-local-article',JSON.stringify(result))
      assert.equal(saves().length,1)
      assert.equal(saves()[0].title,title)
      return
    }
    assert.ok(result.error&&!result.mediaId,JSON.stringify({result,events:client.events,log}))
    assert.equal(saves().length,0)
    assert.doesNotMatch(result.error,/请登录|重新登录/)
    if(withImages)assert.deepEqual(log.uploads,[1,0])
    else{
      assert.deepEqual(log.uploads,[])
      if(!['dualSave','wrongSave'].includes(mode))assert.ok(!client.events.some(e=>e.body))
    }
  })
}
