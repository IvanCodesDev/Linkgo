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
    return Response.json(state.data)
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
