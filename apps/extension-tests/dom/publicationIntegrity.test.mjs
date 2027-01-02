import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {toutiaoEditor,verifyInWriter} from '../../extension/toutiaoDraft.js'
import {columnPage} from '../../extension/columnDraft.js'
import {baijiahaoPage} from '../../extension/baijiahaoDraft.js'

const writer='https://mp.toutiao.com/profile_v4/graphic/publish'
const id='7012345699999900001'
const address=writer+'?pgc_id='+id
const title='列车观测记录'
function fixture(t,url,options={}){
  const dom=new JSDOM('<!doctype html><body>',{url})
  const restore=[]
  for(const name of ['document','location','localStorage','window']){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value:dom.window[name]})
    restore.push(()=>descriptor?Object.defineProperty(globalThis,name,descriptor):delete globalThis[name])
  }
  t.after(()=>{restore.forEach(fn=>fn());dom.window.close()})
  t.mock.method(globalThis,'fetch',options.fetch??(()=>assert.fail('unexpected HTTP request')))
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  return dom.window
}

const html='<h2>记录</h2><p>出发</p><img src="a"><p>广场</p><img src="b"><p>末段</p>'
const src=n=>'https://tt.example.org/obj/asset-'+n+'.png'
const rendered=html.replace('src="a"','src="'+src(1)+'"').replace('src="b"','src="'+src(2)+'"')

for(const issue of ['stable','moved','missing','duplicate','blob','hidden','failed','cover','pending','pending cover','lazy','code icon','heading','end','title','address']){
  test('Toutiao readback / '+issue,async t=>{
    fixture(t,address)
    const expected={html,title,coverUri:'asset-1.png',address}
    document.body.innerHTML='<textarea placeholder="标题">'+title+'</textarea><main class="ProseMirror" contenteditable="true">'+
      rendered+'<button><img src="'+src(1)+'">插图</button></main><img id="cover" src="'+src(1)+'~tplv-small.png?exp=4">'
    const editor=document.querySelector('main')
    const [first,second]=editor.querySelectorAll('img')
    const cover=document.querySelector('#cover')
    for(const img of [first,second,cover])Object.defineProperties(img,{
      complete:{configurable:true,value:true},naturalWidth:{configurable:true,value:512}
    })
    if(issue==='code icon'){
      editor.insertAdjacentHTML('afterbegin','<div class="cm-editor"><button><img src="'+src(4)+'"></button><div class="cm-content"></div></div>')
      editor.querySelector('.cm-content').cmTile={root:{view:{state:{doc:'代码'}}}}
      expected.html='<pre>代码</pre>'+html
    }
    if(issue==='pending'||issue==='pending cover')
      Object.defineProperty(issue==='pending'?second:cover,'complete',{value:false})
    if(issue==='lazy'){
      second.loading='lazy'
      Object.defineProperty(second,'complete',{get:()=>second.loading==='eager'})
    }
    if(issue==='moved')editor.prepend(first)
    if(issue==='missing')second.remove()
    if(issue==='duplicate')editor.append(second.cloneNode())
    if(issue==='blob')first.src='blob:temporary'
    if(issue==='hidden')first.parentElement.hidden=true
    if(issue==='failed')Object.defineProperties(second,{complete:{value:true},naturalWidth:{value:0}})
    if(issue==='cover')document.querySelector('#cover').src='https://cdn.example.org/some-asset-1.png'
    if(issue==='heading')editor.querySelector('h2').outerHTML='记录'
    if(issue==='end')editor.querySelector('p:last-of-type').remove()
    if(issue==='title')document.querySelector('textarea').value='另一篇文章'
    if(issue==='address')expected.address+='7'
    const result=await verifyInWriter(expected)
    if(['stable','lazy','code icon'].includes(issue)){
      assert.equal(result.verified,true,JSON.stringify(result))
      assert.deepEqual(result.photos,['/obj/asset-1.png','/obj/asset-2.png'])
      if(issue==='lazy')assert.equal(second.loading,'eager')
    }else assert.ok(result.error,JSON.stringify(result))
    assert.equal(editor.querySelectorAll('button img').length,issue==='code icon'?2:1)
  })
}

test('Toutiao wakes the whole gallery even when the first image is still waiting',async t=>{
  fixture(t,address)
  document.body.innerHTML='<textarea placeholder="标题">'+title+'</textarea><main class="ProseMirror" contenteditable="true">'+rendered+'</main>'
  const [first,second]=document.images
  first.loading=second.loading='lazy'
  for(const img of document.images)Object.defineProperties(img,{
    complete:{get:()=>first.loading==='eager'&&second.loading==='eager'},naturalWidth:{value:512}
  })
  assert.equal((await verifyInWriter({html,title,address})).verified,true)
})

const table='<table><tbody><tr><th colspan="2">设备</th><th>位置</th></tr>'+
  '<tr><td>主机</td><td>图片</td><td><img src="a"></td></tr>'+
  '<tr><td>电源</td><td><img src="b"></td><td></td></tr></tbody></table>'
const tableHtml='<p>观察</p>'+table+'<p>记录完毕</p>'
const tableLive=tableHtml.replace('src="a"','src="'+src(1)+'"').replace('src="b"','src="'+src(2)+'"')
for(const platform of ['toutiao','baijiahao'])for(const scenario of ['same','with controls','flatten','shift text','change span','rowspan','move image','hide text','hide row','hide content','cell icon','moved caption','extra column']){
  test(platform+' validates table structure and per-cell pictures / '+scenario,async t=>{
    const bjh=platform==='baijiahao'
    fixture(t,bjh?'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+id:address)
    document.body.innerHTML='<textarea placeholder="标题">'+title+'</textarea><main class="ProseMirror" contenteditable="true">'+tableLive+'</main>'
    const editor=document.querySelector('main'),live=editor.querySelector('table')
    for(const img of live.querySelectorAll('img'))Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:512}})
    const [heading,first,last]=live.rows
    if(scenario==='with controls'){
      first.cells[0].innerHTML='<p>主<b>机</b><button><img src="'+src(3)+'">删除行</button></p>'
      first.cells[1].innerHTML='<p>图片</p><div role="toolbar">操作</div>'
      last.cells[2].innerHTML='<br>'
    }
    if(scenario==='flatten')live.replaceWith(...Array.from(live.querySelectorAll('th,td')).flatMap(cell=>[...cell.childNodes]))
    if(scenario==='shift text'){
      first.cells[0].textContent='主'
      first.cells[1].textContent='机图片'
    }
    if(scenario==='change span')heading.cells[0].colSpan=1
    if(scenario==='rowspan')first.cells[0].rowSpan=2
    if(scenario==='cell icon')first.cells[0].innerHTML='<div role="toolbar"><button><img src="'+src(4)+'">选中</button></div>主机'
    if(scenario==='moved caption')first.cells[2].prepend('插图')
    if(scenario==='hide content')first.cells[0].innerHTML='主<span style="visibility:hidden">机</span>'
    if(scenario==='move image')last.cells[2].append(last.cells[1].querySelector('img'))
    if(scenario==='hide text')first.cells[1].style.display='none'
    if(scenario==='hide row')heading.hidden=true
    if(scenario==='extra column')last.insertCell()
    const snapshot=editor.innerHTML
    const result=bjh?await baijiahaoPage('verify',{html:tableHtml,title,id,strict:true,checkPhotos:true}):
      await verifyInWriter({html:tableHtml,title,address})
    if(['same','with controls','cell icon'].includes(scenario))assert.equal(bjh?result.ready:result.verified,true,JSON.stringify(result))
    else if(bjh)assert.equal(result.ready,false,JSON.stringify(result))
    else assert.ok(result.error,JSON.stringify(result))
    assert.equal(editor.innerHTML,snapshot)
  })
}

test('Toutiao appends to the local draft box without changing old 64-bit numbers or whitespace',async t=>{
  fixture(t,writer)
  const key='LocalDraft: '+id
  const now=1782000000012
  const old='[  {"gid":"LOCAL'+now+'", "id":'+id+',"text":"  已有草稿  "}, null ]'
  localStorage.setItem(key,old)
  const original=Object.getOwnPropertyDescriptor(navigator,'locks')
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request:(name,cb)=>cb()}})
  t.after(()=>original?Object.defineProperty(navigator,'locks',original):delete navigator.locks)
  t.mock.method(Date,'now',()=>now)
  const save=()=>toutiaoEditor('save',{title,html,assets:[['a',{url:src(1),uri:'asset-1.png'}],['b',{url:src(2),uri:'asset-2.png'}]],cover:'a',localAuthor:id})
  const result=await save()
  assert.equal(result.id,'LOCAL'+(now+1))
  assert.ok(localStorage.getItem(key).endsWith(','+old.slice(1)))
  assert.equal(JSON.parse(localStorage.getItem(key))[0].title,title)
  assert.deepEqual(result.photos,['/obj/asset-1.png','/obj/asset-2.png'])
  for(const broken of ['{}','[ {"broken"','null']){
    localStorage.setItem(key,broken)
    assert.ok((await save()).error)
    assert.equal(localStorage.getItem(key),broken)
  }
})

for(const platform of ['toutiao','baijiahao','bilibili']){
  test(platform+' / only scalar positive identifiers authorize a writer session',async t=>{
    const url=platform==='toutiao'?writer:platform==='baijiahao'?'https://baijiahao.baidu.com/builder/rc/edit?type=news':
      'https://member.bilibili.com/platform/upload/text/new-article'
    let value=id, partial=false
    const win=fixture(t,url,{fetch:async()=>{
      const data=platform==='toutiao'?'{"data":{"user":{"id":'+value+'}}}':
        platform==='baijiahao'?'{"errno":0,"errmsg":"success","data":{"user":{"userid":'+value+'}}}':
        '{"code":0,"data":{"isLogin":true,"mid":'+value+'}}'
      return new Response(data,{status:partial?206:200})
    }})
    win.__BJH__INIT__AUTH__='local'
    document.cookie='bili_jct=local'
    const check=()=>platform==='toutiao'?toutiaoEditor('session'):platform==='baijiahao'?
      baijiahaoPage('session',{}):columnPage('bilibili','account')
    const session=await check()
    assert.equal(session.account??session.uid,id)
    partial=true
    assert.match((await check()).error||'',/206/)
    partial=false
    for(value of ['[42]','true','{}','"0"','"-7"','"1.5"','null']){
      const response=await check()
      assert.ok(response.error,platform+' '+value)
    }
  })
}
