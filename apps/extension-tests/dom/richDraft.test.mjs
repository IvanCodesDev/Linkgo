import test from 'node:test'
import assert from 'node:assert/strict'
import {runInContext} from 'node:vm'
import {JSDOM} from 'jsdom'
import {prepareToutiaoHtml} from '../../extension/toutiaoHeadings.js'
import {editRich,enterInfoq,uploadedPictureCount} from '../../extension/socialDraft.js'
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
  editor.className='public-DraftEditor-content'
  const input=w.document.querySelector('input')
  const verify=(html,url=zhihuUrl)=>call(editRich,'zhihu','verify',title,html,{url})
  return {w,editor,input,call,verify}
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

function strippedInfo(t,{change,skip=false,late=false,complex=false,count=13}={}){
  const {w,editor,call}=fixture(t,url)
  const doc=w.document
  const input=doc.querySelector('input')
  input.value=''
  const code='def f():\n    # Python 注释\n    return 1'
  const html='<h2>开头</h2>'+(complex?'<h3>摘要</h3><h4>示例</h4><h5>程序</h5><pre>'+code+'</pre>':'')+
    Array.from({length:count},(_,i)=>(complex?'<h2>路段 '+i+'</h2>':'')+
    '<p><img src="data:image/png;base64,QQ=="></p><p>图 '+i+'</p>').join('')+'<h5>结束</h5>'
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
    Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:950},naturalHeight:{value:430}})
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
    add(range.startContainer)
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
  return {files,editor,loadDraft,repair,verify,run:()=>call(editRich,'infoq','write',title,html,{url}),saves:()=>saves}
}

test('InfoQ waits for image 4/12 to become remote after 42 seconds without duplicate pastes',async t=>{
  const sample=strippedInfo(t,{change:'slow-preview',count:12})
  const result=await sample.run()
  assert.equal(result.ok,true,result.error)
  assert.deepEqual(sample.files.map(([name])=>name),Array.from({length:12},(_,i)=>'article-'+(12-i)+'.png'))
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
    assert.equal(call(uploadedPictureCount,page===url?page+'/other':page.replace('target=article','target=video'),page===url),0)
    editor.after(editor.cloneNode(true))
    assert.equal(count(),0)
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

test('InfoQ refuses a draft changed during image decoding',async t=>{
  const {editor,call}=fixture(t,url)
  editor.innerHTML='<p>示例</p><img src="https://example.com/p.png">'
  const image=editor.querySelector('img')
  Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:50},naturalHeight:{value:50}})
  image.decode=async()=>{editor.querySelector('p').textContent='其他内容'}
  assert.match((await call(editRich,'infoq','verify',title,editor.innerHTML,{url})).error,/正文/)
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
  return {stats,seen,urls,editor,nodes,save:inserted=>call(saveLongArticle,title,source,true,inserted)}
}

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
  w.fetch=async u=>{
    if(u!==src)return Response.json({data:{userId:'author'}})
    decodedFiles++
    return new Response(new Blob(['A'],{type:'image/png'}))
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
