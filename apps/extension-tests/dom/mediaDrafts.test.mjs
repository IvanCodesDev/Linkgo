import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {mediaDraft} from '../../extension/mediaDraft.js'
import {mediaPage} from '../../extension/mediaPage.js'
import {draftLink,sohuWriter,neteaseWriter,mediaEditor} from '../../extension/draftLinks.mjs'
import {openLinkedDraft} from '../../extension/openLinkedDraft.js'

const title='城市采样与交叉对照'
const origin='http://localhost:5176'
const image='data:image/png;base64,YQ=='
const html='<p><img src="cover"></p><h2>记录</h2><p>首段</p><img src="body"><pre>x &lt; y\n  return x</pre><h6>末段</h6>'
const idFor=p=>p==='sohu'?'12345':'docId=LG53241'
function fixture(t,platform){
  const sohu=platform==='sohu'
  const writer=sohu?sohuWriter:neteaseWriter
  const ctx={tabs:[],revealed:[],writes:0,uploads:0,posts:0,storage:{},accounts:[{id:12}]}
  const original=new Map(['window','document','location','chrome','Event','DataTransfer','FileReader','HTMLInputElement','HTMLTextAreaElement'].map(k=>[k,globalThis[k]]))
  t.after(()=>{for(const [k,v] of original)if(v===undefined)delete globalThis[k];else globalThis[k]=v})
  const timeout=setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>timeout(fn,Math.min(ms,1),...args))
  globalThis.FileReader=class{async readAsDataURL(blob){
    this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
    this.onload()
  }}
  const realFetch=fetch
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(url.startsWith('data:'))return realFetch(url,opts)
    if(url.startsWith('/mpbp/bp/account/list')&&ctx.redirectLogin){
      window.history.replaceState(null,'','/')
      ctx.tabs[0].url=location.href
      document.body.innerHTML='<div>平台公告</div><span>登录 / 注册</span>'
      throw Error('request aborted')
    }
    if(url.startsWith('/mpbp/bp/account/list')){
      ctx.reads=(ctx.reads||0)+1
      ctx.onAccount?.(ctx.reads)
      return Response.json({success:ctx.accountOk,data:{data:[{accounts:ctx.accounts}]}},{status:ctx.readStatus?.shift()||200,headers:ctx.accountHeaders})
    }
    if(url==='/commons/front/outerUpload/image/file?accountId=12'){
      ctx.uploads++
      assert.equal(opts.body.get('file').type,'image/png')
      return Response.json({success:ctx.imageOk,url:ctx.urls?.shift()||(ctx.badImage?'https://other.invalid/file':'https://img.itc.cn/abc.png')},{status:ctx.imageStatus||200,headers:ctx.imageHeaders})
    }
    if(url==='/mpbp/bp/news/v4/news/draft/v2?accountId=12'){
      ctx.writes++
      const data=JSON.parse(opts.body)
      assert.equal(data.id,0)
      assert.equal(data.accountId,12)
      assert.equal(data.declareOriginal,false)
      ctx.article=data
      if(ctx.afterWrite)ctx.afterWrite()
      if(ctx.interrupt)throw Error('response lost')
      return Response.json({success:ctx.savedOk??true,data:idFor(platform),...ctx.saveFields},{status:ctx.saveStatus||200,headers:ctx.saveHeaders})
    }
    ctx.posts++
    throw Error('unrecognized operation')
  })
  globalThis.DataTransfer=class{files=[];items={add:f=>this.files.push(f)}}
  function page(url,tab){
    const dom=new JSDOM('<textarea placeholder="文章标题" class="netease-textarea"></textarea><div contenteditable="true" class="public-DraftEditor-content"></div><textarea placeholder="文章简介"></textarea><input type="file" accept=".docx,.doc"><button id="save">存草稿</button><button id="publish">发布</button>',{url})
    t.after(()=>dom.window.close())
    globalThis.window=dom.window
    for(const k of ['document','location','Event','HTMLInputElement','HTMLTextAreaElement'])globalThis[k]=window[k]
    window.HTMLElement.prototype.getClientRects=()=>[{}]
    Object.defineProperty(window.HTMLElement.prototype,'innerText',{get(){return this.textContent}})
    Object.defineProperty(window.HTMLImageElement.prototype,'complete',{get:()=>true})
    Object.defineProperty(window.HTMLImageElement.prototype,'naturalWidth',{get:()=>ctx.broken?0:540})
    if(ctx.login){document.body.innerHTML='<button>登录</button>';return}
    if(!url.startsWith(writer)){
      document.body.innerHTML='<ul></ul>'
      for(const state of ['草稿','已发布',...(ctx.ambiguous?['草稿']:[])]){
        const other=document.querySelectorAll('li').length?'9':''
        document.querySelector('ul').insertAdjacentHTML('beforeend','<li><span>'+title+'</span>'+state+'<a href="'+mediaEditor(platform,(ctx.listId||idFor(platform))+other)+'">修改</a></li>')
      }
      return
    }
    const [subject,summary]=document.querySelectorAll('textarea')
    if(ctx.summarySetup)ctx.summarySetup(summary)
    if(url===writer)ctx.setupWriter?.(document)
    const body=document.querySelector('div')
    if(url!==writer&&ctx.article){
      subject.value=ctx.article.title
      body.innerHTML=ctx.partial?'<p>首段</p>':ctx.flatten?ctx.article.content.replace(/\n +/g,' '):ctx.article.content
      ctx.readBack?.(body)
      summary.value=ctx.article.brief
    }else if(ctx.occupied)body.textContent='我的旧稿'
    const input=document.querySelector('input')
    Object.defineProperty(input,'files',{value:[],writable:true})
    input.onchange=()=>{
      ctx.uploads++
      ctx.filename=input.files[0].name
      if(ctx.useFilename)subject.value=ctx.filename
      body.innerHTML=html.replaceAll(/src="(cover|body)"/g,'src="https://img.126.net/$1.jpg"')
      ctx.imported?.(body)
    }
    document.querySelector('#publish').onclick=()=>ctx.posts++
    const button=document.querySelector('#save')
    if(ctx.noSave)button.remove()
    button.onclick=()=>{
      ctx.writes++
      ctx.article={title:subject.value,brief:summary.value,content:body.innerHTML}
      if(!ctx.stays)tab.url=mediaEditor(platform,idFor(platform))
    }
  }
  globalThis.chrome={tabs:{
    async create({active,url}){
      assert.equal(active,false)
      const tab={url:url===writer&&ctx.route||url,id:ctx.tabs.length+1,status:ctx.loading?'loading':'complete',windowId:3}
      ctx.tabs.push(tab);page(url,tab)
      if(tab.url!==url)window.history.replaceState(null,'',tab.url)
      if(ctx.management&&url===writer){
        tab.url=ctx.landing||(sohu?writer.replace('/addarticle',''):writer.replace('article-publish','content-manage'))
        window.history.replaceState(null,'',tab.url)
        document.body.innerHTML='<input placeholder="搜索标题关键字"><a href="'+ctx.management+'">图文</a>'
      }
      return tab
    },
    async get(id){return ctx.tabs[id-1]},async update(id,opts){
      if(opts.url){
        assert.deepEqual(opts,{url:writer})
        const tab=ctx.tabs[id-1]
        tab.url=writer
        ctx.routed=(ctx.routed||0)+1
        page(writer,tab)
      }else ctx.revealed.push(id)
    },async remove(){}
  },scripting:{async executeScript({func,args}){
    if(ctx.errorPage||ctx.firstPageError&&!ctx.routed)throw Error('Frame with ID 0 is showing error page')
    if(func===mediaPage&&args[0]==='import'&&ctx.lost){await func(...args);throw Error('frame removed')}
    if(func===mediaPage&&args[0]==='store'&&ctx.lostSave){await func(...args);throw Error('frame removed')}
    if(func===mediaPage&&args[0]==='find'&&ctx.listSnapshot)document.querySelector('ul').innerHTML=ctx.listSnapshot()
    if(func===mediaPage&&args[0]==='store')ctx.beforeSave?.(document.querySelector('div'))
    if(func===mediaPage&&args[0]==='inspect'&&ctx.snapshots?.length)
      document.querySelector('div').innerHTML=ctx.snapshots.shift()?ctx.article.content:'<p>首段</p>'
    const result=func===mediaPage||args?.length===1?await func(...args):undefined
    if(func===mediaPage&&args[0]==='finish'&&ctx.reorderKeys&&result.references){
      const {links,photos}=result.references
      result.references={links,photos}
    }
    return [{result}]
  }},storage:{local:{
    async get(k){return {[k]:ctx.storage[k]}},async set(record){Object.assign(ctx.storage,structuredClone(record))},
    async remove(k){delete ctx.storage[k]}
  }}}
  ctx.send=async(extra={})=>{
    const msg={taskId:'media-test',platform,title,excerpt:'摘要样本',html,images:sohu?[{marker:'cover',source:image},{marker:'body',source:image}]:[],word:sohu?undefined:'UEsDBA==',...extra}
    await startDelivery(msg,origin,mediaDraft,{waitForResult:true})
    return (await deliveryStatus(msg,origin)).result
  }
  return ctx
}

const distinct=[{marker:'cover',source:image},{marker:'body',source:image.replace('YQ==','Yg==')}]
for(const [mode,content,files] of [
  ['single',html.replace('src="body"', "src='body'"),distinct],
  ['no image','<p>cover body</p>',distinct],
  ['comment','<p>正文</p><!-- <img src="cover"><img src="body"> -->',distinct],
  ['duplicate marker',html,[distinct[0],{...distinct[1],marker:'cover'}]],
  ['attribute','<p title=\' src="cover"\'>body</p><img src="body">',distinct],
  ['detached',html.replace('<img src="body">','<p>body</p>'),distinct],
  ['missing second',html,distinct.slice(0,1)],
  ['ambiguous',html.replace('src="body"','src="body" src="cover"'),distinct],
  ['extra','<img src="xtra">'+html,distinct],
  ['late missing',html.replace('<img src="body">',''),distinct],
  ['unused cover',html.replace('<img src="cover">','<span>cover</span>'),distinct]
]){
  test('sohu / picture plan '+mode,async t=>{
    const ctx=fixture(t,'sohu')
    ctx.urls=['https://img.itc.cn/first.png','https://img.itc.cn/second.png']
    const res=await ctx.send({html:content,images:files,cover:'cover'})
    if(mode==='single'){
      assert.ok(res.url,res.error)
      assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[2,1,0])
    }else{
      assert.deepEqual([ctx.tabs.length,ctx.uploads,ctx.writes,ctx.posts],[0,0,0,0],JSON.stringify(res))
      assert.ok(res.error)
    }
  })
}
test('Sohu does not save if the editor moved a picture while parsing a malformed table',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.urls=['https://img.itc.cn/first.png','https://img.itc.cn/second.png']
  const html='<table><tr><td><img src="cover"></td></tr><img src="body"></table>'
  const result=await ctx.send({html,images:distinct})
  assert.match(result.error||'',/图片位置/)
  assert.deepEqual([ctx.writes,ctx.posts],[0,0])
})

function flipPictures(body){
  const [first,second]=body.querySelectorAll('img')
  const url=first.src
  first.src=second.src
  second.src=url
}
for(const platform of ['sohu','netease']){
  test(platform+' rejects reordered pictures in a numbered draft and keeps checking the same media',async t=>{
    const ctx=fixture(t,platform)
    ctx.urls=['https://img.itc.cn/first.png','https://img.itc.cn/second.png']
    ctx.readBack=flipPictures
    const pending=await ctx.send(platform==='sohu'?{images:distinct}:{})
    assert.equal(pending.hasDraftId,true,pending.url)
    const changed=await ctx.send({verifyOnly:true,requireDraftId:true,html:'',images:[],word:undefined,mediaDigest:'a'.repeat(64)})
    assert.match(changed.error,/图片|配图/)
    ctx.readBack=body=>{for(const img of body.querySelectorAll('img'))img.src+='?expires=4400000000'}
    const checked=await ctx.send({verifyOnly:true,requireDraftId:true,html:'',images:[],word:undefined})
    assert.ok(checked.url,checked.error)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[platform==='sohu'?2:1,1,0])
  })
  test(platform+' checks photo identity after an unnumbered save without accepting an older same-title draft',async t=>{
    const ctx=fixture(t,platform)
    ctx.urls=['https://img.itc.cn/first.png','https://img.itc.cn/second.png']
    ctx.interrupt=ctx.stays=ctx.lostSave=true
    ctx.readBack=flipPictures
    const extra=platform==='sohu'?{images:distinct}:{}
    const pending=await ctx.send(extra)
    assert.match(pending.error,/核对草稿箱/)
    assert.match((await ctx.send({...extra,verifyOnly:true})).error,/图片|配图/)
    ctx.readBack=undefined
    const checked=await ctx.send({...extra,verifyOnly:true})
    assert.ok(checked.url,checked.error)
    assert.equal(ctx.writes,1)
    assert.equal(ctx.posts,0)
  })
}

test('Sohu blocks two files assigned the same CDN object and only retries the conflicting transfer',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.urls=['https://img.itc.cn/same.png?x=1','https://new.itc.cn/same.png?x=2','https://img.itc.cn/other.png']
  const result=await ctx.send({images:distinct})
  assert.match(result.error,/第 2\/2 张图片.*重复/)
  assert.equal(ctx.writes,0)
  assert.ok((await ctx.send({images:distinct})).url)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[3,1,0])
})
for(const stage of ['account','image','save']){
  test('Sohu does not trust partial HTTP 206 data during '+stage,async t=>{
    const ctx=fixture(t,'sohu')
    if(stage==='account')ctx.readStatus=[206,206,206]
    else ctx[stage+'Status']=206
    const result=await ctx.send()
    assert.match(result.error,stage==='save'?/核对草稿箱/:/206|不完整/)
    assert.equal(ctx.writes,stage==='save'?1:0)
    assert.equal(ctx.uploads,stage==='account'?0:1)
    assert.equal(ctx.posts,0)
    if(stage==='save'){
      const checked=await ctx.send({verifyOnly:true})
      assert.ok(checked.url,checked.error)
      assert.equal(ctx.writes,1)
    }
  })
}
for(const stage of ['account','image','save'])for(const header of ['Content-Range','Retry-After']){
  test('Sohu ignores incomplete '+stage+' data with '+header,async t=>{
    const ctx=fixture(t,'sohu')
    ctx[stage+'Headers']={[header]:header==='Content-Range'?'bytes 0-25/35':'10'}
    if(header==='Retry-After'&&stage==='account')ctx.readStatus=[503,200]
    const result=await ctx.send()
    assert.match(result.error,stage==='save'?/核对草稿箱/:/未确认|不完整|稍后|503/)
    if(stage==='account')assert.equal(ctx.reads,1)
    assert.equal(ctx.writes,Number(stage==='save'))
    assert.equal(ctx.uploads,Number(stage!=='account'))
    assert.equal(ctx.posts,0)
    if(stage==='save'){
      assert.equal((await ctx.send()).error,result.error)
      assert.ok((await ctx.send({verifyOnly:true})).url)
      assert.equal(ctx.writes,1)
    }
  })
}
for(const saveFields of [{code:500},{error:'retry'},{data:['12345']},{data:{id:'12345',success:false}}]){
  test('Sohu rejects a contradictory save envelope '+JSON.stringify(saveFields),async t=>{
    const ctx=fixture(t,'sohu')
    ctx.saveFields=saveFields
    const result=await ctx.send()
    assert.match(result.error,/核对草稿箱/)
    assert.equal((await ctx.send()).error,result.error)
    assert.equal(ctx.writes,1)
  })
}
for(const stage of ['import','store','save'])test('Media writer with a suspended '+stage+' never resends the original',async t=>{
  const ctx=fixture(t,stage==='save'?'sohu':'netease')
  const execute=chrome.scripting.executeScript
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  let count=0
  t.mock.method(AbortSignal,'timeout',ms=>{
    if(ms<=45000)return timeout(ms)
    const c=new AbortController()
    setImmediate(()=>c.abort())
    return c.signal
  })
  chrome.scripting.executeScript=async spec=>{
    const result=await execute(spec)
    if(spec.args[0]===stage){count++;return new Promise(()=>{})}
    return result
  }
  const result=await ctx.send()
  if(stage==='store')assert.ok(result.url,result.error)
  else assert.match(result.error,/核对草稿箱/)
  assert.deepEqual(await ctx.send(),result)
  assert.equal(ctx.writes,Number(stage!=='import'))
  assert.equal(ctx.posts,0)
  assert.equal(count,1)
})
test('Sohu preserves object query IDs even when all media use a single path',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.urls=['https://img.itc.cn/view?imageId=1','https://img.itc.cn/view?imageId=2']
  const result=await ctx.send({images:distinct})
  assert.ok(result.url,result.error)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[2,1,0])
})
test('NetEase detects a swapped query-based image even after a change in signature',async t=>{
  const ctx=fixture(t,'netease')
  ctx.imported=body=>body.querySelectorAll('img').forEach((img,i)=>{img.src='https://img.126.net/object?id='+i+'&token=a'})
  ctx.readBack=body=>body.querySelectorAll('img').forEach((img,i)=>{img.src='https://img.126.net/object?id='+(1-i)+'&token=b'})
  const result=await ctx.send()
  assert.equal(result.hasDraftId,true,result.url)
  ctx.readBack=body=>body.querySelectorAll('img').forEach((img,i)=>{img.src='https://cdn.126.net/object?token=b&id='+i})
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})
for(const field of ['accountOk','imageOk','savedOk']){
  test('Sohu ignores stale data inside failed responses: '+field,async t=>{
    const ctx=fixture(t,'sohu')
    ctx[field]=false
    const result=await ctx.send()
    assert.match(result.error||'',field==='savedOk'?/核对草稿箱/:/账号|配图/)
    assert.equal(ctx.writes,field==='savedOk'?1:0)
    assert.equal(ctx.uploads,field==='accountOk'?0:1)
    assert.equal(ctx.posts,0)
    if(field==='savedOk'){
      assert.ok((await ctx.send({verifyOnly:true})).url)
      assert.equal(ctx.writes,1)
    }
  })
}
test('Sohu stops if an account query redirects to another draft before submission',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.onAccount=n=>{
    if(n===3){
      const url=mediaEditor('sohu','1234')
      window.history.replaceState(null,'',url)
      ctx.tabs[0].url=url
    }
  }
  const result=await ctx.send()
  assert.match(result.error||'',/稿件|写作页|账号/)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,0,0])
})
test('Sohu rejects a URL naming an inaccessible account even if one account was returned',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.route=sohuWriter+'?accountId=24'
  assert.match((await ctx.send()).error||'',/账号/)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[0,0,0])
})
test('Sohu does not send a malformed or unsafe account number through another login loop',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.accounts=[{id:'9007199254740993'}]
  const result=await ctx.send()
  assert.match(result.error||'',/账号编号/)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[0,0,0])
})
test('Sohu verifies a changed account URL without using a new owner to look up the draft',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.partial=true
  assert.equal((await ctx.send()).hasDraftId,true)
  ctx.partial=false
  ctx.onAccount=()=>{
    const url=mediaEditor('sohu','1234')
    window.history.replaceState(null,'',url)
    ctx.tabs.at(-1).url=url
  }
  assert.match((await ctx.send({verifyOnly:true})).error||'',/核对草稿箱|切换/)
  ctx.onAccount=undefined
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})
test('Sohu can retry an unavailable account read without repeating uploads or posts',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.readStatus=[503,200]
  const result=await ctx.send()
  assert.ok(result.url,result.error)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})
test('Sohu rechecks the original author before confirming the draft even after a restart',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.afterWrite=()=>{ctx.accounts=[{id:22}]}
  assert.equal((await ctx.send()).hasDraftId,true)
  assert.match((await ctx.send({verifyOnly:true})).error,/账号/)
  ctx.accounts=[{id:12}]
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})
for(const extra of ['<textarea placeholder="文章标题">原稿</textarea>','<div contenteditable="true" class="ProseMirror">原稿</div>']){
  test('NetEase stops before Word import when a second '+(extra.includes('textarea')?'title':'editor')+' is visible',async t=>{
    const ctx=fixture(t,'netease')
    ctx.setupWriter=doc=>doc.body.insertAdjacentHTML('beforeend',extra)
    assert.match((await ctx.send()).error,/多个|唯一/)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[0,0,0])
  })
}
for(const change of ['swapped','preview','navigated']){
  test('NetEase does not save if media or the current draft changed just before save: '+change,async t=>{
    const ctx=fixture(t,'netease')
    ctx.beforeSave=body=>{
      if(change==='swapped')flipPictures(body)
      if(change==='preview')body.querySelector('img').src='blob:https://mp.163.com/local-preview'
      if(change==='navigated'){
        const url=mediaEditor('netease','docId=other')
        window.history.replaceState(null,'',url)
        ctx.tabs[0].url=url
      }
    }
    const result=await ctx.send()
    assert.match(result.error,/核对草稿箱/)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,0,0])
  })
}

test('NetEase accepts the same references when Chromium returns object keys in a different order',async t=>{
  const ctx=fixture(t,'netease')
  ctx.reorderKeys=true
  const result=await ctx.send()
  assert.ok(result.url,result.error)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})

test('NetEase accepts menu parameters on a blank writer and clips a summary only between graphemes',async t=>{
  const ctx=fixture(t,'netease')
  ctx.management=neteaseWriter.replace('#','?source=menu#')+'/?from=nav'
  ctx.summarySetup=summary=>{summary.maxLength=7}
  const result=await ctx.send({excerpt:'自定摘要 👩‍💻 的尾段'})
  assert.equal(result.url,mediaEditor('netease',idFor('netease')),result.error)
  assert.equal(ctx.routed,1)
  assert.equal(ctx.article.brief,'自定摘要')
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

test('NetEase leaves two competing summary controls untouched',async t=>{
  const ctx=fixture(t,'netease')
  ctx.summarySetup=summary=>summary.after(summary.cloneNode())
  await ctx.send()
  assert.equal(ctx.article.brief,'')
  assert.equal(ctx.posts,0)
})

for(const platform of ['sohu','netease']){
  test(platform+' locates a delayed draft before accepting a confirmed retry',async t=>{
    const ctx=fixture(t,platform)
    const key=['delivery',origin,platform,'media-test'].join(':')
    ctx.storage[key]={needsCheck:true,result:{error:'未确认保存，请核对草稿箱'}}
    ctx.article={title,content:html.replaceAll(/src="(cover|body)"/g,'src="https://img.example.com/$1.png"'),brief:'摘要样本'}
    let checks=0
    ctx.listSnapshot=()=>++checks<4?'<li class="empty">暂无草稿</li>':
      '<li><span>'+title+'</span>草稿<a href="'+mediaEditor(platform,idFor(platform))+'">修改</a></li>'
    const result=await ctx.send({confirmedNoDraft:true,checkBeforeRetry:false})
    assert.equal(result.url,mediaEditor(platform,idFor(platform)),result.error)
    assert.equal(checks,4)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[0,0,0])
  })
  test(platform+' never treats an unreadable list or an unresolved same-title draft as empty',async t=>{
    const ctx=fixture(t,platform)
    const key=['delivery',origin,platform,'media-test'].join(':')
    ctx.storage[key]={needsCheck:false,result:{error:'Frame with ID 0 is showing error page'}}
    ctx.listSnapshot=()=>''
    const retry=()=>ctx.send({confirmedNoDraft:true})
    assert.match((await retry()).error,/未能读取内容管理列表/)
    ctx.listSnapshot=()=>'<li><span>'+title+'</span>草稿<button>编辑</button></li><li class="empty">暂无文章</li>'
    assert.match((await retry()).error,/核对草稿箱/)
    ctx.listSnapshot=()=>'<li class="empty" aria-busy="true">暂无作品</li>'
    assert.match((await retry()).error,/未能读取内容管理列表/)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[0,0,0])
    ctx.listSnapshot=()=>'<li class="empty">暂无作品</li>'
    const result=await retry()
    assert.equal(result.url,mediaEditor(platform,idFor(platform)),result.error)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
  })
  test(platform+' reads a legacy Chrome error only from local evidence and blocks a stale send',async t=>{
    const ctx=fixture(t,platform)
    const error='Frame with ID 0 is showing error page.'
    const key=['delivery',origin,platform,'media-test'].join(':')
    const check={verifyOnly:true,receiptId:idFor(platform)+'9',images:[],word:undefined}
    await assert.rejects(ctx.send({...check,error}),/没有可核对的草稿编号/)
    ctx.storage[key]={needsCheck:false,result:{error}}
    assert.equal((await ctx.send()).error,error)
    assert.equal(ctx.tabs.length,0)
    ctx.article={title,content:html.replaceAll(/src="(cover|body)"/g,'src="https://img.example.com/$1.png"'),brief:'摘要样本'}
    const result=await ctx.send(check)
    assert.equal(result.url,mediaEditor(platform,idFor(platform)),result.error)
    assert.equal(ctx.tabs.length,2)
    assert.equal(ctx.tabs[1].url,result.url)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[0,0,0])
  })
  test(platform+' waits for two complete snapshots when text appears before pictures',async t=>{
    const ctx=fixture(t,platform)
    ctx.snapshots=[false,true,false,true,true]
    const result=await ctx.send()
    assert.equal(result.url,mediaEditor(platform,idFor(platform)),result.error)
    assert.equal(ctx.snapshots.length,0)
    assert.equal(ctx.writes,1)
    assert.equal(ctx.posts,0)
  })
  test(platform+' returns to a known blank writer once after a management redirect, without focus',async t=>{
    const ctx=fixture(t,platform)
    ctx.management=platform==='netease'?neteaseWriter:sohuWriter
    const result=await ctx.send()
    assert.equal(result.url,mediaEditor(platform,idFor(platform)),result.error)
    assert.equal(ctx.routed,1)
    assert.equal(ctx.writes,1)
    assert.equal(ctx.posts,0)
    assert.deepEqual(ctx.revealed,[])
  })
  test(platform+' never follows a management link to another document',async t=>{
    const ctx=fixture(t,platform)
    ctx.management=mediaEditor(platform,idFor(platform))
    assert.match((await ctx.send()).error,/未进入新建图文页/)
    assert.equal(ctx.routed,undefined)
    assert.equal(ctx.writes+ctx.posts+ctx.uploads,0)
  })
  test(platform+' uses a committed interactive writer while assets are loading',async t=>{
    const ctx=fixture(t,platform)
    ctx.loading=true
    ctx.route=platform==='netease'?neteaseWriter.replace('#','?source=menu#')+'/?from=nav':sohuWriter+'/?accountId=12'
    const saved=await ctx.send()
    assert.equal(saved.url,mediaEditor(platform,idFor(platform)),saved.error)
    assert.equal(ctx.writes,1)
    assert.equal(ctx.posts,0)
  })
  test(platform+' verifies a separate editor, keeps the excerpt and opens only by request',async t=>{
    const ctx=fixture(t,platform)
    const result=await ctx.send()
    assert.equal(result.url,mediaEditor(platform,idFor(platform)),result.error)
    assert.equal(ctx.article.brief,'摘要样本')
    assert.equal(ctx.uploads,1)
    if(platform==='netease')assert.equal(ctx.filename,title+'.docx')
    assert.match(ctx.article.content,/return x/)
    assert.deepEqual(ctx.revealed,[])
    await openLinkedDraft(platform,result.url,3,title)
    assert.deepEqual(ctx.revealed,[3])
    assert.equal(ctx.writes,1)
    assert.equal(ctx.posts,0)
  })
  test(platform+' treats partial readback as unconfirmed and rechecks without resubmitting',async t=>{
    const ctx=fixture(t,platform)
    ctx.partial=true
    assert.equal((await ctx.send()).hasDraftId,true)
    ctx.partial=false
    assert.ok((await ctx.send({verifyOnly:true,requireDraftId:true,html:'',images:[],word:undefined})).url)
    assert.equal(ctx.writes,1)
    assert.equal(ctx.posts,0)
  })
  test(platform+' detects logged out accounts before upload',async t=>{
    const ctx=fixture(t,platform)
    ctx.login=true
    assert.match((await ctx.send()).error,/请登录/)
    assert.equal(ctx.uploads+ctx.writes+ctx.posts,0)
  })
  test(platform+' rejects links for other platforms and ambiguous IDs',()=>{
    const url=mediaEditor(platform,idFor(platform))
    assert.equal(draftLink(platform,url).id,idFor(platform))
    const tracked=platform==='netease'?url.replace('#','?from=home#').replace('publish?','publish/?'):url.replace('article?','article/?')
    assert.equal(draftLink(platform,tracked).url,url)
    if(platform==='netease')assert.throws(()=>draftLink(platform,url.replace('#','?docId=other#')))
    assert.throws(()=>draftLink(platform,url.replace('https:','http:')))
    assert.throws(()=>draftLink(platform,url+'&id=5'))
    assert.throws(()=>draftLink(platform,url.replace('https://','https://example.org@')))
    assert.throws(()=>draftLink(platform,platform==='sohu'?neteaseWriter+'?id=5':sohuWriter+'?contentStatus=2&id=5'))
    assert.throws(()=>draftLink(platform,platform==='sohu'?sohuWriter+'?contentStatus=1&id=8':neteaseWriter))
  })
}
test('Sohu recognizes the guest homepage after navigation interrupts the account request',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.redirectLogin=true
  assert.match((await ctx.send()).error,/请登录搜狐号/)
  assert.equal(ctx.uploads+ctx.writes+ctx.posts,0)
})
test('NetEase reports a browser error page before attempting import',async t=>{
  const ctx=fixture(t,'netease')
  ctx.errorPage=true
  assert.match((await ctx.send()).error,/网易号网页加载失败/)
  assert.equal(ctx.routed,1)
  assert.equal(ctx.uploads+ctx.writes+ctx.posts,0)
})
test('NetEase only retries the blank route before the first Word import',async t=>{
  const ctx=fixture(t,'netease')
  ctx.firstPageError=true
  ctx.useFilename=true
  const title='采样: A/B 对照'
  const result=await ctx.send({title})
  assert.equal(result.url,mediaEditor('netease',idFor('netease')),result.error)
  assert.equal(ctx.routed,1)
  assert.equal(ctx.filename,'采样_ A_B 对照.docx')
  assert.equal(ctx.article.title,title)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})
test('NetEase accepts a blank writer link from the dashboard, never from a document route',async t=>{
  const ctx=fixture(t,'netease')
  ctx.management=neteaseWriter
  ctx.landing=neteaseWriter.replace('article-publish','home?draftId=33')
  assert.match((await ctx.send()).error,/未进入新建图文页/)
  assert.equal(ctx.routed,undefined)
  ctx.landing=neteaseWriter.split('#')[0]
  assert.ok((await ctx.send({taskId:'home'})).url)
  assert.equal(ctx.routed,1)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})
for(const stays of [true,false]){
  test('NetEase recovers a lost save response by '+(stays?'draft list':'editor URL')+' without a second click',async t=>{
    const ctx=fixture(t,'netease')
    ctx.lostSave=true
    ctx.stays=stays
    const result=await ctx.send()
    assert.equal(result.url,mediaEditor('netease',idFor('netease')),result.error)
    assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
  })
}
test('a login redirect while locating an unnumbered draft keeps the job read-only',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.interrupt=true
  assert.match((await ctx.send()).error,/核对草稿箱/)
  ctx.login=true
  assert.match((await ctx.send({verifyOnly:true})).error,/未确认保存.*登录.*核对草稿箱/)
  ctx.login=false
  ctx.interrupt=false
  assert.match((await ctx.send()).error,/核对草稿箱/)
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.equal(ctx.writes,1)
})
test('Sohu flags flattened code and never promotes a broken picture to a saved draft',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.flatten=true
  assert.equal((await ctx.send()).hasDraftId,true)
  ctx.flatten=false
  ctx.broken=true
  assert.match((await ctx.send({verifyOnly:true})).error,/配图尚未加载/)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

test('Sohu stops before submitting with an unknown subaccount or an invalid upload',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.accounts.push({id:23})
  assert.match((await ctx.send()).error,/多个搜狐号/)
  ctx.accounts.pop()
  ctx.badImage=true
  assert.match((await ctx.send({taskId:'bad'})).error,/有效配图/)
  assert.equal(ctx.posts+ctx.writes,0)
})
test('Sohu recovers from a lost reply by matching a unique draft and checking the full editor',async t=>{
  const ctx=fixture(t,'sohu')
  ctx.interrupt=true
  assert.match((await ctx.send()).error,/核对草稿箱/)
  ctx.ambiguous=true
  assert.match((await ctx.send({verifyOnly:true})).error,/多篇同名/)
  ctx.ambiguous=false
  assert.ok((await ctx.send({verifyOnly:true})).url)
  assert.equal(ctx.writes,1)
})
for(const route of [neteaseWriter+'?draftId=23',neteaseWriter.replace('#','?doc%49d=17#'),sohuWriter+'?id=5']){
  test('Refuses an existing document on '+route,async t=>{
    const ctx=fixture(t,route.startsWith(sohuWriter)?'sohu':'netease')
    ctx.route=route
    assert.match((await ctx.send()).error,/其他稿件/)
    assert.equal(ctx.uploads+ctx.writes+ctx.posts,0)
  })
}
test('NetEase treats a missing Word import reply as uncertain, never repeats the import',async t=>{
  const ctx=fixture(t,'netease')
  ctx.lost=true
  assert.match((await ctx.send()).error,/导入回执中断.*核对草稿箱/)
  assert.equal(ctx.uploads,1)
  assert.equal(ctx.writes+ctx.posts,0)
})

test('NetEase does not overwrite an existing editor or fall back to Publish',async t=>{
  const ctx=fixture(t,'netease')
  ctx.occupied=true
  assert.match((await ctx.send()).error,/已有内容/)
  assert.equal(ctx.uploads,0)
  ctx.occupied=false
  ctx.noSave=true
  assert.match((await ctx.send({taskId:'no-button'})).error,/存草稿按钮/)
  assert.equal(ctx.posts+ctx.writes,0)
})
test('NetEase can recover a saved article when the writer stays on the create route',async t=>{
  const ctx=fixture(t,'netease')
  ctx.stays=true
  const result=await ctx.send()
  assert.ok(result.url,result.error)
  assert.equal(ctx.writes,1)
  assert.equal(ctx.posts,0)
})

test('NetEase never pins an older same-title list match while waiting for a new draft to appear',async t=>{
  const ctx=fixture(t,'netease')
  ctx.stays=ctx.lostSave=ctx.partial=true
  ctx.listId='docId=OLD123'
  const pending=await ctx.send()
  assert.match(pending.error,/核对草稿箱.*正文或图片位置不符/)
  assert.equal(pending.hasDraftId,undefined)
  assert.doesNotMatch(JSON.stringify(ctx.storage),/OLD123/)
  ctx.listId=undefined
  ctx.partial=false
  const checked=await ctx.send({verifyOnly:true})
  assert.equal(checked.url,mediaEditor('netease',idFor('netease')),checked.error)
  assert.deepEqual([ctx.uploads,ctx.writes,ctx.posts],[1,1,0])
})
