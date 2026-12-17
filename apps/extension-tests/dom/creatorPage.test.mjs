import test from 'node:test'
import assert from 'node:assert/strict'
import {runInContext} from 'node:vm'
import {JSDOM} from 'jsdom'
import {webcrypto} from 'node:crypto'
import {creatorPage} from '../../extension/creatorPage.js'
import {checkOscDraft} from '../../extension/oschinaDraft.js'

const x='https://x.com/compose/articles/edit/1234'
const dy='https://creator.douyin.com/creator-micro/content/post/article?creation_id=mock&enter_from=draft'
const title='模拟长文'
test('Douyin ignores markup padding while preserving the 20000-character limit',async t=>{
  const {invoke}=fixture(t,dy)
  const text='🌏'.repeat(20000)
  assert.equal((await invoke('plan',{html:'<p>'+text+'</p>\n'})).error,undefined)
  assert.match((await invoke('plan',{html:'<p>'+text+'字</p>\n'})).error,/超过 20000/)
})
const html='<h1>A</h1><p>abc</p><p><img src="test"></p><h6>B</h6><pre>one\ntwo</pre><p>END</p>'
function fixture(t,url){
  const dom=new JSDOM('<main><textarea placeholder="Add a title"></textarea><div class="public-DraftEditor-content ProseMirror" contenteditable=true></div><button>发布</button></main>',{url,runScripts:'outside-only'})
  const w=dom.window,d=w.document
  t.after(()=>w.close())
  let time=5000,published=false
  w.Date.now=()=>time
  w.setTimeout=(fn,ms)=>{time+=ms;queueMicrotask(fn)}
  w.TextEncoder=TextEncoder
  Object.defineProperty(w,'crypto',{value:webcrypto})
  w.HTMLElement.prototype.getClientRects=function(){return this.isConnected?[{}]:[]}
  Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent}})
  const editor=d.querySelector('[contenteditable]'),input=d.querySelector('textarea')
  if(url!==x)input.placeholder='请输入文章标题'
  d.querySelector('button').onclick=()=>{published=true}
  t.after(()=>assert.equal(published,false))
  const call=(fn,...args)=>runInContext('('+fn.toString()+')',dom.getInternalVMContext())(...args)
  const invoke=(mode,data={})=>call(creatorPage,url===x?'x':'douyin',mode,{title,html,...data})
  function loaded(img){
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:840},naturalHeight:{value:410}})
    img.src='https://pbs.twimg.com/media/test'
  }
  return {call,invoke,w,d,input,editor,loaded}
}
for(const url of [x,dy]){
  test(new URL(url).hostname+' measures all image slots without counting controls or cloning prefixes',async t=>{
    const {invoke,w,editor,input,loaded}=fixture(t,url)
    w.Range.prototype.cloneContents=()=>assert.fail('cloned a document prefix')
    const count=13
    const html='<p>甲 乙</p><p><img src="test"></p>'.repeat(count)
    const plan=await invoke('plan',{html})
    assert.deepEqual([...plan.offsets],Array.from({length:count},(_,i)=>2*(i+1)))
    input.value=title
    editor.innerHTML='<p>甲 乙</p><div contenteditable="false"><span>图片描述</span><img><button>修改</button></div>'.repeat(count)
    editor.querySelectorAll('img').forEach(loaded)
    const receipt={url,html,hash:plan.hash,count}
    assert.equal((await invoke('verify',receipt)).ok,true)
    editor.prepend(editor.querySelector('div'))
    assert.match((await invoke('verify',receipt)).error,/正文或图片位置不符/)
  })
  test(new URL(url).hostname+' readback rejects flattened headings, code whitespace loss and changed links',async t=>{
    const {invoke,input,editor}=fixture(t,url)
    const html='<h2>标题</h2><pre>if a:\n    go()</pre><p><a href="https://example.org/ref">来源</a></p>'
    const plan=await invoke('plan',{html})
    const receipt={html,hash:plan.hash,url,count:0}
    input.value=title
    const intact='<h2 data-block="true"><span>标题</span></h2><p>if a:</p><p>&nbsp;&nbsp;&nbsp;&nbsp;go()</p><p><a href="https://example.org/ref">来源</a></p>'
    editor.innerHTML=intact
    assert.equal((await invoke('verify',receipt)).ok,true)
    const old=plan.hash.split(':')[1]
    assert.equal((await invoke('verify',{...receipt,hash:old})).ok,true)
    assert.equal((await invoke('resume',{...receipt,hash:old})).legacyHash,old)
    for(const broken of [intact.replaceAll('h2','p'),intact.replaceAll('&nbsp;',''),intact.replace(':</p><p>',':'),intact.replace('/ref','/other')]){
      editor.innerHTML=broken
      assert.match((await invoke('verify',receipt)).error,/缩进或链接不符/)
      assert.match((await invoke('resume',receipt)).error,/已停止填写/)
    }
  })
  test(new URL(url).hostname+' verifies heading hierarchy, code and exact picture positions on reopen',async t=>{
    const {invoke,input,editor,loaded}=fixture(t,url)
    const plan=await invoke('plan')
    assert.equal(plan.offsets[0],5)
    input.value=title
    editor.innerHTML='<h1>1 A</h1><p>abc</p><img><h2>1.1.1.1.1.1 B</h2><p>one</p><p>two</p><p>END</p>'
    loaded(editor.querySelector('img'))
    const receipt={hash:plan.hash,url,count:1}
    assert.equal((await invoke('verify',receipt)).ok,true)
    assert.equal((await invoke('resume',receipt)).inserted,1)
    editor.append(editor.querySelector('img'))
    assert.match((await invoke('verify',receipt)).error,/位置不符/)
    assert.match((await invoke('resume',receipt)).error,/已停止填写/)
    assert.match((await invoke('write',receipt)).error,/未覆盖原稿/)
  })
}
test('X uses the article action inside main and never the global short post composer or an upgrade dialog',async t=>{
  const {w,call,d}=fixture(t,'https://x.com/compose/articles')
  let posts=0,articles=0
  d.body.insertAdjacentHTML('afterbegin','<nav><button>Create</button></nav>')
  d.querySelector('nav button').onclick=()=>posts++
  d.querySelector('main').insertAdjacentHTML('beforeend','<button id="article">Write an article</button>')
  d.querySelector('#article').onclick=()=>{articles++;w.history.pushState({},'',x)}
  const result=await call(creatorPage,'x','new',{title})
  assert.equal(result.url,x,result.error)
  assert.equal(posts,0)
  assert.equal(articles,1)
  w.history.pushState({},'','/compose/articles')
  d.body.insertAdjacentHTML('beforeend','<div role="dialog">Upgrade to Premium to write articles</div>')
  assert.match((await call(creatorPage,'x','new',{title})).error,/长文权限/)
  assert.equal(articles,1)
})

test('X resolves duplicate Write controls only on the Articles dashboard and clicks once',async t=>{
  const {w,call,d}=fixture(t,'https://x.com/compose/articles')
  const main=d.querySelector('main')
  main.innerHTML='<h1>Articles</h1><button>Write</button><article><button>Write</button></article><section><button>Write</button></section>'
  const clicks=[]
  for(const [i,el] of [...main.querySelectorAll('button')].entries()){
    el.onclick=()=>{clicks.push(i);w.history.pushState({},'',x)}
  }
  assert.match((await call(creatorPage,'x','new',{title})).error,/未找到长文创建入口/)
  main.insertAdjacentHTML('afterbegin','<button>Show Drafts</button>')
  assert.equal((await call(creatorPage,'x','new',{title})).url,x)
  assert.deepEqual(clicks,[0])
})

test('X only accepts a hydrated matching blank draft, including the Article body control',async t=>{
  const {d,invoke,editor,input}=fixture(t,x)
  editor.className=''
  editor.setAttribute('aria-label','Article body')
  input.removeAttribute('placeholder')
  input.setAttribute('aria-label','Article Title')
  const params={requireBlank:true,url:x}
  d.querySelector('main').insertAdjacentHTML('beforeend','<button>Add a cover</button><a href="'+x+'">Untitled</a>')
  assert.ok((await invoke('plan',params)).hash)
  assert.match((await invoke('plan',{...params,url:x+'1'})).error,/编号不符/)
  editor.innerHTML='<p>existing</p>'
  assert.match((await invoke('plan',params)).error,/未覆盖/)
  editor.innerHTML=''
  input.value='original'
  assert.match((await invoke('plan',params)).error,/未覆盖/)
  input.value=''
  d.querySelector('a').textContent='not empty'
  assert.match((await invoke('plan',params)).error,/未覆盖/)
  d.querySelector('a').textContent='Untitled'
  d.querySelector('a').previousElementSibling.remove()
  assert.match((await invoke('plan',params)).error,/未覆盖/)
})

test('Douyin passes structured HTML once without a competing plain Markdown payload',async t=>{
  const {invoke,w,editor}=fixture(t,dy)
  const html='<h2>代码</h2><pre># 示例\n    work()</pre>'
  const {hash}=await invoke('plan',{html})
  w.DataTransfer=class{setData(type,value){this[type]=value}}
  w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
  let attempts=0
  editor.editor={view:{dom:editor,pasteHTML(markup,event){
    attempts++
    assert.equal(event.clipboardData['text/plain'],undefined)
    editor.innerHTML=markup
  }}}
  editor.onpaste=()=>{attempts++}
  const result=await invoke('write',{hash,html})
  assert.equal(result.ok,true,result.error)
  assert.equal(attempts,1)
  assert.equal((await invoke('verify',{hash,url:dy,count:0})).ok,true)
})

test('Douyin pastes complex lists, code, tables, quote and task boxes as editable paragraphs',async t=>{
  const {invoke,w,editor}=fixture(t,dy)
  const html='<h1>采样</h1><blockquote><p>缺测不等于零</p></blockquote>'+
    '<ol start="3"><li>山路<ul><li>雨天</li><li>晴天</li></ul></li><li>平路</li></ol>'+
    '<ul><li><span class="md-check">☑</span> 完成</li></ul><hr><table><tr><td>北桥</td><td>54</td></tr></table>'+
    '<pre>if x:\n    print(x)</pre><h6>末段</h6>'
  const plan=await invoke('plan',{html})
  w.DataTransfer=class{setData(type,value){this[type]=value}}
  w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
  editor.onpaste=e=>{
    editor.innerHTML=e.clipboardData['text/html']
    for(const el of editor.querySelectorAll('li,blockquote,table,hr,.md-check'))el.remove()
  }
  const write=await invoke('write',{html,hash:plan.hash})
  assert.equal(write.ok,true,write.error)
  assert.deepEqual([...editor.children].map(n=>n.textContent.replaceAll('\u00a0',' ')),
    ['1 采样','缺测不等于零','3. 山路','  • 雨天','  • 晴天','4. 平路','☑ 完成','——','北桥 ｜ 54','if x:','    print(x)','1.1.1.1.1.1 末段'])
  const result=await invoke('verify',{hash:plan.hash,count:0})
  assert.equal(result.ok,true,result.error)
})

test('Douyin preserves zero-based numbering, three list depths, continuation paragraphs and loose task items',async t=>{
  const {invoke,w,editor}=fixture(t,dy)
  const html='<ol start="0"><li>\n<p>起点</p>\n<p>补充</p><ul><li>二级<ol start="7"><li>三级</li></ol></li></ul></li>'+
    '<li>下一站</li></ol><ul><li><p><span class="md-check">☐</span> 待办</p></li></ul>'+
    '<blockquote>甲<strong>乙</strong><blockquote><p>引用</p></blockquote>丙</blockquote>'
  const plan=await invoke('plan',{html})
  w.DataTransfer=class{setData(type,value){this[type]=value}}
  w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
  editor.onpaste=e=>{editor.innerHTML=e.clipboardData['text/html']}
  const write=await invoke('write',{html,hash:plan.hash})
  assert.equal(write.ok,true,write.error)
  assert.deepEqual([...editor.children].map(n=>n.textContent.replaceAll('\u00a0',' ')),
    ['0. 起点','  补充','  • 二级','    7. 三级','1. 下一站','☐ 待办','甲乙','引用','丙'])
  assert.equal(editor.querySelectorAll('em').length,3)
  assert.equal(editor.querySelector('ol,li,ul,p p,blockquote,[data-quote],[data-list-line]'),null)
  assert.equal((await invoke('verify',{hash:plan.hash,count:0})).ok,true)
})

test('Douyin and X decode hidden images without hanging or accepting a changed document',async t=>{
  for(const url of [dy,x]){
    const {invoke,input,w,editor,loaded}=fixture(t,url)
    const html='<p>开头</p><img src="test"><p>末尾</p>'
    const {hash}=await invoke('plan',{html})
    input.value=title
    editor.innerHTML=html
    const img=editor.querySelector('img')
    loaded(img)
    img.decode=()=>new Promise(()=>{})
    const tick=w.setTimeout
    w.setTimeout=(fn,ms)=>ms===4000?setImmediate(fn):tick(fn,ms)
    w.clearTimeout=handle=>clearImmediate(handle)
    let closed=0
    w.createImageBitmap=async()=>({close(){closed++}})
    const verify=()=>invoke('verify',{hash,count:1})
    const result=await verify()
    assert.equal(result.ok,true,result.error)
    assert.equal(closed,1)
    w.createImageBitmap=async()=>({close(){editor.lastChild.textContent='改过的文字'}})
    assert.match((await verify()).error,/正文或图片位置不符/)
  }
})

test('Douyin requires the saved cover control and its own thumbnail, independent of body preview',async t=>{
  const {invoke,d,input,editor,loaded}=fixture(t,dy)
  d.body.insertAdjacentHTML('beforeend','<div><span>点击上传封面图</span><img><span id="change">选择封面</span></div>')
  loaded(d.querySelector('img'))
  const plan=await invoke('plan',{html:'<p>正文</p>',cover:'test'})
  const receipt={coverPlacement:plan.coverPlacement,hash:plan.hash,count:0}
  editor.textContent='正文'
  input.value=title
  assert.match((await invoke('verify',receipt)).error,/封面/)
  d.getElementById('change').textContent='编辑封面'
  assert.equal((await invoke('verify',receipt)).ok,true)
})
test('Douyin differentiates an existing draft banner from a blocking discard dialog',async t=>{
  const {invoke,d,w}=fixture(t,'https://creator.douyin.com/creator-micro/content/upload?default-tab=5')
  d.body.insertAdjacentHTML('beforeend','<section>你还有上次未发布的文章，是否继续编辑？<span>继续编辑</span></section><button id="new">我要发文</button>')
  let resumed=false
  d.querySelector('span').onclick=()=>{resumed=true}
  d.getElementById('new').onclick=()=>w.history.pushState(null,'','/creator-micro/content/post/article?type=new')
  d.querySelector('section').setAttribute('role','dialog')
  assert.match((await invoke('new')).error,/保留原稿/)
  d.querySelector('section').removeAttribute('role')
  assert.equal((await invoke('new')).ok,true)
  assert.equal(resumed,false)
})
test('Douyin never repairs another draft after the editor changes creation ID',async t=>{
  const {invoke}=fixture(t,dy)
  assert.match((await invoke('resume',{url:dy.replace('mock','other')})).error,/编号不符/)
})
test('X reads the independent article image in the current form and requires Saved on a reused tab',async t=>{
  const {invoke,d,input,editor,loaded}=fixture(t,x)
  const html='<p>Saved</p>'
  const {hash}=await invoke('plan',{html})
  input.value=title
  editor.innerHTML=html
  const receipt={url:x,hash,count:0,coverPlacement:'native',requireSaved:true}
  const cover=d.createElement('img')
  cover.alt='Article cover image'
  loaded(cover)
  const status=d.createElement('span')
  const aside=d.createElement('aside')
  aside.append(cover)
  editor.before(aside,status)
  assert.match((await invoke('verify',receipt)).error,/封面尚未载入/)
  editor.before(cover)
  assert.match((await invoke('verify',receipt)).error,/自动保存/)
  status.textContent='Saved'
  assert.equal((await invoke('verify',receipt)).ok,true)
  status.textContent='Saving…'
  assert.match((await invoke('verify',receipt)).error,/自动保存/)
})

test('X accepts only a matching automatic stock link and keeps original link checks',async t=>{
  const {invoke,input,editor}=fixture(t,x)
  const html='<p># $x$ <a href="https://example.org/">说明</a></p>'
  const {hash}=await invoke('plan',{html})
  const data={html,hash,url:x,count:0}
  input.value=title
  const linked=html.replace('$x','<a href="https://x.com/search?q=%24x">$x</a>')
  editor.innerHTML=linked
  assert.equal((await invoke('verify',data)).ok,true)
  assert.equal((await invoke('resume',data)).hasText,true)
  for(const bad of [linked.replace('example.org','example.net'),linked.replace('%24x','%24y'),linked.replace('# ','#  ')]){
    editor.innerHTML=bad
    assert.match((await invoke('verify',data)).error,/缩进或链接不符/)
  }
})

test('X keeps simple lists native and encodes nested list depths before the platform can flatten them',async t=>{
  const {invoke,editor,w}=fixture(t,x)
  const html='<ol><li>甲<ul><li>内层</li></ul></li><li>乙</li></ol><ul><li>独立</li></ul>'
  const {hash}=await invoke('plan',{html})
  w.DataTransfer=class{setData(type,value){this[type]=value}}
  w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
  editor.onpaste=e=>{editor.innerHTML=e.clipboardData['text/html']}
  assert.equal((await invoke('write',{html,hash})).ok,true)
  assert.equal(editor.querySelector('ul li').textContent,'独立')
  assert.deepEqual([...editor.querySelectorAll('p')].map(el=>el.textContent.replaceAll('\u00a0',' ')),['1. 甲','  • 内层','2. 乙'])
  assert.equal((await invoke('verify',{hash,url:x,count:0})).ok,true)
})

test('X crop uses Edit media / Apply; saving the cover never clicks Publish',async t=>{
  const {invoke,w,d,input,loaded}=fixture(t,x)
  input.value=title
  w.DataTransfer=class {items={add:f=>this.files.push(f)};files=[]}
  const picker=d.createElement('input')
  picker.type='file'
  Object.defineProperty(picker,'files',{writable:true})
  const main=d.querySelector('main')
  const control=d.createElement('button')
  control.setAttribute('aria-label','Add photos or video')
  control.onclick=()=>picker.click()
  main.append(control)
  picker.onchange=()=>{
    const modal=d.createElement('div')
    modal.setAttribute('role','dialog')
    modal.innerHTML='<h2 id="modal-header">Edit media</h2><button>Apply</button>'
    d.body.append(modal)
    modal.querySelector('button').onclick=()=>{
      main.insertAdjacentHTML('beforeend','<button>Remove photo</button><img>')
      loaded(main.querySelector('img'))
      modal.remove()
    }
  }
  assert.equal((await invoke('cover',{file:'data:image/png;base64,AAAA'})).ok,true)
})
test('OSChina checks full Markdown content, not just title and draft ID',async t=>{
  const path='/u/42/blog/write/draft/98765'
  const {call,d,input}=fixture(t,'https://my.oschina.net'+path)
  input.value=title
  const text='## 模拟\n正文\n\n![图片](https://example.org/image.jpg)'
  const hash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(text))).toString('hex')
  const area=d.createElement('textarea')
  area.name='content'
  area.value=text
  d.body.append(area)
  assert.equal((await call(checkOscDraft,path,title,hash)).ok,true)
  area.value='## 模拟'
  assert.equal((await call(checkOscDraft,path,title,hash)).mismatch,true)
})
