import assert from 'node:assert/strict'
import test from 'node:test'
import {aliyunEditorRequest} from '../extension/aliyunDraft.js'

function editor(t,fetcher) {
  t.mock.method(globalThis,'fetch',fetcher)
  globalThis.location=new URL('https://developer.aliyun.com/article/new')
  globalThis.window={GLOBAL_CONFIG:{csrf_key:'csrf',csrf_val:'test'}}
  t.after(()=>{delete globalThis.window;delete globalThis.location})
}

test('only an explicit session error requests login',async t=>{
  editor(t,async()=>Response.json({success:false,code:'40001'}))
  assert.match((await aliyunEditorRequest('session')).error,/请登录/)
})

test('save preserves Markdown, requests a new draft and requires a positive ID',async t=>{
  const payload={title:'验收',excerpt:'摘要',markdown:'## 小节\n\n```js\nconst ok=true\n```'}
  let aid=123
  editor(t,async(url,options)=>{
    assert.equal(url.pathname,'/developer/api/articleDraft/putDraft')
    assert.equal(url.searchParams.get('csrf'),'test')
    const body=JSON.parse(options.body)
    assert.equal(body.content,payload.markdown)
    assert.equal(body.abstractContent,payload.excerpt)
    assert.equal(body.aid,null)
    assert.equal(body.format,null)
    return Response.json({success:true,data:{aid}})
  })
  assert.deepEqual(await aliyunEditorRequest('save',payload),{id:'123'})
  aid=0
  assert.match((await aliyunEditorRequest('save',payload)).error,/核对平台草稿箱/)
})

test('an interrupted draft save is marked uncertain',async t=>{
  editor(t,async()=>{throw new TypeError('network')})
  assert.match((await aliyunEditorRequest('save',{title:'测试',markdown:'正文'})).error,/核对平台草稿箱/)
})
