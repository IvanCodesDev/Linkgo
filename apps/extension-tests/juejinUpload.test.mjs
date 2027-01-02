import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import test from 'node:test'
import {distributeJuejin} from '../extension/juejinUpload.js'
import {createJuejinDraft,fillJuejinEditor,readJuejinEditor,juejinMath} from '../extension/juejinDraft.js'

const constraints=[
  'q_{\\min}\\le q_t+\\Delta q_t\\le q_{\\max},\\qquad',
  '|\\Delta q_{t,j}|\\le\\dot q_{j,\\max}\\Delta t,\\qquad',
  'd_{ab}(q_t)+\\nabla d_{ab}(q_t)^\\top\\Delta q_t\\ge d_{\\mathrm{safe}}'
].join('\n')

test('Juejin keeps both ends of multiline TeX and all following Markdown outside the formula',()=>{
  const lead='## 四、约束逆运动学与运动学验收\n\n$$a+b$$\n\n'
  const rest='\n\n$e_k$ 是目标误差。\n\n### 资料与开发入口\n\n![示意图](a.png)\n\n[参考](https://example.org)'
  const source=lead+'$$'+constraints+'$$'+rest
  const fixed=lead+'$$\n'+constraints+'\n$$'+rest
  assert.equal(juejinMath(source),fixed)
  assert.equal(juejinMath(fixed),fixed)
  assert.equal(juejinMath(fixed,true),source)
  assert.equal(juejinMath(lead+'$$\n'+constraints+'$$'+rest),fixed)
  assert.equal(juejinMath(lead+'$$'+constraints+'\n$$'+rest),fixed)
  const example='$$a\nb$$'
  for(const code of ['\x60\x60\x60tex\n'+example+'\n\x60\x60\x60','~~~~\n'+example+'\n~~~~','<pre>\n'+example+'\n</pre>',
    '    $$a\n    b$$','$$a\n## 未闭合\nb$$','正文 $x$ 与 $$a$$','$$a$$ 与 $$b$$']){
    assert.equal(juejinMath(code),code)
  }
})

function setup(t){
  const writes=[],puts=[],storage={},commits=[],progress=[]
  const batch={writes,puts,commits,storage,progress,grants:0,tokens:0}
  const ok=(data,stage)=>Response.json({err_no:0,data,...batch.responses?.[stage]?.shift()})
  const timeout=()=>{throw new DOMException('signal timed out','TimeoutError')}
  // Shorten waits without moving the metadata deadline ahead of fulfilled
  // Chrome API promises. Preserve normal timer cancellation as well.
  const timer=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',cb=>timer(cb,0))
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const u=new URL(url)
    if(u.pathname.endsWith('/article_draft/create')){
      writes.push(JSON.parse(init.body))
      if(batch.forbidden)return new Response('',{status:403})
      if(batch.rejected)return Response.json({err_no:403,err_msg:'拒绝保存'})
      if(batch.dropReply)timeout()
      return ok({id:'123456'},'save')
    }
    if(u.protocol==='data:'&&batch.original)return batch.original()
    if(u.protocol==='data:')return new Response('image',{headers:{'Content-Type':'image/png'}})
    if(u.pathname.endsWith('/user/get')){
      batch.profiles=(batch.profiles||0)+1
      return ok({user_id:batch.user??(batch.switchUser&&batch.commits.length?'456':'123')},'profile')
    }
    if(u.pathname.endsWith('/gen_token')){
      batch.tokens++
      return ok({token:{AccessKeyId:'test',SecretAccessKey:'test',SessionToken:'test'}},'token')
    }
    if(u.searchParams.get('Action')==='ApplyImageUpload'){
      batch.grants++
      if(batch.grantReply)return batch.grantReply()
      if(batch.failGrant?.(batch.grants))return Response.json({ResponseMetadata:{Error:{Code:'NoGrant'}}})
      return Response.json({Result:{UploadAddress:{
        StoreInfos:[{StoreUri:batch.uri??'tos-cn-i-73owjymdk6/'+(batch.allocate?.(batch.grants)??batch.grants),Auth:'test'}],
        SessionKey:'test',UploadHosts:batch.hosts?.(batch.grants)??['a.bytedtos.com','b.bytedtos.com']
      }}})
    }
    if(init.method==='PUT'){
      assert.equal(init.redirect,'error')
      assert.equal(init.credentials,'omit')
      puts.push(u.host+u.pathname)
      if(batch.stall?.(batch.grants,puts.length))timeout()
      if(batch.putReply)return batch.putReply()
      return new Response()
    }
    if(u.searchParams.get('Action')==='CommitImageUpload'){
      const Uri='tos-cn-i-73owjymdk6/'+batch.grants
      commits.push(Uri)
      if(batch.commitReply)return batch.commitReply(Uri)
      return Response.json({Result:{Results:[{Uri,UriStatus:2000}]}})
    }
    if(u.pathname.endsWith('/get_img_url')){
      const uri=u.searchParams.get('uri')
      return ok(batch.links?.(uri)??{main_url:'https://p0-xt.juejin.cn/'+uri},'link')
    }
    assert.fail('Unexpected request')
  })
  const pages=[]
  globalThis.chrome={
    storage:{local:{get:async()=>storage,set:async data=>Object.assign(storage,structuredClone(data))}},
    tabs:{
      async create(tab){pages.push(tab);return {id:pages.length}},
      async get(id){return {...pages[id-1],status:'complete'}},
      async query(){return batch.openTabs||[]},
      async remove(){}
    },
    scripting:{async executeScript({target,func,args}){
      const page=pages[target.tabId-1]
      if(func.name==='watchExcerpt'){
        batch.excerptChecks??=[]
        batch.excerptChecks.push(args)
        return [{result:batch.excerptResult}]
      }
      if(func===fillJuejinEditor){
        assert.equal(page.active,false)
        assert.equal(page.url,'https://juejin.cn/editor/drafts/new?v=2')
        if(batch.busy)return [{result:{blocked:true}}]
        batch.fills=(batch.fills||0)+1
        batch.nativeExcerpt=args[2]
        batch.documents=new Map([['1212',args[1]]])
        page.url='https://juejin.cn/editor/drafts/1212?v=2'
        return [{result:{filled:true}}]
      }
      if(page?.url.includes('/creator/'))return [{result:batch.cards||[]}]
      const doc=batch.documents?.get(page&&new URL(page.url).pathname.split('/').pop())
      if(doc)return [{result:doc}]
      if(batch.edited?.has(target.tabId))return [{result:batch.edited.get(target.tabId)}]
      return [{result:writes[0].mark_content}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  batch.run=(n,prefix='img',verifyOnly=false)=>{
    const images=Array.from({length:n},(_,i)=>({marker:prefix+i+'x',source:'data:image/png;base64,'+btoa(String(i))}))
    return distributeJuejin({taskId:'test',title:'测试',images,verifyOnly,cover:images[0].marker,
      markdown:images.map(img=>'![]('+img.marker+')').join('\n')},(_,text)=>progress.push(text))
  }
  return batch
}

test('Juejin checks native covers and only expands actual Markdown picture slots',async t=>{
  const batch=setup(t)
  const images=['pic','picture'].map((marker,i)=>({marker,source:'data:image/png;base64,'+btoa(String(i))}))
  const intro='pic [参考](picture)\n\n'
  const post={taskId:'positions',title:'封面',images,cover:'pic',html:'<img src="picture">',markdown:intro+'![pic](picture)'}
  const send=patch=>distributeJuejin({...post,...patch},()=>{})
  await assert.rejects(send({cover:'missing'}),/封面/)
  await assert.rejects(send({cover:''}),/图片位置/)
  await assert.rejects(send({html:'<img src="pic">'}),/顺序/)
  assert.equal(batch.grants,0)
  assert.equal(batch.writes.length,0)
  await send({})
  assert.equal(batch.writes.length,1)
  assert.match(batch.writes[0].cover_image,/73owjymdk6\/1$/)
  assert.ok(batch.writes[0].mark_content.startsWith(intro+'![pic](https://'))
  assert.match(batch.writes[0].mark_content,/73owjymdk6\/2\)$/)
})

test('Juejin checks a visible summary in the verified editor without resubmitting a changed digest',async t=>{
  const batch=setup(t)
  const input={taskId:'brief',title:'简介比对',excerpt:'文字摘要',markdown:'仅正文',images:[]}
  const url='https://juejin.cn/editor/drafts/123456'
  let different=0
  const send=verifyOnly=>distributeJuejin({...input,verifyOnly},()=>{},undefined,undefined,()=>different++)
  batch.excerptResult={matches:false}
  assert.equal(await send(false),url)
  assert.equal(different,1)
  assert.deepEqual(batch.excerptChecks,[[url,input.title,input.excerpt,'verify']])
  batch.excerptResult={matches:true}
  assert.equal(await send(true),url)
  assert.equal(different,1)
  assert.equal(batch.writes.length,1)
})

for(const [stage,issue] of [['profile',{errorCode:429,statusCode:503,message:'请先登录'}],
  ['token',{errorMsg:'请完成人机验证'}],['link',{errors:['private']}],['link',{success:'false'}],
  ['token',{errno:9}],['profile',{errorCode:'INVALID_RESPONSE'}],['profile',{errors:true}]]){
  test('Juejin ignores stale '+stage+' results with '+JSON.stringify(issue),async t=>{
    const batch=setup(t)
    batch.responses={[stage]:[issue]}
    await assert.rejects(batch.run(1),error=>/暂不可用|未收到有效回执/.test(error.message)&&!/private|请登录/.test(error.message))
    assert.equal(batch.profiles,1)
    assert.equal(batch.grants,Number(stage==='link'))
    assert.equal(batch.puts.length,Number(stage==='link'))
    assert.equal(batch.writes.length,0)
    assert.equal(await batch.run(1),'https://juejin.cn/editor/drafts/123456')
    assert.equal(batch.puts.length,1)
    assert.equal(batch.writes.length,1)
  })
}

test('Juejin respects a cooldown before interpreting a profile HTTP 401 as sign-out',async t=>{
  const batch=setup(t)
  const original=globalThis.fetch
  let reads=0
  globalThis.fetch=(url,init)=>{
    if(!String(url).endsWith('/user/get'))return original(url,init)
    return new Response(null,{status:401,headers:++reads===1?{'Retry-After':'15'}:{}})
  }
  await assert.rejects(batch.run(1),/HTTP 401|稍后重试/)
  await assert.rejects(batch.run(1),/请登录掘金/)
  assert.equal(reads,2)
  assert.equal(batch.puts.length,0)
})

test('Juejin stops on temporary errors after a bounded number of GETs, including the last account check',async t=>{
  const batch=setup(t)
  const fault={statusCode:503,message:'请重新登录'}
  batch.responses={profile:[{},fault,fault,fault]}
  await assert.rejects(batch.run(1),/返回码 503/)
  assert.equal(batch.profiles,4)
  assert.equal(batch.puts.length,1)
  assert.equal(batch.writes.length,0)
  batch.responses={profile:[fault,{status_code:'502'}],link:[{code:504}]}
  assert.equal(await batch.run(1),'https://juejin.cn/editor/drafts/123456')
  assert.equal(batch.profiles,8)
  assert.equal(batch.puts.length,1)
  assert.equal(batch.writes.length,1)
})

test('Juejin distinguishes explicit sign-out from a missing profile and accepts clean status fields',async t=>{
  const batch=setup(t)
  batch.responses={profile:[{data:{}},{status_code:401},{errmsg:'会话已失效'},{data:{user_id:'0'}}]}
  await assert.rejects(batch.run(1),/未能确认掘金账号/)
  for(let i=0;i<3;i++)await assert.rejects(batch.run(1),/登录掘金/)
  assert.equal(batch.puts.length,0)
  batch.responses={profile:[{err_no:'0',errors:[],statusCode:'200',errorCode:0,errno:'0',success:true}],
    token:[{errors:{}}],link:[{code:200}],save:[{status_code:200}]}
  assert.equal(await batch.run(1),'https://juejin.cn/editor/drafts/123456')
})

for(const issue of [{statusCode:502},{errorCode:429},{errors:{reason:'private'}},{err_msg:'登录已过期'}])
  test('Juejin saves no untrusted ID and rechecks by content after '+JSON.stringify(issue),async t=>{
    const batch=setup(t)
    batch.responses={save:[issue]}
    await assert.rejects(batch.run(1),/核对草稿箱/)
    const stored=batch.storage['juejin-draft:123:test']
    assert.ok(stored.expected)
    assert.equal(stored.id,undefined)
    batch.cards=['98765']
    batch.documents=new Map([['98765',batch.writes[0].mark_content]])
    assert.equal(await batch.run(1,'img',true),'https://juejin.cn/editor/drafts/98765')
    assert.equal(batch.writes.length,1)
    assert.equal(batch.puts.length,1)
  })

test('Juejin resolves one object once for duplicate image bytes, including the cover',async t=>{
  const batch=setup(t)
  let reads=0
  batch.links=()=>{reads++}
  const images=['imageA','imageB'].map(marker=>({marker,source:'data:image/png;base64,AQ=='}))
  await distributeJuejin({taskId:'copies',title:'复用',excerpt:'原文简介',markdown:'![甲](imageA)\n\n![乙](imageB)',cover:'imageB',images},()=>{})
  assert.equal(batch.puts.length,1)
  assert.equal(reads,1)
  assert.equal(batch.writes[0].brief_content,'原文简介')
  const src=batch.writes[0].cover_image
  assert.equal(batch.writes[0].mark_content,'![甲]('+src+')\n\n![乙]('+src+')')
})

test('Juejin reissues a duplicate allocation before PUT and keeps the original cover and picture order',async t=>{
  const batch=setup(t)
  batch.allocate=n=>n===2?1:n
  await batch.run(3)
  assert.deepEqual(batch.puts.map(p=>p.split('/').pop()),['1','3','4'])
  assert.equal(batch.writes.length,1)
  assert.deepEqual([...batch.writes[0].mark_content.matchAll(/73owjymdk6\/(\d+)/g)].map(m=>m[1]),['1','3','4'])
  assert.match(batch.writes[0].cover_image,/73owjymdk6\/1$/)
})

test('Juejin refuses continuously repeated grants and resumes at just the missing image',async t=>{
  const batch=setup(t)
  batch.allocate=()=>1
  await assert.rejects(batch.run(2),/第 2\/2 张图片.*图片存储位置重复/)
  assert.equal(batch.puts.length,1)
  assert.equal(batch.writes.length,0)
  batch.allocate=undefined
  await batch.run(2,'retry')
  assert.equal(batch.puts.length,2)
  assert.equal(batch.writes.length,1)
  assert.match(batch.writes[0].cover_image,/73owjymdk6\/1$/)
})

test('Juejin quarantines conflicting old cache entries and reserves later valid objects while repairing',async t=>{
  const batch=setup(t)
  batch.switchUser=true
  await assert.rejects(batch.run(3),/账号已切换/)
  const {uploaded}=batch.storage['juejin-draft:123:test']
  const [a,b]=Object.keys(uploaded)
  uploaded[b]=uploaded[a]
  batch.switchUser=false
  batch.allocate=n=>n===4?3:n
  await batch.run(3,'retry')
  assert.deepEqual(batch.puts.map(p=>p.split('/').pop()),['1','2','3','5','6'])
  assert.equal(batch.writes.length,1)
  assert.deepEqual([...batch.writes[0].mark_content.matchAll(/73owjymdk6\/(\d+)/g)].map(m=>m[1]),['5','6','3'])
})

test('Juejin re-resolves both colliding aliases and a pending placeholder without another upload',async t=>{
  const batch=setup(t)
  const root='https://p0-xt.juejin.cn/'
  const reads=new Map()
  batch.links=uri=>{
    reads.set(uri,(reads.get(uri)||0)+1)
    if(reads.get(uri)>1)return
    if(uri.endsWith('/1')||uri.endsWith('/2'))return {main_url:root+'alias.jpg?sign='+reads.size}
    if(uri.endsWith('/3'))return {main_url:root+'placeholder.png'}
  }
  await batch.run(4)
  assert.deepEqual([...reads.values()],[2,2,2,1])
  assert.equal(batch.puts.length,4)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.writes[0].cover_image,root+batch.commits[0])
  assert.equal(batch.writes[0].mark_content,batch.commits.map(uri=>'![]('+root+uri+')').join('\n'))
})

test('Juejin stops on a repeated link, then resumes from the committed images',async t=>{
  const batch=setup(t)
  batch.links=()=>({main_url:'https://p0-xt.juejin.cn/shared.webp'})
  await assert.rejects(batch.run(2),/图片链接重复/)
  assert.equal(batch.writes.length,0)
  batch.links=null
  await batch.run(2)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.puts.length,2)
})

test('Juejin waits for delayed URLs, chooses the matching backup and never re-uploads a committed object',async t=>{
  const batch=setup(t)
  const root='https://p0-xt.juejin.cn/'
  let delayed=0
  batch.links=uri=>{
    if(uri.endsWith('/4')&&++delayed<3)return {}
    if(uri.endsWith('/1'))return {main_url:'https://',backup_url:root+uri}
    if(uri.endsWith('/2'))return {main_url:root+'placeholder.png',backup_url:[root+uri]}
    if(uri.endsWith('/7'))return {main_url:root+uri+'wrong',backup_url:['http://example.com/a',root+uri]}
  }
  assert.equal(await batch.run(11),'https://juejin.cn/editor/drafts/123456')
  assert.equal(delayed,3)
  assert.equal(batch.puts.length,11)
  assert.equal(batch.commits.length,11)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.writes[0].cover_image,root+batch.commits[0])
  assert.equal(batch.writes[0].mark_content,batch.commits.map(uri=>'![]('+root+uri+')').join('\n'))
})

test('Juejin refreshes an early expiring object once for both occurrences and the cover',async t=>{
  const batch=setup(t)
  let now=1800000000000
  t.mock.method(Date,'now',()=>now)
  const root='https://p0-xt.juejin.cn/'
  let reads=0
  batch.links=uri=>{
    const expiring=root+uri+'?x-expires=1800099999&x-orig-expires=1800000090'
    if(uri.endsWith('/1')&&++reads===1)return {main_url:expiring}
    if(uri.endsWith('/2'))now+=90000
    return {main_url:expiring,backup_url:[root+uri+'?Expires=1',root+uri+'?x-expires=1800000700']}
  }
  const images=['assetA','assetB','assetC'].map((marker,i)=>({marker,source:'data:image/png;base64,'+btoa(String(i%2))}))
  await distributeJuejin({taskId:'expiry',title:'链接核对',cover:'assetC',images,markdown:images.map(i=>'![]('+i.marker+')').join('\n')},()=>{})
  assert.equal(batch.puts.length,2)
  assert.equal(batch.commits.length,2)
  assert.equal(reads,2)
  assert.equal(batch.writes.length,1)
  const urls=batch.commits.map(uri=>root+uri+'?x-expires=1800000700')
  assert.equal(batch.writes[0].cover_image,urls[0])
  assert.equal(batch.writes[0].mark_content,[urls[0],urls[1],urls[0]].map(url=>'![]('+url+')').join('\n'))
})

test('Juejin refuses stale signed links even when a duplicate parameter looks usable',async t=>{
  const batch=setup(t)
  batch.links=uri=>({main_url:'https://p0-xt.juejin.cn/'+uri+'?x-expires=9999999999&X-Expires=1'})
  await assert.rejects(batch.run(2),/第 1\/2 张图片.*未取得可用链接/)
  assert.equal(batch.writes.length,0)
  assert.equal(batch.commits.length,1)
  batch.links=undefined
  await batch.run(2,'retry')
  assert.equal(batch.puts.length,2)
  assert.equal(batch.writes.length,1)
})

test('Juejin stops on unusable links and a manual retry resumes from the committed image',async t=>{
  const batch=setup(t)
  let reads=0
  batch.links=uri=>{
    if(uri.endsWith('/2')){
      reads++
      return {main_url:'https://user@example.com/a',backup_url:'https://example.com/a)\n## 注入'}
    }
  }
  await assert.rejects(batch.run(11),/第 2\/11 张图片.*未取得可用链接/)
  assert.equal(reads,3)
  assert.equal(batch.writes.length,0)
  assert.equal(batch.puts.length,2)
  batch.links=undefined
  await batch.run(11,'new')
  assert.equal(batch.puts.length,11)
  assert.equal(batch.writes.length,1)
})

test('Juejin keeps adjacent numeric 64-bit accounts separate during the final identity check',async t=>{
  const batch=setup(t)
  const original=fetch
  let reads=0
  globalThis.fetch=(url,init)=>String(url).endsWith('/user/get')
    ?new Response('{"err_no":0,"data":{"user_id":771787343425272221'+(++reads)+'}}')
    :original(url,init)
  await assert.rejects(batch.run(1),/账号已切换/)
  assert.equal(batch.writes.length,0)
  assert.ok(batch.storage['juejin-draft:7717873434252722211:test'])
})

test('Juejin requires the same unambiguous account on both sides of image uploads',async t=>{
  const batch=setup(t)
  const original=fetch
  const success={err_no:0,data:{user_id:'123'}}
  for(const data of [{...success,err_no:null},{...success,err_no:false},{...success,success:false},
    {...success,data:{user_id:['123']}},{...success,data:{user_id:'123:other'}}]){
    globalThis.fetch=(url,init)=>String(url).endsWith('/user/get')?Response.json(data):original(url,init)
    await assert.rejects(batch.run(1),/账号|登录状态/)
  }
  assert.equal(batch.puts.length,0)
  assert.deepEqual(batch.storage,{})
  let reads=0
  globalThis.fetch=(url,init)=>String(url).endsWith('/user/get')
    ?Response.json(++reads===1?success:{...success,data:{user_id:['123']}})
    :original(url,init)
  await assert.rejects(batch.run(1),/账号|登录状态/)
  assert.equal(batch.puts.length,1)
  assert.equal(batch.writes.length,0)
})

test('Juejin checks a text-only draft before saving and pins retries to the starting account',async t=>{
  const batch=setup(t)
  const text={taskId:'text',title:'测试',markdown:'正文',images:[]}
  await assert.rejects(distributeJuejin(text,p=>{if(p===40)batch.user='456'}),/账号已切换/)
  await assert.rejects(distributeJuejin(text,()=>{}),/账号已切换/)
  assert.equal(batch.writes.length,0)
  batch.user='123'
  assert.equal(await distributeJuejin(text,()=>{}),'https://juejin.cn/editor/drafts/123456')
  assert.equal(batch.writes.length,1)
})

test('Juejin pins the returned ID even when its local cache is full and refuses another ID',async t=>{
  const batch=setup(t)
  const job={taskId:'quota',title:'测试',markdown:'正文',images:[]}
  const key='juejin-draft:123:quota'
  const set=chrome.storage.local.set
  chrome.storage.local.set=async data=>{
    if(data[key]?.id)throw Error('QUOTA_BYTES')
    await set(data)
  }
  const ids=[]
  const run=msg=>distributeJuejin(msg,()=>{},async id=>ids.push(id))
  const url='https://juejin.cn/editor/drafts/123456'
  assert.equal(await run(job),url)
  assert.deepEqual(ids,['123456'])
  assert.ok(batch.storage[key].expected)
  assert.equal(batch.storage[key].id,undefined)
  const retry={...job,verifyOnly:true,receiptId:'123456'}
  assert.equal(await run(retry),url)
  batch.storage[key].id='654321'
  await assert.rejects(run(retry),/编号不一致/)
  delete batch.storage[key]
  await assert.rejects(run(retry),/核对记录/)
  assert.equal(batch.writes.length,1)
})

test('Juejin detects login and a different editor during readback without a second create',async t=>{
  const batch=setup(t)
  const job={taskId:'redirect',title:'测试',markdown:'正文',images:[]}
  const get=chrome.tabs.get
  let next='https://juejin.cn/login'
  chrome.tabs.get=async id=>batch.writes.length?{url:next,status:'complete'}:get(id)
  const ids=[]
  const send=()=>distributeJuejin(job,()=>{},id=>ids.push(id))
  await assert.rejects(send(),/请登录掘金/)
  next='https://juejin.cn/editor/drafts/654321'
  await assert.rejects(send(),/编号不一致/)
  next='https://juejin.cn/editor/drafts/123456'
  assert.equal(await send(),next)
  assert.deepEqual(ids,['123456','123456','123456'])
  assert.equal(batch.writes.length,1)
})

test('Juejin recovers missing grants and a timed-out storage host without duplicating the article',async t=>{
  const batch=setup(t)
  batch.failGrant=i=>i%3===0
  batch.stall=(_,n)=>n===1
  const url=await batch.run(11)
  assert.equal(url,'https://juejin.cn/editor/drafts/123456')
  assert.deepEqual(batch.puts.slice(0,2),['a.bytedtos.com/tos-cn-i-73owjymdk6/1','b.bytedtos.com/tos-cn-i-73owjymdk6/1'])
  assert.equal(batch.commits.length,11)
  assert.equal(batch.tokens,6)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.writes[0].cover_image,'https://p0-xt.juejin.cn/'+batch.commits[0])
  assert.equal(batch.writes[0].mark_content,batch.commits.map(key=>'![](https://p0-xt.juejin.cn/'+key+')').join('\n'))
  assert.ok(batch.progress.includes('重新申请图片地址 3/11'))
  assert.equal(await batch.run(11,'new'),url)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.puts.length,12)
})

test('Juejin reports the failed stage and resumes by source, not by disposable markers',async t=>{
  const batch=setup(t)
  batch.stall=i=>i===4||i===5
  await assert.rejects(batch.run(11),/掘金第 4\/11 张图片：上传图片超时/)
  assert.equal(batch.commits.length,3)
  assert.equal(batch.writes.length,0)
  assert.ok(!JSON.stringify(batch.storage).includes('data:image'))
  await batch.run(11,'replaced')
  assert.equal(batch.commits.length,11)
  assert.equal(batch.writes.length,1)
  assert.ok(!batch.writes[0].mark_content.includes('replaced'))
})

test('Juejin recovers image 2/11 with no usable nodes and switches routes on a timeout',async t=>{
  const batch=setup(t)
  batch.hosts=n=>n===2?['unknown.invalid']:n===3||n===4?[]:[{Host:'https://a.bytedtos.com/'}]
  batch.stall=(n,attempt)=>n===4&&attempt===2
  assert.equal(await batch.run(11),'https://juejin.cn/editor/drafts/123456')
  assert.deepEqual(batch.puts.slice(1,3),[
    '73owjymdk6.up.imagex-cn-north-1.volces.com/tos-cn-i-73owjymdk6/4',
    '73owjymdk6.up.imagex-accelerate.volces.com/tos-cn-i-73owjymdk6/4'])
  assert.equal(batch.puts.filter(p=>p.endsWith('/1')).length,1)
  assert.equal(batch.commits.length,11)
  assert.equal(batch.writes.length,1)
  assert.ok(batch.progress.includes('重新申请图片地址 2/11'))
})

test('Juejin renews only image 9/11 when both alternate routes time out, before any commit',async t=>{
  const batch=setup(t)
  batch.hosts=n=>n>=9&&n<=11?[]:['a.bytedtos.com']
  batch.stall=n=>n===11
  assert.equal(await batch.run(11),'https://juejin.cn/editor/drafts/123456')
  assert.equal(batch.puts.length,13)
  assert.ok(batch.progress.includes('重新获取上传凭证 9/11'))
  assert.deepEqual(batch.commits.map(uri=>uri.split('/').pop()),'1 2 3 4 5 6 7 8 12 13 14'.split(' '))
  assert.equal(batch.writes.length,1)
})

test('Juejin never uses a fallback for a foreign service or path',async t=>{
  const batch=setup(t)
  batch.hosts=()=>['attacker.example']
  for(batch.uri of ['tos-cn-i-other/abc','tos-cn-i-73owjymdk6/../other']){
    await assert.rejects(batch.run(1),/无可用上传节点/)
  }
  assert.equal(batch.puts.length,0)
  assert.equal(batch.writes.length,0)
})

test('Juejin limits renewal attempts and never saves a draft with missing images',async t=>{
  const batch=setup(t)
  batch.failGrant=()=>true
  await assert.rejects(batch.run(1),/未分配图片上传地址（NoGrant）/)
  assert.equal(batch.tokens,3)
  assert.equal(batch.writes.length,0)
})

test('Juejin keeps media after a definite refusal, but never submits after account change',async t=>{
  const batch=setup(t)
  batch.switchUser=true
  await assert.rejects(batch.run(3),/账号已切换/)
  assert.equal(batch.writes.length,0)
  batch.switchUser=false
  batch.rejected=true
  await assert.rejects(batch.run(3,'retry'),/拒绝保存/)
  batch.rejected=false
  assert.equal(await batch.run(3,'last'),'https://juejin.cn/editor/drafts/123456')
  assert.equal(batch.commits.length,3)
  assert.equal(batch.writes.length,2)
})

test('Juejin recovers one exact match after a lost receipt, rejecting same-title older or ambiguous drafts',async t=>{
  const batch=setup(t)
  batch.dropReply=true
  await assert.rejects(batch.run(2),/请求超时/)
  assert.equal(batch.writes.length,1)
  const body=batch.writes[0].mark_content
  const old=body.replace('/1)','/3)')
  assert.notEqual(old,body)
  batch.openTabs=[{id:71,url:'https://juejin.cn/editor/drafts/112'},{id:72,url:'https://juejin.cn/editor/drafts/113'}]
  batch.edited=new Map([[71,old],[72,body+'正文不同']])
  const verify=()=>batch.run(2,'fresh',true)
  await assert.rejects(verify(),/未确认掘金草稿编号/)
  batch.edited.set(71,body)
  batch.edited.set(72,body)
  await assert.rejects(verify(),/未确认掘金草稿编号/)
  batch.edited.set(71,old)
  assert.equal(await verify(),batch.openTabs[1].url)
  batch.openTabs=[]
  assert.equal(await verify(),'https://juejin.cn/editor/drafts/113')
  assert.equal(batch.writes.length,1)
  assert.equal(batch.puts.length,2)
})

test('Juejin verifies legacy upload checkpoints using the original image digest without re-uploading',async t=>{
  const batch=setup(t)
  const path='tos-cn-i-73owjymdk6/abc'
  const url='https://juejin.cn/editor/drafts/7717873434253230114'
  const actual='测试正文\n![](https://p0-xt.juejin.cn/'+path+'~tplv-test.image?signature=new)'
  batch.storage['juejin-draft:123:test']={uploaded:{hash:path}}
  batch.openTabs=[{id:91,url}]
  batch.edited=new Map([[91,actual]])
  const verify=digest=>distributeJuejin({
    taskId:'test',title:'测试',verifyOnly:true,markdown:'测试正文\n![](newmarker)',
    images:[{marker:'newmarker',source:'',digest}]
  },()=>{})
  await assert.rejects(verify('unknown'),/未确认掘金草稿编号/)
  // Simulate a clean read after reopening the matched editor.
  batch.edited.set(1,actual.replace('signature=new','signature=refreshed'))
  assert.equal(await verify('hash'),url)
  assert.equal(batch.writes.length,0)
  assert.equal(batch.puts.length,0)
})

test('Juejin rechecks before a manual retry and disambiguates a late receipt by full body',async t=>{
  const batch=setup(t)
  const job={taskId:'late',title:'测试',markdown:'## 正文',images:[]}
  const retry=()=>distributeJuejin({...job,confirmedNoDraft:true},()=>{})
  batch.dropReply=true
  await assert.rejects(distributeJuejin(job,()=>{}),/请求超时/)
  batch.dropReply=false
  batch.cards=['112','113','113']
  batch.documents=new Map([['112',job.markdown],['113',job.markdown]])
  await assert.rejects(retry(),/多篇草稿/)
  batch.documents.set('112','## 旧内容')
  assert.equal(await retry(),'https://juejin.cn/editor/drafts/113')
  assert.equal(batch.writes.length,1)
})

test('Juejin never mistakes an unreadable list, a login redirect or an interrupted lookup for an empty draft box',async t=>{
  const batch=setup(t)
  const job={taskId:'unreadable',title:'测试',markdown:'正文',images:[]}
  const retry=()=>distributeJuejin({...job,confirmedNoDraft:true},()=>{})
  batch.dropReply=true
  await assert.rejects(distributeJuejin(job,()=>{}),/请求超时/)
  batch.dropReply=false
  const read=chrome.tabs.get, query=chrome.scripting.executeScript
  chrome.tabs.get=async()=>({url:'https://juejin.cn/login?next=creator'})
  await assert.rejects(retry(),/请登录掘金/)
  chrome.tabs.get=read
  chrome.scripting.executeScript=async()=>[{result:null}]
  await assert.rejects(retry(),/列表尚未加载/)
  chrome.scripting.executeScript=async()=>{throw Error('Frame removed')}
  await assert.rejects(retry(),/列表尚未加载/)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.fills,undefined)
  chrome.scripting.executeScript=query
  assert.equal(await retry(),'https://juejin.cn/editor/drafts/1212')
  assert.equal(batch.fills,1)
  assert.equal(batch.writes.length,1)
})

test('Juejin inspects live card markup and blocks retries when any same-title card is unresolved',async t=>{
  const batch=setup(t)
  const send=confirmedNoDraft=>distributeJuejin({taskId:'cards',title:'同名',markdown:'正文',images:[],confirmedNoDraft},()=>{})
  batch.dropReply=true
  await assert.rejects(send(false),/请求超时/)
  const original=chrome.scripting.executeScript
  const card=(title,id)=>({textContent:title,children:[],closest:()=>null,
    __vueParentComponent:{props:{draft:{title,draft_id:id}}}})
  const cards=[card('不同文章','10'),card('同名','42'),card('同名')]
  const location=new URL('https://juejin.cn/creator/content/article/drafts')
  const document={querySelectorAll:()=>cards,body:{innerText:''}}
  chrome.scripting.executeScript=async call=>{
    if(call.args.length!==1)return original(call)
    return [{result:runInNewContext('('+call.func.toString()+')(title)',{location,document,title:call.args[0]})}]
  }
  await assert.rejects(send(true),/列表尚未加载/)
  cards.pop()
  cards[1]=card('同名',Number.MAX_SAFE_INTEGER+1)
  cards[1].children=[{textContent:'同'},{textContent:'名'}]
  await assert.rejects(send(true),/列表尚未加载/)
  cards[1].__vueParentComponent.props.draft.draft_id=7
  batch.documents=new Map([['7','正文']])
  assert.equal(await send(true),'https://juejin.cn/editor/drafts/7')
  assert.equal(await send(true),'https://juejin.cn/editor/drafts/7')
  assert.equal(batch.writes.length,1)
  assert.equal(batch.fills,undefined)
})

test('Juejin respects explicit refusals without trying another write',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({err_no:403,err_msg:'没有创作权限'},{status:403}))
  assert.deepEqual(await createJuejinDraft('{}'),{rejected:true,error:'掘金拒绝保存草稿：没有创作权限'})
})

test('Juejin only fills an empty Markdown writer on the new article route',t=>{
  globalThis.location=new URL('https://juejin.cn/editor/drafts/77')
  const events=[]
  const input={value:'',dispatchEvent:event=>events.push(event.type)}
  let content='原稿'
  const cm={getValue:()=>content,setValue:value=>{content=value}}
  globalThis.document={querySelector:q=>q==='input.title-input'?input:{CodeMirror:cm}}
  t.after(()=>{delete globalThis.document;delete globalThis.location})
  const fill=()=>fillJuejinEditor('标题','正文')
  assert.deepEqual(fill(),{blocked:true})
  location.pathname='/editor/drafts/new'
  assert.deepEqual(fill(),{blocked:true})
  assert.equal(content,'原稿')
  assert.equal(input.value,'')
  content=''
  assert.deepEqual(fill(),{filled:true})
  assert.equal(content,'正文')
  assert.equal(input.value,'标题')
  assert.deepEqual(fill(),{blocked:true})
  assert.deepEqual(events,['input'])
})

test('Juejin includes the custom brief in the first native autosave before the publish panel exists',t=>{
  globalThis.location=new URL('https://juejin.cn/editor/drafts/new?v=2')
  const post={title:'',markdown:'',brief_content:''}
  const excerpt='原稿自定义摘要，与正文开头不同'
  const input={value:'',closest:selector=>selector==='header.editor-header'?{__vue__:{post}}:null,
    dispatchEvent(){post.title=this.value;assert.equal(post.brief_content,excerpt)}}
  const cm={getValue:()=>post.markdown,setValue:value=>{post.markdown=value}}
  globalThis.document={querySelector:q=>q==='input.title-input'?input:{CodeMirror:cm}}
  t.after(()=>{delete globalThis.document;delete globalThis.location})
  const fill=()=>fillJuejinEditor('标题','第一段正文',excerpt)
  post.brief_content='保留手工编辑'
  assert.deepEqual(fill(),{blocked:true})
  assert.equal(post.brief_content,'保留手工编辑')
  post.brief_content=''
  assert.deepEqual(fill(),{filled:true})
  post.id='1234567890123456789'
  location.pathname='/editor/drafts/'+post.id
  const read=()=>readJuejinEditor('标题',post.id,excerpt)
  assert.deepEqual(read(),{markdown:'第一段正文',excerptMatches:true})
  for(const brief of ['','第一段正文','手动修改后的简介']){
    post.brief_content=brief
    assert.deepEqual(read(),{markdown:'第一段正文',excerptMatches:false})
    assert.equal(post.brief_content,brief)
  }
  assert.equal(readJuejinEditor('标题','123',excerpt),null)
})

test('Juejin passes the excerpt through native fallback and flags unconfirmed metadata without another save',async t=>{
  const batch=setup(t)
  batch.forbidden=true
  let different=0
  const job={taskId:'native-brief',title:'标题',markdown:'正文开头',excerpt:'自定义摘要',images:[]}
  const send=()=>distributeJuejin(job,()=>{},undefined,undefined,()=>different++)
  assert.equal(await send(),'https://juejin.cn/editor/drafts/1212')
  assert.equal(batch.nativeExcerpt,job.excerpt)
  assert.equal(different,1)
  batch.documents.set('1212',{markdown:job.markdown,excerptMatches:true})
  await send()
  assert.equal(different,1)
  batch.documents.set('1212',{markdown:job.markdown,excerptMatches:false})
  await send()
  assert.equal(different,2)
  assert.equal(batch.fills,1)
})

test('Juejin uses a fresh native editor on HTTP 403 and checks the original on later retries',async t=>{
  const batch=setup(t)
  const job={taskId:'native',title:'测试',markdown:'正文',images:[{marker:'cover',source:'data:image/png;base64,QQ=='}],cover:'cover'}
  batch.forbidden=true
  let first=0
  const send=()=>distributeJuejin(job,()=>{},undefined,()=>first++)
  assert.equal(await send(),'https://juejin.cn/editor/drafts/1212')
  assert.equal(batch.documents.get('1212'),'![文章封面](https://p0-xt.juejin.cn/tos-cn-i-73owjymdk6/1)\n\n正文')
  assert.equal(await send(),'https://juejin.cn/editor/drafts/1212')
  assert.equal(first,2)
  assert.equal(batch.fills,1)
  assert.equal(batch.writes.length,1)
})

for(const mode of ['api','editor']){
  test('Juejin normalizes math before fingerprinting, saving and reopening via '+mode,async t=>{
    const batch=setup(t)
    batch.forbidden=mode==='editor'
    const job={taskId:'tex',title:'测试',markdown:'$$'+constraints+'$$\r\n\r\n### 资料与开发入口',images:[]}
    const url=await distributeJuejin(job,()=>{})
    const fixed='$$\n'+constraints+'\n$$\n\n### 资料与开发入口'
    assert.equal(batch.writes[0].mark_content,fixed)
    if(batch.forbidden)assert.equal(batch.documents.get('1212'),fixed)
    assert.equal(await distributeJuejin({...job,verifyOnly:true},()=>{}),url)
    assert.equal(batch.writes.length,1)
  })
}

test('Juejin native save will not replace a restored draft',async t=>{
  const batch=setup(t)
  batch.forbidden=true
  batch.busy=true
  await assert.rejects(batch.run(1),/已有内容/)
  assert.equal(batch.fills,undefined)
  assert.equal(batch.storage['juejin-draft:123:test'].expected,undefined)
})

test('Juejin preserves numeric large IDs and does not repeat a timed-out create',async t=>{
  const batch=setup(t)
  globalThis.location=new URL('https://juejin.cn/creator/content/article/drafts')
  t.after(()=>{delete globalThis.location})
  const save=globalThis.fetch
  globalThis.fetch=async()=>new Response('{"err_no":0,"data":{"id":7717873434252722219}}')
  assert.equal((await createJuejinDraft('{}')).id,'7717873434252722219')
  globalThis.fetch=save
  batch.dropReply=true
  await assert.rejects(batch.run(2),/核对草稿箱/)
  await assert.rejects(batch.run(2),/核对草稿箱/)
  assert.equal(batch.writes.length,1)
})

test('Juejin checks service and object paths even on a first-party node and replaces unusable upload records',async t=>{
  const batch=setup(t)
  for(batch.uri of ['tos-cn-i-other/abc','tos-cn-i-73owjymdk6/../other','tos-cn-i-73owjymdk6/a?bad=1']){
    await assert.rejects(batch.run(1),/未分配图片上传地址/)
  }
  assert.equal(batch.puts.length,0)
  batch.uri=undefined
  batch.switchUser=true
  await assert.rejects(batch.run(2),/账号已切换/)
  const {uploaded}=batch.storage['juejin-draft:123:test']
  uploaded[Object.keys(uploaded)[0]]='tos-cn-i-other/incorrect'
  batch.switchUser=false
  await batch.run(2,'retry')
  assert.equal(batch.puts.length,3)
  assert.doesNotMatch(batch.writes[0].mark_content,/incorrect/)
})

test('Juejin writes a table-safe image URL and retains the independent native cover address',async t=>{
  const batch=setup(t)
  batch.links=uri=>({main_url:'https://p0-xt.juejin.cn/'+uri+'?sizes=1|2&copy;=3'})
  const images=[{marker:'photo',source:'data:image/png;base64,AQ=='}]
  const markdown='| 记录 | 值 |\n|---|---|\n| ![图](photo) | 0 |'
  await distributeJuejin({taskId:'table-cover',title:'配图',markdown,cover:'photo',images},()=>{})
  const raw=batch.writes[0].cover_image
  assert.match(raw,/\?sizes=1\|2&copy;=3$/)
  assert.equal(batch.writes[0].mark_content,markdown.replace('photo',raw.replace('|','%7C').replace('&copy;','&amp;copy;')))
  assert.equal(batch.puts.length,1)
  assert.equal(batch.writes.length,1)
})

test('Juejin stops before requesting upload credentials for a partial or mislabeled original',async t=>{
  const batch=setup(t)
  const headers={'Content-Type':'image/png'}
  for(const [response,reason] of [
    [new Response('ab',{status:206,headers}),/206|未传输完整/],
    [new Response('ab',{headers:{...headers,'content-range':'bytes 0-1/10'}}),/未传输完整/],
    [new Response('<html>login</html>',{headers}),/未返回图片/]
  ]){
    batch.original=()=>response
    await assert.rejects(batch.run(1),reason)
    assert.deepEqual([batch.tokens,batch.grants,batch.puts.length,batch.writes.length],[0,0,0,0])
  }
})

for(const [status,headers] of [[429,{}],[503,{'Retry-After':'30'}]])test('ImageX pauses on HTTP '+status+' without changing hosts or renewing a grant',async t=>{
  const batch=setup(t)
  batch.putReply=()=>new Response(null,{status,headers})
  await assert.rejects(batch.run(1),new RegExp('HTTP '+status))
  assert.deepEqual([batch.grants,batch.puts.length,batch.commits.length,batch.writes.length],[1,1,0,0])
})

for(const [name,init] of [['partial',{status:206}],['range',{headers:{'Content-Range':'bytes 0-1/3'}}],
  ['backoff',{headers:{'Retry-After':'30'}}]])test('ImageX does not commit a 2xx '+name+' upload response',async t=>{
  const batch=setup(t)
  batch.putReply=()=>new Response(null,init)
  await assert.rejects(batch.run(1),name==='backoff'?/稍后/:/不完整/)
  assert.deepEqual([batch.grants,batch.puts.length,batch.commits.length,batch.writes.length],[1,1,0,0])
})

test('ImageX observes a JSON throttle before allocating another slot',async t=>{
  const batch=setup(t)
  batch.grantReply=()=>Response.json({ResponseMetadata:{Error:{Code:'Throttling.Request'}}})
  await assert.rejects(batch.run(1),/稍后/)
  assert.deepEqual([batch.tokens,batch.grants,batch.puts.length,batch.writes.length],[1,1,0,0])
})

for(const conflict of ['metadata','mixed','partial'])test('ImageX does not checkpoint a contradictory '+conflict+' commit',async t=>{
  const batch=setup(t)
  batch.commitReply=Uri=>{
    const Results=[{Uri,UriStatus:2000}]
    if(conflict==='mixed')Results.push({Uri,UriStatus:3000})
    return Response.json({Result:{Results},ResponseMetadata:conflict==='metadata'?{Error:{Code:'Failed'}}:{}},
      {status:conflict==='partial'?206:200})
  }
  await assert.rejects(batch.run(1),/未获确认|不完整/)
  assert.deepEqual([batch.grants,batch.puts.length,batch.commits.length,batch.writes.length],[1,1,1,0])
  assert.ok(!JSON.stringify(batch.storage).includes(batch.commits[0]))
})
