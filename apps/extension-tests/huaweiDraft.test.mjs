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
