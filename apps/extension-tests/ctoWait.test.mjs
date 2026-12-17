import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {test} from 'node:test'
import {onCtoPageLoaded,clearCtoWindow} from '../extension/ctoWait.js'
import {communityDraft} from '../extension/communityDraft.js'
import {deliveryStatus,startDelivery} from '../extension/deliveryJobs.js'
import {readCtoBlock} from '../extension/ctoAccess.mjs'
import {saveCtoDraft} from '../extension/save51cto.js'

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
    get:async id=>({id,url:entry}),remove:async id=>assert.equal(id,8),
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
  chrome.tabs.get=async id=>({id,url:id===30?draft:list.href})
  chrome.tabs.remove=async id=>assert.equal(id,30)
  chrome.scripting.executeScript=async({func,args,target})=>{
    if(func===readCtoBlock)return [{result:null}]
    if(func===saveCtoDraft){
      assert.deepEqual(args,['listReady',''])
      const fn=runInNewContext('('+func.toString()+')',{location:list,URL,document:{visibilityState:'visible'},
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
