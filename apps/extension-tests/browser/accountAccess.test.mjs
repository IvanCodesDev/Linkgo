import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {openScope,states} from './accountDialog.mjs'

const douyin='https://creator.douyin.com',x='https://x.com'
const creator='/creator-micro/home'
const login='<button data-testid="loginButton">Log in</button>'
const xHome='<div data-testid="BottomBar"><a href="/home/">Home</a><a href="/notifications?filter=all">Alerts</a><a href="/i/chat/">Chat</a></div>'
const guest={status_code:8,status_msg:'用户未登录'}
const signed={status_code:0,user_info:{},data:{user_info:{uid_str:'7394000012334554321'}}}

test('packed editor checks cold Douyin and X sessions without manual tabs and distinguishes guest, expiry and blocking',async t=>{
  let mode='cold',localReads=0
  const requests=[]
  const app=await browserWriter(t,{
    origin:douyin,options:{bundled:true},
    pages:url=>url.pathname===creator?'<button>登录后使用丰富的作品体裁</button>':'',
    api:({url,headers,method})=>{
      assert.equal(url.pathname,'/aweme/v1/creator/pc/user/info/')
      assert.equal(method,'GET')
      const local=headers['sec-fetch-site']==='same-origin'
      requests.push([mode,'douyin',local])
      if(mode==='blocked')return {status:429,headers:{'Retry-After':'60'}}
      if(mode==='expired')return {json:{status_code:8,status_msg:'请重新登录'}}
      if(local&&++localReads>1&&mode==='cold')return {json:signed}
      return {json:guest}
    },
    otherSites:[{origin:x,api:({url,method})=>{
      assert.equal(url.pathname,'/')
      assert.equal(method,'GET')
      requests.push([mode,'x'])
      return {type:'text/html',text:'<header>'+login+'</header>'}
    },pages:url=>{
      if(url.pathname!=='/home')return
      if(mode==='guest')return login
      if(mode==='expired')return '<div role="alert">Your session has expired. Please log in again.</div>'
      if(mode==='blocked')return '<div role="dialog">Verify you are human</div>'
      return login+'<template>'+xHome+'</template><script>setTimeout(()=>document.body.replaceChildren(document.querySelector("template").content),900)</script>'
    }}]
  })
  const dialog=await openScope(app.page)
  assert.deepEqual(await states(dialog),{'抖音':'已登录',X:'已登录'})
  assert.equal(localReads,2)
  assert.equal(await dialog.locator('a').count(),0)
  assert.deepEqual([...app.visits].sort(),[creator,'/home'].sort())
  for(const [next,dyLabel,xLabel] of [
    ['expired','登录已过期','登录已过期'],['guest','未登录','未登录'],['blocked','平台拦截','平台拦截']
  ]){
    mode=next
    await dialog.getByRole('button',{name:'重新检测'}).click()
    assert.deepEqual(await states(dialog),{'抖音':dyLabel,X:xLabel})
  }
  assert.equal(requests.filter(([m,id,local])=>m==='blocked'&&id==='douyin'&&local).length,0)
  assert.equal(app.visits.filter(p=>p===creator).length,2)
  assert.equal(app.visits.filter(p=>p==='/home').length,4)
  assert.deepEqual(app.context.pages().filter(p=>/^https:/.test(p.url())).map(p=>p.url()),[])
  assert.equal(await dialog.getByRole('link',{name:'打开X'}).getAttribute('href'),x+'/home')
  assert.equal(await dialog.getByRole('link',{name:'打开抖音'}).getAttribute('href'),douyin+creator)
  app.assertHealthy()
})

test('CSDN and WeChat guest HTML cannot mask the signed-in dashboard or force a second login',async t=>{
  let mode='cold'
  const origins=['https://mp.csdn.net','https://mp.weixin.qq.com']
  const load=origin=>{
    const wx=origin===origins[1]
    const guest=wx?'<section class="login__panel">微信扫码登录</section>':'<header><button>登录</button></header>'
    const path=wx?'/cgi-bin/home?token=514':'/mp_blog/manage/article'
    return {origin,api:({url,method})=>{
      assert.equal(url.pathname,'/')
      assert.equal(method,'GET')
      if(mode==='limited')return {status:429,headers:{'Retry-After':'25'}}
      return {type:'text/html',text:guest}
    },pages:url=>{
      if(url.pathname==='/')return guest+(mode==='cold'?'<script>setTimeout(()=>location.replace("'+path+'"),950)</script>':'')
      if(url.pathname+url.search===path)return wx?'<div class="weui-desktop-menu"><a>内容管理</a><a>草稿箱</a></div>':
        '<aside><span>数据中心</span><span>内容管理</span></aside>'
    }}
  }
  const app=await browserWriter(t,{...load(origins[0]),options:{bundled:true},otherSites:[load(origins[1])]})
  const dialog=await openScope(app.page,['CSDN','微信公众号'])
  assert.deepEqual(await states(dialog),{CSDN:'已登录',微信公众号:'已登录'})
  assert.equal(await dialog.locator('a').count(),0)
  assert.equal(app.visits.filter(url=>url==='/').length,2)
  for(const [condition,label] of [['guest','未登录'],['limited','平台拦截']]){
    mode=condition
    await dialog.getByRole('button',{name:'重新检测'}).click()
    assert.deepEqual(await states(dialog),{CSDN:label,微信公众号:label})
    assert.equal(app.visits.filter(url=>url==='/').length,4)
  }
  assert.deepEqual(app.context.pages().filter(p=>/^https:/.test(p.url())).map(p=>p.url()),[])
  app.assertHealthy()
})

test('packed writers wait for login cards to settle and distinguish permission, verification and actual logout',async t=>{
  let mode='warm'
  function writer(platform,actions){
    const placeholder=platform==='x'?login:'<button>登录后使用丰富的作品体裁</button>'
    const reason=platform==='x'?'Upgrade to Premium to write articles':'请先完成安全验证'
    const next='<div role="dialog">'+reason+'</div>'
    return {origin:platform==='x'?x:douyin,pages:url=>{
      if(url.pathname==='/favicon.ico')return
      return '<main>'+actions+'</main><section>'+placeholder+'</section>'+
        '<script>document.querySelector("main button").onclick=()=>console.log("writer:"+JSON.stringify("clicked"));'+
        (mode==='warm'?'setTimeout(()=>document.querySelector("section").innerHTML='+JSON.stringify(next)+',850)':'')+'</script>'
    }}
  }
  const app=await browserWriter(t,{...writer('x','<button>New article</button>'),otherSites:[writer('douyin','<button>我要发文</button>')]})
  for(mode of ['warm','out']){
    for(const platform of ['douyin','x']){
      const result=await app.deliver({platform,title:'权限检查',markdown:'正文',html:'<p>正文</p>',images:[]},16000)
      assert.match(result.error||'',mode==='out'?/^请登录/:platform==='x'?/未开通 Articles 长文权限/:/安全验证/)
      assert.ok(!result.mediaId&&!result.url)
      assert.deepEqual(app.events,[])
    }
  }
  assert.deepEqual(app.visits,[...Array(2)].flatMap(()=>[
    '/creator-micro/content/upload?default-tab=5','/compose/articles'
  ]))
  app.assertHealthy()
})
