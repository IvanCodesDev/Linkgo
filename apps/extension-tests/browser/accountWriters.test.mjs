import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {openScope,states} from './accountDialog.mjs'

const ali='https://developer.aliyun.com',red='https://creator.xiaohongshu.com'
const aliProfile='/developer/api/my/user/getUser',redProfile='/api/galaxy/user/info'
const aliName='阿里云开发者社区',redName='小红书'
const profile=(allowed,data)=>allowed?{json:{success:true,code:0,data}}:{status:401}

async function openWriters(t,mode){
  const checks=[],writes=[]
  function identify(headers,origin,data){
    const local=headers['sec-fetch-site']==='same-origin'
    checks.push([origin,local])
    return profile(local&&mode!=='guest',data)
  }
  const client=await browserWriter(t,{
    origin:ali,options:{bundled:true},
    pages:url=>{
      if(url.pathname==='/')return '<main>社区首页</main>'
      if(url.pathname==='/article/new')return '<main>编辑器</main><script>window.GLOBAL_CONFIG={csrf_key:"key",csrf_val:"local"}</script>'
    },
    api:({url,method,headers,body})=>{
      if(url.pathname===aliProfile){
        assert.equal(method,'GET')
        return identify(headers,ali,{uccId:'author-one'})
      }
      assert.equal(url.pathname,'/developer/api/articleDraft/putDraft')
      assert.equal(method,'POST')
      const post=JSON.parse(body)
      writes.push(post)
      return {json:{success:true,code:0,data:{...post,aid:'81234'}}}
    },
    otherSites:[{
      origin:red,fixture:'longArticleFixture.js',
      pages:url=>url.pathname==='/'?'<main>创作服务平台</main>':url.pathname==='/publish/publish'?'<body><script src="/writer.js"></script>':undefined,
      api:({url,headers,method})=>{
        assert.equal(url.pathname,redProfile)
        assert.equal(method,'GET')
        return identify(headers,red,{userId:'writer-two'})
      }
    }]
  })
  const dialog=await openScope(client.page,[aliName,redName])
  return {client,dialog,checks,writes}
}

for(const mode of ['signed','guest'])test('Account dialog / '+mode+' on Aliyun and Xiaohongshu uses the writer session',async t=>{
  const {client,dialog,checks,writes}=await openWriters(t,mode)
  const label=mode==='signed'?'已登录':'未登录'
  assert.deepEqual(await states(dialog),{[aliName]:label,[redName]:label})
  assert.deepEqual(client.visits,['/','/'])
  assert.equal(client.events.length,0)
  assert.equal(writes.length,0)
  for(const site of [ali,red])assert.ok(checks.some(([origin,local])=>site===origin&&local))
  await dialog.getByRole('button',{name:'关闭账号状态'}).click()
  const review=client.page.locator('dialog[open]')
  await review.getByRole('button',{name:/^(分发到 2 个平台|确认转换并分发)$/}).click()
  const results=client.page.locator('.delivery-status')
  const expected=mode==='signed'?'已建稿':'需登录'
  try{
    await results.nth(1).waitFor({timeout:5000})
    await results.filter({hasText:expected}).nth(1).waitFor({timeout:33000})
    assert.deepEqual(await results.allTextContents(),[expected,expected])
  }catch(error){
    t.diagnostic(JSON.stringify({checks,visits:client.visits,writes,events:client.events,statuses:await results.allTextContents()}))
    t.diagnostic((await client.page.locator('body').innerText()).slice(0,720))
    throw error
  }
  assert.equal(writes.length,mode==='signed'?1:0)
  assert.equal(client.events.filter(e=>e.save).length,writes.length)
  if(writes.length){
    assert.match(writes[0].content,/临时测试正文/)
    assert.match(client.events.find(e=>e.save).save,/临时测试正文/)
  }
  assert.ok(!client.visits.some(url=>url.includes('login')))
  client.assertHealthy()
})
