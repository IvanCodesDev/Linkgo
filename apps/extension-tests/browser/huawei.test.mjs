import test from 'node:test'
import assert from 'node:assert/strict'
import {origin,entry,article,writer} from './huaweiWriter.mjs'
for(const paste of [false,true])test('Huawei Cloud / CodeMirror 6 uploads via '+(paste?'paste':'native picker'),async t=>{
  const {deliver,pictures,visits,events}=await writer(t,{paste,sized:paste})
  const images=pictures.slice(0,paste?2:9)
  const body=paste?images:images.slice(0,-1)
  const markdown='## 标题\n\n'+body.map(p=>'![配图]('+p.marker+')').join('\n\n')+'\n\n末段'
  const cover=paste?undefined:images.at(-1).marker
  const result=await deliver({...article,images,markdown,cover})
  assert.equal(result.url,origin+entry+'&id=891',JSON.stringify({result,visits,events}))
  assert.deepEqual(visits,[entry,entry+'&id=891'])
  assert.deepEqual(events.filter(e=>'upload' in e).map(e=>e.upload),images.map((_,i)=>i))
  assert.equal(events.filter(e=>'saved' in e).length,1)
  assert.deepEqual(events.at(-1).opened,{
    title:article.title,excerpt:article.excerpt,
    markdown:markdown.replace(/picture-(\d+)/g,origin+'/image-$1.png'),
    cover:paste?'':origin+'/image-8.png'
  })
})

test('Huawei Cloud / CodeMirror 6 does not submit a form changed during preview',async t=>{
  const {deliver,events}=await writer(t,{changeTitle:true})
  const result=await deliver({...article,images:[],markdown:'## 一段文字'})
  assert.equal(events.filter(e=>'saved' in e).length,0,JSON.stringify({events,result}))
  assert.match(result.error,/已变化/)
})

test('Huawei Cloud / CodeMirror 6 waits for a stale preview to be replaced',async t=>{
  const {deliver,events}=await writer(t,{stale:true,renderDelay:1800})
  const markdown='## 新的草稿\n\n这里才是正文'
  const result=await deliver({...article,images:[],markdown})
  assert.equal(result.url,origin+entry+'&id=891',JSON.stringify({result,events}))
  assert.deepEqual(events.filter(e=>e.saved).map(e=>e.saved.markdown),[markdown])
})
