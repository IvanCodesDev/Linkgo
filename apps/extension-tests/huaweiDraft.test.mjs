import assert from 'node:assert/strict'
import test from 'node:test'
import {huaweiDraft,huaweiEditor} from '../extension/huaweiDraft.js'

test('validates title and summary before opening a community tab',async()=>{
  await assert.rejects(huaweiDraft({title:'文'.repeat(61)},()=>{}),/60/)
  await assert.rejects(huaweiDraft({title:'测试',excerpt:'文'.repeat(201)},()=>{}),/200/)
})

test('refuses to fill an existing article',async t=>{
  globalThis.location=new URL('https://huaweicloud.atomgit.com/creator/post?type=article&id=100')
  t.after(()=>delete globalThis.location)
  const result=await huaweiEditor('save',{})
  assert.match(result.error,/已有草稿编号/)
})

function imageForm(t){
  let now=0
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{now+=ms;queueMicrotask(fn)})
  const state={body:'',cover:'',pastes:[],picks:[],removals:0,accept:'.jpg,.png,.gif'}
  const doc={get length(){return state.body.length},toString:()=>state.body}
  const view={state:{doc},dispatch({changes}){state.body=changes.insert},focus(){state.onFocus?.()}}
  const field={cmView:{rootView:{view}},dispatchEvent(event){
    const name=event.clipboardData.files[0].name
    state.pastes.push(name)
    if(state.ignorePaste){state.accept='.png';return}
    event.preventDefault()
    state.body=state.insert??'!['+name+'](https://example.com/'+name+')'
    state.onPaste?.(name)
  }}
  const picker={get accept(){return state.accept},get disabled(){return now<state.disabledUntil},dispatchEvent(){
    assert.equal(this.value,'')
    assert.equal(state.cover,'')
    const name=this.files[0].name
    state.picks.push(name)
    state.cover=state.preview??'https://example.com/'+name
  }}
  const elements={
    '.md-editor .cm-content':field,'input.title-input':{value:''},
    '.editor-card textarea[maxlength="200"]':{value:''},
    '.cover-remove':{click(){state.cover='';state.removals++}}
  }
  globalThis.document={
    querySelector:key=>key==='.cover-preview img'?{src:state.cover,...state.previewState}:elements[key],
    querySelectorAll:key=>key==='.editor-actions button'?[{textContent:'存草稿'}]:key==='.upload-btn input[type=file]'?[picker]:
      [document.querySelector(key)].filter(Boolean)
  }
  globalThis.location=new URL('https://huaweicloud.atomgit.com/creator/post?type=article')
  globalThis.DataTransfer=class{files=[];items={add:file=>this.files.push(file)}}
  globalThis.ClipboardEvent=class extends Event{constructor(type,options){super(type,options);this.clipboardData=options.clipboardData}}
  t.after(()=>{for(const key of ['document','location','DataTransfer','ClipboardEvent'])delete globalThis[key]})
  state.upload=(marker,options={})=>huaweiEditor('image',{marker,data:'data:image/png;base64,AA==',...options})
  return state
}

test('Huawei Cloud can paste a local image when the page cannot read a data URL',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  t.mock.method(globalThis,'fetch',async()=>{throw TypeError('Page cannot fetch inline photos')})
  const result=await s.upload('photo')
  assert.equal(result.image,'https://example.com/photo.png')
  assert.deepEqual(s.pastes,['photo.png'])
  s.accept='.png'
  assert.equal((await s.upload('cover',{cover:true})).image,'https://example.com/cover.png')
  assert.deepEqual(s.picks,['cover.png'])
})

test('Huawei Cloud waits for the actual empty form and refuses content restored during cold start',async t=>{
  const s=imageForm(t)
  const read=document.querySelector
  const next={value:''}
  document.querySelector=key=>key==='input.title-input'&&Date.now()>=480?next:read(key)
  assert.equal((await huaweiEditor('ready')).ready,true)
  assert.ok(Date.now()>=1380)
  const start=Date.now()
  Object.defineProperty(s,'body',{get:()=>Date.now()-start>=300?'恢复的原文':''})
  assert.match((await huaweiEditor('ready')).error,/已有稿件/)
  assert.equal(s.pastes.length+s.picks.length,0)
})

test('Huawei Cloud clears only an exact auto-cover belonging to its single pasted file',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  s.onPaste=name=>{s.cover='https://example.com/'+name}
  assert.equal((await s.upload('own')).image,'https://example.com/own.png')
  assert.equal(s.cover,'')
  assert.equal(s.body,'')
  assert.equal(s.removals,1)
  s.onPaste=()=>{s.cover='https://example.com/other.png'}
  assert.match((await s.upload('second')).error,/封面与本次图片不符/)
  assert.equal(s.cover,'https://example.com/other.png')
  assert.match(s.body,/second.png/)
  s.cover=s.body=''
  s.insert='![](https://example.com/other.png)'
  assert.match((await s.upload('third')).error,/封面与本次图片不符/)
  assert.equal(s.removals,1)
})

test('Huawei Cloud inserts body images through Cherry and keeps the selected cover separate',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  for(const marker of ['one','two']){
    assert.deepEqual(await s.upload(marker),{image:'https://example.com/'+marker+'.png'})
    assert.equal(s.body,'')
  }
  s.accept='.png'
  assert.equal((await s.upload('cover',{cover:true})).image,'https://example.com/cover.png')
  assert.deepEqual(s.pastes,['one.png','two.png'])
  assert.deepEqual(s.picks,['cover.png'])
  assert.equal(s.removals,0)
  assert.equal(s.cover,'https://example.com/cover.png')
})

test('Huawei Cloud uploads nine images without leaving a stuck paste or replacing the final cover',async t=>{
  const s=imageForm(t)
  s.insert='![](blob:local)'
  for(let i=1;i<=9;i++){
    assert.deepEqual(await s.upload('file'+i),{image:'https://example.com/file'+i+'.png'})
    assert.equal(s.cover,'')
    assert.equal(s.body,'')
  }
  assert.equal((await s.upload('file1',{cover:true})).image,s.cover)
  assert.equal(s.cover,'https://example.com/file1.png')
  assert.equal(s.removals,9)
  assert.equal(s.picks.length,10)
  assert.deepEqual(s.pastes,[])
})

test('Huawei Cloud handles sized Cherry images with protocol-relative upload URLs',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  s.insert='![photo.png#800px#450px](//example.com/image.png?key=1&size=2 "图片")'
  assert.deepEqual(await s.upload('photo'),{image:'https://example.com/image.png?key=1&size=2'})
  assert.equal(s.body,'')
})

test('Huawei Cloud accepts one owned Cherry file with alignment hints, escaped path punctuation or a title',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  for(const [markup,expected] of [
    ["![photo.png#800px#auto#center](<//example.com/new.png?q=1&token=2> '说明')",'https://example.com/new.png?q=1&token=2'],
    ['![photo.png#100%#shadow#border](https://example.com/a\\(b\\).png "示例")','https://example.com/a(b).png'],
    ['![photo.png](/uploads/example.png)','https://huaweicloud.atomgit.com/uploads/example.png'],
    ['![图片](https://example.com/p.png (标题))','https://example.com/p.png']
  ]){
    s.insert=markup
    assert.deepEqual(await s.upload('photo'),{image:expected})
    assert.equal(s.body,'')
  }
})

test('Huawei Cloud rechecks restored content after focus before dispatching a file',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  s.onFocus=()=>{s.body='编辑器刚刚恢复了原文'}
  assert.match((await s.upload('do-not-write')).error,/已有内容|已变化/)
  assert.deepEqual(s.pastes,[])
  assert.equal(s.body,'编辑器刚刚恢复了原文')
})

test('Huawei Cloud refuses a broken image preview or the editor page itself as an uploaded file',async t=>{
  const s=imageForm(t)
  for(const [url,state] of [
    ['https://example.com/broken.png',{complete:true,naturalWidth:0,naturalHeight:0}],
    ['https://example.com/placeholder.png',{complete:true,naturalWidth:1,naturalHeight:1}],
    ['https://huaweicloud.atomgit.com/creator/post?type=article',{}]
  ]){
    s.cover=''
    s.preview=url
    s.previewState=state
    assert.match((await s.upload('photo')).error||'',/未返回可用/)
    assert.equal(s.removals,0)
  }
})

test('Huawei Cloud waits for the picker to re-enable and rechecks the document before upload',async t=>{
  const s=imageForm(t)
  s.disabledUntil=Date.now()+800
  assert.deepEqual(await s.upload('one'),{image:'https://example.com/one.png'})
  assert.deepEqual(s.pastes,[])
  s.disabledUntil=Date.now()+700
  const start=Date.now()
  Object.defineProperty(s,'body',{get:()=>Date.now()-start>=300?'恢复的正文':''})
  assert.match((await s.upload('two')).error,/已有内容/)
  assert.deepEqual(s.picks,['one.png'])
  assert.deepEqual(s.pastes,[])
})

test('Huawei Cloud waits for a delayed native control and recognises a wildcard MIME hint',async t=>{
  const s=imageForm(t)
  s.disabledUntil=Date.now()+4800
  s.accept='*/*'
  s.insert='![](blob:preview)'
  assert.deepEqual(await s.upload('photo'),{image:'https://example.com/photo.png'})
  assert.deepEqual(s.pastes,[])
  assert.deepEqual(s.picks,['photo.png'])
})

for(const unsafe of [{title:'确认发布'},{type:'submit',form:{}},{hasAttribute:key=>key==='formaction'}]){
  test('Huawei Cloud rejects a draft button with a conflicting action '+Object.keys(unsafe)[0],async t=>{
    const s=imageForm(t)
    const original=document.querySelectorAll
    document.querySelectorAll=key=>key==='.editor-actions button'?[{textContent:'存草稿',...unsafe}]:original(key)
    assert.match((await s.upload('photo')).error,/用途不明确/)
    assert.deepEqual(s.picks,[])
    assert.deepEqual(s.pastes,[])
  })
}

test('Huawei Cloud resets a temporary picker preview and can select the same image as cover',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  s.ignorePaste=true
  const asset=await s.upload('photo')
  assert.deepEqual(s.pastes,['photo.png'])
  assert.equal(asset.image,'https://example.com/photo.png')
  assert.equal(s.cover,'')
  assert.equal((await s.upload('photo',{cover:true})).image,asset.image)
  assert.deepEqual(s.picks,['photo.png','photo.png'])
  assert.equal(s.removals,1)
  assert.equal(s.cover,asset.image)
})

test('Huawei Cloud rejects local previews and never clears restored content or an existing cover',async t=>{
  const s=imageForm(t)
  s.accept='.jpg'
  for(const value of ['![](blob:local)','用户旧稿\n![](https://example.com/image.png)','![旧稿](https://example.com/old.png)',
    '![new.png#not-metadata](https://example.com/foo.png)','![new.png](https://user:secret@example.com/img.png)',
    '![new.png](//example.com/1.png)![](//example.com/2.png)','![new.png](/creator/post?type=article)',
    '![new.png](https://example.com/img.png) [旧稿](https://example.com/page)',
    '![](https://example.com/a.png)![](https://example.com/b.png)','![linkgoassetother.png](https://example.com/image.png)']){
    s.body=''
    s.insert=value
    assert.match((await s.upload('new')).error,/未将正文图片/)
    assert.equal(s.body,value)
  }
  s.body=''
  s.cover='https://example.com/existing.png'
  assert.match((await s.upload('new')).error,/已有封面/)
  assert.equal(s.removals,0)
  assert.deepEqual(s.picks,[])
  s.cover=''
  s.accept='.png'
  s.preview='blob:local'
  assert.match((await s.upload('new',{cover:true})).error,/未返回可用/)
})

test('saves through the draft button and verifies Markdown, summary and separate cover',async t=>{
  const url=new URL('https://huaweicloud.atomgit.com/creator/post?type=article')
  const field=()=>({value:'',dispatchEvent(){}})
  const title=field(),summary=field()
  const cover='https://example.com/cover.png'
  let value='',id='',draftClicks=0
  const save={textContent:'存草稿',click(){draftClicks++;id='123';url.searchParams.set('id',id)}}
  const publish={textContent:'发布',click(){assert.fail('should only click the draft button')}}
  const doc={get length(){return value.length},toString:()=>value}
  const view={state:{doc},dispatch({changes}){value=changes.insert}}
  const controls=new Map([
    ['input.title-input',title],['.editor-card textarea[maxlength="200"]',summary],
    ['.cover-preview img',{src:cover}],['.cherry-previewer',{get innerHTML(){return value?'<p>预览</p>':''}}],
    ['.md-editor .cm-content',{cmTile:{root:{view}}}]
  ])
  globalThis.location=url
  globalThis.document={querySelectorAll:key=>key==='.editor-actions button'?[publish,save]:[controls.get(key)].filter(Boolean),querySelector:key=>controls.get(key)}
  t.after(()=>{delete globalThis.location;delete globalThis.document})
  const form={title:'测试',excerpt:'摘要',cover,markdown:'## 正文\n\n末段'}
  assert.deepEqual(await huaweiEditor('save',form),{id:'123'})
  assert.deepEqual(await huaweiEditor('verify',{...form,id}),{verified:true})
  summary.value='平台生成的简介'
  assert.deepEqual(await huaweiEditor('verify',{...form,id,excerpt:''}),{verified:true})
  assert.deepEqual(await huaweiEditor('verify',{...form,id}),{verified:true,excerptMismatch:true})
  assert.equal(summary.value,'平台生成的简介')
  setTimeout(()=>{summary.value='摘\n要'},200)
  assert.deepEqual(await huaweiEditor('verify',{...form,id,excerpt:'摘 要'}),{verified:true})
  assert.match((await huaweiEditor('verify',{...form,id:'999'})).error,/编号不匹配/)
  assert.equal(draftClicks,1)
})
