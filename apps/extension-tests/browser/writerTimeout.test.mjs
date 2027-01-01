import assert from 'node:assert/strict'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {browserWriter} from './browserHarness.mjs'
import {title} from './articleFlow.mjs'
import {logger,wechatWriter,juejinWriter,jjId,wxId} from './articleTargets.mjs'

const post={title,images:[],html:'<p>只发送一份</p>',markdown:'只发送一份',taskId:'frozen-writer'}
const ok=data=>({json:{success:true,code:0,data}})
function aliyun(log){
  return {origin:'https://developer.aliyun.com',pages:url=>{
    if(url.pathname==='/article/new')return '<main>文章编辑器</main><script>window.GLOBAL_CONFIG={csrf_key:"form",csrf_val:"local"}</script>'
  },api:({url,body,method})=>{
    if(url.pathname==='/developer/api/my/user/getUser')return ok({uccId:'first'})
    assert.equal(url.pathname,'/developer/api/articleDraft/putDraft')
    assert.equal(method,'POST')
    const input=JSON.parse(body)
    assert.equal(input.content,post.markdown)
    log.writes.push(input)
    return ok({aid:107})
  }}
}

async function sendWechat(client,article=post){
  const {taskId}=article
  const started=await client.send({type:'wechatStart',...article})
  assert.equal(started?.accepted,true,JSON.stringify(started))
  for(let i=0;i<240;i++){
    await delay(250)
    const status=await client.send({type:'wechatStatus',taskId})
    client.assertHealthy()
    if(status?.result)return status.result
  }
  assert.fail('WeChat stayed pending after the renderer was suspended')
}

async function freeze(context,page){
  const channel=await context.newCDPSession(page)
  await channel.send('Page.setWebLifecycleState',{state:'frozen'})
  return page
}

for(const platform of ['aliyun','wechat'])test(platform+' / a frozen reply after submission survives restart without another create',async t=>{
  const log=logger()
  const site=platform==='wechat'?wechatWriter(log):aliyun(log)
  let suspended
  const client=await browserWriter(t,{...site,api:async request=>{
    const response=await site.api(request)
    if(log.writes.length===1&&!suspended){
      const page=client.context.pages().find(p=>p.url().startsWith(site.origin+'/'))
      assert.ok(page)
      suspended=await freeze(client.context,page)
    }
    return response
  }})
  const run=()=>platform==='wechat'?sendWechat(client):client.deliver({...post,platform},65000)
  const result=await run()
  assert.match(result.error||'',platform==='wechat'?/尚未确认结果。请先到公众号草稿箱核对/:/核对平台草稿箱/,JSON.stringify(result))
  assert.equal(log.writes.length,1)
  assert.equal(suspended?.isClosed(),true)
  if(platform==='wechat')assert.equal(result.uncertain,true)
  const visits=client.visits.slice()
  await client.restart()
  const retry=await run()
  assert.equal(retry.error,result.error)
  assert.deepEqual(client.visits,visits)
  assert.equal(log.writes.length,1)
  client.assertHealthy()
})

for(const platform of ['wechat','juejin'])test(platform+' / the first suspended read cannot force an extra save',async t=>{
  const log=logger()
  const target=platform==='wechat'?wechatWriter(log):juejinWriter(log)
  const path=platform==='wechat'?'/cgi-bin/home':'/editor/drafts/'+jjId
  let paused=false
  const client=await browserWriter(t,{...target,pages:url=>{
    const html=target.pages(url)
    if(url.pathname!==path||paused)return html
    paused=true
    return html+'<script>console.log("pause-this-document")</script>'
  }})
  const pause=async()=>{
    const event=await client.context.waitForEvent('console',{predicate:e=>e.text()==='pause-this-document',timeout:18000})
    return freeze(client.context,event.page())
  }
  const run=()=>platform==='wechat'?sendWechat(client):client.deliver({...post,platform})
  const [page,result]=await Promise.all([pause(),run()])
  if(platform==='wechat'){
    assert.equal(result.mediaId,wxId,JSON.stringify(result))
    assert.equal(client.visits.filter(v=>new URL(v,target.origin).pathname===path).length,2)
  }else{
    assert.match(result.error||'',/核对.*草稿箱/,JSON.stringify(result))
    assert.equal(log.writes.length,1)
    await client.restart()
    const checked=await client.deliver({...post,platform,verifyOnly:true})
    assert.equal(checked.url,target.origin+path,JSON.stringify(checked))
    assert.deepEqual(log.reads,[jjId,jjId])
  }
  assert.equal(page.isClosed(),true)
  assert.equal(log.writes.length,1)
  client.assertHealthy()
})
