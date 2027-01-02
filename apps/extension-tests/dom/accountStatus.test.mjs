import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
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

test('all JSON probes ignore cached profiles and login text on transient service failures',()=>{
  for(const id of ['douyin','cnblogs','modelscope','aistudio','oschina','juejin','aliyun','volcengine',
    'xiaohongshu','baijiahao','toutiao','yuque','googledev','sohu','weibo','bilibili','zhihu']){
    for(const key of ['code','err_no','status_code','errno']){
      for(const message of ['请先登录','请重新登录','登录已失效']){
        const body={[key]:'503',message,data:{id:7,user_id:'19',uid:'20',isLogin:false,login:0}}
        assert.equal(identityStatus(id,body,true),'unknown',id+' '+key)
        assert.equal(identityStatus(id,{...body,[key]:429},true),'blocked',id+' '+key)
      }
    }
  }
})

test('placeholder IDs, numeric arrays and malformed identity values cannot confirm login',()=>{
  for(const value of ['guest','anonymous','NULL','undefined','-7','true','false',[],[7],-1,12.5,Infinity,NaN]){
    assert.equal(identityStatus('zhihu',{id:value}),'unknown')
    assert.equal(identityStatus('oschina',{success:true,result:{userId:value}}),'unknown')
    assert.equal(identityStatus('googledev',{current_user:{id:value}}),'unknown')
    assert.equal(identityStatus('yuque',{data:{id:value}}),'unknown')
  }
})

test('Google profile IDs agree with the numeric account used by the forum writer',()=>{
  for(const id of ['account','007',Number.MAX_SAFE_INTEGER+1,'7'.repeat(25)]){
    assert.equal(identityStatus('googledev',{current_user:{id}}),'unknown')
  }
  assert.equal(identityStatus('googledev',{current_user:{id:15},error_type:'invalid_access'}),'unknown')
  assert.equal(identityStatus('googledev',{current_user:{id:'15',can_create_topic:false}}),'in')
})

test('community scans distinguish a gateway or malformed profile from a logged-out user',()=>{
  for(const platform of ['aliyun','volcengine']){
    const data=platform==='aliyun'?{uccId:44}:{user_id:0}
    assert.equal(identityStatus(platform,{code:503,message:'请重新登录',data},true),'unknown')
    assert.equal(identityStatus(platform,{code:'401',data},true),'out')
    assert.equal(identityStatus(platform,{code:500,data},true),'unknown')
  }
  for(const invalid of [[42],{},true,-1]){
    assert.equal(identityStatus('volcengine',{err_no:0,data:{user_id:invalid}},true),'unknown')
  }
  assert.equal(identityStatus('volcengine',{err_no:'unknown',data:{user_id:'42'}}),'unknown')
  assert.equal(identityStatus('volcengine',{err_no:'0',data:{user_id:'7400219387058210401'}}),'in')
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

test('Juejin and Zhihu never turn a service failure or an unusable author ID into a stale login decision',()=>{
  for(const [id,valid] of [['juejin',{err_no:0,data:{user_id:'1001'}}],['zhihu',{id:'abc123'}]]){
    for(const reply of [{code:503,message:'登录已过期'},{err_no:502,err_msg:'请重新登录'},{code:500,msg:'请先登录'}]){
      assert.equal(identityStatus(id,{...valid,...reply},true),'unknown')
    }
    assert.equal(identityStatus(id,{...valid,code:401},true),'out')
    assert.equal(identityStatus(id,{...valid,code:429},true),'blocked')
  }
  for(const err_no of [null,'',false,[],{}])assert.equal(identityStatus('juejin',{err_no,data:{user_id:'1001'}}),'unknown')
  for(const user_id of ['true','guest',1.1,['1001']])assert.equal(identityStatus('juejin',{err_no:'0',data:{user_id}}),'unknown')
  assert.equal(identityStatus('juejin',{err_no:'0',data:{user_id:'7717873434252722211'}}),'in')
  for(const warning of [{errors:true},{errorCode:'BAD_REQUEST'},{error:'login required',statusCode:503}]){
    assert.equal(identityStatus('juejin',{err_no:0,data:{user_id:'123'},...warning},true),'unknown')
  }
  assert.equal(identityStatus('juejin',{err_no:0,data:{user_id:'123'},status_code:401},true),'out')
})

test('a rate-limited identity request cannot be replaced by an old signed-out tab',async t=>{
  globalThis.chrome={tabs:{query:async()=>[{id:2,url:'https://creator.douyin.com/creator-micro/home',status:'complete'}]},
    scripting:{executeScript:async()=>[{result:'out'}]}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:429,headers:{'Retry-After':'30'}}))
  assert.equal(await accountStatus('douyin',true),'blocked')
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
  assert.equal(headerStatus('tencent',yes+tc({isQCommunityLogined:false,isLogined:false,isQCloudLogined:false}),true),'conflict')
  assert.equal(headerStatus('tencent',tc({isQCommunityLogined:false,isLogined:false,isQCloudLogined:false})),'out')
  assert.equal(headerStatus('tencent',tc({isQCommunityLogined:false,isQCloudLogined:true})),'unknown')
  assert.equal(headerStatus('tencent',tc({})),'unknown')
  assert.equal(headerStatus('tencent','<article>'+yes+'</article>'),'unknown')
  assert.equal(headerStatus('tencent',yes+'<nav><a>登录</a></nav>'),'unknown')
  assert.equal(headerStatus('primebot','<script type="application/json" id="qyUserData">{"userId":78}</script>'),'in')
  assert.equal(headerStatus('primebot','<script type="application/json" id="qyUserData">null</script>'),'out')
  const profile='<script type = "application/json" id = "qyUserData">{"userId":78}</script>'
  assert.equal(headerStatus('primebot',profile),'in')
  assert.equal(headerStatus('primebot',profile+profile.replace('{"userId":78}','null'),true),'conflict')
  assert.equal(headerStatus('primebot',profile.replace('78','"author"')),'unknown')
  const cto=(id,flag)=>'<script>var userId="'+id+'"; var uid="'+id+'"; var user_id="'+id+'"; var isLogin='+flag+';</script>'
  assert.equal(headerStatus('51cto',cto('',0)),'out')
  assert.equal(headerStatus('51cto',cto('',1)),'unknown')
  const spaced=cto('7',1).replaceAll('"',"'").replaceAll('=',' = ').replace('<script>','<script nonce="test" type="text/javascript">')
  assert.equal(headerStatus('51cto',spaced),'in')
  assert.equal(headerStatus('51cto',spaced+cto('',0),true),'conflict')
  for(const source of [spaced.replace('text/javascript','text/plain'),spaced.replace('var userId','// var userId'),
    spaced.replace('nonce','src'),spaced.replace('isLogin = 1','isLogin = 10'),'<template>'+spaced+'</template>'])
    assert.equal(headerStatus('51cto',source),'unknown')
  assert.equal(headerStatus('51cto','<title>访问受限</title>'+cto('7',1)),'unknown')
  globalThis.chrome={tabs:{query:async()=>[]}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',async()=>new Response(' '.repeat(310000)+cto('7',1),{headers:{'Content-Type':'text/html'}}))
  assert.equal(await accountStatus('51cto'),'in')
})

test('Douyin checks verified identity fields only and ignores service errors containing old login hints',()=>{
  const profile={status_code:0,user_info:{},data:{user_info:{uid_str:'7860021876543219876'}}}
  assert.equal(identityStatus('douyin',profile),'in')
  for(const id of [['123'],{},'-1','0','1.5','1e8',false,null]){
    assert.equal(identityStatus('douyin',{status_code:0,user_info:{uid:id}}),'unknown')
  }
  for(const change of [{status_code:503,status_msg:'请重新登录'},{code:502,msg:'未登录'},{err_no:1},{success:false}]){
    assert.equal(identityStatus('douyin',{...profile,...change},true),'unknown')
  }
  assert.equal(identityStatus('douyin',{...profile,code:401},true),'out')
  assert.equal(identityStatus('douyin',{...profile,status_code:429},true),'blocked')
})

test('X uses private navigation and current account controls, never an author, external link or post',async t=>{
  const dom=new JSDOM('',{url:'https://x.com/home'})
  t.after(()=>dom.window.close())
  dom.window.HTMLElement.prototype.getClientRects=()=>[{}]
  for(const key of ['document','location','getComputedStyle']){
    globalThis[key]=dom.window[key]
    t.after(()=>{delete globalThis[key]})
  }
  await t.waitFor(()=>assert.equal(document.readyState,'complete'))
  const check=markup=>{
    document.body.innerHTML=markup
    return visibleAccount(location.origin,'x',true)
  }
  const nav='<div data-testid="BottomBar"><a href="/home/"></a><a href="/notifications?filter=all"></a><a href="/i/chat/"></a></div>'
  assert.equal(check(nav),'in')
  assert.equal(check('<div role="button" aria-label="账号菜单"></div>'),'in')
  assert.equal(check('<header><div class="user-avatar"><img></div></header>'),'unknown')
  assert.equal(check('<a href="/notifications"></a><a id="sidebar-compose-post" href="https://other.test/compose/post"></a>'),'unknown')
  assert.equal(check('<article>'+nav+'</article><main><span>Sign in</span></main>'),'unknown')
  assert.equal(check('<div data-testid="tweet"><button data-testid="loginButton"></button></div>'+nav),'in')
  assert.equal(check('<div role="alert">Your session has expired. Please log in again.</div>'+nav),'expired')
  assert.equal(check('<div role="dialog">Verify you are human</div>'+nav),'blocked')
  assert.equal(check('<button data-testid="loginButton"></button>'+nav),'conflict')
  assert.equal(check('<button><span hidden>登录</span></button>'+nav),'in')
  assert.equal(check('<button><span>登</span> 录</button>'+nav),'conflict')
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

test('split Chinese menu labels require visible complete controls on the creator dashboard',async t=>{
  const dom=new JSDOM('',{url:'https://creator.douyin.com/creator-micro/home'})
  t.after(()=>dom.window.close())
  dom.window.HTMLElement.prototype.getClientRects=()=>[{}]
  for(const key of ['document','location','getComputedStyle']){
    globalThis[key]=dom.window[key]
    t.after(()=>{delete globalThis[key]})
  }
  await t.waitFor(()=>assert.equal(document.readyState,'complete'))
  const menu='<div role="menu"><button role="menuitem"><span>作品</span> 管理</button>'+
    '<button role="menuitem" aria-label="互动管理"></button><span role="menuitem">数\u200b据<span>中心</span></span></div>'
  const check=(html,id='douyin')=>{
    document.body.innerHTML=html
    return visibleAccount(location.origin,id,true)
  }
  assert.equal(check(menu),'in')
  assert.equal(check(menu.replace('>中心',' hidden>中心')),'unknown')
  assert.equal(check(menu.replace('aria-label','inert aria-label')),'unknown')
  assert.equal(check('<article>'+menu+'</article>'),'unknown')
  assert.equal(check(menu+'<button>登录后使用丰富的作品体裁</button>'),'conflict')
  dom.reconfigure({url:'https://creator.douyin.com/'})
  assert.equal(check(menu),'unknown')
  dom.reconfigure({url:'https://mp.csdn.net/mp_blog/manage/article'})
  assert.equal(check('<nav><button>内容 管理</button><span>数\u200b据中心</span></nav>','csdn'),'in')
  assert.equal(check('<header><button><span hidden>我的账号</span></button></header>','csdn'),'unknown')
  assert.equal(check('<header><button>退出<span inert>登录</span></button></header>','csdn'),'unknown')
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

test('a delayed open-tab result is discarded if its page closed, refreshed or changed during the scan',async t=>{
  const tab={id:92,url:'https://www.csdn.net/',status:'complete'}
  let after
  globalThis.chrome={tabs:{query:async()=>[tab],get:async()=>{
    if(!after)throw Error('tab closed')
    return {...tab,...after}
  }},scripting:{executeScript:async()=>[{result:'in'}]}}
  t.after(()=>{delete globalThis.chrome})
  for(after of [null,{discarded:true},{status:'loading'},{pendingUrl:'https://www.csdn.net/'},{url:'https://www.csdn.net/login'}])
    assert.deepEqual(await openAccountStates(['csdn']),{})
  after={}
  assert.deepEqual(await openAccountStates(['csdn']),{csdn:'in'})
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

test('overlapping reviews reuse the same platform and return a busy slot without opening a third tab',async t=>{
  const {created,removed}=mockReview(t,()=> 'blocked')
  const a=reviewAccount('csdn',7),b=reviewAccount('wechat',7),reuse=reviewAccount('csdn',7)
  assert.deepEqual(await reviewAccount('x',7),{status:'unknown',reason:'busy'})
  for(const reply of await Promise.all([a,b,reuse]))assert.equal(reply.reason,'blocked')
  assert.equal(created.length,2)
  assert.equal(removed.length,2)
  assert.equal((await reviewAccount('x',7)).reason,'blocked')
  assert.equal(removed.length,3)
})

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
    ['aliyun','/developer/api/my/user/getUser',{success:true,data:{uccId:'creator-7'}}],
    ['xiaohongshu','/api/galaxy/user/info',{code:0,data:{userId:'creator_5'}}],
    ['zhihu','/api/v4/me',{id:'creator-3'}],
    ['googledev','/session/current.json',{current_user:{id:712}}],
    ['toutiao','/mp/agw/media/get_media_info',{data:{media:{id:'0'},media_id:456}}],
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
  assert.equal(fetch.mock.callCount(),36)
  assert.equal(probes.length,9)
  assert.deepEqual(removed,created.map(tab=>tab.id))
})

test('column profiles cannot use stale IDs from failed responses or non-numeric account fields',()=>{
  for(const [id,profile,field] of [
    ['bilibili',{isLogin:true,mid:123},'mid'],['weibo',{login:true,uid:'123'},'uid']
  ]){
    const status=(data,fields)=>identityStatus(id,{data,...fields},true)
    assert.equal(status(profile,{errors:{},ok:1}),'in')
    for(const failed of [{error_code:13},{ok:false},{ok:'0'},{success:'false'},{errors:{id:'invalid'}},{error:{}}]){
      assert.equal(status(profile,failed),'unknown')
      assert.equal(status({...profile,...failed}),'unknown')
    }
    assert.equal(status({...profile,[field]:'invalid-123'}),'unknown')
  }
})

test('quick checks and serialized dashboard probes reject error envelopes with stale author IDs',async t=>{
  const profiles={
    douyin:{status_code:0,data:{user_info:{uid:'9282'}}},
    aliyun:{success:true,data:{uccId:'abc-3'}},
    xiaohongshu:{code:0,data:{userId:'creator_5'}},
    zhihu:{id:'creator-3'},
    googledev:{current_user:{id:712}},
    toutiao:{data:{media:{id:'42'}}},
    oschina:{success:true,result:{userId:123}},
    baijiahao:{errno:0,errmsg:'success',data:{user:{userid:123}}},
    volcengine:{err_no:0,data:{user_id:'72'}},
    sohu:{data:{data:[{accounts:[{id:123}]}]}},
    yuque:{data:{id:98}}
  }
  let probe
  const {created}=mockReview(t,(_,options)=>{
    if(options.func===visibleAccount)return 'unknown'
    probe=options
    return 'in'
  })
  const create=chrome.tabs.create
  chrome.tabs.create=async options=>Object.assign(await create(options),{status:'complete'})
  const failures=[]
  for(const [id,profile] of Object.entries(profiles)){
    probe=undefined
    assert.deepEqual(await reviewAccount(id,7),{status:'in'})
    const {func,args,world}=probe
    assert.equal(world,id==='oschina'?'MAIN':'ISOLATED')
    const location=new URL(created.at(-1).url)
    let response
    // Chromium transfers the function without its module scope. Do not
    // provide imports, a page store, or any external network access.
    const read=runInNewContext('('+func.toString()+')',{location,AbortSignal,fetch:async()=>response})
    const key=id==='oschina'?'result':id==='googledev'?'current_user':'data'
    const nested=profile[key]?[{success:0},{ok:'false'},{error:{code:503}},{errors:{image:'error'}},{error_code:17}].map(error=>
      [{[key]:{...profile[key],...error}},'unknown']):[]
    if(id==='oschina'){
      for(const [extra,state] of [
        [{errorCode:429},'blocked'],[{errcode:'503'},'unknown'],[{status_code:408},'unknown'],
        [{err_code:30},'unknown'],[{statusCode:'500'},'unknown'],[{error:{},errors:[],code:'personal',status:1},'in']
      ])nested.push([{result:{...profile.result,...extra}},state])
      nested.push([{code:4096},'unknown'],[{code:401,message:'请登录',result:{userId:123,errCode:503}},'unknown'])
    }
    for(const [patch,expected] of [
      [{},'in'],[{statusCode:'503',message:'请重新登录'},'unknown'],[{errorCode:429},'blocked'],
      [{ok:false},'unknown'],[{ok:'0'},'unknown'],[{error_code:17},'unknown'],...nested,
      [{Code:503},'unknown'],[{errorMsg:'安全验证'},'blocked'],[{errors:['gateway']},'unknown'],
      [{status_msg:'登录已过期'},'expired'],[{message:'请求已被拦截'},'blocked'],
      [{Message:'Session has expired'},'expired'],[{statusCode:408},'unknown'],
      [{status_code:503,errorCode:403},'blocked'],[{success:false},'unknown'],
      [{success:'false'},'unknown'],[{success:0},'unknown'],[{success:'0'},'unknown'],
      [{errors:{server:'gateway'}},'unknown'],[{errors:{}},'in'],[{errors:[]},'in']
    ]){
      const body={...profile,...patch}
      response=Response.json(body)
      const quick=identityStatus(id,body,true)
      const live=await read(...args)
      if(quick!==expected||live!==expected)failures.push({id,patch,expected,quick,live})
    }
    response=Response.json(profile)
    Object.defineProperty(response,'redirected',{value:true})
    assert.equal(await read(...args),'unknown',id)
    response=new Response(null,{status:401})
    assert.equal(await read(...args),['sohu','yuque'].includes(id)?'unknown':'out',id)
    response=Response.json(profile,{headers:{'Retry-After':'12'}})
    assert.equal(await read(...args),'blocked',id)
  }
  assert.deepEqual(failures,[])
})

test('a user ID left in a failed profile cannot authorize a writer or the account dialog',async t=>{
  let probe,reply
  const {created}=mockReview(t,(tab,{func})=>{
    tab.status='complete'
    if(func===visibleAccount)return 'unknown'
    probe=func
    return 'in'
  })
  t.mock.method(globalThis,'fetch',async()=>reply)
  t.after(()=>{delete globalThis.location})
  for(const id of ['aliyun','xiaohongshu']){
    await reviewAccount(id,7)
    globalThis.location=new URL(created.at(-1).url)
    const valid={code:0,success:true,data:id==='aliyun'?{uccId:'member'}:{userId:'member'}}
    for(const [patch,state] of [
      [{code:503,message:'请先登录'},'unknown'],[{code:429},'blocked'],[{message:'登录过期'},'expired'],
      [{errors:['unavailable']},'unknown'],[{data:{userId:'guest',uccId:'guest'}},'unknown'],
      ...(id==='aliyun'?[ [{success:'false'},'unknown'],[{success:0},'unknown'] ]:
        [ [{code:123},'unknown'],[{status_code:12},'unknown'],[{errno:'not a number'},'unknown'] ])
    ]){
      const body={...valid,...patch}
      reply=Response.json(body)
      assert.equal(await probe(id),state,id)
      assert.equal(identityStatus(id,body,true),state,id)
    }
    for(const [options,state] of [[{status:401},'out'],[{status:206},'unknown'],[{headers:{'Content-Range':'bytes 1-2/3'}},'unknown'],
      [{status:503},'unknown'],[{headers:{'Retry-After':'20'}},'blocked']]){
      reply=Response.json(valid,options)
      assert.equal(await probe(id),state)
    }
  }
})

test('Volcengine dashboard never treats an error, a partial profile or a challenge as a usable account',async t=>{
  let probe
  const {created}=mockReview(t,(tab,options)=>{
    tab.status='complete'
    if(options.func===visibleAccount)return 'unknown'
    probe=options.func
    return 'in'
  })
  await reviewAccount('volcengine',7)
  globalThis.location=new URL(created[0].url)
  t.after(()=>{delete globalThis.location})
  const ok={err_no:0,data:{user_id:'7481923012374567123'}}
  let reply
  t.mock.method(globalThis,'fetch',async()=>reply)
  for(const [status,response] of [
    ['unknown',Response.json(ok,{status:206})],
    ['unknown',Response.json(ok,{headers:{'Content-Range':'bytes 0-45/200'}})],
    ['blocked',Response.json({...ok,err_msg:'需要安全验证'})],
    ['expired',Response.json({...ok,err_msg:'登录已过期'})],
    ['unknown',Response.json({...ok,err_no:500,err_msg:'请重新登录'})],
    ['out',Response.json({...ok,err_no:'401'})],
    ['in',Response.json(ok)]
  ]){
    reply=response
    assert.equal(await probe('volcengine'),status)
  }
})

test('a provisional Douyin login screen gets two bounded same-origin observations, never a composer',async t=>{
  const states=['out','in','unknown','in','blocked','expired','out','out']
  const {created,removed}=mockReview(t,(tab,options)=>{
    if(options.func===visibleAccount){tab.status='complete';return 'out'}
    assert.equal(options.world,'ISOLATED')
    assert.deepEqual(options.args,['douyin'])
    return states.shift()
  })
  for(const expected of [{status:'in'},{status:'in'},{status:'unknown',reason:'blocked'},{status:'expired'},{status:'out'}])
    assert.deepEqual(await reviewAccount('douyin',7),expected)
  assert.equal(states.length,0)
  assert.equal(removed.length,5)
  assert.ok(created.every(tab=>tab.url==='https://creator.douyin.com/creator-micro/home'))
})

test('Douyin isolated and quick checks agree on guests, service faults and valid profiles',async t=>{
  let probe,reply
  const {created}=mockReview(t,(tab,options)=>{
    tab.status='complete'
    if(options.func===visibleAccount)return 'unknown'
    probe=options.func
    return 'in'
  })
  await reviewAccount('douyin',7)
  globalThis.location=new URL(created[0].url)
  t.after(()=>{delete globalThis.location})
  t.mock.method(globalThis,'fetch',async()=>reply)
  const profile={status_code:0,data:{user:{uid:'24444'}}}
  for(const body of [profile,{...profile,user_info:{}},{status_code:0,uid:['123']},
    {...profile,err_no:1},{...profile,status_code:503,status_msg:'请重新登录'},
    {status_code:8,status_msg:'未登录'},{status_code:401},{...profile,status_code:429}]){
    reply=Response.json(body)
    assert.equal(await probe('douyin'),identityStatus('douyin',body,true))
  }
  for(const [expected,response] of [['out',new Response(null,{status:401})],
    ['blocked',new Response(null,{status:401,headers:{'Retry-After':'30'}})],
    ['blocked',Response.json(profile,{headers:{'Retry-After':'20'}})],
    ['unknown',Response.json(profile,{status:206})]]){
    reply=response
    assert.equal(await probe('douyin'),expected)
  }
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
    assert.deepEqual(options.args,['baijiahao'])
    read=()=>options.func(...options.args)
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
  for(const status of ['in','unknown','blocked','expired'])assert.equal(await read(),status)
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
  for(const expected of ['transient','transient','blocked','blocked','blocked','expired','in'])
    assert.equal(await read(),expected)
})

for(const [id,profile] of [['oschina',{success:true,result:{userId:77}}],['baijiahao',{errno:0,errmsg:'success',data:{user:{userid:77}}}]]){
  test(id+' ignores a partial profile, service error, and an explicit pause during first-party inspection',async t=>{
    let fn
    const {created}=mockReview(t,(tab,options)=>{
      if(options.func===visibleAccount){tab.status='complete';return 'unknown'}
      fn=()=>options.func(...options.args)
      return 'blocked'
    })
    assert.deepEqual(await reviewAccount(id,7),{status:'unknown',reason:'blocked'})
    globalThis.location=new URL(created[0].url)
    t.after(()=>delete globalThis.location)
    let response
    t.mock.method(globalThis,'fetch',async()=>response)
    for(const [next,expected] of [
      [Response.json(profile,{headers:{'Retry-After':'10'}}),'blocked'],
      [Response.json(profile,{headers:{'Content-Range':'bytes 0-144/200'}}),'unknown'],
      [Response.json(profile,{status:206}),'unknown'],
      [Response.json({...profile,code:503,message:'请重新登录',errmsg:'登录过期'}),'unknown'],
      [Response.json(profile),'in']
    ]){
      response=next
      assert.equal(await fn(),expected)
    }
  })
}

test('a reload at the same dashboard URL starts a new profile observation',async t=>{
  const {removed}=mockReview(t,()=>assert.fail('custom frames below'))
  const frames=[['first','in'],['second','in'],['second','expired']]
  chrome.scripting.executeScript=async()=>{
    const [documentId,result]=frames.shift()
    return [{documentId,result}]
  }
  assert.deepEqual(await reviewAccount('huawei',7),{status:'expired'})
  assert.deepEqual(removed,[100])
  assert.equal(frames.length,0)
})

test('account reads cannot finalize after a silent cross-origin redirect or a pin',async t=>{
  let pin=true
  const {created,removed}=mockReview(t,(tab,options)=>{
    if(options.func===visibleAccount){tab.status='complete';return 'unknown'}
    if(pin)tab.pinned=true
    else tab.url='https://mp.csdn.net/'
    return 'in'
  })
  assert.deepEqual(await reviewAccount('baijiahao',7),{status:'unknown'})
  assert.deepEqual(removed,[])
  pin=false
  assert.deepEqual(await reviewAccount('yuque',7),{status:'unknown',reason:'redirect'})
  assert.deepEqual(removed,[created[1].id])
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
