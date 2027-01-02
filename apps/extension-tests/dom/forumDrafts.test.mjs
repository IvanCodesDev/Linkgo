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
    const response=ctx.reply?.(url)
    if(response)return response
    if(url==='/session/current.json'){
      ctx.profiles=(ctx.profiles||0)+1
      const id=ctx.liveUser??ctx.user
      return Response.json({current_user:id?{id,can_create_topic:!ctx.permissionLost}:null,extras:{wait_seconds:0.1}},{status:ctx.profileStatus?.shift()||200})
    }
    if(url==='/uploads.json'){
      ctx.uploads++
      if(ctx.limit&&ctx.uploads===1)return Response.json({extras:{wait_seconds:0.1}},{status:429})
      assert.equal(options.body.get('upload_type'),'composer')
      if(ctx.afterUpload)ctx.afterUpload()
      return Response.json({short_url:ctx.uploadUrls?.shift()||'upload://test.png',...ctx.uploadResponse},{status:ctx.uploadStatus||200})
    }
    if(url==='/drafts.json'){
      const key=options.body.get('draft_key')
      assert.match(key,/^new_topic_[1-9]\d{23}$/)
      assert.equal(options.body.has('force_save'),false)
      ctx.writes++
      ctx.key=key
      ctx.record={draft:options.body.get('data'),draft_sequence:0}
      ctx.afterWrite?.()
      if(ctx.disconnect)throw Error('lost reply')
      return Response.json({success:'OK',draft_sequence:0})
    }
    if(/^\/drafts\/new_topic_\d+\.json$/.test(url)){
      if(ctx.readError&&ctx.writes)throw Error('timeout')
      if(ctx.writes)ctx.verifications=(ctx.verifications||0)+1
      else ctx.lookups=(ctx.lookups||0)+1
      const record=ctx.record||{draft:null,draft_sequence:0}
      const value=ctx.writes&&ctx.readBack?ctx.readBack(record):record
      if(!ctx.writes)ctx.afterLookup?.()
      return Response.json(value,{status:(ctx.writes?ctx.verifyStatus:ctx.lookupStatus)?.shift()||200})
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
    window.moduleBroker={lookup:()=>({withPluginApi:(_,fn)=>fn({getCurrentUser:()=>({id:ctx.user,can_create_topic:!ctx.noPosting}),container:{
      lookup:key=>key==='service:composer'&&ctx.boot>0?(ctx.boot--,null):composer
    }})})}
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
      ctx.setupEditor?.({title,root,page:ctx.tabs.length})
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
          ctx.onSource?.({dialog,field,title,root,apply,cancel})
        }
        document.body.append(button)
        ctx.onTools?.(button)
      }
      root.addEventListener('paste',e=>{
        e.preventDefault()
        ctx.writes++
        root.innerHTML=e.clipboardData['text/html']
        for(const img of root.querySelectorAll('img')){
          assert.ok([mockImage.source,twoImages.images[1].source].includes(img.src))
          img.src='https://techcommunity.microsoft.com/images/'+(ctx.paths?.shift()||'1.png')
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
  },scripting:{async executeScript({func,args}){
    ctx.calls.push(args[0])
    if(ctx.beforeInspect&&args[0]==='inspect')ctx.beforeInspect(ctx.tabs.length)
    const result=await func(...args)
    if(ctx.suspendAfter===args[0]&&ctx.tabs.length===1){
      ctx.onSuspended?.()
      throw Object.assign(Error('模拟后台页未响应'),{pageTimeout:true})
    }
    return [{result}]
  }},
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

for(const slot of ['missing','empty string','false','zero'])test('Google requires an explicit unused draft slot on '+slot,async t=>{
  const ctx=setup(t,'googledev')
  ctx.record={draft_sequence:0,draft:({'empty string':'',false:false,zero:0})[slot]}
  const result=await ctx.send()
  assert.match(result.error||'',/已使用|未确认/)
  assert.equal(ctx.writes+ctx.posts,0)
})
test('Google cannot silently resume an upload after an account read is limited',async t=>{
  const ctx=setup(t,'googledev')
  ctx.profileStatus=[200,429]
  const result=await ctx.send()
  assert.match(result.error||'',/频繁|限流/)
  assert.equal(ctx.uploads+ctx.writes,0)
})
test('Google keeps a rate-limited receipt available for a manual read without an immediate repeat',async t=>{
  const ctx=setup(t,'googledev')
  ctx.verifyStatus=[429]
  const result=await ctx.send()
  assert.match(result.error||'',/频繁|限流/)
  assert.equal(result.hasDraftId,true)
  assert.equal(ctx.verifications,1)
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.deepEqual([ctx.writes,ctx.uploads,ctx.verifications],[1,1,2])
})
test('Google retries only throttled uploads and reuses identical illustrations',async t=>{
  const ctx=setup(t,'googledev')
  ctx.limit=true
  const result=await ctx.send({...twoImages,images:[mockImage,{...mockImage,marker:'SECOND'}]})
  assert.ok(result.url,result.error)
  assert.equal(ctx.uploads,2)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

const twoImages={images:[mockImage,{marker:'SECOND',source:'data:image/png;base64,Yg=='}],markdown:job.markdown+'\n\n![图二](SECOND)',
  html:job.html+'<p>第二幅图</p><img src="SECOND">'}
test('Google only replaces real Markdown and table image slots and leaves opaque upload IDs alone',async t=>{
  const ctx=setup(t,'googledev')
  ctx.uploadUrls=['upload://SECOND.png','upload://final.png']
  const prefix='BODY_IMAGE\n\n\x60![demo](SECOND)\x60\n\n'
  const tail='\n\n<table><tr><td><img alt="SECOND" src="SECOND"></td></tr></table>'
  const result=await ctx.send({...twoImages,markdown:prefix+job.markdown+tail,
    html:job.html+tail})
  assert.ok(result.url,result.error)
  assert.equal(JSON.parse(ctx.record.draft).reply,prefix+job.markdown.replace('BODY_IMAGE','upload://SECOND.png')+
    tail.replace('src="SECOND"','src="upload://final.png"'))
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[2,1,0])
})

for(const [mode,markdown] of Object.entries({
  prose:'正文 BODY_IMAGE',code:'~~~\n![示例](BODY_IMAGE)\n~~~',
  link:'[链接](BODY_IMAGE)',broken:'![图](BODY_IMAGE',
  reserved:job.markdown+'\n\n![图](linkgoasset'+'f'.repeat(32)+')',
  incomplete:job.markdown+'\n\n![图](BODY_IMAGE)'
})){
  test('Google fails before opening a writer for picture slots in '+mode,async t=>{
    const ctx=setup(t,'googledev')
    const result=await ctx.send({markdown,integrityVersion:1})
    assert.match(result.error||'',/图片|配图/)
    assert.deepEqual([ctx.tabs.length,ctx.uploads,ctx.writes,ctx.posts],[0,0,0,0])
  })
}

test('Google still supports Markdown-only drafts with the same cover repeated in the text',async t=>{
  const ctx=setup(t,'googledev')
  const markdown='![封面](BODY_IMAGE)\n\n'+job.markdown
  const result=await ctx.send({html:undefined,cover:'BODY_IMAGE',markdown})
  assert.ok(result.url,result.error)
  assert.equal(JSON.parse(ctx.record.draft).reply,markdown.replaceAll('BODY_IMAGE','upload://test.png'))
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})

for(const platform of ['googledev','microsoft']){
  for(const [mode,changes] of Object.entries({
    'a missing cover':{cover:'NOT_SENT'},
    'an unused cover':{images:twoImages.images,cover:'SECOND'},
    'two source attributes':{html:job.html.replace('src=', 'src="BODY_IMAGE" src=')},
    'a detached file':{images:twoImages.images},
    'a comment instead of an image':{html:'<p>正文</p><!-- <img src="BODY_IMAGE"> -->'}
  })){
    test(platform+' rejects '+mode+' before reading a file or visiting the forum',async t=>{
      const ctx=setup(t,platform)
      const images=(changes.images||job.images).map(({marker})=>({marker,source:'data:image/png;base64,broken%'}))
      const result=await ctx.send({...changes,images,integrityVersion:1})
      assert.match(result.error||'',/图片位置|封面|缺少唯一原图|顺序/)
      assert.deepEqual([ctx.tabs.length,ctx.uploads,ctx.writes,ctx.posts],[0,0,0,0])
    })
  }
}

test('Google rejects an upload key assigned to two files and only repeats the rejected upload',async t=>{
  const ctx=setup(t,'googledev')
  ctx.uploadUrls=['upload://first.png','upload://first.png','upload://second.png']
  assert.match((await ctx.send(twoImages)).error||'',/重复/)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[2,0,0])
  const next=await ctx.send(twoImages)
  assert.ok(next.url,next.error)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[3,1,0])
  assert.match(JSON.parse(ctx.record.draft).reply,/first\.png.*second\.png/s)
})

test('Google validates every image marker before starting any upload',async t=>{
  const ctx=setup(t,'googledev')
  for(const [index,marker] of ['MISSING','BODY_IMAGE'].entries()){
    const result=await ctx.send({taskId:'invalid-'+index,...twoImages,images:[mockImage,{...twoImages.images[1],marker}]})
    assert.match(result.error||'',index===0?/缺少唯一原图/:/配图标识无效或重复/)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[0,0,0])
  }
})
for(const phase of ['upload','slot','verify','rejected upload']){
  test('Google rejects incomplete replies at '+phase,async t=>{
    const ctx=setup(t,'googledev')
    if(phase==='upload')ctx.uploadStatus=206
    if(phase==='rejected upload')ctx.uploadResponse={errors:['denied']}
    if(phase==='slot')ctx.lookupStatus=[206,206,206]
    if(phase==='verify')ctx.verifyStatus=[206,206,206]
    const result=await ctx.send()
    assert.ok(result.error,JSON.stringify(result))
    if(phase==='verify'){
      assert.equal(result.hasDraftId,true)
      const next=await ctx.send({verifyOnly:true})
      assert.ok(next.url,next.error)
    }
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,phase==='verify'?1:0,0])
  })
}
for(const phase of ['profile','permission','before post','before acknowledgement']){
  test('Google rechecks a changed session at '+phase,async t=>{
    const ctx=setup(t,'googledev')
    if(phase==='profile')ctx.liveUser=65
    if(phase==='permission')ctx.afterUpload=()=>{ctx.permissionLost=true}
    if(phase==='before post')ctx.afterLookup=()=>{if(ctx.lookups===2)ctx.liveUser=65}
    if(phase==='before acknowledgement')ctx.afterWrite=()=>{ctx.liveUser=65}
    const result=await ctx.send()
    assert.match(result.error||'',/账号|权限|核对/)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[phase==='profile'?0:1,phase==='before acknowledgement'?1:0,0])
    if(ctx.writes){
      ctx.liveUser=ctx.user
      assert.ok((await ctx.send({verifyOnly:true})).url)
      assert.equal(ctx.writes,1)
    }
  })
}
for(const wrong of ['key','user','private message']){
  test('Google verifies returned '+wrong+' metadata in addition to the text',async t=>{
    const ctx=setup(t,'googledev')
    ctx.readBack=record=>wrong==='key'?{...record,draft_key:'new_topic_111111111111111111111111'}:
      wrong==='user'?{...record,user_id:13}:{...record,draft:record.draft.replace('"regular"','"private_message"')}
    assert.equal((await ctx.send()).hasDraftId,true)
    ctx.readBack=undefined
    assert.ok((await ctx.send({verifyOnly:true})).url)
    assert.equal(ctx.writes,1)
    assert.equal(ctx.posts,0)
  })
}
for(const [mode,fail] of Object.entries({
  disconnect:()=>{throw new TypeError('connection reset')},
  truncated:()=>new Response('{"current_user":'),
  stream:()=>new Response(new ReadableStream({start(c){c.error(new TypeError('stream closed'))}})),
  timeout:()=>new Response(null,{status:408})
})){
  test('Google recovers a single interrupted profile read on '+mode+' without a second upload or save',async t=>{
    const ctx=setup(t,'googledev')
    let first=true
    ctx.reply=path=>{
      if(path==='/session/current.json'&&first){first=false;return fail()}
    }
    const result=await ctx.send()
    assert.ok(result.url,result.error)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
  })
}
test('Google does not replay an interrupted upload and limits a failing session read to two attempts',async t=>{
  const ctx=setup(t,'googledev')
  for(const path of ['/session/current.json','/uploads.json']){
    let calls=0
    ctx.reply=url=>{
      if(url===path){calls++;throw new TypeError('disconnected')}
    }
    const result=await ctx.send({taskId:path.includes('session')?'broken-read':'broken-upload'})
    assert.ok(result.error)
    assert.equal(calls,path==='/uploads.json'?1:2)
  }
  assert.equal(ctx.posts+ctx.writes,0)
})
for(const phase of ['profile','lookup','save','readback']){
  test('Google honors a service pause during '+phase+' and preserves the original checkpoint',async t=>{
    const ctx=setup(t,'googledev')
    let paused=false,afterPause=0
    ctx.reply=url=>{
      if(paused)afterPause++
      const draft=url.startsWith('/drafts/')
      if(phase==='profile'&&url==='/session/current.json'||phase==='lookup'&&draft&&!ctx.writes||
        phase==='save'&&url==='/drafts.json'||phase==='readback'&&draft&&ctx.writes){
        paused=true
        return new Response(null,{status:phase==='save'?429:503,headers:{'Retry-After':'90'}})
      }
    }
    const result=await ctx.send()
    assert.equal(paused,true)
    assert.equal(afterPause,0)
    assert.match(result.error||'',/频繁|稍后/)
    assert.equal(!!result.hasDraftId,['save','readback'].includes(phase))
    assert.equal(ctx.posts,0)
    if(phase==='readback'){
      ctx.reply=undefined
      assert.ok((await ctx.send({verifyOnly:true})).url)
      assert.equal(ctx.writes,1)
    }
  })
}
for(const [mode,patch] of Object.entries({
  error:{error:'private'},fields:{errors:{permission:'private'}},string:{success:'false'},
  stale:{statusCode:503},profile:{current_user:{id:[42]}},denied:{current_user:{id:42,can_create_topic:0}},
  deferred:{headers:{'Retry-After':'90'}}
})){
  test('Google rejects a stale profile before uploading on '+mode,async t=>{
    const ctx=setup(t,'googledev')
    let profiles=0
    ctx.reply=path=>{
      if(path==='/session/current.json'){
        profiles++
        return Response.json({current_user:{id:42},...patch},{headers:patch.headers})
      }
    }
    const result=await ctx.send()
    assert.ok(result.error)
    assert.doesNotMatch(result.error,/private/)
    assert.deepEqual([profiles,ctx.uploads,ctx.writes,ctx.posts],[1,0,0,0])
  })
}
test('Google cannot accept a stale short URL in a failed upload envelope',async t=>{
  const ctx=setup(t,'googledev')
  ctx.uploadResponse={success:0}
  assert.ok((await ctx.send()).error)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,0,0])
})
test('Google cannot confirm a failed read with a cached matching draft',async t=>{
  const ctx=setup(t,'googledev')
  ctx.readBack=record=>({...record,errors:{draft:'unavailable'}})
  const result=await ctx.send()
  assert.ok(result.error)
  assert.equal(result.hasDraftId,true)
  ctx.readBack=undefined
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})

test('Google waits for the composer and handles a stale first read without repeating the save',async t=>{
  const ctx=setup(t,'googledev')
  ctx.boot=2
  ctx.profileStatus=[503,200]
  ctx.readBack=record=>ctx.verifications===1?{...record,draft:record.draft.replace('foo','none')}:record
  const result=await ctx.send()
  assert.ok(result.url,result.error)
  assert.equal(ctx.verifications,2)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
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

for(const change of ['two dialogs','disabled editor','locked field','second save','wrong source','routed away','replaced draft','changed board','changed title','changed root','source toolbar','cancel control']){
  test('Aurora rejects an unsafe source edit on '+change,async t=>{
    const ctx=setup(t,'microsoft')
    ctx.aurora=true
    let unrelated=0
    ctx.onTools=button=>{
      if(change==='source toolbar'){
        const other=button.cloneNode(true)
        other.onclick=()=>unrelated++
        button.before(other)
      }
    }
    ctx.onSource=({dialog,field,title,root,apply,cancel})=>{
      if(change==='two dialogs')document.body.append(dialog.cloneNode(true))
      if(change==='disabled editor')root.setAttribute('aria-readonly','true')
      if(change==='locked field')field.readOnly=true
      if(change==='second save'){
        const duplicate=apply.cloneNode(true)
        duplicate.onclick=()=>unrelated++
        apply.before(duplicate)
      }
      if(change==='wrong source')field.value=field.value.replace('数据','另外的数据')
      if(change==='routed away')window.history.replaceState(null,'','/category/other/discussions/other/create')
      if(change==='cancel control')cancel.setAttribute('formaction','/post')
      field.oninput=()=>{
        if(change==='changed board')window.history.replaceState(null,'',location.pathname+'?postId=23')
        if(change==='changed title')title.value='其他标题'
        if(change==='changed root')root.replaceWith(root.cloneNode(true))
        if(change==='replaced draft')root.innerHTML='<p>刚恢复的旧内容</p>'
      }
    }
    const result=await ctx.send()
    assert.equal(unrelated,0)
    assert.equal(ctx.conversions||0,0)
    assert.ok(result.error,JSON.stringify(result))
    assert.equal(ctx.posts,0)
  })
}

test('Aurora ignores article links named like its own controls on the second visit',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.aurora=true
  const html=job.html+'<p><a href="https://example.org/">Load draft</a> <a href="https://example.org/b">Sign in</a> <a href="https://example.org/c">Source code</a></p>'
  const result=await ctx.send({html})
  assert.ok(result.url,result.error)
  assert.equal(ctx.conversions,1)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

for(const change of ['duplicate title','duplicate editor','visible login','restored','other board','disabled']){
  test('Microsoft protects the existing board before pasting on '+change,async t=>{
    const ctx=setup(t,'microsoft')
    let body
    ctx.setupEditor=({title,root})=>{
      body=root
      if(change==='duplicate title')title.insertAdjacentHTML('afterend','<input name="subject" value="另一篇草稿">')
      if(change==='duplicate editor')root.insertAdjacentHTML('afterend','<div contenteditable="true">另一篇草稿</div>')
      if(change==='visible login')document.body.insertAdjacentHTML('beforeend','<button>Sign In</button>')
      if(change==='disabled')title.readOnly=true
      title.oninput=()=>{
        if(change==='restored')queueMicrotask(()=>{root.innerHTML='<p>同步恢复的正文</p>'})
        if(change==='other board')window.history.replaceState(null,'',board.replace('/azure/','/developer/')+'/create')
      }
    }
    const result=await ctx.send()
    assert.ok(result.error,JSON.stringify(result))
    assert.deepEqual([ctx.writes,ctx.uploads,ctx.posts],[0,0,0])
    if(change==='restored')assert.equal(body.textContent,'同步恢复的正文')
  })
}

for(const source of ['cdn','aurora']){
  test('Microsoft checks reused '+source+' IDs against the distinct original files',async t=>{
    const ctx=setup(t,'microsoft')
    ctx.aurora=source==='aurora'
    const result=await ctx.send(twoImages)
    assert.match(result.error||'',/重复|图片不符/)
    assert.equal(result.hasDraftId,undefined)
    const retry=await ctx.send({...twoImages,verifyOnly:true})
    assert.match(retry.error||'',/重复|图片不符/)
    assert.deepEqual([ctx.writes,ctx.uploads,ctx.posts],[1,2,0])
  })
}
test('Microsoft accepts intentional duplicate photos and ignores hidden backup controls',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.setupEditor=({root})=>root.insertAdjacentHTML('afterend','<div hidden><input name="subject"><div contenteditable="true"></div></div>')
  const result=await ctx.send({...twoImages,images:[mockImage,{...mockImage,marker:'SECOND'}]})
  assert.ok(result.url,result.error)
  assert.deepEqual([ctx.writes,ctx.uploads,ctx.posts],[1,2,0])
})
test('Microsoft keeps query-based identifiers through recovery and rejects an actual swap',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.paths=['view?id=1&token=a','view?id=2&token=b']
  const result=await ctx.send(twoImages)
  assert.ok(result.url,result.error)
  const link=draftLink('microsoft',result.url)
  ctx.record.body=ctx.record.body.replaceAll('token=a','token=other')
  await openMicrosoftForum(link,12)
  ctx.record.body=ctx.record.body.replace(/id=([12])/g,(_,i)=>'id='+(3-Number(i)))
  await assert.rejects(openMicrosoftForum(link,12),/已变化/)
  assert.equal(ctx.writes,1)
})
test('Microsoft waits for a partial first snapshot to finish loading on reopen',async t=>{
  const ctx=setup(t,'microsoft')
  let reads=0
  ctx.beforeInspect=page=>{
    if(page===2)document.querySelector('div').innerHTML=++reads===1?'<p>加载正文</p>':ctx.record.body
  }
  const result=await ctx.send()
  assert.ok(result.url,result.error)
  assert.ok(reads>=3)
  assert.equal(ctx.writes,1)
})
test('Microsoft does not confirm a matching snapshot that changes immediately afterwards',async t=>{
  const ctx=setup(t,'microsoft')
  let reads=0
  ctx.beforeInspect=page=>{
    if(page===2&&++reads>=2)document.querySelector('div').innerHTML='<p>另一篇讨论</p>'
  }
  const result=await ctx.send()
  assert.equal(result.hasDraftId,true)
  assert.match(result.error,/已变化/)
  ctx.beforeInspect=undefined
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.equal(ctx.writes,1)
})
test('Microsoft cannot combine snapshots across an editor reload',async t=>{
  const ctx=setup(t,'microsoft')
  let reads=0
  ctx.beforeInspect=page=>{
    if(page!==2)return
    reads++
    const editor=document.querySelector('div')
    editor.hidden=reads===2
    if(reads>3)editor.innerHTML='<p>后来恢复的其他讨论</p>'
  }
  const result=await ctx.send()
  assert.equal(result.hasDraftId,true)
  assert.match(result.error||'',/已变化/)
  assert.equal(ctx.writes,1)
})
test('Microsoft skips a submit button disguised as recovery',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.setupEditor=({page})=>{
    if(page!==2)return
    const form=document.createElement('form')
    form.innerHTML='<button type="submit">Restore draft</button>'
    form.onsubmit=e=>{e.preventDefault();ctx.posts++}
    document.body.append(form)
  }
  const result=await ctx.send()
  assert.equal(ctx.posts,0)
  assert.equal(result.hasDraftId,true)
  assert.match(result.error||'',/恢复入口/)
})
test('Microsoft loads a restored autosave only once while the dialog is disappearing',async t=>{
  const ctx=setup(t,'microsoft')
  let clicks=0
  ctx.setupEditor=({page})=>{
    if(page!==2)return
    const restore=document.createElement('button')
    restore.textContent='Load Draft'
    restore.onclick=()=>{
      if(++clicks===1)setTimeout(()=>restore.remove(),12)
    }
    document.body.append(restore)
  }
  const result=await ctx.send()
  assert.ok(result.url,result.error)
  assert.equal(clicks,1)
  assert.equal(ctx.writes,1)
})

test('Microsoft finds an interrupted autosave only on exact readback and never repeats the paste',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.setupEditor=({title})=>{title.maxLength=200}
  ctx.storage['delivery:'+origin+':microsoft:'+job.taskId]={pending:true}
  ctx.record={title:job.title,body:job.html.replace('BODY_IMAGE','https://techcommunity.microsoft.com/images/1.png')}
  const mismatch=await ctx.send({verifyOnly:true,title:'other'})
  assert.match(mismatch.error,/标题不符/)
  const result=await ctx.send({verifyOnly:true,attempt:'retry'})
  assert.ok(result.url,result.error)
  assert.equal(ctx.writes+ctx.uploads+ctx.posts,0)
})

for(const action of ['save','verify'])for(const mode of ['same','changed','wrong body']){
  test('Google cold read after suspended '+action+' requires the exact owner and body / '+mode,async t=>{
    const ctx=setup(t,'googledev')
    ctx.suspendAfter=action
    ctx.onSuspended=()=>{
      if(mode==='changed')ctx.user=55
      if(mode==='wrong body')ctx.record.draft=ctx.record.draft.replace('foo','different')
    }
    const result=await ctx.send()
    if(mode==='same')assert.ok(result.url?.endsWith(ctx.key),JSON.stringify(result))
    else assert.match(result.error||'',mode==='changed'?/账号/:/不符/)
    assert.deepEqual(ctx.removed,[1,2])
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
  })
}

function profile(id){
  document.body.insertAdjacentHTML('afterbegin','<header><button data-testid="user-menu-button" data-user-id="'+id+'"></button></header>')
}
for(const action of ['fill','inspect'])for(const mode of ['same','changed','wrong body','no profile']){
  test('Microsoft cold read after suspended '+action+' checks the original profile / '+mode,async t=>{
    const ctx=setup(t,'microsoft')
    ctx.suspendAfter=action
    ctx.setupEditor=({page,title})=>{
      title.maxLength=200
      if(mode!=='no profile')profile(page===2&&mode==='changed'?'11119':'11117')
    }
    ctx.corrupt=mode==='wrong body'
    const result=await ctx.send()
    if(mode==='same')assert.ok(result.url?.startsWith(board+'#linkgo-'),JSON.stringify(result))
    else assert.match(result.error||'',mode==='changed'?/账号/:mode==='no profile'?/核对/:/不符/)
    assert.deepEqual(ctx.removed,mode==='no profile'?[1]:[1,2])
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
    assert.doesNotMatch(JSON.stringify(ctx.storage),/11117|11119/)
  })
}

test('Microsoft stops before paste when the signed-in user changes after setting the subject',async t=>{
  const ctx=setup(t,'microsoft')
  ctx.setupEditor=({title})=>{
    profile('11117')
    title.oninput=()=>{document.querySelector('header button').dataset.userId='11119'}
  }
  assert.match((await ctx.send()).error||'',/变化|账号/)
  assert.equal(ctx.posts+ctx.writes+ctx.uploads,0)
})

test('Microsoft checks the owner before clicking Load Draft on a fresh board',async t=>{
  const ctx=setup(t,'microsoft')
  let restores=0
  ctx.setupEditor=({page})=>{
    profile(page===1?'11117':'11119')
    if(page>1){
      const restore=document.createElement('button')
      restore.textContent='Load Draft'
      restore.onclick=()=>{restores++;restore.remove()}
      document.body.append(restore)
    }
  }
  assert.match((await ctx.send()).error||'',/账号/)
  assert.equal(restores,0)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

test('Google cannot reuse an upload acknowledged after the active account changed',async t=>{
  const ctx=setup(t,'googledev')
  ctx.afterUpload=()=>{ctx.liveUser=55}
  const result=await ctx.send()
  assert.match(result.error||'',/账号/)
  assert.doesNotMatch(JSON.stringify(ctx.storage),/upload:\/\/test/)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,0,0])
})

for(const platform of ['googledev','microsoft'])for(const stage of ['ready','write','read']){
  test(platform+' bounds non-returning page scripts at '+stage+' even after reopening',async t=>{
    const ctx=setup(t,platform)
    const ms=platform==='microsoft'
    if(ms)ctx.setupEditor=()=>profile('15051')
    const phase=stage==='ready'?'ready':stage==='read'?(ms?'inspect':'verify'):(ms?'fill':'save')
    const script=chrome.scripting.executeScript,timeout=AbortSignal.timeout
    let stalled=false
    t.mock.method(chrome.scripting,'executeScript',async options=>{
      if(options.args[0]!==phase)return script(options)
      stalled=true
      return new Promise(()=>{})
    })
    t.mock.method(AbortSignal,'timeout',duration=>{
      if(!stalled)return timeout(duration)
      stalled=false
      assert.ok(duration>=5000&&duration<=200000)
      const control=new AbortController()
      setImmediate(()=>control.abort())
      return control.signal
    })
    let timer
    try{
      const result=await Promise.race([ctx.send(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('editor never settled')),5000)
      })])
      assert.ok(result.error&&!result.url,JSON.stringify(result))
      assert.equal(ctx.posts,0)
      assert.equal(ctx.writes,stage==='read'?1:0)
      assert.equal(ctx.tabs.length,stage==='ready'?1:2)
      assert.deepEqual(ctx.removed,ctx.tabs.map((_,i)=>i+1))
    }finally{clearTimeout(timer)}
  })
}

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
