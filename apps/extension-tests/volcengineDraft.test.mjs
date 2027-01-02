import assert from 'node:assert/strict'
import test from 'node:test'
import {communityRequest,volcengineBody,volcengineDraft} from '../extension/volcengineDraft.js'
import {deliveryStatus,startDelivery} from '../extension/deliveryJobs.js'
import {openLinkedDraft} from '../extension/openLinkedDraft.js'

const site='https://developer.volcengine.com'
const editor=site+'/articles/draft'
const id='7718053314343993382'
const url=editor+'/'+id
const cdn='https://p3-volc-community-sign.byteimg.com/tos-cn-i-tlddhu82om/'
const marker=i=>'linkgoasset'+String(i).padStart(32,'0')
const article={
  title:'测试稿',taskId:'test',platform:'volcengine',cover:marker(0),
  markdown:'![封面]('+marker(0)+')\n\n## 小节\n\n公式 $x^2$\n\n![配图]('+marker(1)+')\n\n~~~js\nlet x=2\n~~~\n\n###### 末尾',
  images:[0,1].map(i=>({marker:marker(i),source:'data:image/png;base64,'+btoa(String(i))}))
}

function setup(t){
  const state={storage:{},puts:0,creates:0,reads:0,grants:0,closed:0}
  const ok=(data,stage)=>Response.json({err_no:0,data,...state.envelopes?.[stage]})
  const timer=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>ms>=9000?timer(fn,40):queueMicrotask(fn))
  globalThis.location=new URL(editor)
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  globalThis.chrome={
    tabs:{
      async create(tab){
        assert.equal(tab.active,false)
        if(tab.url===site+'/')return {id:18}
        assert.equal(tab.url,editor)
        return {id:17}
      },
      async get(id){return {url:id===18?site+'/':editor,status:'complete'}},
      async remove(tab){assert.ok([17,18].includes(tab));state.closed++}
    },
    storage:{local:{
      async get(){return structuredClone(state.storage)},
      async set(data){Object.assign(state.storage,structuredClone(data))},
      async remove(key){delete state.storage[key]}
    }},
    scripting:{async executeScript({target,func,args}){
      if(args.length===1&&args[0]===location.href){
        globalThis.document={readyState:'interactive',body:{}}
        try{return [{result:func(...args)}]}finally{delete globalThis.document}
      }
      assert.equal(func,communityRequest)
      if(target.tabId===18){
        assert.deepEqual(args,['/api/fe/v1/user',null])
        const writer=globalThis.location
        globalThis.location=new URL(site+'/')
        try{return [{result:await func(...args)}]}finally{globalThis.location=writer}
      }
      return [{result:await func(...args)}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.location;delete globalThis.FileReader})
  t.mock.method(globalThis,'fetch',async(address,init={})=>{
    const u=new URL(address,site)
    if(u.protocol==='data:')return new Response('image',{headers:{'Content-Type':'image/png'}})
    if(u.origin===site)assert.equal(init.credentials,'same-origin')
    if(u.pathname==='/api/fe/v1/user'){
      if(location.pathname==='/'){
        state.dashboardChecks=(state.dashboardChecks||0)+1
        return state.home?.shift()??Response.json({err_no:500})
      }
      state.checks=(state.checks||0)+1
      if(state.sessions?.length)return state.sessions.shift()
      if(state.checks<=state.unavailable)return Response.json({err_no:500})
      return state.loggedOut?Response.json({err_no:401}):ok({user_id:state.user||'42'},'session')
    }
    if(u.pathname==='/api/fe/v1/image/get-token')return ok({access_key_id:'A',secret_access_key:'secret',session_token:'temporary'},'token')
    if(u.searchParams.get('Action')==='ApplyImageUpload'){
      assert.equal(u.searchParams.get('ServiceId'),'tlddhu82om')
      state.grants++
      const n=state.grants>1&&(state.repeat==='always'||state.repeat==='once'&&state.grants===2)?1:state.grants
      state.object=n
      return Response.json({Result:{UploadAddress:{SessionKey:'key',StoreInfos:[{Auth:'auth',StoreUri:'tos-cn-i-tlddhu82om/'+n}],
        UploadHosts:[state.block&&n>1?'unknown.invalid':n===1?'a.bytedtos.com':'tlddhu82om.up.imagex-cn-north-1.volces.com']}}})
    }
    if(init.method==='PUT'){
      assert.ok(['a.bytedtos.com','tlddhu82om.up.imagex-cn-north-1.volces.com'].includes(u.hostname))
      state.puts++
      return new Response()
    }
    if(u.searchParams.get('Action')==='CommitImageUpload'){
      return Response.json({Result:{Results:[{Uri:'tos-cn-i-tlddhu82om/'+state.object,UriStatus:2000}]}})
    }
    if(u.pathname==='/api/fe/v1/image/get-url'){
      const key=u.searchParams.get('uri').split('/').pop()
      return ok(state.links?.(key)??{main_url:cdn+key+'~tplv-image.image?sign=old'},'link')
    }
    if(u.pathname==='/proxy_tech_api/v1/draft/publish'){
      state.creates++
      state.saved=JSON.parse(init.body).article_info
      if(state.saveGateway)return Response.json({err_no:502})
      if(state.lost)throw new DOMException('timeout','TimeoutError')
      return ok({article_info:{draft_id:id}},'save')
    }
    if(u.pathname==='/proxy_tech_api/v1/draft/get'){
      state.reads++
      assert.equal(JSON.parse(init.body).draft_id,id)
      const content=state.saved.content.replaceAll('sign=old','sign=fresh').replace(/!\[.*?\]/g,'![picture.image]')
      return ok({title:article.title,draft_id:id,summary:state.summary,content:state.wrong?content.replace('######','###'):content},'verify')
    }
    assert.fail('Unexpected request '+u.pathname)
  })
  state.run=(changes={})=>volcengineDraft({...article,...changes},()=>{})
  return state
}

for(const stage of ['get-token','get-url','publish','get'])test('Volcengine bounds a frozen '+stage+' and keeps the exact existing checkpoint',{timeout:2800},async t=>{
  const s=setup(t)
  const invoke=chrome.scripting.executeScript
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  const delayed=Promise.withResolvers()
  let trapped=0
  t.mock.method(AbortSignal,'timeout',ms=>{
    if(ms<=24000)return timeout(ms)
    const stop=new AbortController()
    setImmediate(()=>stop.abort())
    return stop.signal
  })
  chrome.scripting.executeScript=async options=>{
    const [address]=options.args
    if(address.split('?')[0].endsWith('/'+stage)&&!trapped++){
      const result=await invoke(options)
      await delayed.promise
      return result
    }
    return invoke(options)
  }
  const saved=stage==='publish'||stage==='get'
  await assert.rejects(s.run(),saved?/核对平台草稿箱/:/未响应|超时/)
  delayed.resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(s.creates,Number(saved))
  assert.equal(s.closed,1)
  assert.equal(trapped,1)
  if(stage==='publish'){
    await assert.rejects(s.run(),/核对平台草稿箱/)
    assert.equal(s.creates,1)
  }else{
    assert.equal((await s.run()).url,url)
    assert.equal(s.creates,1)
  }
})

test('Volcengine requires an embedded cover and leaves marker text outside picture slots intact',async t=>{
  const s=setup(t)
  const intro=marker(0)+' [链接]('+marker(1)+')\n\n'
  const html=article.images.map(i=>'<img src="'+i.marker+'">').join('')
  await assert.rejects(s.run({markdown:intro+'![]('+marker(1)+')'}),/图片位置/)
  await assert.rejects(s.run({html:html.replace(marker(1),marker(0))}),/顺序/)
  await assert.rejects(s.run({images:article.images.slice(0,1)}),/第 2 张图片/)
  assert.equal(s.grants,0)
  assert.equal(s.creates,0)
  assert.equal((await s.run({html,markdown:intro+article.markdown})).url,url)
  assert.ok(s.saved.content.startsWith(intro+'![封面]('+cdn))
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
})

test('Volcengine accepts summary line wrapping without modifying the submitted text',async t=>{
  const s=setup(t)
  s.summary=' 图文 \n  记录 '
  const result=await s.run({excerpt:'图文 记录'})
  assert.equal(s.saved.summary,'图文 记录')
  assert.equal(result.excerptMismatch,undefined)
  assert.equal(result.url,url)
  assert.equal(s.creates,1)
})

test('a missing summary on the reopened Volcengine draft is not proof of a match',async t=>{
  const s=setup(t)
  const result=await s.run({excerpt:'用户填写的简介'})
  assert.equal(result.excerptMismatch,true)
  assert.equal(result.url,url)
  assert.equal(s.creates,1)
})

test('a different saved summary retains the verified Volcengine draft without another write',async t=>{
  const s=setup(t)
  s.summary='平台生成的摘要'
  const result=await s.run({excerpt:'用户填写的简介'})
  assert.equal(s.saved.summary,'用户填写的简介')
  assert.equal(result.excerptMismatch,true)
  assert.equal(result.url,url)
  assert.equal(s.creates,1)
})

test('Volcengine lets SSO return to the writer and retries only the initial guest reads',async t=>{
  const s=setup(t)
  const pages=[{url:editor,pendingUrl:'https://signin.volcengine.com/auth/login'},
    {status:'complete'},{url:site+'/signin/login',status:'complete'}]
  chrome.tabs.get=async()=>pages.shift()??{url:editor,status:'complete'}
  s.sessions=[new Response(null,{status:401}),Response.json({err_no:0,data:{user_id:0}})]
  assert.equal((await s.run()).url,url)
  assert.equal(s.checks,4)
  assert.equal(s.creates,1)
  assert.equal(s.puts,2)
})

const identity=user_id=>Response.json({err_no:0,data:{user_id}})

for(const warning of [{statusCode:503,errorMsg:'请重新登录'},{errorCode:'429',Code:503},{status_msg:'安全验证',code:401},
  {errors:['private']},{success:'false'},{errno:23},{errors:true},{errorCode:'INVALID_SESSION'}])
  test('Volcengine refuses conflicting profile '+JSON.stringify(warning),async t=>{
    const s=setup(t)
    s.envelopes={session:warning}
    s.home=[Response.json({err_no:0,status_code:503,data:{user_id:'42'}})]
    await assert.rejects(s.run(),error=>/拒绝|稍后|有效账号/.test(error.message)&&!/private|请登录/.test(error.message))
    assert.equal(s.checks,warning.statusCode===503?3:1)
    assert.equal(s.dashboardChecks||0,Number(warning.statusCode===503))
    assert.equal(s.grants,0)
    assert.equal(s.creates,0)
  })

test('Volcengine discards profile fields and stale data before returning from the page',async t=>{
  const s=setup(t)
  const data={user_id:'42',name:'private'}
  s.sessions=[Response.json({err_no:0,data,code:{hint:'private'}}),Response.json({err_no:0,errors:['private'],data})]
  assert.deepEqual(await communityRequest('/api/fe/v1/user'),{status:200,result:{err_no:0,data:{user_id:'42'}}})
  assert.deepEqual(await communityRequest('/api/fe/v1/user'),{status:200,result:{err_no:0,error:true}})
})

test('Volcengine honors Retry-After even on a 401 in the editor and the SSO helper',async t=>{
  const s=setup(t)
  const backoff=()=>new Response(null,{status:401,headers:{'Retry-After':'30'}})
  s.sessions=[backoff(),identity('0'),identity('0'),identity('0')]
  s.home=[backoff()]
  await assert.rejects(s.run(),/暂不可用/)
  assert.equal(s.checks,1)
  await assert.rejects(s.run(),/暂时无法核对/)
  assert.equal(s.checks,4)
  assert.equal(s.dashboardChecks,1)
  assert.equal(s.puts,0)
})

test('Volcengine retries a temporary JSON outage but rejects a challenged pre-save identity',async t=>{
  const s=setup(t)
  const profile={err_no:0,data:{user_id:'42'}}
  s.sessions=[Response.json({...profile,statusCode:'502'}),identity('42'),Response.json({...profile,errorMsg:'需要安全验证'})]
  await assert.rejects(s.run(),/拒绝|403/)
  assert.equal(s.checks,3)
  assert.equal(s.puts,2)
  assert.equal(s.creates,0)
  s.envelopes={session:{errors:[],errno:0,errorCode:'0',statusCode:200,success:true}}
  assert.equal((await s.run()).url,url)
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
})

for(const stage of ['token','link','verify'])test('Volcengine only resumes from confirmed data after a rejected '+stage,async t=>{
  const s=setup(t)
  s.envelopes={[stage]:{errors:{reason:'private'}}}
  await assert.rejects(s.run(),stage==='verify'?/核对平台草稿箱/:/未返回有效数据/)
  assert.equal(s.puts,{token:0,link:1,verify:2}[stage])
  assert.equal(s.creates,Number(stage==='verify'))
  s.envelopes={}
  assert.equal((await s.run()).url,url)
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
  assert.equal(s.reads,stage==='verify'?2:1)
})

for(const warning of [{status_code:503},{Code:401},{errorMsg:'安全验证'},{errorCode:429},{errors:['old']}])
  test('Volcengine does not trust a draft ID or resubmit after '+JSON.stringify(warning),async t=>{
    const s=setup(t)
    s.envelopes={save:warning}
    await assert.rejects(s.run(),/核对平台草稿箱/)
    s.envelopes={}
    await assert.rejects(s.run(),/核对平台草稿箱/)
    assert.equal(s.creates,1)
    assert.equal(s.reads,0)
    assert.equal(s.puts,2)
  })
for(const stall of ['writer','home'])test('Volcengine releases both tabs on a suspended '+stall+' account check',{timeout:1600},async t=>{
  const s=setup(t)
  s.sessions=[identity(0),identity(0),identity(0)]
  const execute=chrome.scripting.executeScript
  let stalled=0
  chrome.scripting.executeScript=async request=>{
    if(request.args[0]==='/api/fe/v1/user'&&request.target.tabId===(stall==='home'?18:17)){
      stalled++
      return new Promise(()=>{})
    }
    return execute(request)
  }
  await assert.rejects(s.run(),/稍后重试/)
  assert.equal(stalled,1)
  assert.equal(s.closed,stall==='home'?2:1)
  assert.equal(s.grants,0)
  assert.equal(s.creates,0)
})

test('Volcengine refreshes colliding aliases only once and preserves both original uploads',async t=>{
  const s=setup(t)
  let reads=0
  s.links=key=>{
    reads++
    return {main_url:'https://p3-volc-community-sign.byteimg.com/shared.png?signature='+key}
  }
  await assert.rejects(s.run(),/图片链接重复/)
  assert.equal(reads,4)
  assert.equal(s.creates,0)
  s.links=null
  assert.equal((await s.run()).url,url)
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
})

test('Volcengine does not accept partial HTTP profiles or create receipts',async t=>{
  const s=setup(t)
  const profile={err_no:0,data:{user_id:'42'}}
  for(const init of [{status:206},{headers:{'Content-Range':'bytes 0-39/90'}}]){
    s.sessions=[Response.json(profile,init)]
    await assert.rejects(s.run(),/不完整/)
    assert.equal(s.grants,0)
  }
  const fetch=globalThis.fetch
  globalThis.fetch=async(path,init)=>path==='/proxy_tech_api/v1/draft/publish'?
    Response.json({err_no:0,data:{article_info:{draft_id:id}}},{status:206}):fetch(path,init)
  try{await assert.rejects(s.run(),/未确认保存/)}
  finally{globalThis.fetch=fetch}
  assert.equal(s.reads,0)
  assert.equal(s.creates,0)
})

test('Volcengine waits for both tabs to agree after three initial guest samples',async t=>{
  const s=setup(t)
  s.sessions=[identity('0'),identity(0),identity(0),identity('42')]
  s.home=[identity('42')]
  assert.deepEqual(await s.run(),{url})
  assert.equal(s.checks,5)
  assert.equal(s.dashboardChecks,1)
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
})

for(const condition of ['no dashboard','guest','stale writer','other author'])test('Volcengine handoff with '+condition+' never touches images or drafts',async t=>{
  const s=setup(t)
  s.sessions=[identity(0),identity(0),identity(0),identity(condition==='stale writer'?'0':'43')]
  s.home=[condition==='no dashboard'?new Response(null,{status:503}):identity(condition==='guest'?0:'42')]
  const reason={'no dashboard':/稍后重试/,guest:/请登录火山引擎/,'stale writer':/尚未同步/,'other author':/账号已切换/}
  await assert.rejects(s.run(),reason[condition])
  assert.equal(s.dashboardChecks,1)
  assert.equal(s.puts,0)
  assert.equal(s.grants,0)
  assert.equal(s.creates,0)
})

test('Volcengine rejects stale profile data if the same reply asks for verification',async t=>{
  const s=setup(t)
  s.sessions=[Response.json({err_no:0,message:'需要安全验证',data:{user_id:'42'}})]
  await assert.rejects(s.run(),/403|拒绝/)
  assert.equal(s.checks,1)
  assert.equal(s.grants,0)
  assert.equal(s.creates,0)
})

test('Volcengine does not submit user data when login has explicitly expired',async t=>{
  const s=setup(t)
  s.sessions=Array.from({length:3},()=>Response.json({err_no:0,err_msg:'登录已过期，请重新登录',data:{user_id:'42'}}))
  await assert.rejects(s.run(),/请登录火山引擎/)
  assert.equal(s.checks,3)
  assert.equal(s.dashboardChecks,undefined)
  assert.equal(s.grants,0)
  assert.equal(s.creates,0)
})

test('Volcengine does not turn missing identity into a login loop or retry the pre-save guard',async t=>{
  const s=setup(t)
  const session=user_id=>Response.json({err_no:0,data:{user_id}})
  s.sessions=[session(),session(),session()]
  await assert.rejects(s.run(),/未返回有效账号/)
  assert.equal(s.grants,0)
  s.sessions=[session('42'),session('0'),session('42')]
  await assert.rejects(s.run(),/请登录火山引擎/)
  assert.equal(s.sessions.length,1)
  assert.equal(s.creates,0)
})

test('Volcengine identifies a delayed official sign-in redirect after a 500 without creating a draft',async t=>{
  const s=setup(t)
  s.unavailable=3
  chrome.tabs.get=async()=>s.checks===3
    ?{url:editor,pendingUrl:'https://signin.volcengine.com/auth/login?redirect=editor'}
    :{url:editor,status:'complete'}
  await assert.rejects(s.run(),/请登录火山引擎/)
  assert.equal(s.creates,0)
  assert.equal(s.grants,0)
})

test('Volcengine retries transient account codes but never replays an uncertain JSON save',async t=>{
  const s=setup(t)
  s.unavailable=3
  await assert.rejects(s.run(),/检查登录状态暂时不可用.*500/)
  assert.equal(s.checks,3)
  assert.equal(s.dashboardChecks,1)
  assert.equal(s.puts,0)
  s.unavailable=5
  s.saveGateway=true
  await assert.rejects(s.run(),/核对平台草稿箱/)
  assert.equal(s.checks,7)
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
  await assert.rejects(s.run(),/核对平台草稿箱/)
  assert.equal(s.creates,1)
})

test('Volcengine confirms the same user twice from a fresh community session after editor 500s',async t=>{
  const s=setup(t)
  s.unavailable=6
  s.home=[0,'0'].map(err_no=>Response.json({err_no,data:{user_id:'42'}}))
  assert.deepEqual(await s.run(),{url})
  assert.equal(s.checks,6)
  assert.equal(s.dashboardChecks,2)
  assert.equal(s.creates,1)
  assert.equal(s.closed,3)
  assert.equal(s.puts,2)
})

test('Volcengine never accepts an ambiguous or switched account after a gateway error',async t=>{
  const s=setup(t)
  s.unavailable=Infinity
  const user=user_id=>Response.json({err_no:0,data:{user_id}})
  s.home=[user(0),Response.json({code:500,err_no:0,data:{user_id:'42'}}),user('42'),user('43')]
  await assert.rejects(s.run(),/检查登录状态暂时不可用.*500/)
  await assert.rejects(s.run(),/检查登录状态暂时不可用.*500/)
  assert.equal(s.puts,0)
  await assert.rejects(s.run(),/账号已切换/)
  assert.equal(s.creates,0)
  assert.equal(s.puts,2)
})

test('Volcengine respects explicit backoff and the dashboard cannot write drafts',async t=>{
  const s=setup(t)
  s.sessions=[new Response(null,{status:503,headers:{'Retry-After':'30'}})]
  await assert.rejects(s.run(),/HTTP 503/)
  assert.equal(s.checks,1)
  assert.equal(s.dashboardChecks,undefined)
  globalThis.location=new URL(site+'/')
  assert.deepEqual(await communityRequest('/proxy_tech_api/v1/draft/publish',{}),{wrongPage:true})
  assert.deepEqual(await communityRequest('/api/fe/v1/user',{}),{wrongPage:true})
  assert.equal(s.creates,0)
})

for(const changed of [false,true])test('Volcengine replaces a suspended writer before upload and '+(changed?'rejects the new account':'keeps the same account'),async t=>{
  const s=setup(t)
  s.sessions=[identity(0),identity(0),identity(0)]
  s.home=[identity('42')]
  s.user=changed?'43':'42'
  let writers=0,lost=0
  const create=chrome.tabs.create
  chrome.tabs.create=async options=>{
    if(options.url===editor)writers++
    return create(options)
  }
  const execute=chrome.scripting.executeScript
  chrome.scripting.executeScript=async request=>{
    if(s.dashboardChecks&&writers===1&&request.args[0]==='/api/fe/v1/user'&&request.target.tabId===17){
      lost++
      return new Promise(()=>{})
    }
    return execute(request)
  }
  if(changed)await assert.rejects(s.run(),/账号已切换/)
  else assert.deepEqual(await s.run(),{url})
  assert.equal(lost,1)
  assert.equal(writers,2)
  assert.equal(s.closed,3)
  assert.equal(s.dashboardChecks,1)
  assert.equal(s.puts,changed?0:2)
  assert.equal(s.creates,changed?0:1)
})

test('Volcengine never reopens a third writer when the replacement is also suspended',async t=>{
  const s=setup(t)
  s.sessions=[identity(0),identity(0),identity(0)]
  s.home=[identity('42')]
  const execute=chrome.scripting.executeScript
  chrome.scripting.executeScript=async request=>{
    if(s.dashboardChecks&&request.args[0]==='/api/fe/v1/user'&&request.target.tabId===17)return new Promise(()=>{})
    return execute(request)
  }
  await assert.rejects(s.run(),/账号页面未响应/)
  assert.equal(s.closed,3)
  assert.equal(s.dashboardChecks,1)
  assert.equal(s.puts,0)
  assert.equal(s.creates,0)
})

test('Volcengine compares the raw numeric owner across upload and save even above the JS safe range',async t=>{
  const s=setup(t)
  s.sessions=['7400219387058210401','7400219387058210402'].map(n=>new Response('{"err_no":0,"data":{"user_id":'+n+'}}'))
  await assert.rejects(s.run(),/账号已切换/)
  assert.equal(s.puts,2)
  assert.equal(s.creates,0)
})

test('Volcengine never accepts a user ID embedded in an error or a rounded numeric ID',async t=>{
  const s=setup(t)
  const data={user_id:'42'}
  s.sessions=[Response.json({err_no:0,code:403,data}),Response.json({err_no:0,success:false,data}),
    ...Array.from({length:3},()=>Response.json({err_no:0,data:{user_id:1e19}}))]
  await assert.rejects(s.run(),/暂时拒绝/)
  await assert.rejects(s.run(),/未返回有效账号/)
  await assert.rejects(s.run(),/未返回有效账号/)
  assert.equal(s.grants,0)
  assert.equal(s.creates,0)
  assert.equal(s.dashboardChecks,undefined)
})

test('Volcengine refuses to verify or resend a known task from another account',async t=>{
  const s=setup(t)
  await assert.rejects(s.run({verifyOnly:true}),/草稿/)
  assert.deepEqual(s.storage,{})
  await s.run()
  s.user='43'
  await assert.rejects(s.run({verifyOnly:true}),/账号已切换/)
  await assert.rejects(s.run({confirmedNoDraft:true}),/账号已切换/)
  s.user='42'
  assert.deepEqual(await s.run(),{url})
  assert.equal(s.creates,1)
  assert.equal(s.puts,2)
})

test('Volcengine preserves first image, math, heading levels and code through platform rewrites',async t=>{
  const s=setup(t)
  assert.deepEqual(await s.run(),{url})
  assert.equal(s.puts,2)
  assert.equal(s.saved.content,article.markdown.replace(marker(0),cdn+'1~tplv-image.image?sign=old').replace(marker(1),cdn+'2~tplv-image.image?sign=old'))
  assert.equal(s.creates,1)
  assert.equal(s.closed,1)
  assert.equal(s.reads,1)
  assert.doesNotMatch(JSON.stringify(s.storage),/secret|sign=|data:image|temporary/)
})

test('Volcengine complex distribution keeps 28 headings and 11 pictures plus cover in a single saved draft',async t=>{
  const s=setup(t)
  const images=Array.from({length:11},(_,i)=>({marker:marker(i),source:'data:image/png;base64,'+btoa('chart'+i)}))
  const pic=i=>'![路段 '+i+']('+marker(i)+')'
  const markdown=[pic(0),'# 交通','## 观测','### 数据','|路段|客流|\n|---|---|\n|公园|24|','#### 统计','##### 复核','###### 边界',
    '记第 $i$ 组为 $x_i$。','$$\n\\bar{x}=\\frac{1}{n}\\sum_i x_i\n$$',
    '~~~python\ndef mean(xs):\n    return sum(xs) / len(xs)\n~~~',
    ...Array.from({length:10},(_,i)=>['## 路段 '+(i+1),pic(i+1),'### 复核记录','第 '+(i+1)+' 组']).flat(),
    '## 复查',pic(1),'###### 末段核对','全文结束'].join('\n\n')
  const entry=editor+'/?from=creator'
  chrome.tabs.get=async()=>({url:entry,status:'loading'})
  globalThis.location=new URL(entry)
  assert.deepEqual(await s.run({images,markdown}),{url})
  assert.deepEqual(await s.run({images,markdown,verifyOnly:true}),{url})
  assert.equal(s.creates,1)
  assert.equal(s.reads,2)
  assert.equal(s.puts,11)
  assert.equal(s.saved.content.match(/^#{1,6} /gm).length,28)
  assert.equal(s.saved.content.match(/!\[/g).length,12)
  assert.equal(s.saved.content,images.reduce((body,img,i)=>body.replaceAll(img.marker,cdn+(i+1)+'~tplv-image.image?sign=old'),markdown))
})

test('Volcengine never targets another editor or a lookalike origin',async t=>{
  const s=setup(t)
  chrome.tabs.get=async()=>({url:editor+'/999',status:'complete'})
  await assert.rejects(s.run(),/写作页未就绪/)
  chrome.tabs.get=async()=>({url:'https://developer.volcengine.com.invalid/articles/draft',status:'complete'})
  await assert.rejects(s.run(),/登录火山引擎/)
  assert.equal(s.grants,0)
  assert.equal(s.creates,0)
})

for(const repeat of ['once','always'])test('Volcengine refuses a repeated object grant before sending new bytes: '+repeat,async t=>{
  const s=setup(t)
  s.repeat=repeat
  if(repeat==='once'){
    assert.equal((await s.run()).url,url)
    assert.equal(s.grants,3)
    assert.match(s.saved.content,/tlddhu82om\/1~.*tlddhu82om\/3~/s)
  }else{
    await assert.rejects(s.run(),/第 2\/2 张图片.*重复/)
    assert.equal(s.grants,4)
    assert.equal(s.puts,1)
    assert.equal(s.creates,0)
    s.repeat=null
    assert.equal((await s.run()).url,url)
    assert.match(s.saved.content,/tlddhu82om\/1~.*tlddhu82om\/5~/s)
  }
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
})

test('Volcengine rebuilds conflicting entries in an old upload cache and preserves distinct files',async t=>{
  const s=setup(t)
  const key='volcengine-draft:42:test'
  const uploaded={}
  const third={marker:marker(2),source:'data:image/png;base64,'+btoa('third')}
  const images=[...article.images,third]
  for(const [i,image] of images.entries()){
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(image.source))
    uploaded[Buffer.from(hash).toString('hex')]='tos-cn-i-tlddhu82om/'+(i<2?'old':'retained')
  }
  s.storage[key]={uploaded,startedAt:Date.now()}
  const markdown=article.markdown+'\n![]('+marker(2)+')'
  assert.equal((await s.run({images,markdown})).url,url)
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
  assert.match(s.saved.content,/tlddhu82om\/1~.*tlddhu82om\/2~.*tlddhu82om\/retained~/s)
})

test('Volcengine resumes committed media only, never uploads to an unknown host',async t=>{
  const s=setup(t)
  s.block=true
  await assert.rejects(s.run(),/第 2\/2 张图片.*无可用上传节点/)
  assert.equal(s.puts,1)
  assert.equal(s.creates,0)
  s.block=false
  assert.equal((await s.run()).url,url)
  assert.equal(s.puts,2)
})

test('Volcengine verifies by stored ID without creating a second draft after a read failure',async t=>{
  const s=setup(t)
  s.wrong=true
  await assert.rejects(s.run(),/未确认保存.*不匹配/)
  s.wrong=false
  assert.equal((await s.run({verifyOnly:true})).url,url)
  assert.equal(s.creates,1)
  assert.equal(s.puts,2)
})

test('Volcengine does not retry a lost save or treat login failure as success',async t=>{
  const s=setup(t)
  s.loggedOut=true
  await assert.rejects(s.run(),/请登录火山引擎/)
  assert.equal(s.grants,0)
  s.loggedOut=false
  s.lost=true
  await assert.rejects(s.run(),/核对平台草稿箱/)
  await assert.rejects(s.run(),/核对平台草稿箱/)
  assert.equal(s.creates,1)
  s.lost=false
  await s.run({confirmedNoDraft:true})
  assert.equal(s.puts,2)
  assert.equal(s.creates,2)
})

test('Volcengine rejects reordered and missing images and ignores only platform formatting',()=>{
  const a='![封面]('+cdn+'aa?x=1)\n![图]('+cdn+'bb)'
  const b=a.replace('封面','picture.image').replace('p3-','p6-').replace('?x=1','?x=2')
  assert.equal(volcengineBody(a),volcengineBody(b))
  assert.notEqual(volcengineBody(a),volcengineBody(b.split('\n').reverse().join('\n')))
  assert.notEqual(volcengineBody(a),volcengineBody(b.split('\n')[0]))
  assert.notEqual(volcengineBody(a),volcengineBody(b.replace('aa','cc')))
})

test('Only an explicit open action navigates to the exact Volcengine draft',async t=>{
  const s=setup(t)
  await assert.rejects(s.run({title:'字'.repeat(51)}),/50 个字符/)
  await assert.rejects(s.run({markdown:'字'.repeat(100001)}),/100000/)
  await assert.rejects(openLinkedDraft('volcengine',editor,3),/编辑地址/)
  await assert.rejects(openLinkedDraft('volcengine',url.replace('.com/','.com.invalid/'),3),/编辑地址/)
  let opened
  chrome.tabs.create=async tab=>{opened=tab}
  await openLinkedDraft('volcengine',url,3)
  assert.deepEqual(opened,{url,windowId:3,active:true})
})

test('Volcengine waits for a committed image and selects a matching, usable fallback URL',async t=>{
  const s=setup(t)
  let requests=0
  s.links=key=>{
    if(key==='1'&&++requests<3)return {}
    return {main_url:cdn+key+'-other',backup_url:['https://',cdn+key+'?x-expires=1',cdn+key+'?sign=old']}
  }
  assert.equal((await s.run()).url,url)
  assert.equal(requests,3)
  assert.equal(s.creates,1)
  assert.equal(s.puts,2)
  assert.ok(s.saved.content.includes(cdn+'1?sign=old'))
  assert.doesNotMatch(s.saved.content,/other|expires=1\b/)
})

test('Volcengine renews the first image only once for duplicate positions after a slow upload',async t=>{
  const s=setup(t)
  let now=1800000000000
  t.mock.method(Date,'now',()=>now)
  const calls=[]
  s.links=key=>{
    calls.push(key)
    if(key==='2')now+=60000
    return {main_url:cdn+key+'~preview?x-expires='+(now/1000+90)}
  }
  const images=[...article.images,{...article.images[0],marker:marker(2)}]
  assert.equal((await s.run({markdown:article.markdown+'\n![]('+marker(2)+')',images})).url,url)
  assert.deepEqual(calls,['1','2','1'])
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
  assert.equal(s.saved.content.match(/x-expires=1800000150/g)?.length,3)
})

test('Volcengine never submits a stale image and retries with the confirmed object instead of uploading twice',async t=>{
  const s=setup(t)
  let reads=0
  s.links=key=>{
    if(key==='2'){reads++;return {main_url:cdn+key+'?Expires=9999999999&x-ORIG-expires=0'}}
  }
  await assert.rejects(s.run(),/第 2\/2 张图片.*可用/)
  assert.equal(s.creates,0)
  assert.equal(reads,3)
  assert.equal(s.puts,2)
  assert.doesNotMatch(JSON.stringify(s.storage),/https|signature|Expires|base64/)
  s.links=undefined
  assert.equal((await s.run()).url,url)
  assert.equal(s.puts,2)
  assert.equal(s.creates,1)
})

const origin='http://127.0.0.1:5176'
const jobKey='delivery:'+origin+':volcengine:test'
const draftKey='volcengine-draft:42:test'
async function runJob(options={},send=volcengineDraft){
  const message={...article,...options}
  await startDelivery(message,origin,send,{waitForResult:true})
  return (await deliveryStatus(message,origin)).result
}

test('Volcengine records a job ID before the first read and reuses it when the adapter cannot persist its receipt',async t=>{
  const s=setup(t)
  t.mock.method(chrome.storage.local,'set',async data=>{
    if(data[draftKey]?.id)throw Error('quota')
    if(data[jobKey]?.receiptId&&s.reads===0)s.early=data[jobKey].receiptId
    Object.assign(s.storage,structuredClone(data))
  })
  s.wrong=true
  const first=await runJob()
  assert.equal(s.early,id)
  assert.equal(first.hasDraftId,true)
  assert.match(first.error,/不匹配/)
  assert.equal(s.storage[draftKey].pending,true)
  assert.doesNotMatch(JSON.stringify(s.storage),/secret|https:|data:image|temporary|小节/)
  s.wrong=false
  const again=await runJob({confirmedNoDraft:true,receiptId:'123'},(message,report,checkpoint)=>{
    assert.equal(message.verifyOnly,true)
    assert.equal(message.receiptId,id)
    return volcengineDraft(message,report,checkpoint)
  })
  assert.deepEqual(again,{url})
  assert.equal(s.creates,1)
  assert.equal(s.puts,2)
})

test('Volcengine restores a hidden ID from a legacy adapter receipt but cannot adopt a caller ID',async t=>{
  const s=setup(t)
  await s.run()
  s.wrong=true
  assert.equal((await runJob({verifyOnly:true,receiptId:'123'})).hasDraftId,true)
  assert.equal(s.storage[jobKey].receiptId,id)
  s.wrong=false
  assert.deepEqual(await runJob({verifyOnly:true,requireDraftId:true}),{url})
  assert.equal(s.creates,1)
})

test('Volcengine refuses conflicting persisted IDs, or a missing body proof, before a platform read or write',async t=>{
  const s=setup(t)
  await s.run()
  const before=s.reads
  s.storage[jobKey]={receiptId:'123',needsCheck:true,result:{error:'未确认保存'}}
  assert.match((await runJob({verifyOnly:true})).error,/编号.*不一致/)
  s.storage[jobKey].receiptId=id
  delete s.storage[draftKey]
  assert.match((await runJob({confirmedNoDraft:true})).error,/未确认保存/)
  assert.equal(s.creates,1)
  assert.equal(s.reads,before)
})

test('A previously lost Volcengine save with no ID cannot be resolved by supplying an ID from the editor',async t=>{
  const s=setup(t)
  s.lost=true
  assert.match((await runJob()).error,/未确认保存/)
  const checked=await runJob({verifyOnly:true,receiptId:id})
  assert.match(checked.error,/未确认保存/)
  assert.equal(checked.hasDraftId,undefined)
  assert.equal(s.reads,0)
  assert.equal(s.creates,1)
})

test('Volcengine encodes Markdown image punctuation after resolving a link and survives a signed URL refresh',async t=>{
  const s=setup(t)
  s.links=key=>({main_url:cdn+key+'~tplv-image.image?sizes=1|2&copy;=3&sign=old'})
  assert.deepEqual(await s.run(),{url})
  assert.equal(s.saved.content.split('sizes=1%7C2&amp;copy;=3&sign=old').length,3)
  assert.equal(s.creates,1)
  assert.deepEqual(await s.run({verifyOnly:true}),{url})
  assert.equal(s.creates,1)
})
