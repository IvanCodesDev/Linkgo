import assert from 'node:assert/strict'
import test from 'node:test'
import {distributeJuejin} from '../extension/juejinUpload.js'
import {createJuejinDraft,fillJuejinEditor,juejinMath} from '../extension/juejinDraft.js'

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
  const ok=data=>Response.json({err_no:0,data})
  const timeout=()=>{throw new DOMException('signal timed out','TimeoutError')}
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const u=new URL(url)
    if(u.pathname.endsWith('/article_draft/create')){
      writes.push(JSON.parse(init.body))
      if(batch.forbidden)return new Response('',{status:403})
      if(batch.rejected)return Response.json({err_no:403,err_msg:'拒绝保存'})
      if(batch.dropReply)timeout()
      return ok({id:'123456'})
    }
    if(u.protocol==='data:')return new Response('image',{headers:{'Content-Type':'image/png'}})
    if(u.pathname.endsWith('/user/get'))return ok({user_id:batch.user??(batch.switchUser&&batch.commits.length?'456':'123')})
    if(u.pathname.endsWith('/gen_token')){
      batch.tokens++
      return ok({token:{AccessKeyId:'test',SecretAccessKey:'test',SessionToken:'test'}})
    }
    if(u.searchParams.get('Action')==='ApplyImageUpload'){
      batch.grants++
      if(batch.failGrant?.(batch.grants))return Response.json({ResponseMetadata:{Error:{Code:'NoGrant'}}})
      return Response.json({Result:{UploadAddress:{
        StoreInfos:[{StoreUri:batch.uri??'tos-cn-i-73owjymdk6/'+batch.grants,Auth:'test'}],
        SessionKey:'test',UploadHosts:batch.hosts?.(batch.grants)??['a.bytedtos.com','b.bytedtos.com']
      }}})
    }
    if(init.method==='PUT'){
      assert.equal(init.redirect,'error')
      assert.equal(init.credentials,'omit')
      puts.push(u.host+u.pathname)
      if(batch.stall?.(batch.grants,puts.length))timeout()
      return new Response()
    }
    if(u.searchParams.get('Action')==='CommitImageUpload'){
      const Uri='tos-cn-i-73owjymdk6/'+batch.grants
      commits.push(Uri)
      return Response.json({Result:{Results:[{Uri,UriStatus:2000}]}})
    }
    if(u.pathname.endsWith('/get_img_url'))return ok({main_url:'https://p0-xt.juejin.cn/'+u.searchParams.get('uri')})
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
      if(func===fillJuejinEditor){
        assert.equal(page.active,false)
        assert.equal(page.url,'https://juejin.cn/editor/drafts/new?v=2')
        if(batch.busy)return [{result:{blocked:true}}]
        batch.fills=(batch.fills||0)+1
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
