import assert from 'node:assert/strict'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {browserWriter} from './browserHarness.mjs'
import {huaweiSite,origin as cloud,entry as cloudEntry,article as cloudArticle} from './huaweiWriter.mjs'
import {title} from './articleFlow.mjs'
import {logger,wechatWriter,csdnWriter,juejinWriter,jjId,wxId,csdnId} from './articleTargets.mjs'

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

test('Huawei Cloud / a frozen fifth picker resumes the article before assigning the native cover',async t=>{
  let suspended
  const client=await browserWriter(t,{...huaweiSite({mode:'freeze fifth'}),api:async({url})=>{
    assert.equal(url.pathname,'/fifth')
    assert.equal(suspended,undefined)
    suspended=await freeze(client.context,client.context.pages().find(page=>page.url().startsWith(cloud+'/')))
    return {stall:true}
  }})
  const images=client.pictures.slice(0,7)
  const markdown=images.map(({marker},i)=>'段落 '+i+'\n\n![图]('+marker+')').join('\n\n')+'\n\n末段'
  const result=await client.deliver({...cloudArticle,images,markdown,cover:images.at(-1).marker},150000)
  client.assertHealthy()
  assert.equal(result.url,cloud+cloudEntry+'&id=891',JSON.stringify({result,events:client.events}))
  assert.ok(suspended?.isClosed())
  assert.deepEqual(client.events.filter(e=>'upload' in e).map(e=>e.upload),[0,1,2,3,4,5,6])
  assert.deepEqual(client.events.filter(e=>e.saved).map(e=>e.saved),[{
    title:cloudArticle.title,excerpt:cloudArticle.excerpt,cover:cloud+'/image-6.png',
    markdown:markdown.replace(/picture-(\d+)/g,cloud+'/image-$1.png')
  }])
})

for(const platform of ['csdn','wechat'])test(platform+' / a frozen fifth picture resumes the batch in a checked replacement tab',async t=>{
  const log=logger(),wechat=platform==='wechat'
  const site=wechat?wechatWriter(log):csdnWriter(log)
  let suspended
  const client=await browserWriter(t,{...site,pages:url=>{
    const body=site.pages(url)
    if(wechat||!body)return body
    return '<header id="csdn-toolbar"><div class="toolbar-btn-user"><a href="https://blog.csdn.net/author">作者</a></div></header>'+body
  },api:async request=>{
    if(log.uploads.length===4&&!suspended){
      const page=client.context.pages().find(p=>p.url().startsWith(site.origin+'/'))
      suspended=await freeze(client.context,page)
      return {stall:true}
    }
    if(suspended)assert.ok(suspended.isClosed())
    return site.api(request)
  }})
  const images=client.pictures.slice(0,7)
  const html=images.map(({marker})=>'<p><img src="'+marker+'"></p>').join('')
  const markdown=images.map(({marker})=>'![图]('+marker+')').join('\n\n')
  const data={...post,images,html,markdown,platform}
  const result=await (wechat?sendWechat(client,data):client.deliver(data))
  client.assertHealthy()
  assert.ok(suspended?.isClosed(),JSON.stringify(result))
  assert.equal(result.error,undefined)
  assert.deepEqual(log.uploads,[0,1,2,3,4,5,6])
  assert.equal(log.writes.length,1)
  const content=wechat?log.writes[0].content0:log.writes[0].markdowncontent
  assert.deepEqual([...content.matchAll(/image-(\d)\.png/g)].map(m=>Number(m[1])),[0,1,2,3,4,5,6])
  if(wechat)assert.equal(result.mediaId,wxId)
  else assert.deepEqual(log.reads,[csdnId])
})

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
