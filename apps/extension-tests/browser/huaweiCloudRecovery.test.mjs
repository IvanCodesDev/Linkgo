import test from 'node:test'
import assert from 'node:assert/strict'
import {origin,entry,article,writer} from './huaweiWriter.mjs'

const posts=events=>events.filter(e=>e.saved).map(e=>e.saved)
const ids=events=>events.filter(e=>'upload' in e).map(e=>e.upload)
const draft=(client,count=2)=>{
  const images=client.pictures.slice(0,count)
  const markdown='## 多图稿\n\n'+images.map((p,i)=>'第 '+(i+1)+' 段\n\n![配图]('+p.marker+')').join('\n\n')+'\n\n末段'
  return {...article,images,markdown}
}

for(const mode of ['late picker','remount before upload'])
test('Huawei Cloud / '+mode+' waits for the real upload control before nine photos',async t=>{
  const client=await writer(t,{mode})
  const {events,deliver}=client
  const request=draft(client,9)
  const result=await deliver({...request,cover:request.images.at(-1).marker})
  assert.equal(result.url,origin+entry+'&id=891',JSON.stringify({result,events}))
  assert.ok(events.some(e=>e.available))
  if(mode==='remount before upload')assert.ok(events.some(e=>e.remount))
  assert.ok(!events.some(e=>e.stuck||e.method==='paste'))
  assert.deepEqual(ids(events),request.images.map((_,index)=>index))
  assert.deepEqual(posts(events),[{
    title:article.title,excerpt:article.excerpt,
    markdown:request.markdown.replace(/picture-(\d+)/g,origin+'/image-$1.png'),
    cover:origin+'/image-8.png'
  }])
})

test('Huawei Cloud / auto-cover on the first of ten pasted photos is cleared without another upload',async t=>{
  const client=await writer(t,{mode:'mirror',paste:true})
  const {events,deliver}=client
  const request=draft(client,10)
  const result=await deliver(request,110000)
  assert.equal(result.url,origin+entry+'&id=891',JSON.stringify({result,events}))
  assert.deepEqual(ids(events),request.images.map((_,i)=>i))
  assert.deepEqual(posts(events),[{title:article.title,excerpt:article.excerpt,
    markdown:request.markdown.replace(/picture-(\d+)/g,origin+'/image-$1.png'),cover:''}])
})

for(const [mode,uploads] of [
  ['duplicate picker',[]],['duplicate form',[]],['different owner',[0]],['locked',[0,1]],['remount after upload',[0]],
  ['duplicate image',[0,1]],['expired',[0]],['duplicate remove',[0]],
  ['paused preview',[0]],['frozen preview',[]],['unrelated cover',[0]]
])test('Huawei Cloud / stop before save on '+mode,async t=>{
  const client=await writer(t,{mode,paste:['frozen preview','unrelated cover'].includes(mode)})
  const {events,deliver}=client
  const result=await deliver(draft(client))
  assert.deepEqual(posts(events),[],JSON.stringify({result,events}))
  assert.ok(result.error&&!result.url,JSON.stringify(result))
  assert.deepEqual(ids(events),uploads)
  assert.ok(!events.some(e=>e.unexpected))
})

for(const mode of ['navigate','duplicate id','changed after mount'])test('Huawei Cloud / receipt on '+mode,async t=>{
  const client=await writer(t,{mode})
  const {events,deliver}=client
  const result=await deliver(draft(client,1))
  assert.equal(posts(events).length,1,JSON.stringify({result,events}))
  assert.deepEqual(ids(events),[0])
  if(mode==='navigate')assert.equal(result.url,origin+entry+'&id=891',JSON.stringify({result,events}))
  else assert.ok(result.error&&!result.url,JSON.stringify({result,events}))
})
