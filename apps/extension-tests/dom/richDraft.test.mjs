import test from 'node:test'
import assert from 'node:assert/strict'
import {runInContext} from 'node:vm'
import {JSDOM} from 'jsdom'
import {prepareToutiaoHtml} from '../../extension/toutiaoHeadings.js'
import {editRich,enterInfoq,uploadedPictureCount,socialDraft} from '../../extension/socialDraft.js'
import {saveLongArticle} from '../../extension/saveLongArticle.js'
import {baijiahaoPage,baijiahaoDraft,draftCards} from '../../extension/baijiahaoDraft.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {cyclingBody} from './cyclingBody.mjs'

const title='街角流量观测'
const url='https://xie.infoq.cn/draft/123'
const red='https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
const original=[
  '<h1>标题</h1><h2>摘要</h2><h3>样本</h3><h4>统计</h4><h5>步骤</h5><h6>边界</h6>',
  '<pre><code>def mean(xs):\n    return sum(xs) / len(xs)\n</code></pre>',
  ...Array.from({length:10},(_,i)=>'<h2>路段 '+i+'</h2><p>模拟数据</p><h3>重复标题</h3>'),
  '<h2>对照</h2><h6>末段核对</h6><p>留在文末</p>'
].join('')

function fixture(t,site){
  const dom=new JSDOM('<input placeholder="标题"><div class="ProseMirror" contenteditable="true"></div><button>暂存离开</button>',
    {url:site,runScripts:'outside-only'})
  const {window:w}=dom
  t.after(()=>w.close())
  let time=0
  w.Date.now=()=>time
  w.setTimeout=(fn,ms)=>{time+=ms;queueMicrotask(fn)}
  w.HTMLElement.prototype.getClientRects=function(){return this.isConnected?[{}]:[]}
  w.document.querySelector('input').value=title
  const editor=w.document.querySelector('.ProseMirror')
  const call=(func,...args)=>runInContext('('+func.toString()+')',dom.getInternalVMContext())(...args)
  return {w,editor,call}
}

const zhihuUrl='https://zhuanlan.zhihu.com/p/678901/edit'
const zhihuPrompt='添加图片注释，不超过 140 字（可选）'
function zhihuForm(t){
  const {w,editor,call}=fixture(t,zhihuUrl)
  Object.defineProperties(w.HTMLImageElement.prototype,{
    complete:{configurable:true,get(){return !this.hasAttribute('data-loading')}},
    naturalWidth:{configurable:true,get(){return this.hasAttribute('data-broken')?0:128}},
    naturalHeight:{configurable:true,get(){return this.hasAttribute('data-broken')?0:120}}
  })
  editor.className='public-DraftEditor-content'
  const input=w.document.querySelector('input')
  const verify=(html,url=zhihuUrl)=>call(editRich,'zhihu','verify',title,html,{url})
  return {w,editor,input,call,verify}
}

for(const problem of ['another title','another body','hidden','readonly','draft switch','new page','remounted']){
  test('Zhihu checks the exact live form before paste on '+problem,async t=>{
    const {w,editor,input,call}=zhihuForm(t)
    input.value=''
    let pasted=0
    w.DataTransfer=class{setData(){}}
    w.ClipboardEvent=w.Event
    editor.addEventListener('paste',()=>pasted++)
    input.oninput=()=>{
      if(problem==='another title')input.after(input.cloneNode(true))
      if(problem==='another body')editor.after(editor.cloneNode(true))
      if(problem==='hidden')editor.setAttribute('aria-hidden','true')
      if(problem==='readonly')input.readOnly=true
      if(problem==='draft switch')w.history.replaceState(null,'','/p/111111/edit')
      if(problem==='new page')w.history.replaceState(null,'','/settings')
      if(problem==='remounted')editor.replaceWith(editor.cloneNode(true))
    }
    const result=await call(editRich,'zhihu','write',title,'<p>原稿</p>','')
    assert.equal(pasted,0)
    assert.match(result.error,/变化|多个/)
  })
}
test('Zhihu paste and reopened draft exclude 22 empty image hints from the 91st character on',async t=>{
  const {w,editor,input,call,verify}=zhihuForm(t)
  input.value=''
  const html='<p>'+'甲'.repeat(90)+'</p>'+Array.from({length:22},(_,i)=>
    '<p><img src="https://example.org/'+i+'.png"></p>'+
    (i===21?'':'<p>'+'乙'.repeat(i?97:101)+'</p>')).join('')+'<p>末段</p>'
  w.DataTransfer=class{setData(k,v){this[k]=v}}
  w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
  let pastes=0
  editor.addEventListener('paste',event=>{
    pastes++
    editor.innerHTML=event.clipboardData['text/html'].replace(/<p>(<img [^>]+>)<\/p>/g,
      '<figure>$1<figcaption>'+zhihuPrompt+'</figcaption></figure>')
  })
  const written=await call(editRich,'zhihu','write',title,html,'')
  assert.equal(written.ok,true,written.error)
  assert.equal(editor.querySelectorAll('figcaption').length,22)
  editor.querySelector('figcaption').innerHTML='<span>\u200b'+zhihuPrompt+'</span>'
  const before=editor.innerHTML
  const checked=await verify(html)
  assert.equal(checked.ok,true,checked.error)
  assert.equal(editor.innerHTML,before)
  assert.equal(pastes,1)
})

test('Zhihu detects real article changes even beside an empty caption control',async t=>{
  const {editor,verify,input}=zhihuForm(t)
  const image='<img src="https://example.org/picture.png">'
  const fig=text=>'<figure>'+image+'<figcaption>'+text+'</figcaption></figure>'
  const html='<p>原文</p>'+image+'<p>下一段</p>'
  editor.innerHTML=html.replace(image,fig(zhihuPrompt)).replace('下一段','下段')
  assert.match((await verify(html)).error,/正文第 4 字起不符/)
  editor.innerHTML=html.replace(image,fig('作者写的图注'))
  assert.match((await verify(html)).error,/正文第 3 字起不符/)
  assert.equal((await verify(editor.innerHTML)).ok,true)
  editor.innerHTML=html.replace(image,fig(zhihuPrompt))+'<p>'+zhihuPrompt+'</p>'
  assert.equal((await verify(html+'<p>'+zhihuPrompt+'</p>')).ok,true)
  assert.match((await verify(html)).error,/正文第 6 字起不符/)
  editor.innerHTML=html.replace(image,'')
  assert.match((await verify(html)).error,/图片数量不符/)
  editor.innerHTML+=fig(zhihuPrompt)
  assert.match((await verify(html)).error,/图片位置不符/)
  editor.innerHTML=html.replace('https://example.org/','blob:')
  assert.ok((await verify(html)).error)
  editor.innerHTML=html
  assert.match((await verify(html,zhihuUrl.replace('678901','111111'))).error,/草稿地址/)
  input.value='同一账号的另一篇文章'
  assert.match((await verify(html)).error,/标题不符/)
})

test('Zhihu only normalizes a complete hint tied to its photo, including wrapped Draft.js photos',async t=>{
  const {editor,verify}=zhihuForm(t)
  const img='<img src="https://example.org/photo.png">'
  const hint='<figcaption>'+zhihuPrompt+'</figcaption>'
  const body='<h2>图解</h2>'+img+'<p>结尾</p>'
  editor.innerHTML=body.replace(img,'<div data-block="true"><div>'+img+'</div>'+hint+'</div>')
  assert.equal((await verify(body)).ok,true)
  editor.innerHTML=body.replace(img,'<figure>'+img+hint+'</figure>')
  assert.equal((await verify(editor.innerHTML)).ok,true)
  editor.innerHTML=body+hint
  assert.match((await verify(body)).error,/正文第 5 字起不符/)
  editor.innerHTML=body.replace(img,'<figure>'+img+hint.replace('（可选）','（可选）这是原图')+'</figure>')
  assert.match((await verify(body)).error,/正文第 3 字起不符/)
  editor.innerHTML=body.replace(img,'<figure>'+img+hint+'</figure>')+'<pre>  return 1</pre>'
  assert.match((await verify(body+'<pre>return 1</pre>')).error,/缩进不符/)
})

test('Zhihu waits for a decodable remote picture and recognizes resolved relative and protocol-relative CDN URLs',async t=>{
  const {editor,verify}=zhihuForm(t)
  const original='<p>起</p><img src="linkgoasset12"><p>末</p>'
  for(const address of ['/image-1.png','//pic.example.org/paper.png','https://pic.example.org/paper.png']){
    editor.innerHTML=original.replace('linkgoasset12',address)
    assert.equal((await verify(original)).ok,true,address)
  }
  for(const src of ['data:image/png;base64,AA==','blob:test','#','linkgoasset12','https://example.org/p.png" data-broken="true']){
    editor.innerHTML=original.replace('linkgoasset12',src)
    assert.match((await verify(original)).error,/第 1 张配图|配图地址|图片解码|配图尚未载入/)
  }
})

test('Zhihu checks lazy photos below the fold and restores the scroll position without accepting a thumbnail',async t=>{
  const {w,editor,verify}=zhihuForm(t)
  const scroll=w.document.createElement('div')
  scroll.className='scroll'
  scroll.scrollTop=105
  editor.before(scroll)
  scroll.append(editor)
  const html='<p>正文</p><img src="/first.png"><img src="/end.png"><p>末段</p>'
  for(const stalled of [true,false]){
    editor.innerHTML=html
    const img=editor.querySelectorAll('img')[1]
    img.src='data:image/png;base64,AAAA'
    img.loading='lazy'
    let visits=0
    img.scrollIntoView=()=>{
      visits++
      scroll.scrollTop=980
      if(!stalled)img.src='/end.png'
    }
    const result=await verify(html)
    if(stalled)assert.match(result.error,/第 2 张配图/)
    else assert.equal(result.ok,true,result.error)
    assert.equal(visits,1)
    assert.equal(scroll.scrollTop,105)
  }
})

test('Zhihu compares four original blocks to eight PRE elements without masking duplicates or indentation changes',async t=>{
  const {editor,verify}=zhihuForm(t)
  const blocks=Array.from({length:4},(_,i)=>['if ready'+i+':','    finish()'])
  const html=blocks.map(lines=>'<pre><code>'+lines.join('\n')+'</code></pre>').join('<p>分段</p>')
  editor.innerHTML=blocks.map(lines=>'<div class="CodeMirror-code">'+lines.map(s=>'<pre class="CodeMirror-line">'+s+'</pre>').join('')+'</div>').join('<p>分段</p>')
  assert.equal(editor.querySelectorAll('pre').length,8)
  assert.equal((await verify(html)).ok,true)
  editor.querySelectorAll('pre')[1].textContent='  finish()'
  assert.match((await verify(html)).error,/缩进/)
  editor.innerHTML=html.replaceAll('<pre>','<pre><pre>').replaceAll('</pre>','</pre></pre>')
  assert.equal((await verify(html)).ok,true)
  editor.innerHTML=html+html
  assert.match((await verify(html)).error,/代码块数量不符/)
})

for(const [source,conflict] of [['ABC',true],['AAC',false],['AB',true],['AA',false]]){
  test('Zhihu checks first-upload file identity even across CDN hosts, '+source,async t=>{
    const {editor,call}=zhihuForm(t)
    const pics=srcs=>'<p>正文</p>'+srcs.map(src=>'<img src="'+src+'">').join('')
    const html=pics([...source].map(key=>'data:image/png;base64,'+btoa(key)))
    editor.innerHTML=pics([...source].map((_,i)=>'https://pic'+i+'.zhimg.com/'+(i===1?0:i)+'.png?sign='+i))
    const result=await call(editRich,'zhihu','write',title,html,'')
    if(!conflict)assert.equal(result.ok,true,result.error)
    else{
      assert.match(result.error||'',/第 1、2 张配图指向同一地址.*核对草稿箱/)
      assert.doesNotMatch(result.error,/https:|sign|base64/)
    }
    // A shared renderer with independent asset IDs remains legitimate.
    editor.innerHTML=pics([...source].map((_,i)=>'https://pic1.zhimg.com/image?id='+i))
    assert.equal((await call(editRich,'zhihu','write',title,html,'')).ok,true)
  })
}

test('Zhihu keeps distinct files on a read-only check through an intervening shared preview',async t=>{
  const {editor,w,call}=zhihuForm(t)
  const html='<p>正文</p><img src="a"><img src="b"><img src="c">'
  editor.innerHTML='<p>正文</p><img src="/common.png"><img src="/common.png"><img src="/common.png">'
  const check=fileGroups=>call(editRich,'zhihu','verify',title,html,{url:zhihuUrl,fileGroups})
  // Unknown originals are not evidence that two files differed.
  assert.equal((await check([-1,1,1])).ok,true)
  assert.match((await check([-1,1,2])).error||'',/第 2、3 张配图指向同一地址/)
  const tick=w.setTimeout,start=w.Date.now()
  w.setTimeout=(fn,ms)=>tick(()=>{
    if(w.Date.now()-start>=2800)editor.querySelectorAll('img')[2].src='/correct.png'
    fn()
  },ms)
  assert.equal((await check([-1,1,2])).ok,true)
})

test('Zhihu detects a CDN image permutation despite matching text, captions and dimensions',async t=>{
  const {w,editor,call}=zhihuForm(t)
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  const html='<p>开头</p><img src="https://pic1.zhimg.com/first.png?sign=a"><p>第二节</p>'+
    '<img src="https://pic2.zhimg.com/end.png?sign=b"><p>末段</p>'
  editor.innerHTML=html
  const {photoOrder}=await call(editRich,'zhihu','write',title,html,'')
  assert.match(photoOrder,/^[a-f0-9]{64}\.[a-f0-9]{64}$/)
  const check=()=>call(editRich,'zhihu','verify',title,html,{url:zhihuUrl,photoOrder})
  editor.innerHTML=html.replaceAll(/pic\d/g,'pic4').replaceAll('sign=','fresh=')
  assert.equal((await check()).ok,true)
  const [first,last]=editor.querySelectorAll('img')
  const src=first.src
  first.src=last.src
  last.src=src
  assert.match((await check()).error,/知乎.*配图顺序.*核对草稿箱/)
  // Independent CDN rewrites do not prove a permutation.
  last.src='https://images.example.org/reencoded.png'
  assert.equal((await check()).ok,true)
  // Re-encoding to a shared endpoint still retains distinct file IDs.
  first.src='https://images.example.org/render?id=1'
  last.src='https://images.example.org/render?id=2'
  assert.equal((await check()).ok,true)
  last.src=first.src
  const collapsed=await check()
  assert.match(collapsed.error||'',/配图.*同一地址.*核对草稿箱/)
  assert.doesNotMatch(collapsed.error,/https:|render/)
  // An intermediate placeholder may be replaced while the page hydrates.
  const tick=w.setTimeout,start=w.Date.now()
  w.setTimeout=(fn,ms)=>tick(()=>{
    if(w.Date.now()-start>=1500)last.src='https://images.example.org/render?id=2'
    fn()
  },ms)
  assert.equal((await check()).ok,true)
})

for(const repeated of [false,true])test('Zhihu distinguishes partial image loss from intentional reuse, repeated='+repeated,async t=>{
  const {w,editor,call}=zhihuForm(t)
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  const pictures=paths=>'<p>正文</p>'+paths.map(key=>'<img src="https://pic1.zhimg.com/'+key+'">').join('')
  const html=pictures(['one.png',repeated?'one.png':'two.png','three.png'])
  editor.innerHTML=html
  const {photoOrder}=await call(editRich,'zhihu','write',title,html,'')
  assert.doesNotMatch(photoOrder,/https:|png|zhimg/)
  const check=(order=photoOrder)=>call(editRich,'zhihu','verify',title,html,{url:zhihuUrl,photoOrder:order})
  const legacy=photoOrder.split('.').slice(0,2).join('.')
  assert.equal((await check(legacy)).ok,true)
  editor.querySelector('img').removeAttribute('src')
  assert.match((await check()).error||'',/预览|配图.*载入|缺少可用地址/)
  editor.innerHTML=pictures(['one.png?sign=a','one.png?sign=b','three.png?sign=c'])
  const first=await check()
  if(repeated)assert.equal(first.ok,true)
  else assert.match(first.error||'',/配图.*同一地址.*核对草稿箱/)
  editor.innerHTML=pictures(['one.png','three.png','three.png'])
  const wrong=await check()
  assert.match(wrong.error||'',/配图.*同一地址.*核对草稿箱/)
  assert.doesNotMatch(wrong.error,/https:|three|png/)
  // A rewrite to an endpoint keyed by query parameters must remain usable.
  editor.innerHTML=pictures(['render?id=1','render?id=2','render?id=3'])
  assert.equal((await check()).ok,true)
  editor.innerHTML=pictures(['one.png','one.png','three.png'])
  const tick=w.setTimeout,start=w.Date.now()
  w.setTimeout=(fn,ms)=>tick(()=>{
    if(w.Date.now()-start>=1500)editor.querySelectorAll('img')[1].src='https://pic2.zhimg.com/two.png'
    fn()
  },ms)
  assert.equal((await check()).ok,true)
})

test('Zhihu may deduplicate two uploads of one original without merging the third',async t=>{
  const {w,editor,call}=zhihuForm(t)
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  const html='<p>正文</p><img src="a"><img src="a"><img src="b">'
  editor.innerHTML='<p>正文</p><img src="https://img.test/1"><img src="https://img.test/2"><img src="https://img.test/3">'
  const {photoOrder}=await call(editRich,'zhihu','write',title,html,'')
  assert.match(photoOrder,/\.0,1,2$/)
  const check=()=>call(editRich,'zhihu','verify',title,html,{url:zhihuUrl,photoOrder})
  const [first,second,third]=editor.querySelectorAll('img')
  second.src=first.src
  assert.equal((await check()).ok,true)
  third.src=first.src
  assert.match((await check()).error,/同一地址/)
})

test('Zhihu ignores marked empty photo controls only and checks actual link targets through the official wrapper',async t=>{
  const {editor,verify}=zhihuForm(t)
  const href='https://example.org/a?k=1&ref=test#part'
  const original='<p><a href="'+href+'">链接</a></p><img src="https://example.org/a"><p>图注</p>'
  const markup=original.replace('<img','<figure><img').replace('<p>图注','<figcaption><span aria-hidden="true">添加图片说明（选填）</span></figcaption></figure><p>图注')
  editor.innerHTML=markup.replace(href,'https://link.zhihu.com/?target='+encodeURIComponent(href))
  assert.equal((await verify(original)).ok,true)
  editor.querySelector('figcaption span').removeAttribute('aria-hidden')
  assert.match((await verify(original)).error,/正文/)
  editor.innerHTML=original.replace(href,'https://example.org/b')
  assert.match((await verify(original)).error,/链接/)
  editor.innerHTML=original.replace(href,'https://link.zhihu.com.other.test/?target='+encodeURIComponent(href))
  assert.match((await verify(original)).error,/链接/)
  editor.innerHTML=original
  editor.querySelector('a').replaceWith('链接')
  assert.match((await verify(original)).error,/链接/)
})

test('Baijiahao draft cards resolve only local editor links next to an exact title',t=>{
  const {w,call}=fixture(t,'https://baijiahao.baidu.com/')
  w.document.body.innerHTML='<a href="/builder/draft">草稿箱 (2)</a>'+
    '<li><h3>'+title+'</h3><span>草稿</span><a href="/builder/rc/edit?type=news&article_id=123">编辑</a></li>'+
    '<li><h3>'+title+'</h3><span>已发布</span><a href="/builder/rc/edit?type=news&article_id=126">编辑</a></li>'+
    '<li><h3>'+title+'旧</h3><a href="/builder/rc/edit?type=news&article_id=124">编辑</a></li>'+
    '<a href="https://example.org/builder/rc/edit?type=news&article_id=125">'+title+'</a>'
  const {list,addresses}=call(draftCards,title)
  assert.equal(list,'https://baijiahao.baidu.com/builder/draft')
  assert.deepEqual([...addresses],['https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=123'])
})

test('Baijiahao mixed content list recovers preview IDs only for the exact draft, without touching 修改',t=>{
  const {w,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/content')
  const row=(id,name=title,status='草稿',base='/builder/preview/s')=>
    '<div><div><a href="'+base+'?id='+id+'">'+name+'</a></div><div><div>'+status+'</div></div>'+
    '<div><button>修改</button><button>删除</button></div></div>'
  w.document.body.innerHTML='<div><div>全部</div><div>已发布</div><div>待发布</div><div>未通过</div><div>已撤回</div><div>草稿</div></div>'+
    row('9884623280903112568')+row('101',title+'旧')+row('102',title,'待发布')+row('103',title,'已发布')+
    row('104',title,'草稿','https://other.example/preview/s')+row('105&id=106')+row('107',title,'未通过')
  let clicks=0
  w.document.body.onclick=()=>clicks++
  for(const visited of [null,[]]){
    const found=call(draftCards,title,visited)
    assert.deepEqual([...found.addresses],['https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=9884623280903112568'])
  }
  assert.equal(clicks,0)
  w.document.body.innerHTML=row('108&id=109')
  const malformed=call(draftCards,title)
  assert.equal(malformed.addresses.length,0)
  assert.equal(malformed.unresolved,true)
})

test('Baijiahao 504 to verified editor receipt: mixed list, 28 headings, 11 images, no second write',async t=>{
  const origin='http://127.0.0.1:5176'
  const site='https://baijiahao.baidu.com'
  const id='9884623280903112568'
  const address=site+'/builder/rc/edit?type=news&article_id='+id
  const list=fixture(t,site+'/builder/rc/content')
  const page=fixture(t,address)
  const html=original+Array.from({length:11},(_,i)=>'<p>图 '+i+'</p><img src="image-'+i+'">').join('')
  list.w.document.body.innerHTML='<div><div>全部</div><div>已发布</div><div>待发布</div><div>草稿</div></div>'+
    '<div><a href="/builder/preview/s?id=123">'+title+'</a><span>已发布</span></div>'+
    '<div><a href="/builder/preview/s?id='+id+'">'+title+'</a><span>草稿</span><button>修改</button><button>删除</button></div>'
  let clicks=0
  list.w.document.body.onclick=()=>clicks++
  page.editor.innerHTML=page.call(prepareToutiaoHtml,html,'baijiahao')
  let lastLoaded=false
  for(const [i,img] of [...page.editor.querySelectorAll('img')].entries()){
    img.src='https://images.example.org/'+i+'.png'
    Object.defineProperties(img,{complete:{get:()=>i!==10||lastLoaded},naturalWidth:{value:512}})
  }
  const job={platform:'baijiahao',taskId:'mixed-list-11',title,html,verifyOnly:true}
  const key=['delivery',origin,job.platform,job.taskId].join(':')
  const db={[key]:{needsCheck:true,result:{error:'百家号未确认保存（HTTP 504）'}}}
  const opened=[],closed=[],actions=[]
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(db),set:async change=>Object.assign(db,change)}},
    tabs:{
      query:async()=>[{id:1,url:list.w.location.href}],
      create:async options=>{opened.push(options);return {id:2}},
      get:async()=>({status:'complete',url:address}),
      remove:async tabId=>closed.push(tabId)
    },
    scripting:{executeScript:async({target,func,args})=>{
      if(func===baijiahaoPage)actions.push(args[0])
      return [{result:await (target.tabId===1?list:page).call(func,...args)}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  async function check(){
    await startDelivery(job,origin,baijiahaoDraft)
    await t.waitFor(async()=>assert.ok((await deliveryStatus(job,origin)).result),{timeout:5000})
    return (await deliveryStatus(job,origin)).result
  }
  const pending=await check()
  assert.match(pending.error,/未确认保存/)
  assert.equal(db[key].receiptId,undefined)
  lastLoaded=true
  assert.equal((await check()).url,address)
  assert.equal(db[key].receiptId,id)
  assert.equal((await check()).url,address)
  assert.deepEqual(opened,[{url:address,active:false},{url:address,active:false}])
  assert.deepEqual(closed,[2,2])
  assert.equal(clicks,0)
  assert.deepEqual([...new Set(actions)],['verify'])
})

test('Baijiahao can navigate content management only in its own lookup tab',t=>{
  const {w,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/home')
  const body=w.document.body
  body.innerHTML='<a href="/builder/rc/content?tab=all">内容管理</a>'+
    '<a href="/builder/rc/article/delete?from=draft">草稿箱</a>'+
    '<a href="https://other.example/builder/draft">草稿箱</a>'+
    '<form><button type="button">草稿箱</button></form>'
  assert.equal(call(draftCards,title,[]).list,'https://baijiahao.baidu.com/builder/rc/content?tab=all')
  let clicks=0
  body.innerHTML='<button role="tab">草稿（12）</button><button type="button">存草稿</button>'
  body.addEventListener('click',event=>{clicks++;assert.equal(event.target.getAttribute('role'),'tab')})
  call(draftCards,title)
  assert.equal(clicks,0)
  assert.equal(call(draftCards,title,['manage']).clicked,'draft')
  call(draftCards,title,['manage','draft'])
  assert.equal(clicks,1)
})

test('Baijiahao status filters only change in a temporary tab and expose drafts without links',t=>{
  const {w,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/content')
  const body=w.document.body
  const select='<select><option>已发布</option><option>草稿 (1)</option></select>'
  body.innerHTML='<form>'+select+'</form>'+select
  let changes=0
  body.addEventListener('change',()=>changes++)
  call(draftCards,title)
  assert.equal(changes,0)
  assert.equal(call(draftCards,title,[]).clicked,'draft')
  assert.equal(changes,1)
  assert.equal(body.querySelector('form select').selectedIndex,0)
  assert.equal(body.lastElementChild.selectedIndex,1)
  body.insertAdjacentHTML('beforeend','<article><h3>'+title+'</h3><button>编辑</button></article>')
  const state=call(draftCards,title,['draft'])
  assert.equal(state.draftView,true)
  assert.equal(state.unresolved,true)
  assert.equal(state.addresses.length,0)
  body.innerHTML='<div class="filter"><label><input type="radio">草稿</label></div>'
  assert.equal(call(draftCards,title,[]).clicked,'draft')
  assert.equal(body.querySelector('input').checked,true)
  assert.equal(call(draftCards,title,['draft']).draftView,true)
})

test('Baijiahao reads embedded lists, excluding non-creator frames and editor content',t=>{
  const {w,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/content')
  const card=id=>'<article data-draft-id="'+id+'"><h3>'+title+'</h3></article>'
  const host=w.document.createElement('div')
  w.document.body.append(host)
  const shadow=host.attachShadow({mode:'open'})
  shadow.innerHTML=card('111')
  for(const [src,id] of [['/builder/rc/content','222'],['/builder/rc/edit','333'],['https://other.example/builder/rc/content','444']]){
    const frame=w.document.createElement('iframe')
    frame.src=src
    w.document.body.append(frame)
    const doc=frame.contentDocument
    doc.open()
    doc.write('<body>'+card(id)+'</body>')
    doc.close()
  }
  const found=call(draftCards,title)
  assert.deepEqual([...found.addresses].map(url=>new URL(url).searchParams.get('article_id')),['111','222'])
})

test('Baijiahao identifies status controls by sibling labels without clicking status badges',t=>{
  const {w,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/content')
  w.document.body.innerHTML='<article><span role="button">草稿</span></article>'+
    '<section><div>全部状态</div><div>已发布</div><div id="status">草稿（12篇）</div></section>'
  const clicks=[]
  w.document.body.onclick=e=>clicks.push(e.target.id)
  call(draftCards,title)
  assert.deepEqual(clicks,[])
  assert.equal(call(draftCards,title,[]).clicked,'draft')
  assert.deepEqual(clicks,['status'])
})

test('Baijiahao only accepts exact titles and full numeric article IDs in a draft view',t=>{
  const {w,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/content')
  const row=(id,name=title,type='news')=>'<div data-type="'+type+'" data-article-id="'+id+'"><h3>'+name+'</h3></div>'
  w.document.body.innerHTML=row('9876543210987654321')+row('004')+row('19',title+'旧')+row('35',title,'video')
  assert.equal(call(draftCards,title).addresses.length,0)
  w.document.body.insertAdjacentHTML('afterbegin','<button role="tab" aria-selected="true">草稿箱（3）</button>')
  assert.deepEqual([...call(draftCards,title).addresses],['https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=9876543210987654321'])
})

test('Baijiahao lazy images identify candidates in existing tabs without confirming a save',async t=>{
  const {editor,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=456')
  const html='<p>正文</p><img src="https://example.org/pic" loading="lazy">'
  editor.innerHTML=html
  const image=editor.querySelector('img')
  image.loading='lazy'
  const payload={id:'456',title,html,strict:true}
  const candidate=await call(baijiahaoPage,'verify',{...payload,existing:true})
  assert.equal(candidate.candidate,true)
  assert.equal(candidate.ready,undefined)
  assert.equal(image.loading,'lazy')
  const explicit=await call(baijiahaoPage,'verify',{...payload,existing:true,checkOpenDraft:true})
  assert.equal(explicit.ready,false)
  assert.match(explicit.pending,/0\/1/)
  assert.equal(image.loading,'lazy')
  const fresh=await call(baijiahaoPage,'verify',payload)
  assert.equal(fresh.ready,false)
  assert.equal(image.loading,'eager')
  assert.match(fresh.pending,/0\/1/)
})

test('Baijiahao sends one escaped text node per highlighted program and checks the reopened layout',async t=>{
  const {w,editor,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/edit?type=news')
  const html='<p>开头</p><pre><code class="language-python"><span>def f(x):</span>\n\n    <span>return</span> x &lt; 2</code></pre>'+
    '<pre><code><span>first</span>\n\t<span>second</span></code></pre>'
  let sent
  w.__BJH__INIT__AUTH__='fixture'
  w.fetch=async(path,options)=>{
    assert.equal(path,'/pcui/article/save?callback=bjhdraft')
    sent=options.body.get('content')
    return new Response('{"errmsg":"success","ret":{"article_id":456}}')
  }
  assert.equal((await call(baijiahaoPage,'save',{title,html,assets:[]})).id,'456')
  editor.innerHTML=sent
  const codes=editor.querySelectorAll('pre > code')
  assert.equal(codes[0].className,'language-python')
  assert.equal(codes[0].childNodes.length,1)
  assert.equal(codes[0].textContent,'def f(x):\n\n    return x < 2')
  assert.equal(codes[1].textContent,'first\n\tsecond')
  // A platform importer which drops whitespace-only nodes must not join lines.
  for(const el of codes)for(const n of el.childNodes)if(!n.textContent.trim())n.remove()
  w.history.replaceState(null,'','?type=news&article_id=456')
  const check=strict=>call(baijiahaoPage,'verify',{id:'456',title,html,strict})
  assert.equal((await check(true)).ready,true)
  codes[0].textContent='def f(x):return x < 2'
  codes[1].textContent='first\nsecond'
  for(const strict of [true,false]){
    const result=await check(strict)
    assert.equal(result.ready,false)
    assert.match(result.pending,/第 1、2 个代码块/)
  }
})

test('Baijiahao checks native code, not its visible viewport or image controls',async t=>{
  const {editor,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=456')
  const code='def mean(xs):\n    return sum(xs) / len(xs)'
  const img='<img src="https://example.org/photo">'
  const html='<p>开头</p>'+img+'<h3>示例</h3><pre><code>'+code+'</code></pre>'
  editor.innerHTML='<p>开头</p><p>'+img+'<span contenteditable="false">设为封面</span></p>'+
    '<p class="image-caption">点击输入图片描述（最多60个字）</p><h3>示例</h3>'+
    '<div><div>Plain Text</div><div class="cm-editor"><div>1</div><div class="cm-content"><div class="cm-line">def mean(xs):</div></div></div></div>'
  Object.defineProperties(editor.querySelector('img'),{complete:{value:true},naturalWidth:{value:512}})
  const doc={toString:()=>code}
  editor.querySelector('.cm-content').cmView={rootView:{view:{state:{doc}}}}
  const verify=()=>call(baijiahaoPage,'verify',{id:'456',title,html,strict:true})
  const before=editor.innerHTML
  assert.equal((await verify()).ready,true)
  assert.equal(editor.innerHTML,before)
  const field=editor.querySelector('.cm-content')
  delete field.cmView
  field.cmTile={root:{view:{state:{doc}}}}
  field.insertAdjacentHTML('beforeend','<div class="cm-gap"></div>')
  assert.equal((await verify()).ready,true)
  delete field.cmTile
  const clipped=html.replace(code,'def mean(xs):')
  assert.equal((await call(baijiahaoPage,'verify',{id:'456',title,html:clipped,strict:true})).ready,false)
  field.cmTile={root:{view:{state:{doc}}}}
  editor.append('\u200d')
  assert.equal((await verify()).ready,true)
  editor.querySelector('h3').textContent='示\u200d例'
  assert.equal((await verify()).ready,false)
  editor.querySelector('h3').textContent='示例'
  doc.toString=()=>code.replace('    ','')
  assert.equal((await verify()).ready,false)
  doc.toString=()=>code
  editor.querySelector('.image-caption').textContent='真实图注'
  assert.equal((await verify()).ready,false)
})

test('Baijiahao no-ID lookup verifies all 28 headings, exact text and image placement',async t=>{
  const {editor,call}=fixture(t,'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=456')
  const img='<img src="https://example.org/photo">'
  const html=call(prepareToutiaoHtml,original+img+'<p>结尾</p>','baijiahao')
  const verify=async actual=>{
    editor.innerHTML=actual
    Object.defineProperties(editor.querySelector('img'),{complete:{value:true},naturalWidth:{value:512}})
    return (await call(baijiahaoPage,'verify',{id:'456',title,html,strict:true})).ready
  }
  assert.equal(await verify(html),true)
  assert.equal(await verify(html+'<p>旧稿</p>'),false)
  const detail=await call(baijiahaoPage,'verify',{id:'456',title,html,strict:true})
  assert.match(detail.pending,/文末有额外内容/)
  assert.doesNotMatch(detail.pending,/旧稿|结尾/)
  assert.equal(await verify(html.replace('<h3>','<h3><button>调整标题</button>')),true)
  assert.equal(editor.querySelector('button').textContent,'调整标题')
  assert.equal(await verify(html.replace('<h3>','<h3><span>正文</span>')),false)
  assert.equal(await verify(html.replace('h3','p')),false)
  assert.equal(await verify(html.replace('    return','return')),false)
  assert.equal(await verify(img+html.replace(img,'')),false)
})

test('InfoQ 26/28: a lost H6 is detected and both replacement headings survive code editor decorations',async t=>{
  const {editor,call}=fixture(t,url)
  const expected=call(prepareToutiaoHtml,original,'infoq')
  const verify=()=>call(editRich,'infoq','verify',title,expected,'')
  editor.innerHTML=original.replaceAll('h6>','p>')
  assert.match((await verify()).error,/26\/28/)
  editor.innerHTML=expected
  assert.equal(editor.querySelectorAll('h1,h2,h3,h4,h5').length,28)
  assert.equal(editor.querySelector('h1').textContent,'标题')
  assert.match(editor.querySelectorAll('h5')[1].textContent,/^1\.1\.1\.1\.1\.1 边界$/)
  editor.querySelector('pre').outerHTML='<div class="code-block"><button>Plain Text</button><div class="CodeMirror"><pre>1</pre><pre>2</pre></div></div>'
  const cm=editor.querySelector('.CodeMirror')
  cm.CodeMirror={getValue:()=> 'def mean(xs):\n    return sum(xs) / len(xs)'}
  assert.equal((await verify()).ok,true)
  cm.CodeMirror={getValue:()=> 'def mean(xs):\nreturn sum(xs) / len(xs)'}
  assert.ok((await verify()).error,'lost code indentation')
  editor.innerHTML=expected.replace('<h4>统计</h4>','<h3>统计</h3>')
  assert.ok((await verify()).error,'changed heading depth')
  editor.innerHTML=expected.replace('留在文末','')
  assert.ok((await verify()).error,'lost ending')
})

test('InfoQ ignores editor icon glyphs but retains real prose, captions and code',async t=>{
  const {editor,call}=fixture(t,url)
  const html='<p>描述 <a>开发笔记</a></p><figure><figcaption>说明</figcaption></figure><pre>\uE001</pre>'
  const verify=()=>call(editRich,'infoq','verify',title,html,{url})
  editor.innerHTML='<div contenteditable="false"><span>\uE652</span></div>'+html.replace('<a>','<a><span>\uE652</span>')
  assert.equal((await verify()).ok,true)
  editor.querySelector('figcaption').textContent=''
  assert.ok((await verify()).error)
  editor.innerHTML=html.replace('\uE001','')
  assert.ok((await verify()).error)
})

test('InfoQ excludes hidden media commands and a visible Plain Text selector before PRE',async t=>{
  const {editor,call}=fixture(t,url)
  const html='<h1>采样</h1><p>说明</p><pre>def f():\n    return 1</pre>'
  const verify=()=>call(editRich,'infoq','verify',title,html,{url})
  editor.innerHTML='<div contenteditable="false"><span>删除</span></div>'+
    html.replace('<pre>','<div contenteditable="false"><span>Plain Text</span></div><pre>')
  editor.querySelector('span').getClientRects=()=>[]
  assert.equal((await verify()).ok,true)
  editor.querySelector('pre').textContent='def f():\nreturn 1'
  assert.match((await verify()).error,/缩进/)
})

test('InfoQ waits for the platform upload queue even after the local preview decodes',async t=>{
  const {w,editor,call}=fixture(t,url)
  w.document.querySelector('input').value=''
  const html='<p>段落</p><img src="https://example.com/image.png">'
  w.DataTransfer=class{setData(){}}
  w.ClipboardEvent=w.Event
  const progress=w.document.createElement('div')
  progress.textContent='正在上传图片 15 / 16'
  const save=w.document.querySelector('button')
  save.textContent='保存草稿'
  let savedWhileBusy
  save.onclick=()=>{savedWhileBusy=progress.isConnected}
  editor.onpaste=()=>{
    editor.innerHTML=html
    Object.defineProperties(editor.querySelector('img'),{complete:{value:true},naturalWidth:{value:160},naturalHeight:{value:100}})
    w.document.body.append(progress)
  }
  const tick=w.setTimeout
  let polls=0
  w.setTimeout=(fn,ms)=>{
    if(ms===200&&progress.isConnected&&++polls===5)progress.remove()
    return tick(fn,ms)
  }
  const result=await call(editRich,'infoq','write',title,html,{url})
  assert.equal(result.ok,true,result.error)
  assert.equal(savedWhileBusy,false)
  assert.equal(polls,5)
})

function strippedInfo(t,{change,skip=false,late=false,complex=false,count=13,inputs,uploads}={}){
  const {w,editor,call}=fixture(t,url)
  const doc=w.document
  const input=doc.querySelector('input')
  input.value=''
  const code='def f():\n    # Python 注释\n    return 1'
  const html='<h2>开头</h2>'+(complex?'<h3>摘要</h3><h4>示例</h4><h5>程序</h5><pre>'+code+'</pre>':'')+
    Array.from({length:count},(_,i)=>(complex?'<h2>路段 '+i+'</h2>':'')+
    '<p><img src="data:image/png;base64,'+(inputs?btoa(inputs[i]):'QQ==')+'"></p><p>图 '+i+'</p>').join('')+'<h5>结束</h5>'
  const files=[]
  let saves=0
  w.DataTransfer=class{
    items=[]
    constructor(){this.items.add=f=>this.items.push(f)}
    setData(){}
  }
  w.ClipboardEvent=class extends w.Event{
    constructor(name,options){super(name,options);this.clipboardData=options.clipboardData}
  }
  const save=doc.querySelector('button')
  save.textContent='保存草稿'
  save.onclick=()=>saves++
  const add=(target,src='https://example.org/image')=>{
    const image=doc.createElement('img')
    image.src=src
    const start=w.Date.now()
    Object.defineProperties(image,{complete:{get:()=>change!=='slow-https'||w.Date.now()-start>=42000},naturalWidth:{value:950},naturalHeight:{value:430}})
    target.prepend(image)
  }
  editor.onpaste=e=>{
    const [file]=e.clipboardData.items
    if(!file){
      editor.innerHTML=html.replace(/<img[^>]+>/g,'')
      if(complex){
        editor.querySelector('pre').outerHTML='<div class="code-block"><span>Python</span><div class="CodeMirror">def f():</div></div>'
        editor.querySelector('.CodeMirror').CodeMirror={getValue:()=>code}
      }
      if(skip)add(editor.querySelector('p'))
      if(late)w.queueMicrotask(()=>add(editor.querySelector('p')))
      return
    }
    const range=w.getSelection().getRangeAt(0)
    files.push([file.name,file.type,range.startContainer.nextElementSibling?.textContent])
    add(range.startContainer,uploads&&'https://example.org/'+uploads[count-files.length])
    if(file.name==='article-11.png'&&change==='last-poll'){
      const image=editor.querySelector('img')
      image.src='blob:https://xie.infoq.cn/slow'
      const tick=w.setTimeout
      const start=w.Date.now()
      w.setTimeout=(fn,ms)=>tick(()=>{
        if(w.Date.now()-start>=90000){
          image.src='https://example.org/image-11'
          w.setTimeout=tick
        }
        fn()
      },ms)
    }
    if(file.name==='article-4.png'&&['slow-preview','stuck-preview'].includes(change)){
      const image=editor.querySelector('img')
      image.src='blob:https://xie.infoq.cn/preview'
      const tick=w.setTimeout
      const start=w.Date.now()
      w.setTimeout=(fn,ms)=>tick(()=>{
        if(change==='slow-preview'&&w.Date.now()-start>=42000){
          image.src='https://example.org/image-4'
          w.setTimeout=tick
        }
        fn()
      },ms)
    }
    if(change==='sleep'&&files.length===1){
      const tick=w.setTimeout
      w.setTimeout=fn=>{
        w.setTimeout=tick
        tick(fn,60000)
      }
    }
    if(change==='remount'&&files.length===1){
      const toast=doc.createElement('div')
      toast.textContent='正在上传图片 0 / 1'
      doc.body.append(toast)
      const tick=w.setTimeout
      w.setTimeout=(fn,ms)=>tick(()=>{
        const img=editor.querySelector('img')
        if(img&&files.length===1){
          const parent=img.parentElement
          img.remove()
          add(parent)
        }
        fn()
      },ms)
    }
    if(change==='body')editor.querySelector('h2').textContent='已修改'
    if(change==='id')w.history.replaceState({},'','/draft/456')
  }
  function loadDraft(){
    input.value=title
    editor.innerHTML=html.replace(/<img[^>]+>/g,'')
  }
  const repair=(options={})=>call(editRich,'infoq','repair',title,html,{url,imagesOnly:true,...options})
  const verify=()=>call(editRich,'infoq','verify',title,html,{url})
  return {files,editor,call,loadDraft,repair,verify,run:()=>call(editRich,'infoq','write',title,html,{url}),saves:()=>saves}
}

for(const [name,inputs,uploads,conflict] of [
  ['partial','ABC',['1.png','1.png','3.png'],true],
  ['all','AB',['render?signature=one','render?signature=two'],true],
  ['shared endpoint','ABC',['render?id=1','render?id=2','render?id=3'],false],
  ['repeated original','AAB',['1.png','1.png','2.png'],false],
  ['repeated followed by a distinct file','AAB',['1.png','1.png','1.png'],true]
])test('InfoQ compares file identities before save, '+name,async t=>{
  const sample=strippedInfo(t,{count:inputs.length,inputs,uploads})
  const result=await sample.run()
  if(conflict){
    assert.match(result.error||'',/配图指向同一地址.*核对草稿箱/)
    assert.doesNotMatch(result.error,/https:|base64|signature/)
  }else assert.equal(result.ok,true,result.error)
  assert.equal(sample.files.length,inputs==='AAB'&&conflict?2:inputs.length)
  assert.equal(sample.saves(),conflict?0:1)
})

test('InfoQ waits out a shared upload placeholder without pasting either file twice',async t=>{
  const sample=strippedInfo(t,{count:2,inputs:'AB'})
  const {editor}=sample,w=editor.ownerDocument.defaultView
  const paste=editor.onpaste
  editor.onpaste=event=>{
    paste(event)
    if(sample.files.length!==2)return
    const image=editor.querySelector('img'),start=w.Date.now(),tick=w.setTimeout
    w.setTimeout=(fn,ms)=>tick(()=>{
      if(w.Date.now()-start>=3500){
        image.src='https://example.org/first.png'
        w.setTimeout=tick
      }
      fn()
    },ms)
  }
  const result=await sample.run()
  assert.equal(result.ok,true,result.error)
  assert.equal(sample.files.length,2)
  assert.equal(sample.saves(),1)
})

test('InfoQ does not offer or start repair with a duplicated suffix of distinct files',async t=>{
  const sample=strippedInfo(t,{count:3,inputs:'ABC'})
  sample.loadDraft()
  const doc=sample.editor.ownerDocument
  for(const p of [...sample.editor.querySelectorAll('p:empty')].slice(-2)){
    const image=doc.createElement('img')
    image.src='https://example.org/duplicate.png'
    Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:500},naturalHeight:{value:320}})
    p.append(image)
  }
  const checked=await sample.verify()
  assert.match(checked.error||'',/第 2、3 张配图指向同一地址/)
  assert.equal(checked.suffixProof,undefined)
  assert.match((await sample.repair({suffix:2})).error||'',/第 2、3 张配图指向同一地址/)
  assert.equal(sample.files.length,0)
  assert.equal(sample.saves(),0)
})

test('InfoQ waits for an already hosted HTTPS image to finish loading without a second paste',async t=>{
  const sample=strippedInfo(t,{change:'slow-https',count:1})
  const result=await sample.run()
  assert.equal(result.ok,true,result.error)
  assert.equal(sample.files.length,1)
  assert.equal(sample.saves(),1)
})

test('InfoQ waits for image 4/12 to become remote after 42 seconds without duplicate pastes',async t=>{
  const sample=strippedInfo(t,{change:'slow-preview',count:12})
  const result=await sample.run()
  assert.equal(result.ok,true,result.error)
  assert.deepEqual(sample.files.map(([name])=>name),Array.from({length:12},(_,i)=>'article-'+(12-i)+'.png'))
  assert.equal(sample.saves(),1)
  assert.equal((await sample.verify()).ok,true)
})

for(const state of ['load','stuck','changed'])test('InfoQ visits the pending lazy slot during paste only once, '+state,async t=>{
  const sample=strippedInfo(t,{count:3})
  const {editor}=sample,w=editor.ownerDocument.defaultView
  const scroll=w.document.createElement('div')
  scroll.className='scroll-area'
  editor.before(scroll)
  scroll.append(editor)
  scroll.scrollTop=71
  let visits=0
  const paste=editor.onpaste
  editor.onpaste=event=>{
    paste(event)
    if(sample.files.length!==2)return
    const img=editor.querySelector('img')
    img.src='blob:https://xie.infoq.cn/temporary'
    img.dataset.original='https://example.org/second.png'
    img.scrollIntoView=()=>{
      visits++
      scroll.scrollTop=220
      if(state==='changed')w.history.replaceState({},'','/draft/999')
      if(state!=='stuck')img.src=img.dataset.original
    }
  }
  const result=await sample.run()
  if(state==='load')assert.equal(result.ok,true,result.error)
  else assert.match(result.error||'',state==='changed'?/地址已变化/:/临时预览/)
  assert.equal(sample.files.length,state==='load'?3:2)
  assert.equal(sample.saves(),state==='load'?1:0)
  assert.equal(visits,1)
  assert.equal(scroll.scrollTop,71)
})

test('InfoQ checks external upload activity before offering a partial draft for repair',async t=>{
  const sample=strippedInfo(t,{count:3})
  sample.loadDraft()
  const {editor}=sample,doc=editor.ownerDocument
  const img=doc.createElement('img')
  img.src='https://example.org/tail.png'
  Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:500},naturalHeight:{value:320}})
  editor.querySelectorAll('p:empty')[2].append(img)
  const status=doc.createElement('div')
  doc.body.append(status)
  for(const progress of ['1 / 3','0 / 1']){
    status.textContent='正在上传图片 '+progress
    const busy=await sample.verify()
    assert.doesNotMatch(busy.error,/已确认尾部配图/)
    assert.equal(busy.suffixProof,undefined)
  }
  status.remove()
  assert.match((await sample.verify()).error,/已确认尾部配图/)
})

test('InfoQ verifies image 11/15 when the first stable URL arrives on the final poll',async t=>{
  const sample=strippedInfo(t,{change:'last-poll',count:15})
  const result=await sample.run()
  assert.equal(result.ok,true,result.error)
  assert.deepEqual(sample.files.map(([name])=>name),Array.from({length:15},(_,i)=>'article-'+(15-i)+'.png'))
  assert.equal(sample.saves(),1)
  assert.equal((await sample.verify()).ok,true)
})

test('InfoQ never saves a decoded but permanently local image 4/12',async t=>{
  const sample=strippedInfo(t,{change:'stuck-preview',count:12})
  const result=await sample.run()
  assert.match(result.error,/第 4\/12 张图片未确认上传或位置（仍为临时预览）/)
  assert.equal(sample.files.length,9)
  assert.equal(sample.saves(),0)
})

test('InfoQ checks remote pictures again after a suspended timer without repeating a paste',async t=>{
  const sample=strippedInfo(t,{change:'sleep'})
  const result=await sample.run()
  assert.equal(result.ok,true,result.error)
  assert.equal(sample.files.length,13)
  assert.equal(sample.saves(),1)
  assert.equal((await sample.verify()).ok,true)
})

test('InfoQ tracks a remounted remote picture at its exact offset despite a stale 0/1 toast',async t=>{
  const sample=strippedInfo(t,{change:'remount'})
  const result=await sample.run()
  assert.equal(result.ok,true,result.error)
  assert.equal(sample.files.length,13)
  assert.equal(sample.saves(),1)
  assert.equal((await sample.verify()).ok,true)
})

test('InfoQ imports complex HTML once without sending Python comments as Markdown',async t=>{
  for(const native of [true,false]){
    const {w,call,editor}=fixture(t,url)
    w.document.querySelector('input').value=''
    const html='<h1>标题</h1><pre>def f():\n    return 1\n# $x$ 是代码注释</pre><h5>校对</h5>'
    w.DataTransfer=class{setData(k,v){this[k]=v}}
    w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
    let calls=0
    const paste=(markup,event)=>{
      calls++
      editor.innerHTML=event.clipboardData['text/plain']?'<h1>是代码注释</h1>':markup
    }
    if(native)editor.editor={view:{dom:editor,pasteHTML:paste}}
    editor.onpaste=event=>paste(event.clipboardData['text/html'],event)
    const result=await call(editRich,'infoq','write',title,html,{url})
    assert.equal(result.ok,true,result.error)
    assert.equal(calls,1)
    assert.equal(editor.innerHTML,html)
  }
})

test('InfoQ native paste declined on a blank form falls back once without replaying a delayed paste',async t=>{
  for(const delayed of [true,false]){
    const {w,call,editor}=fixture(t,url)
    w.document.querySelector('input').value=''
    const html='<h1>标题</h1><pre># 这行是注释</pre><p>文末</p>'
    w.DataTransfer=class{setData(k,v){this[k]=v}}
    w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
    let count=0
    editor.editor={view:{dom:editor,pasteHTML(){
      if(delayed)w.queueMicrotask(()=>{editor.innerHTML=html})
      return false
    }}}
    editor.onpaste=event=>{count++;editor.innerHTML=event.clipboardData['text/html']}
    const result=await call(editRich,'infoq','write',title,html,{url})
    assert.equal(result.ok,true,result.error)
    assert.equal(count,delayed?0:1)
    assert.equal(editor.innerHTML,html)
  }
})

test('InfoQ locates 13 stripped images after a virtual code block among 18 headings',async t=>{
  const {editor,run,files,saves,verify}=strippedInfo(t,{complex:true})
  const result=await run()
  assert.equal(result.ok,true,result.error)
  assert.equal(editor.querySelectorAll('h2,h3,h4,h5').length,18)
  assert.deepEqual(files.map(item=>item[2]),Array.from({length:13},(_,i)=>'图 '+(12-i)))
  assert.equal(saves(),1)
  assert.equal((await verify()).ok,true)
  assert.equal(saves(),1)
})

test('InfoQ rechecks the DOM and native carets after selectionchange without replaying a file',async t=>{
  for(const drift of ['once','always','native','view','range','foreground']){
    const {editor,run,files,saves}=strippedInfo(t,{count:1})
    const doc=editor.ownerDocument
    const selection=doc.defaultView.getSelection()
    Object.defineProperty(doc,'hidden',{value:drift!=='foreground'})
    const state={}
    if(drift==='native')editor.editor={view:{dom:editor,state,posAtDOM:()=>3},
      commands:{setTextSelection(pos){state.selection={from:pos,to:pos}}}}
    if(drift==='view'){
      state.selection={from:3,to:3}
      editor.pmViewDesc={view:{dom:editor,state,posAtDOM:()=>3}}
    }
    let attempts=0
    doc.addEventListener('selectionchange',()=>{
      attempts++
      if(drift==='once'&&attempts>1)return
      if(drift==='native'||drift==='view')state.selection={from:21,to:21}
      else if(drift==='range')selection.selectAllChildren(editor.lastChild)
      else selection.collapse(editor.lastChild,0)
    })
    const result=await run()
    if(drift==='once'){
      assert.equal(result.ok,true,result.error)
      assert.deepEqual(files,[['article-1.png','image/png','图 0']])
      assert.equal(saves(),1)
    }else{
      assert.match(result.error,/光标/)
      assert.deepEqual([files.length,saves()],[0,0])
    }
    assert.equal(attempts,['foreground','range'].includes(drift)?1:2)
  }
})

test('InfoQ checks previously uploaded photos after a node remount at the same text offset',async t=>{
  for(const order of ['correct','reversed','duplicate','repeated original','replaced']){
    const {editor,call,files,saves}=strippedInfo(t,{count:2})
    const body='<p>上</p><p><img src="data:image/png;base64,QQ=="><img src="data:image/png;base64,Qg=="></p><p>下</p>'
    editor.onpaste=e=>{
      const [file]=e.clipboardData.items
      if(!file){editor.innerHTML='<p>上</p><p></p><p>下</p>';return}
      files.push(file.name)
      const names=files.slice().reverse()
      if(order==='reversed')names.reverse()
      if(order==='replaced'&&names.length===2)names[1]='alien.png'
      editor.children[1].replaceChildren(...names.map(name=>{
        const img=editor.ownerDocument.createElement('img')
        img.src='https://example.org/'+(order==='duplicate'||order==='repeated original'?'same.png':name)
        Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
        return img
      }))
    }
    const source=order==='repeated original'?body.replace('Qg==','QQ=='):body
    const result=await call(editRich,'infoq','write',title,source,{url})
    assert.deepEqual(files,['article-2.png','article-1.png'])
    if(order==='correct'||order==='repeated original'){
      assert.equal(result.ok,true,result.error)
      assert.equal(saves(),1)
    }else{
      assert.match(result.error,order==='duplicate'?/配图指向同一地址/:/图片顺序|已上传图片/)
      assert.equal(saves(),0)
    }
  }
})

test('InfoQ checks the article again when blur changes the body or replaces a photo',async t=>{
  for(const change of ['body','photo']){
    const {editor,run,saves}=strippedInfo(t,{count:2})
    editor.blur=()=>{
      if(change==='body')editor.querySelector('h2').textContent='新标题'
      else editor.querySelector('img').src='https://example.org/unrelated.png'
    }
    const result=await run()
    assert.match(result.error,/保存前/)
    assert.equal(saves(),0)
  }
})

for(const change of ['second body','second title','locked subject','locked body','hidden body','readonly on focus','inert after title','changed on blur']){
  test('InfoQ refuses a non-current active composer on '+change,async t=>{
    const {editor,files,run,saves}=strippedInfo(t,{count:1})
    const doc=editor.ownerDocument,subject=doc.querySelector('input')
    if(change==='second body')editor.after(editor.cloneNode(true))
    if(change==='second title')subject.after(subject.cloneNode(true))
    if(change==='locked subject')subject.setAttribute('aria-disabled','true')
    if(change==='locked body')editor.setAttribute('aria-readonly','true')
    if(change==='hidden body')editor.style.visibility='hidden'
    if(change==='readonly on focus')editor.onfocus=()=>editor.setAttribute('contenteditable','false')
    if(change==='inert after title')subject.oninput=()=>editor.setAttribute('inert','')
    if(change==='changed on blur')editor.blur=()=>{editor.setAttribute('aria-hidden','true');editor.after(editor.cloneNode(false))}
    const result=await run()
    assert.ok(result.error,JSON.stringify(result))
    assert.equal(saves(),0)
    if(change!=='changed on blur'){
      assert.equal(files.length,0)
      assert.equal(editor.innerHTML,'')
    }
    if(!['readonly on focus','inert after title','changed on blur'].includes(change))assert.equal(subject.value,'')
  })
}

test('InfoQ replaces a blank loading shell before writing but never overwrites a hydrated existing draft',async t=>{
  for(const occupied of [false,true]){
    const {w,call,editor}=fixture(t,url)
    const input=w.document.querySelector('input')
    input.value=''
    const html='<p>原稿最后一段</p>'
    const active=editor.cloneNode(false)
    let pastes=0
    w.DataTransfer=class{setData(k,v){this[k]=v}}
    w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
    active.onpaste=e=>{pastes++;active.innerHTML=e.clipboardData['text/html']}
    const tick=w.setTimeout
    w.setTimeout=(fn,ms)=>tick(()=>{
      if(ms===2000&&editor.isConnected){
        if(occupied)active.innerHTML='<p>已有草稿</p>'
        input.replaceWith(input.cloneNode(false))
        editor.replaceWith(active)
      }
      fn()
    },ms)
    const result=await call(editRich,'infoq','write',title,html,{url})
    if(occupied)assert.ok(result.error)
    else assert.ok(result.ok,result.error)
    assert.equal(pastes,occupied?0:1)
    assert.equal(active.innerHTML,occupied?'<p>已有草稿</p>':html)
  }
})

test('InfoQ rejects a brief match that changes before the second restored reading',async t=>{
  const {w,call,editor}=fixture(t,url)
  const html='<p>原稿末段</p>'
  editor.innerHTML=html
  const tick=w.setTimeout
  w.setTimeout=(fn,ms)=>tick(()=>{editor.innerHTML='<p>另一个版本</p>';fn()},ms)
  const result=await call(editRich,'infoq','verify',title,html,{url})
  assert.match(result.error||'',/不符|变化/)
})

for(const unsafe of ['<a href="/publish">保存草稿</a>','<form><button type="submit">保存草稿</button></form>',
  '<button aria-label="发布文章">保存草稿</button>','<button style="visibility:hidden">保存草稿</button>',
  '<div inert><span class="btn">保存草稿</span></div>','<button class="save-btn"><span class="btn">保存草稿</span></button>']){
  test('InfoQ verifies the actual draft control before clicking '+unsafe,async t=>{
    const {editor,run}=strippedInfo(t,{count:1})
    const doc=editor.ownerDocument
    doc.querySelector('button').outerHTML=unsafe
    let clicks=0
    doc.addEventListener('click',e=>{e.preventDefault();clicks++})
    const result=await run()
    assert.ok(result.ok,result.error)
    assert.equal(clicks,unsafe.startsWith('<button class="save-btn"')?1:0)
  })
}

test('InfoQ chooses only a unique draft action outside media dialogs and editable content',async t=>{
  for(const scenario of ['draft','duplicate','autosave','generic']){
    const {editor,run,saves}=strippedInfo(t,{count:1})
    const doc=editor.ownerDocument
    const save=doc.querySelector('button')
    doc.body.insertAdjacentHTML('afterbegin','<div contenteditable="true"><a>保存草稿</a></div>'+
      '<div role="dialog"><button>保存草稿</button></div><button disabled><span class="btn">保存草稿</span></button>'+
      '<button aria-disabled="true">保存草稿</button><button hidden>保存草稿</button>')
    if(scenario==='draft')doc.body.insertAdjacentHTML('afterbegin','<button>保存</button>')
    if(scenario==='duplicate')doc.body.insertAdjacentHTML('beforeend','<button>保存草稿</button>')
    if(scenario==='autosave')save.remove()
    if(scenario==='generic')save.textContent='保存'
    let wrong=0
    doc.addEventListener('click',e=>{if(e.target!==save)wrong++})
    const result=await run()
    assert.equal(result.ok,true,result.error)
    assert.equal(wrong,0)
    assert.equal(saves(),['draft','generic'].includes(scenario)?1:0)
  }
})

test('InfoQ writes 14 headings and Python as HTML before uploading 21 independent images',async t=>{
  for(const native of [false,true]){
    const {w,editor,call}=fixture(t,url)
    const doc=w.document
    doc.querySelector('input').value=''
    const code='def sample():\n    # 这是注释\n    return 42'
    const body='<pre><code>'+code+'</code></pre>'+Array.from({length:21},(_,i)=>
      (i<14?'<h3>小节 '+i+'</h3>':'')+'<p><img src="data:image/png;base64,QQ=="></p><p>段落 '+i+'</p>').join('')
    w.DataTransfer=class{
      items=[]
      constructor(){this.items.add=f=>this.items.push(f)}
      setData(k,v){this[k]=v}
    }
    w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
    let writes=0,saves=0
    const files=[]
    function load(markup){
      writes++
      editor.innerHTML=markup.includes('data:image')?'已被压平':markup
    }
    if(native)editor.editor={commands:{setContent:load},view:{dom:editor,state:{
      doc:{childCount:1,firstChild:{type:{name:'paragraph'},content:{size:0}}},
      schema:{nodes:{heading:{}}}
    },pasteHTML(){editor.textContent='剪贴板降级'}}}
    editor.onpaste=e=>{
      const [file]=e.clipboardData.items
      if(!file)return load(e.clipboardData['text/html'])
      const range=w.getSelection().getRangeAt(0)
      files.push([file.name,range.startContainer.nextElementSibling?.textContent])
      const img=doc.createElement('img')
      img.src='https://example.org/'+file.name
      Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:840},naturalHeight:{value:400}})
      range.insertNode(img)
    }
    const save=doc.querySelector('button')
    save.textContent='保存草稿'
    save.onclick=()=>saves++
    const result=await call(editRich,'infoq','write',title,body,{url})
    assert.equal(result.ok,true,result.error)
    assert.equal(editor.querySelectorAll('h3').length,14)
    assert.equal(editor.querySelector('pre').textContent,code)
    assert.deepEqual(files,Array.from({length:21},(_,i)=>['article-'+(21-i)+'.png','段落 '+(20-i)]))
    assert.equal((await call(editRich,'infoq','verify',title,body,{url})).ok,true)
    assert.deepEqual([writes,saves],[1,1])
  }
})

test('InfoQ places an inline equation at its text offset and checks the editor selection before pasting',async t=>{
  for(const moved of [false,true]){
    const {w,editor,call}=fixture(t,url)
    w.document.querySelector('input').value=''
    const html='<h2>定义</h2><p>变量 <strong>取值</strong> 为 <img src="data:image/png;base64,QQ==">，如下。</p>'
    w.DataTransfer=class{
      items=[]
      constructor(){this.items.add=f=>this.items.push(f)}
      setData(k,v){this[k]=v}
    }
    w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
    const state={}
    editor.editor={view:{dom:editor,state,posAtDOM(node,index){
      assert.equal(node.data.slice(0,index),' 为')
      return 11
    }},commands:{setTextSelection(pos){state.selection={from:pos,to:moved?pos+1:pos}}}}
    let files=0
    editor.onpaste=e=>{
      if(!e.clipboardData.items.length){editor.innerHTML=e.clipboardData['text/html'];return}
      files++
      const img=w.document.createElement('img')
      img.src='https://example.org/formula.png'
      Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:111},naturalHeight:{value:110}})
      w.getSelection().getRangeAt(0).insertNode(img)
    }
    const result=await call(editRich,'infoq','write',title,html,{url})
    if(moved)assert.match(result.error,/光标/)
    else assert.equal(result.ok,true,result.error)
    assert.equal(files,moved?0:1)
  }
})

test('InfoQ anchors paragraph-end files before a heading and inside the last paragraph, including during repair',async t=>{
  for(const repair of [false,true]){
    const {w,editor,call}=fixture(t,url)
    const img='<img src="data:image/png;base64,QQ==">'
    const html='<p>说明<strong>文字</strong>'+img+'</p><h2>新标题</h2><p>末段'+img+'</p>'
    const load=body=>editor.innerHTML=body.replace('</strong>','</strong><br class="ProseMirror-trailingBreak">')
    if(repair)load(html.replaceAll(img,''))
    else w.document.querySelector('input').value=''
    w.DataTransfer=class{
      items=[]
      constructor(){this.items.add=f=>this.items.push(f)}
      setData(k,v){this[k]=v}
    }
    const insertions=[]
    w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
    editor.onpaste=e=>{
      const file=e.clipboardData.items[0]
      if(!file){insertions.push('body');return load(e.clipboardData['text/html'])}
      const range=w.getSelection().getRangeAt(0)
      insertions.push([range.startContainer.nodeName,range.startContainer.textContent,range.startOffset])
      const photo=w.document.createElement('img')
      photo.src='https://example.org/'+file.name
      Object.defineProperties(photo,{complete:{value:true},naturalWidth:{value:400},naturalHeight:{value:300}})
      range.insertNode(photo)
    }
    const result=await call(editRich,'infoq',repair?'repair':'write',title,html,repair?{url,imagesOnly:true,suffix:0}:{url})
    assert.equal(result.ok,true,result.error)
    assert.deepEqual(insertions,[...(repair?[]:['body']),['P','末段',1],['P','说明文字',2]])
    assert.equal(editor.querySelector('h2 img, strong img'),null)
    assert.equal(editor.querySelector('img').nextElementSibling.tagName,'BR')
  }
})

test('InfoQ rejects a neighboring list item with the right image count and text offsets, including a missing suffix',async t=>{
  const {editor,call,w}=fixture(t,url)
  const photo='<img src="https://example.org/first.png">'
  const html='<p>列表</p><ul><li><p>'+photo+'</p></li><li><p>'+photo+'</p></li></ul>'
  editor.innerHTML=html
  for(const img of editor.querySelectorAll('img'))
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
  const verify=()=>call(editRich,'infoq','verify',title,html,{url})
  assert.equal((await verify()).ok,true)
  const first=w.document.querySelector('li p')
  first.append(editor.querySelector('li:last-child img'))
  assert.match((await verify()).error,/列表项或引用段/)
  first.firstChild.remove()
  const partial=await verify()
  assert.match(partial.error,/图片数量不符/)
  assert.doesNotMatch(partial.error,/已确认尾部配图/)
})

test('InfoQ flattened articles do not offer a heading-only or image-only repair',async t=>{
  const {editor,loadDraft,verify,files}=strippedInfo(t)
  loadDraft()
  editor.querySelector('h2').replaceWith('开头')
  const result=await verify()
  assert.match(result.error,/标题 1\/2，图片 0\/13/)
  assert.doesNotMatch(result.error,/标题数量不符|图片数量不符/)
  assert.equal(files.length,0)
})

test('InfoQ explicit image-only repair never pastes the body, alters a changed draft or runs during verify',async t=>{
  const {editor,loadDraft,verify,repair,files,saves}=strippedInfo(t)
  loadDraft()
  const first=editor.firstElementChild
  assert.match((await verify()).error,/图片数量不符（0\/13）/)
  assert.equal(files.length,0)
  assert.equal(saves(),0)
  const result=await repair()
  assert.ok(result.ok,result.error)
  assert.equal(editor.firstElementChild,first)
  assert.equal(files.length,13)
  assert.equal(saves(),1)
  assert.ok((await repair()).ok)
  assert.equal(saves(),1)
  editor.querySelector('img').remove()
  assert.match((await repair()).error,/原稿已变化/)
  loadDraft()
  editor.querySelector('h2').textContent='人工补充'
  assert.match((await repair()).error,/原稿已变化/)
  assert.equal(files.length,13)
  assert.equal(saves(),1)
})

test('InfoQ waits for the title and body before checking a missing-image repair',async t=>{
  const {editor,loadDraft,repair,files,saves}=strippedInfo(t)
  const w=editor.ownerDocument.defaultView
  const tick=w.setTimeout
  let mounted=false
  w.setTimeout=(fn,ms)=>tick(()=>{
    if(!mounted&&ms===200){mounted=true;loadDraft()}
    fn()
  },ms)
  const result=await repair()
  assert.equal(result.ok,true,result.error)
  assert.equal(files.length,13)
  assert.equal(saves(),1)
})

test('InfoQ does not suggest image-only recovery when a text paragraph is missing too',async t=>{
  const {editor,loadDraft,verify,files,saves}=strippedInfo(t)
  loadDraft()
  editor.querySelector('p+p').remove()
  const result=await verify()
  assert.match(result.error,/正文第/)
  assert.doesNotMatch(result.error,/图片数量不符/)
  assert.equal(files.length+saves(),0)
})

test('progress only counts complete article images in the intended editor, ignoring InfoQ local previews',t=>{
  for(const page of [url,red]){
    const {editor,call}=fixture(t,page)
    const count=()=>call(uploadedPictureCount,page,page===url)
    editor.innerHTML='<img src="https://example.org/a"><img src="blob:temp"><img src="https://example.org/slow">'+
      '<button><img src="https://example.org/icon"></button><img role="presentation" src="https://example.org/ui">'
    for(const [i,img] of [...editor.querySelectorAll('img')].entries()){
      Object.defineProperties(img,{complete:{value:i!==2},naturalWidth:{value:900},naturalHeight:{value:800}})
    }
    assert.equal(count(),page===url?1:2)
    if(page===url){
      editor.insertAdjacentHTML('beforeend','<img src="https://example.org/tiny" data-original="https://example.org/real">')
      Object.defineProperties(editor.lastChild,{complete:{value:true},naturalWidth:{value:1},naturalHeight:{value:1}})
      assert.equal(count(),1)
      editor.lastChild.src=editor.lastChild.dataset.original
      assert.equal(count(),2)
    }
    assert.equal(call(uploadedPictureCount,page===url?page+'/other':page.replace('target=article','target=video'),page===url),0)
    editor.after(editor.cloneNode(true))
    assert.equal(count(),0)
  }
})

test('InfoQ only signals a decoded local preview in the matching hidden writer, without returning its URL',t=>{
  const {w,editor,call}=fixture(t,url)
  const probe=()=>call(uploadedPictureCount,url,true,title)
  Object.defineProperty(w.document,'hidden',{configurable:true,value:true})
  editor.innerHTML='<img src="https://example.org/a"><img src="blob:local-only">'
  for(const img of editor.querySelectorAll('img'))
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:150},naturalHeight:{value:85}})
  assert.deepEqual({...probe()},{ready:1,preview:true})
  assert.equal(call(uploadedPictureCount,url,true),1)
  assert.equal(call(uploadedPictureCount,url,true,'其他标题'),1)
  const dialog=w.document.createElement('dialog')
  dialog.open=true
  w.document.body.append(dialog)
  assert.equal(probe(),1)
  dialog.remove()
  Object.defineProperty(w.document,'hidden',{value:false})
  assert.equal(probe(),1)
})

test('InfoQ progress finds the active body despite hidden forms, nested code editors and missing class names',t=>{
  const {editor,call}=fixture(t,url)
  const count=()=>call(uploadedPictureCount,url,true)
  editor.insertAdjacentHTML('beforebegin','<div aria-hidden="true"><div class="ProseMirror" contenteditable="true"></div></div>')
  editor.innerHTML='<img src="https://example.org/a"><div class="cm-editor"><div contenteditable="true"></div></div>'
  Object.defineProperties(editor.firstChild,{complete:{value:true},naturalWidth:{value:90},naturalHeight:{value:80}})
  assert.equal(count(),1)
  editor.className=''
  editor.setAttribute('aria-label','长文正文')
  assert.equal(count(),1)
  editor.removeAttribute('aria-label')
  editor.getBoundingClientRect=()=>({width:620})
  assert.equal(count(),1)
  editor.setAttribute('inert','')
  assert.equal(count(),0)
})

test('InfoQ waits for deferred text insertion without replaying the body or touching a late edit',async t=>{
  for(const changed of [false,true]){
    const {run,editor,files,saves}=strippedInfo(t,{count:3})
    const w=editor.ownerDocument.defaultView
    const paste=editor.onpaste,tick=w.setTimeout
    let bodies=0
    editor.onpaste=e=>{
      if(e.clipboardData.items.length)return paste(e)
      bodies++
      const start=w.Date.now()
      w.setTimeout=(fn,ms)=>tick(()=>{
        if(w.Date.now()-start>=2400){
          w.setTimeout=tick
          paste(e)
          if(changed)editor.querySelector('h2').textContent='用户修改'
        }
        fn()
      },ms)
    }
    const result=await run()
    assert.equal(bodies,1)
    if(changed)assert.ok(result.error)
    else assert.equal(result.ok,true,result.error)
    assert.equal(files.length,changed?0:3)
    assert.equal(saves(),changed?0:1)
  }
})

test('InfoQ 0/13 during new paste uses native file events at exact paragraph positions, then saves once',async t=>{
  const {run,files,saves}=strippedInfo(t)
  const status=await run()
  assert.equal(status.ok,true,status.error)
  assert.deepEqual(files,Array.from({length:13},(_,i)=>['article-'+(13-i)+'.png','image/png','图 '+(12-i)]))
  assert.equal(saves(),1)
})

test('InfoQ never adds files to partial or changed drafts or after navigation',async t=>{
  for(const opts of [{skip:true},{late:true},{change:'body'},{change:'id'}]){
    const {run,files,saves}=strippedInfo(t,opts)
    assert.ok((await run()).error)
    assert.equal(files.length,opts.change?1:0)
    assert.equal(saves(),0)
  }
})

test('InfoQ compares all CM6 lines, including offscreen indentation',async t=>{
  const {editor,call}=fixture(t,url)
  const verify=()=>call(editRich,'infoq','verify',title,'<pre>first\n    tail</pre>',{url})
  editor.innerHTML='<div class="code-block"><button>代码</button><div class="cm-editor"><div class="cm-content"><div class="cm-line">first</div></div></div></div>'
  const doc={toString:()=> 'first\n    tail'}
  editor.querySelector('.cm-content').cmView={rootView:{view:{state:{doc}}}}
  assert.equal((await verify()).ok,true)
  const field=editor.querySelector('.cm-content')
  delete field.cmView
  field.insertAdjacentHTML('beforeend','<div class="cm-gap"></div>')
  const clipped=await call(editRich,'infoq','verify',title,'<pre>first</pre>',{url})
  assert.match(clipped.error,/代码块尚未载入完整内容/)
  field.cmTile={root:{view:{state:{doc}}}}
  assert.equal((await verify()).ok,true)
  doc.toString=()=> 'first\ntail'
  assert.match((await verify()).error,/缩进/)
})

test('InfoQ reacquires a replaced form but never accepts a different draft or a blank page',async t=>{
  const {w,editor,call}=fixture(t,url)
  const input=w.document.querySelector('input')
  input.value=''
  const verify=()=>call(editRich,'infoq','verify',title,'<p>末段</p>',{url})
  assert.match((await verify()).error,/均为空/)
  const tick=w.setTimeout
  w.setTimeout=(fn,ms)=>{
    if(ms===200&&editor.isConnected){
      editor.outerHTML='<div class="ProseMirror" contenteditable="true"><p>末段</p></div>'
      input.outerHTML='<input placeholder="标题" value="'+title+'">'
    }
    return tick(fn,ms)
  }
  assert.equal((await verify()).ok,true)
  w.history.replaceState({},'','/draft/124')
  assert.match((await verify()).error,/地址已变化/)
})

test('InfoQ checks all 16 saved images without waiting for a hidden tab to paint',async t=>{
  const {w,editor,call}=fixture(t,url)
  const html='<p>示例</p><img src="https://example.com/p.png">'.repeat(16)
  editor.innerHTML=html
  // Run the simulated decode deadline after all resolved bitmap promises.
  const tick=w.setTimeout
  w.setTimeout=(fn,ms)=>ms===4000?setImmediate(fn):tick(fn,ms)
  w.clearTimeout=handle=>clearImmediate(handle)
  let closed=0
  for(const image of editor.querySelectorAll('img')){
    Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:50},naturalHeight:{value:50}})
    image.decode=()=>new Promise(()=>{})
  }
  w.createImageBitmap=async(img,{resizeWidth,resizeHeight})=>{
    if(!editor.contains(img)||resizeWidth!==1||resizeHeight!==1)throw new Error('invalid image')
    return {close(){closed++}}
  }
  const verify=()=>call(editRich,'infoq','verify',title,html,{url})
  assert.equal((await verify()).ok,true)
  assert.equal(closed,16)
  w.createImageBitmap=async()=>{throw new Error('decode failed')}
  assert.match((await verify()).error,/解码未完成（0\/16）/)
})

test('InfoQ visits a lazy placeholder once and restores scroll without accepting a temporary preview',async t=>{
  const {w,editor,call}=fixture(t,url)
  const html='<p>段落</p><img src="https://example.org/image.png">'
  const scroll=w.document.createElement('div')
  scroll.className='scroll-area'
  editor.before(scroll)
  scroll.append(editor)
  scroll.scrollTop=212
  let visits=0,clicks=0
  w.document.querySelector('button').onclick=()=>clicks++
  const verify=()=>call(editRich,'infoq','verify',title,html,{url})
  for(const action of ['load','blob','stalled','changed']){
    editor.innerHTML='<p>段落</p><img src="https://example.org/transparent.gif" data-src="https://example.org/image.png">'
    const img=editor.querySelector('img')
    let size=1
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{get:()=>size},naturalHeight:{get:()=>size}})
    img.scrollIntoView=()=>{
      visits++
      scroll.scrollTop=900
      if(action==='changed')w.history.replaceState({},'','/draft/456')
      if(action==='stalled')return
      size=500
      img.src=action==='blob'?'blob:temporary':img.dataset.src
    }
    const result=await verify()
    if(action==='load')assert.equal(result.ok,true,result.error)
    else assert.match(result.error,action==='changed'?/地址已变化/:/配图尚未载入/)
    assert.equal(scroll.scrollTop,212)
  }
  assert.equal(visits,4)
  assert.equal(clicks,0)
})

test('InfoQ visits late lazy pictures in the same editor across throttled background timers',async t=>{
  const {w,editor,call}=fixture(t,url)
  const html='<p>正文</p>'+Array.from({length:9},(_,i)=>'<img src="https://example.org/'+i+'.png">').join('')
  editor.innerHTML='<p>正文</p>'
  const tick=w.setTimeout
  let visits=0
  w.setTimeout=(fn,ms)=>tick(()=>{
    if(w.Date.now()>=3000&&!editor.querySelector('img')){
      editor.innerHTML=html
      for(const img of editor.querySelectorAll('img')){
        let ready=false
        Object.defineProperties(img,{complete:{get:()=>ready},naturalWidth:{value:90},naturalHeight:{value:80}})
        img.scrollIntoView=()=>{visits++;ready=true}
      }
    }
    fn()
  },ms===160?1000:ms)
  const result=await call(editRich,'infoq','verify',title,html,{url})
  assert.equal(result.ok,true,result.error)
  assert.equal(visits,9)
})

test('InfoQ keeps a progressing 36-image draft open through throttling, with a bounded wait on stalls',async t=>{
  for(const scenario of ['progress','stalled','endless']){
    const {w,editor,call}=fixture(t,url)
    const length=scenario==='endless'?90:36
    const html='<p>正文</p>'+Array.from({length},(_,i)=>'<img src="https://example.org/'+i+'.png">').join('')
    editor.innerHTML=html
    const tick=w.setTimeout
    w.setTimeout=(fn,ms)=>ms===4000?setImmediate(fn):tick(fn,ms===160?1000:ms)
    w.clearTimeout=handle=>clearImmediate(handle)
    let visits=0
    for(const img of editor.querySelectorAll('img')){
      let ready=false
      Object.defineProperties(img,{complete:{get:()=>ready},naturalWidth:{value:90},naturalHeight:{value:80}})
      img.scrollIntoView=()=>{visits++;ready=scenario!=='stalled'}
    }
    const result=await call(editRich,'infoq','verify',title,html,{url})
    if(scenario==='progress'){
      assert.equal(result.ok,true,result.error)
      assert.equal(visits,length)
    }else{
      assert.match(result.error,/配图尚未载入/)
      assert.ok(w.Date.now()<=(scenario==='stalled'?33000:63000),w.Date.now())
      assert.ok(visits<length)
    }
  }
})

test('InfoQ retries the failed decode only and invalidates a changed source in the same node',async t=>{
  const {w,editor,call}=fixture(t,url)
  const html='<p>正文</p><img src="https://example.org/1"><img src="https://example.org/2"><img src="https://example.org/3">'
  editor.innerHTML=html
  const images=[...editor.querySelectorAll('img')]
  const calls=[0,0,0]
  const tick=w.setTimeout
  w.setTimeout=(fn,ms)=>ms===4000?setImmediate(fn):tick(fn,ms)
  w.clearTimeout=handle=>clearImmediate(handle)
  for(const [i,img] of images.entries()){
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:140},naturalHeight:{value:80}})
    img.decode=async()=>{
      calls[i]++
      if(i===2&&calls[i]===1)images[0].src='https://example.org/4'
      if(i===2&&calls[i]<3)throw Error('not ready')
    }
  }
  const result=await call(editRich,'infoq','verify',title,html,{url})
  assert.equal(result.ok,true,result.error)
  assert.deepEqual(calls,[2,1,3])
})

test('InfoQ performs a last read after waking past the verification deadline',async t=>{
  const {w,editor,call}=fixture(t,url)
  const tick=w.setTimeout
  w.setTimeout=fn=>tick(()=>{editor.innerHTML='<p>末段</p>';fn()},30000)
  const result=await call(editRich,'infoq','verify',title,'<p>末段</p>',{url})
  assert.equal(result.ok,true,result.error)
})

test('InfoQ refuses a draft changed during image decoding',async t=>{
  const {editor,call}=fixture(t,url)
  editor.innerHTML='<p>示例</p><img src="https://example.com/p.png">'
  const image=editor.querySelector('img')
  Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:50},naturalHeight:{value:50}})
  image.decode=async()=>{editor.querySelector('p').textContent='其他内容'}
  assert.match((await call(editRich,'infoq','verify',title,editor.innerHTML,{url})).error,/正文/)
})

test('InfoQ ignores hidden duplicate entry points, disabled labels and links to existing drafts',async t=>{
  const {w,call}=fixture(t,'https://xie.infoq.cn/draftbox')
  w.document.body.innerHTML='<div hidden><span>登录</span><button>立即创作</button></div>'+
    '<button disabled><span>立即创作</span></button><a href="/draft/67">立即创作</a>'+
    '<button aria-disabled="true">立即创作</button><button id="write"><span>写文章</span></button>'
  w.document.body.innerText='草稿箱（12 篇）'
  const clicks=[]
  w.document.addEventListener('click',event=>{event.preventDefault();clicks.push(event.target.id)})
  assert.equal((await call(enterInfoq)).started,true)
  assert.deepEqual(clicks,['write'])
  w.document.body.innerHTML='<a href="https://example.org/write">写文章</a>'
  assert.match((await call(enterInfoq)).error,/入口已变化/)
  assert.deepEqual(clicks,['write'])
})

test('InfoQ waits for the empty draft box and skips an author application link',async t=>{
  const {w,call}=fixture(t,'https://xie.infoq.cn/draftbox')
  w.document.body.innerHTML='<a href="/application">立即创作</a>'
  w.document.body.innerText='草稿箱 暂无草稿'
  const entry=w.document.querySelector('a')
  let clicks=0
  entry.click=()=>clicks++
  assert.match((await call(enterInfoq)).error,/作者权限/)
  assert.equal(clicks,0)
  entry.removeAttribute('href')
  assert.equal((await call(enterInfoq)).started,true)
  assert.equal(clicks,1)
})

test('InfoQ repair only patches the two exact paragraph positions, and refuses a modified draft',async t=>{
  const {editor,call}=fixture(t,url)
  const expected=call(prepareToutiaoHtml,original,'infoq')
  const repair=()=>call(editRich,'infoq','repair',title,expected,{url,original})
  const old=original.replaceAll('h6>','p>')
  editor.innerHTML=old.replace('留在文末','用户已编辑')
  assert.ok((await repair()).error)
  editor.innerHTML=old
  const edits=[]
  const children=[...editor.children]
  const tr={setNodeMarkup(pos,type,attrs){edits.push([pos,attrs.level])},insertText(text,pos){assert.equal(pos,edits.at(-1)[0]+1);edits.at(-1).push(text)}}
  editor.editor={view:{dom:editor,state:{schema:{nodes:{heading:{}}},tr,doc:{descendants(visit){
    children.forEach((n,i)=>{
      visit({type:{name:n.tagName==='P'?'paragraph':'other'},textContent:n.textContent},i)
      visit({type:{name:'text'},isText:true,text:n.textContent},i)
    })
  }}},dispatch(){
    for(const [ix,level,text] of edits){
      const tag='h'+level
      children[ix].outerHTML='<'+tag+'>'+text+children[ix].textContent+'</'+tag+'>'
    }
  }}}
  const result=await repair()
  assert.equal(result.ok,true,result.error)
  assert.equal(edits.length,2)
  assert.equal(editor.innerHTML,expected)
})

function xhs(t){
  const {w,editor,call}=fixture(t,red)
  const urls=Array.from({length:13},(_,i)=>'data:image/png;base64,'+btoa('image'+i))
  const source=urls.map((src,i)=>'<p>路段'+i+'</p><img src="'+src+'">').join('')
  editor.innerHTML=source.replace(/data:image[^"]+/g,'blob:preview')
  const nodes=[...editor.querySelectorAll('img')].map((img,i)=>({
    type:{name:'image'},isAtom:true,attrs:{src:'blob:preview',id:i,originUrl:i?'':'https://cdn.example/cover.png'}
  }))
  const seen=[]
  const tr={docChanged:false,setNodeMarkup(pos,_,attrs){this.docChanged=true;seen.push([pos,attrs])}}
  const stats={saves:0,transactions:0}
  editor.editor={view:{dom:editor,state:{doc:{descendants(visit){
    nodes.forEach((node,i)=>{
      visit({isText:true,text:'路段'+i,type:{name:'text'}},i)
      visit(node,i)
    })
  }},tr},dispatch(){
    stats.transactions++
    for(const [i,attrs] of seen){
      const img=editor.querySelectorAll('img')[i]
      img.src=attrs.src
      Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    }
  }}}
  w.document.querySelector('button').onclick=()=>{
    stats.saves++
    editor.remove()
    w.document.querySelector('button').setAttribute('aria-label',title+' 编辑')
  }
  return {stats,seen,urls,editor,nodes,save:(inserted,uid)=>call(saveLongArticle,title,source,true,inserted,uid)}
}

for(const change of ['button','account','busy','pending','incomplete','extraButton','readonly','partialRange','rateLimit','staleError','pendingStatus'])
test('XHS waits for account confirmation and checks late '+change+' before its only click',async t=>{
  const {save,editor,stats}=xhs(t)
  const win=editor.ownerDocument.defaultView
  let checks=0
  win.fetch=async()=>{
    checks++
    if(change==='button')editor.ownerDocument.querySelector('button').textContent='发布'
    if(change==='busy'){
      const status=editor.ownerDocument.createElement('span')
      status.setAttribute('role','status')
      status.innerText='图片上传中'
      editor.append(status)
    }
    if(change==='pending')editor.querySelector('img').src='blob:changed'
    if(change==='extraButton')win.document.body.insertAdjacentHTML('beforeend','<span data-action="save-draft">保存草稿</span>')
    if(change==='readonly')win.document.querySelector('input').readOnly=true
    const headers=change==='partialRange'?{'Content-Range':'bytes 0-5/9'}:change==='rateLimit'?{'Retry-After':'60'}:{}
    return Response.json({data:{userId:change==='account'?'other':'author'},
      ...(change==='staleError'?{error:'temporary'}:change==='pendingStatus'?{status_code:102}:{})},
    {status:change==='incomplete'?206:200,headers})
  }
  const result=await save(0,'author')
  assert.equal(checks,1)
  assert.ok(result.error,JSON.stringify(result))
  assert.equal(stats.saves,0)
})

test('XHS supports named draft controls and ignores plain text that repeats the label',async t=>{
  const {save,editor}=xhs(t)
  const doc=editor.ownerDocument
  doc.querySelector('button').outerHTML='<div>保存草稿</div><div data-action="save-draft"><span class="btn">保存草稿</span></div>'
  const action=doc.querySelector('[data-action]')
  let clicks=0
  action.onclick=()=>{
    clicks++
    editor.remove()
    action.className='draft-item'
    action.setAttribute('aria-label',title+' 编辑')
  }
  doc.defaultView.fetch=async()=>Response.json({code:0,data:{userId:'author'}})
  const reply=await save(0,'author')
  assert.equal(clicks,1)
  assert.equal(reply.staged,true,reply.error)
})

test('XHS 0/13: persistent sources replace only temporary URLs, in one document transaction',async t=>{
  const {save,seen,urls,stats}=xhs(t)
  const result=await save()
  assert.equal(result.staged,true,result.error)
  assert.deepEqual(stats,{saves:1,transactions:1})
  assert.equal(seen.length,13)
  for(const [pos,attrs] of seen){
    assert.equal(attrs.id,pos)
    assert.equal(attrs.src,pos?urls[pos]:'https://cdn.example/cover.png')
  }
})

test('XHS persists fresh blobs after resume but leaves healthy older pictures alone',async t=>{
  const {save,seen,stats,editor,nodes}=xhs(t)
  for(const node of nodes)node.type.name='photo'
  for(const img of editor.querySelectorAll('img')){
    Object.defineProperties(img,{complete:{value:true,configurable:true},naturalWidth:{value:800,configurable:true},naturalHeight:{value:400,configurable:true}})
  }
  const result=await save(3)
  assert.equal(result.staged,true,result.error)
  assert.deepEqual(seen.map(([i])=>i),[0,1,2])
  assert.deepEqual(stats,{saves:1,transactions:1})
})

test('XHS never clicks save after an image moves while its preview is replaced',async t=>{
  const {editor,stats,save}=xhs(t)
  const view=editor.editor.view
  const original=view.dispatch
  view.dispatch=tr=>{
    original(tr)
    editor.prepend(editor.querySelector('img'))
  }
  assert.match((await save()).error,/图片位置已改变/)
  assert.equal(stats.saves,0)
})

test('XHS repair rejects changed content, missing images and shifted image slots without dispatching',async t=>{
  const {save,stats,editor,nodes}=xhs(t)
  editor.querySelector('p').textContent='用户新内容'
  assert.match((await save()).error,/正文已变化/)
  editor.querySelector('p').textContent='路段0'
  const first=nodes.shift()
  assert.match((await save()).error,/数量不符/)
  nodes.unshift(first)
  editor.editor.view.state.doc.descendants=visit=>nodes.forEach((node,i)=>visit(node,i))
  assert.match((await save()).error,/位置不符/)
  assert.deepEqual(stats,{saves:0,transactions:0})
})

test('XHS stops before saving when an upload changes code indentation but not the words',async t=>{
  const {w,editor,call}=fixture(t,red)
  const html='<h2>示例</h2><pre><code>if count:\n    print(count)</code></pre>'
  editor.innerHTML=html
  let saves=0
  w.document.querySelector('button').onclick=()=>saves++
  const tick=w.setTimeout
  w.setTimeout=(cb,ms)=>{
    editor.querySelector('code').textContent='if count:\nprint(count)'
    tick(cb,ms)
  }
  assert.match((await call(saveLongArticle,title,html,false)).error,/正文已改变/)
  assert.equal(saves,0)
})

for(const platform of ['infoq','xiaohongshu'])test(platform+' preserves a late draft during focus, ignoring subtitle, summary and stale editor controls',async t=>{
  const {w,editor,call}=fixture(t,platform==='infoq'?url:red)
  const input=w.document.querySelector('input')
  input.value=''
  w.document.body.insertAdjacentHTML('afterbegin','<input placeholder="搜索标题"><input placeholder="副标题">'+
    '<div aria-hidden="true"><div class="ProseMirror" contenteditable="true">旧页面</div></div>'+
    '<div aria-label="简介" class="ProseMirror" contenteditable="true">保留简介</div>')
  w.DataTransfer=class{setData(){}}
  w.fetch=async()=>Response.json({data:{userId:'author'}})
  let pastes=0
  editor.onfocus=()=>{editor.innerHTML='<figure data-upload-id="1"></figure>'}
  editor.onpaste=()=>pastes++
  const result=await call(editRich,platform,'write',title,'<p>正文</p>',platform==='infoq'?{url}:null)
  assert.match(result.error,/标题或正文已变化/)
  assert.deepEqual([...w.document.querySelectorAll('input')].map(el=>el.value),['','',title])
  assert.ok(editor.querySelector('figure'))
  assert.equal(pastes,0)
})

for(const platform of ['infoq','xiaohongshu'])test(platform+' checks the cycling sample and adjacent photos in source order, including the last group and the cover',async t=>{
  for(const [complex,ignoreSelection] of [[true,false],[false,false],[false,true]]){
    const info=platform==='infoq'
    const {w,editor,call}=fixture(t,info?url:red)
    w.document.querySelector('input').value=''
    const image=i=>'<img src="data:image/png;base64,'+btoa(String(i))+'">'
    const source=complex?cyclingBody(platform):'<p>'+image(1)+image(2)+'</p><p>开头</p><p>'+image(3)+image(4)+image(5)+'</p><p>末段</p>'+image(6)+image(7)
    w.TextEncoder=TextEncoder
    w.HTMLElement.prototype.scrollIntoView=()=>{}
    Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
    w.fetch=async u=>u.startsWith('data:')?new Response(new Blob(['A'],{type:'image/png'})):Response.json({data:{userId:'author'}})
    w.DataTransfer=class{
      items=[]
      constructor(){this.items.add=f=>this.items.push(f)}
      setData(type,value){this[type]=value}
    }
    w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
    let saves=0
    const button=w.document.querySelector('button')
    button.textContent='保存草稿'
    button.onclick=()=>saves++
    editor.onpaste=event=>{
      const file=event.clipboardData.items[0]
      if(!file){editor.innerHTML=event.clipboardData['text/html'];return}
      const image=w.document.createElement('img')
      image.src='https://example.org/'+file.name
      Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
      if(ignoreSelection)editor.append(image)
      else w.getSelection().getRangeAt(0).insertNode(image)
    }
    const result=await call(editRich,platform,'write',title,source,info?{url}:null)
    if(ignoreSelection){
      assert.match(result.error,/相邻图片顺序/)
      assert.equal(saves,0)
    }else{
      assert.equal(info?result.ok:result.ready,true,result.error)
      assert.deepEqual([...editor.querySelectorAll('img')].map(img=>img.src),
        Array.from({length:complex?13:7},(_,i)=>'https://example.org/article-'+(i+1)+'.png'))
      if(complex){
        assert.match(editor.textContent,/LG17H-Z/)
        assert.match(editor.textContent,/# \$x\$ 是代码注释/)
        assert.equal(saves,info?1:0)
        // Reconstruct the document from saved HTML in a new tab. No input
        // callbacks, previous selection, image objects or editor state survive.
        const fresh=fixture(t,info?url:red)
        fresh.w.TextEncoder=TextEncoder
        Object.defineProperty(fresh.w.crypto,'subtle',{value:crypto.subtle})
        fresh.w.fetch=async()=>Response.json({data:{userId:'author'}})
        fresh.w.document.querySelector('button').setAttribute('aria-label',title+' 编辑')
        fresh.editor.innerHTML=editor.innerHTML
        for(const img of fresh.editor.querySelectorAll('img')){
          Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
          img.decode=async()=>{}
        }
        const read=await fresh.call(editRich,platform,info?'verify':'recover',title,source,info?{url}:null)
        assert.equal(info?read.ok:read.opened,true,read.error)
        if(!info)assert.equal(read.imageCount,13)
        const last=fresh.editor.querySelectorAll('img')[12]
        fresh.editor.prepend(last)
        const moved=await fresh.call(editRich,platform,info?'verify':'recover',title,source,info?{url}:null)
        assert.ok(moved.error)
        assert.equal(fresh.editor.firstChild,last)
      }
    }
  }
})

test('XHS stops on partial upload and resumes only the missing files of an unchanged suffix',async t=>{
  const {w,editor,call}=fixture(t,red)
  const doc=w.document
  doc.querySelector('input').value=''
  const src='data:image/png;base64,QQ=='
  const source='<p>起点</p><p><img src="'+src+'"></p><p>中间</p><p><img src="'+src+'"></p><p>终点</p>'
  w.TextEncoder=TextEncoder
  w.HTMLElement.prototype.scrollIntoView=()=>{}
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  let decodedFiles=0
  w.Uint8Array.fromBase64=encoded=>{
    assert.equal(encoded,'QQ==')
    decodedFiles++
    return Uint8Array.from(Buffer.from(encoded,'base64'))
  }
  w.fetch=async u=>{
    assert.notEqual(u,src,'local files must work without data URL requests')
    return Response.json({data:{userId:'author'}})
  }
  w.DataTransfer=class{
    items=[]
    constructor(){this.items.add=f=>this.items.push(f)}
    setData(type,value){this[type]=value}
  }
  w.ClipboardEvent=class extends w.Event{
    constructor(name,options){super(name,options);this.clipboardData=options.clipboardData}
  }
  const files=[]
  let textPastes=0
  editor.onpaste=event=>{
    const file=event.clipboardData.items[0]
    if(!file){textPastes++;editor.innerHTML=event.clipboardData['text/html'];return}
    files.push(file.name)
    if(files.length===2)return
    const image=doc.createElement('img')
    image.src='https://example.org/'+file.name
    Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    w.getSelection().getRangeAt(0).insertNode(image)
    if(files.length===1){
      const stale=doc.createElement('span')
      stale.setAttribute('role','status')
      const tick=w.setTimeout
      w.setTimeout=fn=>{
        w.setTimeout=tick
        tick(fn,90000)
      }
      stale.setAttribute('aria-label','上传中')
      stale.setAttribute('aria-hidden','true')
      editor.append(stale)
    }
  }
  const initial=await call(editRich,'xiaohongshu','write',title,source)
  assert.equal(initial.interrupted,true,initial.error)
  assert.equal(initial.inserted,1)
  assert.equal(initial.imageCount,2)
  const receipt={...initial,pending:true}
  const button=doc.querySelector('button')
  button.setAttribute('aria-label',title+' 编辑')
  const repair=()=>call(editRich,'xiaohongshu','repair',title,source,receipt)
  const existing=editor.querySelector('img'),paragraph=existing.parentElement
  editor.prepend(existing)
  assert.match((await repair()).error,/位置已变化/)
  paragraph.append(existing)
  // A failed upload can leave the stored counter behind a valid autosave.
  // A count mismatch alone must never cause another insertion.
  receipt.inserted=0
  assert.match((await repair()).error,/位置已变化/)
  let placement=0
  editor.editor={view:{dom:editor,state:{doc:{descendants(visit){
    visit({isText:true,text:editor.textContent.slice(0,placement)})
    visit({isAtom:true,type:{name:'image'}})
  }}}}}
  assert.match((await repair()).error,/位置已变化/)
  placement='起点中间'.length
  const expired=existing.cloneNode()
  expired.src='blob:expired'
  Object.defineProperty(expired,'complete',{value:true})
  existing.replaceWith(expired)
  const view=editor.editor.view
  const tr={docChanged:false,setNodeMarkup(pos,_,attrs){
    assert.equal(pos,5)
    assert.equal(attrs.url,src)
    this.docChanged=true
  }}
  view.state.doc.descendants=visit=>{
    visit({isText:true,text:editor.textContent.slice(0,placement)})
    visit({isAtom:true,type:{name:'image'},attrs:{url:'blob:expired'}},5)
  }
  view.state.tr=tr
  view.dispatch=transaction=>{
    assert.equal(transaction,tr)
    expired.replaceWith(existing)
  }
  const result=await repair()
  assert.equal(tr.docChanged,true)
  delete editor.editor
  assert.equal(result.ready,true,result.error)
  assert.equal(result.insertedNow,1)
  assert.deepEqual(files,['article-2.png','article-1.png','article-1.png'])
  assert.equal(decodedFiles,2,'only decode a repeated source once per write or repair')
  assert.equal(textPastes,1)
  assert.equal(editor.querySelectorAll('img').length,2)
  assert.equal(editor.querySelectorAll('img')[1],existing)
  assert.equal(result.hash,receipt.hash)
  const saved={uid:result.uid,hash:result.hash,imageCount:result.imageCount}
  const verify=()=>call(editRich,'xiaohongshu','recover',title,'',saved)
  assert.equal((await verify()).opened,true)
  editor.prepend(existing)
  assert.match((await verify()).error,/正文与本次稿件不一致/)
  // A text-only autosave without an insertion checkpoint may be rebuilt
  // only if the editor model also confirms there are no hidden images.
  editor.querySelectorAll('img').forEach(img=>img.remove())
  const recover=()=>call(editRich,'xiaohongshu','repair',title,source,{...saved,pending:true})
  assert.match((await recover()).error,/图片位置尚未确认/)
  let hidden=true
  editor.editor={view:{dom:editor,state:{doc:{descendants(visit){
    visit({isText:true,text:editor.textContent})
    if(hidden)visit({isAtom:true,type:{name:'image'}})
  }}}}}
  assert.match((await recover()).error,/图片位置尚未确认/)
  assert.match((await repair()).error,/图片位置尚未确认/)
  assert.match((await call(editRich,'xiaohongshu','repair',title,source,{...receipt,inserted:0})).error,/图片位置尚未确认/)
  assert.equal(files.length,3)
  hidden=false
  const restored=await repair()
  assert.equal(restored.ready,true,restored.error)
  assert.equal(restored.insertedNow,2)
  assert.equal(textPastes,1)
  assert.deepEqual(files.slice(3),['article-2.png','article-1.png'])
  assert.equal((await verify()).opened,true)
})

test('XHS rechecks a remounted editor and stops if a different title appears during decoding',async t=>{
  const {w,editor,call}=fixture(t,red)
  const input=w.document.querySelector('input')
  w.fetch=async()=>Response.json({data:{userId:'u'}})
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  w.document.querySelector('button').setAttribute('aria-label',title+' 编辑')
  const source='<p>示例</p><img src="https://example.org/test.png">'
  const tick=w.setTimeout
  const current=editor.cloneNode()
  current.innerHTML=source
  const img=current.querySelector('img')
  Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
  w.setTimeout=(cb,ms)=>tick(()=>{
    if(ms===200&&editor.isConnected)editor.replaceWith(current)
    cb()
  },ms)
  const check=()=>call(editRich,'xiaohongshu','recover',title,source)
  const result=await check()
  assert.equal(result.opened,true,result.error)
  assert.equal(current.isConnected,true)
  let decodes=0
  img.decode=async()=>{if(++decodes===2)input.value='用户切换的稿件'}
  assert.match((await check()).error,/未能稳定显示|已变化/)
})

test('XHS fresh tab waits for lazy images and rejects 0/13, 12/13, or mismatched title/body',async t=>{
  const {w,editor,call}=fixture(t,red)
  w.fetch=async()=>Response.json({data:{userId:'u'}})
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  const card=w.document.querySelector('button')
  card.setAttribute('aria-label',title+' 编辑')
  const source='<h2>正文</h2>'+'<img src="https://example.org/image">'.repeat(13)
  editor.innerHTML=source
  let survivors=0
  for(const [i,img] of editor.querySelectorAll('img').entries()){
    img.loading='lazy'
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    img.decode=async()=>{if(i>=survivors||img.loading!=='eager')throw new Error('EncodingError')}
  }
  const check=receipt=>call(editRich,'xiaohongshu','recover',title,source,receipt)
  assert.match((await check()).error,/解码失败.*0\/13/)
  survivors=12
  assert.match((await check()).error,/12\/13/)
  survivors=13
  const receipt=await check()
  assert.equal(receipt.opened,true,receipt.error)
  assert.equal(receipt.imageCount,13)
  assert.match((await check({...receipt,uid:'other'})).error,/账号不同/)
  editor.querySelector('h2').textContent='修改过的内容'
  assert.match((await check(receipt)).error,/正文与本次稿件不一致/)
  card.setAttribute('aria-label','别的草稿 编辑')
  assert.match((await check(receipt)).error,/未找到本次/)
})

test('XHS rehydrates failed opaque local image references at verified offsets',async t=>{
  const {save,seen,nodes,editor,stats,urls}=xhs(t)
  for(const [i,n] of nodes.entries()){
    n.attrs.src='local-image-'+i
    n.attrs.originUrl=''
    editor.querySelectorAll('img')[i].removeAttribute('src')
  }
  const result=await save()
  assert.equal(result.staged,true,result.error)
  assert.deepEqual(stats,{saves:1,transactions:1})
  assert.deepEqual(seen.map(([,attrs])=>attrs.src),urls)
})

test('InfoQ preserves the bytes and positions of repeated photos in older browsers and nested HTML',async t=>{
  for(const nested of [false,true]){
    const {editor,call,saves}=strippedInfo(t,{count:3})
    const w=editor.ownerDocument.defaultView
    const repeated='data:image/png;base64,QUJD'
    const other='data:image/png;base64,REU='
    const html='<p>asset</p><p><img src="asset"></p><p>中间</p><p><img src="'+other+'"></p><p>末段</p><p><img src="asset"></p>'
    const body=nested?'<ul><li>'+html+'</li></ul>':html
    w.Uint8Array.fromBase64=undefined
    const decoded=[],pasted=[],pending=[]
    const decode=w.atob.bind(w)
    w.atob=value=>{decoded.push(value);return decode(value)}
    w.DataTransfer.prototype.setData=function(k,v){this[k]=v}
    const load=(img,n)=>{
      img.src='https://example.org/'+n+'.png'
      Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    }
    editor.onpaste=e=>{
      const [file]=e.clipboardData.items
      if(!file){
        editor.innerHTML=e.clipboardData['text/html']
        for(const [i,img] of editor.querySelectorAll('img').entries()){
          pasted.push(img.getAttribute('src'))
          load(img,i+1)
        }
        return
      }
      const reader=new w.FileReader()
      pending.push(new Promise((resolve,reject)=>{
        reader.onload=()=>resolve([file.name,reader.result])
        reader.onerror=()=>reject(reader.error)
        reader.readAsDataURL(file)
      }))
      const img=w.document.createElement('img')
      load(img,4-pending.length)
      w.getSelection().getRangeAt(0).insertNode(img)
    }
    const result=await call(editRich,'infoq','write',title,body,{url},[['asset',repeated]])
    assert.equal(result.ok,true,result.error)
    assert.equal(saves(),1)
    assert.equal(editor.textContent,'asset中间末段')
    assert.deepEqual(pasted,nested?[repeated,other,repeated]:[])
    assert.deepEqual(decoded,nested?[]:['QUJD','REU='])
    assert.deepEqual(await Promise.all(pending),nested?[]:[
      ['article-3.png',repeated],['article-2.png',other],['article-1.png',repeated]])
  }
})

test('InfoQ stops at invalid repeated image data with a slot number and no payload in the error',async t=>{
  for(const encoded of ['','private-invalid-data']){
    const {editor,loadDraft,call,files,saves}=strippedInfo(t,{count:2})
    loadDraft()
    const html=editor.innerHTML.replaceAll('<p></p>','<p><img src="asset"></p>')
    const result=await call(editRich,'infoq','repair',title,html,{url,imagesOnly:true},[['asset','data:image/png;base64,'+encoded]])
    assert.match(result.error,/第 2\/2 张图片数据无效/)
    assert.doesNotMatch(result.error,/private|base64/)
    assert.deepEqual([files.length,saves()],[0,0])
  }
})

function mixedInfoq(t,scenario){
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const local='data:image/png;base64,'+png
  const remote='https://cdn.example.org/photo.png?token=do-not-print&n=1'
  const article={platform:'infoq',taskId:'mixed',title,
    html:'<h2>开头</h2><p><img src="local"></p><p>图 0</p><p><img src="remote"></p><p>图 1</p>'+
      '<p><img class="math-display" src="formula"></p><p>图 2</p><p><img src="remote"></p><p>图 3</p><h5>结束</h5>',
    images:[{marker:'remote',source:remote},{marker:'local',source:local},{marker:'formula',source:local,formula:true}]}
  const reads=[],opened=[],modes=[],pastes=[],db={},tabs=new Map()
  const sample=strippedInfo(t,{count:4})
  const w=sample.editor.ownerDocument.defaultView
  w.DataTransfer.prototype.setData=function(key,value){this[key]=value}
  const originalPaste=sample.editor.onpaste
  sample.editor.onpaste=e=>{
    const markup=e.clipboardData['text/html']||''
    if(!markup.startsWith('<img '))return originalPaste(e)
    if(scenario==='ignored'||scenario==='partial'&&sample.files.length===1&&modes.length===1)return
    const template=w.document.createElement('template')
    template.innerHTML=markup
    const img=template.content.querySelector('img')
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    w.getSelection().getRangeAt(0).insertNode(img)
  }
  sample.editor.addEventListener('paste',e=>{
    if(!e.clipboardData.items.length)pastes.push(e.clipboardData['text/html'])
  })
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{if(ms<2000)queueMicrotask(fn)})
  t.mock.method(globalThis,'fetch',async (address,options)=>{
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    reads.push(address)
    if(address===remote){
      if(scenario==='login')return new Response('<html>登录</html>',{headers:{'Content-Type':'image/png'}})
      if(scenario==='gone')return new Response(null,{status:404})
      if(scenario==='stream')return new Response(new ReadableStream({start(controller){
        controller.error(new TypeError('incomplete body'))
      }}),{headers:{'Content-Type':'image/png'}})
      if(scenario==='partial-then-timeout'){
        if(reads.filter(src=>src===remote).length===1)return new Response('partial',{status:206})
        throw new DOMException('timeout','TimeoutError')
      }
      if(['cors','ignored','partial','batch'].includes(scenario))throw new TypeError('network')
      if(scenario==='slow')throw new DOMException('timeout','TimeoutError')
    }else if(address!==local)assert.match(address,/^https:\/\/cdn\.example\.org\/[0-3]\.png$/)
    return new Response(Buffer.from(png,'base64'),{headers:{'Content-Type':'image/png'}})
  })
  globalThis.createImageBitmap=async()=>({width:1100,height:200,close(){}})
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(db),set:async change=>Object.assign(db,change)}},
    tabs:{create:async opts=>{const id=opened.push(opts.url);tabs.set(id,opts.url);return {id}},
      get:async id=>({url:tabs.get(id)}),remove:async id=>tabs.delete(id)},
    scripting:{executeScript:async({target,func,args})=>{
      if(func===enterInfoq){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func===editRich){
        modes.push(args[1])
        if(!['mixed','cors','slow','ignored','partial'].includes(scenario)){
          if(args[1]==='write')pastes.push(args[3])
          return [{result:{ok:true}}]
        }
      }
      return [{result:await sample.call(func,...args)}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.createImageBitmap;delete globalThis.FileReader})
  return {article,sample,reads,opened,modes,pastes,db,remote}
}

test('InfoQ uploads mixed remote, local and formula files in position without sending a signed URL to the writer',async t=>{
  const {article,sample,reads,opened,modes,pastes,remote}=mixedInfoq(t,'mixed')
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.equal(reads.filter(src=>src===remote).length,1)
  assert.deepEqual(opened,['https://xie.infoq.cn/draftbox',url])
  assert.deepEqual(modes,['write','verify'])
  assert.equal(pastes.length,1)
  assert.doesNotMatch(pastes[0],/do-not-print|<img|data:image/)
  assert.deepEqual(sample.files.map(([name,,text])=>[name,text]),[4,3,2,1].map(i=>['article-'+i+'.png','图 '+(i-1)]))
  assert.equal(sample.saves(),1)
})

for(const scenario of ['login','gone','stream','partial-then-timeout'])test('InfoQ refuses an invalid mixed external image before draft creation: '+scenario,async t=>{
  const {article,opened}=mixedInfoq(t,scenario)
  await assert.rejects(socialDraft(article,()=>{}),error=>{
    assert.match(error.message,/第 2、4 张图片/)
    assert.doesNotMatch(error.message,/do-not-print|https:|草稿箱/)
    return true
  })
  assert.deepEqual(opened,[])
})

for(const scenario of ['cors','slow'])test('InfoQ isolates blocked links while still uploading local pictures and formulas: '+scenario,async t=>{
  const {article,pastes,reads,remote,sample,modes}=mixedInfoq(t,scenario)
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.equal(reads.filter(src=>src===remote).length,scenario==='cors'?2:1)
  assert.deepEqual(modes,['write','verify'])
  assert.equal(pastes.length,3)
  assert.doesNotMatch(pastes[0],/<img|data:image|do-not-print/)
  assert.deepEqual(pastes.slice(1),Array(2).fill('<img src="'+remote.replace('&','&amp;')+'">'))
  assert.deepEqual(sample.files.map(([file])=>file),['article-3.png','article-1.png'])
  assert.deepEqual([...sample.editor.querySelectorAll('img')].map(img=>img.src),['https://example.org/image',remote,'https://example.org/image',remote])
  assert.equal(sample.saves(),1)
})

test('InfoQ never repeats a dropped native image or saves the incomplete draft',async t=>{
  const {article,pastes,sample,modes}=mixedInfoq(t,'ignored')
  await assert.rejects(socialDraft(article,()=>{}),error=>{
    assert.match(error.message,/第 4\/4 张图片.*外链.*核对草稿箱/)
    assert.match(error.message,/图片数量不符（0\/4）/)
    assert.doesNotMatch(error.message,/do-not-print|https:/)
    return true
  })
  assert.deepEqual(modes,['write','verify'])
  assert.equal(pastes.length,2)
  assert.equal(sample.saves(),0)
})

test('InfoQ reads back a blocked mid-article link once and only fills the missing slots after explicit repair',async t=>{
  const {article,pastes,sample,modes,opened,remote}=mixedInfoq(t,'partial')
  await assert.rejects(socialDraft(article,()=>{}),{message:'重开草稿后已确认尾部配图（2/4），请核对草稿箱'})
  assert.deepEqual(modes,['write','verify'])
  assert.deepEqual(opened,['https://xie.infoq.cn/draftbox',url])
  const saved=[...sample.editor.querySelectorAll('img')]
  assert.deepEqual(saved.map(img=>img.src),['https://example.org/image',remote])
  assert.deepEqual(sample.files.map(([file])=>file),['article-3.png'])
  assert.equal(sample.saves(),0)
  assert.deepEqual(await socialDraft({...article,repair:true,imagesOnly:true,suffix:2},()=>{}),{url})
  assert.deepEqual(modes,['write','verify','repair','verify'])
  assert.deepEqual([...sample.editor.querySelectorAll('img')].slice(2),saved)
  assert.deepEqual(sample.files.map(([file])=>file),['article-3.png','article-1.png'])
  assert.equal(pastes.filter(markup=>!markup.startsWith('<img ')).length,1)
  assert.equal(sample.saves(),1)
})

test('InfoQ explicit repair can insert a blocked link in its original slot without a body paste',async t=>{
  const {article,pastes,sample,db,modes,remote}=mixedInfoq(t,'cors')
  sample.loadDraft()
  db['editor:infoq:mixed']=url
  assert.deepEqual(await socialDraft({...article,repair:true,imagesOnly:true,suffix:0},()=>{}),{url})
  assert.deepEqual(modes,['repair','verify'])
  assert.equal(pastes.length,2)
  assert.ok(pastes.every(markup=>markup.startsWith('<img ')))
  assert.deepEqual([...sample.editor.querySelectorAll('img')].map(img=>img.src),['https://example.org/image',remote,'https://example.org/image',remote])
  assert.equal(sample.saves(),1)
})

test('InfoQ keeps URL-only manuscripts intact and reuses readable links across a blocked batch',async t=>{
  const {article,pastes,reads,remote}=mixedInfoq(t,'batch')
  const links=Array.from({length:3},(_,i)=>({marker:'picture'+i,source:'https://cdn.example.org/'+i+'.png'}))
  const html=links.map(({marker})=>'<p><img src="'+marker+'"></p>').join('')
  await socialDraft({...article,html,images:links},()=>{})
  assert.deepEqual(reads,[])
  const last={marker:'after',source:'https://cdn.example.org/3.png'}
  await socialDraft({...article,taskId:'mixed-2',html:html+article.html+'<img src="after">',images:[...links,...article.images,last]},()=>{})
  for(const {source} of links){
    assert.ok(pastes[0].includes(source))
    assert.ok(!pastes[1].includes(source))
    assert.equal(reads.filter(address=>address===source).length,1)
  }
  assert.ok(!pastes[1].includes(last.source))
  assert.equal(reads.filter(address=>address===last.source).length,1)
  assert.equal(reads.filter(address=>address===remote).length,2)
})

test('InfoQ heading-only repair needs no original images and performs no file reads',async t=>{
  const {article,db,reads,modes}=mixedInfoq(t,'gone')
  db['editor:infoq:mixed']=url
  article.images.forEach(image=>image.source='')
  assert.deepEqual(await socialDraft({...article,repair:true},()=>{}),{url})
  assert.deepEqual(reads,[])
  assert.deepEqual(modes,['repair','verify'])
})

test('InfoQ reuses one transfer and decode for repeated pictures, even if the source expires during recovery',async t=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const source='https://img-blog.csdnimg.cn/diagram.png'
  const article={platform:'infoq',taskId:'repeat',title,
    html:'<h2>开头</h2>'+Array.from({length:4},(_,i)=>'<p><img src="asset"></p><p>图 '+i+'</p>').join('')+'<h5>结束</h5>',
    images:[{marker:'asset',source}]}
  let reads=0
  t.mock.method(globalThis,'fetch',async (address,options)=>{
    assert.equal(options.credentials,'omit')
    assert.equal(address,source)
    if(++reads>1)return new Response(null,{status:403})
    return new Response(Buffer.from(png,'base64'),{headers:{'Content-Type':'image/png'}})
  })
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  t.after(()=>delete globalThis.FileReader)
  const db={},modes=[],payloads=[],tabs=new Map()
  const sample=strippedInfo(t,{count:4})
  const w=sample.editor.ownerDocument.defaultView
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  let decodes=0
  w.Uint8Array.fromBase64=encoded=>{decodes++;return Uint8Array.from(Buffer.from(encoded,'base64'))}
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{if(ms<2000)queueMicrotask(fn)})
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(db),set:async change=>Object.assign(db,change)}},
    tabs:{create:async opts=>{const id=tabs.size+1;tabs.set(id,opts.url);return {id}},
      get:async id=>({url:tabs.get(id)}),remove:async id=>tabs.delete(id)},
    scripting:{executeScript:async({target,func,args})=>{
      if(func===enterInfoq){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func===editRich){
        modes.push(args[1])
        payloads.push(JSON.stringify(args).split(png).length-1)
        if(args[1]==='write'){
          sample.loadDraft()
          const img=w.document.createElement('img')
          img.src='https://example.org/4.png'
          Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
          sample.editor.querySelectorAll('p:empty')[3].append(img)
          return [{result:{error:'InfoQ 第 3/4 张图片未确认上传或位置（仍为临时预览），请核对草稿箱'}}]
        }
      }
      return [{result:await sample.call(func,...args)}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(modes,['write','verify','repair','verify'])
  assert.deepEqual(payloads,[1,0,1,0])
  assert.equal(reads,1)
  assert.equal(decodes,1)
  assert.equal(sample.saves(),1)
  assert.deepEqual(sample.files.map(([name])=>name),['article-3.png','article-2.png','article-1.png'])
  assert.equal(JSON.stringify(db).includes(png),false)
  assert.equal(tabs.size,0)
})

test('InfoQ 9/12 receipt fills just the first three images and never repastes existing content',async t=>{
  const sample=strippedInfo(t,{count:12})
  sample.loadDraft()
  const {editor}=sample
  const heading=editor.querySelector('h2')
  const saved=[...editor.querySelectorAll('p')].filter(p=>!p.textContent).slice(3).map((p,i)=>{
    const img=editor.ownerDocument.createElement('img')
    img.src='https://example.org/image-'+(4+i)
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:840},naturalHeight:{value:400}})
    p.append(img)
    return img
  })
  assert.match((await sample.verify()).error,/已确认尾部配图（9\/12）/)
  assert.equal(sample.files.length,0)
  const result=await sample.repair({suffix:9})
  assert.equal(result.ok,true,result.error)
  assert.deepEqual(sample.files.map(([name])=>name),['article-3.png','article-2.png','article-1.png'])
  assert.deepEqual([...editor.querySelectorAll('img')].slice(3),saved)
  assert.equal(editor.querySelector('h2'),heading)
  assert.equal(sample.saves(),1)
  assert.equal((await sample.verify()).ok,true)
})

test('InfoQ refuses to resume when an existing image cannot decode or changes before the first paste',async t=>{
  for(const scenario of ['broken','changed']){
    const {editor,loadDraft,repair,verify,files,saves}=strippedInfo(t,{count:2})
    loadDraft()
    const w=editor.ownerDocument.defaultView
    const img=w.document.createElement('img')
    img.src='https://example.org/2.png'
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    editor.querySelectorAll('p:empty')[1].append(img)
    img.decode=async()=>{if(scenario==='broken')throw Error('bad image')}
    const tick=w.setTimeout
    w.setTimeout=(fn,ms)=>ms===4000?setImmediate(fn):tick(()=>{
      if(ms===3500)img.src='https://example.org/replacement.png'
      fn()
    },ms)
    w.clearTimeout=handle=>clearImmediate(handle)
    const receipt=await verify()
    if(scenario==='broken')assert.doesNotMatch(receipt.error,/已确认尾部配图/)
    else assert.match(receipt.error,/已确认尾部配图/)
    const result=await repair({suffix:1})
    assert.match(result.error,/原稿已变化|解码|配图已变化/)
    assert.deepEqual([files.length,saves()],[0,0])
  }
})

test('InfoQ rechecks autosave during the pre-paste pause and never replays an already completed repair',async t=>{
  for(const changed of [false,true]){
    const {editor,loadDraft,repair,files,saves}=strippedInfo(t,{count:3})
    loadDraft()
    const w=editor.ownerDocument.defaultView
    const rows=[...editor.querySelectorAll('p:empty')]
    const append=i=>{
      const img=w.document.createElement('img')
      img.src='https://example.org/'+i+'.png'
      Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:840},naturalHeight:{value:400}})
      rows[i].append(img)
    }
    append(2)
    const tick=w.setTimeout
    w.setTimeout=(fn,ms)=>tick(()=>{
      if(ms===3500){
        append(0)
        append(1)
        if(changed)rows[2].firstChild.src='https://example.org/other.png'
      }
      fn()
    },ms)
    const result=await repair({suffix:1})
    if(changed)assert.match(result.error,/配图已变化/)
    else assert.equal(result.ok,true,result.error)
    assert.deepEqual([files.length,saves()],[0,0])
  }
})

test('InfoQ late completion while opening repair only verifies the finished draft, without new file events',async t=>{
  const {editor,loadDraft,repair,files,saves}=strippedInfo(t,{count:3})
  const w=editor.ownerDocument.defaultView
  const tick=w.setTimeout
  w.setTimeout=(fn,ms)=>tick(()=>{
    if(ms===200&&!editor.childNodes.length){
      loadDraft()
      for(const p of editor.querySelectorAll('p:empty')){
        const img=w.document.createElement('img')
        img.src='https://example.org/image.png'
        Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
        p.append(img)
      }
    }
    fn()
  },ms)
  const result=await repair({suffix:2})
  assert.equal(result.ok,true,result.error)
  assert.equal(files.length,0)
  assert.equal(saves(),0)
})

test('InfoQ uses only the missing image bytes even if a marker occurs on both sides of a saved suffix',async t=>{
  const sample=strippedInfo(t,{count:4})
  const {editor,files,loadDraft,saves}=sample
  loadDraft()
  const w=editor.ownerDocument.defaultView
  const html=editor.innerHTML.replaceAll('<p></p>','<p><img src="shared"></p>')
  const partial=sample.call(prepareToutiaoHtml,html,'infoq',3)
  assert.equal(partial.match(/<img\b/g).length,4)
  assert.equal(partial.match(/src="shared"/g).length,1)
  const saved=[...editor.querySelectorAll('p:empty')].slice(1).map((p,i)=>{
    const img=w.document.createElement('img')
    img.src='https://example.org/'+i+'.png'
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:840},naturalHeight:{value:400}})
    p.append(img)
    return img
  })
  assert.match((await sample.call(editRich,'infoq','repair',title,partial,{url,imagesOnly:true,suffix:3})).error,/第 1 张图片缺少原图/)
  assert.equal(files.length,0)
  const origin='https://example.org'
  const job={platform:'infoq',taskId:'partial-images',title,html,imagesOnly:true,repair:true,expectedSuffix:3,
    images:[{marker:'shared',source:'https://example.org/source.png'}]}
  const key=['delivery',origin,job.platform,job.taskId].join(':')
  const db={['editor:infoq:'+job.taskId]:url,[key]:{needsCheck:true,result:{error:'重开草稿后已确认尾部配图（3/4），请核对草稿箱'}}}
  const opened=[],modes=[]
  const reopened=fixture(t,url)
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const reads=[]
  t.mock.method(globalThis,'fetch',async (address,options)=>{
    assert.equal(options.credentials,'omit')
    reads.push(address)
    return new Response(Buffer.from(png,'base64'),{headers:{'Content-Type':'image/png'}})
  })
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  t.after(()=>delete globalThis.FileReader)
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{if(ms<2000)queueMicrotask(fn)})
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(db),set:async change=>Object.assign(db,change)}},
    tabs:{
      create:async opts=>{
        if(opened.length){
          reopened.editor.innerHTML=editor.innerHTML
          for(const img of reopened.editor.querySelectorAll('img'))
            Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:840},naturalHeight:{value:400}})
        }
        return {id:opened.push(opts.url)}
      },
      get:async id=>({url:opened[id-1]}),remove:async()=>{}
    },
    scripting:{executeScript:async({target,func,args})=>{
      if(func===editRich)modes.push([args[1],args[3].match(/data:image/g)?.length||0])
      return [{result:await (target.tabId===1?sample:reopened).call(func,...args)}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  await startDelivery(job,origin,socialDraft,{waitForResult:true})
  const {result}=await deliveryStatus(job,origin)
  assert.equal(result.url,url,result.error)
  assert.deepEqual(opened,[url,url])
  assert.deepEqual(reads,['https://example.org/source.png'])
  assert.deepEqual(modes,[['repair',1],['verify',0]])
  assert.deepEqual(files.map(([file])=>file),['article-1.png'])
  assert.deepEqual([...editor.querySelectorAll('img')].slice(1),saved)
  assert.equal(saves(),1)
})

test('InfoQ only resumes a verified image suffix and preserves all previously saved nodes',async t=>{
  const {editor,loadDraft,repair,verify,files,saves}=strippedInfo(t)
  loadDraft()
  const tail=Array.from(editor.querySelectorAll('p')).slice(-6).filter(p=>!p.textContent).map(p=>{
    const img=editor.ownerDocument.createElement('img')
    img.src='https://example.org/a.png'
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:840},naturalHeight:{value:400}})
    p.append(img)
    return img
  })
  assert.match((await verify()).error,/已确认尾部配图（3\/13）/)
  assert.match((await repair({suffix:2})).error,/原稿已变化/)
  assert.equal(files.length,0)
  const result=await repair({suffix:3})
  assert.equal(result.ok,true,result.error)
  assert.equal(files.length,10)
  assert.equal(saves(),1)
  assert.deepEqual([...editor.querySelectorAll('img')].slice(-3),tail)
})
