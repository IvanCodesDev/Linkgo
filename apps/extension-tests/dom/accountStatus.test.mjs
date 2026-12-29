import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {readFileSync} from 'node:fs'
import {accountPlatforms,accountStatus,identityStatus,headerStatus,visibleAccount,openAccountStates,reviewAccount,reviewPlatforms} from '../../extension/accountStatus.js'
import {targets} from '../../studio/src/deliveryTargets.ts'

test('identity checks require platform-specific evidence, not a successful response',()=>{
  const samples={
    douyin:{status_code:0,user_info:{uid:'1799000012345678901'}},
    cnblogs:{postType:1,isMarkdown:true,blogId:12},modelscope:{Code:200,Success:true,Data:{Id:123}},
    aistudio:{errorCode:0,result:{id:231}},oschina:{success:true,result:{userId:327}},
    juejin:{data:{user_id:'123'}},aliyun:{data:{uccId:'abc'}},volcengine:{data:{user_id:7}},
    xiaohongshu:{data:{userId:'123abc'}},baijiahao:{data:{user:{userid:123}}},
    toutiao:{data:{media:{id:2}}},yuque:{data:{id:7}},googledev:{current_user:{id:55}},
    sohu:{data:{data:[{accounts:[{id:'55'}]}]}}
  }
  for(const [id,data] of Object.entries(samples)){
    assert.equal(identityStatus(id,data),'in',id)
    assert.equal(identityStatus(id,{success:true}),'unknown')
    assert.equal(identityStatus(id,{...data,success:false}),'unknown')
    assert.equal(identityStatus(id,{message:'未登录'}),'out')
    assert.equal(identityStatus(id,{...data,errmsg:'登录已过期'}),'expired')
    assert.equal(identityStatus(id,{message:'请求被拒绝'}),'unknown')
  }
})

test('guest, challenge and failed account responses cannot confirm a session',()=>{
  assert.equal(identityStatus('douyin',{status_code:8,status_msg:'用户未登录'}),'out')
  assert.equal(identityStatus('douyin',{status_code:0,data:{user:{uid:'345'}}}),'in')
  assert.equal(identityStatus('douyin',{status_code:0,user_info:{uid:0,uid_str:'345'}}),'in')
  assert.equal(identityStatus('douyin',{status_code:0,uid:'345'}),'in')
  assert.equal(identityStatus('douyin',{status_code:0,user_info:{uid:'0'}}),'unknown')
  assert.equal(identityStatus('douyin',{status_code:429,status_msg:'请先登录',user_info:{uid:'5'}}),'unknown')
  assert.equal(identityStatus('douyin',{status_code:11,user_info:{uid:'5'}}),'unknown')
  assert.equal(identityStatus('oschina',{code:40001,success:false,message:'用户未登录，请先登录'}),'out')
  assert.equal(identityStatus('oschina',{success:false,result:{userId:4}}),'unknown')
  assert.equal(identityStatus('weibo',{login:true,uid:'789'}),'in')
  assert.equal(identityStatus('weibo',{login:false,uid:'789'}),'out')
})

test('checks cover every target using allowed sites without navigation or arbitrary requests',async t=>{
  assert.deepEqual([...accountPlatforms].sort(),Object.keys(targets).filter(id=>id!=='obsidian').sort())
  const manifest=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url),'utf8'))
  const calls=[]
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push({url,options})
    return new Response(null,{status:403})
  })
  for(const bad of ['__proto__','constructor','https://example.org/',null,['x']])assert.equal(await accountStatus(bad),'unknown')
  assert.equal(calls.length,0)
  for(const id of accountPlatforms)assert.equal(await accountStatus(id),'unknown')
  assert.equal(calls.length,accountPlatforms.length-1)
  assert.ok(calls.some(({url})=>url==='https://mp.csdn.net/'))
  assert.ok(calls.some(({url})=>url==='https://creator.douyin.com/aweme/v1/creator/pc/user/info/'))
  assert.ok(calls.some(({url})=>url==='https://apiv1.oschina.net/oschinapi/user/myDetails'))
  assert.ok(!calls.some(({url})=>url.startsWith('https://editor.csdn.net')))
  for(const {url,options} of calls){
    assert.ok(manifest.host_permissions.includes(new URL(url).origin+'/*'),url)
    assert.equal(options.method??'GET','GET')
    assert.equal(options.cache,'no-store')
    assert.equal(options.redirect,'error')
    assert.equal(options.body,undefined)
  }
})

test('Baijiahao accepts only its JSON response or the fixed writer envelope and never runs script',async t=>{
  const user=JSON.stringify({errno:0,errmsg:'success',data:{user:{userid:'123'}}})
  const responses=[user,'bjhdraft('+user+');','other('+user+')','bjhdraft('+user+');false','bjhdraft({"errno":403})']
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://baijiahao.baidu.com/builder/app/appinfo')
    return new Response(responses.shift())
  })
  for(const status of ['in','in','unknown','unknown','unknown'])assert.equal(await accountStatus('baijiahao'),status)
  assert.equal(responses.length,0)
})

test('sign-in can land on a different host from the writer, even alongside an old 403 tab',async t=>{
  const origins=[]
  globalThis.chrome={tabs:{query:async({url})=>{
    assert.ok(url.includes('https://www.csdn.net/*'))
    return [{id:1,url:'https://editor.csdn.net/',status:'complete'},
      {id:2,url:'https://www.csdn.net/',status:'complete'}]
  }},scripting:{executeScript:async({args})=>{origins.push(args[0]);return [{result:'in'}]}}}
  t.after(()=>{delete globalThis.chrome})
  assert.equal(await accountStatus('csdn'),'in')
  assert.deepEqual(origins,['https://www.csdn.net'])
  chrome.scripting.executeScript=async({args})=>[{result:args[2]?'verification':'unknown'}]
  assert.equal(await accountStatus('csdn'),'verification')
  assert.deepEqual(await openAccountStates(['csdn']),{})
  chrome.tabs.query=async()=>[{id:1,url:'https://editor.csdn.net/',status:'complete'}]
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://mp.csdn.net/')
    return new Response('<nav><a>登录</a></nav>',{headers:{'Content-Type':'text/html'}})
  })
  assert.equal(await accountStatus('csdn'),'out')
  assert.deepEqual(origins,['https://www.csdn.net'])
  assert.equal(identityStatus('bilibili',{data:{isLogin:true,mid:123}}),'in')
  assert.equal(identityStatus('bilibili',{code:-101}),'out')
  assert.equal(identityStatus('weibo',{data:{login:true,uid:'123'}}),'in')
  assert.equal(identityStatus('weibo',{data:{login:false}}),'out')
  assert.equal(identityStatus('zhihu',{id:'abc123'}),'in')
  assert.equal(identityStatus('zhihu',{error:{code:403}}),'unknown')
})

test('CSDN blog and creator tabs can hydrate after the first read without opening a new tab',async t=>{
  let probes=0
  globalThis.chrome={tabs:{query:async({url})=>{
    assert.ok(url.includes('https://blog.csdn.net/*')&&url.includes('https://mp.csdn.net/*'))
    return [{id:5,url:'https://blog.csdn.net/example/article/details/1',status:'complete'}]
  }},scripting:{executeScript:async({target,args})=>{
    assert.equal(target.tabId,5)
    assert.deepEqual(args,['https://blog.csdn.net','csdn',true])
    return [{result:++probes===1?'unknown':'in'}]
  }}}
  t.after(()=>{delete globalThis.chrome})
  const reads=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network request')})
  assert.equal(await accountStatus('csdn'),'in')
  assert.equal(probes,2)
  assert.equal(reads.mock.callCount(),0)
})

test('only recognized app shells suggest a live review, never a login or a challenge',async t=>{
  const shell='<div id="appMain"></div><script src="/app.js"></script>'
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  const pages=[shell,shell,'<title>请进行安全验证</title>'+shell,'<header><button>登录</button></header>'+shell,
    '<article>'+shell+'</article>','<div id="app"></div>','<div id="react-root"></div>']
  t.mock.method(globalThis,'fetch',async()=>new Response(pages.shift(),{headers:{'Content-Type':'text/html'}}))
  assert.equal(await accountStatus('csdn'),'unknown')
  assert.equal(await accountStatus('csdn',true),'dynamic')
  assert.equal(await accountStatus('csdn',true),'verification')
  assert.equal(await accountStatus('csdn',true),'out')
  assert.equal(await accountStatus('csdn',true),'unknown')
  assert.equal(await accountStatus('infoq',true),'dynamic')
  assert.equal(await accountStatus('x',true),'dynamic')
  assert.equal(pages.length,0)
})

test('inspection reports blocked pages and network timeouts separately from signed-out accounts',async t=>{
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  const replies=[403,451,429,0,0,401,Response.json({status_code:429}),new Response(null,{status:503,headers:{'Retry-After':'30'}})]
  t.mock.method(globalThis,'fetch',async()=>{
    const status=replies.shift()
    if(status instanceof Response)return status
    if(!status)throw new DOMException('timeout','TimeoutError')
    return new Response(null,{status})
  })
  for(const platform of ['weibo','infoq','x'])assert.equal(await accountStatus(platform,true),'blocked')
  assert.equal(await accountStatus('51cto',true),'timeout')
  assert.equal(await accountStatus('douyin',true),'out')
  assert.equal(await accountStatus('douyin',true),'blocked')
  assert.equal(await accountStatus('x',true),'blocked')
  assert.equal(replies.length,0)
})

test('dashboard data checks current accounts only and includes the 51CTO footer',async t=>{
  const tc=session=>'<script id="__NEXT_DATA__" type="application/json">'+JSON.stringify({
    props:{pageProps:{session,ssrArticleData:[{uid:7,session:{isQCommunityLogined:true}}]}}
  })+'</script>'
  const yes=tc({isQCommunityLogined:true,isLogined:true})
  assert.equal(headerStatus('tencent',yes),'in')
  assert.equal(headerStatus('tencent',tc({isQCommunityLogined:false,isLogined:false,isQCloudLogined:false})),'out')
  assert.equal(headerStatus('tencent',tc({isQCommunityLogined:false,isQCloudLogined:true})),'unknown')
  assert.equal(headerStatus('tencent',tc({})),'unknown')
  assert.equal(headerStatus('tencent','<article>'+yes+'</article>'),'unknown')
  assert.equal(headerStatus('tencent',yes+'<nav><a>登录</a></nav>'),'unknown')
  assert.equal(headerStatus('primebot','<script type="application/json" id="qyUserData">{"userId":78}</script>'),'in')
  assert.equal(headerStatus('primebot','<script type="application/json" id="qyUserData">null</script>'),'out')
  const cto=(id,flag)=>'<script>var userId="'+id+'"; var uid="'+id+'"; var user_id="'+id+'"; var isLogin='+flag+';</script>'
  assert.equal(headerStatus('51cto',cto('',0)),'out')
  assert.equal(headerStatus('51cto',cto('',1)),'unknown')
  assert.equal(headerStatus('51cto','<title>访问受限</title>'+cto('7',1)),'unknown')
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',async()=>new Response(' '.repeat(310000)+cto('7',1),{headers:{'Content-Type':'text/html'}}))
  assert.equal(await accountStatus('51cto'),'in')
})

test('account indicators work with hydrated menus and non-button dashboard controls',async t=>{
  const dom=new JSDOM('',{url:'https://www.csdn.net/'})
  t.after(()=>dom.window.close())
  dom.window.HTMLElement.prototype.getClientRects=()=>[{}]
  for(const key of ['document','location','getComputedStyle']){
    globalThis[key]=dom.window[key]
    t.after(()=>{delete globalThis[key]})
  }
  await t.waitFor(()=>assert.equal(document.readyState,'complete'))
  Object.defineProperty(document.body,'innerText',{get(){return this.textContent},configurable:true})
  // jsdom 26 retains the previous base URI across reconfigure() calls.
  const base=document.head.appendChild(document.createElement('base'))
  for(const [platform,path,markup] of [
    ['stackoverflow','stackoverflow.com/','<nav aria-label="Topbar"><a href="/users/123/name">name</a></nav>'],
    ['stackoverflow','stackoverflow.com/questions/ask','<div id="ask-question-container"><input id="post-title-input"></div>'],
    ['reddit','www.reddit.com/','<header><button id="expand-user-drawer-button">个人资料</button></header>'],
    ['tencentdocs','docs.qq.com/desktop/mydoc','<a href="/desktop/mydoc">云盘</a><button>上传</button>'],
    ['dingtalk','alidocs.dingtalk.com/i/desktop/my-space','<div>我的文档</div><button>上传</button>'],
    ['huawei','huaweicloud.atomgit.com/','<header><a href="/creator">创作</a><div><button><img alt="测试用户"></button></div></header>'],
    ['x','x.com/home','<div><button aria-label="Account menu"></button></div>'],
    ['x','x.com/home','<a href="/notifications">Notifications</a><a id="sidebar-compose-post" href="/compose/post">Post</a>'],
    ['x','x.com/home','<nav><a href="/home"></a><a href="/notifications"></a><a href="/i/bookmarks"></a></nav>'],
    ['yuque','www.yuque.com/dashboard','<aside><span>我的知识库</span><span>我的收藏</span></aside>'],
    ['weibo','weibo.com/','<nav><a>我的关注</a><a>我的赞</a></nav>'],
    ['weibo','card.weibo.com/article/v5/editor',`<script>const editor={config:JSON.parse('{"uid":"1234"}')}</script>`],
    ['weibo','weibo.com/','<div><a href="/at/weibo">消息</a><a><img alt="profile"></a><button aria-label="发微博"></button></div>'],
    ['feishu','my.feishu.cn/drive/home/','<button>我的文档库</button><div>上传<div>上传本地文件</div></div><div>新建<div>新建文档开始协作</div></div>'],
    ['microsoft','techcommunity.microsoft.com/','<header><button aria-label="User menu"></button></header>'],
    ['huaweidev','developer.huawei.com/consumer/cn/','<nav><a>我的文章</a><a>我的收藏</a></nav>'],
    ['oschina','my.oschina.net/','<header><a href="/action/user/logout">退出</a></header>'],
    ['51cto','blog.51cto.com/creative-center/','<aside><a>文章管理</a><a>数据中心</a></aside>'],
    ['sohu','mp.sohu.com/mpfe/v4/','<aside><a>内容管理</a><a>账号管理</a></aside>'],
    ['netease','mp.163.com/subscribe_v4/index.html','<nav><a>数据统计</a><a>发文管理</a></nav>'],
    ['feishu','my.feishu.cn/drive/home/','<aside><div>我的文件夹</div><div>最近访问</div></aside>'],
    ['csdn','www.csdn.net/','<div id="csdn-toolbar"><div class="toolbar-btn-user"><img src="https://avatar.csdnimg.cn/photo.jpg"></div><span>消息</span></div>'],
    ['csdn','blog.csdn.net/me/article/details/123','<div id="csdn-toolbar"><div class="toolbar-btn-user"><img src="/face.jpg"></div><a class="toolbar-btn-msg">消息</a></div>'],
    ['csdn','mp.csdn.net/mp_blog/manage/article','<aside><span>数据中心</span><span>内容管理</span></aside>'],
    ['wechat','mp.weixin.qq.com/cgi-bin/home','<div class="weui-desktop-menu"><a>内容管理</a><a>草稿箱</a></div>'],
    ['douyin','creator.douyin.com/creator-micro/home','<aside><div>作品管理</div><div>数据中心</div></aside>'],
    ['douyin','creator.douyin.com/creator-micro/home','<div>作品管理<span>互动管理</span><span>数据中心</span></div>'],
    ['baijiahao','baijiahao.baidu.com/builder/rc/content','<div>已发布<span>待发布</span><span>未通过</span><span>已撤回</span><span>草稿</span></div>'],
    ['baijiahao','baijiahao.baidu.com/builder/rc/home','<nav><span>内容管理</span><span>收益管理</span></nav>'],
    ['infoq','xie.infoq.cn/draftbox','<div>草稿箱 <span>（3）</span></div>'],
    ['infoq','xie.infoq.cn/draftbox/','<span>暂时没有草稿</span>'],
    ['tencent','cloud.tencent.com/developer','<div class="com-header"><div class="avatar"><img></div><span>私信</span></div>'],
    ['tencent','cloud.tencent.com/developer','<div><a href="/developer/creator">创作中心</a><a href="/developer/user/123">个人中心</a></div>']
  ]){
    dom.reconfigure({url:'https://'+path})
    base.href=location.href
    document.body.innerHTML=markup
    assert.equal(visibleAccount(location.origin,platform),'in',platform)
    document.body.innerHTML='<article>'+markup+'</article>'
    assert.equal(visibleAccount(location.origin,platform),'unknown',platform)
  }
  for(const [platform,path,markup] of [
    ['stackoverflow','stackoverflow.com/','<header><a href="/users/login">Log in</a></header>'],
    ['reddit','www.reddit.com/','<button>登录</button>'],
    ['dingtalk','alidocs.dingtalk.com/','<a>登录钉钉</a>'],
    ['tencentdocs','docs.qq.com/desktop/','<button>登录腾讯文档</button>'],
    ['huaweidev','developer.huawei.com/','<ul><li><a>登录</a></li><li><a>注册</a></li></ul>'],
    ['microsoft','techcommunity.microsoft.com/','<div><a>Register</a><a>Sign In</a></div>'],
    ['sohu','mp.sohu.com/','<section><span>登录/注册</span></section>'],
    ['sohu','mp.sohu.com/','<section><div>登录</div><div>登录/注册</div><div>平台公告</div></section>'],
    ['wechat','mp.weixin.qq.com/','<h2>微信扫码登录</h2>'],
    ['x','x.com/','<button>Log in</button>']
  ]){
    dom.reconfigure({url:'https://'+path})
    base.href=location.href
    document.body.innerHTML=markup
    assert.equal(visibleAccount(location.origin,platform),'out',platform)
    document.body.innerHTML='<article>'+markup+'</article>'
    assert.equal(visibleAccount(location.origin,platform),'unknown',platform)
  }
  dom.reconfigure({url:'https://cloud.tencent.com/developer'})
  base.href=location.href
  for(const markup of [
    '<header><a href="/developer/user/123"><img>作者</a></header>',
    '<a href="https://example.org/developer/creator">创作中心</a><a href="/developer/user/123">个人中心</a>',
    '<a href="/developer/creator">创作中心</a><a href="/developer/user/123">推荐作者</a>'
  ]){
    document.body.innerHTML=markup
    assert.equal(visibleAccount(location.origin,'tencent'),'unknown')
  }
  dom.reconfigure({url:'https://huaweicloud.atomgit.com/'})
  base.href=location.href
  document.body.innerHTML='<header><a href="/creator">创作</a></header><main><button><img alt="作者"></button></main>'
  assert.equal(visibleAccount(location.origin,'huawei'),'unknown')
  dom.reconfigure({url:'https://my.oschina.net/'})
  base.href=location.href
  document.body.innerHTML='<div><input placeholder="搜索资讯、博客、软件"><a></a><div class="avatar" style="background-image:url(/avatar.png)"></div></div>'
  const [search,bell,avatar]=document.body.firstChild.children
  search.getBoundingClientRect=()=>({left:300,top:20,bottom:56})
  bell.getBoundingClientRect=()=>({left:600,top:22,bottom:54})
  avatar.getBoundingClientRect=()=>({left:650,top:22,bottom:54,width:32,height:32})
  const osc=()=>visibleAccount(location.origin,'oschina')
  assert.equal(osc(),'in')
  avatar.getBoundingClientRect=()=>({left:650,top:120,bottom:152,width:32,height:32})
  assert.equal(osc(),'unknown','a feed avatar below the search bar cannot confirm login')
  avatar.getBoundingClientRect=()=>({left:650,top:22,bottom:54,width:32,height:32})
  bell.remove()
  assert.equal(osc(),'unknown','an avatar alone cannot confirm login')
  document.body.innerHTML='<div><a href="/u/123">个人中心</a><a>退出登录</a></div>'
  assert.equal(osc(),'in')
})

test('Douyin creator menu outside the old sidebar requires the complete visible dashboard and no login prompt',async t=>{
  const dom=new JSDOM('<div role="menu"></div>',{url:'https://creator.douyin.com/creator-micro/home'})
  t.after(()=>dom.window.close())
  dom.window.HTMLElement.prototype.getClientRects=()=>[{}]
  for(const key of ['document','location','getComputedStyle']){
    globalThis[key]=dom.window[key]
    t.after(()=>{delete globalThis[key]})
  }
  await t.waitFor(()=>assert.equal(document.readyState,'complete'))
  const inspect=()=>visibleAccount(location.origin,'douyin',true)
  const menu=document.querySelector('[role=menu]')
  for(const [key,label] of [['content','内容管理'],['data-center','数据中心'],['cash','收入变现']]){
    assert.equal(inspect(),'unknown')
    const el=menu.appendChild(document.createElement('div'))
    el.id='douyin-creator-master-menu-nav-'+key
    el.setAttribute('role','menuitem')
    el.textContent=label
  }
  assert.equal(inspect(),'in')
  menu.hidden=true
  assert.equal(inspect(),'unknown')
  menu.hidden=false
  document.body.insertAdjacentHTML('beforeend','<button>登录后使用丰富的作品体裁</button>')
  assert.equal(inspect(),'conflict')
  document.body.lastElementChild.remove()
  dom.reconfigure({url:'https://creator.douyin.com/'})
  assert.equal(inspect(),'unknown')
})

test('manual tab switches read matching live account UI only, no network or tab details',async t=>{
  const calls=[]
  globalThis.chrome={tabs:{query:async()=>[
    {url:'https://www.csdn.net/',id:9,status:'complete'},
    {url:'https://www.csdn.net.example.org/',id:10,status:'complete'},
    {url:'https://cloud.tencent.com/developer',id:11,status:'complete'}
  ]},scripting:{executeScript:async({target})=>{calls.push(target.tabId);return [{result:'in'}]}}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected network call'))
  assert.deepEqual(await openAccountStates(['csdn','unknown','csdn']),{csdn:'in'})
  assert.deepEqual(calls,[9])
})

function mockReview(t,inspect){
  const tabs=new Map(),created=[],removed=[],listeners=new Set()
  const manifest=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url),'utf8'))
  globalThis.chrome={tabs:{
    create:async options=>{
      const tab={id:100+created.length,status:'loading',...options}
      created.push(tab)
      tabs.set(tab.id,tab)
      return tab
    },
    get:async id=>({...tabs.get(id)}),
    remove:async id=>{removed.push(id);tabs.delete(id)},
    onActivated:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}
  },scripting:{executeScript:async options=>{
    const tab=tabs.get(options.target.tabId)
    return [{result:inspect(tab,options,listeners)}]
  }}}
  t.after(()=>{
    delete globalThis.chrome
    assert.equal(listeners.size,0)
    for(const tab of created){
      assert.equal(tab.active,false)
      assert.equal(tab.windowId,7)
      assert.ok(manifest.host_permissions.includes(new URL(tab.url).origin+'/*'))
      assert.doesNotMatch(tab.url,/login|publish|create|compose|write|editor/)
    }
  })
  return {created,removed}
}

test('review is opt-in and only uses approved landing pages, even when a challenge is visible',async t=>{
  const {created,removed}=mockReview(t,()=> 'blocked')
  for(const bad of ['__proto__','constructor','https://example.org/','juejin',{},['x']]){
    assert.deepEqual(await reviewAccount(bad,7),{status:'unknown'})
  }
  await reviewAccount('x',-1)
  assert.equal(created.length,0)
  for(const platform of reviewPlatforms){
    assert.deepEqual(await reviewAccount(platform,7),{status:'unknown',reason:'blocked'})
  }
  assert.equal(created.length,reviewPlatforms.length)
  assert.deepEqual(removed,created.map(tab=>tab.id))
})

test('review recognizes creator sites with no pre-existing tabs and never opens a writer',async t=>{
  const routes={
    tencent:'https://cloud.tencent.com/developer',x:'https://x.com/home',yuque:'https://www.yuque.com/dashboard',
    csdn:'https://mp.csdn.net/',infoq:'https://xie.infoq.cn/draftbox',
    douyin:'https://creator.douyin.com/creator-micro/home',baijiahao:'https://baijiahao.baidu.com/builder/rc/content'
  }
  const probes=[]
  const {created,removed}=mockReview(t,(tab,options)=>{
    probes.push([tab.url,options.func.name,options.world,...options.args])
    return 'in'
  })
  for(const [id,url] of Object.entries(routes)){
    assert.deepEqual(await reviewAccount(id,7),{status:'in'})
    assert.equal(created.at(-1).url,url)
    const read=[url,'visibleAccount','ISOLATED',new URL(url).origin,id,true]
    assert.deepEqual(probes.splice(0),[read,read])
  }
  assert.deepEqual(removed,created.map(tab=>tab.id))
})

test('technical blogs recheck the signed-in site with a fixed read-only request',async t=>{
  const replies=new Map([
    ['https://i.cnblogs.com/posts',['cnblogs','/api/posts/-1',{postType:1,blogId:99,postBody:'previous article'}]],
    ['https://www.modelscope.cn/',['modelscope','/api/v1/users/info',{Code:200,Success:true,Data:{Id:9,Email:'private'}}]],
    ['https://aistudio.baidu.com/blog',['aistudio','/studio/user/info',{errorCode:0,result:{id:13,mobile:'private'}}]]
  ])
  const probes=[]
  const {removed}=mockReview(t,(tab,{func,args,world})=>{
    tab.status='complete'
    if(func===visibleAccount)return 'unknown'
    assert.equal(world,'ISOLATED')
    probes.push([func,...args])
    return {account:replies.get(tab.url)[2]}
  })
  const fetches=[]
  let body
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    fetches.push(url)
    assert.equal(options.credentials,'same-origin')
    assert.equal(options.method??'GET','GET')
    assert.equal(options.body,undefined)
    assert.equal(options.redirect,'error')
    return Response.json(body)
  })
  t.after(()=>{delete globalThis.location})
  for(const [url,[platform,path,response]] of replies){
    assert.deepEqual(await reviewAccount(platform,7),{status:'in'})
    const [fn,...args]=probes.at(-1)
    globalThis.location=new URL(url)
    body=response
    const reply=await fn(...args)
    assert.equal(identityStatus(platform,reply.account),'in')
    assert.doesNotMatch(JSON.stringify(reply),/previous article|private/)
    assert.equal(fetches.at(-1),location.origin+path)
    body={...response,message:'安全验证'}
    assert.equal((await fn(...args)).status,403)
    globalThis.location=new URL('https://example.org/')
    assert.equal((await fn(...args)).wrongPage,true)
  }
  assert.equal(fetches.length,6)
  assert.equal(removed.length,3)
})

test('unrecognized creator menus use only fixed read-only first-party checks and keep identifiers in the tab',async t=>{
  const probes=[]
  const {created,removed}=mockReview(t,(tab,options)=>{
    tab.status='complete'
    if(options.func===visibleAccount)return 'unknown'
    assert.equal(options.world,'ISOLATED')
    probes.push(options)
    return 'in'
  })
  const replies=[]
  let expected
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.ok(url.startsWith(expected))
    assert.equal(options.credentials,'same-origin')
    assert.equal(options.redirect,'error')
    assert.equal(options.method??'GET','GET')
    assert.equal(options.body,undefined)
    return Response.json(replies.shift())
  })
  t.after(()=>{delete globalThis.location})
  for(const [id,path,valid] of [
    ['douyin','/aweme/v1/creator/pc/user/info/',{status_code:0,data:{user_info:{uid_str:'1346'}}}],
    ['yuque','/api/mine',{data:{id:56}}],
    ['volcengine','/api/fe/v1/user',{err_no:0,data:{user_id:'12345'}}],
    ['sohu','/mpbp/bp/account/list?_=',{data:{data:[{accounts:[{id:23}]}]}}]
  ]){
    assert.deepEqual(await reviewAccount(id,7),{status:'in'})
    const probe=probes.at(-1)
    assert.deepEqual(probe.args,[id])
    globalThis.location=new URL(created.at(-1).url)
    expected=location.origin+path
    replies.push(valid,{...valid,success:false},{...valid,message:'安全验证'},{...valid,msg:'请重新登录'})
    for(const state of ['in','unknown','blocked','expired'])assert.equal(await probe.func(id),state)
    location.pathname='/login'
    assert.equal(await probe.func(id),'unknown')
    globalThis.location=new URL('https://example.org/')
    assert.equal(await probe.func(id),'unknown')
  }
  assert.equal(fetch.mock.callCount(),16)
  assert.equal(probes.length,4)
  assert.deepEqual(removed,[100,101,102,103])
})

test('Volcengine checks a provisional guest in its own origin before asking for login',async t=>{
  let reads=0
  const {created,removed}=mockReview(t,(tab,options)=>{
    if(options.func===visibleAccount){tab.status='complete';return 'out'}
    assert.equal(options.world,'ISOLATED')
    assert.deepEqual(options.args,['volcengine'])
    return ++reads===1?'out':'in'
  })
  assert.deepEqual(await reviewAccount('volcengine',7),{status:'in'})
  assert.equal(reads,2)
  assert.deepEqual(created.map(tab=>tab.url),['https://developer.volcengine.com/'])
  assert.deepEqual(removed,[100])
})

test('Baijiahao dashboard checks its own session once without sharing account data or opening a writer',async t=>{
  let read
  const {created,removed}=mockReview(t,(tab,options)=>{
    assert.equal(options.world,'ISOLATED')
    if(options.func===visibleAccount){tab.status='complete';return 'unknown'}
    read=options.func
    return 'in'
  })
  assert.deepEqual(await reviewAccount('baijiahao',7),{status:'in'})
  assert.equal(created.length,1)
  assert.deepEqual(removed,[100])
  globalThis.location=new URL(created[0].url)
  t.after(()=>{delete globalThis.location})
  const results=[{errno:0,errmsg:'success',data:{user:{userid:123,username:'private'}}},
    {errno:0,errmsg:'success'},{errno:403,errmsg:'未登录'},{errno:1,errmsg:'登录失效'}]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'/builder/app/appinfo')
    assert.equal(options.credentials,'same-origin')
    assert.equal(options.redirect,'error')
    assert.equal(options.method??'GET','GET')
    return new Response('bjhdraft('+JSON.stringify(results.shift())+');')
  })
  for(const status of ['in','unknown','unknown','expired'])assert.equal(await read(),status)
  location.pathname='/builder/theme/bjh/login'
  assert.equal(await read(),'unknown')
  assert.equal(fetch.mock.callCount(),4)
})

test('CSDN security prompt requires the user and never triggers a login or another inspection',async t=>{
  const {created,removed}=mockReview(t,()=> 'verification')
  assert.deepEqual(await reviewAccount('csdn',7),{status:'unknown',reason:'verification'})
  assert.equal(created.length,1)
  assert.deepEqual(removed,[100])
})

test('a loading tab may show login before hydration; share one review, wait for stable account UI',async t=>{
  const states=['out','out','in','in']
  const probes=[]
  const {created,removed}=mockReview(t,(_tab,options)=>{
    probes.push(options)
    return states.shift()??'blocked'
  })
  const results=await Promise.all([reviewAccount('x',7),reviewAccount('x',7)])
  assert.deepEqual(results,[{status:'in'},{status:'in'}])
  assert.equal(created.length,1)
  assert.deepEqual(removed,[100])
  assert.equal(probes.length,4)
  assert.ok(probes.every(p=>p.injectImmediately&&p.func===visibleAccount&&p.args[0]==='https://x.com'))
})

test('explicit review never closes or reads again after a user selects its tab',async t=>{
  const {removed}=mockReview(t,(tab,_options,listeners)=>{
    for(const fn of listeners)fn({tabId:tab.id})
    return 'in'
  })
  assert.deepEqual(await reviewAccount('huawei',7),{status:'unknown'})
  assert.deepEqual(removed,[])
})

test('OSChina uses a first-party account check, limiting the response to the sign-in state',async t=>{
  const worlds=[]
  const {created,removed}=mockReview(t,(tab,options)=>{
    worlds.push(options.world)
    if(options.func===visibleAccount){tab.status='complete';return 'unknown'}
    return 'in'
  })
  assert.deepEqual(await reviewAccount('oschina',7),{status:'in'})
  assert.equal(created[0].url,'https://my.oschina.net/')
  assert.deepEqual(worlds,['ISOLATED','ISOLATED','MAIN'])
  assert.deepEqual(removed,[100])
})

test('OSChina retries a slow session read only after a fresh dashboard check',async t=>{
  let read
  const sequence=[]
  const {created,removed}=mockReview(t,(tab,options)=>{
    sequence.push(options.func.name)
    if(options.func===visibleAccount){tab.status='complete';return 'unknown'}
    assert.ok(options.args[0]>0&&options.args[0]<=4000)
    if(read)return 'in'
    read=options.func
    return 'transient'
  })
  assert.deepEqual(await reviewAccount('oschina',7),{status:'in'})
  assert.equal(created.length,1)
  assert.deepEqual(removed,[100])
  assert.deepEqual(sequence,['visibleAccount','visibleAccount','oscAccount','visibleAccount','oscAccount'])
  globalThis.location=new URL(created[0].url)
  t.after(()=>{delete globalThis.location})
  const replies=[new DOMException('slow','TimeoutError'),new Response(null,{status:504}),
    new Response(null,{status:503,headers:{'retry-after':'10'}}),new Response(null,{status:403}),
    Response.json({code:429,message:'请登录'}),Response.json({message:'登录失效'}),
    Response.json({success:true,result:{userId:12345}})]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'https://apiv1.oschina.net/oschinapi/user/myDetails')
    assert.equal(opts.redirect,'error')
    assert.equal(opts.method??'GET','GET')
    const reply=replies.shift()
    if(reply instanceof Error)throw reply
    return reply
  })
  for(const expected of ['transient','transient','unknown','unknown','unknown','expired','in'])
    assert.equal(await read(),expected)
})

test('OSChina drops a late read and leaves a tab selected by the user open',async t=>{
  const {removed}=mockReview(t,(tab,options,listeners)=>{
    if(options.func===visibleAccount){tab.status='complete';return 'unknown'}
    for(const onSelect of listeners)onSelect({tabId:tab.id})
    return 'in'
  })
  assert.deepEqual(await reviewAccount('oschina',7),{status:'unknown'})
  assert.deepEqual(removed,[])
})

test('quick checks accept an interactive tab but not its initial sign-in splash',async t=>{
  let state='out'
  globalThis.chrome={tabs:{query:async()=>[{id:21,status:'loading',url:'https://x.com/home'}]},
    scripting:{executeScript:async({injectImmediately})=>[{result:injectImmediately?state:'unknown'}]}}
  t.after(()=>{delete globalThis.chrome})
  assert.equal(await accountStatus('x'),'unknown')
  state='in'
  assert.equal(await accountStatus('x'),'in')
})

test('header probes ignore article content, script strings, contradictory and missing signals',()=>{
  const yes='<header><button>退出登录</button></header>'
  const no='<nav><a>登录</a></nav>'
  assert.equal(headerStatus('tencent',yes),'in')
  assert.equal(headerStatus('x',no),'out')
  assert.equal(headerStatus('x',yes+no),'unknown')
  assert.equal(headerStatus('x','<title>访问受限</title>'+no),'unknown')
  assert.equal(headerStatus('x','<script>'+yes+'</script><article>'+no+'</article>'),'unknown')
  assert.equal(headerStatus('wechat','<div class="login__qrcode"></div>'),'out')
  assert.equal(headerStatus('wechat','<div id="app"></div>'),'unknown')
})

test('already-open pages require matching origin and visible UI outside the article',async t=>{
  const dom=new JSDOM('<article><header><button>登录</button></header></article>',{url:'https://x.com/'})
  t.after(()=>dom.window.close())
  const {window}=dom
  window.HTMLElement.prototype.getClientRects=()=>[{}]
  for(const key of ['document','location','getComputedStyle']){
    globalThis[key]=window[key]
    t.after(()=>{delete globalThis[key]})
  }
  await t.waitFor(()=>assert.equal(document.readyState,'complete'))
  const inspect=()=>visibleAccount('https://x.com','x')
  assert.equal(inspect(),'unknown')
  document.body.insertAdjacentHTML('beforeend','<button data-testid="SideNav_AccountSwitcher_Button"></button>')
  assert.equal(inspect(),'in')
  assert.equal(visibleAccount('https://example.org','x'),'unknown')
  document.body.insertAdjacentHTML('beforeend','<button data-testid="loginButton"></button>')
  assert.equal(inspect(),'unknown')
  document.body.firstElementChild.nextElementSibling.remove()
  assert.equal(inspect(),'out')
  document.title='确认您是真人'
  assert.equal(inspect(),'unknown')
  dom.reconfigure({url:'https://www.csdn.net/'})
  document.title='请进行安全验证(Security Verification)'
  assert.equal(visibleAccount(location.origin,'csdn',true),'verification')
  assert.equal(visibleAccount(location.origin,'csdn'),'unknown')
  dom.reconfigure({url:'https://x.com/'})
  document.title=''
  document.body.insertAdjacentHTML('beforeend','<div role="alert">登录状态已过期</div>')
  assert.equal(inspect(),'expired')
})

test('one bounded retry recovers slow identity and dashboard requests but respects Retry-After',async t=>{
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  const responses=[
    new DOMException('timeout','TimeoutError'),Response.json({data:{user_id:0}}),
    new Response(null,{status:504}),new Response('<header><button>退出登录</button></header>',{headers:{'Content-Type':'text/html'}}),
    new Response(null,{status:503,headers:{'Retry-After':'30'}})
  ]
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(new URL(url).hostname)
    const result=responses.shift()
    if(result instanceof Response)return result
    throw result
  })
  // A guest response from the extension alone must not trigger login.
  assert.equal(await accountStatus('volcengine'),'unknown')
  assert.equal(await accountStatus('primebot'),'in')
  assert.equal(await accountStatus('primebot'),'unknown')
  assert.deepEqual(calls,['developer.volcengine.com','developer.volcengine.com','dev.primebot.com','dev.primebot.com','dev.primebot.com'])
})

test('unavailable and throttled services never request login or reuse a previous success',async t=>{
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  const responses=[
    Response.json({data:{user_id:'7'}}),Response.json({code:429,message:'请先登录'}),
    new Response(null,{status:403}),new Response(null,{status:504}),new Response(null,{status:504}),
    new Response('<html>登录</html>'),new DOMException('timeout','TimeoutError'),new DOMException('timeout','TimeoutError'),
    new TypeError('offline')
  ]
  t.mock.method(globalThis,'fetch',async()=>{
    const result=responses.shift()
    if(result instanceof Response)return result
    throw result
  })
  assert.equal(await accountStatus('juejin'),'in')
  for(let i=0;i<6;i++)assert.equal(await accountStatus('juejin'),'unknown')
  assert.equal(responses.length,0)
})

test('concurrent requests share one read, navigation and conflicting tabs stay unconfirmed',async t=>{
  let reads=0
  const statuses=['in','out']
  globalThis.chrome={tabs:{query:async()=>statuses.map((_,id)=>({id,url:'https://x.com/home',status:'complete'}))},
    scripting:{executeScript:async({target})=>[{result:statuses[target.tabId]}]}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',async()=>{reads++;return Response.json({data:{user_id:7}})})
  assert.deepEqual(await Promise.all([accountStatus('juejin'),accountStatus('juejin')]),['in','in'])
  assert.equal(await accountStatus('x'),'unknown')
  statuses.pop()
  assert.equal(await accountStatus('x'),'in')
  assert.equal(reads,1)
})
