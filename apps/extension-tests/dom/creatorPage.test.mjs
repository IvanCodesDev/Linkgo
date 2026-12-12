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
