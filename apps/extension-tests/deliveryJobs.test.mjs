import assert from 'node:assert/strict'
import {test} from 'node:test'
import {deliveryStatus,startDelivery} from '../extension/deliveryJobs.js'
import {startWechatJob,wechatJobStatus} from '../extension/wechatJobs.js'
import {saveConfirmed,saveCheckpoint,readJobRecord} from '../extension/deliveryQueue.js'

const origin='http://localhost:5176'
const message={platform:'tencent',taskId:'test-task'}

for(const conflict of ['返回的标题或正文与原稿不符','保存结果不一致'])
test('Aliyun conflicting save with a real ID cannot be replayed by a stale editor: '+conflict,async()=>{
  storage()
  const job={platform:'aliyun',taskId:'partial-return'}
  const failure='阿里云'+conflict+'（草稿编号 9007199254740993），请核对平台草稿箱'
  let writes=0
  const send=async()=>{writes++;throw Error(failure)}
  await startDelivery(job,origin,send)
  await new Promise(resolve=>setImmediate(resolve))
  for(const confirmedNoDraft of [false,true]){
    await startDelivery({...job,confirmedNoDraft},origin,send)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal((await deliveryStatus(job,origin)).result?.error,failure)
    assert.equal(writes,1)
  }
})

test('Yuque cannot resume uploads after a lost save response',async()=>{
  storage()
  const job={platform:'yuque',taskId:'lost-save'}
  const deliver=async(request,_,checkpoint)=>{
    await checkpoint('123',undefined,'b'.repeat(64))
    await checkpoint('123',undefined,null)
    throw Error('语雀未确认保存，请核对知识库')
  }
  await startDelivery(job,origin,deliver)
  await new Promise(resolve=>setImmediate(resolve))
  const {result}=await deliveryStatus(job,origin)
  assert.equal(result.hasDraftId,true)
  assert.equal(result.canResumeYuque,undefined)
  await assert.rejects(startDelivery({...job,repair:true,requireDraftId:true},origin,deliver),/没有可续传/)
})

test('Yuque keeps an empty document resumable if the local pre-save checkpoint cannot be persisted',async()=>{
  const local=storage(),session={}
  const job={platform:'yuque',taskId:'quota-before-put',attempt:'first'}
  const key='delivery:'+origin+':yuque:'+job.taskId
  const hash='e'.repeat(64),url='https://www.yuque.com/go/doc/123/edit'
  let writes=0,full=false
  const put=chrome.storage.local.set
  chrome.storage.local.set=async row=>{
    if(full)throw Error('quota')
    await put(row)
  }
  chrome.storage.session={get:async()=>session,set:async row=>Object.assign(session,row),remove:async k=>{delete session[k]}}
  const writer=async(request,_,checkpoint)=>{
    if(!request.repair){
      await checkpoint('123',undefined,hash)
      full=true
    }else{
      assert.equal(request.receiptId,'123')
      assert.equal(request.uploadHash,hash)
    }
    await checkpoint('123',undefined,null)
    writes++
    return {url}
  }
  await startDelivery(job,origin,writer)
  await new Promise(resolve=>setImmediate(resolve))
  const status=await deliveryStatus(job,origin)
  assert.equal(writes,0)
  assert.match(status.result.error,/尚未提交语雀正文/)
  assert.equal(status.result.canResumeYuque,true)
  assert.equal(local[key].uploadHash,hash)
  assert.equal(session[key].uploadHash,hash)
  delete session[key]
  full=false
  await startDelivery({...job,attempt:'resume',repair:true,requireDraftId:true},origin,writer)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(writes,1)
  assert.equal(local[key].result.url,url)
  assert.equal(local[key].uploadHash,undefined)
})

test('a stale same-document session copy cannot reopen Yuque writes after a lost save acknowledgement',async()=>{
  const job={platform:'yuque',taskId:'stuck-session'}
  const key='delivery:'+origin+':yuque:'+job.taskId
  const old={receiptId:'123',uploadHash:'d'.repeat(64),needsCheck:true,result:{error:'上次配图中断'}}
  const closed={receiptId:'123',needsCheck:true,result:{error:'尚未核对正文'}}
  const disk=storage({[key]:closed})
  const offline=async()=>{throw Error('busy')}
  chrome.storage.session={get:async()=>({[key]:old}),set:offline,remove:offline}
  const resume=()=>startDelivery({...job,repair:true,requireDraftId:true},origin,()=>assert.fail('unexpected write'))
  assert.equal((await deliveryStatus(job,origin)).result.canResumeYuque,undefined)
  await assert.rejects(resume(),/没有可续传/)
  assert.deepEqual(disk[key],closed)
  chrome.storage.local.get=offline
  await assert.rejects(resume(),/无法读取文档续传记录/)
})

for(const platform of ['feishu','yuque']){
  test(platform+' ignores an older session receipt without the durable document media proof',async()=>{
    const key='delivery:'+origin+':'+platform+':stale-doc-proof'
    const id=platform==='yuque'?'98765':'SampleDoc12345'
    const saved={receiptId:id,result:{error:'未确认保存'},mediaDigest:'d'.repeat(64)}
    const local=storage({[key]:saved})
    for(const mediaDigest of [undefined,'e'.repeat(64)]){
      const stale={receiptId:id,mediaDigest,result:{error:'未收到任务回执'}}
      chrome.storage.session={get:async()=>({[key]:stale})}
      assert.deepEqual(await readJobRecord(key),saved)
      assert.deepEqual(local[key],saved)
    }
  })
  test(platform+' stops before the final document write if the ordered media proof is not durable',async()=>{
    const local=storage(),session={},yuque=platform==='yuque'
    const task={platform,taskId:'quota-before-media'}
    const key='delivery:'+origin+':'+platform+':'+task.taskId
    const id=yuque?'98765':'SampleDoc12345',cursor=yuque?'a'.repeat(64):undefined
    const put=chrome.storage.local.set
    chrome.storage.local.set=async record=>{
      if(record[key]?.mediaDigest)throw Error('quota')
      await put(record)
    }
    chrome.storage.session={get:async()=>session,set:async record=>Object.assign(session,record)}
    let writes=0
    await startDelivery(task,origin,async(_,report,checkpoint)=>{
      await checkpoint(id,undefined,cursor)
      await checkpoint(id,undefined,null,{mediaDigest:'b'.repeat(64)})
      writes++
    },{waitForResult:true})
    assert.equal(writes,0)
    assert.equal(local[key].receiptId,id)
    assert.equal(local[key].uploadHash,cursor)
    assert.equal(local[key].mediaDigest,undefined)
    assert.equal(session[key],undefined)
    assert.match(local[key].result.error,/无法保存/)
  })
  test(platform+' persists document image order separately from upload recovery and ignores client digests',async()=>{
    const local=storage(),yuque=platform==='yuque'
    const job={platform,taskId:'doc-picture-order',mediaDigest:'c'.repeat(64)}
    const key='delivery:'+origin+':'+platform+':'+job.taskId
    const id=yuque?'98765':'SampleDoc12345',digest='a'.repeat(64),cursor='b'.repeat(64)
    const url=yuque?'https://www.yuque.com/go/doc/'+id+'/edit':'https://www.feishu.cn/docx/'+id
    const run=(extra,writer)=>startDelivery({...job,...extra},origin,writer,{waitForResult:true})
    const observed=[]
    await run({},async(request,_,checkpoint)=>{
      observed.push(request.mediaDigest)
      await checkpoint(id,undefined,yuque?cursor:undefined)
      observed.push(local[key].mediaDigest)
      await checkpoint(id,undefined,null,{mediaDigest:digest})
      observed.push(local[key].mediaDigest,local[key].uploadHash)
      throw Error('未确认保存')
    })
    assert.deepEqual(observed,[undefined,undefined,digest,undefined])
    assert.equal(local[key].mediaDigest,digest)
    assert.equal(local[key].uploadHash,undefined)
    const verify={verifyOnly:true,requireDraftId:true}
    local[key].mediaDigest='invalid'
    await assert.rejects(run(verify,async()=>assert.fail('bad digest')),/配图校验/)
    local[key].mediaDigest=digest
    for(const retry of [true,false]){
      let received
      await run({...verify,attempt:retry?'second':'third'},async request=>{
        received=[request.receiptId,request.mediaDigest,request.verifyOnly]
        if(retry)throw Error('配图顺序不符')
        return {url}
      })
      assert.deepEqual(received,[id,digest,true])
      assert.equal(local[key].mediaDigest,retry?digest:undefined)
    }
    assert.equal(local[key].result.url,url)
  })
}

test('document retry after checkpoint stays read-only, including after an explicit no-draft retry',async()=>{
  for(const platform of ['feishu','yuque']){
    const values=storage()
    const job={platform,taskId:'doc-recover',access:'transient-oauth',markdown:'private-body'}
    const id=platform==='feishu'?'SampleDoc12345':'98765'
    const calls=[]
    const deliver=async(request,_,checkpoint)=>{
      calls.push([request.verifyOnly,request.receiptId])
      if(calls.length===1){
        await checkpoint(id)
        throw Error('未确认保存')
      }
      return {url:platform==='feishu'?'https://www.feishu.cn/docx/'+id:'https://www.yuque.com/go/doc/'+id+'/edit'}
    }
    for(const request of [job,{...job,confirmedNoDraft:true},job]){
      await startDelivery(request,origin,deliver)
      await new Promise(resolve=>setImmediate(resolve))
    }
    assert.deepEqual(calls,[[undefined,undefined],[true,id]])
    assert.doesNotMatch(JSON.stringify(values),/transient-oauth|private-body/)
  }
})

test('a Weibo ID survives interrupted content save and login recovery without a second create',async()=>{
  const values=storage()
  const job={platform:'weibo',taskId:'column-resume'}
  const id='530000000000123456'
  const key=['delivery',origin,job.platform,job.taskId].join(':')
  const calls=[]
  const reply={url:'https://card.weibo.com/article/v5/editor#/draft/'+id}
  const send=async (request,_,checkpoint)=>{
    calls.push([request.verifyOnly,request.receiptId])
    if(calls.length===1){
      await checkpoint(id)
      assert.equal(values[key].receiptId,id)
      assert.equal(values[key].needsCheck,true)
      throw Error('微博未确认保存，请核对草稿箱')
    }
    if(calls.length===2)throw Error('请登录微博后继续分发')
    return reply
  }
  for(const request of [job,{...job,verifyOnly:true},job,job]){
    await startDelivery(request,origin,send)
    await new Promise(resolve=>setImmediate(resolve))
  }
  assert.deepEqual(calls,[[undefined,undefined],[true,id],[true,id]])
  assert.deepEqual(await deliveryStatus(job,origin),{result:reply})
})

function storage(initial={}){
  const values={...initial}
  globalThis.chrome={storage:{local:{
    async get(key){return {[key]:values[key]}},
    async set(changes){Object.assign(values,changes)},
  }}}
  return values
}

test('51CTO restores a lost final receipt only for the same origin, task and accepted ID',async()=>{
  const job={platform:'51cto',taskId:'handoff'}
  const key='delivery:'+origin+':51cto:handoff'
  const url='https://blog.51cto.com/blogger/draft/4512'
  const copy={url,jobKey:key,attempt:'original',accepted:true}
  const saved=storage({'community:51cto:handoff':copy})
  const receipt={attempt:copy.attempt,result:{url}}
  assert.deepEqual(await deliveryStatus(job,origin),receipt)
  assert.deepEqual(await deliveryStatus(job,'http://127.0.0.1:5176'),{unknown:true})
  saved[key]={attempt:copy.attempt,pending:true}
  assert.deepEqual(await deliveryStatus(job,origin),receipt)
  saved[key].attempt='newer'
  assert.match((await deliveryStatus(job,origin)).result.error,/中断/)
  delete saved[key]
  copy.url='https://other.test/blogger/draft/4512'
  assert.deepEqual(await deliveryStatus(job,origin),{unknown:true})
  copy.url=url
  copy.accepted=false
  assert.deepEqual(await deliveryStatus(job,origin),{unknown:true})
})

test('an ID recorded under quota pressure survives a retry and clears its session backup',async()=>{
  const saved=storage(),backup={}
  const job={platform:'toutiao',taskId:'quota-id',html:'private-body',title:'private-title'}
  const key='delivery:'+origin+':toutiao:'+job.taskId
  const set=chrome.storage.local.set
  chrome.storage.session={
    get:async k=>({[k]:backup[k]}),set:async data=>Object.assign(backup,data),remove:async k=>{delete backup[k]}
  }
  const url='https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=123'
  await startDelivery(job,origin,async(_,report,checkpoint)=>{
    chrome.storage.local.set=async()=>{throw Error('QUOTA_BYTES')}
    await checkpoint('123')
    throw Error('核对失败')
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(saved[key].pending,true)
  assert.equal(backup[key].receiptId,'123')
  assert.doesNotMatch(JSON.stringify(backup),/private-/)
  assert.deepEqual((await deliveryStatus(job,origin)).result,{error:'核对失败',hasDraftId:true})
  chrome.storage.local.set=set
  await startDelivery({...job,confirmedNoDraft:true},origin,async req=>{
    assert.equal(req.verifyOnly,true)
    assert.equal(req.receiptId,'123')
    return {url}
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(backup,{})
  assert.equal(saved[key].result.url,url)
})

test('two callers share progress and retrieve the same saved receipt',async()=>{
  storage()
  let finish
  let count=0
  const draft={url:'https://cloud.tencent.com/developer/article/write-new?draftId=42'}
  const deliver=async(_,report)=>{
    count++
    report(84,'写入正文')
    return new Promise(resolve=>{finish=resolve})
  }
  await Promise.all([startDelivery(message,origin,deliver),startDelivery(message,origin,deliver)])
  assert.deepEqual(await deliveryStatus(message,origin),{progress:{percent:84,label:'写入正文'}})
  finish(draft)
  await new Promise(resolve=>setImmediate(resolve))
  await startDelivery(message,origin,deliver)
  assert.equal(count,1)
  assert.deepEqual(await deliveryStatus(message,origin),{result:draft})
})

test('active progress, failed attempts and retry receipts carry their own attempt ID',async()=>{
  storage()
  const job={...message,taskId:'attempts',attempt:'first'}
  await startDelivery(job,origin,async()=>{throw new Error('请登录')})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(await deliveryStatus(job,origin),{attempt:'first',result:{error:'请登录'}})
  const hold=Promise.withResolvers()
  const next={...job,attempt:'second'}
  await startDelivery(next,origin,async(_request,report)=>{report(75,'保存');return hold.promise})
  assert.deepEqual(await deliveryStatus(job,origin),{attempt:'second',progress:{percent:75,label:'保存'}})
  const draft={url:'https://cloud.tencent.com/developer/article/write-new?draftId=9'}
  hold.resolve(draft)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(await deliveryStatus(job,origin),{attempt:'second',result:draft})
})

for(const session of [true,false]){
  test('local quota failure after save keeps a usable link in '+(session?'session storage':'worker memory'),async()=>{
    const saved=storage()
    const job={...message,taskId:'quota-'+session,attempt:'one',html:'private-body',images:['private-image']}
    const key='delivery:'+origin+':tencent:'+job.taskId
    const backup={}
    if(session)chrome.storage.session={
      get:async k=>({[k]:backup[k]}),set:async data=>Object.assign(backup,data)
    }
    chrome.storage.local.set=async data=>{
      if(!data[key]?.pending)throw new Error('QUOTA_BYTES')
      Object.assign(saved,data)
    }
    let writes=0
    const result={url:'https://cloud.tencent.com/developer/article/write-new?draftId=1234'}
    const write=async()=>{writes++;return result}
    await startDelivery(job,origin,write)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(saved[key].pending,true)
    assert.equal(!!backup[key],session)
    assert.doesNotMatch(JSON.stringify(backup),/private-/)
    assert.deepEqual(await deliveryStatus(job,origin),{attempt:'one',result})
    chrome.storage.local.get=async()=>{throw new Error('unavailable')}
    await startDelivery({...job,attempt:'two',confirmedNoDraft:true},origin,write)
    assert.equal(writes,1)
    assert.deepEqual(await deliveryStatus(job,origin),{attempt:'one',result})
    await assert.rejects(startDelivery({...job,taskId:job.taskId+'-other'},origin,write),/无法读取分发回执/)
    assert.equal(writes,1)
  })
}

for(const session of [true,false]){
  test('a missing local marker cannot hide a confirmed '+(session?'session':'in-memory')+' draft or duplicate a retry',async()=>{
    const saved=storage()
    const job={...message,taskId:'missing-local-'+session,attempt:'first'}
    const key='delivery:'+origin+':tencent:'+job.taskId
    const backup={}
    if(session)chrome.storage.session={
      get:async k=>({[k]:backup[k]}),set:async data=>Object.assign(backup,data),
      remove:async k=>{delete backup[k]}
    }
    const put=chrome.storage.local.set
    chrome.storage.local.set=async data=>{
      if(!data[key]?.pending)throw Error('quota')
      await put(data)
    }
    const result={url:'https://cloud.tencent.com/developer/article/write-new?draftId=99'}
    let writes=0
    const submit=async()=>{writes++;return result}
    await startDelivery(job,origin,submit)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(saved[key].pending,true)
    delete saved[key]
    chrome.storage.local.set=put
    await startDelivery({...job,attempt:'retry',confirmedNoDraft:true},origin,submit)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(writes,1)
    assert.deepEqual(await deliveryStatus(job,origin),{attempt:'first',result})
    // A successful read repairs the local record without a second save.
    assert.equal(backup[key],undefined)
    assert.deepEqual(saved[key],{attempt:'first',result,needsCheck:false})
  })
}

test('a slow session restore cannot overwrite a newer confirmation and does not block other platforms',async()=>{
  const key='delivery:'+origin+':tencent:late-restore'
  const values=storage({[key]:{pending:true}})
  const checkpoint={receiptId:'42',needsCheck:true,result:{error:'等待核对'}}
  const saved={receiptId:'42',result:{url:'https://cloud.tencent.com/developer/article/write-new?draftId=42'}}
  const session={}
  chrome.storage.session={get:async()=>session,set:async data=>Object.assign(session,data),remove:async k=>{delete session[k]}}
  const put=chrome.storage.local.set
  chrome.storage.local.set=async()=>{throw Error('quota')}
  await saveCheckpoint(key,checkpoint)
  assert.deepEqual(session[key],checkpoint)
  let release
  chrome.storage.local.set=async data=>{
    if(data[key]===checkpoint)await new Promise(resolve=>{release=resolve})
    await put(data)
  }
  const restore=readJobRecord(key)
  await new Promise(resolve=>setImmediate(resolve))
  const finish=saveConfirmed(key,saved)
  const following=readJobRecord(key)
  await saveConfirmed('another',{mediaId:'7'})
  assert.equal(values.another.mediaId,'7')
  assert.deepEqual(values[key],{pending:true})
  release()
  assert.deepEqual(await restore,checkpoint)
  await finish
  assert.deepEqual(await following,saved)
  assert.deepEqual(values[key],saved)
  assert.deepEqual(session,{})
})

test('a failed session cleanup cannot roll back the next verification attempt',async()=>{
  const key='delivery:'+origin+':yuque:stale-checkpoint'
  const values=storage()
  const previous={attempt:'early',receiptId:'7',uploadHash:'old',result:{error:'上次中断'}}
  const next={attempt:'later',receiptId:'7',result:{error:'等待核对'}}
  const session={[key]:previous}
  chrome.storage.session={
    get:async()=>session,set:async data=>Object.assign(session,data),remove:async()=>{throw Error('busy')}
  }
  await saveCheckpoint(key,next)
  assert.deepEqual(await readJobRecord(key),next)
  assert.deepEqual(values[key],next)
  session[key]={...previous,receiptId:'8'}
  assert.deepEqual(await readJobRecord(key),next)
  assert.deepEqual(values[key],next)
})

test('a local read failure never promotes an older backup over a confirmed draft',async()=>{
  const key='wechat:'+origin+':stale-session'
  const values=storage({[key]:{mediaId:'77'}})
  const get=chrome.storage.local.get
  chrome.storage.local.get=async()=>{throw Error('busy')}
  chrome.storage.session={get:async()=>({[key]:{mediaId:'55'}})}
  assert.equal((await readJobRecord(key)).mediaId,'55')
  assert.equal(values[key].mediaId,'77')
  chrome.storage.local.get=get
  assert.equal((await readJobRecord(key)).mediaId,'77')
})

test('no draft is sent when the last available receipt store cannot be read',async()=>{
  storage()
  chrome.storage.session={get:async()=>{throw Error('offline')}}
  let writes=0
  await assert.rejects(startDelivery({...message,taskId:'missing-both'},origin,async()=>{writes++}),/无法读取分发回执/)
  assert.equal(writes,0)
})

test('a WeChat media ID survives a local quota error and prevents an explicit second save',async()=>{
  const job={taskId:'wx-quota',attempt:'wx-original'}
  const key='wechat:'+origin+':'+job.taskId
  const saved=storage({[key]:{uncertain:true,error:'核对公众号草稿箱'}})
  chrome.storage.local.set=async()=>{throw new Error('quota')}
  const record={mediaId:'467',attempt:job.attempt}
  await saveConfirmed(key,record)
  const expected={attempt:job.attempt,result:{mediaId:'467'}}
  assert.deepEqual(await wechatJobStatus(job.taskId,origin),expected)
  startWechatJob({...job,confirmedNoDraft:true,attempt:'second'},origin)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(saved[key].uncertain,true)
  assert.deepEqual(await wechatJobStatus(job.taskId,origin),expected)
})

test('failed durable pre-submit marker prevents any remote write',async()=>{
  storage()
  chrome.storage.local.set=async()=>{throw new Error('quota')}
  let writes=0
  const job={...message,taskId:'no-marker',attempt:'initial'}
  await assert.rejects(startDelivery(job,origin,async()=>{writes++}),/quota/)
  assert.equal(writes,0)
  assert.deepEqual(await deliveryStatus(job,origin),{unknown:true})
})

test('a failed error log does not lock out read-only recovery after storage is restored',async()=>{
  const saved=storage()
  const job={...message,taskId:'log-failed',attempt:'first'}
  const key='delivery:'+origin+':tencent:'+job.taskId
  const put=chrome.storage.local.set
  chrome.storage.local.set=async data=>{
    if(!data[key].pending)throw new Error('quota')
    await put(data)
  }
  let writes=0
  const submit=async()=>{writes++;throw new Error('核对草稿箱')}
  await startDelivery(job,origin,submit)
  await new Promise(resolve=>setImmediate(resolve))
  assert.match((await deliveryStatus(job,origin)).result.error,/回执/)
  await startDelivery(job,origin,submit)
  assert.equal(writes,1)
  assert.equal(saved[key].pending,true)
  chrome.storage.local.set=put
  await startDelivery({...job,attempt:'check',verifyOnly:true},origin,async request=>{
    assert.equal(request.verifyOnly,true)
    return {url:'https://cloud.tencent.com/developer/article/write-new?draftId=37'}
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await deliveryStatus(job,origin)).attempt,'check')
  assert.match(saved[key].result.url,/draftId=37$/)
  assert.equal(writes,1)
})

test('InfoQ heading-only repair cannot turn into an empty-body or image repair after a stale receipt',async()=>{
  const job={...message,platform:'infoq',repair:true,headingsOnly:true}
  const key='delivery:'+origin+':infoq:test-task'
  const records=storage()
  let calls=0
  const deliver=async req=>{
    calls++
    assert.equal(req.emptyOnly,false)
    return {url:'https://xie.infoq.cn/draft/123'}
  }
  for(const error of ['InfoQ 原稿仅有标题，正文为空，请核对草稿箱','重开草稿后图片数量不符（0/2），请核对草稿箱']){
    records[key]={result:{error},needsCheck:true}
    await assert.rejects(startDelivery(job,origin,deliver),/标题修复回执/)
    assert.equal(records[key].result.error,error)
  }
  records[key]={result:{error:'重开草稿后标题数量不符（1/2），请核对草稿箱'},needsCheck:true}
  await assert.rejects(startDelivery({...job,imagesOnly:true},origin,deliver),/标题修复回执/)
  await startDelivery(job,origin,deliver,{waitForResult:true})
  assert.equal(calls,1)
})

test('InfoQ file-only repair requires the latest zero-image receipt and every original picture slot',async()=>{
  const job={...message,platform:'infoq',repair:true,imagesOnly:true,html:'<img src="same"><p>文字</p><img src="same">'}
  const key='delivery:'+origin+':infoq:test-task'
  const records=storage()
  let calls=0
  const deliver=async req=>{
    assert.equal(req.imagesOnly,true)
    calls++
    return {url:'https://xie.infoq.cn/draft/123'}
  }
  for(const error of ['标题数量不符','图片数量不符（1/2）','图片数量不符（0/3）']){
    records[key]={result:{error},needsCheck:true}
    await assert.rejects(startDelivery(job,origin,deliver),/配图回执/)
  }
  records[key]={result:{error:'重开草稿后已确认尾部配图（1/2），请核对草稿箱'},needsCheck:true}
  await assert.rejects(startDelivery({...job,expectedSuffix:0},origin,deliver),/配图回执/)
  records[key]={result:{error:'重开草稿后图片数量不符（0/2），请核对草稿箱'},needsCheck:true}
  await assert.rejects(startDelivery({...job,repair:false},origin,deliver),/配图回执/)
  assert.equal(calls,0)
  await startDelivery(job,origin,deliver)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1)
  await assert.rejects(startDelivery(job,origin,deliver),/配图回执/)
})

test('repair requires an existing failed receipt and is never combined with verification or new creation',async()=>{
  const job={...message,platform:'infoq',repair:true}
  const key='delivery:'+origin+':infoq:test-task'
  const records=storage()
  let calls=0
  const deliver=async req=>{
    assert.ok(req.repair)
    calls++
    return {url:'https://xie.infoq.cn/draft/123'}
  }
  await assert.rejects(startDelivery(job,origin,deliver),/回执/)
  records[key]={result:{error:'标题数量不符，请核对草稿箱'},needsCheck:true}
  for(const flag of ['verifyOnly','confirmedNoDraft','openOnly']){
    await assert.rejects(startDelivery({...job,[flag]:true},origin,deliver),/回执/)
  }
  assert.equal(calls,0)
  await startDelivery(job,origin,deliver)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1)
  await assert.rejects(startDelivery(job,origin,deliver),/回执/)
  assert.equal(calls,1)
})

test('interrupted and uncertain saves require verification or explicit confirmation',async()=>{
  const key='delivery:'+origin+':tencent:test-task'
  storage({[key]:{pending:true}})
  let count=0
  const missing='未收到草稿编号，请核对平台草稿箱'
  const deliver=async()=>{count++;throw new Error(missing)}
  await startDelivery(message,origin,deliver)
  assert.equal(count,0)
  assert.match((await deliveryStatus(message,origin)).result.error,/已中断/)
  await startDelivery({...message,verifyOnly:true},origin,deliver)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await deliveryStatus(message,origin)).result.error,missing)
  await startDelivery(message,origin,deliver)
  assert.equal(count,1)
  await startDelivery({...message,confirmedNoDraft:true},origin,deliver)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(count,2)
})

test('an unsupported read-only lookup never starts a writer',async()=>{
  storage()
  let writes=0
  await assert.rejects(startDelivery({...message,platform:'csdn',verifyOnly:true},origin,()=>{writes++}),/核对/)
  assert.equal(writes,0)
})

for(const [platform,id,url] of [
  ['juejin','7717873434253230114','https://juejin.cn/editor/drafts/7717873434253230114'],
  ['tencent','test_42','https://cloud.tencent.com/developer/article/write-new?draftId=test_42'],
  ['primebot','abc_33','https://dev.primebot.com/submit/article?source=learn&edit=abc_33'],
  ['toutiao','LOCAL1234567890123','https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=LOCAL1234567890123'],
  ['bilibili','377','https://member.bilibili.com/platform/upload/text/edit?aid=377'],
  ['weibo','711','https://card.weibo.com/article/v5/editor#/draft/711']
]){
  test(platform+' checkpoints before readback and recovers after restart without creating again',async()=>{
    const job={platform,taskId:platform+'-resume',attempt:'one',html:'private-text',images:['private-image']}
    const key=['delivery',origin,platform,job.taskId].join(':')
    const local=storage()
    const coverUri=platform==='toutiao'?'test-cover':undefined
    const snapshot=Promise.withResolvers(),resume=Promise.withResolvers()
    let writes=0
    await startDelivery(job,origin,async(request,report,checkpoint)=>{
      writes++
      assert.equal(request.verifyOnly,undefined)
      await checkpoint(id,coverUri)
      snapshot.resolve(structuredClone(local[key]))
      await resume.promise
      throw Error('回读暂时失败')
    })
    const record=await snapshot.promise
    assert.equal(record.receiptId,id)
    assert.equal(record.coverUri,coverUri)
    assert.doesNotMatch(JSON.stringify(record),/private-/)
    resume.resolve()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal((await deliveryStatus(job,origin)).result.hasDraftId,true)
    // Simulate restart with only the checkpoint written before verification.
    local[key]=record
    const attempts=[]
    const verify=async request=>{
      if(!request.verifyOnly)writes++
      assert.equal(local[key].attempt,request.attempt)
      assert.equal(local[key].receiptId,id)
      attempts.push([request.receiptId,request.coverUri])
      if(attempts.length===1)return {url:url+'1'}
      return {url}
    }
    await startDelivery({...job,attempt:'two',confirmedNoDraft:true,receiptId:'wrong'},origin,verify)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(local[key].receiptId,id)
    assert.equal(local[key].coverUri,coverUri)
    assert.match(local[key].result.error,/草稿编号/)
    await startDelivery({...job,attempt:'three',verifyOnly:true},origin,verify)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(writes,1)
    assert.deepEqual(attempts,[[id,coverUri],[id,coverUri]])
    assert.equal((await deliveryStatus(job,origin)).result.url,url)
  })
}

test('a Baijiahao job with a receipt cannot create a duplicate even from an older retry button',async()=>{
  const job={platform:'baijiahao',taskId:'existing'}
  const id='1880000000000000001'
  storage({['delivery:'+origin+':baijiahao:existing']:{needsCheck:true,receiptId:id,result:{error:'内容待核对'}}})
  let calls=0
  await startDelivery({...job,confirmedNoDraft:true},origin,async request=>{
    calls++
    assert.equal(request.verifyOnly,true)
    assert.equal(request.receiptId,id)
    return {url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+id}
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1)
  assert.ok((await deliveryStatus(job,origin)).result.url.endsWith(id))
})

test('only legacy receipts from the same platform can supply a stored ID',async()=>{
  const job={platform:'primebot',taskId:'legacy-id'}
  const key='delivery:'+origin+':primebot:legacy-id'
  const saved=storage()
  for(const error of ['请求失败。草稿编号 ABC。','头条号未确认保存，请先核对平台草稿箱。草稿编号 123。请登录头条号',
    '启元未确认保存结果，请先核对平台草稿箱。草稿编号 ../other。标题未载入']){
    saved[key]={result:{error}}
    assert.equal((await deliveryStatus(job,origin)).result.hasDraftId,undefined)
  }
  saved[key]={result:{error:'启元未确认保存结果，请先核对平台草稿箱。草稿编号 ABC。标题未载入'}}
  assert.equal((await deliveryStatus(job,origin)).result.hasDraftId,true)
  const url='https://dev.primebot.com/submit/article?source=learn&edit=ABC'
  await startDelivery({...job,confirmedNoDraft:true},origin,async req=>{
    assert.equal(req.verifyOnly,true)
    assert.equal(req.receiptId,'ABC')
    return {url}
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(saved[key].result.url,url)
})

test('Primebot verifies only the draft from the stored receipt, even after a failed lookup',async()=>{
  const job={platform:'primebot',taskId:'test-primebot'}
  const key='delivery:'+origin+':primebot:test-primebot'
  const values=storage({[key]:{result:{error:'请核对平台草稿箱'},needsCheck:true,receiptId:'abc123'}})
  let attempts=0
  const verify=async request=>{
    assert.equal(request.verifyOnly,true)
    assert.equal(request.receiptId,'abc123')
    if (++attempts===1) throw new Error('登录已过期')
    return {url:'https://dev.primebot.com/submit/article?edit=abc123'}
  }
  await startDelivery({...job,verifyOnly:true,receiptId:'other'},origin,verify)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(values[key].receiptId,'abc123')
  await startDelivery({...job,verifyOnly:true},origin,verify)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await deliveryStatus(job,origin)).result.url,'https://dev.primebot.com/submit/article?edit=abc123')
})

test('Baijiahao retains a saved URL during verification, then clears the warning without a second save',async()=>{
  const job={platform:'baijiahao',taskId:'readback'}
  const key='delivery:'+origin+':baijiahao:readback'
  const id='1234567890123456789',url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+id
  const values=storage()
  const partial={url,verificationWarning:'标题暂未就绪'}
  await startDelivery(job,origin,async(_request,_report,checkpoint)=>{
    await checkpoint(id,partial)
    assert.equal(values[key].result.url,url)
    return partial
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(values[key].receiptId,id)
  await startDelivery({...job,confirmedNoDraft:true},origin,async()=>assert.fail('no retry after receipt'))
  assert.deepEqual(await deliveryStatus(job,origin),{result:partial})
  await startDelivery({...job,verifyOnly:true},origin,async request=>{
    assert.equal(request.receiptId,id)
    assert.equal(request.verifyOnly,true)
    return {url}
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(await deliveryStatus(job,origin),{result:{url}})
})

test('Baijiahao readback keeps the last editor receipt on errors and recovers an older URL-only receipt',async()=>{
  const job={platform:'baijiahao',taskId:'cover-check',verifyOnly:true}
  const key='delivery:'+origin+':baijiahao:cover-check'
  const id='9876543210987654321',url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+id
  const saved={url,numbered:true,verificationWarning:'标题暂未就绪'}
  const values=storage({[key]:{result:saved}})
  await startDelivery(job,origin,async request=>{
    assert.equal(request.receiptId,id)
    assert.equal(request.savedCoverPlacement,undefined)
    assert.equal(request.numbered,true)
    throw new Error('编辑器加载超时')
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(values[key].result,{...saved,verificationWarning:'编辑器加载超时'})
  assert.equal(values[key].receiptId,id)
  await startDelivery(job,origin,async()=>({url:url+'1'}))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(values[key].result.url,url)
  await startDelivery(job,origin,async()=>({url,numbered:true}))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(values[key].result,{url,numbered:true})
  assert.equal(values[key].receiptId,id)
  await startDelivery(job,origin,async()=>assert.fail('already verified'))
})

for(const platform of ['weibo','bilibili','toutiao','baijiahao']){
  test(platform+' binds image order to the stored receipt, discards malformed and caller-supplied proofs',async()=>{
    const state=storage()
    const id='7412345678000000011',hash='a'.repeat(64)
    const url={
      weibo:'https://card.weibo.com/article/v5/editor#/draft/',
      bilibili:'https://member.bilibili.com/platform/upload/text/edit?aid=',
      toutiao:'https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=',
      baijiahao:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='
    }[platform]+id
    const job={platform,taskId:'picture-proof',mediaDigest:'c'.repeat(64)}
    const key='delivery:'+origin+':'+platform+':'+job.taskId
    const run=(options,handler)=>startDelivery({...job,...options},origin,handler,{waitForResult:true})
    let writes=0
    await run({},async(request,_,checkpoint)=>{
      assert.equal(request.mediaDigest,undefined)
      writes++
      if(platform==='baijiahao'){
        await checkpoint.beforeSave(hash)
        assert.equal(state[key].pending,true)
        assert.equal(state[key].mediaDigest,hash)
        await checkpoint(id,{url,verificationWarning:'正文未读回'})
        return {url,verificationWarning:'正文未读回'}
      }
      await checkpoint(id,undefined,hash)
      throw Error('未确认保存，请核对草稿箱')
    })
    assert.equal(state[key].receiptId,id)
    assert.equal(state[key].mediaDigest,hash)
    const verify={verifyOnly:true,receiptId:'55',mediaDigest:'4'.repeat(64)}
    state[key].mediaDigest='https://cdn.example.org/photo?signature=must-not-appear'
    await assert.rejects(run(verify,async()=>assert.fail('invalid proof must not get to the adapter')),/配图校验记录不完整/)
    state[key].mediaDigest=hash
    const received=[]
    for(const fail of [true,false]){
      await run(verify,async request=>{
        received.push([request.receiptId,request.mediaDigest,request.verifyOnly])
        if(fail)throw Error('未读到图片')
        return {url}
      })
      assert.equal(state[key].mediaDigest,fail?hash:undefined)
    }
    assert.equal(writes,1)
    assert.deepEqual(received,[[id,hash,true],[id,hash,true]])
    assert.equal(state[key].result.url,url)
    assert.ok(!state[key].result.verificationWarning)
  })
}

test('Baijiahao refuses to submit an illustrated article if the pre-save digest cannot be persisted',async()=>{
  const local=storage()
  const task={platform:'baijiahao',taskId:'presave-full'}
  const key='delivery:'+origin+':baijiahao:presave-full'
  const save=chrome.storage.local.set
  chrome.storage.local.set=async row=>{
    if(row[key]?.pending&&row[key].mediaDigest)throw Error('quota')
    await save(row)
  }
  let writes=0
  await startDelivery(task,origin,async(_,report,checkpoint)=>{
    await checkpoint.beforeSave('c'.repeat(64))
    writes++
  },{waitForResult:true})
  assert.equal(writes,0)
  assert.match(local[key].result.error,/未提交草稿/)
})

test('Baijiahao ignores stored cover-only issues without opening an editor',async()=>{
  const job={platform:'baijiahao',taskId:'legacy',verifyOnly:true}
  const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=12345'
  storage({['delivery:'+origin+':baijiahao:legacy']:{result:{url,coverPlacement:'editor',coverWarning:'旧封面'}}})
  assert.deepEqual(await deliveryStatus(job,origin),{result:{url}})
  await startDelivery(job,origin,async()=>assert.fail('no editor needed'))
  assert.deepEqual(await deliveryStatus(job,origin),{result:{url}})
})
