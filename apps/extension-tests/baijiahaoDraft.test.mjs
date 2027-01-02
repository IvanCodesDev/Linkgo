import assert from 'node:assert/strict'
import test from 'node:test'
import {baijiahaoPage,baijiahaoDraft,draftCards} from '../extension/baijiahaoDraft.js'
import {startDelivery,deliveryStatus} from '../extension/deliveryJobs.js'
import {baijiahaoCandidate} from '../extension/draftLinks.mjs'
import {imageDigest} from '../extension/uploadCache.js'

const writer='https://baijiahao.baidu.com/builder/rc/edit?type=news'
const article={title:'百家号测试稿',html:'<h2>第二节</h2><pre>const ok = true</pre>',assets:[]}

test('Baijiahao preview and editor links provide only an exact string ID',()=>{
  const id='9876543210987654321'
  const preview='https://baijiahao.baidu.com/builder/preview/s?id='+id
  for(const value of [id,' '+preview+' ',writer+'&article_id='+id,preview+'&ref=dashboard'])
    assert.equal(baijiahaoCandidate(value),id)
  for(const value of [123,'001','1e5',preview+'&id=42',preview.replace('https:','http:'),
    preview.replace('baijiahao.baidu.com','other.example'),preview.replace('preview','delete'),
    writer.replace('type=news','type=video')+'&article_id='+id])assert.equal(baijiahaoCandidate(value),undefined)
})

test('a candidate cannot start a new delivery, override a receipt or bypass a strict readback',async t=>{
  const origin='http://127.0.0.1:5176',platform='baijiahao',taskId='hint-check'
  const key=['delivery',origin,platform,taskId].join(':')
  const candidateId='9876543210987654321'
  const job={...article,taskId,platform,candidateId,verifyOnly:true}
  const db={},calls=[]
  let matches=false
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(db),set:async data=>Object.assign(db,data),remove:async k=>{delete db[k]}}},
    tabs:{
      create:async opts=>{assert.equal(opts.active,false);assert.equal(opts.url,writer+'&article_id='+candidateId);return {id:2}},
      get:async()=>({status:'complete',url:writer+'&article_id='+candidateId}),remove:async()=>{}
    },
    scripting:{executeScript:async({args:[action,payload]})=>{
      if(payload==='baijiahao')return [{result:article.html}]
      calls.push(action)
      assert.equal(action,'verify')
      assert.equal(payload.strict,true)
      assert.equal(payload.id,candidateId)
      return [{result:{ready:matches,pending:'正文不符'}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  await assert.rejects(startDelivery(job,origin,baijiahaoDraft),/没有待确认/)
  db[key]={needsCheck:true,result:{error:'未确认保存'}}
  for(const change of [{verifyOnly:false},{confirmedNoDraft:true},{candidateId:'12?x'}])
    await assert.rejects(startDelivery({...job,...change},origin,baijiahaoDraft),/只读核对/)
  async function check(message){
    await startDelivery(message,origin,baijiahaoDraft)
    await t.waitFor(async()=>assert.ok((await deliveryStatus(job,origin)).result))
  }
  await check(job)
  assert.match(db[key].result.error,/指定草稿未通过核对/)
  assert.equal(db[key].result.candidateId,candidateId)
  assert.equal(db[key].receiptId,undefined)
  assert.equal(db[key].needsCheck,true)
  matches=true
  // Interrupted during a lookup. An older tab still has a retry button.
  db[key]={pending:true,candidateId}
  assert.equal((await deliveryStatus(job,origin)).result.candidateId,candidateId)
  await check({...article,platform,taskId,confirmedNoDraft:true,resetCandidate:true})
  assert.equal(db[key].result.candidateId,undefined)
  assert.equal(db[key].receiptId,candidateId)
  assert.equal(db[key].result.url,writer+'&article_id='+candidateId)
  const count=calls.length
  await check({...job,candidateId:'123'})
  assert.equal(db[key].receiptId,candidateId)
  assert.equal(calls.length,count)
  assert.deepEqual([...new Set(calls)],['verify'])
})

test('a pending lookup persists its hint before the first read, and only explicit rediscovery resets it',async t=>{
  const origin='http://127.0.0.1:5176',platform='baijiahao',taskId='pending-hint'
  const key=['delivery',origin,platform,taskId].join(':')
  const db={[key]:{needsCheck:true,result:{error:'未确认保存'}}}
  globalThis.chrome={storage:{local:{get:async()=>structuredClone(db),set:async data=>Object.assign(db,data)}}}
  t.after(()=>delete globalThis.chrome)
  const reads=[]
  for(const options of [{verifyOnly:true,candidateId:'1234'},{confirmedNoDraft:true},{verifyOnly:true,resetCandidate:true}]){
    await startDelivery({taskId,platform,...options},origin,async request=>{
      reads.push([request.verifyOnly,request.candidateId,db[key].pending,db[key].candidateId])
      throw Error('正文仍在加载')
    })
    await t.waitFor(async()=>assert.ok((await deliveryStatus({taskId,platform},origin)).result))
  }
  assert.deepEqual(reads,[[true,'1234',true,'1234'],[true,'1234',true,'1234'],[true,undefined,true,undefined]])
  assert.equal(db[key].result.candidateId,undefined)
  assert.equal(db[key].needsCheck,true)
})

function setup(t,fetcher){
  globalThis.location=new URL(writer)
  globalThis.window={__BJH__INIT__AUTH__:'fixture'}
  globalThis.document={createElement:()=>({content:{querySelectorAll:()=>[]}})}
  t.mock.method(globalThis,'fetch',fetcher)
  t.after(()=>{delete globalThis.window;delete globalThis.location;delete globalThis.document})
}
test('saves formatted HTML through the draft endpoint and retains a large numeric article ID',async t=>{
  setup(t,async(path,options)=>{
    assert.equal(path,'/pcui/article/save?callback=bjhdraft')
    assert.equal(options.body.get('content'),article.html)
    assert.equal(options.body.get('title'),article.title)
    assert.equal(options.headers.token,'fixture')
    return new Response('bjhdraft({"errno":0,"errmsg":"success","ret":{"article_id":9876543210987654321}});')
  })
  assert.deepEqual(await baijiahaoPage('save',article),{id:'9876543210987654321'})
})
test('open and check waits for pending navigation and late images without opening a second tab',async t=>{
  const url=writer+'&article_id=987'
  const calls=[]
  let queries=0
  globalThis.chrome={
    tabs:{
      query:async()=>[{id:3,url:writer+'&article_id=988',active:true},{id:4,url,pendingUrl:++queries<4?url:undefined}],
      get:async id=>{assert.equal(id,4);return {url,status:'complete'}}
    },
    scripting:{executeScript:async({target,args:[action,data]})=>{
      assert.equal(target.tabId,4)
      if(data==='baijiahao')return [{result:article.html}]
      assert.equal(action,'verify')
      assert.equal(data.checkOpenDraft,true)
      assert.equal(data.strict,true)
      calls.push(action)
      return [{result:calls.length<=20?{candidate:true,pending:'正文图片已读到 0/1 张'}:{ready:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  const result=await baijiahaoDraft({...article,verifyOnly:true,candidateId:'987',waitForCandidate:true},()=>{})
  assert.equal(result.url,url)
  assert.equal(queries,4)
  assert.equal(calls.length,21)
})
test('a blocked editor opening leaves the lookup read-only and never creates a hidden editor',async t=>{
  let creates=0
  globalThis.chrome={tabs:{query:async()=>[],create:async()=>{creates++}}}
  t.after(()=>delete globalThis.chrome)
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  await assert.rejects(baijiahaoDraft({...article,verifyOnly:true,candidateId:'987',waitForCandidate:true},()=>{}),/尚未打开指定草稿/)
  assert.equal(creates,0)
})
test('HTTP 504 is an uncertain save, never a reason for a second POST',async t=>{
  let writes=0
  setup(t,async()=>{writes++;return new Response('',{status:504})})
  const result=await baijiahaoPage('save',article)
  assert.match(result.error,/未确认保存.*HTTP 504/)
  assert.equal(writes,1)
})

test('a numbered editor permits read-only account checks but never another save',async t=>{
  setup(t,async path=>{
    assert.equal(path,'/builder/app/appinfo')
    return Response.json({errno:0,errmsg:'success',data:{user:{userid:42}}})
  })
  location.searchParams.set('article_id','987')
  delete window.__BJH__INIT__AUTH__
  assert.equal((await baijiahaoPage('session',{readOnly:true})).account,'42')
  assert.equal((await baijiahaoPage('session',{readOnly:true,receiptId:'987'})).account,'42')
  assert.match((await baijiahaoPage('session',{readOnly:true,receiptId:'123'})).error,/指定稿件/)
  location.searchParams.append('article_id','987')
  assert.match((await baijiahaoPage('session',{readOnly:true,receiptId:'987'})).error,/指定稿件/)
  assert.match((await baijiahaoPage('save',article)).error,/已有稿件/)
})

for(const scenario of ['dashboard','opened','ambiguous','login','different body','late receipt','late duplicates','missing cache','same title','management','empty list','loading list','late unresolved','home link','late unreadable','hidden title']){
  test('Baijiahao 504 with no ID checks the original draft without a duplicate, '+scenario,async t=>{
    const origin='http://127.0.0.1:5176'
    const job={...article,taskId:'lookup-'+scenario.replace(' ','-'),platform:'baijiahao'}
    const key=['delivery',origin,'baijiahao',job.taskId].join(':')
    const url=writer+'&article_id=9876543210987654321'
    const pages=new Map([[1,url]]),db={},events=[]
    let loggedOut=scenario==='login',next=2
    const old=scenario==='opened'
    const retry=scenario.startsWith('late')
    if(old||retry)db[key]={needsCheck:true,result:{error:'百家号未确认保存，请先核对平台草稿箱。百家号请求失败（HTTP 504）'}}
    t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
    globalThis.chrome={
      storage:{local:{get:async()=>structuredClone(db),set:async data=>Object.assign(db,data),remove:async k=>{delete db[k]}}},
      tabs:{
        query:async()=>old?[{id:1,url,active:true}]:scenario==='home link'?[{id:1,url:'https://baijiahao.baidu.com/builder/rc/home',active:true}]:[],
        create:async opts=>{assert.equal(opts.active,false);pages.set(++next,opts.url);return {id:next}},
        get:async id=>({status:'complete',url:pages.get(id)}),
        remove:async id=>{assert.notEqual(id,1);pages.delete(id)}
      },
      scripting:{executeScript:async({func,args,target})=>{
        const [action,payload]=args
        if(func===draftCards){
          if(scenario==='late unreadable')throw Error('Cannot access tab')
          if(scenario==='home link'){
            const list='https://baijiahao.baidu.com/builder/rc/content?tab=drafts'
            if(target.tabId===1){
              assert.equal(payload,null)
              return [{result:{kind:'draft',list}}]
            }
            assert.equal(pages.get(target.tabId),list)
          }
          if(scenario==='late unresolved')return [{result:{draftView:true,hasRows:true,unresolved:true}}]
          if(scenario.endsWith(' list'))return [{result:{draftView:true,empty:scenario==='empty list'}}]
          if(scenario==='management'){
            assert.equal(pages.get(target.tabId),'https://baijiahao.baidu.com/builder/rc/content')
            if(!payload.length)return [{result:{clicked:'draft'}}]
            assert.deepEqual(payload,['draft'])
          }
          const candidates=['ambiguous','late duplicates','same title'].includes(scenario)?[url,writer+'&article_id=888']:[url]
          return [{result:{addresses:candidates}}]
        }
        if(payload==='baijiahao')return [{result:'<h3>1.1 第二节</h3>'}]
        events.push(action)
        if(action==='session'){
          if(payload.readOnly&&loggedOut)return [{result:{error:'请先登录百家号后继续分发'}}]
          return [{result:{account:'42',ready:true}}]
        }
        if(action==='save')return [{result:{error:'百家号未确认保存，请先核对平台草稿箱。百家号请求失败（HTTP 504）'}}]
        assert.equal(action,'verify')
        assert.equal(pages.get(target.tabId),writer+'&article_id='+payload.id)
        assert.equal(payload.strict,true)
        assert.equal(payload.html,'<h3>1.1 第二节</h3>')
        if(scenario==='same title'&&payload.id==='888')return [{result:{ready:false,different:true}}]
        if(scenario==='hidden title')return [{result:{ready:false,loading:true,pending:'后台未加载标题栏'}}]
        return [{result:{ready:scenario!=='different body'}}]
      }}
    }
    t.after(()=>delete globalThis.chrome)
    async function run(extra){
      await startDelivery({...job,...extra},origin,baijiahaoDraft)
      await t.waitFor(async()=>assert.ok((await deliveryStatus(job,origin)).result))
      return (await deliveryStatus(job,origin)).result
    }
    const readOnly=old||scenario.endsWith(' list')||['missing cache','management','same title','home link'].includes(scenario)
    let result=await run(readOnly?{verifyOnly:true,receiptId:'666'}:retry?{confirmedNoDraft:true}:{})
    if(loggedOut){
      assert.match(result.error,/请先登录/)
      assert.equal(db[key].needsCheck,true)
      loggedOut=false
      result=await run({})
    }
    if(scenario==='late unreadable'){
      assert.match(result.error,/暂时无法读取草稿箱/)
      assert.equal(db[key].needsCheck,true)
    }else if(scenario.endsWith(' list')||scenario==='late unresolved'){
      assert.match(result.error,scenario==='late unresolved'?/未读到编号/:scenario==='empty list'?/当前草稿列表未找到同名稿件/:/尚未读到草稿列表/)
      assert.equal(db[key].needsCheck,true)
      assert.equal(db[key].receiptId,undefined)
      assert.equal(result.url,undefined)
    }else if(scenario==='hidden title'){
      assert.equal(result.candidateId,'9876543210987654321')
      assert.equal(db[key].receiptId,undefined)
      assert.equal(result.url,undefined)
      assert.equal(db[key].needsCheck,true)
    }else if(scenario==='ambiguous'||scenario==='different body'||scenario==='late duplicates'){
      assert.equal(result.candidateId,undefined)
      assert.match(result.error,retry?/多篇同名/:/504.*同名/)
      assert.equal(db[key].needsCheck,true)
      assert.equal(db[key].receiptId,undefined)
      assert.equal(result.url,undefined)
    }else{
      assert.equal(result.url,url)
      assert.equal(db[key].receiptId,'9876543210987654321')
      assert.equal(events.filter(a=>a==='verify').length,old?2:scenario==='same title'?6:1)
    }
    assert.equal(events.filter(a=>a==='save').length,readOnly||retry?0:1)
    assert.equal(events.includes('upload'),false)
    assert.deepEqual([...pages.keys()],[1])
  })
}

test('an unreadable save receipt stays uncertain and is never automatically resent',async t=>{
  let writes=0
  setup(t,async()=>{writes++;return new Response('')})
  assert.match((await baijiahaoPage('save',article)).error,/未确认保存/)
  assert.equal(writes,1)
})
test('distinguishes session expiry from denied writing permission',async t=>{
  let status=401
  setup(t,async()=>new Response(null,{status}))
  assert.match((await baijiahaoPage('session',{})).error,/请先登录/)
  status=403
  assert.match((await baijiahaoPage('session',{})).error,/HTTP 403/)
})
test('uploads a clipboard image as multipart and requires a hosted image receipt',async t=>{
  let accepted=true
  setup(t,async(path,options)=>{
    assert.equal(path,'/pcui/picture/uploadproxy')
    assert.equal(options.body.get('media').type,'image/png')
    assert.equal(await options.body.get('media').text(),'a')
    return Response.json({errno:0,errmsg:'success',ret:accepted?{https_url:'https://example.org/photo.png'}:{}})
  })
  const img={data:'data:image/png;base64,YQ=='}
  assert.deepEqual(await baijiahaoPage('upload',img),{url:'https://example.org/photo.png'})
  accepted=false
  assert.match((await baijiahaoPage('upload',img)).error,/未返回已上传图片/)
})
test('a session expiring between upload and save allows login and retry',async t=>{
  setup(t,async()=>new Response(null,{status:401}))
  assert.equal((await baijiahaoPage('save',article)).error,'请先登录百家号后继续分发')
})
test('read-only recovery opens only the saved article and performs no uploads or writes',async t=>{
  const opened=[],actions=[],url=writer+'&article_id=9876543210987654321'
  globalThis.chrome={
    tabs:{query:async()=>[],create:async options=>{opened.push(options);return {id:1}},get:async()=>({status:'complete',url}),remove:async()=>{}},
    scripting:{executeScript:async({args})=>{actions.push(args[0]);return [{result:{ready:true}}]}}
  }
  t.after(()=>delete globalThis.chrome)
  const result=await baijiahaoDraft({...article,receiptId:'9876543210987654321',verifyOnly:true},()=>{})
  assert.deepEqual(result,{url})
  assert.deepEqual(opened,[{url,active:false}])
  assert.deepEqual(actions,['verify'])
})

for(const scenario of ['transient','switched','denied','outage']){
  test('Baijiahao read-only identity check on a numbered draft: '+scenario,async t=>{
    const owner=await imageDigest('baijiahao:42')
    const id='1885257894128000012',url=writer+'&article_id='+id
    const actions=[]
    t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
    globalThis.chrome={
      storage:{local:{get:async k=>({[k]:owner})}},
      tabs:{query:async()=>[],create:async opts=>{assert.equal(opts.url,url);return {id:1}},
        get:async()=>({status:'complete',url}),remove:async()=>{}},
      scripting:{executeScript:async({args:[action,payload]})=>{
        actions.push(action)
        if(action==='verify')return [{result:{ready:true}}]
        assert.equal(action,'session')
        assert.equal(payload.readOnly,true)
        assert.equal(payload.receiptId,id)
        if(scenario==='denied')return [{result:{error:'百家号请求失败（HTTP 403）'}}]
        if(actions.length===1||scenario==='outage')return [{result:{error:'百家号请求失败（HTTP 504）'}}]
        return [{result:{account:scenario==='switched'?'99':'42'}}]
      }}
    }
    t.after(()=>delete globalThis.chrome)
    const result=await baijiahaoDraft({...article,receiptId:id,taskId:'read',verifyOnly:true},()=>{})
    assert.equal(result.url,url)
    if(scenario==='transient')assert.deepEqual(result,{url})
    else assert.match(result.verificationWarning,scenario==='switched'?/账号已切换/:scenario==='denied'?/403/:/504/)
    assert.deepEqual(actions,scenario==='denied'?['session']:scenario==='transient'?['session','session','verify','session']:['session','session'])
  })
}

test('a hidden existing Baijiahao editor can recover in a fresh read-only tab without closing the original',async t=>{
  const id='1885257894128000013',url=writer+'&article_id='+id
  const closed=[],opened=[]
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.chrome={
    tabs:{query:async()=>[{id:1,url}],create:async opts=>{opened.push(opts);return {id:2}},
      get:async()=>({status:'complete',url}),remove:async i=>closed.push(i)},
    scripting:{executeScript:async({target,args:[action,payload]})=>{
      assert.equal(action,'verify')
      assert.equal(payload.id,id)
      assert.equal(payload.existing,target.tabId===1)
      return [{result:target.tabId===1?{hiddenTitle:true,pending:'后台未加载标题栏'}:{ready:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const result=await baijiahaoDraft({...article,receiptId:id,verifyOnly:true},()=>{})
  assert.deepEqual(result,{url})
  assert.deepEqual(opened,[{url,active:false}])
  assert.deepEqual(closed,[2])
})

test('reads an editable body inside an unnamed iframe and detects a flattened heading',async t=>{
  setup(t,()=>assert.fail('render verification must not send a request'))
  location.searchParams.set('article_id','234')
  const heading={tagName:'H2',textContent:'第二节'}
  const code={tagName:'PRE',textContent:'const ok = true'}
  const blocks=[heading,code]
  const stored=[...blocks]
  const editable={isContentEditable:true,textContent:blocks.map(el=>el.textContent).join(''),querySelectorAll:q=>q==='img[src]'?[]:stored}
  const title={isContentEditable:true,textContent:article.title,matches:()=>false}
  globalThis.document={
    createElement:()=>({content:{childNodes:blocks,querySelectorAll:q=>q==='img'?[]:blocks}}),
    querySelectorAll:q=>q==='iframe'?[{contentDocument:{body:editable,querySelectorAll:s=>s.includes('news-title-input')?[title]:[]}}]:[]
  }
  assert.deepEqual(await baijiahaoPage('verify',{...article,id:'234'}),{ready:true})
  stored[0]={...heading,tagName:'H1'}
  const result=await baijiahaoPage('verify',{...article,id:'234'})
  assert.equal(result.ready,false)
  assert.match(result.pending,/层级/)
})

test('reads a ready editor while unrelated resources are still loading',async t=>{
  const url=writer+'&article_id=12345',actions=[]
  globalThis.chrome={
    tabs:{query:async()=>[],create:async()=>({id:7}),get:async()=>({status:'loading',url}),remove:async()=>{}},
    scripting:{executeScript:async({args})=>{
      if(!args)return [{result:true}]
      actions.push(args[0]);return [{result:{ready:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  assert.deepEqual(await baijiahaoDraft({...article,receiptId:'12345',verifyOnly:true},()=>{}),{url})
  assert.deepEqual(actions,['verify'])
})

for(const scenario of ['delayed','blocked','changed','slow image']){
  test('Baijiahao readback after one save, '+scenario,async t=>{
    const id='1884700000000000011',url=writer+'&article_id='+id
    const visits=[],closed=[],operations=[],progress=[]
    const hidden={ready:false,loading:true,hiddenTitle:true,pending:'后台未加载标题栏'}
    t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
    globalThis.chrome={
      tabs:{
        create:async opts=>{visits.push(opts);return {id:visits.length}},
        get:async i=>({status:'complete',url:visits[i-1].url}),
        remove:async i=>closed.push(i)
      },
      scripting:{executeScript:async({args:[action],target})=>{
        operations.push(action)
        if(action==='session')return [{result:{ready:true}}]
        if(action==='save')return [{result:{id}}]
        assert.equal(action,'verify')
        if(scenario==='changed')return [{result:{formatMismatch:true,pending:'第 1 个代码块的换行或缩进与原稿不符'}}]
        if(scenario==='slow image')return [{result:{loading:true,pending:'正文图片已读到 0/1 张'}}]
        return [{result:scenario==='delayed'&&target.tabId===3?{ready:true}:hidden}]
      }}
    }
    t.after(()=>delete globalThis.chrome)
    const receipts=[]
    const result=await baijiahaoDraft({...article,html:'<p>模拟数据</p>'},p=>progress.push(p),async n=>receipts.push(n))
    assert.equal(result.url,url)
    assert.deepEqual(receipts,[id])
    assert.equal(operations.filter(action=>action==='save').length,1)
    const retried=scenario==='delayed'||scenario==='blocked'
    assert.deepEqual(visits,(retried?[writer,url,url]:[writer,url]).map(url=>({url,active:false})))
    assert.deepEqual(closed,retried?[1,2,3]:[1,2])
    assert.equal(progress.includes(97),retried)
    if(scenario==='delayed')assert.equal(result.verificationWarning,undefined)
    else assert.match(result.verificationWarning,scenario==='blocked'?/标题栏/:scenario==='changed'?/代码块/:/0\/1/)
  })
}

test('reuses only the matching article tab and never closes or changes it',async t=>{
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  const id='1880000000000000001',url=writer+'&article_id='+id
  const tabs=[{id:1,url:writer+'&article_id=1880000000000000002',active:true},{id:2,url,discarded:true},{id:3,url,active:true}]
  const actions=[]
  let queries=0
  globalThis.chrome={
    tabs:{query:async()=>++queries<=3?tabs.slice(0,2):tabs,get:async id=>({...tabs.find(tab=>tab.id===id),status:'complete'})},
    scripting:{executeScript:async({target,args})=>{actions.push([target.tabId,args[0],args[1].id]);return [{result:{ready:true}}]}}
  }
  t.after(()=>delete globalThis.chrome)
  const check=()=>baijiahaoDraft({...article,receiptId:id,verifyOnly:true,openOnly:true},()=>{})
  assert.deepEqual(await check(),{url})
  assert.equal(queries,4)
  assert.deepEqual(actions,[[3,'verify',id]])
  tabs.pop()
  const pending=await check()
  assert.equal(pending.url,url)
  assert.match(pending.verificationWarning,/未找到已打开/)
  assert.equal(actions.length,1)
})

test('stops inspecting an editor if the user navigates to another draft',async t=>{
  setup(t,()=>assert.fail('unexpected network request'))
  location.searchParams.set('article_id','345')
  assert.match((await baijiahaoPage('verify',{...article,id:'234'})).error,/指定稿件/)
})

test('does not confuse the title or a partial body with the full article',async t=>{
  setup(t,()=>assert.fail('unexpected network request'))
  location.searchParams.set('article_id','999')
  const blocks=[{textContent:'百家号'},{textContent:'正文'}]
  const title={textContent:article.title}
  const images=[{src:'https://example.com/one',complete:true,naturalWidth:160}]
  const body={textContent:'百家号正文',querySelectorAll:q=>q==='img[src]'?images:[]}
  const partial={textContent:'百家号'}
  document.createElement=()=>({content:{childNodes:blocks,querySelectorAll:q=>q==='img'?[{}]:[]}})
  document.querySelectorAll=q=>q==='iframe'?[]:q.includes('news-title-input')?[title]:[title,partial,body]
  const check=()=>baijiahaoPage('verify',{...article,id:'999'})
  assert.deepEqual(await check(),{ready:true})
  images[0].complete=false
  images[0].loading='lazy'
  assert.match((await check()).pending,/0\/1/)
  assert.equal(images[0].loading,'eager')
  images[0].complete=true
  images[0].naturalWidth=0
  assert.match((await check()).pending,/0\/1/)
  body.textContent='正文百家号'
  assert.match((await check()).pending,/顺序/)
})

test('a successful save is checkpointed before readback and survives an editor failure',async t=>{
  const id='1234567890123456789',url=writer+'&article_id='+id
  let current,checkpoint
  const steps=[]
  globalThis.chrome={
    tabs:{create:async opts=>{current=opts.url;return {id:1}},get:async()=>({status:'complete',url:current}),remove:async()=>{}},
    scripting:{executeScript:async({args:[action,platform]})=>{
      if(platform==='baijiahao'){
        assert.equal(action,article.html)
        steps.push('layout')
        return [{result:'<h3>1.1 第二节</h3><pre>const ok = true</pre>'}]
      }
      if(action==='save'||action==='verify')assert.match(platform.html,/^<h3>1\.1 /)
      steps.push(action)
      return [{result:action==='save'?{id}:action==='verify'?{error:'编辑页加载失败'}:{ready:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const result=await baijiahaoDraft({...article,cover:'image',coverFirst:false,
    html:'<p><img alt="文章封面" src="image"></p>'+article.html,images:[{marker:'image',source:'unused'}]},()=>{},async (value,saved)=>{steps.push('persist');checkpoint=[value,saved.url]})
  assert.deepEqual(steps,['session','layout','save','persist','verify'])
  assert.deepEqual(checkpoint,[id,url])
  assert.deepEqual(result,{url,numbered:true,verificationWarning:'编辑页加载失败'})
})

test('verifying an existing draft with a cover never uploads or rewrites the cover',async t=>{
  const id='991',url=writer+'&article_id='+id
  const calls=[]
  globalThis.chrome={
    tabs:{query:async()=>[{id:44,url}],get:async()=>({url,status:'complete'})},
    scripting:{executeScript:async({args})=>{calls.push(args[0]);return [{result:{ready:true}}]}}
  }
  t.after(()=>delete globalThis.chrome)
  const result=await baijiahaoDraft({...article,verifyOnly:true,receiptId:id,cover:'marker',savedCoverPlacement:'native'},()=>{})
  assert.deepEqual(calls,['verify'])
  assert.deepEqual(result,{url})
})
