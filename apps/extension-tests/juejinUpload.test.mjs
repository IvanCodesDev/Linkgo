import assert from 'node:assert/strict'
import test from 'node:test'
import {distributeJuejin} from '../extension/juejinUpload.js'
import {createInCreator} from '../extension/juejinDraft.js'

function setup(t){
  const writes=[],puts=[],storage={},commits=[],progress=[]
  const batch={writes,puts,commits,storage,progress,grants:0,tokens:0}
  const ok=data=>Response.json({err_no:0,data})
  const timeout=()=>{throw new DOMException('signal timed out','TimeoutError')}
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const u=new URL(url)
    if(u.protocol==='data:')return new Response('image',{headers:{'Content-Type':'image/png'}})
    if(u.pathname.endsWith('/user/get'))return ok({user_id:batch.switchUser&&batch.commits.length?'456':'123'})
    if(u.pathname.endsWith('/gen_token')){
      batch.tokens++
      return ok({token:{AccessKeyId:'test',SecretAccessKey:'test',SessionToken:'test'}})
    }
    if(u.searchParams.get('Action')==='ApplyImageUpload'){
      batch.grants++
      if(batch.failGrant?.(batch.grants))return Response.json({ResponseMetadata:{Error:{Code:'NoGrant'}}})
      return Response.json({Result:{UploadAddress:{
        StoreInfos:[{StoreUri:'tos-cn-i-73owjymdk6/'+batch.grants,Auth:'test'}],
        SessionKey:'test',UploadHosts:['a.bytedtos.com','b.bytedtos.com']
      }}})
    }
    if(init.method==='PUT'){
      puts.push(u.host+u.pathname)
      if(batch.stall?.(batch.grants,puts.length))timeout()
      return new Response()
    }
    if(u.searchParams.get('Action')==='CommitImageUpload'){
      const Uri='tos-cn-i-73owjymdk6/'+batch.grants
      commits.push(Uri)
      return Response.json({Result:{Results:[{Uri,UriStatus:2000}]}})
    }
    if(u.pathname.endsWith('/get_img_url'))return ok({main_url:'https://p0-xt.juejin.cn/'+u.searchParams.get('uri')})
    assert.fail('Unexpected request')
  })
  const pages=[]
  globalThis.chrome={
    storage:{local:{get:async()=>storage,set:async data=>Object.assign(storage,structuredClone(data))}},
    tabs:{
      async create(tab){pages.push(tab);return {id:pages.length}},
      async get(id){return {...pages[id-1],status:'complete'}},
      async query(){return batch.openTabs||[]},
      async remove(){}
    },
    scripting:{async executeScript({func,args,target}){
      if(func===createInCreator){
        writes.push(JSON.parse(args[0]))
        if(batch.rejected)return [{result:{rejected:true,error:'掘金拒绝保存草稿'}}]
        if(batch.dropReply)return new Promise(()=>{})
        return [{result:{id:'123456'}}]
      }
      if(batch.edited?.has(target.tabId))return [{result:batch.edited.get(target.tabId)}]
      return [{result:writes[0].mark_content}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  batch.run=(n,prefix='img',verifyOnly=false)=>{
    const images=Array.from({length:n},(_,i)=>({marker:prefix+i+'x',source:'data:image/png;base64,'+btoa(String(i))}))
    return distributeJuejin({taskId:'test',title:'测试',images,verifyOnly,cover:images[0].marker,
      markdown:images.map(img=>'![]('+img.marker+')').join('\n')},(_,text)=>progress.push(text))
  }
  return batch
}

test('Juejin recovers missing grants and a timed-out storage host without duplicating the article',async t=>{
  const batch=setup(t)
  batch.failGrant=i=>i%3===0
  batch.stall=(_,n)=>n===1
  const url=await batch.run(11)
  assert.equal(url,'https://juejin.cn/editor/drafts/123456')
  assert.deepEqual(batch.puts.slice(0,2),['a.bytedtos.com/tos-cn-i-73owjymdk6/1','b.bytedtos.com/tos-cn-i-73owjymdk6/1'])
  assert.equal(batch.commits.length,11)
  assert.equal(batch.tokens,6)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.writes[0].cover_image,'https://p0-xt.juejin.cn/'+batch.commits[0])
  assert.equal(batch.writes[0].mark_content,batch.commits.map(key=>'![](https://p0-xt.juejin.cn/'+key+')').join('\n'))
  assert.ok(batch.progress.includes('重新申请图片地址 3/11'))
  assert.equal(await batch.run(11,'new'),url)
  assert.equal(batch.writes.length,1)
  assert.equal(batch.puts.length,12)
})

test('Juejin reports the failed stage and resumes by source, not by disposable markers',async t=>{
  const batch=setup(t)
  batch.stall=i=>i===4
  await assert.rejects(batch.run(11),/掘金第 4\/11 张图片：上传图片超时/)
  assert.equal(batch.commits.length,3)
  assert.equal(batch.writes.length,0)
  assert.ok(!JSON.stringify(batch.storage).includes('data:image'))
  await batch.run(11,'replaced')
  assert.equal(batch.commits.length,11)
  assert.equal(batch.writes.length,1)
  assert.ok(!batch.writes[0].mark_content.includes('replaced'))
})

test('Juejin limits renewal attempts and never saves a draft with missing images',async t=>{
  const batch=setup(t)
  batch.failGrant=()=>true
  await assert.rejects(batch.run(1),/未分配图片上传地址（NoGrant）/)
  assert.equal(batch.tokens,3)
  assert.equal(batch.writes.length,0)
})

test('Juejin keeps media after a definite refusal, but never submits after account change',async t=>{
  const batch=setup(t)
  batch.switchUser=true
  await assert.rejects(batch.run(3),/账号已切换/)
  assert.equal(batch.writes.length,0)
  batch.switchUser=false
  batch.rejected=true
  await assert.rejects(batch.run(3,'retry'),/拒绝保存/)
  batch.rejected=false
  assert.equal(await batch.run(3,'last'),'https://juejin.cn/editor/drafts/123456')
  assert.equal(batch.commits.length,3)
  assert.equal(batch.writes.length,2)
})

test('Juejin recovers one exact match after a lost receipt, rejecting same-title older or ambiguous drafts',async t=>{
  const batch=setup(t)
  batch.dropReply=true
  await assert.rejects(batch.run(2),/未确认掘金草稿编号/)
  assert.equal(batch.writes.length,1)
  const body=batch.writes[0].mark_content
  const old=body.replace('/1)','/3)')
  assert.notEqual(old,body)
  batch.openTabs=[{id:71,url:'https://juejin.cn/editor/drafts/112'},{id:72,url:'https://juejin.cn/editor/drafts/113'}]
  batch.edited=new Map([[71,old],[72,body+'正文不同']])
  const verify=()=>batch.run(2,'fresh',true)
  await assert.rejects(verify(),/未确认掘金草稿编号/)
  batch.edited.set(71,body)
  batch.edited.set(72,body)
  await assert.rejects(verify(),/未确认掘金草稿编号/)
  batch.edited.set(71,old)
  assert.equal(await verify(),batch.openTabs[1].url)
  batch.openTabs=[]
  assert.equal(await verify(),'https://juejin.cn/editor/drafts/113')
  assert.equal(batch.writes.length,1)
  assert.equal(batch.puts.length,2)
})

test('Juejin verifies legacy upload checkpoints using the original image digest without re-uploading',async t=>{
  const batch=setup(t)
  const path='tos-cn-i-73owjymdk6/abc'
  const url='https://juejin.cn/editor/drafts/7717873434253230114'
  const actual='测试正文\n![](https://p0-xt.juejin.cn/'+path+'~tplv-test.image?signature=new)'
  batch.storage['juejin-draft:123:test']={uploaded:{hash:path}}
  batch.openTabs=[{id:91,url}]
  batch.edited=new Map([[91,actual]])
  const verify=digest=>distributeJuejin({
    taskId:'test',title:'测试',verifyOnly:true,markdown:'测试正文\n![](newmarker)',
    images:[{marker:'newmarker',source:'',digest}]
  },()=>{})
  await assert.rejects(verify('unknown'),/未确认掘金草稿编号/)
  // Simulate a clean read after reopening the matched editor.
  batch.edited.set(1,actual.replace('signature=new','signature=refreshed'))
  assert.equal(await verify('hash'),url)
  assert.equal(batch.writes.length,0)
  assert.equal(batch.puts.length,0)
})

test('Juejin preserves numeric large IDs and does not repeat a timed-out create',async t=>{
  const batch=setup(t)
  globalThis.location=new URL('https://juejin.cn/creator/content/article/drafts')
  t.after(()=>{delete globalThis.location})
  const save=globalThis.fetch
  globalThis.fetch=async()=>new Response('{"err_no":0,"data":{"id":7717873434252722219}}')
  assert.equal((await createInCreator('{}')).id,'7717873434252722219')
  globalThis.fetch=save
  batch.dropReply=true
  await assert.rejects(batch.run(2),/核对草稿箱/)
  await assert.rejects(batch.run(2),/核对草稿箱/)
  assert.equal(batch.writes.length,1)
})
