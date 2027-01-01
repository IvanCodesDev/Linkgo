import assert from 'node:assert/strict'
import test from 'node:test'
import {toutiaoDraft,toutiaoEditor,verifyInWriter} from '../extension/toutiaoDraft.js'
import {prepareToutiaoHtml} from '../extension/toutiaoHeadings.js'

test('Toutiao recovery checks a visible excerpt only after verifying the article, without resaving',async t=>{
  const url='https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=123'
  const steps=[]
  const title='校对测试',excerpt='测试简介'
  globalThis.chrome={
    storage:{local:{get:async()=>({})}},
    tabs:{create:async options=>{assert.equal(options.url,url);assert.equal(options.active,false);return {id:1}},
      get:async()=>({url,status:'complete'}),remove:async()=>{}},
    scripting:{executeScript:async({func,args})=>{
      steps.push(func.name)
      if(func===prepareToutiaoHtml)return [{result:args[0]}]
      if(func===verifyInWriter)return [{result:{verified:true}}]
      assert.equal(func.name,'watchExcerpt')
      assert.deepEqual(args,[url,title,excerpt,'verify'])
      return [{result:{matches:false}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  const result=await toutiaoDraft({taskId:'read-only',receiptId:'123',title,excerpt,html:'<p>正文</p>',verifyOnly:true},()=>{})
  assert.deepEqual(result,{url,excerptMismatch:true})
  assert.deepEqual(steps,['prepareToutiaoHtml','verifyInWriter','watchExcerpt'])
})

function writer(t,fetcher) {
  globalThis.location=new URL('https://mp.toutiao.com/profile_v4/graphic/publish')
  globalThis.document={createElement:()=>({innerHTML:'',content:{querySelectorAll:()=>[]}})}
  t.mock.method(globalThis,'fetch',fetcher)
  t.after(()=>{delete globalThis.document;delete globalThis.location})
}
const payload={title:'测试稿件',html:'<p>正文</p>',assets:[],cover:null}

test('writes only a new draft, retains the exact 64-bit ID and sends the native cover',async t=>{
  const asset={url:'https://example.com/cover.png',uri:'asset/cover',width:800,height:400}
  writer(t,async(path,options)=>{
    assert.equal(path.split('?')[0],'/mp/agw/article/publish')
    assert.equal(options.body.get('save'),'0')
    assert.equal(options.body.has('pgc_id'),false)
    assert.equal(options.body.get('abstract'),'独立摘要')
    assert.equal(options.body.get('content'),payload.html)
    assert.equal(JSON.parse(options.body.get('pgc_feed_covers'))[0].uri,asset.uri)
    return new Response('{"data":{"pgc_id":7000000000000000001}}')
  })
  assert.deepEqual(await toutiaoEditor('save',{...payload,excerpt:'独立摘要',cover:'cover',assets:[['cover',asset]]}),{id:'7000000000000000001'})
})
test('Toutiao local drafts keep their article introduction independent of HTML and other drafts',async t=>{
  writer(t,()=>assert.fail('local draft must not make a cloud request'))
  const earlier={gid:'LOCAL1700000000000',abstract:'原有稿件'}
  let rows=[earlier]
  const storage=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>JSON.stringify(rows),setItem:(_,value)=>{rows=JSON.parse(value)}
  }})
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request:(_,run)=>run()}})
  t.after(()=>{
    delete navigator.locks
    if(storage)Object.defineProperty(globalThis,'localStorage',storage)
    else delete globalThis.localStorage
  })
  const draft=await toutiaoEditor('save',{...payload,localAuthor:'123',excerpt:'逐段说明'})
  assert.equal(draft.id,rows[0].gid)
  assert.equal(rows[0].abstract,'逐段说明')
  assert.equal(rows[0].extra.form.abstract,'逐段说明')
  assert.equal(rows[0].content,payload.html)
  assert.deepEqual(rows[1],earlier)
})

test('missing save receipt is uncertain and the write is not retried',async t=>{
  let attempts=0
  writer(t,async()=>{attempts++;return Response.json({data:{}})})
  assert.match((await toutiaoEditor('save',payload)).error,/核对平台草稿箱/)
  assert.equal(attempts,1)
})
test('reports a specific save rejection and keeps its reason',async t=>{
  writer(t,async()=>Response.json({code:7050,message:'保存失败',reason:'账户暂时无法保存草稿'}))
  const reply=await toutiaoEditor('save',payload)
  assert.match(reply.error,/7050.*账户暂时无法保存草稿/)
  assert.doesNotMatch(reply.error,/未确认保存/)
})
test('respects the account draft mode and preserves long numeric account identifiers',async t=>{
  let enabled=0
  writer(t,async()=>new Response('{"data":{"user":{"id":7000000000000000001,"draft_to_cloud":'+enabled+'}}}'))
  assert.equal((await toutiaoEditor('session')).localAuthor,'7000000000000000001')
  enabled=1
  assert.equal((await toutiaoEditor('session')).localAuthor,null)
})
test('Toutiao handles a zero placeholder without confusing cloud and local draft owners',async t=>{
  let data={media:{id:'0'},media_id:'812',user:{id:'34'}}
  writer(t,async()=>Response.json({data}))
  assert.deepEqual(await toutiaoEditor('session'),{ready:true,account:'812',localAuthor:null})
  data={media:{id:'0'},user:{id:'0',user_id:'34',draft_to_cloud:0}}
  assert.match((await toutiaoEditor('session')).error,/缺少作者编号/)
  data={media:{id:'guest'},media_id:'812'}
  assert.match((await toutiaoEditor('session')).error,/未确认创作者身份/)
})
test('reports an expired session separately from a platform refusal',async t=>{
  let status=401
  writer(t,async()=>new Response(null,{status}))
  assert.match((await toutiaoEditor('session')).error,/请登录/)
  status=403
  assert.match((await toutiaoEditor('session')).error,/拒绝操作/)
})
test('validates both title bounds before opening an editor',async()=>{
  for (const title of ['一','文'.repeat(31)]) await assert.rejects(toutiaoDraft({title},()=>{}),/2 至 30/)
})
test('Toutiao section numbering preserves skipped levels and restarts after a sibling',t=>{
  const labels=[]
  const nodes=['H1','H2','H4','H3','H2','H1'].map(tagName=>({tagName,prepend:value=>labels.push(value.trim())}))
  globalThis.document={createElement:()=>({content:{querySelectorAll:()=>nodes}})}
  t.after(()=>{delete globalThis.document})
  prepareToutiaoHtml('')
  assert.deepEqual(labels,['1','1.1','1.1.1.1','1.1.2','1.2','2'])
})

test('a platform with fewer native levels keeps every section and its depth',t=>{
  const render=platform=>{
    const nodes=['H1','H2','H3','H4','H5','H6'].map(tagName=>({
      tagName,childNodes:['标题'],prepend(value){this.childNodes.unshift(value)},
      replaceWith(node){this.tagName=node.tagName;this.childNodes=node.childNodes}
    }))
    globalThis.document={createElement:tag=>tag==='template'
      ?{content:{querySelectorAll:selector=>selector==='pre'?[]:nodes}}
      :{tagName:tag.toUpperCase(),append(...children){this.childNodes=children}}}
    prepareToutiaoHtml('',platform)
    assert.equal(nodes.at(-1).childNodes.join(''),'1.1.1.1.1.1 标题')
    return nodes.map(el=>el.tagName)
  }
  t.after(()=>delete globalThis.document)
  assert.deepEqual(render('baijiahao'),Array(6).fill('H3'))
  assert.deepEqual(render('xiaohongshu'),['H1','H2','H2','H2','H2','H2'])
  assert.deepEqual(render('infoq'),['H1','H2','H3','H4','H5','H5'])
})

test('Toutiao accepts link decorations but detects a missing or reordered run',async t=>{
  const text=textContent=>({nodeType:3,textContent})
  const link={childNodes:[text('链接')]}
  const p={childNodes:[text('行内'),text('a < b'),link,text('。')]}
  const content={childNodes:[p],querySelectorAll:()=>[]}
  const body={textContent:'行内a < b ↗ 链接。',cloneNode(){return this},querySelectorAll:()=>[]}
  globalThis.document={createElement:()=>({content}),querySelector:sel=>sel.includes('标题')?{value:'测试'}:body}
  t.after(()=>delete globalThis.document)
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  const check=()=>verifyInWriter({title:'测试',html:''})
  assert.deepEqual(await check(),{verified:true})
  body.textContent='行内链接。'
  assert.match((await check()).error,/未完整/)
  body.textContent='行内链接 a < b。'
  assert.match((await check()).error,/未完整/)
})
