import assert from 'node:assert/strict'
import {test} from 'node:test'
import {deliveryStatus,startDelivery} from '../extension/deliveryJobs.js'

const origin='http://localhost:5176'
const message={platform:'tencent',taskId:'test-task'}

function storage(initial={}){
  const values={...initial}
  globalThis.chrome={storage:{local:{
    async get(key){return {[key]:values[key]}},
    async set(changes){Object.assign(values,changes)},
  }}}
  return values
}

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
