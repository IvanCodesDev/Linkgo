import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {test} from 'node:test'
import {readCtoBlock, ctoLookupBlocked} from '../extension/ctoAccess.mjs'
import {saveCtoDraft} from '../extension/save51cto.js'
import {communityDraft} from '../extension/communityDraft.js'
import {startDelivery, deliveryStatus} from '../extension/deliveryJobs.js'

function pageError(stage, status=567) {
  const page={document:{title:'',body:{innerText:'请求 ID：9000000000000000001\n由 Tencent Cloud EdgeOne 提供防护'}},
    performance:{getEntriesByType:()=>[{responseStatus:status}]}}
  return runInNewContext('('+readCtoBlock.toString()+')('+JSON.stringify(stage)+')',page)
}

test('separates blocked entry, lookup and reopening, preserving the displayed request ID',()=>{
  assert.equal(pageError('list',200),null)
  assert.match(pageError('list'),/草稿箱（HTTP 567）.*请求 ID 9000000000000000001$/)
  assert.equal(ctoLookupBlocked(pageError('entry')),false)
  assert.equal(ctoLookupBlocked(pageError('open')),false)
  assert.equal(ctoLookupBlocked(pageError('verify')),true)
  assert.equal(ctoLookupBlocked(pageError('list')),true)
  assert.equal(ctoLookupBlocked('平台拒绝访问草稿箱（HTTP 567），尚未确认保存，请核对平台草稿箱'),true)
})

test('51CTO human check is not a ready editor even with a 200 navigation',()=>{
  const context={document:{title:'Security Verification',body:{innerText:'正在验证连接安全性，请勾选下方复选框。'}},
    performance:{getEntriesByType:()=>[{responseStatus:200}]}}
  const gated=runInNewContext('('+readCtoBlock.toString()+')',context)
  assert.match(gated('entry'),/真人验证，尚未提交正文/)
  assert.equal(ctoLookupBlocked(gated('entry')),false)
  assert.equal(ctoLookupBlocked(gated('list')),true)
  assert.equal(ctoLookupBlocked(gated('verify')),true)
})

const title='测试标题', markdown='## 小节\n\n![图](https://s2.51cto.com/test.png)\n\n```js\n1\n```'
function writer(fetch){
  const document={querySelector:selector=>selector.startsWith('meta')?{content:'test-csrf'}:{maxLength:100}}
  const fn=runInNewContext('('+saveCtoDraft.toString()+')',{
    document,location:new URL('https://blog.51cto.com/blogger/publish'),fetch,URLSearchParams,AbortSignal,
  })
  return mode=>fn(mode,title,markdown,'摘要')
}

test('one form submission returns the specific draft editor and preserves Markdown',async()=>{
  let writes=0
  const call=writer(async (path,options)=>{
    writes++
    assert.equal(path,'/blogger/draft')
    assert.equal(options.method,'POST')
    assert.equal(options.credentials,'same-origin')
    assert.equal(options.body.get('did'),'')
    assert.equal(options.body.get('content'),markdown)
    assert.equal(options.body.get('abstract'),'摘要')
    assert.equal(options.body.get('title'),title)
    return Response.json({status:1,data:{did:'7812'}})
  })
  assert.equal((await call('ready')).ready,true)
  assert.equal(writes,0)
  assert.equal((await call('save')).url,'https://blog.51cto.com/blogger/draft/7812')
  assert.equal(writes,1)
})

for(const platform of ['51cto','tencent'])test(platform+' validates body picture positions before opening the editor',async t=>{
  let opened=0
  globalThis.chrome={storage:{local:{get:async()=>({})}},tabs:{create:async()=>{opened++;throw Error('unexpected writer')}}}
  t.after(()=>{delete globalThis.chrome})
  const a='linkgoasset'+'a'.repeat(32),b='linkgoasset'+'b'.repeat(32)
  const images=[{marker:a},{marker:b}]
  const job={platform,taskId:'missing',title,markdown:'![一]('+a+')\n\n![二]('+b+')',images}
  for(const [patch,reason] of [
    [{images:images.slice(0,1)},/第 2 张图片/],
    [{images:[...images,images[0]]},/标识无效或重复/],
    [{markdown:'![一]('+a+') [链接]('+b+')'},/缺少图片位置/],
    [{html:'<img src="'+b+'"><img src="'+a+'">'},/图片数量或顺序/],
  ])await assert.rejects(communityDraft({...job,...patch},()=>{}),reason)
  assert.equal(opened,0)
})

test('a refused, interrupted or incomplete save never returns an editor or resends',async()=>{
  for(const response of [new Response('',{status:567}),Response.json({status:0,data:{did:'7812'},msg:'保存失败'}),
    Response.json({status:1,data:{did:0}}),new Response('login'),null]){
    let writes=0
    const result=await writer(async()=>{writes++;if(!response)throw Error('offline');return response})('save')
    assert.ok(result.error)
    assert.equal(result.url,undefined)
    assert.equal(writes,1)
  }
})

test('51CTO ignores a draft number accompanied by a conflicting service state',async()=>{
  for(const conflict of [{statusCode:503},{ok:false},{success:'false'},{code:429},
    {errorCode:1},{data:{did:'784',errCode:1}},{data:{did:'784',ok:0}},
    {errors:{detail:'private'}},{errno:403},{err_no:'-1'},{error_code:503},
    {data:{did:'784',errors:['private']}},{data:{did:'784',error_code:'429'}}]){
    let writes=0
    const result=await writer(async()=>{
      writes++
      return Response.json({status:1,data:{did:'784'},...conflict})
    })('save')
    assert.equal(result.url,undefined,JSON.stringify(conflict))
    assert.match(result.error,/核对平台草稿箱/)
    assert.doesNotMatch(result.error,/private/)
    assert.equal(writes,1)
  }
})

for(const redirected of [false,true])test('51CTO / empty diagnostics with a valid ID, redirected='+redirected,async()=>{
  let calls=0
  const result=await writer(async()=>{
    calls++
    const response=Response.json({status:1,error:{},errors:[],data:{did:'784',error_code:'0'}})
    if(redirected)Object.defineProperty(response,'redirected',{value:true})
    return response
  })('save')
  assert.equal(calls,1)
  if(redirected)assert.match(result.error,/核对平台草稿箱/)
  else assert.equal(result.url,'https://blog.51cto.com/blogger/draft/784')
})

test('successful server receipt completes a job without opening the draft list or editor and survives a retry',async()=>{
  const storage={},tabs=[],modes=[]
  const entry='https://blog.51cto.com/blogger/publish'
  globalThis.chrome={storage:{local:{get:async()=>storage,set:async change=>Object.assign(storage,change)}},
    tabs:{create:async args=>{tabs.push(args);return {id:1}},get:async()=>({url:entry}),remove:async()=>{}},
    scripting:{executeScript:async({func,args})=>{
      if(func===readCtoBlock)return [{result:null}]
      assert.equal(func,saveCtoDraft)
      modes.push(args[0])
      return [{result:args[0]==='ready'?{ready:true}:{url:'https://blog.51cto.com/blogger/draft/7812'}}]
    }}}
  const input={platform:'51cto',title,markdown,images:[],taskId:'one'}
  const saved=await communityDraft(input,()=>{})
  assert.deepEqual(await communityDraft({...input,verifyOnly:true},()=>{}),saved)
  assert.deepEqual(await communityDraft(input,()=>{}),saved)
  assert.deepEqual(tabs,[{url:entry,active:false}])
  assert.deepEqual(modes,['ready','save'])
})

test('read-only reconciliation of an old image task reports the official block without writing',async()=>{
  let scripts=0,closed=false
  globalThis.chrome={storage:{local:{get:async()=>({})}},tabs:{
    create:async({url,active})=>{assert.equal(active,false);assert.equal(url,'https://blog.51cto.com/creative-center/draft');return {id:7}},
    get:async()=>({id:7,url:'https://blog.51cto.com/creative-center/draft'}),
    remove:async()=>{closed=true},
  },scripting:{executeScript:async({func,args})=>{
    assert.equal(func,readCtoBlock);scripts++;return [{result:pageError(args[0])}]
  }}}
  await assert.rejects(communityDraft({platform:'51cto',title:'测试',markdown:'![图](image1)',
    images:[{marker:'image1',source:''}],taskId:'old',verifyOnly:true},()=>{}),/草稿箱（HTTP 567）/)
  assert.equal(scripts,1)
  assert.equal(closed,true)
})

test('a blocked writing page closes quietly before submission and never requests a different page',async()=>{
  const opened=[],calls=[]
  globalThis.chrome={storage:{local:{get:async()=>({})}},tabs:{
    create:async args=>{opened.push(args);return {id:4}},get:async()=>({id:4,url:opened[0].url}),remove:async()=>{},
  },scripting:{executeScript:async({func,args})=>{calls.push(func);return [{result:pageError(args[0])}]}}}
  await assert.rejects(communityDraft({platform:'51cto',title,markdown,images:[],taskId:'blocked'},()=>{}),/本次正文尚未写入/)
  assert.deepEqual(calls,[readCtoBlock])
  assert.deepEqual(opened,[{url:'https://blog.51cto.com/blogger/publish',active:false}])
})

test('losing the writer tab after sending the form retains an uncertain result',async()=>{
  let writes=0
  globalThis.chrome={storage:{local:{get:async()=>({}),set:async()=>{}}},tabs:{
    create:async()=>({id:4}),get:async()=>({url:'https://blog.51cto.com/blogger/publish'}),remove:async()=>{},
  },scripting:{executeScript:async({func,args})=>{
    if(func===readCtoBlock)return [{result:null}]
    if(args[0]==='ready')return [{result:{ready:true}}]
    writes++;throw Error('Frame removed')
  }}}
  await assert.rejects(communityDraft({platform:'51cto',title,markdown,images:[],taskId:'uncertain'},()=>{}),/尚未确认保存/)
  assert.equal(writes,1)
})

test('blocked reconciliation prevents a stale retry and permits read-only recovery',async()=>{
  const origin='http://localhost:5176', message={platform:'51cto',taskId:'old'}
  const key='delivery:'+origin+':51cto:old'
  const values={[key]:{result:{error:pageError('list')},needsCheck:true}}
  globalThis.chrome={storage:{local:{get:async()=>values,set:async change=>Object.assign(values,change)}}}
  let attempts=0
  const saved={url:'https://blog.51cto.com/blogger/draft/7812'}
  const reconcile=async msg=>{attempts++;assert.equal(msg.verifyOnly,true);return saved}
  await startDelivery({...message,confirmedNoDraft:true},origin,reconcile)
  assert.equal(attempts,0)
  await startDelivery({...message,verifyOnly:true},origin,reconcile)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(attempts,1)
  assert.deepEqual((await deliveryStatus(message,origin)).result,saved)
})

test('51CTO protects a hosted image inside a pipe table and reuses its single save',async t=>{
  const storage={},calls=[]
  const entry='https://blog.51cto.com/blogger/publish'
  const url='https://blog.51cto.com/blogger/draft/303'
  const file='https://s2.51cto.com/folder(a|b)/1.png?width=2&copy;=3'
  const body='| 图片 | 值 |\n| --- | --- |\n| ![图](PHOTO) | 0 |'
  let content
  globalThis.FileReader=class{readAsDataURL(){this.result='data:image/png;base64,AA==';this.onload()}}
  globalThis.chrome={storage:{local:{get:async()=>storage,set:async change=>Object.assign(storage,change)}},
    tabs:{create:async()=>({id:1}),get:async()=>({url:entry}),remove:async()=>{}},
    scripting:{executeScript:async({func,args})=>{
      if(func===readCtoBlock)return [{result:null}]
      if(func!==saveCtoDraft){
        calls.push('image')
        return [{result:{url:file}}]
      }
      calls.push(args[0])
      if(args[0]==='save')content=args[2]
      return [{result:args[0]==='ready'?{ready:true}:{url}}]
    }}}
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const job={platform:'51cto',title,markdown:body,images:[{marker:'PHOTO',source:'data:image/png;base64,AA=='}],taskId:'table'}
  assert.deepEqual(await communityDraft(job,()=>{}),{url})
  assert.equal(content,body.replace('PHOTO','https://s2.51cto.com/folder%28a%7Cb%29/1.png?width=2&amp;copy;=3'))
  assert.deepEqual(await communityDraft({...job,verifyOnly:true},()=>{}),{url})
  assert.equal(calls.filter(c=>c==='image').length,1)
  assert.equal(calls.filter(c=>c==='save').length,1)
})
