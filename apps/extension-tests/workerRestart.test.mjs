import assert from 'node:assert/strict'
import test from 'node:test'
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads'
import {setTimeout as pause} from 'node:timers/promises'

// Interrupt the real extension worker after the platform returned an ID but
// before readback resolves. Only simulated browser storage crosses the restart.
const origin='http://127.0.0.1:5176',taskId='cold-restart',id='9191919191919191919'
const title='冷启动图文验收',excerpt='待核对的独立简介'
const markdown='## 读回测试\n\n```python\nif True:\n    process()\n```\n\n尾段'
const key=platform=>['delivery',origin,platform,taskId].join(':')

async function boot(data){
  const worker=new Worker(new URL(import.meta.url),{workerData:data})
  try{
    return await new Promise((resolve,reject)=>{
      worker.once('error',reject)
      worker.once('exit',code=>reject(Error('worker exited early: '+code)))
      worker.once('message',resolve)
    })
  }finally{await worker.terminate()}
}

if(isMainThread){
  for(const platform of ['csdn','huawei'])for(const quota of [false,true]){
    test(platform+' recovers in a new worker from '+(quota?'session storage after quota failure':'disk after browser exit'),{timeout:15000},async()=>{
      const first=await boot({platform,quota,interrupt:true,local:{},session:{}})
      assert.deepEqual(first.calls,['ready','save','verify'])
      const saved=(quota?first.session:first.local)[key(platform)]
      assert.equal(saved.receiptId,id)
      assert.match(saved.bodyDigest,/^[a-f0-9]{64}$/)
      assert.doesNotMatch(JSON.stringify([first.local,first.session]),/冷启动图文验收|独立简介|读回测试|process\(/)
      // A stale tab still requests a send. No body or files are available.
      const second=await boot({platform,local:first.local,session:quota?first.session:{}})
      assert.deepEqual(second.calls,platform==='csdn'?['ready','verify']:['verify'])
      assert.equal(second.digest,saved.bodyDigest)
      assert.ok(second.result.url.endsWith('='+id))
      assert.equal(second.result.excerptMismatch,true)
      assert.equal(second.local[key(platform)].bodyDigest,undefined)
      assert.equal(second.session[key(platform)],undefined)
      const third=await boot({platform,local:second.local,session:{}})
      assert.deepEqual(third.result,second.result)
      assert.deepEqual(third.calls,[])
    })
  }
}else{
  const {platform,interrupt,quota,local,session}=workerData
  let tab,receive,digest
  const calls=[],noop={addListener(){}}
  const store=area=>({
    get:async k=>({[k]:structuredClone(area[k])}),
    async set(values){
      if(quota&&area===local&&values[key(platform)]?.receiptId)throw Error('quota exceeded')
      Object.assign(area,structuredClone(values))
    },
    async remove(k){delete area[k]}
  })
  const native=globalThis.setTimeout
  globalThis.setTimeout=(fn,ms,...args)=>native(fn,[250,300,600].includes(ms)?1:ms,...args)
  globalThis.fetch=()=>assert.fail('network access')
  globalThis.chrome={
    storage:{local:store(local),session:store(session)},
    tabs:{onRemoved:noop,onUpdated:noop,create:async options=>(tab={...options,id:1,status:'complete'}),
      get:async()=>tab,update:async(_,patch)=>Object.assign(tab,patch),remove:async()=>{}},
    windows:{onRemoved:noop},
    runtime:{onMessage:noop,onConnectExternal:noop,onMessageExternal:{addListener:fn=>{receive=fn}}},
    scripting:{async executeScript({args:[action,payload]}){
      calls.push(action)
      if(action==='ready')return [{result:{ready:true}}]
      if(action==='save')return [{result:{id}}]
      assert.equal(action,'verify')
      assert.equal(payload.id,id)
      digest=payload.bodyDigest
      if(interrupt){
        parentPort.postMessage({calls,local,session})
        return new Promise(()=>{})
      }
      return [{result:{verified:true,excerptMismatch:true}}]
    }}
  }
  await import('../extension/worker.js')
  const send=type=>new Promise(resolve=>receive({
    type,taskId,platform,title,excerpt,markdown:interrupt?markdown:'',html:'',images:[],
    attempt:interrupt?'original':'retry',confirmedNoDraft:!interrupt
  },{origin,frameId:0},resolve))
  assert.deepEqual(await send('deliveryStart'),{accepted:true})
  for(let i=0;i<500;i++){
    const {result}=await send('deliveryStatus')
    if(result){parentPort.postMessage({result,calls,digest,local,session});break}
    await pause(10)
  }
}
