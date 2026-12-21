import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {draftLink,microsoftBoard} from '../../extension/draftLinks.mjs'
import {googleForumDraft,openGoogleForum} from '../../extension/googleForum.js'
import {microsoftForumDraft,openMicrosoftForum} from '../../extension/microsoftForum.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'

const board='https://techcommunity.microsoft.com/category/azure/discussions/azure'
const mockImage={marker:'BODY_IMAGE',source:'data:image/png;base64,YQ=='}
const job={taskId:'discussion',title:'样本数据记录',images:[mockImage],
  markdown:'## 数据\n\n![图](BODY_IMAGE)\n\n~~~js\n  foo()\n~~~',
  html:'<h2>数据</h2><img src="BODY_IMAGE"><pre><code>  foo()</code></pre>',
  destination:{id:board}}
const origin='http://localhost:5176'
function setup(t,platform){
  const ctx={storage:{},tabs:[],removed:[],active:[],calls:[],writes:0,uploads:0,posts:0,user:42}
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const timer=setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    if([100,200,250,350,400,500,600,1200,1500,2000].includes(ms)){
      now+=ms
      return timer(fn,0,...args)
    }
    return timer(fn,ms,...args)
  })
  const native=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.startsWith('data:'))return native(url,options)
    if(url==='/uploads.json'){
      ctx.uploads++
      if(ctx.limit&&ctx.uploads===1)return Response.json({extras:{wait_seconds:0.1}},{status:429})
      assert.equal(options.body.get('upload_type'),'composer')
      return Response.json({short_url:'upload://test.png'})
    }
    if(url==='/drafts.json'){
      const key=options.body.get('draft_key')
      assert.match(key,/^new_topic_[1-9]\d{23}$/)
      assert.equal(options.body.has('force_save'),false)
      ctx.writes++
      ctx.record={draft:options.body.get('data'),draft_sequence:0}
      if(ctx.disconnect)throw Error('lost reply')
      return Response.json({success:'OK',draft_sequence:0})
    }
    if(/^\/drafts\/new_topic_\d+\.json$/.test(url)){
      if(ctx.readError&&ctx.writes)throw Error('timeout')
      return Response.json(ctx.record||{draft:null,draft_sequence:0})
    }
    ctx.posts++
    throw Error('unexpected network endpoint')
  })
  const names=['window','document','location','chrome','HTMLInputElement','HTMLTextAreaElement','Event','DataTransfer','ClipboardEvent','FileReader']
  const originals=new Map(names.map(k=>[k,globalThis[k]]))
  globalThis.FileReader=class{async readAsDataURL(blob){
    this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
    this.onload()
  }}
  const composer={async open({draft,draftKey}){this.model={...JSON.parse(draft),draftKey};ctx.opened=draftKey}}
  function page(url){
    const dom=new JSDOM('<meta name="csrf-token" content="test"><button id="start">Start a Discussion</button><button id="post">Publish</button>',{url})
    t.after(()=>dom.window.close())
    globalThis.window=dom.window
    for(const k of ['location','document','HTMLInputElement','HTMLTextAreaElement','Event'])globalThis[k]=window[k]
    window.moduleBroker={lookup:()=>({withPluginApi:(_,fn)=>fn({getCurrentUser:()=>({id:ctx.user,can_create_topic:!ctx.noPosting}),container:{lookup:()=>composer}})})}
    if(!ctx.user)document.body.innerHTML='<header><button class="login-button">Sign In</button></header>'
    const proto=window.HTMLElement.prototype
    proto.getClientRects=()=>[{}]
    Object.defineProperty(proto,'innerText',{get(){return this.textContent}})
    if(!ctx.user||platform==='googledev')return
    Object.defineProperty(window.HTMLImageElement.prototype,'complete',{get:()=>true})
    Object.defineProperty(window.HTMLImageElement.prototype,'naturalWidth',{get:()=>40})
    globalThis.DataTransfer=class {setData(k,v){this[k]=v}}
    globalThis.ClipboardEvent=class extends window.Event{constructor(name,data){super(name,data);this.clipboardData=data.clipboardData}}
    document.querySelector('#post').onclick=()=>ctx.posts++
    assert.ok(url.endsWith('/create'))
    {
      document.body.insertAdjacentHTML('beforeend','<input name="subject"><div contenteditable="true"></div><span></span>')
      const title=document.querySelector('input'),root=document.querySelector('div')
      if(ctx.record){title.value=ctx.record.title;root.innerHTML=ctx.record.body}
      if(ctx.aurora){
        const button=document.createElement('button')
        button.setAttribute('aria-label','Source code')
        button.onclick=()=>{
          const dialog=document.createElement('form')
          dialog.innerHTML='<textarea id="EditorSourceCodeForm-code"></textarea><button type="button">Save</button><button type="button">Cancel</button>'
          const field=dialog.querySelector('textarea')
          field.value=root.innerHTML.replace(/<img[^>]*>/g,'<li-image id="'+(ctx.mediaId||'AbCD_1')+'" src="blob:'+crypto.randomUUID()+'"></li-image>')
          const [apply,cancel]=dialog.querySelectorAll('button')
          cancel.onclick=()=>dialog.remove()
          apply.onclick=()=>{
            ctx.conversions=(ctx.conversions||0)+1
            root.innerHTML=field.value.replace(/<li-image.*?<\/li-image>/g,'<img src="blob:local">')
            ctx.record.body=root.innerHTML
            dialog.remove()
          }
          document.body.append(dialog)
        }
        document.body.append(button)
      }
      root.addEventListener('paste',e=>{
        e.preventDefault()
        ctx.writes++
        root.innerHTML=e.clipboardData['text/html']
        for(const img of root.querySelectorAll('img')){
          assert.equal(img.src,mockImage.source)
          img.src='https://techcommunity.microsoft.com/images/1.png'
          ctx.uploads++
        }
        ctx.record={title:title.value,body:ctx.corrupt?'<p>丢失</p>':root.innerHTML}
        document.querySelector('span').textContent='Autosaved 11:30'
      })
    }
  }
  globalThis.chrome={tabs:{
    async create({url,active}){assert.equal(active,false);ctx.tabs.push(url);page(url);return {id:ctx.tabs.length,windowId:12}},
    async get(id){return {id,url:ctx.tabs[id-1],status:'complete'}},
    async update(id){ctx.active.push(id)},async remove(id){ctx.removed.push(id)}
  },scripting:{async executeScript({func,args}){ctx.calls.push(args[0]);return [{result:await func(...args)}]}},
  storage:{local:{async get(key){return {[key]:ctx.storage[key]}},async set(data){Object.assign(ctx.storage,structuredClone(data))}}}}
  t.after(()=>{for(const [k,v] of originals)if(v===undefined)delete globalThis[k];else globalThis[k]=v})
  ctx.send=async(extra={})=>{
    const message={...job,platform,...extra}
    await startDelivery(message,origin,platform==='googledev'?googleForumDraft:microsoftForumDraft,{waitForResult:true})
    return (await deliveryStatus(message,origin)).result
  }
  return ctx
}

test('Google community uses a distinct Discourse draft, uploads Markdown images and reopens without posting',async t=>{
  const ctx=setup(t,'googledev')
  ctx.disconnect=true
  const {url}=await ctx.send()
  const {id}=draftLink('googledev',url)
  assert.equal(JSON.parse(ctx.record.draft).reply,job.markdown.replace('BODY_IMAGE','upload://test.png'))
  assert.equal(JSON.parse(ctx.record.draft).action,'createTopic')
  await openGoogleForum(id,12)
  assert.equal(ctx.opened,'new_topic_'+id)
  assert.deepEqual(ctx.active,[2])
  assert.deepEqual(ctx.removed,[1])
  assert.equal(ctx.posts,0)
  assert.equal(ctx.uploads,1)
  assert.equal(ctx.writes,1)
})

test('Google readback recovers by the original key and digest after an interruption, without writing again',async t=>{
  const ctx=setup(t,'googledev')
  ctx.readError=true
  assert.equal((await ctx.send()).hasDraftId,true)
  ctx.readError=false
  const original=ctx.record.draft
  ctx.record.draft=original.replace('foo','bar')
  assert.match((await ctx.send({verifyOnly:true})).error,/不符/)
  ctx.record.draft=original
  assert.ok((await ctx.send({confirmedNoDraft:true,receiptId:'1',images:[]})).url)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.uploads,1)
  assert.doesNotMatch(JSON.stringify(ctx.storage),/样本数据|foo|base64/)
})

test('Google refuses to overwrite a draft key even at sequence zero',async t=>{
  const ctx=setup(t,'googledev')
  ctx.record={draft:'{"reply":"existing"}',draft_sequence:0}
  assert.match((await ctx.send()).error,/已使用/)
  assert.equal(ctx.posts+ctx.writes,0)
})

test('Google retries only throttled uploads and reuses identical illustrations',async t=>{
  const ctx=setup(t,'googledev')
  ctx.limit=true
  const result=await ctx.send({images:[mockImage,{...mockImage,marker:'SECOND'}],markdown:job.markdown+'\n\n![图](SECOND)'})
  assert.ok(result.url,result.error)
  assert.equal(ctx.uploads,2)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

test('Google permissions are checked before image upload and are distinct from a missing login',async t=>{
  const ctx=setup(t,'googledev')
  ctx.noPosting=true
  assert.match((await ctx.send()).error,/没有创建论坛主题的权限/)
  assert.equal(ctx.writes+ctx.uploads+ctx.posts,0)
})

for(const platform of ['googledev','microsoft']){
  test(platform+' requires login before touching any content',async t=>{
    const ctx=setup(t,platform)
    ctx.user=null
    assert.match((await ctx.send()).error,/请登录/)
    assert.equal(ctx.writes+ctx.uploads+ctx.posts,0)
  })
}

test('Aurora keeps code lines, escaped operators and stable image IDs across blob URL changes',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.aurora=true
  const html='<p><del>旧值</del> 新值</p>\n'+job.html.replace('  foo()','if (a &lt; b) {\n  foo()\n}')
  const result=await ctx.send({html})
  assert.ok(result.url,result.error)
  assert.equal(ctx.conversions,1)
  assert.ok(ctx.record.body.includes('旧值'))
  assert.ok(ctx.record.body.includes('<li-code lang="">if (a &lt; b) {\n  foo()\n}</li-code>'))
  await openMicrosoftForum(draftLink('microsoft',result.url),12)
  ctx.mediaId='Changed'
  await assert.rejects(openMicrosoftForum(draftLink('microsoft',result.url),12),/已变化/)
  assert.equal(ctx.conversions,1)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

test('Microsoft finds an interrupted autosave only on exact readback and never repeats the paste',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.storage['delivery:'+origin+':microsoft:'+job.taskId]={pending:true}
  ctx.record={title:job.title,body:job.html.replace('BODY_IMAGE','https://techcommunity.microsoft.com/images/1.png')}
  const mismatch=await ctx.send({verifyOnly:true,title:'other'})
  assert.match(mismatch.error,/标题不符/)
  const result=await ctx.send({verifyOnly:true,attempt:'retry'})
  assert.ok(result.url,result.error)
  assert.equal(ctx.writes+ctx.uploads+ctx.posts,0)
})

test('Microsoft accepts board roots only and receipts cannot cross platforms',()=>{
  assert.equal(microsoftBoard(board+'/?tracking=1#abc'),board)
  for(const bad of [board+'/topic/5',board.replace('.com/','.com.example/'),board.replace('https:','http:'),board.replace('https://','https://user@')])
    assert.equal(microsoftBoard(bad),undefined)
  for(const bad of [board,board+'#linkgo-bad',board+'?id=1#linkgo-'+'a'.repeat(64)])
    assert.throws(()=>draftLink('microsoft',bad))
  assert.throws(()=>draftLink('googledev',board+'#linkgo-'+'a'.repeat(64)))
})

test('Microsoft verifies a second, independent editor and reveals only the exact restored discussion',async t=>{
  const ctx=setup(t,'microsoft')
  const result=await ctx.send()
  assert.ok(result.url,result.error)
  assert.deepEqual(ctx.removed,[1,2])
  const link=draftLink('microsoft',result.url)
  await openMicrosoftForum(link,12)
  assert.deepEqual(ctx.active,[3])
  ctx.record.body='<p>其他草稿</p>'
  await assert.rejects(openMicrosoftForum(link,12),/已变化/)
  assert.deepEqual(ctx.active,[3])
  assert.equal(ctx.writes,1)
  assert.equal(ctx.uploads,1)
  assert.equal(ctx.posts,0)
})

test('Microsoft rejects partial autosaves and stale retries cannot overwrite the restored editor',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.corrupt=true
  assert.equal((await ctx.send()).hasDraftId,true)
  assert.match((await ctx.send({confirmedNoDraft:true})).error,/已变化/)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

test('Microsoft recovery depends on the board as well as the text, image locations and code',async t=>{
  const ctx=setup(t,'microsoft')
  const result=await ctx.send()
  const wrongBoard=result.url.replace('/azure/discussions/azure','/developer/discussions/test')
  await assert.rejects(openMicrosoftForum(draftLink('microsoft',wrongBoard),12),/已变化/)
  ctx.record.body=ctx.record.body.replace('1.png','2.png')
  await assert.rejects(openMicrosoftForum(draftLink('microsoft',result.url),12),/已变化/)
  assert.deepEqual(ctx.active,[])
  assert.equal(ctx.writes,1)
})

test('Microsoft will not write into a restored discussion or choose a board for the user',async t=>{
  const ctx=setup(t,'microsoft')
  assert.match((await ctx.send({destination:undefined})).error,/请选择/)
  assert.equal(ctx.tabs.length,0)
  ctx.record={title:'已有标题',body:'<p>原文</p>'}
  assert.match((await ctx.send({attempt:'again'})).error,/已有草稿/)
  assert.equal(ctx.writes+ctx.uploads+ctx.posts,0)
})
