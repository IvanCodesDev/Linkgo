import test from 'node:test'
import assert from 'node:assert/strict'
import {csdnEditor} from '../extension/csdn.js'
import {createJuejinDraft,juejinBody,saveJuejin} from '../extension/juejinDraft.js'
import {volcengineBody} from '../extension/volcengineDraft.js'
import {primebotInline} from '../studio/src/formulaRenderer.ts'

test('CSDN preserves an existing article and saves and verifies a distinct draft',async t=>{
  globalThis.location=new URL('https://editor.csdn.net/md/')
  const current={value:'旧稿',maxLength:100}
  const calls=[]
  const load=()=>({A:{request:async options=>{
    calls.push(options)
    return options.method==='GET'?{body:{data:{article_id:1234,title:'新稿',markdowncontent:'## 第一节\n'}}}:
      {body:{code:200,data:{id:1234}}}
  }}})
  load.m={58230:true}
  globalThis.window={webpackChunkcsdnEdit:{push([,,callback]){callback(load)}}}
  globalThis.document={querySelector:()=>current}
  t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.location})
  const article={title:'新稿',markdown:'## 第一节',html:'<h2>第一节</h2>'}
  assert.ok((await csdnEditor('ready',article)).ready)
  const {id}=await csdnEditor('save',article)
  assert.equal(id,'1234')
  assert.equal(calls[0].body.id,'')
  assert.equal(calls[0].body.pubStatus,'draft')
  assert.equal(calls[0].body.status,2)
  assert.ok((await csdnEditor('verify',{...article,id})).verified)
  assert.equal((await csdnEditor('verify',{...article,id:'4321'})).verified,false)
  assert.equal((await csdnEditor('verify',{...article,id,markdown:'正文被截断'})).verified,false)
  assert.equal(current.value,'旧稿')
  assert.equal(calls.filter(c=>c.method==='POST').length,1)
})

test('CSDN requires a complete reply and a single precise ID, even when the text matches',async t=>{
  globalThis.location=new URL('https://editor.csdn.net/md/')
  let reply
  const load=Object.assign(()=>({A:{request:async()=>reply}}),{m:{58230:true}})
  globalThis.window={webpackChunkcsdnEdit:{push:entry=>entry[2](load)}}
  t.after(()=>{delete globalThis.location;delete globalThis.window})
  const article={title:'新稿',markdown:'## 第一节',html:'<h2>第一节</h2>'}
  const id='112345',data={id,title:article.title,markdowncontent:article.markdown}
  const success={code:200,data}
  for(reply of [
    {status:502,body:success},{status:206,body:success},{ok:false,body:success},
    {headers:{'Content-Range':'bytes 0-12/13'},body:success},
    {headers:new Headers({'Retry-After':'15'}),body:success},
    {body:{...success,code:401}},{body:{...success,success:false}},{body:{...success,code:[200]}},
    {body:{...success,data:{...data,id:[id]}}},{body:{...success,data:{...data,article_id:'22222'}}},
    {body:{...success,data:{...data,id:Number.MAX_SAFE_INTEGER+1}}}
  ]){
    const check=await csdnEditor('verify',{...article,id})
    assert.notEqual(check.verified,true,JSON.stringify(reply))
    assert.match((await csdnEditor('save',article)).error,/核对草稿箱/)
  }
  for(const code of [0,'0',200,'200',undefined]){
    reply={status:200,body:{code,data:{...data,article_id:Number(id)}}}
    assert.deepEqual(await csdnEditor('verify',{...article,id}),{verified:true})
    assert.deepEqual(await csdnEditor('save',article),{id})
  }
  reply={status:401,body:{code:401}}
  assert.match((await csdnEditor('save',article)).error,/请登录/)
  reply={body:{code:400,message:'标题不合规'}}
  assert.match((await csdnEditor('save',article)).error,/拒绝保存草稿/)
})

test('Juejin uses a draft endpoint and preserves its 64-bit ID',async t=>{
  const prior=globalThis.fetch
  globalThis.location=new URL('https://juejin.cn/creator/content/article/drafts')
  t.after(()=>{globalThis.fetch=prior;delete globalThis.location})
  const id='7717873434252722210'
  let request
  globalThis.fetch=async(url,opts)=>{
    request={url,opts}
    return Response.json({err_no:0,data:{id}})
  }
  assert.deepEqual(await createJuejinDraft('{}'),{id})
  assert.equal(request.url,'https://api.juejin.cn/content_api/v1/article_draft/create')
  assert.equal(request.opts.credentials,'include')
})

test('Juejin cannot switch writers or clear the pending write on incomplete or conflicting save replies',async t=>{
  let response
  t.mock.method(globalThis,'fetch',async()=>response)
  const data={id:'7717873434252722210'},success={err_no:0,data}
  for(response of [
    Response.json(success,{status:206}),Response.json(success,{headers:{'Content-Range':'bytes 0-12/13'}}),
    Response.json(success,{status:403}),Response.json({...success,err_no:403},{status:403}),
    new Response('',{status:403,headers:{'Retry-After':'15'}}),
    Response.json({...success,err_no:403}),Response.json({...success,success:false}),
    Response.json({...success,data:{...data,draft_id:'111111'}}),
    Response.json({...success,data:{id:[data.id]}}),Response.json({...success,data:{id:'0'}})
  ]){
    const result=await createJuejinDraft('{}')
    assert.equal(result.useEditor,undefined)
    assert.equal(result.rejected,undefined)
    assert.equal(result.id,undefined)
    assert.match(result.error,/核对草稿箱/)
  }
  response=new Response('',{status:403})
  assert.deepEqual(await createJuejinDraft('{}'),{useEditor:true})
  response=Response.json({...success,data:{draft_id:data.id}})
  assert.deepEqual(await createJuejinDraft('{}'),data)
})

test('Juejin matches renewed signatures but rejects changed image keys and headings',()=>{
  const link='https://p0-xtjj-private.juejin.cn/tos-cn-i-73owjymdk6/abc~tplv-one.webp?x-orig-sign=old'
  const md='## 标题\n\n![图]('+link+')\n\n### 末节'
  const changed=md.replace('one','two').replace('old','new')
  assert.equal(juejinBody(md),juejinBody(changed+'\n'))
  assert.notEqual(juejinBody(md),juejinBody(changed.replace('abc','cba')))
  assert.notEqual(juejinBody(md),juejinBody(md.replace('###','##')))
  assert.notEqual(juejinBody(md),juejinBody(md.replace('p0-xtjj-private.juejin.cn','example.org')))
  assert.equal(juejinBody(md,true),juejinBody(md.replace(link,'linkgoasset'+'0'.repeat(32)),true))
})

test('Juejin stores the receipt before opening the editor for verification',async t=>{
  const title='测试稿',url='https://juejin.cn/editor/drafts/123456',markdown='## 正文\n\n~~~js\n1\n~~~'
  const tabs=[],store={}
  globalThis.chrome={
    tabs:{async create(tab){tabs.push(tab);return {id:tabs.length}},async get(id){return {...tabs[id-1],status:'complete'}},async remove(){}},
    storage:{local:{async set(data){Object.assign(store,data)}}},
    scripting:{async executeScript(){
      assert.equal(store.key.id,'123456')
      return [{result:markdown}]
    }}
  }
  const writes=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    writes.push({url,body:JSON.parse(opts.body),redirect:opts.redirect})
    return Response.json({err_no:0,data:{id:'123456'}})
  })
  t.after(()=>{delete globalThis.chrome})
  assert.equal(await saveJuejin({key:'key',title,markdown,coverUrl:'https://example.com/cover.png'},()=>{}),url)
  assert.equal(writes.length,1)
  assert.equal(writes[0].redirect,'error')
  assert.equal(writes[0].body.mark_content,markdown)
  assert.equal(writes[0].body.cover_image,'https://example.com/cover.png')
  assert.deepEqual(writes[0].body.tag_ids,[])
  assert.deepEqual(tabs,[{url,active:false}])
})

test('Primebot keeps symbols and nested text labels in the same sentence',()=>{
  const inline=tex=>primebotInline(tex)?.join('')
  assert.equal(inline('v_i = x^2'),'vᵢ = x²')
  assert.equal(inline('t_{12}+x^{n}'),'t₁₂+xⁿ')
  assert.equal(inline('\\ell'),'ℓ')
  assert.equal(inline('B_t^{\\mathrm{audio}}'),'Bₜᵃᵘᵈⁱᵒ')
  assert.equal(inline('B^{\\text{goal}}_{t}'),'Bₜᵍᵒᵃˡ')
  assert.equal(inline('B_t^{audio}'),'Bₜᵃᵘᵈⁱᵒ')
  assert.equal(inline('\\pi'),'π')
  assert.equal(inline('\\alpha_i+\\beta_j'),'αᵢ+βⱼ')
  assert.equal(inline('\\mathbb{R}^n'),'ℝⁿ')
  assert.equal(inline('\\hat{s}'),'s\u0302')
  assert.equal(inline('\\mathbf{x}_i'),'𝐱ᵢ')
  assert.equal(inline('x_{t-1}'),'xₜ₋₁')
  assert.deepEqual(primebotInline('s_T'),['s',{script:'sub',text:'T'}])
  assert.deepEqual(primebotInline('x_{q}'),['x',{script:'sub',text:'q'}])
})

test('Primebot does not flatten structures that cannot be represented in one line',()=>{
  for(const tex of ['\\frac{1}{2}','\\sum_{i=1}^n x_i','\\sqrt{1+x}','a+\\frac{b}{c}','\\unknown','x_{i^2}']){
    assert.equal(primebotInline(tex),undefined)
  }
})

for(const [name,normalize,cdn] of [
  ['Juejin',juejinBody,'https://p0-xtjj-private.juejin.cn/tos-cn-i-73owjymdk6/'],
  ['Volcengine',volcengineBody,'https://p3-volc-community-sign.byteimg.com/tos-cn-i-tlddhu82om/']
]){
  const link=cdn+'a-3.png~tplv-one.webp?x-sign=old&x-expires=111'
  const renewed=link.replace('one','two').replace('old','new')
  test(name+' matches refreshed HTML picture addresses without masking the rest of the table',()=>{
    for(const quoted of ['"',"'"]){
      const src=quoted+link+quoted
      const table='<table><tr><td><img alt="a > b" src='+src+'></td><td>甲</td><td><img src='+src+' alt="图"></td></tr></table>'
      assert.equal(normalize(table),normalize(table.replaceAll(link,renewed)))
      assert.notEqual(normalize(table),normalize(table.replace('甲','乙')))
      assert.notEqual(normalize(table),normalize(table.replace('</td><td>甲','甲</td><td>')))
      assert.notEqual(normalize(table),normalize(table.replace('a-3.png','a-3.jpg')))
      assert.notEqual(normalize(table),normalize(table.replace('a-3.png','z-4.png')))
    }
    const example='<details><summary>图集</summary><img src="'+link+'"></details>'
    const marker='linkgoasset'+'1'.repeat(32)
    assert.equal(normalize(example,true),normalize(example.replace(link,marker),true))
    assert.notEqual(normalize(example),normalize(example.replace('图集','样例')))
  })
  test(name+' keeps literal URLs, code samples and neighbouring prose in read-back checks',()=>{
    const picture='![image]('+link+')'
    for(const literal of [link,'[网页]('+link+')','\x60'+picture+'\x60','~~~markdown\n'+picture+'\n~~~',
      '    '+picture,'示例\n\n\t'+picture,'\x60示例\n'+picture+'\n结束\x60',
      '<p title="'+picture+'">说明</p>','\\'+picture,'<!-- '+picture+' -->',
      '<pre><code>'+picture+'</code></pre>','<a href="'+link+'">文档</a>','<p title="'+link+'">说明</p>']){
      assert.notEqual(normalize(literal),normalize(literal.replace(link,renewed)),literal)
    }
    assert.equal(normalize(picture+'，相同图片'),normalize(picture.replace(link,renewed)+'，相同图片'))
    assert.notEqual(normalize(picture+'，原文'),normalize(picture+'，改文'))
    assert.notEqual(normalize(picture),normalize(picture.replace('a-3.png','a-3.jpg')))
    const inList='1. 列表\n\n    '+picture
    assert.equal(normalize(inList),normalize(inList.replace(link,renewed)))
    const escaped='\\\\'+picture
    assert.equal(normalize(escaped),normalize(escaped.replace(link,renewed)))
    const wrapped='<a href="'+link+'"><img src="'+link+'"></a>'
    assert.notEqual(normalize(wrapped),normalize(wrapped.replace(link,renewed)))
    assert.equal(normalize(wrapped),normalize(wrapped.replace('src="'+link,'src="'+renewed)))
  })
}
