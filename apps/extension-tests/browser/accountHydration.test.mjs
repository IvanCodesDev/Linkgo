import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {openScope,states} from './accountDialog.mjs'

const specs=[
  ['抖音','https://creator.douyin.com','/creator-micro/home','<button>登录后使用丰富的作品体裁</button>',
    '<div role="menu"><span>作品管理</span><span>互动管理</span><span>数据中心</span></div>'],
  ['X','https://x.com','/home','<button data-testid="loginButton">Log in</button>',
    '<header><button data-testid="SideNav_AccountSwitcher_Button">Account</button></header>'],
  ['CSDN','https://mp.csdn.net','/','<header><button>登录</button></header>',
    '<div id="csdn-toolbar"><span class="toolbar-btn-user"><a href="https://blog.csdn.net/me">我的博客</a></span><a class="toolbar-btn-msg">我的消息</a></div>'],
  ['微信公众号','https://mp.weixin.qq.com','/','<div class="login__panel">扫码登录</div>',
    '<div class="weui-desktop-menu"><a>内容管理</a><a>草稿箱</a></div>']
]
const guest={status_code:8,status_msg:'用户未登录'}
const replace=(html,ms)=>'<template>'+html+'</template><script>setTimeout(()=>document.body.replaceChildren(document.querySelector("template").content),'+ms+')</script>'
async function dashboard(t,entries,render){
  let reads=0
  const sites=entries.map(([name,origin,path,signedOut,signedIn])=>({
    origin,
    api:({url,method,headers})=>{
      assert.equal(method,'GET')
      if(name==='抖音'){
        assert.equal(url.pathname,'/aweme/v1/creator/pc/user/info/')
        if(headers['sec-fetch-site']==='same-origin')reads++
        return {json:guest}
      }
      assert.equal(url.pathname,'/')
      return {type:'text/html',text:signedOut}
    },
    pages:url=>{
      if(url.pathname===path)return render(signedOut,signedIn,name)
    }
  }))
  const client=await browserWriter(t,{...sites[0],options:{bundled:true},otherSites:sites.slice(1)})
  const dialog=await openScope(client.page,entries.map(row=>row[0]))
  const result=await states(dialog)
  client.assertHealthy()
  assert.ok(reads<=2)
  assert.deepEqual(client.context.pages().filter(p=>/^https:/.test(p.url())).map(p=>p.url()),[])
  return result
}

test('Account dialog / delayed account menus supersede guest shells without another sign-in',async t=>{
  const result=await dashboard(t,specs,(guest,account)=>guest+replace(account,4100))
  assert.deepEqual(result,Object.fromEntries(specs.map(([name])=>[name,'已登录'])))
})

test('Account dialog / a stale profile before a real logout cannot confirm the session',async t=>{
  const result=await dashboard(t,specs.slice(1,3),(guest,account)=>account+replace(guest,900))
  assert.deepEqual(result,{X:'未登录',CSDN:'未登录'})
})

test('Account dialog / invisible or inert login controls cannot override a signed-in dashboard',async t=>{
  const result=await dashboard(t,specs.slice(1,3),(guest,account,name)=>account+
    '<section '+(name==='X'?'inert':'style="opacity:0"')+'>'+guest+'</section>')
  assert.deepEqual(result,{X:'已登录',CSDN:'已登录'})
})

test('Account dialog / split creator labels and nested hidden guest captions survive a cold start',async t=>{
  const result=await dashboard(t,specs.slice(0,3),(guest,account,name)=>{
    if(name==='抖音')return '<div role="menu"><button role="menuitem"><span>作品</span> 管理</button>'+
      '<button role="menuitem" aria-label="互动管理"></button><span role="menuitem">数据<span>中心</span></span></div>'
    return account+'<header><button style="width:40px;height:32px"><span hidden>登录</span></button></header>'
  })
  assert.deepEqual(result,{抖音:'已登录',X:'已登录',CSDN:'已登录'})
})

test('Account dialog / resume deferred CSDN and X checks only after returning to the task',async t=>{
  const group=specs.slice(1,3)
  // The quick response is a provisional guest, padded by a short network
  // delay so a reader can switch tabs while waiting.
  let slow=false,release
  const paused=new Promise(resolve=>{release=resolve})
  const sites=group.map(([,origin,path,signedOut,signedIn])=>({
    origin,
    api:async({method})=>{
      assert.equal(method,'GET')
      if(slow)await paused
      return {type:'text/html',text:signedOut}
    },
    pages:url=>url.pathname===path?signedIn:''
  }))
  const client=await browserWriter(t,{...sites[0],options:{bundled:true},otherSites:sites.slice(1)})
  const {page,context,visits}=client
  const dialog=await openScope(page,['X','CSDN'])
  const signed={X:'已登录',CSDN:'已登录'}
  assert.deepEqual(await states(dialog),signed)
  visits.length=0
  slow=true
  await dialog.getByRole('button',{name:'重新检测'}).click()
  await dialog.locator('.account-list[aria-busy=true]').waitFor()
  const reader=await context.newPage()
  await reader.bringToFront()
  await page.waitForFunction(()=>document.hidden,undefined,{polling:100,timeout:5000})
  release()
  const hidden=await states(dialog)
  assert.deepEqual(visits,[])
  assert.deepEqual(hidden,{X:'返回后复查',CSDN:'返回后复查'})
  assert.equal(await dialog.locator('a[aria-label^="登录"]').count(),0)
  await page.bringToFront()
  await dialog.locator('.account-list[aria-busy=true]').waitFor({timeout:5000})
  assert.deepEqual(await states(dialog),signed)
  assert.deepEqual([...visits].sort(),['/','/home'])
  assert.equal(reader.isClosed(),false)
  client.assertHealthy()
})

test('Account dialog / an HTTP 200 cooldown takes precedence over cached profile IDs until a fresh check',async t=>{
  const group=[
    ['抖音','https://creator.douyin.com','/creator-micro/home','/aweme/v1/creator/pc/user/info/',
      {status_code:0,user_info:{uid:'67845'}},{errorCode:429}],
    ['知乎','https://www.zhihu.com','/','/api/v4/me',{id:'private_9'},{errorMsg:'请求已被拦截'}],
    ['百家号','https://baijiahao.baidu.com','/builder/rc/content','/builder/app/appinfo',
      {errno:0,errmsg:'success',data:{user:{userid:4321}}},{Code:'403'}]
  ]
  let limited=true
  const checks=[]
  const sites=group.map(([,origin,path,endpoint,profile,warning])=>({
    origin,
    pages:url=>url.pathname===path?'<main>工作区</main>':undefined,
    api:({url,method,headers})=>{
      assert.equal(method,'GET')
      assert.equal(url.pathname,endpoint)
      if(headers['sec-fetch-site']!=='same-origin')return {json:{success:false}}
      checks.push(origin)
      return {json:limited?{...profile,...warning}:profile}
    }
  }))
  const client=await browserWriter(t,{...sites[0],options:{bundled:true},otherSites:sites.slice(1)})
  const dialog=await openScope(client.page,group.map(([name])=>name))
  for(const status of ['平台拦截','已登录']){
    assert.deepEqual(await states(dialog),Object.fromEntries(group.map(([name])=>[name,status])))
    assert.deepEqual(checks.splice(0).sort(),sites.map(site=>site.origin).sort())
    assert.doesNotMatch(await dialog.innerText(),/private_9|67845|4321/)
    assert.equal(client.context.pages().filter(p=>/^https:/.test(p.url())).length,0)
    if(limited){
      limited=false
      await dialog.getByRole('button',{name:'重新检测'}).click()
    }
  }
  assert.equal(client.events.length,0)
  client.assertHealthy()
})

const creators=[
  ['知乎','https://www.zhihu.com','/api/v4/me',{id:'zhihu_7'}],
  ['谷歌开发者社区','https://discuss.google.dev','/session/current.json',{current_user:{id:27}}],
  ['头条号','https://mp.toutiao.com','/mp/agw/media/get_media_info',{data:{media:{id:'531'}}}],
  ['启元机器人开发者社区','https://dev.primebot.com','/',null]
]
test('Account dialog / recover four dashboard sessions using a read-only landing page',async t=>{
  let limited=false
  const queries=[]
  const sites=creators.map(([,origin,endpoint,data])=>({
    origin,
    api:({url,method,headers})=>{
      assert.equal(url.pathname,endpoint)
      assert.equal(method,'GET')
      const local=headers['sec-fetch-site']==='same-origin'
      queries.push({origin,local})
      if(limited)return {status:429,headers:{'Retry-After':'30'}}
      if(!data)return {type:'text/html',text:'<main>社区</main>'}
      return {json:local?{...data,username:'private-name'}:{success:false}}
    },
    pages:url=>{
      if(url.pathname==='/favicon.ico')return
      assert.equal(url.pathname,'/')
      if(!data)return '<script id="qyUserData" type="application/json">{"userId":471,"name":"private-name"}</script>'
      return '<main>社区</main>'
    }
  }))
  const client=await browserWriter(t,{...sites[0],options:{bundled:true},otherSites:sites.slice(1)})
  const dialog=await openScope(client.page,creators.map(([name])=>name))
  assert.deepEqual(await states(dialog),Object.fromEntries(creators.map(([name])=>[name,'已登录'])))
  assert.equal(client.visits.length,4)
  assert.deepEqual(queries.filter(({local})=>local).map(({origin})=>origin).sort(),creators.slice(0,-1).map(([,origin])=>origin).sort())
  assert.doesNotMatch(await dialog.innerText(),/private-name|zhihu_7/)
  limited=true
  await dialog.getByRole('button',{name:'重新检测'}).click()
  assert.deepEqual(await states(dialog),Object.fromEntries(creators.map(([name])=>[name,'平台拦截'])))
  assert.equal(client.visits.length,4)
  assert.deepEqual(client.context.pages().filter(p=>/^https:/.test(p.url())).map(p=>p.url()),[])
  client.assertHealthy()
})
