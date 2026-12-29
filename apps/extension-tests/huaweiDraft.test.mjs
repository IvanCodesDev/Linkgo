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
  const state={body:'',cover:'',pastes:[],picks:[],removals:0}
  const doc={get length(){return state.body.length},toString:()=>state.body}
  const view={state:{doc},dispatch({changes}){state.body=changes.insert}}
  const field={cmView:{rootView:{view}},dispatchEvent(event){
    const name=event.clipboardData.files[0].name
    state.pastes.push(name)
    if(state.ignorePaste)return
    event.preventDefault()
    state.body=state.insert??'!['+name+'](https://example.com/'+name+')'
  }}
  const picker={accept:'.jpg,.png,.gif',dispatchEvent(){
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
    querySelector:key=>key==='.cover-preview img'?{src:state.cover}:elements[key],
    querySelectorAll:key=>key==='.editor-actions button'?[{textContent:'存草稿'}]:key==='.upload-btn input[type=file]'?[picker]:[]
  }
  globalThis.location=new URL('https://huaweicloud.atomgit.com/creator/post?type=article')
  globalThis.DataTransfer=class{files=[];items={add:file=>this.files.push(file)}}
  globalThis.ClipboardEvent=class extends Event{constructor(type,options){super(type,options);this.clipboardData=options.clipboardData}}
  t.after(()=>{for(const key of ['document','location','DataTransfer','ClipboardEvent'])delete globalThis[key]})
  state.upload=(marker,options={})=>huaweiEditor('image',{marker,data:'data:image/png;base64,AA==',...options})
  return state
}

test('Huawei Cloud inserts body images through Cherry and keeps the selected cover separate',async t=>{
  const s=imageForm(t)
  for(const marker of ['one','two']){
    assert.deepEqual(await s.upload(marker),{image:'https://example.com/'+marker+'.png'})
    assert.equal(s.body,'')
  }
  assert.equal((await s.upload('cover',{cover:true})).image,'https://example.com/cover.png')
  assert.deepEqual(s.pastes,['one.png','two.png'])
  assert.deepEqual(s.picks,['cover.png'])
  assert.equal(s.removals,0)
  assert.equal(s.cover,'https://example.com/cover.png')
})

test('Huawei Cloud resets a temporary picker preview and can select the same image as cover',async t=>{
  const s=imageForm(t)
  s.ignorePaste=true
  const asset=await s.upload('photo')
  assert.equal(asset.usePicker,true)
  assert.equal(s.cover,'')
  assert.equal((await s.upload('photo',{cover:true})).image,asset.image)
  assert.deepEqual(s.picks,['photo.png','photo.png'])
  assert.equal(s.removals,1)
  assert.equal(s.cover,asset.image)
})

test('Huawei Cloud rejects local previews and never clears restored content or an existing cover',async t=>{
  const s=imageForm(t)
  for(const value of ['![](blob:local)','用户旧稿\n![](https://example.com/image.png)','![旧稿](https://example.com/old.png)',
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
    ['.cover-preview img',{src:cover}],['.cherry-previewer',{innerHTML:'<p>预览</p>'}],
    ['.md-editor .cm-content',{cmTile:{root:{view}}}]
  ])
  globalThis.location=url
  globalThis.document={querySelectorAll:()=>[publish,save],querySelector:key=>controls.get(key)}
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
