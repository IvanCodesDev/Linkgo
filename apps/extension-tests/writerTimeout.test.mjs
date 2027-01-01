import assert from 'node:assert/strict'
import test from 'node:test'
import {aliyunDraft} from '../extension/aliyunDraft.js'
import {wechatDraft,uncertain} from '../extension/wechat.js'
import {draftDocumentReady} from '../extension/draftTabs.js'
import {communityDraft} from '../extension/communityDraft.js'
import {checkJuejin,saveJuejin,recoverJuejin} from '../extension/juejinDraft.js'

const article={taskId:'suspended',title:'树荫下的长椅',html:'<p>正文</p>',markdown:'正文',images:[]}
const photo={...article,cover:'photo',html:'<p><img src="photo"></p>',markdown:'![](photo)',
  images:[{marker:'photo',source:'data:image/png;base64,QUJD'}]}
const silent=()=>{}

// The page has accepted the injected script, but even the timer inside it
// has stopped. The only clock we advance here belongs to the worker.
function fixture(t,blocked,options={}){
  const calls=[],removed=[],pages=[],data={}
  const arrival=Promise.withResolvers()
  const schedule=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  t.mock.method(AbortSignal,'timeout',ms=>{
    const timer=new AbortController()
    assert.ok(ms>=2000&&ms<=180000)
    setImmediate(()=>timer.abort())
    return timer.signal
  })
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  globalThis.chrome={
    storage:{local:{
      async get(){return structuredClone(data)},
      async set(record){Object.assign(data,structuredClone(record))},
      async remove(key){delete data[key]}
    }},
    tabs:{
      async create({url,active}){
        assert.equal(active,false)
        if(url==='https://mp.weixin.qq.com/')url+='cgi-bin/home?token=88'
        const tab={url,id:pages.length+1,status:blocked==='probe'&&!pages.length?'loading':'complete'}
        pages.push(tab)
        return {...tab}
      },
      async get(id){return {...pages[id-1]}},
      async update(id,opts){Object.assign(pages[id-1],opts)},
      async remove(id){removed.push(id)},
      async query(){return []}
    },
    scripting:{async executeScript({target,func,args=[]}){
      const {tabId}=target
      const page=pages[tabId-1]
      const action=func.name==='aliyunEditorRequest'?args[0]:
        func.name==='saveCtoDraft'?args[0]:
        func.name==='uploadCto'?'image':
        func.name==='readCtoBlock'?'block':
        func.name==='markdownForm'?args[1]:
        func.name==='findSavedLink'?'link':
        func.name==='openTencentCard'?'lookup':
        func.name==='uploadImage'?args[0]===null?'identity':'image':
        func.name==='saveArticle'?'save':
        func.name==='inspectEditor'?'editor':
        func.name==='readJuejinEditor'?'readback':
        func.name==='fillJuejinEditor'?'fill':
        func.name==='watchExcerpt'?'excerpt':
        page.url.includes('/creator/content/')?'list':page.status==='loading'?'probe':'home'
      calls.push(action)
      if(action==='imageReceipt'&&blocked==='image')return arrival.promise
      if(action===blocked&&(options.always||calls.filter(a=>a===action).length===1))return arrival.promise
      const account=options.switch&&tabId>1?'second':'first'
      const frame=result=>[{documentId:'doc'+tabId,result}]
      switch(action){
        case 'block':return frame(null)
        case 'ready':return frame({ready:true,account})
        case 'verify':return frame({verified:true,account})
        case 'link':return frame({})
        case 'identity':return frame(account)
        case 'home':return frame(page.url)
        case 'probe':return frame(page.status==='loading'?true:{account})
        case 'lookup':return frame({missing:true})
        case 'editor':return frame(true)
        case 'session':return frame({account})
        case 'image':return frame({image:'https://cdn.example/img',status:200,code:0,cdnUrl:'https://cdn.example/img',fileId:'7'})
        case 'save':return frame({id:'71',mediaId:'71',code:0,ok:true})
        case 'list':return frame([])
        default:throw Error('unexpected '+action)
      }
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  async function bounded(operation){
    let watchdog
    try{
      return await Promise.race([operation,new Promise((_,reject)=>{
        watchdog=schedule(()=>reject(Error('任务仍在等待页面回执')),700)
      })])
    }finally{clearTimeout(watchdog)}
  }
  function cleaned(){
    assert.deepEqual([...removed].sort((a,b)=>a-b),pages.map(p=>p.id))
    arrival.resolve([{documentId:'doc1',result:{id:'999',account:'first',mediaId:'999',code:0,ok:true}}])
  }
  return {calls,pages,data,bounded,cleaned}
}

for(const [platform,stages] of [['51cto',['block','ready','image','save']],['tencent',['ready','image','excerpt','write']]]){
  for(const stage of stages)test(platform+' stops at a suspended '+stage+' and releases its tab',async t=>{
    const f=fixture(t,stage)
    const saving=['save','write'].includes(stage)
    const message={...(stage==='image'?photo:article),platform,excerpt:stage==='excerpt'?'摘要':''}
    const operation=communityDraft(message,silent)
    await assert.rejects(f.bounded(operation),saving?/核对平台草稿箱/:/未响应|超时/)
    f.cleaned()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(f.pages.length,stage==='write'?2:1)
    if(stage==='write')assert.deepEqual(f.calls.slice(-2),['probe','lookup'])
    assert.equal(f.calls.filter(a=>a==='image').length,Number(stage==='image'))
    assert.equal(f.calls.filter(a=>a==='imageReceipt').length,Number(platform==='tencent'&&stage==='image'))
    assert.equal(f.calls.filter(a=>a==='save'||a==='write').length,Number(saving))
    if(platform==='tencent')assert.equal(!!f.data['community:tencent:suspended']?.writing,saving)
  })
  test(platform+' reads the exact saved editor once more after a suspended check',async t=>{
    const f=fixture(t,'verify')
    const url=platform==='tencent'?'https://cloud.tencent.com/developer/article/write-new?draftId=73':'https://blog.51cto.com/blogger/draft/73'
    f.data['community:'+platform+':suspended']={url,urls:[]}
    const result=await f.bounded(communityDraft({...article,platform,verifyOnly:true},silent))
    assert.equal(result.url,url)
    assert.deepEqual(f.pages.map(tab=>tab.url),[url,url])
    assert.deepEqual(f.calls.filter(a=>a!=='block'),['verify','verify'])
    f.cleaned()
  })
}

test('a suspended DOM ready probe does not poll the same frozen document forever',async t=>{
  const f=fixture(t,'probe')
  const current=await chrome.tabs.create({url:'https://example.com/editor',active:false})
  await assert.rejects(f.bounded(draftDocumentReady(1,current,'https://example.com')),e=>e.pageTimeout&&/未响应/.test(e.message))
  assert.deepEqual(f.calls,['probe'])
})

for(const [platform,send,early] of [['Aliyun',aliyunDraft,['probe','session']],['WeChat',wechatDraft,['home','identity','editor']]]){
  for(const stage of early)test(platform+' replaces only the untouched tab on a frozen '+stage,async t=>{
    const f=fixture(t,stage)
    const result=await f.bounded(send(article,silent))
    assert.ok(result.url?.endsWith('edit=71')||result.mediaId==='71')
    assert.equal(f.pages.length,2)
    assert.equal(f.calls.filter(a=>a==='save').length,1)
    f.cleaned()
  })
  test(platform+' releases the worker if all read-only attempts freeze',async t=>{
    const f=fixture(t,early[1],{always:true})
    await assert.rejects(f.bounded(send(article,silent)),/未响应|连接已中断|复查超时/)
    assert.ok(f.pages.length>=2&&f.pages.length<=3)
    assert.ok(!f.calls.includes('save'))
    f.cleaned()
  })
  for(const stage of ['image','save'])test(platform+' never repeats a frozen '+stage+' even with a late reply',async t=>{
    const f=fixture(t,stage)
    const attempts=[]
    await assert.rejects(f.bounded(send(photo,silent,async()=>attempts.push('start'),async()=>attempts.push('rejected'),async()=>attempts.push('accepted'))),
      stage==='image'?/1\/1.*(?:未响应|超时|中断)/:platform==='Aliyun'?/核对平台草稿箱/:e=>e.message===uncertain)
    f.cleaned()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(f.pages.length,1)
    assert.equal(f.calls.filter(a=>a==='image').length,1)
    assert.equal(f.calls.filter(a=>a==='save').length,Number(stage==='save'))
    assert.deepEqual(attempts,stage==='save'&&platform==='WeChat'?['start']:[])
  })
}

test('WeChat does not change accounts while recovering an untouched blank writer',async t=>{
  const f=fixture(t,'editor',{switch:true})
  await assert.rejects(f.bounded(wechatDraft(article,silent)),/账号已切换/)
  assert.equal(f.pages.length,2)
  assert.ok(!f.calls.includes('save'))
  f.cleaned()
})

test('WeChat releases a stalled writer after upload without moving photos to a new account',async t=>{
  const f=fixture(t,'editor',{switch:true})
  await assert.rejects(f.bounded(wechatDraft(photo,silent)),/未响应|超时/)
  assert.equal(f.pages.length,1)
  assert.deepEqual(f.calls.filter(a=>a==='image'||a==='save'),['image'])
  f.cleaned()
})

for(const stage of ['readback','list','fill','excerpt'])test('Juejin bounds a frozen '+stage+' without repeating the write',async t=>{
  const f=fixture(t,stage)
  const receipt={expected:'x'.repeat(64),version:2}
  const operation=stage==='readback'?checkJuejin({...receipt,id:'43'},article.title,article.markdown,silent):
    stage==='list'?recoverJuejin('key',receipt,article.title,article.markdown,[],silent):
    saveJuejin({...article,key:'key',useEditor:true,excerpt:stage==='excerpt'?'示例简介':''},silent)
  await assert.rejects(f.bounded(operation),/核对草稿箱|简介栏未响应/)
  assert.equal(f.calls.filter(a=>a==='fill').length,Number(stage==='fill'))
  if(stage==='fill')assert.ok(f.data.key.expected)
  if(stage==='excerpt')assert.ok(!f.data.key?.expected)
  f.cleaned()
})
