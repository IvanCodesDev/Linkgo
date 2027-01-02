import test from 'node:test'
import assert from 'node:assert/strict'
import {articleImageBatch,mediaLinkReady,uploadCache,pruneUploadCache,verifyDraftAccount,bindDraftAccount,imageDigest} from '../extension/uploadCache.js'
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

test('uploaded object ownership is scoped to one article and known object CDN paths',()=>{
  for(const cdn of ['https://mmbiz.qpic.cn/mmbiz_png/id/0','https://i-blog.csdnimg.cn/direct/test.png']){
    const batch=articleImageBatch('图片',4)
    const first={url:cdn+'?expires=9000000000000'}
    batch.record('same',first,1)
    assert.equal(batch.get('same'),first)
    batch.record('same',{url:cdn+'?visit=2'},2)
    assert.throws(()=>batch.record('different',{url:cdn+'?visit=3'},3),/第 3\/4 张图片与第 1 张地址重复/)
    assert.equal(batch.get('different'),undefined)
    assert.doesNotThrow(()=>articleImageBatch('图片',1).record('different',first,1))
  }
  const group=articleImageBatch('图片',2)
  for(const url of ['https://user@i-blog.csdnimg.cn/image','https://mmbiz.qpic.cn/photo?expires=5','data:test','https://example.org/'])
    assert.throws(()=>group.record('image',{url},1),/地址无效/)
  group.record('a',{url:'https://cdn.example/image?file=1'},1)
  group.record('b',{url:'https://cdn.example/image?file=2'},2)
  assert.throws(()=>group.record('b',{url:'https://cdn.example/image?file=1&signature=new'},2),/地址重复/)
  assert.throws(()=>group.record('a',{url:'https://cdn.example/image?X-Amz-Signature=other&file=2'},1),/地址重复/)
})

test('changing only CDN delivery parameters cannot assign one uploaded object to two different images',()=>{
  for(const [first,second] of [
    ['X-Expires=9000000000&X-Sign=first','x-expires=9100000000&x-sign=second'],
    ['x-orig-expires=9000000000&x-orig-sign=first','x-orig-expires=9100000000&x-orig-authkey=second'],
    ['q-sign-time=1%3B9000000000&q-signature=first','q-key-time=1%3B9100000000&q-signature=second'],
  ]){
    const group=articleImageBatch('测试',3)
    const url='https://cdn.example/preview?file=1&'+first
    group.record('a',{url},1)
    group.record('b',{url:'https://cdn.example/preview?file=2&'+second},2)
    assert.throws(()=>group.record('c',{url:'https://cdn.example/preview?file=1&'+second},3),/第 3\/3 张图片与第 1 张地址重复/)
    assert.equal(group.get('a').url,url)
    assert.equal(group.get('c'),undefined)
  }
})

test('private CDN links check every original and delivery deadline and never cache signed parameters',async t=>{
  const db=setup(t)
  const now=1800000000
  t.mock.method(Date,'now',()=>now*1000)
  const read=query=>mediaLinkReady(new URL('https://cdn.example/photo?'+query))
  assert.equal(read('x-orig-expires=1800000061'),true)
  assert.equal(read('expires=1800000060001'),true)
  for(const value of ['1799999999999','1800000000000','1800000060000','1800000060000000']){
    assert.equal(read('x-orig-expires=1800000061&Expires='+value),false,value)
  }
  for(const tail of ['x-orig-expires=1','X-Orig-Expires=1800000060','x-orig-expires=','x-orig-expires=1y','q-sign-time=1;1800000005','expires='+'9'.repeat(500)]){
    assert.equal(read('x-expires=1900000000&'+tail),false,tail)
  }
  const cache=await uploadCache('huawei','test','owner')
  for(const key of ['x-orig-sign','x-orig-authkey','X-Sign','authkey','q-signature','q-ak']){
    await cache.use(key,async()=>({url:'https://cdn.example/picture?'+key+'=private-placeholder'}))
  }
  assert.doesNotMatch(JSON.stringify(db),/private-placeholder/)
})

for(const platform of ['wechat','csdn']){
  test(platform+' / temporary image addresses never enter the next upload snapshot',async t=>{
    const db=setup(t)
    const host=platform==='wechat'?'mmbiz.qpic.cn':'i-blog.csdnimg.cn'
    const base='https://'+host+'/picture.png'
    const open=()=>uploadCache(platform,'retry','alice',false,{deferWrites:true})
    const temporary=['?token=test','?Expires=4102444800&Signature=test','?X-OSS-Expires=3600',
      '?x-amz-expires=600','?x-goog-expires=180','?q-key-time=1;4102444800','?sig=test',
      '#token=test','#?auth_key=test','#preview?%74oken=test','?wx_fmt=png#imgIndex=1&x-sign=test']
    const normal=['?wx_fmt=png&from=appmsg&wx_lazy=1','?wx_fmt=jpeg#imgIndex=1','?x-oss-process=image/resize,w_1600']
    const first=await open()
    for(const key of [...temporary,...normal]){
      await first.use(key,async()=>({url:base+key}))
      await first.flush()
    }
    const storageKey='linkgo:uploads:v1:'+platform+':retry'
    assert.deepEqual(Object.values(db[storageKey].entries).map(item=>item.url),normal.map(key=>base+key))
    // An older build could have cached a URL with the token in a fragment.
    const old='body:'+await imageDigest('legacy')
    db[storageKey].entries[old]={url:base+'#token=legacy'}
    db[storageKey].times[old]=Date.now()
    const next=await open()
    for(const key of normal)assert.equal((await next.use(key,()=>assert.fail('reused'))).url,base+key)
    for(const key of [...temporary,'legacy']){
      const asset=await next.use(key,async()=>({url:base}))
      assert.equal(asset.url,base)
      await next.flush()
      assert.doesNotMatch(JSON.stringify(db),/token=legacy/)
    }
  })
}

test('a draft requiring permanent media rejects temporary URLs without changing other writers',()=>{
  for(const suffix of ['?sig=test','#token=test','?X-OSS-Expires=2400','?q-sign-time=1;4102444800']){
    const batch=articleImageBatch('公众号',3)
    batch.record('first',{url:'https://mmbiz.qpic.cn/photo1?wx_fmt=png#imgIndex=1'},1)
    batch.record('second',{url:'https://mmbiz.qpic.cn/photo2'+suffix},2)
    assert.doesNotThrow(()=>batch.assertFresh())
    assert.throws(()=>batch.assertFresh({permanent:true}),error=>{
      assert.match(error.message,/第 2\/3 张图片.*临时/)
      assert.doesNotMatch(error.message,/https|test|qpic/)
      return true
    })
  }
})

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

test('simultaneous copies of a photo share one transfer per role and a failed transfer can be retried',async t=>{
  setup(t)
  const cache=await uploadCache('primebot','draft','owner')
  // Resolve equal digests in the same turn, including the error path.
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('photo'))
  t.mock.method(crypto.subtle,'digest',async()=>hash)
  let transfers=0,hits=0
  const failed=async()=>{transfers++;throw Error('中断')}
  const pair=upload=>Promise.allSettled([1,2].map(()=>cache.use('photo',upload,'body',()=>hits++)))
  const errors=await pair(failed)
  assert.deepEqual(errors.map(r=>r.reason.message),['中断','中断'])
  assert.equal(transfers,1)
  assert.equal(hits,0)
  const upload=async()=>({url:'https://cdn.example/'+(++transfers),extra:'temporary'})
  const [body,cover]=await Promise.all([pair(upload),cache.use('photo',upload,'cover')])
  assert.equal(transfers,3)
  assert.equal(hits,1)
  assert.equal(body[0].value.url,body[1].value.url)
  assert.notEqual(cover.url,body[0].value.url)
  assert.equal(body[1].value.extra,undefined)
})

test('a slow checkpoint cannot overwrite a newer image and clear waits for storage but not the network',{timeout:3000},async t=>{
  const db=setup(t)
  const cache=await uploadCache('wechat','draft','owner')
  const key='linkgo:uploads:v1:wechat:draft'
  const storage=chrome.storage.local
  const writing=Promise.withResolvers(),resume=Promise.withResolvers(),second=Promise.withResolvers()
  const original=storage.set
  let writes=0
  storage.set=async data=>{
    const snapshot=structuredClone(data)
    if(++writes===1){writing.resolve();await resume.promise}
    await original(snapshot)
  }
  const first=cache.use('a',async()=>({url:'https://cdn.example/a'}))
  await writing.promise
  const other=cache.use('b',async()=>{second.resolve();return {url:'https://cdn.example/b'}})
  await second.promise
  resume.resolve()
  await Promise.all([first,other])
  assert.equal(Object.keys(db[key].entries).length,2)
  const sent=Promise.withResolvers(),late=Promise.withResolvers()
  const upload=cache.use('late',async()=>{sent.resolve();return late.promise})
  await sent.promise
  const storing=Promise.withResolvers(),finish=Promise.withResolvers()
  storage.set=async data=>{storing.resolve();await finish.promise;await original(data)}
  const last=cache.use('c',async()=>({url:'https://cdn.example/c'}))
  await storing.promise
  const cleanup=cache.clear()
  finish.resolve()
  await Promise.all([cleanup,last])
  assert.equal(db[key],undefined)
  late.resolve({url:'https://cdn.example/late'})
  await upload
  assert.equal(db[key],undefined)
  assert.ok(db['linkgo:owner:v1:wechat:draft'])
})

for(const deferWrites of [false,true]){
  const key='linkgo:uploads:v1:primebot:draft'
  const open=(id='draft',account='owner',verify=false)=>uploadCache('primebot',id,account,verify,{deferWrites})
  const picture=name=>({url:'https://cdn.example/'+name+'.png'})
  const send=async(cache,name)=>{
    const result=await cache.use('picture',async()=>picture(name))
    await cache.flush()
    return result.url
  }
  test('resuming waits for the last photo checkpoint but not unrelated uploads, deferred='+deferWrites,{timeout:3000},async t=>{
    const db=setup(t),first=await open()
    const writing=Promise.withResolvers(),resume=Promise.withResolvers()
    const set=chrome.storage.local.set
    t.mock.method(chrome.storage.local,'set',async data=>{
      if(data[key]){
        writing.resolve()
        await resume.promise
      }
      await set(data)
    })
    const previous=send(first,'first')
    await writing.promise
    const retry=open()
    await send(await open('other'),'unrelated')
    resume.resolve()
    await previous
    const next=await retry
    const found=await next.use('picture',()=>assert.fail('the stored image should not upload twice'))
    assert.equal(found.url,picture('first').url)
    await first.clear()
    assert.equal(Object.values(db[key].entries)[0].url,found.url)
    await next.clear()
    assert.equal(db[key],undefined)
  })

  test('a late image upload cannot replace or clear a resumed checkpoint, deferred='+deferWrites,{timeout:3000},async t=>{
    const db=setup(t),first=await open()
    const started=Promise.withResolvers(),late=Promise.withResolvers()
    const pending=first.use('picture',async()=>{started.resolve();return late.promise})
    await started.promise
    const retry=await open()
    await open('draft','owner',true)
    await assert.rejects(open('draft','other'),/账号已切换/)
    await bindDraftAccount('primebot','draft','owner',false)
    await verifyDraftAccount('primebot','draft',async()=>'owner')
    await send(retry,'resumed')
    late.resolve(picture('late'))
    await pending
    await first.flush()
    assert.equal(Object.values(db[key].entries)[0].url,picture('resumed').url)
    await first.clear()
    assert.equal(Object.values(db[key].entries)[0].url,picture('resumed').url)
    await retry.clear()
    assert.equal(db[key],undefined)
    assert.equal(db['linkgo:owner:v1:primebot:draft'],await imageDigest('primebot:owner'))
  })
}

test('a new upload cannot read a discarded image during slow storage cleanup',{timeout:3000},async t=>{
  const db=setup(t)
  const key='linkgo:uploads:v1:wechat:expired'
  const open=()=>uploadCache('wechat','expired','owner')
  const first=await open()
  const picture=version=>({url:'https://cdn.example/'+version})
  await first.use('same',async()=>picture('old'))
  const remove=chrome.storage.local.remove
  const removing=Promise.withResolvers(),resume=Promise.withResolvers()
  t.mock.method(chrome.storage.local,'remove',async name=>{
    removing.resolve()
    await resume.promise
    await remove(name)
  })
  const clearing=first.clear()
  await removing.promise
  const retry=open()
  await uploadCache('wechat','unrelated','owner')
  resume.resolve()
  await clearing
  const result=await (await retry).use('same',async()=>picture('new'))
  assert.equal(result.url,picture('new').url)
  assert.equal(Object.values(db[key].entries)[0].url,result.url)
})

test('a failed checkpoint read does not retire the writer that is still uploading',async t=>{
  const db=setup(t)
  const key='linkgo:uploads:v1:wechat:interrupted'
  const open=()=>uploadCache('wechat','interrupted','owner',false,{deferWrites:true})
  const first=await open()
  const read=chrome.storage.local.get
  const get=t.mock.method(chrome.storage.local,'get',async name=>{
    if(name===key)throw Error('disk unavailable')
    return read(name)
  })
  await assert.rejects(open(),/disk unavailable/)
  get.mock.restore()
  const image=await first.use('photo',async()=>({url:'https://cdn.example/photo'}))
  await first.flush()
  assert.equal(Object.values(db[key].entries)[0].url,image.url)
  const retry=await open()
  assert.equal((await retry.use('photo',()=>assert.fail('already stored'))).url,image.url)
})

test('a deferred snapshot cannot reappear after a resumed draft has finished',async t=>{
  const db=setup(t)
  const open=()=>uploadCache('wechat','task','owner',false,{deferWrites:true})
  const first=await open()
  await first.use('a',async()=>({url:'https://cdn.example/image.png'}))
  await (await open()).clear()
  await first.flush()
  assert.deepEqual(db,{'linkgo:owner:v1:wechat:task':await imageDigest('wechat:owner')})
})

test('a second flush still waits for the same approved batch to reach the disk',{timeout:3000},async t=>{
  setup(t)
  const cache=await uploadCache('wechat','task','owner',false,{deferWrites:true})
  const writing=Promise.withResolvers(),resume=Promise.withResolvers()
  const events=[]
  t.mock.method(chrome.storage.local,'set',async()=>{
    writing.resolve()
    await resume.promise
    events.push('stored')
  })
  await cache.use('a',async()=>({url:'https://cdn.example/image.png'}))
  const first=cache.flush()
  await writing.promise
  const barrier=cache.flush().then(()=>events.push('ready'))
  await new Promise(resolve=>setImmediate(resolve))
  resume.resolve()
  await Promise.all([first,barrier])
  assert.deepEqual(events,['stored','ready'])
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

test('direct verification and repair inherit legacy upload ownership, even before expired links are pruned',async t=>{
  const db=setup(t)
  for(const platform of ['yuque','cnblogs','modelscope','aistudio']){
    const key='linkgo:uploads:v1:'+platform+':saved'
    const bound='linkgo:owner:v1:'+platform+':saved'
    const original=await imageDigest(platform+':first')
    db[key]={owner:original,startedAt:Date.now()-3600000,entries:{}}
    const check=(account,readOnly)=>bindDraftAccount(platform,'saved',account,readOnly)
    await assert.rejects(check('second',true),/账号已切换/)
    await assert.rejects(check(null,true),/账号已切换/)
    await assert.rejects(check('second',false),/账号已切换/)
    await check('first',true)
    assert.equal(db[bound],undefined)
    await check('first',false)
    assert.equal(db[bound],original)
    delete db[key]
    await assert.rejects(check('second',true),/账号已切换/)
  }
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
        if(action==='slots')return frame({slots:[...payload.html.matchAll(/<img src="([^"]+)"/g)].map(m=>m[1])})
      if(func.name==='inspectEditor')return frame(true)
      if(wechat&&!args.length)return frame(url)
      if(wechat&&action===null)return frame(readAccount())
      if(action==='session')return frame({ready:true,account:readAccount()})
        if(action==='verify')return frame({ready:true,verified:true,...(payload?.checkPhotos?{photos:['/first.png','/last.png']}: {})})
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
    if(wechat){
      account='sample-account'
      const images=['a','b'].map(marker=>({marker,source:'data:image/png;base64,'+btoa('duplicate')}))
      const again=()=>deliver({taskId:'switch-picture',title:'封面复用',html:'<p><img src="a"></p><p><img src="b"></p>',images,cover:'a'},()=>{})
      await assert.rejects(again(),/账号已切换/)
      assert.equal(storage['linkgo:uploads:v1:wechat:switch-picture'],undefined)
      assert.equal(saves.length,1)
      switchAfterRead=false
      account='sample-account'
      assert.equal((await again()).mediaId,'123')
      assert.deepEqual(uploads.slice(3),['duplicate','duplicate'])
      assert.equal(saves.length,2)
      assert.equal(saves[1].html.match(/cdn\.example\/duplicate\.png/g).length,2)
      assert.equal(saves[1].coverId,'cover-duplicate')
    }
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
    return communityDraft({platform:'tencent',taskId:'demo',title:'例子',images,markdown:images.map(i=>'![]('+i.marker+')').join(' ')},()=>{})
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
  assert.equal(saved,'![](https://cdn.example/a) ![](https://cdn.example/d) ![](https://cdn.example/c)')
  assert.equal(db['community:tencent:demo'].owner,await imageDigest('tencent:author'))
  account='other'
  await assert.rejects(run('adc'),/账号已切换/)
  assert.equal(attempts.length,5)
})

function ctoPictures(keys){
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  return keys.map((key,i)=>({marker:i?'picB':'picA',source:'data:image/png;base64,'+btoa(key)}))
}
test('51CTO keeps two markers for an identical picture but uploads it just once',async t=>{
  setup(t)
  let uploads=0
  const images=ctoPictures(['same','same'])
  const url='https://s2.51cto.com/only.png'
  chrome.tabs={create:async()=>({id:1}),get:async()=>({url:'https://blog.51cto.com/blogger/publish'}),remove:async()=>{}}
  chrome.scripting={async executeScript({func,args}){
    if(func.name==='readCtoBlock')return [{result:null}]
    if(args[0]==='ready')return [{result:{ready:true,account:'35'}}]
    if(args[0]==='save'){
      assert.equal(args[2],'![]('+url+') 前后 ![]('+url+')')
      return [{result:{url:'https://blog.51cto.com/blogger/draft/7812'}}]
    }
    uploads++
    return [{result:{url}}]
  }}
  await communityDraft({platform:'51cto',taskId:'test',title:'测试',images,markdown:'![](picA) 前后 ![](picB)'},()=>{})
  assert.equal(uploads,1)
})

test('51CTO renews only the expired photo on retry and never writes an expired link',async t=>{
  setup(t)
  let now=1800000000000,uploads=0,saves=0
  t.mock.method(Date,'now',()=>now)
  const images=ctoPictures(['first','second'])
  chrome.tabs={create:async()=>({id:1}),get:async()=>({url:'https://blog.51cto.com/blogger/publish'}),remove:async()=>{}}
  chrome.scripting={async executeScript({func,args}){
    if(func.name==='readCtoBlock')return [{result:null}]
    if(args[0]==='ready')return [{result:{ready:true,account:'35'}}]
    if(args[0]==='save'){
      saves++
      assert.equal(args[2],'![](https://s2.51cto.com/3.png) ![](https://s2.51cto.com/2.png)')
      return [{result:{url:'https://blog.51cto.com/blogger/draft/7812'}}]
    }
    if(++uploads===2)now+=90000
    return [{result:{url:'https://s2.51cto.com/'+uploads+'.png'+(uploads===1?'?Expires=1800000100':'')}}]
  }}
  const send=()=>communityDraft({platform:'51cto',taskId:'test',title:'测试',images,markdown:'![](picA) ![](picB)'},()=>{})
  await assert.rejects(send(),/1\/2 张图片链接已过期/)
  assert.equal(saves,0)
  await send()
  assert.equal(saves,1)
  assert.equal(uploads,3)
})

test('51CTO uses confirmed image addresses only when the same author resumes',async t=>{
  setup(t)
  const entry='https://blog.51cto.com/blogger/publish'
  let author='35',attempts=0
  const images=ctoPictures(['first','second'])
  chrome.tabs={create:async()=>({id:1}),get:async()=>({url:entry}),remove:async()=>{}}
  chrome.scripting={async executeScript({func,args}){
    if(func.name==='readCtoBlock')return [{result:null}]
    if(args[0]==='ready')return [{result:{ready:true,account:author}}]
    if(args[0]==='save'){
      assert.equal(args[2],'![](https://s2.51cto.com/1.png) ![](https://s2.51cto.com/3.png)')
      return [{result:{url:'https://blog.51cto.com/blogger/draft/7812'}}]
    }
    ++attempts
    return [{result:attempts===2?{error:'上传中断'}:{url:'https://s2.51cto.com/'+attempts+'.png'}}]
  }}
  const send=()=>communityDraft({platform:'51cto',taskId:'test',title:'测试',images,markdown:'![](picA) ![](picB)'},()=>{})
  await assert.rejects(send(),/2\/2/)
  author='36'
  await assert.rejects(send(),/账号已切换/)
  author='35'
  await send()
  assert.equal(attempts,3)
})

test('long uploads expire each item independently across a worker restart',async t=>{
  setup(t)
  let clock=Date.now(),uploads=0
  t.mock.method(Date,'now',()=>clock)
  const upload=async()=>({url:'https://cdn.example/'+(++uploads)})
  let cache=await uploadCache('aliyun','long','owner')
  await cache.use('early',upload)
  clock+=25*60000
  await cache.use('recent',upload)
  clock+=6*60000
  await pruneUploadCache()
  cache=await uploadCache('aliyun','long','owner')
  assert.equal((await cache.use('recent',upload)).url,'https://cdn.example/2')
  assert.equal((await cache.use('early',upload)).url,'https://cdn.example/3')
})

test('only retry transient HTTPS reads and keep the initial deadline',async t=>{
  const {imageData}=await import('../extension/imageData.js')
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  let codes=[504,401,403,429,503]
  const calls=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(options)
    const status=codes.shift()
    return new Response('',{status,headers:status===503?{'retry-after':'12'}:{}})
  })
  for(const status of [401,403,429,503])
    await assert.rejects(imageData('https://cdn.example/source.png'),new RegExp('HTTP '+status))
  assert.equal(calls.length,5)
  assert.equal(calls[0].signal,calls[1].signal)
  assert.ok(calls.every(o=>o.credentials==='omit'))
})

test('deferred writes persist only approved snapshots, even when the next transfer finishes during the write',async t=>{
  const db=setup(t)
  const key='linkgo:uploads:v1:modelscope:draft'
  const open=()=>uploadCache('modelscope','draft','owner',false,{deferWrites:true})
  const first=await open()
  const make=i=>async()=>({url:'https://cdn.modelscope.cn/'+i+'.png'})
  await first.use('first',make(1))
  assert.equal(db[key],undefined)
  const saved=chrome.storage.local.set
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  t.mock.method(chrome.storage.local,'set',async row=>{
    started.resolve()
    await finish.promise
    await saved(row)
  })
  const write=first.flush()
  await started.promise
  await first.use('second',make(2))
  finish.resolve()
  await write
  assert.deepEqual(Object.values(db[key].entries).map(x=>x.url),['https://cdn.modelscope.cn/1.png'])
  const retry=await open()
  const cached=await retry.use('first',()=>assert.fail('first image already confirmed'))
  assert.equal(cached.url,'https://cdn.modelscope.cn/1.png')
  await retry.use('second',make(3))
  await retry.flush()
  assert.deepEqual(Object.values(db[key].entries).map(x=>x.url),['https://cdn.modelscope.cn/1.png','https://cdn.modelscope.cn/3.png'])
  await retry.clear()
  assert.equal(db[key],undefined)
  assert.doesNotMatch(JSON.stringify(db),/\.png/)
})
