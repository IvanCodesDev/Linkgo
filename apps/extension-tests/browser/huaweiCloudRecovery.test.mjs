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

test('Huawei Cloud / check image bindings before upload and preserve ordinary links on the corrected attempt',async t=>{
  const client=await writer(t)
  const {events,deliver}=client
  const [a,b,c]=client.pictures.slice(0,3).map((file,i)=>({...file,marker:'linkgoasset'+String(i).repeat(32)}))
  const intro='正文中的 '+a.marker+' 与[参考链接]('+b.marker+')'
  const body=[a,b,a]
  const html=order=>'<p>'+intro+'</p>'+order.map(({marker})=>'<img src="'+marker+'">').join('')
  const markdown=intro+'\n\n'+body.map(({marker})=>'![图]('+marker+')').join('\n\n')
  const job={...article,taskId:'huawei-slots',images:[c,a,b],cover:c.marker,markdown,html:html(body)}
  const before=client.visits.slice()
  const missing=await deliver({...job,attempt:'missing',images:[c,a]})
  assert.match(missing.error||'',/第 2 张图片/)
  const reordered=await deliver({...job,attempt:'reorder',html:html([a,a,b])})
  assert.match(reordered.error||'',/数量或顺序/)
  assert.deepEqual(client.visits,before)
  assert.deepEqual(events,[])
  const result=await deliver({...job,attempt:'fixed'})
  client.assertHealthy()
  assert.equal(result.url,origin+entry+'&id=891',JSON.stringify({result,events}))
  assert.deepEqual(ids(events),[0,1,2])
  assert.deepEqual(posts(events),[{title:article.title,excerpt:article.excerpt,cover:origin+'/image-2.png',
    markdown:intro+'\n\n'+[0,1,0].map(i=>'![图]('+origin+'/image-'+i+'.png)').join('\n\n')}])
})

for(const mode of ['resume','temporary','collision','switch']){
  test('Huawei Cloud / resume body after restart and always use native cover / '+mode,async t=>{
    const client=await writer(t,{mode:'interrupted',[mode]:true})
    const {events,deliver}=client
    const request=draft(client,4)
    const send=attempt=>{
      const images=request.images.map((img,i)=>({...img,marker:attempt+'-'+i}))
      const cover=attempt+'-cover'
      images.push({...images[0],marker:cover})
      return deliver({...request,markdown:request.markdown.replaceAll('picture-',attempt+'-'),images,cover,
        taskId:'huawei-recovery',attempt})
    }
    const first=await send('first')
    assert.match(first.error||'',mode==='collision'?/地址重复/:/上传失败/,JSON.stringify({first,events}))
    assert.deepEqual(ids(events),[0,1,2])
    assert.deepEqual(posts(events),[])
    await client.restart()
    if(mode==='switch'){
      const changed=await send('other')
      assert.match(changed.error||'',/账号/,JSON.stringify(changed))
      assert.deepEqual(ids(events),[0,1,2])
      assert.deepEqual(posts(events),[])
    }
    const result=await send('retry')
    client.assertHealthy()
    assert.equal(result.url,origin+entry+'&id=891',JSON.stringify({result,events}))
    assert.deepEqual(ids(events),[0,1,2,...(mode==='collision'?[0,1]:mode==='temporary'?[0]:[]),2,3,0])
    assert.deepEqual(posts(events),[{title:article.title,excerpt:article.excerpt,
      markdown:request.markdown.replace(/picture-(\d+)/g,origin+'/image-$1.png'),cover:origin+'/image-0.png'}])
  })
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
