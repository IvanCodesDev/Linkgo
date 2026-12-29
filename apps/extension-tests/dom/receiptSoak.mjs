// Opt-in, real-clock recovery exercise. No browser accounts or network access.
// Run from the repo root with node apps/extension-tests/dom/receiptSoak.mjs [seconds].
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {setTimeout as sleep} from 'node:timers/promises'
import {IDBFactory} from 'fake-indexeddb'
import {JSDOM} from 'jsdom'
import {mockReceipts} from './mockReceipts.mjs'
import {articleReceipt} from '../../extension/deliveryIntegrity.mjs'

const seconds=Number(process.argv[2]??3600)
assert.ok(Number.isInteger(seconds)&&seconds>=30&&seconds<=86400)
const dom=new JSDOM('',{url:'http://127.0.0.1:5176',pretendToBeVisual:true})
for(const key of ['window','document','location','CustomEvent','HTMLElement','Element'])globalThis[key]=dom.window[key]
globalThis.indexedDB=new IDBFactory()
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const {detachedReceiptReader}=await import('../../studio/src/deliveryReceipts.ts')
const {awaitingReceipt,saveTask,saveTaskResult,readTasks,readHistoryPage,historyTargets,watchTasks}=await import('../../studio/src/tasks.ts')
const {pollReceipt}=await import('../../studio/src/deliveryProgress.ts')
const id='local-soak'
const receipts=mockReceipts(id)
// Mix older save-only receipts with newer readbacks during background recovery.
for(const platform of ['tencentdocs','dingtalk','reddit','stackoverflow']){
  receipts[platform].integrity={version:1,platform,title:'match',
    ...(platform==='reddit'?{body:'text',images:'links',picturePlan:'lpt'}:
      platform==='stackoverflow'?{body:'markdown',images:'links',picturePlan:'lpp'}:
      platform==='dingtalk'?{body:'text',tables:'changed',changedTable:1}:{})}
}
// Preserve each tech blog's own readback through a closed Studio page.
// A later status query only needs an attempt ID. No article is resent.
for(const platform of ['cnblogs','modelscope','aistudio']){
  const reply=articleReceipt({platform,integrityVersion:1,excerpt:platform==='aistudio'?'':'模拟简介'},receipts[platform])
  assert.equal(reply.integrity?.body,platform==='modelscope'?'blocks':'markdown')
  assert.equal(reply.integrity?.excerpt,platform==='aistudio'?undefined:'match')
  receipts[platform]=reply
}
const platforms=Object.keys(receipts)
const article={id:'sample',title:'本地回执稳定性测试',excerpt:'只能保存在本地快照，核对状态不应发送简介',body:'<p>模拟正文</p>'.repeat(2500)+
  '<img src="https://example.org/one.png"><img src="/_linkgo/files/image/2"><img src="/_linkgo/files/image/3">'+
  '<table><tr><td>样本</td></tr></table>',targets:platforms}
const start=performance.now()
const elapsed=()=>Math.round((performance.now()-start)/1000)
const counts=Object.fromEntries(platforms.map(p=>[p,0]))
const recovered=new Set()
const writes=[]
let interrupted=false,hidden=false,done=false,changed=true
let hiddenReads=0,backgroundCycles=0
Object.defineProperty(document,'visibilityState',{get:()=>hidden?'hidden':'visible'})
window.chrome={runtime:{sendMessage(_,message,reply){
  const {platform:p,type}=message
  if(type!==(p==='wechat'?'wechatStatus':'deliveryStatus')||message.html||message.images||message.markdown||message.excerpt)writes.push(type)
  if(hidden)hiddenReads++
  counts[p]++
  if(done)return reply({attempt:p,result:receipts[p]})
  if(p==='juejin')return reply(interrupted?undefined:{unknown:true})
  if(p==='wechat')return reply(undefined)
  if(p==='baijiahao')return reply({attempt:'earlier',result:{error:'旧任务失败'}})
  if(p==='infoq')return reply({unknown:true,result:receipts[p]})
  reply({progress:{percent:p==='csdn'?48:91,label:'测试进度'}})
}}}
const monitors=new Map()
const stop=watchTasks(()=>{changed=true})
async function refresh(){
  changed=false
  const [row]=(await readHistoryPage(1)).rows
  assert.equal(row.article.body,undefined)
  for(const p of platforms){
    const result=row[p]
    if(awaitingReceipt(result))recovered.add(p)
    const key=result.failureId??result.state
    if(monitors.get(p)?.key===key)continue
    monitors.get(p)?.close()
    monitors.delete(p)
    if(result.state!=='created'){
      const close=pollReceipt(detachedReceiptReader(row,p),()=>{},0)
      monitors.set(p,{key,close})
    }
  }
}
try{
  await saveTask({id,article,created:Date.now(),...Object.fromEntries(platforms.map(p=>[p,{state:'sending',attempt:p}]))})
  await refresh()
  let last=-1
  while(elapsed()<seconds){
    const time=elapsed()
    if(changed)await refresh()
    interrupted=time%120>80
    const finish=time>=seconds-Math.min(45,seconds/3)
    // Exercise at least one background cycle even in a 30-second smoke run.
    const hide=!finish&&(seconds<240?time>=seconds*.4&&time<seconds*.55:time%180>=150)
    if(hidden!==hide){
      hidden=hide
      if(hidden)backgroundCycles++
      document.dispatchEvent(new window.Event('visibilitychange'))
    }
    if(finish&&!done){
      done=true
      window.dispatchEvent(new window.Event('online'))
    }
    if(done&&monitors.size)window.dispatchEvent(new window.Event('focus'))
    if(Math.floor(time/300)>last){
      last=Math.floor(time/300)
      console.log(JSON.stringify({elapsed:time,counts,recovered:[...recovered],writes:writes.length}))
    }
    await sleep(1000)
  }
  const [row]=await readTasks(id)
  assert.deepEqual(row.article,article)
  assert.deepEqual(writes,[])
  assert.equal(hiddenReads,0)
  assert.ok(backgroundCycles>0)
  for(const p of platforms){
    assert.equal(row[p].state,'created')
    assert.equal(row[p].url??row[p].mediaId,receipts[p].url??receipts[p].mediaId)
    assert.deepEqual(row[p].integrity,receipts[p].integrity)
  }
  if(seconds>=750)assert.deepEqual(recovered,new Set(platforms))
  assert.equal(row.yuque.cataloged,true)
  assert.equal(monitors.size,0)
  // These receipts represent real content differences, not a failed
  // handoff. Only those three targets need manual work after recovery.
  const attention=await readHistoryPage(1,{status:'attention'})
  assert.equal(attention.total,1)
  const ids=historyTargets(attention.rows[0],'all','attention')
  assert.deepEqual(ids.slice().sort(),['dingtalk','reddit','stackoverflow'])
  for(const platform of ids){
    const current=row[platform]
    assert.ok(await saveTaskResult({...row,[platform]:{...current,contentReviewed:true}},platform,current))
  }
  const [updated]=await readTasks(id)
  assert.deepEqual(updated.article,article)
  for(const platform of ids)assert.deepEqual(updated[platform],{...row[platform],contentReviewed:true})
  assert.equal((await readHistoryPage(1,{status:'attention'})).total,0)
  assert.deepEqual(writes,[])
  console.log(JSON.stringify({elapsed:elapsed(),counts,verified:platforms.length,writes:writes.length,backgroundCycles,hiddenReads}))
}finally{
  for(const monitor of monitors.values())monitor.close()
  stop()
  hooks.deregister()
  dom.window.close()
}
