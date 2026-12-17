import test from 'node:test'
import assert from 'node:assert/strict'
import {uploadCache,pruneUploadCache,verifyDraftAccount,imageDigest} from '../extension/uploadCache.js'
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
  assert.deepEqual(db['linkgo:uploads:v1:aliyun:a'].entries,{})
  assert.doesNotMatch(JSON.stringify(db),/signature|private|user/)
  await assert.rejects(uploadCache('aliyun','a','other'),/账号已切换/)
  await assert.rejects(uploadCache('aliyun','a',null),/账号已切换/)
  await cache.use('image',async()=>({url:'https://cdn.example/file'}))
  t.mock.method(Date,'now',()=>Number.MAX_SAFE_INTEGER)
  await pruneUploadCache()
  assert.deepEqual(Object.keys(db),['delivery:untouched','linkgo:owner:v1:aliyun:a'])
  await assert.rejects(uploadCache('aliyun','a','other'),/账号已切换/)
  await assert.rejects(uploadCache('aliyun','a',null),/账号已切换/)
})

test('upgrade preserves the owner of an interrupted upload when old image URLs expire',async t=>{
  const db=setup(t)
  const hash=await imageDigest('wechat:original')
  const record={owner:hash,startedAt:Date.now()-3600000,entries:{first:{url:'https://old.example/image'}}}
  db['linkgo:uploads:v1:wechat:first']=record
  db['linkgo:uploads:v1:wechat:second']=record
  db['linkgo:owner:v1:wechat:second']=await imageDigest('wechat:newer')
  const [cleanup,other]=await Promise.allSettled([pruneUploadCache(),uploadCache('wechat','first','other')])
  assert.equal(cleanup.status,'fulfilled')
  assert.match(other.reason.message,/账号已切换/)
  assert.deepEqual(Object.keys(db).sort(),['linkgo:owner:v1:wechat:first','linkgo:owner:v1:wechat:second'])
  assert.equal(db['linkgo:owner:v1:wechat:first'],hash)
  await assert.rejects(uploadCache('wechat','second','original'),/账号已切换/)
  const fresh=await uploadCache('wechat','first','original')
  assert.equal((await fresh.use('first',async()=>({url:'https://new.example/image'}))).url,'https://new.example/image')
})

test('read-only checks neither create bindings nor let a different account reuse the task',async t=>{
  const db=setup(t)
  const verify=read=>verifyDraftAccount('toutiao','read',read)
  await verify(()=>assert.fail('legacy draft should not probe the current account'))
  await uploadCache('toutiao','read','first',true)
  assert.deepEqual(db,{})
  const cache=await uploadCache('toutiao','read','second')
  await cache.clear()
  await verify(async()=>'second')
  await assert.rejects(verify(async()=>'first'),/账号已切换/)
  await assert.rejects(verify(async()=>null),/账号已切换/)
  await assert.rejects(uploadCache('toutiao','read','first',true),/账号已切换/)
  assert.deepEqual(db,{'linkgo:owner:v1:toutiao:read':await imageDigest('toutiao:second')})
})

test('a second tab cannot race a pending first account binding or block unrelated tasks',async t=>{
  const db=setup(t)
  const local=chrome.storage.local
  const {promise:started,resolve:notify}=Promise.withResolvers()
  const {promise:paused,resolve:resume}=Promise.withResolvers()
  const write=local.set
  const key='linkgo:owner:v1:primebot:shared'
  local.set=async data=>{
    if(data[key]){notify();await paused}
    return write(data)
  }
  const first=uploadCache('primebot','shared','one')
  await started
  const competing=assert.rejects(uploadCache('primebot','shared','two'),/账号已切换/)
  const checking=assert.rejects(verifyDraftAccount('primebot','shared',async()=>'two'),/账号已切换/)
  await uploadCache('primebot','other','two')
  resume()
  await Promise.all([first,competing,checking])
  assert.equal(db[key],await imageDigest('primebot:one'))
  assert.equal(db['linkgo:owner:v1:primebot:other'],await imageDigest('primebot:two'))
  await uploadCache('primebot','shared','one')
})

test('readback protects legacy owners before expiry and recovers from failed storage writes',async t=>{
  const db=setup(t)
  const key='linkgo:uploads:v1:toutiao:existing'
  db[key]={owner:await imageDigest('toutiao:original'),startedAt:Date.now(),entries:{}}
  await assert.rejects(verifyDraftAccount('toutiao','existing',async()=>'other'),/账号已切换/)
  await verifyDraftAccount('toutiao','existing',async()=>'original')
  assert.deepEqual(Object.keys(db),[key])
  const local=chrome.storage.local
  const write=local.set
  local.set=async()=>{throw new Error('storage error')}
  await assert.rejects(uploadCache('toutiao','new','one'),/storage error/)
  local.set=write
  await uploadCache('toutiao','new','two')
  assert.equal(db['linkgo:owner:v1:toutiao:new'],await imageDigest('toutiao:two'))
})

for(const [name,deliver] of Object.entries({aliyunDraft,primebotDraft,baijiahaoDraft,toutiaoDraft,wechatDraft})){
  test(name+' resumes only uploaded pictures after a disconnect and preserves the first image',async t=>{
    const storage=setup(t)
    const uploads=[],saves=[],checkpoints=[]
    const wechat=name==='wechatDraft'
    let url='',switchAfterRead=false,account='sample-account'
    const readAccount=()=>{
      const value=account
      if(switchAfterRead)account='other'
      return value
    }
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
      if(wechat&&action===null)return frame(readAccount())
      if(action==='session')return frame({ready:true,account:readAccount()})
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
      const track=name==='primebotDraft'||name==='toutiaoDraft'
      return deliver(article,()=>{},track?async(id,coverUri)=>{checkpoints.push([id,coverUri,saves.length])}:undefined)
    }
    await assert.rejects(send('old'),/上传|微信回执/)
    assert.equal(saves.length,0)
    assert.doesNotMatch(JSON.stringify(storage),/data:image|sample-account/)
    const result=await send('new')
    assert.ok(result.mediaId||result.url)
    assert.equal(result.verificationWarning,undefined)
    assert.deepEqual(uploads,['first','last','last'])
    assert.equal(saves.length,1)
    if(name==='primebotDraft'||name==='toutiaoDraft')assert.deepEqual(checkpoints,[['123',name==='toutiaoDraft'?'first':undefined,1]])
    assert.match(JSON.stringify(saves[0]),/cdn.example\/first.png/)
    if(wechat)assert.equal(saves[0].coverId,'cover-first')
    const platform=name.replace('Draft','')
    assert.deepEqual(storage,{['linkgo:owner:v1:'+platform+':task']:await imageDigest(platform+':sample-account')})
    account='different'
    await assert.rejects(send('again'),/账号已切换/)
    assert.equal(uploads.length,3)
    account='sample-account'
    switchAfterRead=true
    const text=()=>deliver({taskId:'text-only',title:'模拟标题',html:'<p>测试</p>',markdown:'测试',images:[]},()=>{})
    await assert.rejects(text(),/账号已切换/)
    await assert.rejects(text(),/账号已切换/)
    assert.equal(saves.length,1)
  })
}

test('Tencent verifies each checkpoint before skipping it, even when image count is unchanged',async t=>{
  const db=setup(t)
  const entry='https://cloud.tencent.com/developer/article/write-new'
  let saved,account='author',swap=false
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
    if(mode==='ready'||mode==='probe')return [{result:{ready:true,account}}]
    if(mode==='image'){
      const data=atob(file.split(',')[1])
      attempts.push(data)
      if(attempts.length===3)return [{result:{error:'图片服务中断'}}]
      if(swap&&data==='c')account='other'
      return [{result:{url:'https://cdn.example/'+data}}]
    }
    if(mode==='write')saved=body
    if(mode==='verify'){
      assert.equal(body,saved)
      return [{result:{verified:true,account}}]
    }
    return [{result:{ok:true}}]
  }}
  function run(text){
    const images=Array.from(text,(value,i)=>({marker:'asset'+i,source:'data:image/png;base64,'+btoa(value)}))
    return communityDraft({platform:'tencent',taskId:'demo',title:'例子',images,markdown:images.map(i=>i.marker).join(' ')},()=>{})
  }
  db['community:tencent:demo']={startedAt:Date.now(),pendingUrls:['https://cdn.example/unknown'],
    digests:[await imageDigest('data:image/png;base64,'+btoa('a'))]}
  await assert.rejects(run('abc'),/3\/3/)
  assert.doesNotMatch(JSON.stringify(db),/data:image|author/)
  account='other'
  await assert.rejects(run('adc'),/账号已切换/)
  await assert.rejects(communityDraft({platform:'tencent',taskId:'demo',title:'例子',images:[],markdown:'正文',verifyOnly:true},()=>{}),/账号已切换/)
  account='author'
  swap=true
  await assert.rejects(run('adc'),/账号已切换/)
  assert.equal(saved,undefined)
  account='author'
  await run('adc')
  assert.deepEqual(attempts,['a','b','c','d','c'])
  assert.equal(saved,'https://cdn.example/a https://cdn.example/d https://cdn.example/c')
  assert.equal(db['community:tencent:demo'].owner,await imageDigest('tencent:author'))
  account='other'
  await assert.rejects(run('adc'),/账号已切换/)
  assert.equal(attempts.length,5)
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
