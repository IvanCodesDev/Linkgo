import assert from 'node:assert/strict'
import test from 'node:test'
import {baijiahaoPage,baijiahaoDraft} from '../extension/baijiahaoDraft.js'

const writer='https://baijiahao.baidu.com/builder/rc/edit?type=news'
const article={title:'百家号测试稿',html:'<h2>第二节</h2><pre>const ok = true</pre>',assets:[]}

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
  const fetchData=globalThis.fetch
  let accepted=true
  setup(t,async(path,options)=>{
    if(path.startsWith('data:'))return fetchData(path)
    assert.equal(path,'/pcui/picture/uploadproxy')
    assert.equal(options.body.get('media').type,'image/png')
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

test('reuses only the matching article tab and never closes or changes it',async t=>{
  const id='1880000000000000001',url=writer+'&article_id='+id
  const tabs=[{id:1,url:writer+'&article_id=1880000000000000002',active:true},{id:2,url,discarded:true},{id:3,url,active:true}]
  const actions=[]
  globalThis.chrome={
    tabs:{query:async()=>tabs,get:async id=>({...tabs.find(tab=>tab.id===id),status:'complete'})},
    scripting:{executeScript:async({target,args})=>{actions.push([target.tabId,args[0],args[1].id]);return [{result:{ready:true}}]}}
  }
  t.after(()=>delete globalThis.chrome)
  const check=()=>baijiahaoDraft({...article,receiptId:id,verifyOnly:true,openOnly:true},()=>{})
  assert.deepEqual(await check(),{url})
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
  const result=await baijiahaoDraft({...article,cover:'image'},()=>{},async (value,saved)=>{steps.push('persist');checkpoint=[value,saved.url]})
  assert.deepEqual(steps,['session','layout','save','persist','verify'])
  assert.deepEqual(checkpoint,[id,url])
  assert.deepEqual(result,{url,numbered:true,coverPlacement:'pending',coverWarning:'缺少草稿编号、标题或封面',verificationWarning:'编辑页加载失败'})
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
  assert.deepEqual(result,{url,coverPlacement:'native'})
})
