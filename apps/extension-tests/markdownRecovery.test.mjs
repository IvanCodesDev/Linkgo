import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {deliveryStatus,startDelivery} from '../extension/deliveryJobs.js'
import {csdnDraft,csdnEditor} from '../extension/csdn.js'
import {huaweiDraft,huaweiEditor} from '../extension/huaweiDraft.js'

const origin='http://localhost:5176'
const title='重开校验',excerpt='这段是简介',body='## 原文\n\n    code()\n\n末段'
const id='1234567890123456789'
const sha=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex')
const platforms=[
  ['csdn',csdnDraft,'https://editor.csdn.net/md/?articleId='+id],
  ['huawei',huaweiDraft,'https://huaweicloud.atomgit.com/creator/post?type=article&id='+id]
]
function fixture(t,execute,fastTimeout=false){
  const records={},opens=[],tabs=new Map()
  const native=setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>native(fn,[250,300,600,1200].includes(ms)?1:fastTimeout&&ms>=3000?10:ms,...args))
  t.mock.method(globalThis,'fetch',()=>assert.fail('Unexpected network'))
  globalThis.chrome={
    storage:{local:{
      get:async k=>({[k]:structuredClone(records[k])}),
      set:async changes=>Object.assign(records,structuredClone(changes))
    }},
    tabs:{
      async create({url,active}){
        assert.equal(active,false)
        const tab={id:opens.push(url),url,status:'complete'}
        tabs.set(tab.id,tab)
        return tab
      },
      get:async key=>tabs.get(key),
      update:async(key,patch)=>Object.assign(tabs.get(key),patch),
      remove:async key=>tabs.delete(key)
    },
    scripting:{executeScript:async({func,args})=>[{result:await execute(func,...args)}]}
  }
  t.after(()=>delete globalThis.chrome)
  return {records,opens,tabs}
}

for(const [platform,deliver,url] of platforms){
  test(platform+' survives two failed readbacks and an obsolete retry without storing the body or submitting twice',async t=>{
    const calls=[]
    const job={platform,taskId:platform+'-lost',title,excerpt,markdown:body.replaceAll('\n','\r\n'),html:'<p>原文</p>',images:[]}
    const key=['delivery',origin,platform,job.taskId].join(':')
    const digest=sha(platform==='huawei'?[title,body,'']:[title,body])
    let reads=0
    const {records,opens,tabs}=fixture(t,(func,action,payload)=>{
      calls.push(action)
      if(action==='ready')return {ready:true}
      if(action==='save')return {id}
      assert.equal(action,'verify')
      assert.equal(func,platform==='csdn'?csdnEditor:huaweiEditor)
      assert.equal(payload.bodyDigest,digest)
      assert.equal(payload.markdown,undefined)
      assert.equal(records[key].bodyDigest,digest)
      assert.equal(records[key].receiptId,id)
      assert.equal(payload.id,id)
      assert.equal(payload.excerpt,excerpt)
      reads++
      if(opens.length<3)throw Error('interrupted')
      return {verified:true,excerptMismatch:true}
    })
    async function run(attempt,options){
      await startDelivery({...job,attempt,...options},origin,deliver)
      return t.waitFor(async()=>{
        const {result}=await deliveryStatus(job,origin)
        assert.ok(result)
        return result
      },{timeout:3000,interval:5})
    }
    const first=await run('send')
    assert.equal(first.hasDraftId,true)
    assert.equal(records[key].bodyDigest,digest)
    assert.doesNotMatch(JSON.stringify(records),/原文|重开校验|这段是简介|code\(\)/)
    const stale={receiptId:'99999',bodyDigest:'d'.repeat(64),markdown:'',images:[{marker:'missing',source:'expired'}]}
    assert.equal((await run('read',{...stale,verifyOnly:true,requireDraftId:true})).hasDraftId,true)
    const recovered=await run('retry',{...stale,confirmedNoDraft:true})
    assert.deepEqual(recovered,{url,excerptMismatch:true})
    assert.equal(records[key].bodyDigest,undefined)
    assert.equal(calls.filter(action=>action==='save').length,1)
    assert.equal(calls.filter(action=>action==='upload'||action==='image').length,0)
    assert.equal(reads,platform==='csdn'?13:3)
    if(platform==='huawei')assert.deepEqual(opens.slice(1),[url,url])
    assert.equal(tabs.size,0)
  })
  test(platform+' cannot verify a numbered draft without a matching worker checkpoint',async t=>{
    const {opens,records}=fixture(t,()=>assert.fail('No script expected'))
    const job={platform,taskId:'invalid',title,verifyOnly:true,requireDraftId:true,receiptId:id,bodyDigest:'a'.repeat(64)}
    await assert.rejects(startDelivery(job,origin,deliver),/草稿编号/)
    records[['delivery',origin,platform,job.taskId].join(':')]={receiptId:id,result:{error:'failed'}}
    await assert.rejects(startDelivery(job,origin,deliver),/校验记录/)
    assert.equal(opens.length,0)
  })
}

for(const blocked of ['save','verify']){
  test('CSDN bounds a stalled '+blocked+' and never repeats the save', {timeout:1500},async t=>{
    let writes=0,reads=0
    const {tabs}=fixture(t,(_,action)=>{
      if(action==='ready')return {ready:true}
      if(action==='save')writes++
      if(action==='verify')reads++
      if(action===blocked)return new Promise(()=>{})
      return {id}
    },true)
    const proof=[]
    await assert.rejects(csdnDraft({taskId:'stall',title,markdown:body,html:'<p>原文</p>'},()=>{},async key=>proof.push(key)),/核对草稿箱/)
    assert.equal(writes,1)
    assert.deepEqual(proof,blocked==='save'?[]:[id])
    assert.equal(reads,blocked==='save'?0:6)
    assert.equal(tabs.size,0)
  })
}

const pictureA='linkgoasset'+'a'.repeat(32),pictureB='linkgoasset'+'b'.repeat(32)
const img=key=>'<img src="'+key+'">'
const md=key=>'![配图]('+key+')'
const photo=marker=>({marker,source:'https://i-blog.csdnimg.cn/'+marker+'.png'})
for(const [mode,keys,html,markdown] of [
  ['duplicate',[pictureA,pictureA],img(pictureA),md(pictureA)],
  ['missing',[pictureA],img(pictureA)+img(pictureB),md(pictureA)+md(pictureB)],
  ['extra',[pictureA,pictureB],img(pictureA),md(pictureA)],
  ['order',[pictureA,pictureB],img(pictureB)+img(pictureA),md(pictureA)+md(pictureB)],
  ['multiplicity',[pictureA],img(pictureA),md(pictureA)+md(pictureA)],
  ['unknown markdown image',[pictureA],img(pictureA),md(pictureA)+md(pictureB)],
  ['unknown image without any files',[],'<p>图</p>',md(pictureA)],
  ['empty marker',[''],img(''),md('')],
  ['two sources',[pictureA],'<img src="'+pictureA+'" src="'+pictureA+'">',md(pictureA)],
  ['link in place of image',[pictureA],img(pictureA),'[链接]('+pictureA+')'],
  ['text in place of image',[pictureA],img(pictureA),pictureA],
  ['html missing picture',[pictureA],'<p>'+pictureA+'</p>',md(pictureA)],
  ['html comment',[pictureA],'<!--'+img(pictureA)+'-->',md(pictureA)],
  ['no markdown image',[pictureA],img(pictureA),'正文']
]){
  test('CSDN checks image bindings before opening a writer / '+mode,async t=>{
    const {opens}=fixture(t,(_,action)=>action==='ready'?{ready:true}:action==='save'?{id}:{verified:true})
    await assert.rejects(csdnDraft({taskId:'bindings',title,images:keys.map(photo),markdown,html},()=>{}),/CSDN.*(图片|配图)/)
    assert.deepEqual(opens,[])
  })
}

test('CSDN fills only actual pictures in one pass, including Markdown with HTML table cells and a repeated file',async t=>{
  const first={marker:'PIC1',source:'https://i-blog.csdnimg.cn/PIC10.png?a=1&b=2'}
  const second=photo('PIC10')
  const example='PIC10 PIC1 [原文](PIC1)'
  const tag='<img data-src="PIC10" alt="PIC1 > PIC10" src="PIC1">'
  const table='<table><tr><td>'+tag+'</td></tr></table>'
  const payload={taskId:'one-pass',title,images:[first,second],html:'<p>'+example+'</p>'+table+img('PIC10')+img('PIC1'),
    markdown:example+'\n\n'+table+'\n\n![外层 [说明]](<PIC10> "PIC1")\n\n'+md('PIC1')}
  const encoded=first.source.replace('&','&amp;')
  const saved=[]
  fixture(t,(_,action,data)=>{
    if(action==='ready')return {ready:true}
    if(action==='save'){saved.push(data);return {id}}
    return {verified:true}
  })
  await csdnDraft(payload,()=>{})
  assert.equal(saved.length,1)
  const filled=table.replace('src="PIC1"','src="'+encoded+'"')
  assert.equal(saved[0].html,'<p>'+example+'</p>'+filled+img(second.source)+img(encoded))
  assert.equal(saved[0].markdown,example+'\n\n'+filled+'\n\n![外层 [说明]](<'+second.source+'> "PIC1")\n\n'+md(first.source))
})

test('CSDN still accepts a Markdown-only article with a short marker',async t=>{
  const file=photo('IMG1'),saved=[]
  fixture(t,(_,action,data)=>{
    if(action==='ready')return {ready:true}
    if(action==='save'){saved.push(data);return {id}}
    return {verified:true}
  })
  await csdnDraft({taskId:'only',title,markdown:md('IMG1'),html:'',images:[file]},()=>{})
  assert.equal(saved[0].markdown,md(file.source))
})

test('CSDN pins a text-only task to the original author across a failed verification and a late toolbar',async t=>{
  let owner='alice',ready=0,writes=0,reads=0,late=false
  const {records}=fixture(t,(_,action,payload)=>{
    if(action==='ready')return {ready:true,account:late&&++ready<3?undefined:owner}
    if(action==='save'){writes++;return {id}}
    reads++
    assert.equal(payload.account,'alice')
    return reads===1?{error:'CSDN 暂时限制读取，请稍后核对草稿箱'}:{verified:true}
  })
  const job={taskId:'recover-owner',title,markdown:body,html:'<p>正文</p>',images:[]}
  await assert.rejects(csdnDraft(job,()=>{}),/限制读取/)
  assert.equal(writes,1)
  assert.equal(reads,1)
  assert.doesNotMatch(JSON.stringify(records),/alice|原文/)
  assert.match(records['linkgo:owner:v1:csdn:recover-owner']||'',/^[a-f0-9]{64}$/)
  for(owner of ['bob',undefined]){
    await assert.rejects(csdnDraft(job,()=>{}),/账号/)
    assert.equal(reads,1)
  }
  owner='alice'
  late=true
  assert.deepEqual(await csdnDraft(job,()=>{}),{url:platforms[0][2]})
  assert.equal(ready,3)
  assert.equal(writes,1)
  assert.equal(reads,2)
})

test('old CSDN image receipts can be checked without reading the original image files',async t=>{
  const url='https://i-blog.csdnimg.cn/direct/image.png?a=b&n=1'
  const payload={taskId:'compatibility',title,markdown:'![图](IMG1)\n![图](IMG2)',html:'',images:[
    {marker:'IMG1',source:'missing'},{marker:'IMG2',source:'missing'}
  ]}
  const expected=sha([title,payload.markdown.replace(/IMG\d/g,url)])
  const actions=[]
  const {records}=fixture(t,(_,action,message)=>{
    actions.push(action)
    if(action==='ready')return {ready:true}
    assert.equal(message.bodyDigest,expected)
    return {verified:true}
  })
  const key='csdn-draft:'+payload.taskId
  for(const record of [{id,urls:[url]},{id,urls:[url,'https://example.org/bad']},{id,bodyDigest:'bad'}]){
    records[key]=record
    await assert.rejects(csdnDraft(payload,()=>{}),/不完整/)
  }
  assert.deepEqual(actions,[])
  records[key]={id,urls:[url,url]}
  let pin
  const result=await csdnDraft(payload,()=>{},async (...args)=>{pin=args})
  assert.deepEqual(pin,[id,undefined,expected])
  assert.deepEqual(result,{url:platforms[0][2]})
  assert.deepEqual(actions,['ready','verify'])
})

test('legacy port and one-shot delivery share modern Huawei and CSDN receipts, including after a disconnect',async t=>{
  let receive,connect,failed=false
  const noop={addListener(){}}
  const actions=[]
  const {tabs}=fixture(t,(_,action)=>{
    actions.push(action)
    if(action==='ready')return {ready:true}
    if(action==='save')return {id}
    if(action==='verify'&&failed)throw Error('lost connection')
    return {verified:true}
  })
  Object.assign(chrome.tabs,{onRemoved:noop,onUpdated:noop})
  chrome.windows={onRemoved:noop}
  chrome.runtime={onMessage:noop,onMessageExternal:{addListener:fn=>{receive=fn}},onConnectExternal:{addListener:fn=>{connect=fn}}}
  await import('../extension/worker.js?compatibility')
  const sender={origin,frameId:0}
  const send=message=>new Promise(resolve=>receive(message,sender,resolve))
  for(const [platform,,url] of platforms){
    const job={platform,type:'distribute',taskId:'legacy-'+platform,title,excerpt,markdown:body,html:'<p>图文</p>',images:[]}
    actions.length=0
    failed=true
    assert.ok((await send(job)).error)
    assert.equal((await send({...job,type:'deliveryStatus'})).result.hasDraftId,true)
    failed=false
    const progress=[]
    const result=await new Promise(resolve=>{
      let post
      connect({name:'linkgo-delivery',sender,onDisconnect:noop,onMessage:{addListener:fn=>{post=fn},removeListener(){}},
        postMessage:message=>message.result?resolve(message.result):progress.push(message.progress)})
      post(job)
    })
    assert.deepEqual(result,{url})
    assert.ok(progress.length)
    assert.deepEqual(await send(job),{url})
    assert.equal(actions.filter(action=>action==='save').length,1)
    assert.equal(tabs.size,0)
  }
})

test('CSDN recovers a transient read failure on the original saved article',async t=>{
  const calls=[]
  fixture(t,(func,action,payload)=>{
    calls.push(action)
    if(action==='ready')return {ready:true}
    if(action==='save')return {id}
    assert.equal(payload.id,id)
    if(calls.length===3)throw Error('Frame removed')
    if(calls.length===4)return {error:'CSDN 写作服务未就绪'}
    return {verified:true}
  })
  const result=await csdnDraft({taskId:'transient',title,excerpt,markdown:body,html:'<p>原文</p>'},()=>{})
  assert.deepEqual(result,{url:platforms[0][2]})
  assert.deepEqual(calls,['ready','save','verify','verify','verify'])
})

for(const outcome of ['matches','still different','lost response','changed body']){
  test('CSDN rechecks an early description mismatch without saving twice: '+outcome,async t=>{
    let writes=0,reads=0
    const digest=sha([title,body])
    const {tabs,opens}=fixture(t,(func,action,payload)=>{
      assert.equal(func,csdnEditor)
      if(action==='ready')return {ready:true}
      if(action==='save'){
        writes++
        assert.equal(payload.excerpt,excerpt)
        return {id}
      }
      assert.equal(action,'verify')
      assert.deepEqual(payload,{id,title,excerpt,bodyDigest:digest})
      if(++reads===1||outcome==='still different')return {verified:true,excerptMismatch:true}
      if(outcome==='lost response')throw Error('offline')
      return {verified:outcome==='matches'}
    })
    const delivery=csdnDraft({taskId:'new',title,excerpt,markdown:body,html:'<p>原文</p>'},()=>{})
    if(outcome==='changed body')await assert.rejects(delivery,/核对草稿箱/)
    else assert.deepEqual(await delivery,{url:platforms[0][2],...(outcome==='matches'?{}:{excerptMismatch:true})})
    assert.equal(writes,1)
    assert.equal(reads,2)
    assert.equal(opens.length,1)
    assert.equal(tabs.size,0)
  })
}

test('CSDN readback checks the whole Markdown and leaves a manually edited summary alone',async t=>{
  const data={title,article_id:id,description:excerpt,markdowncontent:body+'\r\n'}
  const request=async options=>{
    assert.equal(options.method,'GET')
    assert.equal(options.params.id,id)
    return {body:{data}}
  }
  const load=Object.assign(()=>({A:{request}}),{m:{58230:true}})
  globalThis.location=new URL('https://editor.csdn.net/md/')
  globalThis.window={webpackChunkcsdnEdit:{push:entry=>entry[2](load)}}
  t.after(()=>{delete globalThis.location;delete globalThis.window})
  const verify=()=>csdnEditor('verify',{title,id,excerpt,bodyDigest:sha([title,body])})
  assert.deepEqual(await verify(),{verified:true})
  delete data.description
  assert.deepEqual(await verify(),{verified:true,excerptMismatch:true})
  assert.deepEqual(await csdnEditor('verify',{title,id,markdown:body}),{verified:true})
  data.description='保留作者编辑'
  assert.deepEqual(await verify(),{verified:true,excerptMismatch:true})
  for(const markdown of [body.replace('    ',''),body.replace('##','#'),body.replace('原文',''),undefined]){
    data.markdowncontent=markdown
    assert.equal((await verify()).verified,false)
  }
  assert.equal(data.description,'保留作者编辑')
})

test('Huawei checks the submitted title, Markdown and cover together even when the form changes while hashing',async t=>{
  let now=0
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{now+=ms;queueMicrotask(fn)})
  const cover='https://example.org/cover.png'
  const fields={'input.title-input':{value:title},'.editor-card textarea[maxlength="200"]':{value:excerpt},
    '.cover-preview img':{src:cover},'.md-editor .cm-content':{cmTile:{root:{view:{state:{doc:body}}}}}}
  globalThis.location=new URL(platforms[1][2])
  globalThis.document={querySelectorAll:key=>key==='.editor-actions button'?[{textContent:'存草稿'}]:[fields[key]].filter(Boolean),querySelector:key=>fields[key]}
  t.after(()=>{delete globalThis.document;delete globalThis.location})
  const verify=()=>huaweiEditor('verify',{id,title,excerpt,bodyDigest:sha([title,body,cover])})
  assert.deepEqual(await verify(),{verified:true})
  fields['.cover-preview img'].src=cover+'?changed'
  assert.match((await verify()).error,/未能确认/)
  fields['.cover-preview img'].src=cover
  fields['.md-editor .cm-content'].cmTile.root.view.state.doc=body.replace('    ','')
  assert.match((await verify()).error,/未能确认/)
  fields['.md-editor .cm-content'].cmTile.root.view.state.doc=body
  const pending=verify()
  location.search='?type=article&id=234'
  assert.match((await pending).error,/编号不匹配/)
})

test('CSDN escapes a Markdown image only once, preserves its HTML equivalent and reads old unescaped receipts',async t=>{
  const image='https://i-blog.csdnimg.cn/direct/test(x|y).png?a=b&copy;=1&value=$&'
  const dest='https://i-blog.csdnimg.cn/direct/test%28x%7Cy%29.png?a=b&amp;copy;=1&value=$&'
  const payload={taskId:'punctuation',title,markdown:'| 记录 | 值 |\n|---|---|\n| ![图](PIC) | 0 |',html:'<img src="PIC">',images:[{marker:'PIC',source:image}]}
  const source=payload.markdown.replace('PIC',()=>image)
  const escaped=payload.markdown.replace('PIC',()=>dest)
  let legacy=false
  const calls=[]
  const {records}=fixture(t,(_,action,message)=>{
    calls.push(action)
    if(action==='ready')return {ready:true}
    if(action==='save'){
      assert.equal(message.markdown,escaped)
      assert.equal(message.html,'<img src="'+image.replaceAll('&','&amp;')+'">')
      return {id}
    }
    assert.equal(action,'verify')
    assert.equal(message.bodyDigest,sha([title,legacy?source:escaped]))
    return {verified:true}
  })
  const expected={url:platforms[0][2]}
  assert.deepEqual(await csdnDraft(payload,()=>{}),expected)
  assert.deepEqual(await csdnDraft(payload,()=>{}),expected)
  records['csdn-draft:'+payload.taskId]={id,urls:[image]}
  legacy=true
  assert.deepEqual(await csdnDraft(payload,()=>{}),expected)
  assert.equal(calls.filter(c=>c==='save').length,1)
})

for(const blocked of ['ready','save','verify'])test('Huawei Cloud / frozen '+blocked+' is bounded and never replays save',{timeout:2000},async t=>{
  const calls=[],checkpoints=[]
  const fallback=globalThis.setTimeout
  const {tabs}=fixture(t,(_,action)=>{
    calls.push(action)
    if(action===blocked)return new Promise(()=>{})
    if(action==='ready')return {ready:true}
    if(action==='save')return {id}
    throw Error('Unexpected writer step')
  })
  t.mock.method(AbortSignal,'timeout',ms=>{
    assert.ok(ms>=30000&&ms<=100000)
    const controller=new AbortController()
    fallback(()=>controller.abort(),16)
    return controller.signal
  })
  await assert.rejects(huaweiDraft({title,markdown:body,taskId:'frozen'},()=>{},async key=>checkpoints.push(key)),
    blocked==='ready'?/响应超时/:/核对平台草稿箱/)
  assert.deepEqual(calls,['ready','save','verify'].slice(0,['ready','save','verify'].indexOf(blocked)+1))
  assert.deepEqual(checkpoints,blocked==='verify'?[id]:[])
  assert.equal(tabs.size,0)
})

test('Huawei Cloud / owner must match on a new write and on a read-only retry',async t=>{
  let author='user_7',writes=0,read=false
  const {records}=fixture(t,(_,action,payload)=>{
    if(action==='ready')return {ready:true,account:author}
    if(action==='save'){
      assert.equal(payload.account,'user_7')
      writes++
      return {id}
    }
    assert.equal(action,'verify')
    read=true
    return {verified:true,account:author}
  })
  const task={title,markdown:body,taskId:'huawei-identity'}
  let digest
  const {url}=await huaweiDraft(task,()=>{},async (key,_,hash)=>{digest=hash})
  assert.equal(url,platforms[1][2])
  assert.doesNotMatch(JSON.stringify(records),/user_7/)
  author='user_8'
  read=false
  await assert.rejects(huaweiDraft(task,()=>{}),/账号已切换/)
  assert.equal(read,false)
  const check=()=>huaweiDraft({...task,verifyOnly:true,receiptId:id,bodyDigest:digest},()=>{})
  await assert.rejects(check(),/核对平台草稿箱/)
  assert.equal(read,true)
  author='user_7'
  assert.deepEqual(await check(),{url})
  assert.equal(writes,1)
})

test('Huawei Cloud / an ambiguous receipt after disconnect is not a checkpoint',async t=>{
  let submissions=0
  const {tabs}=fixture(t,(_,action)=>{
    if(action==='ready')return {ready:true}
    assert.equal(action,'save')
    submissions++
    tabs.values().next().value.url=platforms[1][2]+'&id=456'
    throw Error('document unloaded')
  })
  await assert.rejects(huaweiDraft({title,markdown:body},()=>{},()=>assert.fail('Invalid checkpoint')),/核对平台草稿箱/)
  assert.equal(submissions,1)
})

test('Huawei Cloud / preflight guards prevent partial uploads when source markers conflict',async t=>{
  const {opens}=fixture(t,()=>assert.fail('No tab needed'))
  const request={title,markdown:'![一](photo-10)'}
  for(const [markers,cover] of [[['photo-1','photo-10']], [['photo-10','photo-10']], [['photo-10'],'missing'], [['[bad]']]]){
    await assert.rejects(huaweiDraft({...request,cover,images:markers.map(marker=>({marker}))},()=>{}),/缺少图片位置|标识无效|未收到封面/)
  }
  assert.deepEqual(opens,[])
})

test('Huawei Cloud / check real image slots before opening a tab but never require them on a read-only retry',async t=>{
  const {opens}=fixture(t,(_,action,payload)=>{
    assert.equal(action,'verify')
    assert.equal(payload.id,id)
    return {verified:true}
  })
  const one='linkgoasset'+'a'.repeat(32),two='linkgoasset'+'b'.repeat(32)
  const markdown='![一]('+one+')\n\n![二]('+two+')'
  const images=[{marker:one},{marker:two}]
  const wrong={title,images,markdown,html:'<img src="'+two+'"><img src="'+one+'">'}
  await assert.rejects(huaweiDraft({title,markdown,images:images.slice(0,1)},()=>{}),/第 2 张图片缺少唯一原图/)
  await assert.rejects(huaweiDraft(wrong,()=>{}),/数量或顺序/)
  await assert.rejects(huaweiDraft({title,images,markdown:'![一]('+one+')\n\n[链接]('+two+')'},()=>{}),/缺少图片位置/)
  assert.deepEqual(opens,[])
  const result=await huaweiDraft({...wrong,verifyOnly:true,receiptId:id,bodyDigest:sha([title,body,''])},()=>{})
  assert.deepEqual(result,{url:platforms[1][2]})
  assert.deepEqual(opens,[platforms[1][2]])
})

test('Huawei Cloud submits an escaped Markdown table with a separate unchanged cover URL',async t=>{
  const link='https://example.org/data.png?a=1|2&copy;=4'
  const dest='https://example.org/data.png?a=1%7C2&amp;copy;=4'
  const markdown='说明 PHOTO [参考](PHOTO)\n\n| 图 | 甲 |\n| --- | --- |\n| ![图](PHOTO) | 0 |'
  const expected=markdown.replace('![图](PHOTO)','![图]('+dest+')')
  let received
  const source='data:image/png;base64,AA=='
  const fetchData=globalThis.fetch
  fixture(t,(_,action,payload)=>{
    if(action==='ready')return {ready:true}
    if(action==='image')return {image:link}
    if(action==='save'){received=payload;return {id}}
    assert.equal(action,'verify')
    assert.equal(payload.bodyDigest,sha([title,expected,link]))
    return {verified:true}
  })
  globalThis.fetch=uri=>{assert.equal(uri,source);return fetchData(uri)}
  globalThis.FileReader=class{readAsDataURL(){this.result=source;this.onload()}}
  t.after(()=>{delete globalThis.FileReader;globalThis.fetch=fetchData})
  const input={title,markdown,images:[{marker:'PHOTO',source}],cover:'PHOTO',taskId:'punctuation'}
  assert.deepEqual(await huaweiDraft(input,()=>{}),{url:platforms[1][2],coverPlacement:'native'})
  assert.equal(received.markdown,expected)
  assert.equal(received.cover,link)
})
