import test from 'node:test'
import assert from 'node:assert/strict'
import {runInContext} from 'node:vm'
import {JSDOM} from 'jsdom'
import {webcrypto} from 'node:crypto'
import {creatorPage} from '../../extension/creatorPage.js'
import {checkOscDraft} from '../../extension/oschinaDraft.js'
import {cyclingBody} from './cyclingBody.mjs'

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
for(const url of [dy,x]){
  const name=url===x?'X':'Douyin'
  const profile=handle=>url===x?
    '<a data-testid="AppTabBar_Profile_Link" href="/'+handle+'">Profile</a>':
    '<a aria-label="个人主页" href="https://www.douyin.com/user/'+handle+'">个人主页</a>'
  function account(t){
    const session=fixture(t,url)
    const header=session.d.createElement('header')
    session.d.body.prepend(header)
    header.innerHTML=profile('only_me')
    return {...session,header}
  }
  test(name+' binds the current visible profile without taking article links or hidden accounts',async t=>{
    const {invoke,d,header}=account(t)
    d.body.insertAdjacentHTML('beforeend','<article><header>'+profile('not_me')+'</header></article>')
    header.insertAdjacentHTML('beforeend','<span hidden>'+profile('archived')+'</span><span style="opacity:0">'+profile('previous')+'</span>')
    const plan=await invoke('plan')
    assert.match(plan.owner,/^[a-f0-9]{64}$/)
    assert.ok(!JSON.stringify(plan).includes('only_me'))
    header.innerHTML=profile('only_me')+profile('also_me')
    assert.match((await invoke('plan')).error,/多个账号|账号不一致/)
    header.remove()
    assert.equal((await invoke('plan')).owner,undefined)
    assert.match((await invoke('write',{owner:plan.owner})).error,/核对原账号/)
  })
  for(const mode of ['write','resume','picture','cover','verify','save'])test(name+' rejects a changed profile at '+mode+' before taking any action',async t=>{
    const {invoke,input,editor,header}=account(t)
    const plan=await invoke('plan')
    header.innerHTML=profile('somebody_else')
    const result=await invoke(mode,{owner:plan.owner,hash:plan.hash,url,file:'data:image/png;base64,AAAA'})
    assert.match(result.error,/账号已切换/)
    assert.equal(input.value,'')
    assert.equal(editor.textContent,'')
    assert.ok(!result.error.includes('somebody_else'))
  })
  test(name+' checks a changed account between the title input and the first paste',async t=>{
    const {invoke,input,editor,header}=account(t)
    const plan=await invoke('plan')
    let pastes=0
    input.oninput=()=>{header.innerHTML=profile('switched')}
    editor.addEventListener('paste',()=>{pastes++})
    const result=await invoke('write',{owner:plan.owner,hash:plan.hash})
    assert.match(result.error,/账号已切换/)
    assert.equal(input.value,title)
    assert.equal(pastes,0)
  })
}
function photoFixture(t,url){
  const base=fixture(t,url)
  const {w,d,loaded}=base
  w.DataTransfer=class {items={add:f=>this.files.push(f)};files=[]}
  w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
  const photo=id=>{
    const node=d.createElement('div')
    node.setAttribute('contenteditable','false')
    node.innerHTML='<span id="dy-editor-image-des-'+id+'">图片描述</span><img alt="图片描述">'
    loaded(node.querySelector('img'))
    node.dataset.id=id
    return node
  }
  const picture={file:'data:image/png;base64,AAAA',url}
  return {...base,photo,picture}
}
for(const url of [dy,x]){
  test(new URL(url).hostname+' preserves nested rows, disclosures and mixed inline pictures through native block inserts',async t=>{
    const {invoke,w,editor,photo,picture}=photoFixture(t,url)
    const html='<p>段首<strong>前<img src="first">后</strong>段尾</p>'+
      '<details><summary>附注</summary>说明<table><tr><td rowspan="2">一</td><td>内表前'+
      '<table><tr><td><p>甲</p></td><td><p>乙</p></td></tr></table>内表后</td></tr>'+
      '<tr><td>图前<img src="second">图后</td></tr></table>末段</details>'
    const plan=await invoke('plan',{html})
    assert.deepEqual([...plan.pictures],['first','second'])
    w.DataTransfer.prototype.setData=function(k,v){this[k]=v}
    editor.addEventListener('paste',event=>{
      event.preventDefault()
      const file=event.clipboardData.files[0]
      if(!file){
        editor.innerHTML=event.clipboardData['text/html']
        for(const el of editor.querySelectorAll('table,details,summary'))el.remove()
        return
      }
      const range=w.getSelection().getRangeAt(0)
      const node=photo(file.name)
      const anchor=range.startContainer
      const block=(anchor.nodeType===1?anchor:anchor.parentElement).closest('p')
      if(!block)range.insertNode(node)
      else if(url===x)block.after(node)
      else block.before(node)
    })
    const write=await invoke('write',{html,hash:plan.hash})
    assert.equal(write.ok,true,write.error)
    assert.deepEqual([...editor.querySelectorAll('strong')].map(n=>n.textContent),['前','后','附注'])
    assert.equal(editor.textContent.replace(/[\s｜]/g,''),'段首前后段尾附注说明一内表前甲乙内表后图前图后末段')
    const lines=[...editor.querySelectorAll('p')].map(p=>p.textContent.trim())
    assert.ok(lines.includes('甲 ｜ 乙'))
    assert.equal(lines.some(line=>/^[\s｜]+$/.test(line)),false)
    for(let i=1;i>=0;i--){
      const result=await invoke('picture',{...picture,index:i,inserted:1-i,offset:plan.offsets[i],offsets:plan.offsets,hash:plan.hash})
      assert.equal(result.ok,true,result.error)
    }
    const receipt={url,html,hash:plan.hash,count:2}
    const verified=await invoke('verify',receipt)
    assert.equal(verified.ok,true,verified.error)
    assert.equal((await invoke('resume',receipt)).inserted,2)
    editor.append(editor.querySelector('[contenteditable=false]'))
    assert.match((await invoke('verify',receipt)).error,/位置不符/)
  })

  test(new URL(url).hostname+' writes and rechecks the cycling sample including all picture positions',async t=>{
    const {invoke,w,editor,photo,picture}=photoFixture(t,url)
    const html=cyclingBody(url===x?'x':'douyin')
    const plan=await invoke('plan',{html})
    assert.equal(plan.pictures?.length,12,plan.error)
    w.DataTransfer.prototype.setData=function(k,v){this[k]=v}
    let writes=0
    editor.addEventListener('paste',event=>{
      event.preventDefault()
      const file=event.clipboardData.files[0]
      if(!file){writes++;editor.innerHTML=event.clipboardData['text/html'];return}
      const range=w.getSelection().getRangeAt(0)
      const node=photo(file.name)
      if(range.startContainer===editor||range.startContainer.nodeType===1)range.insertNode(node)
      else if(url===x)range.startContainer.parentNode.after(node)
      else range.startContainer.parentNode.before(node)
    })
    const write=await invoke('write',{html,hash:plan.hash})
    assert.equal(write.ok,true,write.error)
    for(let i=11;i>=0;i--){
      const result=await invoke('picture',{...picture,index:i,inserted:11-i,offset:plan.offsets[i],offsets:plan.offsets,hash:plan.hash})
      assert.equal(result.ok,true,result.error+' at '+i)
    }
    const verified=await invoke('verify',{url,count:12,hash:plan.hash})
    assert.equal(verified.ok,true,verified.error)
    assert.match(editor.textContent,/LG17H-Z/)
    assert.equal(writes,1)
  })
  test(new URL(url).hostname+' inserts adjacent media before the existing photo at the beginning, middle and end',async t=>{
    const {editor,input,invoke,photo,picture,w}=photoFixture(t,url)
    editor.ownerDocument.body.insertAdjacentHTML('afterbegin',url===x?
      '<header><a data-testid="AppTabBar_Profile_Link" href="/only_me">Profile</a></header>':
      '<header><a aria-label="个人主页" href="https://www.douyin.com/user/only_me">个人主页</a></header>')
    const html='<img src="a"><img src="b"><p>甲</p><img src="c"><img src="d"><p>乙</p><img src="e"><img src="f">'
    const plan=await invoke('plan',{html})
    assert.deepEqual([...plan.offsets],[0,0,1,1,2,2])
    input.value=title
    editor.innerHTML='<p>甲</p><p>乙</p>'
    editor.addEventListener('paste',event=>{
      event.preventDefault()
      const range=w.getSelection().getRangeAt(0)
      const node=photo(event.clipboardData.files[0].name)
      node.querySelector('img').src='https://cdn.example/'+node.dataset.id
      if(range.startContainer===editor)range.insertNode(node)
      else if(url===x)range.startContainer.parentNode.after(node)
      else range.startContainer.parentNode.before(node)
    })
    let recovery
    const resume=()=>invoke('resume',{html,url,hash:plan.hash,owner:plan.owner,recovery})
    for(let i=5;i>=0;i--){
      const result=await invoke('picture',{...picture,index:i,inserted:5-i,offset:plan.offsets[i],offsets:plan.offsets,hash:plan.hash,trackBatch:true})
      assert.equal(result.ok,true,result.error)
      if(i===2)recovery={count:4,order:result.batchOrder}
      if(i===2||i===1){
        const check=await resume()
        assert.equal(check.recovered,true,check.error)
        assert.equal(check.inserted,6-i)
        const [a,b]=[...editor.querySelectorAll('img')].slice(-2)
        const prior=a.src
        a.src=b.src
        b.src=prior
        assert.match((await resume()).error,/配图数量、地址或顺序/)
        b.src=a.src
        a.src=prior+'?renewed=1'
      }
    }
    assert.match((await resume()).error,/配图数量、地址或顺序/)
    assert.deepEqual(Array.from(editor.querySelectorAll('[data-id]'),node=>node.dataset.id),[1,2,3,4,5,6].map(i=>'picture-'+i+'.png'))
    assert.equal((await invoke('verify',{url,count:6,hash:plan.hash})).ok,true)
  })
  test(new URL(url).hostname+' stops before uploading into a modified draft and detects ignored gallery insertion',async t=>{
    const {editor,input,invoke,photo,picture}=photoFixture(t,url)
    const plan=await invoke('plan',{html:'<p>甲</p><img src="a"><img src="b">'})
    input.value=title
    editor.innerHTML='<p>乙</p>'
    editor.append(photo(2))
    let pastes=0
    editor.addEventListener('paste',event=>{event.preventDefault();pastes++;editor.append(photo(1))})
    const args={...picture,index:0,inserted:1,offset:1,offsets:plan.offsets,hash:plan.hash}
    assert.match((await invoke('picture',args)).error,/正文或图片位置已改变/)
    assert.equal(pastes,0)
    editor.querySelector('p').textContent='甲'
    assert.match((await invoke('picture',args)).error,/配图顺序/)
    assert.equal(pastes,1)
  })
}
for(const hidden of [true,false])test('Douyin upload status inside a media block, hidden='+hidden,async t=>{
  const {editor,input,invoke,photo,picture}=photoFixture(t,dy)
  input.value=title
  editor.innerHTML='<p>甲</p>'
  editor.addEventListener('paste',event=>{
    event.preventDefault()
    const block=photo(1)
    const wrapper=block.ownerDocument.createElement('span')
    if(hidden)wrapper.setAttribute('aria-hidden','true')
    wrapper.innerHTML='<span role="status">上传中</span>'
    block.append(wrapper)
    editor.append(block)
  })
  const result=await invoke('picture',{...picture,index:0,inserted:0,offset:1})
  if(hidden)assert.equal(result.ok,true,result.error)
  else assert.match(result.error,/上传仍在处理/)
  assert.equal(editor.querySelectorAll('img').length,1)
})

for(const changed of [false,true])test('Douyin checks the exact remote image after a sleeping tab wakes, replaced='+changed,async t=>{
  const {editor,input,invoke,photo,picture,w}=photoFixture(t,dy)
  input.value=title
  editor.innerHTML='<p>甲</p>'
  let pastes=0
  editor.addEventListener('paste',event=>{
    event.preventDefault()
    pastes++
    editor.append(photo(1))
    const tick=w.setTimeout
    w.setTimeout=fn=>tick(()=>{
      if(changed)editor.querySelector('img').src='https://example.org/replaced'
      fn()
    },60000)
  })
  const result=await invoke('picture',{...picture,index:0,inserted:0,offset:1})
  if(changed)assert.match(result.error,/未上传完成/)
  else assert.equal(result.ok,true,result.error)
  assert.equal(pastes,1)
})
test('Douyin does not send a second drop when paste starts an asynchronous upload',async t=>{
  const {editor,input,invoke,photo,picture}=photoFixture(t,dy)
  input.value=title
  editor.innerHTML='<p>甲</p>'
  editor.addEventListener('paste',()=>queueMicrotask(()=>editor.append(photo(1))))
  const result=await invoke('picture',{...picture,index:0,inserted:0,offset:1})
  assert.equal(result.ok,true,result.error)
  assert.equal(editor.querySelectorAll('img').length,1)
})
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
    const link=url===dy?'来源（https://example.org/ref）':'<a href="https://example.org/ref">来源</a>'
    const intact='<h2 data-block="true"><span>标题</span></h2><p>if a:</p><p>&nbsp;&nbsp;&nbsp;&nbsp;go()</p><p>'+link+'</p>'
    editor.innerHTML=intact
    assert.equal((await invoke('verify',receipt)).ok,true)
    const old=plan.hash.split(':')[1]
    assert.equal((await invoke('verify',{...receipt,hash:old})).ok,true)
    assert.equal((await invoke('resume',{...receipt,hash:old})).legacyHash,old)
    for(const broken of [intact.replaceAll('h2','p'),intact.replaceAll('&nbsp;',''),intact.replace(':</p><p>',':'),intact.replace('/ref','/other')]){
      editor.innerHTML=broken
      assert.match((await invoke('verify',receipt)).error,url===dy&&broken.includes('/other')?/正文或图片位置不符/:/缩进或链接不符/)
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
for(const platform of ['x','douyin']){
  const isX=platform==='x'
  const list=isX?'https://x.com/compose/articles':'https://creator.douyin.com/creator-micro/content/upload'
  const destination=isX?x:dy+'&type=new'
  const guest=isX?'<button data-testid="loginButton">Log in</button>':'<button>登录后使用丰富的作品体裁</button>'
  test(platform+' waits for the startup login card before choosing a writer exactly once',async t=>{
    const {w,d,call}=fixture(t,list)
    d.querySelector('main').innerHTML='<button id="new">'+(isX?'Write an article':'我要发文')+'</button>'
    d.body.insertAdjacentHTML('beforeend','<div id="guest">'+guest+'</div><div hidden>'+guest+'</div><input hidden autocomplete="current-password">')
    const clicks=[]
    d.querySelector('#new').onclick=()=>{
      clicks.push(w.Date.now())
      w.history.pushState({},'',destination)
    }
    const tick=w.setTimeout
    w.setTimeout=(fn,ms)=>tick(()=>{
      if(w.Date.now()>=6250)d.querySelector('#guest')?.remove()
      fn()
    },ms)
    const result=await call(creatorPage,platform,'new',{title})
    assert.equal(result.url,destination,result.error)
    assert.equal(clicks.length,1)
    assert.ok(clicks[0]>=6250)
  })
  test(platform+' separates a persistent guest, an expired session and a challenge before New',async t=>{
    const {w,d,call}=fixture(t,list)
    let actions=0
    d.querySelector('main').innerHTML='<button>'+(isX?'Write an article':'我要发文')+'</button>'
    d.querySelector('main button').onclick=()=>actions++
    const box=d.body.appendChild(d.createElement('div'))
    for(const [message,expected] of [[guest,/^请登录/],
      ['<div role="alert">登录状态已过期，请重新登录</div>',/^请登录/],
      ['<div role="dialog">请完成安全验证</div>',/安全验证/]]){
      box.innerHTML=message
      const start=w.Date.now()
      assert.match((await call(creatorPage,platform,'new',{title})).error,expected)
      assert.ok(w.Date.now()-start<6000)
      assert.equal(actions,0)
    }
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

test('X recognizes localized native article controls and ignores the short post composer',async t=>{
  const {d,input,editor,invoke}=fixture(t,x)
  input.placeholder='新增標題'
  editor.className=''
  editor.setAttribute('contenteditable','plaintext-only')
  editor.dataset.testid='articleBody'
  d.querySelector('main').insertAdjacentHTML('afterbegin','<div data-testid="tweetTextarea_0"><div class="ProseMirror" contenteditable="true">保留</div></div>')
  const plan=await invoke('plan')
  assert.ok(plan.hash,plan.error)
  editor.remove()
  assert.match((await invoke('plan')).error,/未找到正文输入框/)
  input.remove()
  d.querySelector('main').textContent='Upgrade to Premium to write articles'
  assert.match((await invoke('plan')).error,/长文权限/)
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

for(const url of [dy,x])test(new URL(url).hostname+' leaves the subtitle and summary alone and stops when a photo appears on title input',async t=>{
  const {invoke,d,input,editor}=fixture(t,url)
  d.body.insertAdjacentHTML('afterbegin','<textarea placeholder="请输入副标题"></textarea><div class="ProseMirror public-DraftEditor-content" contenteditable="true" aria-label="文章摘要">保留</div>')
  const {hash}=await invoke('plan')
  input.oninput=()=>{editor.innerHTML='<figure data-upload-id="1"></figure>'}
  const result=await invoke('write',{hash})
  assert.match(result.error,/正文已变化/)
  assert.equal(d.querySelector('textarea').value,'')
  assert.equal(d.querySelector('[aria-label="文章摘要"]').textContent,'保留')
  assert.ok(editor.querySelector('figure'))
})

test('Douyin retries only a declined paste in the same blank editor',async t=>{
  for(const change of ['declined','accepted','cancelled','widget','model','view','title']){
    const {invoke,w,input,editor}=fixture(t,dy)
    const {hash}=await invoke('plan')
    w.DataTransfer=class{setData(){}}
    w.ClipboardEvent=w.Event
    let fills=0
    const doc={childCount:1,firstChild:{type:{name:'paragraph'},content:{size:0}}}
    editor.editor={commands:{setContent(markup){fills++;editor.innerHTML=markup}},view:{
      dom:editor,state:{doc},pasteHTML(markup,event){
        if(change==='cancelled')event.preventDefault()
        if(change==='widget')editor.innerHTML='<figure data-upload-id="1"></figure>'
        if(change==='model')doc.firstChild.content.size=1
        if(change==='view')editor.editor.view={dom:editor}
        if(change==='title'){editor.innerHTML=markup;input.value='新稿'}
        return change==='accepted'
      }
    }}
    const result=await invoke('write',{hash})
    assert.equal(fills,Number(change==='declined'),change)
    if(change==='declined')assert.equal(result.ok,true,result.error)
    else assert.ok(result.error,change)
  }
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
  assert.deepEqual([...editor.children].map(n=>n.textContent.replaceAll('\u200b','').replaceAll('\u00a0',' ')),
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
  assert.deepEqual([...editor.children].map(n=>n.textContent.replaceAll('\u200b','').replaceAll('\u00a0',' ')),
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
  d.getElementById('change').innerHTML='<i aria-hidden="true"></i>编辑封面'
  d.querySelector('span').remove()
  assert.equal((await invoke('verify',receipt)).ok,true)
  const img=d.querySelector('img')
  img.getClientRects=()=>[]
  assert.equal((await invoke('verify',receipt)).ok,true)
  const upload=d.createElement('span')
  upload.textContent='点击上传封面图'
  img.parentElement.prepend(upload)
  assert.equal((await invoke('verify',receipt)).ok,true)
  img.parentElement.append('其他预览')
  assert.match((await invoke('verify',receipt)).error,/封面/)
  img.remove()
  assert.match((await invoke('verify',receipt)).error,/封面/)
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
for(const stale of ['hidden title','hidden body','summary','stale source','second title','changed during digest']){
  test('OSChina checks the live Markdown writer despite a '+stale,async t=>{
    const path='/u/42/blog/ai-write/draft/98765'
    const {call,d,w,input}=fixture(t,'https://my.oschina.net'+path)
    const text='## 城市散步\n\n正文\n\n收尾'
    const hash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(text))).toString('hex')
    input.value=title
    const source=d.createElement('textarea')
    source.name='content'
    source.value=text
    d.body.append(source)
    const add=(tag,attrs,value)=>{
      const el=d.createElement(tag)
      Object.assign(el,attrs)
      el.value=value
      d.body.append(el)
      return el
    }
    if(stale.endsWith('title')){
      add('input',{id:'title',hidden:stale==='hidden title'},title)
      input.value='另一篇文章'
    }else if(stale==='stale source'){
      const cm=add('div',{className:'cm-content'})
      cm.cmView={view:{state:{doc:{toString:()=>'另一份内容'}}}}
    }else if(stale==='changed during digest'){
      const change=async(...args)=>{
        const answer=await webcrypto.subtle.digest(...args)
        source.value='载入了另外一篇文章'
        return answer
      }
      Object.defineProperty(w,'crypto',{value:{subtle:{digest:change}}})
    }else{
      add('textarea',stale==='summary'?{placeholder:'请输入文章摘要'}:{hidden:true},text)
      source.value='截断的内容'
    }
    assert.equal((await call(checkOscDraft,path,title,hash)).mismatch,true)
  })
}
test('OSChina reads an offscreen final paragraph from CodeMirror even with unrelated visible inputs',async t=>{
  const path='/u/42/blog/ai-write/draft/98765'
  const {call,d,input}=fixture(t,'https://my.oschina.net'+path)
  const text='## 标题\n\n正文\n\n最后一段'
  const hash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(text))).toString('hex')
  input.value=title
  d.body.insertAdjacentHTML('beforeend','<textarea name="summary">摘要</textarea><div class="CodeMirror"><textarea>局部</textarea></div>')
  d.querySelector('.CodeMirror').CodeMirror={getValue:()=>text}
  assert.equal((await call(checkOscDraft,path,title,hash)).ok,true)
})
test('OSChina uses the full CodeMirror 6 document and never confirms a clipped viewport',async t=>{
  const path='/u/42/blog/ai-write/draft/98765'
  const {call,d,input}=fixture(t,'https://my.oschina.net'+path)
  input.value=title
  const text='文章开头\n\n最后一个代码块'
  d.body.insertAdjacentHTML('beforeend','<div class="cm-content"><div class="cm-line">文章开头</div><div class="cm-gap"></div></div>')
  const el=d.querySelector('.cm-content')
  const verify=async markdown=>call(checkOscDraft,path,title,
    Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(markdown))).toString('hex'))
  el.cmTile={root:{view:{state:{doc:{toString:()=>text}}}}}
  assert.equal((await verify(text)).ok,true)
  assert.equal((await verify('文章开头')).mismatch,true)
  delete el.cmTile
  assert.equal((await verify('文章开头')).mismatch,true)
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
  const truncated=await call(checkOscDraft,path,title,hash)
  assert.equal(truncated.mismatch,true)
  assert.equal(truncated.cold,false)
  area.value=''
  assert.equal((await call(checkOscDraft,path,title,hash)).cold,true)
})

test('X Articles reserves H1 for the title but must preserve both body ranks and code indentation',async t=>{
  const {invoke,input,editor}=fixture(t,x)
  const html='<h1>早班</h1><h2>北桥</h2><pre>if n:\n    count()</pre>'
  const {hash}=await invoke('plan',{html})
  input.value=title
  const check=()=>invoke('verify',{html,url:x,count:0,hash})
  editor.innerHTML='<h2>早班</h2><h3>北桥</h3><p>if n:</p><p>&nbsp;&nbsp;&nbsp;&nbsp;count()</p>'
  assert.equal((await check()).ok,true)
  const correct=editor.innerHTML
  for(const broken of [correct.replaceAll('h3','h2'),correct.replace('&nbsp;',''),correct.replaceAll('h2','p')]){
    editor.innerHTML=broken
    assert.match((await check()).error,/标题层级/)
  }
})

test('X restores native blank code blocks and link positions only when the whole layout matches',async t=>{
  const {invoke,input,editor}=fixture(t,x)
  const html='<h1>甲</h1><h2>乙</h2><pre>def f():\n\n    return 1\n# $x$</pre><p><a href="https://example.org/">原文</a></p>'
  const {hash}=await invoke('plan',{html})
  input.value=title
  const spacer='<div data-block="true"><span><br data-text="true"></span></div>'
  const rendered='<h2>甲</h2><h3>乙</h3><div>def f():</div>'+spacer+'<div>    return 1</div><div># <a href="https://x.com/search?q=%24x">$x</a>$</div><p><a href="https://example.org/">原文</a></p>'
  const data={html,hash,url:x,count:0}
  editor.innerHTML=rendered
  assert.equal((await invoke('verify',data)).ok,true)
  assert.equal((await invoke('resume',data)).hasText,true)
  editor.innerHTML=spacer+rendered.replace(spacer,'<div data-block="true"><span> </span></div>')+spacer
  assert.equal((await invoke('verify',data)).ok,true)
  assert.equal((await invoke('save',data)).ok,true)
  for(const bad of [rendered.replace(spacer,''),rendered.replace('    return','  return'),rendered.replace('example.org','example.net')]){
    editor.innerHTML=bad
    assert.match((await invoke('resume',data)).error,/排版或链接/)
  }
})

test('Douyin confirms only the crop footer next to replace, ignoring unrelated loading thumbnails',async t=>{
  const {invoke,input,w,d,loaded}=fixture(t,dy)
  input.value=title
  w.DataTransfer=class{items={add:f=>this.files.push(f)};files=[]}
  w.createImageBitmap=async()=>({width:960,height:600,close(){}})
  w.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},drawImage(){}})
  w.HTMLCanvasElement.prototype.toBlob=fn=>fn(new w.Blob(['test'],{type:'image/png'}))
  const picker=d.createElement('input')
  picker.type='file'
  Object.defineProperty(picker,'files',{writable:true})
  d.body.insertAdjacentHTML('beforeend','<div><span id="control">点击上传封面图</span><img><span id="state">选择封面</span></div>')
  d.querySelector('#control').onclick=()=>picker.click()
  let applied=0
  picker.onchange=()=>{
    d.body.insertAdjacentHTML('beforeend','<div role="dialog"><h2>编辑封面</h2><img><footer><button>+替换封面</button><button>完成</button></footer></div>')
    d.querySelector('footer button:last-child').onclick=()=>{
      applied++
      loaded(d.querySelector('img'))
      d.getElementById('state').textContent='编辑封面'
      d.querySelector('[role=dialog]').remove()
    }
  }
  const result=await invoke('cover',{file:'data:image/png;base64,AAAA'})
  assert.equal(result.ok,true,result.error)
  assert.equal(applied,1)
})

test('Douyin importer trims spaces and refuses anchor marks, leaving literal URLs, soft breaks and code intact',async t=>{
  const {invoke,w,editor}=fixture(t,dy)
  const html='<blockquote><p>一<br>二</p></blockquote><p>看<a href="https://example.org/ref">表格</a></p><pre>if x:\n    f()</pre>'
  const {hash}=await invoke('plan',{html})
  w.DataTransfer=class{setData(k,v){this[k]=v}}
  w.ClipboardEvent=class extends w.Event{constructor(type,p){super(type,p);this.clipboardData=p.clipboardData}}
  editor.onpaste=e=>{
    editor.innerHTML=e.clipboardData['text/html']
    for(const c of editor.querySelectorAll('code'))c.textContent=c.textContent.trimStart()
    for(const a of editor.querySelectorAll('a'))a.after('该文本类型暂不支持，请替换素材')
  }
  const result=await invoke('write',{html,hash})
  assert.equal(result.ok,true,result.error)
  assert.equal(editor.querySelectorAll('p').length,5)
  assert.match(editor.textContent,/表格（https:\/\/example.org\/ref）/)
  assert.equal((await invoke('verify',{html,hash,count:0})).ok,true)
})

test('Douyin reload pads marked runs repeatedly and serializes blank code lines as empty blocks',async t=>{
  const {input,editor,invoke}=fixture(t,dy)
  const html='<p><strong>甲</strong>乙<em>丙</em>丁</p><pre>if x:\n\n    return 1</pre>'
  const {hash}=await invoke('plan',{html})
  input.value=title
  const body='<p><strong>甲</strong> 乙 <em>丙</em>  丁</p><p>if x:</p><p><br></p><p>    return 1</p>'
  const data={html,hash,count:0,url:dy}
  editor.innerHTML=body
  assert.equal((await invoke('verify',data)).ok,true)
  assert.equal((await invoke('resume',data)).inserted,0)
  for(const edited of [body.replace('    return',' return'),body.replace('<p><br></p>',''),body.replace('if x','if  x'),body.replace('甲','<a href="https://example.org/">甲</a>')]){
    editor.innerHTML=edited
    assert.match((await invoke('resume',data)).error,/原稿排版或链接有变化/)
    assert.match((await invoke('verify',data)).error,/缩进或链接不符/)
  }
})
