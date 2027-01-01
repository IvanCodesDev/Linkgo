import test from 'node:test'
import assert from 'node:assert/strict'
import {huaweiDeveloperDraft} from '../extension/huaweiDeveloperDraft.js'
import {primebotDraft} from '../extension/primebotDraft.js'
import {techDraft} from '../extension/techDraft.js'

const author='author7',id='1081012'
const owner=(platform,user)=>platform==='cnblogs'?{blogApp:user}:
  platform==='modelscope'?{Code:200,Success:true,Data:{User:{UserName:user}}}:{errorCode:0,result:{userName:user}}
const mark='linkgoasset'+'3'.repeat(32)
const image={marker:mark,source:'data:image/png;base64,AA=='}
function fixture(t,platform,stage,mode){
  const pages=[],closed=[],calls=[],receipts=[],store={}
  const timer=globalThis.setTimeout
  const late=Promise.withResolvers()
  const title='跨平台图文核对'
  const data={platform,title,taskId:'timeout-'+platform,markdown:'正文',html:'<p>正文</p>',images:[]}
  if(stage==='image')Object.assign(data,{markdown:'![示例]('+mark+')',html:'<img src="'+mark+'">',images:[image]})
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  t.mock.method(AbortSignal,'timeout',ms=>{
    assert.ok(ms>=2000&&ms<=260000)
    const controller=new AbortController()
    setImmediate(()=>controller.abort())
    return controller.signal
  })
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  const rich='["root",{},["p",{},"正文"]]'
  globalThis.chrome={
    tabs:{
      async create(opts){const tab={...opts,status:'complete',id:pages.length+1};pages.push(tab);return tab},
      async get(i){return {...pages[i-1]}},
      async remove(i){closed.push(i)}
    },
    storage:{local:{
      async get(){return structuredClone(store)},
      async set(values){Object.assign(store,structuredClone(values))},
      async remove(key){delete store[key]}
    }},
    scripting:{async executeScript({func,args,target:{tabId}}){
      const action=func.name==='readTechAccount'?'account':func.name==='techRequest'?args[1]:
        func.name==='modelscopeContent'?'convert':args[0]
      const name=({session:'account',ready:'account',upload:'image',verify:'read'})[action]||action
      calls.push(name)
      if(name===stage&&(mode==='both'||tabId===1))return late.promise
      const respond=result=>[{result,documentId:'fixture-'+tabId}]
      const account=mode==='changed'&&tabId===2?'author8':author
      switch(name){
        case 'account':return respond(action==='account'?{account:owner(platform,account)}:{ready:true,account})
        case 'permission':return respond({allowed:true})
        case 'convert':return respond(rich)
        case 'save':return respond({id,mediaDigest:'b'.repeat(64)})
        case 'read':return respond(action==='verify'?{verified:true}:{id,title,content:platform==='modelscope'?rich:'正文'})
        default:throw Error('意外请求 '+name)
      }
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  async function run(){
    let watchdog
    const send=({huaweidev:huaweiDeveloperDraft,primebot:primebotDraft})[platform]||techDraft
    try{
      return await Promise.race([send(data,()=>{},(...args)=>receipts.push(args)),new Promise((_,reject)=>{
        watchdog=timer(()=>reject(Error('仍在等待已冻结的页面')),700)
      })])
    }finally{clearTimeout(watchdog)}
  }
  async function check(){
    const previous=calls.slice()
    late.resolve([{result:{id:'987654',verified:true}}])
    await new Promise(setImmediate)
    assert.deepEqual(calls,previous)
    assert.deepEqual(closed,pages.map(p=>p.id))
    assert.ok(calls.filter(name=>name==='save').length<=1)
    assert.ok(calls.filter(name=>name==='image').length<=1)
    assert.ok(receipts.every(row=>row[0]===id))
  }
  return {run,check,calls,pages,receipts}
}

for(const platform of ['cnblogs','modelscope','aistudio','primebot','huaweidev']){
  for(const stage of ['account','image','save','read',...platform==='modelscope'?['convert']:platform==='aistudio'?['permission']:[]]){
    test(platform+' never repeats a write on frozen '+stage,async t=>{
      const f=fixture(t,platform,stage,'both')
      await assert.rejects(f.run(),stage==='save'||stage==='read'?/核对.*草稿箱/:/未响应|连接已中断|检查失败|加载超时/)
      assert.equal(f.calls.filter(m=>m==='save').length,Number(stage==='save'||stage==='read'))
      assert.equal(f.receipts.length,Number(stage==='read'))
      assert.ok(f.calls.includes(stage))
      assert.ok(f.pages.length<=2)
      await f.check()
    })
  }
  for(const mode of ['same','changed']){
    test(platform+' binds a new read tab to the saved receipt when the account is '+mode,async t=>{
      const f=fixture(t,platform,'read',mode)
      if(mode==='changed')await assert.rejects(f.run(),/账号已切换/)
      else assert.match((await f.run()).url,new RegExp(id))
      assert.equal(f.receipts.length,1)
      assert.equal(f.pages.length,2)
      assert.equal(f.calls.filter(m=>m==='read').length,mode==='changed'?1:2)
      await f.check()
    })
  }
}
