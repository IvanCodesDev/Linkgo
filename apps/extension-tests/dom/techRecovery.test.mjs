import test from 'node:test'
import assert from 'node:assert/strict'
import {identityStatus} from '../../extension/accountStatus.js'
import {techSites} from '../../extension/techSites.mjs'
import {techDraft} from '../../extension/techDraft.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {simulate,doc,platforms,ids,addresses,urls,owner,readRoute,saveRoute,png,gif,title} from './techHarness.mjs'

const {deliver,taskImages,taskBodies,retryableTargets,recoverDelivery}=await import('../../studio/src/sendDraft.ts')
const {syncDetachedDelivery}=await import('../../studio/src/deliveryReceipts.ts')
const {readTasks,saveTask,uncertainSave,receiptMessages}=await import('../../studio/src/tasks.ts')

for(const platform of platforms){
  test(platform+' — a worker restart during upload can retry, a restart during save must check first',async t=>{
    const {state,storage}=simulate(t,platform)
    const task=doc(platform)
    const marker='linkgoasset'+'8'.repeat(32)
    const key=['delivery',location.origin,platform,task.id].join(':')
    const msg={platform,taskId:task.id,title,attempt:crypto.randomUUID(),images:[{source:png,marker}],
      html:'<p>样本<img src="'+marker+'"></p>',markdown:'样本 ![图]('+marker+')'}
    let preparing,saving
    state.onRequest=req=>{
      if(req.method==='GET')return
      if(req.pathname===saveRoute[platform])saving=structuredClone(storage[key])
      else preparing??=structuredClone(storage[key])
    }
    state.failImage=1
    await startDelivery(msg,location.origin,techDraft,{waitForResult:true})
    assert.equal(state.saves,0)
    // Discard the later response, retaining only storage as it was while
    // the worker awaited the image request. No progress event is evidence.
    assert.ok(preparing)
    storage[key]=preparing
    const first=await deliveryStatus(msg,location.origin)
    const retry={state:'error',message:first.result.error}
    assert.equal(first.attempt,msg.attempt)
    assert.match(retry.message,/未提交草稿/)
    assert.equal(uncertainSave(platform,retry),false)
    assert.deepEqual(retryableTargets({...task,[platform]:retry}),[platform])
    const second={...msg,attempt:crypto.randomUUID()}
    state.timeout=true
    await startDelivery(second,location.origin,techDraft,{waitForResult:true})
    assert.equal(state.saves,1)
    assert.ok(saving)
    storage[key]=saving
    const lost=await deliveryStatus(second,location.origin)
    const check={state:'error',message:lost.result.error}
    assert.equal(lost.attempt,second.attempt)
    assert.match(check.message,/核对平台草稿箱/)
    assert.equal(uncertainSave(platform,check),true)
    assert.deepEqual(retryableTargets({...task,[platform]:check}),[])
    const requests=state.requests.length
    await startDelivery({...msg,attempt:crypto.randomUUID()},location.origin,techDraft,{waitForResult:true})
    assert.equal(state.requests.length,requests)
    assert.equal(state.saves,1)
  })
}

for(const platform of platforms){
  test(platform+' — a delayed pre-save receipt resolves a lost response in both history and manual checks',async t=>{
    const {storage,state,sent}=simulate(t,platform)
    for(const manual of [false,true]){
      const task=doc(platform)
      const attempt=crypto.randomUUID()
      task[platform]={state:'error',reason:'receipt',message:receiptMessages.lostConnection,receiptAttempt:attempt}
      await saveTask(task)
      const key=['delivery',location.origin,platform,task.id].join(':')
      storage[key]={attempt,pending:true,stage:'preparing'}
      const [pending]=await readTasks(task.id)
      assert.equal(uncertainSave(platform,pending[platform]),true)
      if(manual)await recoverDelivery(pending,platform)
      else await syncDetachedDelivery(pending,platform)
      const [resumable]=await readTasks(task.id)
      assert.match(resumable[platform].message,/未提交草稿/)
      assert.equal(uncertainSave(platform,resumable[platform]),false)
      assert.deepEqual(retryableTargets(resumable),[platform])
    }
    assert.equal(state.requests.length,0)
    assert.equal(sent.length,0)
  })
}

test('a stale or unsigned interruption never removes a newer check or an existing draft ID',async t=>{
  const {storage,state,sent}=simulate(t,'cnblogs')
  const task=doc('cnblogs')
  const attempt=crypto.randomUUID()
  const key=['delivery',location.origin,'cnblogs',task.id].join(':')
  task.cnblogs={state:'error',reason:'receipt',message:receiptMessages.stalled,receiptAttempt:attempt}
  await saveTask(task)
  const [pending]=await readTasks(task.id)
  storage[key]={attempt:'old',pending:true,stage:'preparing'}
  await assert.rejects(syncDetachedDelivery(pending,'cnblogs'),/未收到任务回执/)
  const error='博客园分发准备已中断，未提交草稿，请重试此平台'
  storage[key]={attempt,result:{error,beforeSaveAttempt:'other'}}
  await assert.rejects(syncDetachedDelivery(pending,'cnblogs'),/格式无效/)
  storage[key]={attempt,result:{error}}
  await syncDetachedDelivery(pending,'cnblogs')
  const [guarded]=await readTasks(task.id)
  assert.equal(guarded.cnblogs.checkFirst,true)
  assert.deepEqual(retryableTargets(guarded),[])
  storage[key]={attempt,pending:true,stage:'preparing',receiptId:ids.cnblogs}
  assert.match((await deliveryStatus({platform:'cnblogs',taskId:task.id},location.origin)).result.error,/核对平台草稿箱/)
  storage[key]={attempt,pending:true,stage:'preparing',needsCheck:true}
  assert.match((await deliveryStatus({platform:'cnblogs',taskId:task.id},location.origin)).result.error,/核对平台草稿箱/)
  assert.equal(state.requests.length,0)
  assert.equal(sent.length,0)
})

for(const platform of platforms){
  test(platform+' — recover a worker-only receipt after losing all local image and formula access',async t=>{
    const {state,sent,storage}=simulate(t,platform)
    const task=doc(platform)
    state.stale=true
    state.dropId=true
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [lost]=await readTasks(task.id)
    assert.equal(lost[platform].state,'error')
    assert.notEqual(lost[platform].reason,'draftId')
    assert.ok(Object.values(storage).some(v=>v.receiptId===ids[platform]&&v.bodyDigest))
    state.stale=false
    state.dropId=false
    const before=state.requests.length
    let touched=0
    const unavailable=async()=>{touched++;throw Error('本地文件已清理')}
    await deliver(lost,platform,{mode:'verify'},unavailable,unavailable)
    const [restored]=await readTasks(task.id)
    assert.equal(touched,0)
    assert.equal(restored[platform].state,'created')
    assert.equal(restored[platform].url,addresses[platform])
    assert.equal(restored[platform].coverPlacement,platform==='cnblogs'?'firstImage':'native')
    assert.equal(sent.length,2)
    assert.equal(sent[1].verifyOnly,true)
    assert.deepEqual(sent[1].images,[])
    assert.equal(sent[1].markdown,'')
    assert.equal(sent[1].html,'')
    assert.equal(state.saves,1)
    assert.ok(state.requests.slice(before).every(r=>r.method==='GET'))
    assert.equal(Object.keys(storage).filter(k=>k.startsWith('linkgo:uploads:')).length,0)
  })
}

function imageMessage(platform){
  const marker='linkgoasset'+'4'.repeat(32)
  const taskId=crypto.randomUUID()
  const message={platform,taskId,title,attempt:crypto.randomUUID(),images:[{source:png,marker}],
    html:'<p>插图<img src="'+marker+'"></p>',markdown:'插图 ![图]('+marker+')'}
  const key=['delivery',location.origin,platform,taskId].join(':')
  const send=(patch={})=>startDelivery({...message,...patch},location.origin,techDraft,{waitForResult:true})
  const status=()=>deliveryStatus(message,location.origin)
  return {message,key,send,status}
}

function pairOfImages(message){
  const next='linkgoasset'+'c'.repeat(32)
  return {images:[...message.images,{source:gif,marker:next}],html:message.html+'<p><img src="'+next+'"></p>',
    markdown:message.markdown+'\n\n![第二张]('+next+')'}
}

for(const platform of platforms){
  test(platform+' — different bytes returning the same object stop before submission and can recover',async t=>{
    const {state}=simulate(t,platform)
    const {message,send,status}=imageMessage(platform)
    const pair=pairOfImages(message)
    const first=urls[platform],second=first.replace('.png','-second.gif')
    state.images=[first,first,second]
    await send(pair)
    assert.equal(state.saves,0)
    assert.match((await status()).result.error,/2\/2.*地址重复/)
    assert.equal(state.uploads,2)
    await send({...pair,attempt:crypto.randomUUID()})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.uploads,3)
    assert.equal(state.saves,1)
    assert.ok(JSON.stringify(state.form).includes(second))
  })
}

test('modelscope — a renewed signature cannot reuse a previous PUT path, even on retry',async t=>{
  const {state,storage}=simulate(t,'modelscope')
  const {message,send,status}=imageMessage('modelscope')
  const pair=pairOfImages(message)
  state.images=[urls.modelscope,urls.modelscope.replace('.png','-second.gif')]
  state.repeatGrant=true
  for(let i=0;i<2;i++){
    await send({...pair,attempt:crypto.randomUUID()})
    assert.equal(state.uploads,1)
    assert.equal(state.saves,0)
    assert.match((await status()).result.error,/2\/2.*重复/)
    assert.doesNotMatch(JSON.stringify(storage),/never-persist|oss-cn-hangzhou/)
  }
  state.repeatGrant=false
  await send({...pair,attempt:crypto.randomUUID()})
  assert.equal((await status()).result.url,addresses.modelscope)
  assert.equal(state.saves,1)
  assert.equal(state.uploads,2)
})

for(const platform of platforms){
  test(platform+' — concurrent clicks before storage confirms the save boundary cannot open a second writer',async t=>{
    const {state,storage}=simulate(t,platform)
    const {message,key,send,status}=imageMessage(platform)
    const disk=chrome.storage.local
    const write=disk.set
    const locked=Promise.withResolvers(),release=Promise.withResolvers()
    let suspended=false
    t.mock.method(disk,'set',async changes=>{
      if(changes[key]?.pending&&!changes[key].stage&&!suspended){
        suspended=true
        locked.resolve()
        await release.promise
      }
      return write(changes)
    })
    const first=send()
    try{
      await Promise.race([locked.promise,first.then(()=>assert.fail('save boundary missing'))])
      assert.equal(storage[key].stage,'preparing')
      assert.equal(state.saves,0)
      await Promise.all([send(),send({attempt:crypto.randomUUID(),confirmedNoDraft:true}),send({verifyOnly:true})])
      const pending=await status()
      assert.equal(pending.attempt,message.attempt)
      assert.ok(pending.progress)
      assert.equal(state.saves,0)
    }finally{release.resolve();await first}
    assert.equal((await status()).result.url,addresses[platform])
    await send({attempt:crypto.randomUUID(),confirmedNoDraft:true})
    assert.equal(state.uploads,1)
    assert.equal(state.saves,1)
    assert.equal(state.reads,1)
  })

  test(platform+' — quota failure closing the pre-save marker never sends the post and can resume',async t=>{
    const {state,storage}=simulate(t,platform)
    const {key,send,status}=imageMessage(platform)
    const disk=chrome.storage.local
    const write=disk.set
    let full=false
    t.mock.method(disk,'set',async changes=>{
      if(changes[key]?.pending&&!changes[key].stage)full=true
      if(full)throw Error('QUOTA_BYTES')
      return write(changes)
    })
    await send()
    assert.equal(full,true)
    assert.equal(storage[key].stage,'preparing')
    assert.equal(state.uploads,1)
    assert.equal(state.saves,0)
    assert.match((await status()).result.error,/未提交草稿/)
    disk.set.mock.restore()
    await send({attempt:crypto.randomUUID()})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.uploads,1)
    assert.equal(state.saves,1)
  })

  test(platform+' — after storage fills during a save, a session receipt prevents duplicate drafts and repairs storage',async t=>{
    const {state,storage}=simulate(t,platform)
    const {key,send,status}=imageMessage(platform)
    const disk=chrome.storage.local,session={}
    chrome.storage.session={set:async row=>Object.assign(session,structuredClone(row)),get:async k=>({[k]:session[k]}),
      remove:async k=>{delete session[k]}}
    const write=disk.set
    t.mock.method(disk,'set',async changes=>{
      if(changes[key]&&state.saves)throw Error('QUOTA_BYTES')
      return write(changes)
    })
    await send()
    assert.equal(storage[key].pending,true)
    assert.equal(storage[key].stage,undefined)
    assert.equal(session[key].result.url,addresses[platform])
    assert.doesNotMatch(JSON.stringify(session),/插图|data:image|signature|linkgoasset/)
    assert.equal((await status()).result.url,addresses[platform])
    disk.set.mock.restore()
    await send({attempt:crypto.randomUUID(),confirmedNoDraft:true})
    assert.equal(storage[key].result.url,addresses[platform])
    assert.equal(session[key],undefined)
    assert.equal(state.saves,1)
    assert.equal(state.uploads,1)
  })

  test(platform+' — a switched account discards uncertain image links but keeps the original owner binding',async t=>{
    const {state,storage}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    const wrong=urls[platform].replace('.png','-during-switch.png')
    state.images=[wrong,urls[platform]]
    let beforeRecheck
    state.onRequest=req=>{
      if(req.method!=='GET')state.owner=202
      if(req.method==='GET'&&state.uploads)beforeRecheck=JSON.stringify(storage)
    }
    await send()
    assert.match((await status()).result.error,/账号已切换/)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,1)
    assert.doesNotMatch(beforeRecheck,/during-switch/)
    assert.ok(!JSON.stringify(storage).includes('during-switch'))
    assert.ok(Object.keys(storage).some(key=>key.startsWith('linkgo:owner:')))
    state.onRequest=undefined
    await send({attempt:crypto.randomUUID()})
    assert.match((await status()).result.error,/账号已切换/)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,1)
    state.owner=101
    await send({attempt:crypto.randomUUID()})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.saves,1)
    assert.equal(state.uploads,2)
    assert.ok(!JSON.stringify(state.form).includes('during-switch'))
  })
}

for(const platform of platforms){
  test(platform+' — a long preparation rechecks ownership before sending more image bytes',async t=>{
    const {state,storage}=simulate(t,platform)
    const {message,send,status}=imageMessage(platform)
    const start=Date.now()
    t.mock.method(Date,'now',()=>start+(state.uploads?35000:0))
    const two='linkgoasset'+'b'.repeat(32)
    const second={images:[...message.images,{source:gif,marker:two}],html:message.html+'<p><img src="'+two+'"></p>',
      markdown:message.markdown+'\n\n![二]('+two+')'}
    state.onRequest=req=>{if(req.method!=='GET')state.owner=202}
    await send(second)
    assert.match((await status()).result.error,/账号已切换/)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,1)
    assert.ok(!JSON.stringify(storage).includes(urls[platform]))
  })

  test(platform+' — an upload error while changing accounts cannot poison the next retry',async t=>{
    const {state,storage}=simulate(t,platform)
    const {message,send,status}=imageMessage(platform)
    const two='linkgoasset'+'a'.repeat(32)
    const pair={images:[...message.images,{source:gif,marker:two}],html:message.html+'<p><img src="'+two+'"></p>',
      markdown:message.markdown+'\n\n![二]('+two+')'}
    const other=urls[platform].replace('.png','-unconfirmed.png')
    state.images=[other,null,urls[platform],urls[platform].replace('.png','-second.gif')]
    state.failImage=2
    state.onRequest=req=>{if(req.method!=='GET')state.owner=202}
    await send(pair)
    assert.match((await status()).result.error,/账号已切换/)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,2)
    assert.ok(!JSON.stringify(storage).includes(other))
    state.onRequest=undefined
    state.owner=101
    await send({...pair,attempt:crypto.randomUUID()})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.uploads,4)
    assert.equal(state.saves,1)
    assert.ok(!JSON.stringify(state.form).includes(other))
  })
}

function fault(code,headers={}){
  return Response.json({}, {status:code,headers})
}

for(const platform of platforms){
  test(platform+' — transient first-party account failures retry just the read, not the upload or save',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    const account=techSites[platform].account
    let probes=0,permissions=0
    state.intercept=req=>{
      if(req.pathname===account&&++probes===1)return fault(503)
      if(req.pathname==='/llm/blogs/user/permission'&&++permissions===1)return fault(504)
    }
    await send()
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(probes,3)
    assert.equal(permissions,platform==='aistudio'?2:0)
    assert.equal(state.uploads,1)
    assert.equal(state.saves,1)
  })

  test(platform+' — a timeout confirming the owner is retried before a single post',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    let probes=0
    state.intercept=req=>{
      if(req.pathname===techSites[platform].account&&++probes===2)
        throw new DOMException('local test timeout','TimeoutError')
    }
    await send()
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(probes,3)
    assert.equal(state.uploads,1)
    assert.equal(state.saves,1)
  })

  test(platform+' — rate limits, access denials and Retry-After never cause an immediate second check',async t=>{
    const {state}=simulate(t,platform)
    for(const code of [403,429,451,503]){
      const {send,status}=imageMessage(platform)
      const count=state.requests.length
      state.intercept=()=>fault(code,code===503?{'Retry-After':'90'}:{})
      await send()
      assert.equal(state.requests.length,count+1)
      const error=(await status()).result.error
      assert.match(error,code===403||code===451?/拒绝|权限/:/频繁|稍后/)
      assert.equal(uncertainSave(platform,{state:'error',message:error}),false)
    }
    assert.equal(state.saves,0)
    assert.equal(state.uploads,0)
  })

  test(platform+' — readback respects the server cooldown and keeps the one original draft ID',async t=>{
    const {state}=simulate(t,platform)
    for(const code of [403,429,451,503]){
      const {send,status}=imageMessage(platform)
      const before=state.saves
      let reads=0
      state.intercept=req=>{
        if(req.pathname===readRoute[platform]+ids[platform]){
          reads++
          return fault(code,code===503?{'Retry-After':'90'}:{})
        }
      }
      await send()
      assert.equal(reads,1)
      const pending=await status()
      assert.equal(pending.result.hasDraftId,true)
      assert.match(pending.result.error,/草稿编号/)
      assert.match(pending.result.error,code===403||code===451?/拒绝|权限/:/频繁|稍后/)
      const done=state.requests.length
      state.intercept=undefined
      await send({verifyOnly:true,attempt:crypto.randomUUID()})
      assert.equal((await status()).result.url,addresses[platform])
      assert.ok(state.requests.slice(done).every(r=>r.method==='GET'))
      assert.equal(state.saves,before+1)
    }
  })

  test(platform+' — a gateway timeout at the draft POST is never replayed, even with Retry-After',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    let posts=0
    state.intercept=req=>{
      if(req.pathname===saveRoute[platform]&&req.method==='POST'){
        posts++
        return fault(504,{'Retry-After':'1'})
      }
    }
    await send()
    assert.equal(posts,1)
    assert.match((await status()).result.error,/核对草稿箱/)
    await send({attempt:crypto.randomUUID()})
    assert.equal(posts,1)
  })
}

for(const platform of platforms){
  test(platform+' — a 200 account response with an explicit error wins over a stale profile and empty editor',async t=>{
    const {state}=simulate(t,platform)
    const field={cnblogs:'code',modelscope:'Code',aistudio:'errorCode'}[platform]
    for(const [code,hint,kind,pattern] of [
      [401,'','out',/请登录/],
      ['403','','blocked',/拒绝|权限/],
      [429,'','blocked',/频繁/],
      [500,'会话已过期','expired',/请登录/],
      [500,'请先登录','unknown',/检查失败/],
      [503,'会话已过期','unknown',/检查失败/],
      [' 503 ','请先登录','unknown',/检查失败/],
      [502,'请重新登录','unknown',/检查失败/],
      [null,'请求过于频繁，请稍后再试','blocked',/频繁/]
    ]){
      const {send,status}=imageMessage(platform)
      const body={...owner(platform,44),message:hint,other:'must stay private'}
      if(code!==null)body[field]=code
      assert.equal(identityStatus(platform,body,true),kind)
      state.intercept=()=>Response.json(body)
      const before=state.requests.length
      await send()
      const result=(await status()).result
      assert.match(result.error,pattern)
      assert.doesNotMatch(JSON.stringify(result),/must stay private/)
      // A temporary gateway may retry the account read once. An expired
      // session, a throttle or an ordinary business error must not retry.
      assert.equal(state.requests.length,before+([502,503].includes(Number(code))?2:1))
      assert.equal(result.hasDraftId,undefined)
    }
    assert.equal(state.saves,0)
    assert.equal(state.uploads,0)
  })
}

const apiErrors={
  cnblogs:{code:'code',hint:'message',upload:'/v2/images/cors-upload'},
  modelscope:{code:'Code',hint:'Message',upload:'/api/v1/rm/uploadUrl'},
  aistudio:{code:'errorCode',hint:'errorMsg',upload:'/llm/storage/upload/image'}
}

for(const platform of platforms){
  const {code,hint,upload}=apiErrors[platform]
  test(platform+' — HTTP 200 with an error in the JSON envelope ends verification without polling or replacing a draft',async t=>{
    const {state}=simulate(t,platform)
    for(const [statusCode,text,problem] of [
      ['429','',/频繁/],[null,'Too many requests',/频繁/],[null,'会话已过期',/登录/],[403,'',/拒绝操作/]
    ]){
      const {send,status}=imageMessage(platform)
      const before=state.saves
      let reads=0
      state.intercept=req=>{
        if(req.pathname!==readRoute[platform]+ids[platform])return
        reads++
        return Response.json({[code]:statusCode,[hint]:text,other:'never include this field'})
      }
      await send()
      const pending=(await status()).result
      assert.equal(reads,1)
      assert.equal(pending.hasDraftId,true)
      assert.match(pending.error,problem)
      assert.doesNotMatch(JSON.stringify(pending),/never include this field/)
      state.intercept=undefined
      const done=state.requests.length
      await send({verifyOnly:true,attempt:crypto.randomUUID()})
      assert.equal((await status()).result.url,addresses[platform])
      assert.ok(state.requests.slice(done).every(r=>r.method==='GET'))
      assert.equal(state.saves,before+1)
    }
  })
  test(platform+' — a cooldown in the middle of uploading stops all reads and excludes the task from batch retry',async t=>{
    const {state}=simulate(t,platform)
    for(const response of [()=>fault(429),()=>fault(503,{'Retry-After':'30'}),()=>Response.json({[code]:429})]){
      const {message,send,status}=imageMessage(platform)
      const other='linkgoasset'+'9'.repeat(32)
      const before=state.identity
      let count=0
      state.intercept=req=>{if(req.pathname===upload&&++count===2)return response()}
      await send({images:[...message.images,{source:gif,marker:other,bodyPositions:[2]}],
        html:message.html+'<p><img src="'+other+'"></p>',markdown:message.markdown+' ![二]('+other+')'})
      const {error}=(await status()).result
      assert.match(error,/正文第 2 张.*稍后再试/)
      const result={state:'error',message:error}
      assert.equal(uncertainSave(platform,result),false)
      assert.deepEqual(retryableTargets({...doc(platform),[platform]:result}),[])
      assert.equal(state.identity,before+1)
      assert.equal(count,2)
      assert.equal(state.requests.at(-1).pathname,upload)
      assert.equal(state.saves,0)
    }
  })
  test(platform+' — rate limit inside the draft response cannot authorize another write',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    let posts=0
    state.intercept=req=>{
      if(req.pathname===saveRoute[platform]&&req.method==='POST'){
        posts++
        return Response.json({[code]:429,[hint]:'请稍后重试'})
      }
    }
    await send()
    assert.equal(posts,1)
    assert.match((await status()).result.error,/核对草稿箱.*频繁/)
    await send({attempt:crypto.randomUUID()})
    assert.equal(posts,1)
  })
}

for(const platform of platforms){
  test(platform+' — a temporary JSON account failure uses one bounded read, a server wait uses none',async t=>{
    const {state}=simulate(t,platform)
    const {code}=apiErrors[platform]
    const account=techSites[platform].account
    for(const delay of [true,false]){
      const {send,status}=imageMessage(platform)
      const before=state.saves
      let probes=0
      state.intercept=req=>{
        if(req.pathname===account&&++probes===1)
          return Response.json({...owner(platform,44),[code]:'503'},{headers:delay?{'Retry-After':'40'}:{}})
      }
      await send()
      const result=(await status()).result
      if(delay){
        assert.match(result.error,/稍后再试/)
        assert.equal(probes,1)
        assert.equal(state.saves,before)
      }else{
        assert.equal(result.url,addresses[platform])
        assert.equal(probes,3)
        assert.equal(state.saves,before+1)
      }
    }
  })
  test(platform+' — references to login, throttling and response codes in an article are ordinary content',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    const copy='请重新登录，会话已过期，访问受限，操作频繁，too many requests, captcha, unauthorized, 401, 429'
    await send({title:'会话已过期，请重新登录',excerpt:copy,html:'<p>'+copy+'</p>',markdown:copy,images:[]})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.saves,1)
    assert.equal(state.reads,1)
  })
}

for(const platform of platforms){
  test(platform+' — older image counters remain retryable without weakening a pending save or a recorded ID',async()=>{
    const {name}=techSites[platform]
    const task=doc(platform)
    const error={state:'error',message:name+'第 2/7 张图片上传失败。'+name+'未返回有效结果（HTTP 503）'}
    const choices=result=>retryableTargets({...task,[platform]:result})
    assert.equal(uncertainSave(platform,error),false)
    assert.deepEqual(choices(error),[platform])
    assert.deepEqual(choices({...error,checkFirst:true}),[])
    assert.deepEqual(choices({...error,requireDraftId:true}),[])
    assert.deepEqual(choices({...error,reason:'draftId'}),[])
    assert.deepEqual(choices({...error,reason:'receipt',receiptAttempt:crypto.randomUUID()}),[])
    const ambiguous={state:'error',message:name+'未确认保存，请核对草稿箱。'+error.message}
    assert.equal(uncertainSave(platform,ambiguous),true)
    assert.deepEqual(choices(ambiguous),[])
    assert.deepEqual(choices({state:'error',message:name+'未返回有效结果（HTTP 503）'}),[])
  })
}

// Adjacent 64-bit identifiers can become the same floating point value.
// Send literal JSON as a browser receives it, before JS rounds the number.
const decimal='11924689271500118413'
const adjacent='11924689271500118414'
const withId=(data,key,value)=>JSON.stringify(data).replace('"'+key+'":0','"'+key+'":'+value)

for(const platform of platforms){
  const account=techSites[platform].account
  const field={cnblogs:'id',modelscope:'Id',aistudio:'blogId'}[platform]
  const accountField={cnblogs:'blogId',modelscope:'Id',aistudio:'id'}[platform]

  test(platform+' — decimal draft identifiers above 2^53 survive save, read and recovery without rounding the URL',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    const expected=addresses[platform].replace(ids[platform],decimal)
    const sentTitle='仅校验 ID，正文含 "id":11924689271500118414'
    state.wire=(data,{pathname})=>pathname===saveRoute[platform]?
      JSON.stringify(data).replace('"'+field+'":'+ids[platform],'"'+field+'":'+decimal):JSON.stringify(data)
    let mismatch=true
    const routes=[]
    state.intercept=req=>{
      if(req.pathname!==readRoute[platform]+decimal)return
      routes.push(req.pathname)
      const f=state.form
      const response=platform==='modelscope'?
        {Code:200,Success:true,Data:{Articles:[{Id:0,Title:f.Title,ContentDraft:f.ContentDraft,ImageUrl:''}]}}:
        platform==='aistudio'?{errorCode:0,result:{blogId:0,title:f.title,content:f.content}}:
          {id:0,isDraft:true,isMarkdown:true,title:f.title,postBody:f.postBody}
      return new Response(withId(response,field,mismatch?adjacent:decimal))
    }
    await send({title:sentTitle})
    const result=(await status()).result
    assert.equal(result.hasDraftId,true,JSON.stringify(result))
    assert.match(result.error,/核对草稿箱/)
    assert.equal(routes.length,3)
    mismatch=false
    await send({title:sentTitle,attempt:crypto.randomUUID(),verifyOnly:true})
    assert.equal((await status()).result.url,expected)
    assert.equal(state.saves,1)
    assert.equal(routes.length,4)
    assert.equal(state.unexpected,undefined)
  })

  test(platform+' — similar long owner IDs remain distinct across uploads and the final account check',async t=>{
    const {state,storage}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    let probes=0
    state.intercept=req=>{
      if(req.pathname===account)return new Response(withId(owner(platform,0),accountField,++probes===1?decimal:adjacent))
    }
    await send()
    assert.match((await status()).result.error,/账号已切换/)
    assert.equal(probes,2)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,1)
    assert.doesNotMatch(JSON.stringify(storage),new RegExp(decimal+'|'+adjacent))
  })
}

for(const platform of platforms){
  const field={cnblogs:'blogId',modelscope:'Id',aistudio:'id'}[platform]
  test(platform+' — background status recognizes exact account numbers, never a partial profile or a cooldown page',async t=>{
    const {checkIdentity}=await import('../../extension/accountStatus.js')
    const profile=withId(owner(platform,0),field,decimal)
    let reads=0,reply
    t.mock.method(globalThis,'fetch',async()=>{reads++;return reply})
    reply=new Response(profile)
    assert.equal(await checkIdentity(platform,true),'in')
    reply=new Response(profile,{status:206})
    assert.equal(await checkIdentity(platform,true),'unknown')
    reply=new Response(profile,{headers:{'Content-Range':'bytes 0-12/500'}})
    assert.equal(await checkIdentity(platform,true),'unknown')
    reply=new Response('暂不可用',{headers:{'Retry-After':'60'}})
    assert.equal(await checkIdentity(platform,true),'blocked')
    assert.equal(reads,4)
  })
  test(platform+' — an incomplete account response must not allow a single upload or save',async t=>{
    const {state}=simulate(t,platform)
    const profile=withId(owner(platform,0),field,'101')
    for(const options of [{status:206},{headers:{'Content-Range':'bytes 0-12/500'}}]){
      const {send,status}=imageMessage(platform)
      const before=state.requests.length
      state.intercept=req=>req.pathname===techSites[platform].account&&new Response(profile,options)
      await send()
      assert.match((await status()).result.error,/登录状态检查失败/)
      assert.equal(state.requests.length,before+1)
      assert.equal(state.uploads,0)
      assert.equal(state.saves,0)
    }
  })
  test(platform+' — HTTP 200 HTML with Retry-After stops verification immediately, then checks the saved ID only',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    let reads=0
    state.intercept=req=>{
      if(req.pathname!==readRoute[platform]+ids[platform])return
      reads++
      return new Response('<p>gateway message, never echo</p>',{headers:{'Retry-After':'60'}})
    }
    await send()
    const result=(await status()).result
    assert.equal(reads,1)
    assert.equal(result.hasDraftId,true)
    assert.match(result.error,/稍后/)
    assert.doesNotMatch(result.error,/gateway message|200|HTTP 0/)
    state.intercept=undefined
    await send({verifyOnly:true,attempt:crypto.randomUUID()})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.saves,1)
  })
}

for(const platform of platforms){
  test(platform+' — legacy upload ownership blocks readback under a different profile before the draft is requested',async t=>{
    const {state,storage}=simulate(t,platform)
    const {message,send,status}=imageMessage(platform)
    state.saveResponse={status:202,headers:{'Retry-After':'15'}}
    await send()
    assert.equal((await status()).result.hasDraftId,true)
    const suffix=platform+':'+message.taskId
    const binding='linkgo:owner:v1:'+suffix
    assert.ok(storage[binding])
    storage['linkgo:uploads:v1:'+suffix]={owner:storage[binding],entries:{},startedAt:Date.now()-3600000}
    delete storage[binding]
    state.owner=202
    await send({attempt:crypto.randomUUID(),verifyOnly:true})
    assert.match((await status()).result.error,/账号已切换/)
    assert.equal(state.reads,0)
    assert.equal(storage[binding],undefined)
    state.owner=101
    await send({attempt:crypto.randomUUID(),verifyOnly:true})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.reads,1)
    assert.equal(state.saves,1)
    assert.equal(state.uploads,1)
  })

  test(platform+' — accepted save with Retry-After checkpoints its ID and waits for a read-only check',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    state.saveResponse={status:202,headers:{'Retry-After':'15'}}
    await send()
    const result=(await status()).result
    assert.equal(result.hasDraftId,true)
    assert.match(result.error,/稍后核对/)
    assert.equal(state.reads,0)
    assert.equal(state.saves,1)
    const before=state.requests.length
    await send({attempt:crypto.randomUUID(),verifyOnly:true})
    assert.equal((await status()).result.url,addresses[platform])
    assert.equal(state.reads,1)
    assert.equal(state.saves,1)
    assert.ok(state.requests.slice(before).every(r=>r.method==='GET'))
  })
  test(platform+' — a valid-looking partial save ID is unconfirmed and never causes a second POST',async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    state.saveResponse={status:206}
    await send()
    const result=(await status()).result
    assert.equal(result.hasDraftId,undefined)
    assert.match(result.error,/核对草稿箱/)
    assert.equal(state.reads,0)
    await send({attempt:crypto.randomUUID()})
    assert.equal(state.saves,1)
    assert.equal(state.reads,0)
  })
}

for(const platform of platforms){
  for(const [key,flag] of [['isPublished',1],['isDraft','false']]){
    test(platform+' — even identical content cannot confirm a receipt with conflicting '+key+' (read only on recovery)',async t=>{
      const {state}=simulate(t,platform)
      const {send,status}=imageMessage(platform)
      const route=readRoute[platform]+ids[platform]
      let changed=true
      state.wire=(data,{pathname})=>{
        if(pathname===route){
          const item=platform==='modelscope'?data.Data.Articles[0]:platform==='aistudio'?data.result:data
          const name=platform==='modelscope'?'I'+key.slice(1):key
          item[name]=changed?flag:key==='isPublished'?'false':1
        }
        return JSON.stringify(data)
      }
      await send()
      const saved=(await status()).result
      assert.equal(saved.hasDraftId,true,JSON.stringify(saved))
      assert.equal(saved.url,undefined)
      assert.match(saved.error,/草稿状态/)
      assert.equal(state.reads,1)
      assert.equal(state.saves,1)
      const before=state.requests.length
      changed=false
      await send({attempt:crypto.randomUUID(),verifyOnly:true})
      assert.equal((await status()).result.url,addresses[platform])
      assert.equal(state.saves,1)
      assert.equal(state.reads,2)
      assert.ok(state.requests.slice(before).every(r=>r.method==='GET'))
    })
  }
}

for(const platform of platforms)for(const stage of ['image','save','read']){
  test(platform+' — do not accept stale payloads with conflicting status during '+stage,async t=>{
    const {state}=simulate(t,platform)
    const {send,status}=imageMessage(platform)
    const imageRoute={cnblogs:'/v2/images/cors-upload',modelscope:'/api/v1/rm/downloadUrl',aistudio:'/llm/storage/upload/image'}
    const route=stage==='image'?imageRoute[platform]:stage==='save'?saveRoute[platform]:readRoute[platform]+ids[platform]
    const conflict=stage==='image'?{success:'false'}:stage==='save'?{ok:false}:{errors:['private diagnostic']}
    state.wire=(data,{pathname})=>JSON.stringify(pathname===route?{...data,...conflict}:data)
    await send()
    const issue=(await status()).result
    assert.equal(issue.url,undefined)
    assert.match(issue.error,stage==='image'?/图片上传失败/:/核对草稿箱/)
    assert.doesNotMatch(issue.error,/private diagnostic/)
    assert.equal(state.saves,Number(stage!=='image'))
    assert.equal(state.uploads,1)
    if(stage==='save'){
      assert.equal(issue.hasDraftId,undefined)
      await send({attempt:crypto.randomUUID()})
      assert.equal(state.reads,0)
    }else{
      state.wire=undefined
      await send({attempt:crypto.randomUUID(),verifyOnly:stage==='read'})
      assert.equal((await status()).result.url,addresses[platform])
      assert.equal(state.uploads,stage==='read'?1:2)
    }
    assert.equal(state.saves,1)
  })
}

for(const [type,text] of [['application/xml','<Error><Code>Denied</Code></Error>'],['application/json','{"success":false}'],['text/html','<html>login</html>']]){
  test('ModelScope refuses an unsuccessful 200 '+type+' object upload before requesting a download URL',async t=>{
    const {state}=simulate(t,'modelscope')
    const {send,status}=imageMessage('modelscope')
    let uploads=0
    state.intercept=({method})=>{
      if(method!=='PUT')return
      if(++uploads===1)return new Response(text,{headers:{'content-type':type}})
      return new Response(null,{status:204})
    }
    await send()
    assert.match((await status()).result.error||'',/图片上传失败/)
    assert.equal(state.imageRead,undefined)
    assert.equal(state.saves,0)
    await send({attempt:crypto.randomUUID()})
    assert.equal((await status()).result.url,addresses.modelscope)
    assert.equal(uploads,2)
    assert.equal(state.saves,1)
  })
}

test('ModelScope looks up one unambiguous draft ID, ignoring unrelated or empty records',async t=>{
  const platform='modelscope'
  const {state}=simulate(t,platform)
  const {send,status}=imageMessage(platform)
  const route=readRoute[platform]+ids[platform]
  let duplicate=true
  state.wire=(data,{pathname})=>{
    if(pathname===route){
      const item=data.Data.Articles[0]
      data.Data.Articles=[item,duplicate?{...item,ContentDraft:'other draft'}:null,{Id:333,IsPublished:true}]
      if(!duplicate)data.Data.Articles.reverse()
    }
    return JSON.stringify(data)
  }
  await send()
  const conflict=(await status()).result
  assert.equal(conflict.url,undefined)
  assert.equal(conflict.hasDraftId,true)
  assert.equal(state.reads,3)
  const before=state.requests.length
  duplicate=false
  await send({attempt:crypto.randomUUID(),verifyOnly:true})
  assert.equal((await status()).result.url,addresses[platform])
  assert.equal(state.saves,1)
  assert.equal(state.reads,4)
  assert.ok(state.requests.slice(before).every(r=>r.method==='GET'))
})

test('a CNBlogs numeric rich text mode switch cannot pass a Markdown draft comparison',async t=>{
  const platform='cnblogs'
  const {state}=simulate(t,platform)
  const {send,status}=imageMessage(platform)
  const route=readRoute[platform]+ids[platform]
  let switched=true
  state.wire=(data,{pathname})=>JSON.stringify(pathname===route?{...data,isMarkdown:switched?0:'1'}:data)
  await send()
  assert.equal((await status()).result.hasDraftId,true)
  assert.equal(state.reads,3)
  switched=false
  await send({attempt:crypto.randomUUID(),verifyOnly:true})
  assert.equal((await status()).result.url,addresses[platform])
  assert.equal(state.saves,1)
  assert.equal(state.reads,4)
})
