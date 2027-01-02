import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {test} from 'node:test'
import {onCtoPageLoaded,clearCtoWindow,queueCto} from '../extension/ctoWait.js'
import {enqueueDelivery} from '../extension/deliveryQueue.js'
import {communityDraft} from '../extension/communityDraft.js'
import {deliveryStatus,startDelivery} from '../extension/deliveryJobs.js'
import {readCtoBlock} from '../extension/ctoAccess.mjs'
import {saveCtoDraft} from '../extension/save51cto.js'
import {uploadCto} from '../extension/upload51cto.js'

for(const change of ['?did=17','?blog_id=20','hidden','/creative-center/draft']){
  test('51CTO rechecks the visible new editor after mounting before consuming a wait: '+change,async()=>{
    const location=new URL('https://blog.51cto.com/blogger/publish')
    let mounted=false
    const document={visibilityState:'visible',querySelector:selector=>
      mounted?(selector.startsWith('meta')?{content:'token'}:{maxLength:100}):null}
    const call=runInNewContext('('+saveCtoDraft.toString()+')',{
      location,document,URL,URLSearchParams,
      performance:{timeOrigin:42,getEntriesByType:()=>[{type:'navigate',transferSize:4096,responseStatus:200}]},
      setTimeout:resolve=>{
        mounted=true
        if(change==='hidden')document.visibilityState='hidden'
        else location.href=new URL(change,location).href
        queueMicrotask(resolve)
      },
    })
    const result=await call('resumeReady','')
    assert.equal(mounted,true)
    assert.equal(result.loadedAt,undefined)
  })
}

for(const query of ['?source=x&did=27','?blog%5Fid=31']){
  test('51CTO stops upload and save if the same document restores a previous article '+query,async()=>{
    let requests=0
    const location=new URL('https://blog.51cto.com/blogger/publish/')
    const context={location,URL,URLSearchParams,AbortSignal,
      document:{querySelector:s=>s.startsWith('meta')?{content:'fixture'}:{maxLength:100}},
      fetch:async()=>{requests++;return Response.json({status:1,data:{did:17}})}}
    const save=runInNewContext('('+saveCtoDraft.toString()+')',context)
    const upload=runInNewContext('('+uploadCto.toString()+')',context)
    assert.equal((await save('ready','测试')).ready,true)
    location.search=query
    const ready=await save('ready','测试')
    const image=await upload('data:image/png;base64,AQ==',0)
    const result=await save('save','测试','正文')
    assert.equal(requests,0)
    for(const stop of [ready,image,result])assert.match(stop.error,/新文章写作页/)
  })
}

test('51CTO stops before requesting upload configuration if signing restores a draft',async()=>{
  const location=new URL('https://blog.51cto.com/blogger/publish')
  const requests=[]
  const upload=runInNewContext('('+uploadCto.toString()+')',{
    location,URL,URLSearchParams,AbortSignal,File,atob,crypto,
    fetch:async path=>{
      requests.push(path)
      location.search='?did=17'
      return Response.json({code:0,data:{sign:'fixture'}})
    },
  })
  const image=await upload('data:image/png;base64,AQ==',0)
  assert.deepEqual(requests,['/getUploadSign'])
  assert.match(image.error,/新文章写作页/)
})

for(const [stage,reply,valid=false] of [
  ['sign',{errorCode:429}],['config',{ok:false}],['config',{statusCode:'503'}],
  ['legacy',{status:'false'}],['legacy',{errCode:1}],['legacy',{ok:false}],
  ['storage',{success:false}],['storage',{code:403}],['legacy',{},true],['storage',{},true],
  ['sign',{errors:{file:'fixture'}}],['config',{errno:'503'}],['sign',{data:{sign:'fixture',err_no:12}}],
  ['config',{error_code:500}],['legacy',{errors:['fixture']}],['legacy',{error_code:403}],
  ['legacy',{error:{},errors:[]},true],['storage',{errors:{}},true],['storage',{error_code:503}],
  ['storage',{errors:{detail:'fixture'}}],['storage',{Error:{Code:'Timeout'}}]
])test('51CTO / check the response before continuing from '+stage+' '+JSON.stringify(reply),async()=>{
  const location=new URL('https://blog.51cto.com/blogger/publish')
  const document={scripts:[{textContent:"sign = 'fixture'"}]}
  const requests=[]
  const upload=runInNewContext('('+uploadCto.toString()+')',{
    location,document,URL,URLSearchParams,AbortSignal,FormData,File,atob,crypto,
    fetch:async path=>{
      requests.push(path)
      if(path==='/getUploadSign')return stage==='legacy'?new Response(null,{status:404}):
        Response.json({code:0,status:0,data:{sign:'local'},...stage==='sign'?reply:{}})
      if(path==='/getUploadConfig')return Response.json({code:0,data:{url:'https://blog.51cto.com/put',
        fields:{key:'a/b.png',policy:'fixture','x-amz-signature':'fixture'}},...stage==='config'?reply:{}})
      if(path.startsWith('https://upload.51cto.com/'))return Response.json({status:true,data:'/a/b.png',...reply})
      if(path==='https://blog.51cto.com/put')return Response.json(reply)
      throw Error('unexpected route')
    }
  })
  const result=await upload('data:image/png;base64,QQ==',0)
  if(valid){
    assert.equal(result.url,'https://'+(stage==='legacy'?'s4':'s2')+'.51cto.com/a/b.png',JSON.stringify(result))
  }else{
    assert.equal(result.url,undefined)
    assert.match(result.error,/51CTO 第 1 张图片/)
    assert.doesNotMatch(result.error,/fixture|Timeout|\/a\/b\.png/)
  }
  assert.equal(requests.length,{sign:1,config:2,legacy:2,storage:3}[stage])
})

for(const stage of ['sign','legacy','config','storage'])test('51CTO / refuse redirects during '+stage,async()=>{
  const seen=[]
  const upload=runInNewContext('('+uploadCto.toString()+')',{
    location:new URL('https://blog.51cto.com/blogger/publish'),document:{scripts:[{textContent:"sign='fixture'"}]},
    URL,URLSearchParams,AbortSignal,FormData,File,atob,crypto,
    fetch:async(path,options)=>{
      seen.push(options.redirect)
      if(path==='/getUploadSign'&&stage==='legacy')return new Response(null,{status:404})
      const name=path==='/getUploadSign'?'sign':path==='/getUploadConfig'?'config':
        path.startsWith('https://upload.51cto.com/')?'legacy':'storage'
      const response=Response.json({code:0,data:name==='legacy'?'/a/b.png':{sign:'fixture',url:'https://blog.51cto.com/put',
        fields:{key:'a/b.png',policy:'fixture','x-amz-signature':'fixture'}}})
      if(stage===name)Object.defineProperty(response,'redirected',{value:true})
      return response
    }
  })
  const result=await upload('data:image/png;base64,QQ==',0)
  assert.equal(result.url,undefined)
  assert.deepEqual(seen,Array(({sign:1,config:2,legacy:2,storage:3})[stage]).fill('error'))
})

function area(){
  const data={}
  return {
    get:async key=>key===null?structuredClone(data):{[key]:structuredClone(data[key])},
    getBytesInUse:async key=>Object.hasOwn(data,key)?JSON.stringify(data[key]).length:0,
    set:async values=>Object.assign(data,structuredClone(values)),
    remove:async keys=>{for(const key of [keys].flat())delete data[key]},
  }
}

function fixture(attempt){
  const origin='http://localhost:5176', windowId=7
  const entry='https://blog.51cto.com/blogger/publish'
  const message={platform:'51cto',taskId:'waiting',title:'测试',markdown:'## 小节\n正文',images:[],attempt}
  const tab={id:24,windowId,url:entry,active:true}
  const state={status:567,fromCache:false,opened:0,writes:0,loadedAt:Date.now()}
  globalThis.chrome={storage:{local:area(),session:area()},tabs:{
    create:async()=>{state.opened++;return {id:8}},
    get:async id=>id===tab.id?{...tab}:{id,url:entry},remove:async id=>assert.equal(id,8),
  },scripting:{executeScript:async({func,args,target})=>{
    const document={visibilityState:'visible',querySelector:s=>s.startsWith('meta')?{content:'fixture'}:{maxLength:100}}
    if(func===readCtoBlock)return [{result:state.status===567?'51CTO 站点防护拦截写作页（HTTP 567）。本次正文尚未写入。':null}]
    assert.equal(func,saveCtoDraft)
    if(args[0]==='save'){
      assert.equal(target.tabId,24)
      assert.deepEqual(target.documentIds,['new-document'])
    }
    const fn=runInNewContext('('+func.toString()+')',{
      document,location:new URL(entry),URL,URLSearchParams,AbortSignal,
      performance:{timeOrigin:state.loadedAt,getEntriesByType:()=>[{type:'navigate',transferSize:state.fromCache?0:512,responseStatus:state.status}]},
      fetch:async(path,{body})=>{
        assert.equal(path,'/blogger/draft');assert.equal(body.get('content'),message.markdown)
        state.writes++;return Response.json({status:1,data:{did:'54321'}})
      },
    })
    return [{documentId:'new-document',result:await fn(...args)}]
  }}}
  const resume=(job,writer)=>startDelivery(job.message,job.origin,(msg,report)=>communityDraft(msg,report,writer),{resume:true})
  return {tab,state,message,origin,
    async start(){
      await startDelivery(message,origin,communityDraft,{windowId})
      await new Promise(resolve=>setImmediate(resolve))
    },
    status:()=>deliveryStatus(message,origin),
    load:(page=tab)=>onCtoPageLoaded(page,resume),
    cancel:()=>startDelivery(message,origin,communityDraft,{cancelWait:true}),
  }
}

async function waitingEditor(){
  const f=fixture('attempt')
  await f.start()
  assert.equal((await f.status()).result.waitForEditor,true)
  f.state.status=200
  f.state.loadedAt=Date.now()+100
  return f
}

for(const change of ['window','inactive','pending','editor','closed']){
  test('51CTO keeps the handoff queued when the writer changes during mounting: '+change,async()=>{
    const f=await waitingEditor()
    const read=chrome.scripting.executeScript
    let changed=false
    chrome.scripting.executeScript=async request=>{
      const result=await read(request)
      if(request.args[0]==='resumeReady')changed=true
      return result
    }
    const get=chrome.tabs.get
    chrome.tabs.get=async id=>{
      const tab=await get(id)
      if(!changed)return tab
      if(change==='closed')throw Error('Tab closed')
      if(change==='window')return {...tab,windowId:91}
      if(change==='inactive')return {...tab,active:false}
      if(change==='pending')return {...tab,pendingUrl:tab.url+'?did=1'}
      return {...tab,url:tab.url+'?did=1'}
    }
    await f.load()
    assert.equal(changed,true)
    assert.equal(f.state.writes,0)
    assert.equal((await f.status()).result.waitForEditor,true)
    chrome.tabs.get=get
    await f.load()
    assert.equal(f.state.writes,1)
  })
}

test('51CTO does not consume a replaced handoff with the same task and attempt',async()=>{
  const f=await waitingEditor()
  const read=chrome.scripting.executeScript
  const key='delivery:'+f.origin+':51cto:'+f.message.taskId
  chrome.scripting.executeScript=async request=>{
    const result=await read(request)
    if(request.args[0]==='resumeReady'){
      await clearCtoWindow(f.tab.windowId)
      await queueCto(key,f.origin,21,{...f.message,title:'另一窗口'})
    }
    return result
  }
  await f.load()
  assert.equal(f.state.writes,0)
  const current=await chrome.storage.session.get(null)
  assert.equal(current['cto-wait:'+key].windowId,21)
  assert.equal((await f.status()).result.waitForEditor,true)
})

test('closing the old window cannot remove a newly queued 51CTO job from another window',async()=>{
  const f=await waitingEditor()
  const key='delivery:'+f.origin+':51cto:'+f.message.taskId
  const session=chrome.storage.session
  const get=session.get
  const snapshot=Promise.withResolvers(),release=Promise.withResolvers()
  session.get=async name=>{
    const value=await get(name)
    if(name===null){
      snapshot.resolve()
      await release.promise
    }
    return value
  }
  const closing=clearCtoWindow(f.tab.windowId)
  await snapshot.promise
  const queued=queueCto(key,f.origin,21,f.message)
  await new Promise(resolve=>setImmediate(resolve))
  release.resolve()
  await Promise.all([closing,queued])
  assert.equal((await get(null))['cto-wait:'+key]?.windowId,21)
})

test('a failed 51CTO handoff leaves unrelated tasks in the window runnable',async()=>{
  const f=await waitingEditor()
  const key='delivery:'+f.origin+':51cto:another'
  await queueCto(key,f.origin,f.tab.windowId,{...f.message,taskId:'another'})
  const attempts=[]
  await onCtoPageLoaded(f.tab,async job=>{
    attempts.push(job.message.taskId)
    if(job.message.taskId==='waiting')throw Error('local receipt unavailable')
  }).catch(()=>{})
  assert.deepEqual(attempts,['waiting','another'])
})

test('a 51CTO handoff shares the per-platform queue with normal delivery and honors cancellation while waiting',async()=>{
  const f=await waitingEditor()
  const gate=Promise.withResolvers()
  const held=enqueueDelivery('51cto',()=>{},()=>gate.promise)
  const pending=f.load()
  try{
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(f.state.writes,0)
    await f.cancel()
  }finally{
    gate.resolve()
    await held
    await pending
  }
  assert.equal(f.state.writes,0)
  assert.deepEqual(await chrome.storage.session.get(null),{})
})

test('a 51CTO handoff pins the live document after waiting for a previous upload',async()=>{
  const f=await waitingEditor()
  const gate=Promise.withResolvers()
  const held=enqueueDelivery('51cto',()=>{},()=>gate.promise)
  let documentId='before-reload'
  const read=chrome.scripting.executeScript
  chrome.scripting.executeScript=async request=>{
    const [page]=await read(request)
    return [{...page,documentId}]
  }
  const claims=[]
  const pending=onCtoPageLoaded(f.tab,async(_job,writer)=>claims.push(writer.documentId))
  await new Promise(resolve=>setImmediate(resolve))
  documentId='after-reload'
  gate.resolve()
  await held
  await pending
  assert.deepEqual(claims,['after-reload'])
})

test('51CTO never submits from a writer moved to a different window after readiness',async()=>{
  const f=await waitingEditor()
  const read=chrome.scripting.executeScript
  chrome.scripting.executeScript=async request=>{
    const result=await read(request)
    if(request.args[0]==='ready')f.tab.windowId=91
    return result
  }
  await f.load()
  assert.equal(f.state.writes,0)
  assert.match((await f.status()).result.error,/窗口/)
})

test('a visible 51CTO block while navigation is pending waits without writing',async t=>{
  const f=fixture()
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  chrome.tabs.get=async()=>({url:f.tab.url,pendingUrl:f.tab.url,status:'loading'})
  await f.start()
  assert.equal((await f.status()).result.waitForEditor,true)
  assert.equal(f.state.writes,0)
})

test('before-write 567 waits, a fresh allowed editor resumes the original task exactly once',async()=>{
  const f=fixture()
  await f.start()
  assert.equal((await f.status()).result.waitForEditor,true)
  await f.load()
  f.state.status=200
  f.state.loadedAt=1
  await f.load()
  f.state.loadedAt=Date.now()+1
  f.state.fromCache=true
  await f.load()
  f.state.fromCache=false
  await f.load({...f.tab,windowId:9})
  await f.load({...f.tab,active:false})
  await f.load({...f.tab,url:f.tab.url+'?did=45'})
  assert.equal(f.state.writes,0)
  await Promise.all([f.load(),f.load()])
  await f.load()
  assert.equal(f.state.opened,1)
  assert.equal(f.state.writes,1)
  assert.equal((await f.status()).result.url,'https://blog.51cto.com/blogger/draft/54321')
})

test('an old 51CTO tab cannot cancel or consume another waiting attempt',async()=>{
  const f=fixture('new')
  await f.start()
  const waiting=await f.status()
  assert.equal(waiting.attempt,'new')
  assert.equal(waiting.result.waitForEditor,true)
  const stale={...f.message,attempt:'old'}
  const unexpected=()=>assert.fail('must not submit from a stale callback')
  await assert.rejects(startDelivery(stale,f.origin,unexpected,{cancelWait:true}),/等待任务已更新/)
  await assert.rejects(startDelivery({...f.message,lookupOnly:true},f.origin,unexpected,{cancelWait:true}),/等待任务已更新/)
  await startDelivery(stale,f.origin,unexpected,{resume:true})
  await startDelivery({...f.message,verifyOnly:true},f.origin,unexpected,{resume:true})
  assert.deepEqual(await f.status(),waiting)
  assert.equal(f.state.writes,0)
  await f.cancel()
  const stopped=await f.status()
  assert.equal(stopped.attempt,'new')
  assert.equal(stopped.result.waitForEditor,undefined)
  assert.deepEqual(await chrome.storage.session.get(null),{})
})

for(const end of ['cancel','close window']){
  test(end+' discards a waiting manuscript before a later navigation',async()=>{
    const f=fixture()
    await f.start()
    assert.equal((await f.status()).result.waitForEditor,true)
    if(end==='cancel')await f.cancel()
    else await clearCtoWindow(f.tab.windowId)
    f.state.status=200;f.state.loadedAt=Date.now()+1
    await f.load()
    assert.equal((await f.status()).result.waitForEditor,undefined)
    assert.deepEqual(await chrome.storage.session.get(null),{})
    assert.equal(f.state.writes,0)
  })
}

test('a previous unconfirmed save queues only a read-only lookup and never writes on editor navigation',async()=>{
  const f=fixture(),origin='http://localhost:5176'
  const message={platform:'51cto',taskId:'legacy',title:'旧任务',markdown:'## 已有稿件',images:[],verifyOnly:true}
  const key='delivery:'+origin+':51cto:legacy'
  const error='平台拒绝访问草稿箱（HTTP 567），尚未确认保存，请核对平台草稿箱'
  await chrome.storage.local.set({[key]:{result:{error},needsCheck:true}})
  const unexpected=()=>assert.fail('must not resubmit')
  await startDelivery(message,origin,unexpected,{windowId:f.tab.windowId})
  const result=await deliveryStatus(message,origin)
  assert.equal(result.result.lookupOnly,true)
  await onCtoPageLoaded(f.tab,unexpected)
  const list=new URL('https://blog.51cto.com/creative-center/draft')
  const draft='https://blog.51cto.com/blogger/draft/54321'
  let matched=0,reopened=0
  chrome.tabs.create=async({url,active})=>{assert.equal(url,draft);assert.equal(active,false);reopened++;return {id:30}}
  chrome.tabs.get=async id=>({...f.tab,id,url:id===30?draft:list.href})
  chrome.tabs.remove=async id=>assert.equal(id,30)
  chrome.scripting.executeScript=async({func,args,target})=>{
    if(func===readCtoBlock)return [{result:null}]
    if(func===saveCtoDraft){
      assert.deepEqual(args,['listReady',''])
      const fn=runInNewContext('('+func.toString()+')',{location:list,URL,URLSearchParams,document:{visibilityState:'visible'},
        performance:{timeOrigin:Date.now()+1,getEntriesByType:()=>[{type:'navigate',responseStatus:200,transferSize:800}]}})
      return [{documentId:'list-doc',result:await fn(...args)}]
    }
    if(func.name==='findSavedLink'){
      assert.deepEqual(target.documentIds,['list-doc'])
      assert.deepEqual(args,[message.title])
      matched++;return [{result:{url:draft}}]
    }
    assert.equal(args[1],'verify')
    assert.equal(args[3],message.markdown)
    return [{result:{verified:true}}]
  }
  await onCtoPageLoaded({...f.tab,url:list.href},(job,doc)=>startDelivery(job.message,job.origin,
    (msg,report)=>communityDraft(msg,report,doc),{resume:true}))
  assert.equal((await deliveryStatus(message,origin)).result.url,draft)
  assert.equal(matched,1)
  assert.equal(reopened,1)
  assert.equal(f.state.writes,0)
})
