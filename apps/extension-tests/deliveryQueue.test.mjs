import assert from 'node:assert/strict'
import test from 'node:test'
import {createDeliveryQueue} from '../extension/deliveryQueue.js'
import {withDraftTab} from '../extension/draftTabs.js'
import {uploadNodes} from '../extension/imageX.js'

test('parallel batches share capacity, serialize one account and release on error',async()=>{
  const enqueue=createDeliveryQueue(3), active=new Set(), started=[], queued=[]
  let peak=0
  const jobs=['tencent','juejin','tencent','51cto','wechat','toutiao','baijiahao','juejin','infoq','huawei','aliyun','primebot','xiaohongshu','zhihu']
  const results=await Promise.allSettled(jobs.map((platform,i)=>enqueue(platform,()=>queued.push(i),async()=>{
    assert.ok(!active.has(platform))
    started.push(i)
    active.add(platform)
    peak=Math.max(peak,active.size)
    await new Promise(r=>setImmediate(r))
    active.delete(platform)
    if(i===0)throw new Error('upload failed')
    return i
  })))
  assert.equal(peak,3)
  assert.deepEqual(started.slice(0,3),[0,1,3])
  assert.equal(queued.length,11)
  assert.equal(results.filter(r=>r.status==='rejected').length,1)
  assert.equal(results[2].value,2)
})

test('dragging a Chrome tab retries only the rejected mutation and never replays a draft',async t=>{
  const busy=new Error('Tabs cannot be edited right now (user may be dragging a tab).')
  let creates=0,writes=0,removes=0
  globalThis.chrome={tabs:{
    create:async()=>{if(++creates<3)throw busy;return {id:1}},
    remove:async()=>{if(++removes<2)throw busy}
  }}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  const write=async()=>{writes++;return 'saved'}
  assert.equal(await withDraftTab('https://example.com',write),'saved')
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual([creates,writes,removes],[3,1,2])
  await assert.rejects(withDraftTab('https://example.com',async()=>{writes++;throw busy}),busy)
  assert.equal(writes,2)
  chrome.tabs.create=async()=>{creates++;throw Error('Window closed')}
  await assert.rejects(withDraftTab('https://example.com',write),/Window closed/)
  assert.equal(creates,5)
  chrome.tabs.create=async()=>{creates++;throw busy}
  await assert.rejects(withDraftTab('https://example.com',write),/结束拖动/)
  assert.equal(creates,12)
  assert.equal(writes,2)
})

test('an unresponsive cleanup cannot hold a successful save open',async t=>{
  globalThis.chrome={tabs:{create:async()=>({id:1}),remove:async()=>new Promise(()=>{})}}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  assert.equal(await withDraftTab('https://example.com',async()=>123),123)
})

test('a disconnected progress observer cannot strand a queued platform or block later jobs',async()=>{
  const enqueue=createDeliveryQueue(1)
  const order=[]
  const submit=name=>enqueue(name,()=>{throw Error('Port disconnected')},async()=>order.push(name))
  await Promise.all(['juejin','juejin','tencent','infoq'].map(submit))
  assert.deepEqual(order,['juejin','juejin','tencent','infoq'])
})

test('ImageX accepts service-specific HTTPS grants without leaking authorization to lookalikes',()=>{
  const id='73owjymdk6'
  const site=id+'.up.imagex-cn-east-1.volces.com'
  assert.deepEqual(uploadNodes(['https://'+site+'/',site,'//a.bytedtos.com:443',
    'https://attacker.example@a.bytedtos.com','http://a.bytedtos.com','a.bytedtos.com:8080',
    'a.bytedtos.com.evil.test', 'other.up.imagex-cn-east-1.volces.com',
    'https://a.bytedtos.com/path'],id),[site,'a.bytedtos.com'])
})
