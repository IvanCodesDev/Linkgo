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
    if(url.startsWith('/mpbp/bp/account/list'))return Response.json({data:{data:[{accounts:ctx.accounts}]}})
    if(url==='/commons/front/outerUpload/image/file?accountId=12'){
      ctx.uploads++
      assert.equal(opts.body.get('file').type,'image/png')
      return Response.json({url:ctx.badImage?'https://other.invalid/file':'https://img.itc.cn/abc.png'})
    }
    if(url==='/mpbp/bp/news/v4/news/draft/v2?accountId=12'){
      ctx.writes++
      const data=JSON.parse(opts.body)
      assert.equal(data.id,0)
      assert.equal(data.accountId,12)
      assert.equal(data.declareOriginal,false)
      ctx.article=data
      if(ctx.interrupt)throw Error('response lost')
      return Response.json({success:true,data:idFor(platform)})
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
        document.querySelector('ul').insertAdjacentHTML('beforeend','<li><span>'+title+'</span>'+state+'<a href="'+mediaEditor(platform,idFor(platform)+other)+'">修改</a></li>')
      }
      return
    }
    const [subject,summary]=document.querySelectorAll('textarea')
    const body=document.querySelector('div')
    if(url!==writer&&ctx.article){
      subject.value=ctx.article.title
      body.innerHTML=ctx.partial?'<p>首段</p>':ctx.flatten?ctx.article.content.replace(/\n +/g,' '):ctx.article.content
      summary.value=ctx.article.brief
    }else if(ctx.occupied)body.textContent='我的旧稿'
    const input=document.querySelector('input')
    Object.defineProperty(input,'files',{value:[],writable:true})
    input.onchange=()=>{
      ctx.uploads++
      ctx.filename=input.files[0].name
      body.innerHTML=html.replaceAll(/src="(cover|body)"/g,'src="https://img.126.net/$1.jpg"')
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
      const tab={url,id:ctx.tabs.length+1,status:'complete',windowId:3}
      ctx.tabs.push(tab);page(url,tab);return tab
    },
    async get(id){return ctx.tabs[id-1]},async update(id){ctx.revealed.push(id)},async remove(){}
  },scripting:{async executeScript({func,args}){
    return [{result:func===mediaPage?await func(...args):undefined}]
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

for(const platform of ['sohu','netease']){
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
    assert.throws(()=>draftLink(platform,url.replace('https:','http:')))
    assert.throws(()=>draftLink(platform,url+'&id=5'))
    assert.throws(()=>draftLink(platform,url.replace('https://','https://example.org@')))
    assert.throws(()=>draftLink(platform,platform==='sohu'?neteaseWriter+'?id=5':sohuWriter+'?contentStatus=2&id=5'))
    assert.throws(()=>draftLink(platform,platform==='sohu'?sohuWriter+'?contentStatus=1&id=8':neteaseWriter))
  })
}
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
