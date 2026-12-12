import test from 'node:test'
import assert from 'node:assert/strict'
import {uploadCache,pruneUploadCache} from '../extension/uploadCache.js'
import {communityDraft} from '../extension/communityDraft.js'
import {aliyunDraft} from '../extension/aliyunDraft.js'
import {primebotDraft} from '../extension/primebotDraft.js'
import {baijiahaoDraft} from '../extension/baijiahaoDraft.js'
import {toutiaoDraft} from '../extension/toutiaoDraft.js'
import {wechatDraft} from '../extension/wechat.js'

function setup(t){
  const records={}
  globalThis.chrome={storage:{local:{
    getKeys:async()=>Object.keys(records),
    get:async()=>structuredClone(records),
    set:async data=>Object.assign(records,structuredClone(data)),
    remove:async keys=>{for(const key of [keys].flat())delete records[key]}
  }}}
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  return records
}

test('upload cache scopes committed media to the same account, platform, job, role and image bytes',async t=>{
  const db=setup(t)
  const open=(platform='primebot',id='task',owner='alice')=>uploadCache(platform,id,owner)
  let uploads=0
  const upload=async()=>({url:'https://cdn.example/'+(++uploads),width:1024,height:768,temporary:'not-for-storage'})
  const data='data:image/png;base64,AA=='
  const first=await open()
  await first.use(data,upload)
  const next=await open()
  assert.equal((await next.use(data,upload)).url,'https://cdn.example/1')
  assert.equal((await next.use(data,upload,'cover')).url,'https://cdn.example/2')
  await next.use(data+'changed',upload)
  await (await open('aliyun')).use(data,upload)
  await (await open('primebot','other')).use(data,upload)
  await assert.rejects(open('primebot','task','bob'),/账号已切换/)
  assert.equal(uploads,5)
  assert.doesNotMatch(JSON.stringify(db),/alice|data:image|not-for-storage/)
  await next.clear()
  await (await open()).use(data,upload)
  assert.equal(uploads,6)
})

test('expired entries, signed requests and interrupted uploads never count as reusable assets',async t=>{
  const db=setup(t)
  db['delivery:untouched']={result:{url:'https://example.org/1'}}
  const cache=await uploadCache('aliyun','a','user')
  await assert.rejects(cache.use('image',async()=>{throw new Error('中断')}),/中断/)
  await cache.use('image',async()=>({url:'https://cdn.example/file?x-oss-signature=private'}))
  assert.deepEqual(Object.keys(db),['delivery:untouched'])
  await cache.use('image',async()=>({url:'https://cdn.example/file'}))
  t.mock.method(Date,'now',()=>Number.MAX_SAFE_INTEGER)
  await pruneUploadCache()
  assert.deepEqual(Object.keys(db),['delivery:untouched'])
})

for(const [name,deliver] of Object.entries({aliyunDraft,primebotDraft,baijiahaoDraft,toutiaoDraft,wechatDraft})){
  test(name+' resumes only uploaded pictures after a disconnect and preserves the first image',async t=>{
    const storage=setup(t)
    const uploads=[],saves=[]
    const wechat=name==='wechatDraft'
    let url=''
    t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
    globalThis.FileReader=class{
      async readAsDataURL(blob){
        this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
        this.onload()
      }
    }
    chrome.tabs={
      create:async options=>{
        assert.equal(options.active,false)
        url=wechat?'https://mp.weixin.qq.com/cgi-bin/home?token=88':options.url
        return {id:8,url}
      },
      get:async()=>({url,status:'complete'}),
      update:async(id,options)=>{url=options.url},
      remove:async()=>{}
    }
    chrome.scripting={async executeScript({func,args=[]}){
      const frame=result=>[{documentId:'doc',result}]
      const [action,payload]=args
      if(func.name==='prepareToutiaoHtml')return frame(action)
      if(func.name==='verifyInWriter')return frame({verified:true})
      if(func.name==='inspectEditor')return frame(true)
      if(wechat&&!args.length)return frame(url)
      if(wechat&&action===null)return frame('sample-account')
      if(action==='session')return frame({ready:true,account:'sample-account'})
      if(action==='verify')return frame({ready:true,verified:true})
      if(action==='save'||func.name==='saveArticle'){
        saves.push(wechat?action:payload)
        return frame({id:'123',ok:true,code:0,mediaId:'123'})
      }
      if(action==='upload'||action==='image'||func.name==='uploadImage'){
        const data=atob((wechat?action:payload.data).split(',')[1])
        uploads.push(data)
        if(uploads.length===2)return frame({error:'上传中断'})
        const url='https://cdn.example/'+data+'.png'
        return frame({url,image:url,cdnUrl:url,uri:data,width:960,height:540,fileId:'cover-'+data,code:0,status:200})
      }
      throw new Error('unexpected editor operation: '+func.name)
    }}
    function send(prefix){
      const images=['first','last'].map(key=>({source:'data:image/png;base64,'+btoa(key),marker:prefix+key}))
      const article={taskId:'task',images,title:'模拟标题',html:images.map(i=>'<p><img src="'+i.marker+'"></p>').join(''),
        markdown:images.map(i=>'![]('+i.marker+')').join('\n')}
      if(wechat||name==='primebotDraft'||name==='toutiaoDraft')article.cover=images[0].marker
      return deliver(article,()=>{})
    }
    await assert.rejects(send('old'),/上传|微信回执/)
    assert.equal(saves.length,0)
    assert.doesNotMatch(JSON.stringify(storage),/data:image|sample-account/)
    const result=await send('new')
    assert.ok(result.mediaId||result.url)
    assert.equal(result.verificationWarning,undefined)
    assert.deepEqual(uploads,['first','last','last'])
    assert.equal(saves.length,1)
    assert.match(JSON.stringify(saves[0]),/cdn.example\/first.png/)
    if(wechat)assert.equal(saves[0].coverId,'cover-first')
    assert.deepEqual(Object.keys(storage),[])
  })
}

test('Tencent verifies each checkpoint before skipping it, even when image count is unchanged',async t=>{
  const db=setup(t)
  const entry='https://cloud.tencent.com/developer/article/write-new'
  let saved,account='author'
  const attempts=[]
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  chrome.tabs={create:async()=>({id:10}),get:async()=>({url:saved?entry+'?draftId=100':entry}),remove:async()=>{}}
  chrome.scripting={async executeScript({args}){
    const [,mode,,body,file]=args
    if(mode==='ready')return [{result:{ready:true,account}}]
    if(mode==='image'){
      const data=atob(file.split(',')[1])
      attempts.push(data)
      if(attempts.length===3)return [{result:{error:'图片服务中断'}}]
      return [{result:{url:'https://cdn.example/'+data}}]
    }
    if(mode==='write')saved=body
    if(mode==='verify')assert.equal(body,saved)
    return [{result:{ok:true}}]
  }}
  function run(text){
    const images=Array.from(text,(value,i)=>({marker:'asset'+i,source:'data:image/png;base64,'+btoa(value)}))
    return communityDraft({platform:'tencent',taskId:'demo',title:'例子',images,markdown:images.map(i=>i.marker).join(' ')},()=>{})
  }
  await assert.rejects(run('abc'),/3\/3/)
  assert.doesNotMatch(JSON.stringify(db),/data:image|author/)
  account='other'
  await assert.rejects(run('adc'),/账号已切换/)
  account='author'
  await run('adc')
  assert.deepEqual(attempts,['a','b','c','d','c'])
  assert.equal(saved,'https://cdn.example/a https://cdn.example/d https://cdn.example/c')
})

test('51CTO uses confirmed image addresses only when the same author resumes',async t=>{
  setup(t)
  const entry='https://blog.51cto.com/blogger/publish'
  let author='35',attempts=0
  globalThis.FileReader=class{readAsDataURL(){this.result='data:image/png;base64,YQ==';this.onload()}}
  chrome.tabs={create:async()=>({id:1}),get:async()=>({url:entry}),remove:async()=>{}}
  chrome.scripting={async executeScript({func,args}){
    if(func.name==='readCtoBlock')return [{result:null}]
    if(args[0]==='ready')return [{result:{ready:true,account:author}}]
    if(args[0]==='save'){
      assert.equal(args[2],'https://s2.51cto.com/1.png https://s2.51cto.com/3.png')
      return [{result:{url:'https://blog.51cto.com/blogger/draft/7812'}}]
    }
    ++attempts
    return [{result:attempts===2?{error:'上传中断'}:{url:'https://s2.51cto.com/'+attempts+'.png'}}]
  }}
  const images=['picA','picB'].map(marker=>({marker,source:'data:image/png;base64,AA=='}))
  const send=()=>communityDraft({platform:'51cto',taskId:'test',title:'测试',images,markdown:'picA picB'},()=>{})
  await assert.rejects(send(),/2\/2/)
  author='36'
  await assert.rejects(send(),/账号已切换/)
  author='35'
  await send()
  assert.equal(attempts,3)
})
