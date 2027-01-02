import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {inspectWechatExcerpt,openWechatEditor,wechatDraft} from '../../extension/wechat.js'
import {startWechatJob,wechatJobStatus} from '../../extension/wechatJobs.js'

const title='测试图文',excerpt='简介 第一行 🌱',mediaId='1234567890123456789'
const home='https://mp.weixin.qq.com/cgi-bin/home?token=88'
const address='https://mp.weixin.qq.com/cgi-bin/appmsg?token=88&appmsgid='+mediaId

function browser(t){
  const dom=new JSDOM('<div id="title"><textarea></textarea></div><div id="js_editor_insertarea" contenteditable="true">正文</div><textarea id="digest"></textarea>',
    {url:address,runScripts:'outside-only'})
  const w=dom.window
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  w.document.querySelector('#title textarea').value=title
  w.AbortSignal=AbortSignal
  w.setTimeout=fn=>queueMicrotask(fn)
  const field=w.document.querySelector('#digest')
  const state={posts:[],opens:0,reveals:0,closed:0,data:{appMsgId:mediaId,base_resp:{ret:0}}}
  w.fetch=async(url,{body})=>{
    assert.equal(new URL(url,home).searchParams.get('sub'),'create')
    state.posts.push(body)
    return Response.json(state.data,state.options)
  }
  globalThis.chrome={
    tabs:{
      async create({active}){
        assert.equal(active,false)
        state.opens++
        dom.reconfigure({url:home})
        return {id:15,windowId:4}
      },
      async get(){return {url:w.location.href,status:'complete'}},
      async update(id,options){
        assert.equal(id,15)
        if(options.url)dom.reconfigure({url:options.url})
        if(options.active)state.reveals++
      },
      async remove(){state.closed++}
    },
    scripting:{async executeScript({func,args=[],target}){
      if(func===inspectWechatExcerpt){
        assert.equal(state.reveals,state.opens)
        assert.deepEqual(target,{tabId:15,documentIds:['editor']})
        if(state.disconnected)throw new Error('closed')
      }
      const action=w.eval('('+func.toString()+')')
      return [{documentId:'editor',result:await action(...args)}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;dom.window.close()})
  return {dom,w,field,state}
}

test('WeChat permits a short guest shell before a signed-in redirect and ignores a hidden login template',async t=>{
  const {w,dom,state}=browser(t)
  let now=5000
  const timer=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>timer(()=>{now+=ms;fn()},0))
  t.mock.method(performance,'now',()=>now)
  const open=chrome.tabs.create
  chrome.tabs.create=async options=>{
    const tab=await open(options)
    dom.reconfigure({url:'https://mp.weixin.qq.com/'})
    w.document.body.insertAdjacentHTML('beforeend','<section class="login__panel">扫码登录</section>')
    return tab
  }
  const current=chrome.tabs.get
  let reads=0
  chrome.tabs.get=async id=>{
    if(++reads===5){
      dom.reconfigure({url:home})
      w.document.querySelector('.login__panel').remove()
      w.document.body.insertAdjacentHTML('beforeend','<div hidden><form id="loginForm"><input type="password"></form></div>')
    }
    return current(id)
  }
  assert.deepEqual(await wechatDraft({title,html:'<p>正文</p>',images:[]},()=>{}),{mediaId})
  assert.equal(state.posts.length,1)
  assert.equal(state.opens,1)
  assert.equal(state.closed,1)
})

test('WeChat differentiates stable QR login, a challenge and a blank shell before sending a draft',async t=>{
  const {w,dom,state}=browser(t)
  let now=5000
  const timer=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>timer(()=>{now+=ms;fn()},0))
  t.mock.method(performance,'now',()=>now)
  const open=chrome.tabs.create
  chrome.tabs.create=async options=>{
    const tab=await open(options)
    dom.reconfigure({url:'https://mp.weixin.qq.com/'})
    return tab
  }
  for(const [html,re] of [['<section class="login__qrcode"></section>',/请在当前浏览器登录/],
    ['<div role="dialog">请完成安全验证</div>',/安全验证/],
    ['<main><article>扫码登录</article></main>',/加载超时/]]){
    w.document.body.innerHTML=html
    const start=now
    await assert.rejects(wechatDraft({title,html:'<p>正文</p>',images:[]},()=>{}),re)
    if(html.includes('qrcode'))assert.ok(now-start>=2400&&now-start<5500)
  }
  assert.equal(state.posts.length,0)
  assert.equal(state.closed,3)
})

test('WeChat returns only a confirmed ID and a mismatch flag, preserving the actual digest form and automatic default',async t=>{
  const {state}=browser(t)
  const save=value=>wechatDraft({title,html:'<p>正文</p>',images:[],excerpt:value},()=>{})
  state.data.digest0='平台替换'
  assert.deepEqual(await save(excerpt),{mediaId,excerptMismatch:true})
  assert.equal(state.posts[0].get('digest0'),excerpt)
  assert.equal(state.posts[0].get('auto_gen_digest0'),'0')
  assert.equal(state.posts[0].get('content0'),'<p>正文</p>')
  state.data.digest0='简介\n第一行  🌱'
  assert.deepEqual(await save(excerpt),{mediaId})
  assert.deepEqual(await save(''),{mediaId})
  assert.equal(state.posts[2].get('auto_gen_digest0'),'1')
  assert.equal(state.posts[2].get('digest0'),'')
  delete state.data.digest0
  assert.deepEqual(await save(excerpt),{mediaId})
  state.data.appMsgId=Number(mediaId)
  await assert.rejects(save(excerpt),/核对/)
  assert.equal(state.posts.length,5)
  assert.equal(state.reveals,0)
  assert.equal(state.closed,5)
})

for(const change of ['token','duplicate','draft','operation','user','path'])test('WeChat revalidates a same-document '+change+' change after persisting the pending mark',async t=>{
  const {w,state}=browser(t)
  const config=w.document.createElement('script')
  config.textContent='window.profile={user_name:"first"}'
  w.document.head.append(config)
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  let released=0
  await assert.rejects(wechatDraft({taskId:'swap',title,html:'<p>正文</p>',images:[]},()=>{},async()=>{
    const url=new URL(w.location.href)
    if(change==='token')url.searchParams.set('token','252')
    if(change==='duplicate')url.searchParams.append('token','88')
    if(change==='draft')url.searchParams.append('appmsgid','18')
    if(change==='operation')url.searchParams.set('action','other')
    if(change==='user')config.textContent='window.profile={user_name:"other"}'
    if(change==='path')url.pathname='/cgi-bin/home'
    w.history.pushState({},'',url.href)
  },async()=>{released++}),/已切换|页面已变化/)
  assert.equal(released,1)
  assert.equal(state.posts.length,0)
  assert.equal(state.closed,1)
})

test('WeChat leaves the write pending on a partial response or a conflicting ID and releases only clear rejections',async t=>{
  const {state}=browser(t)
  const native=setTimeout
  t.mock.method(globalThis,'setTimeout',fn=>native(fn,0))
  const calls=[]
  const run=()=>wechatDraft({title,html:'<p>正文</p>',images:[]},()=>{},
    ()=>calls.push('sent'),()=>calls.push('rejected'),()=>calls.push('confirmed'))
  const good=state.data,denial={base_resp:{ret:200003}}
  const uncertain=[
    [good,{status:206}],[good,{headers:{'Content-Range':'bytes 10-15/100'}}],
    [good,{headers:{'Retry-After':'5'}}],[{...good,appmsgid:'224466'}],[{...good,success:false}],
    [{...good,ok:false}],[{...good,success:'false'}],[{...good,errCode:[0]}],
    [{...good,statusCode:429}],[{...good,status_code:'503'}],
    [{...good,errCode:502}],[{...good,err_code:503}],[{...good,errcode:'429'}],
    [{...good,errorCode:'401'}],[{...good,code:206}],[{...good,base_resp:{ret:0,ok:false}}],
    [{...good,base_resp:{ret:0,statusCode:502}}],[{...denial,statusCode:503}],
    [{...denial,errCode:429}],[{...denial,success:true}],
    [{...denial,appMsgId:mediaId}],[denial,{status:502}],[{base_resp:{ret:[200003]}}]
  ]
  for(const [data,options] of uncertain){
    Object.assign(state,{data,options})
    await assert.rejects(run(),/核对/)
    assert.deepEqual(calls.splice(0),['sent'])
  }
  for(const data of [denial,{...denial,success:false,errCode:'200003'}]){
    Object.assign(state,{data,options:undefined})
    await assert.rejects(run(),/重新登录/)
    assert.deepEqual(calls.splice(0),['sent','rejected'])
  }
  state.data={...good,appmsgid:mediaId,statusCode:201,errCode:'0',success:true}
  assert.deepEqual(await run(),{mediaId})
  assert.deepEqual(calls,['sent','confirmed'])
  assert.equal(state.posts.length,uncertain.length+3)
  assert.equal(state.closed,uncertain.length+3)
})

test('a blocked tab close cannot hide a WeChat receipt or allow a second submission after restart',async t=>{
  const {state}=browser(t)
  state.data.digest0='与原文不同'
  const origin='http://127.0.0.1:5176',taskId='wx-slow-close',attempt='first'
  const key='wechat:'+origin+':'+taskId
  const article={taskId,attempt,title,excerpt,html:'<p>正文</p>',images:[]}
  const store={}
  chrome.storage={local:{
    async set(changes){Object.assign(store,structuredClone(changes))},
    async get(key){return {[key]:store[key]}},
    async remove(key){delete store[key]}
  }}
  const release=Promise.withResolvers()
  chrome.tabs.remove=async()=>{state.closed++;await release.promise}
  startWechatJob(article,origin)
  try{
    await t.waitFor(()=>assert.equal(state.closed,1),{timeout:3000})
    const result={mediaId,excerptMismatch:true}
    assert.deepEqual(store[key],{attempt,...result})
    assert.deepEqual(await wechatJobStatus(taskId,origin),{attempt,result})
    const fresh=await import('../../extension/wechatJobs.js?restartWithPendingClose')
    assert.deepEqual(await fresh.wechatJobStatus(taskId,origin),{attempt,result})
    fresh.startWechatJob({...article,attempt:'second',confirmedNoDraft:true},origin)
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(await fresh.wechatJobStatus(taskId,origin),{attempt,result})
    assert.equal(state.opens,1)
    assert.equal(state.posts.length,1)
    assert.equal(state.reveals,0)
  }finally{
    release.resolve()
    await new Promise(resolve=>setImmediate(resolve))
  }
})

test('opening a saved WeChat editor checks the digest in that document without writing, closing or renavigating',async t=>{
  const {field,state}=browser(t)
  field.value='手动编辑的摘要'
  const open=()=>openWechatEditor(mediaId,title,4,excerpt)
  assert.deepEqual(await open(),{opened:true,excerptMatches:false})
  assert.equal(field.value,'手动编辑的摘要')
  field.value=excerpt
  assert.deepEqual(await open(),{opened:true,excerptMatches:true})
  state.disconnected=true
  assert.deepEqual(await open(),{opened:true})
  assert.equal(state.opens,3)
  assert.equal(state.reveals,3)
  assert.equal(state.closed,0)
  assert.deepEqual(state.posts,[])
})

test('WeChat readback ignores hidden, ambiguous, stale and unrelated controls, and waits for late values',async t=>{
  const {dom,w,field}=browser(t)
  const read=w.eval('('+inspectWechatExcerpt.toString()+')')
  const check=()=>read(mediaId,title,'88',excerpt)
  let inputs=0
  field.addEventListener('input',()=>inputs++)
  assert.equal(await check(),false)
  assert.equal(field.value,'')
  const late=check()
  queueMicrotask(()=>{field.value=excerpt})
  assert.equal(await late,true)
  field.hidden=true
  assert.equal(await check(),undefined)
  field.hidden=false
  const duplicate=field.cloneNode()
  w.document.body.append(duplicate)
  assert.equal(await check(),undefined)
  duplicate.remove()
  assert.equal(await read(mediaId,'另一篇','88',excerpt),undefined)
  assert.equal(await read(mediaId,title,'99',excerpt),undefined)
  dom.reconfigure({url:address+'&appmsgid=987'})
  assert.equal(await check(),undefined)
  dom.reconfigure({url:address})
  field.removeAttribute('id')
  field.placeholder='作者简介'
  assert.equal(await check(),undefined)
  field.placeholder='文章摘要'
  assert.equal(await check(),true)
  field.remove()
  const editable=w.document.createElement('div')
  editable.setAttribute('contenteditable','true')
  editable.setAttribute('data-placeholder','文章摘要')
  editable.textContent=excerpt
  w.document.body.append(editable)
  assert.equal(await check(),true)
  assert.equal(inputs,0)
})

test('Wechat refuses partial or empty originals before the image upload and draft save',async t=>{
  const {state}=browser(t)
  const responses=[new Response('ab',{status:206,headers:{'Content-Type':'image/png'}}),
    new Response('ab',{headers:{'Content-Type':'image/png','Content-Range':'bytes 0-1/3'}}),
    new Response('',{headers:{'Content-Type':'image/png'}})]
  t.mock.method(globalThis,'fetch',async()=>responses.shift())
  const images=[{marker:'img1',source:'data:image/png;base64,QQ=='}]
  for(let count=0;count<3;count++){
    await assert.rejects(wechatDraft({title,html:'<img src="img1">',images},()=>{}),/第 1\/1 张图片.*(?:206|未传输完整|原图为空)/)
  }
  assert.equal(responses.length,0)
  assert.equal(state.posts.length,0)
})
