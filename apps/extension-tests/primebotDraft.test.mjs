import assert from 'node:assert/strict'
import test from 'node:test'
import {primebotDraft,primebotEditor} from '../extension/primebotDraft.js'

function page(t,api,user={userId:'test'}) {
  globalThis.location=new URL('https://dev.primebot.com/submit/article?source=learn')
  globalThis.window={__QIYUAN_API__:api,__QIYUAN_USER__:user}
  t.after(()=>{delete globalThis.location;delete globalThis.window})
}

test('a logged-out author gets a login action without submitting',async t=>{
  page(t,()=>assert.fail('unexpected member request'),null)
  assert.match((await primebotEditor('session')).error,/请登录/)
})
test('creates a new article draft with its native cover and no tags',async t=>{
  const html='<h2>配图</h2><p>###### 末节</p>'
  let requests=0
  page(t,async(path,{method,body,retry})=>{
    requests++
    assert.equal(path,'/api/member/learn/contents')
    assert.equal(method,'POST')
    assert.equal(retry,0)
    assert.equal(body.publishStatus,'draft')
    assert.equal(body.type,'article')
    assert.equal(body.body,html)
    assert.equal(body.summary,'独立简介')
    assert.equal(body.coverWidth,320)
    assert.deepEqual(body.tagSlugs,[])
    return {code:200,data:{contentId:'a123'}}
  })
  const receipt=await primebotEditor('save',{title:'验收',html,excerpt:'独立简介',cover:{url:'https://example.com/cover.png',width:320,height:160}})
  assert.equal(receipt.id,'a123')
  assert.match(receipt.mediaDigest,/^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(receipt),/example\.com|cover\.png/)
  assert.equal(requests,1)
})
test('missing draft receipt is uncertain and does not trigger another post',async t=>{
  let count=0
  page(t,async()=>{count++;return {code:200,data:{}}})
  assert.match((await primebotEditor('save',{html:'正文',title:'验收'})).error,/核对平台草稿箱/)
  assert.equal(count,1)
})
test('read-only verification rejects a different title without writing',async t=>{
  page(t,async(path,options)=>{
    assert.equal(path,'/api/member/learn/contents/123')
    assert.equal(options.method,undefined)
    return {code:200,data:{contentId:'123',title:'另一篇'}}
  })
  assert.match((await primebotEditor('verify',{id:'123',title:'验收'})).error,/标题不匹配/)
})
test('rejects an overlong title before opening the writer',async()=>{
  await assert.rejects(primebotDraft({title:'文'.repeat(81)},()=>{}),/80/)
})

for(const patch of [{statusCode:503},{errorCode:'429'},{ok:false},{success:'false'},{errors:['private diagnostic']}]){
  test('Primebot ignores stale upload and draft fields when a response contradicts '+Object.keys(patch)[0],async t=>{
    const paths=[]
    page(t,async path=>{
      paths.push(path)
      return {code:200,...patch,data:{url:'/image.png',contentId:'abc'},msg:'private diagnostic'}
    })
    const image=await primebotEditor('upload',{marker:'one',data:'data:image/png;base64,YQ=='})
    assert.equal(image.url,undefined)
    assert.match(image.error,/启元/)
    assert.doesNotMatch(image.error,/private diagnostic/)
    const save=await primebotEditor('save',{title:'验收',html:'正文'})
    assert.equal(save.id,undefined)
    assert.match(save.error,/核对平台草稿箱/)
    assert.doesNotMatch(save.error,/private diagnostic/)
    assert.deepEqual(paths,['/api/member/learn/upload/image','/api/member/learn/contents'])
  })
}
