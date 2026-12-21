// Exercise the real extension queue and receipt stores without platform access.
// Only the platform writers and Chrome storage are simulated.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {startDelivery,deliveryStatus} from '../extension/deliveryJobs.js'
import {enqueueDelivery} from '../extension/deliveryQueue.js'
import {draftLink,usesBodyDigest} from '../extension/draftLinks.mjs'

const seconds=Number(process.argv[2]??0)
assert.ok(Number.isInteger(seconds)&&seconds>=0&&seconds<=86400)
const origin='http://localhost:5176'
const links={
  tencent:'https://cloud.tencent.com/developer/article/write-new?draftId=',
  juejin:'https://juejin.cn/editor/drafts/',
  primebot:'https://dev.primebot.com/submit/article?source=learn&edit=',
  toutiao:'https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=',
  csdn:'https://editor.csdn.net/md/?articleId=',
  huawei:'https://huaweicloud.atomgit.com/creator/post?type=article&id=',
}
const platforms=Object.keys(links)
const start=performance.now()
const elapsed=()=>Math.floor((performance.now()-start)/1000)
let rounds=0,writes=0,checks=0,restored=0,peak=0
const busy=new Set()
globalThis.fetch=()=>{throw Error('Network access is not part of the recovery test')}

async function batch(){
  const local=new Map(),session=new Map()
  const full=new Set()
  function store(map){
    return {
      async get(key){return {[key]:structuredClone(map.get(key))}},
      async set(entries){
        for(const [key,value] of Object.entries(entries)){
          if(map===local&&full.has(key))throw Error('QUOTA_BYTES')
          map.set(key,structuredClone(value))
        }
      },
      async remove(key){map.delete(key)}
    }
  }
  globalThis.chrome={storage:{local:store(local),session:store(session)}}
  const requests=Array.from({length:12},(_,i)=>{
    const platform=platforms[(i+rounds)%platforms.length]
    const taskId='simulation-'+rounds+'-'+Math.floor(i/platforms.length)
    const job={platform,taskId,attempt:'first',html:'private-test-content',images:['private-test-image']}
    const key=['delivery',origin,platform,taskId].join(':')
    const id=String(1000+rounds*12+i)
    const url=links[platform]+id
    return {job,key,id,url,interrupt:i%3===0,quota:(i+Math.floor(rounds/platforms.length))%2===0}
  })
  async function run({job,key,id,url,interrupt,quota}){
    let count=0
    const digest=usesBodyDigest(job.platform)?id.padStart(64,'0'):undefined
    const writer=(request,report,checkpoint)=>enqueueDelivery(request.platform,report,async()=>{
      assert.ok(!busy.has(request.platform))
      busy.add(request.platform)
      peak=Math.max(peak,busy.size)
      try{
        await delay(5+(Number(id)%7))
        if(request.verifyOnly){
          checks++
          assert.equal(request.receiptId,id)
          assert.equal(request.bodyDigest,digest)
        }else{
          count++
          writes++
          if(quota)full.add(key)
          await checkpoint(id,undefined,digest)
          if(interrupt)throw Error('模拟回读中断')
        }
        return {url}
      }finally{busy.delete(request.platform)}
    })
    async function result(){
      for(let i=0;i<500;i++){
        const status=await deliveryStatus(job,origin)
        if(status.result)return status.result
        assert.ok(status.progress)
        await delay(5)
      }
      assert.fail('Unfinished job '+key)
    }
    await Promise.all([startDelivery(job,origin,writer),startDelivery(job,origin,writer)])
    const first=await result()
    if(interrupt)assert.equal(first.hasDraftId,true)
    else assert.equal(first.url,url)
    if(quota){
      assert.equal(session.get(key).receiptId,id)
      full.delete(key)
      assert.deepEqual(await result(),first)
      assert.ok(!session.has(key))
      restored++
    }
    // Simulate another tab retrying from an obsolete task view.
    await startDelivery({...job,attempt:'late',confirmedNoDraft:true,...(digest?{bodyDigest:'f'.repeat(64)}:{})},origin,writer)
    const final=await result()
    assert.equal(draftLink(job.platform,final.url).id,id)
    assert.equal(local.get(key).result.url,url)
    assert.equal(count,1)
  }
  await Promise.all(requests.map(run))
  rounds++
  assert.equal(peak,3)
  assert.equal(busy.size,0)
  assert.equal(session.size,0)
  assert.equal(local.size,requests.length)
  assert.doesNotMatch(JSON.stringify([...local.values()]),/private-test/)
  assert.equal(checks,rounds*4)
  assert.equal(restored,rounds*6)
  assert.equal(writes,rounds*12)
}

do{
  await batch()
  if(rounds%10===1)console.log({seconds:elapsed(),rounds,writes,checks,restored,peak})
  const remaining=seconds*1000-(performance.now()-start)
  if(remaining<=0)break
  await delay(Math.min(remaining,20000))
}while(elapsed()<seconds)
console.log('OK',{seconds:elapsed(),rounds,writes,checks,restored,peak})
