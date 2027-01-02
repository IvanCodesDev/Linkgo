import test from 'node:test'
import assert from 'node:assert/strict'
import {baijiahaoDraft,baijiahaoPage} from '../extension/baijiahaoDraft.js'
import {toutiaoDraft,toutiaoEditor} from '../extension/toutiaoDraft.js'

const writers={
  toutiao:'https://mp.toutiao.com/profile_v4/graphic/publish',
  baijiahao:'https://baijiahao.baidu.com/builder/rc/edit?type=news'
}
const id='7859653254852454432'
const post={taskId:'verify-news',title:'记录散步的路线',html:'<h2>街角</h2><p>树影</p>',assets:[],images:[]}

for(const platform of Object.keys(writers)){
  const bjh=platform==='baijiahao'
  const write=bjh?baijiahaoDraft:toutiaoDraft
  const page=bjh?baijiahaoPage:toutiaoEditor
  const url=writers[platform]+(bjh?'&article_id=':'?pgc_id=')+id
  for(const issue of ['partial','cooldown','conflicting sign-in','error with id','nested error','invalid success','valid number']){
    test(platform+' validates a save reply without repeating an uncertain request on '+issue,async t=>{
      globalThis.location=new URL(writers[platform])
      globalThis.window={__BJH__INIT__AUTH__:'test'}
      globalThis.document={createElement:()=>({innerHTML:'',content:{querySelectorAll:()=>[]}})}
      t.after(()=>{delete globalThis.location;delete globalThis.window;delete globalThis.document})
      let saves=0
      t.mock.method(globalThis,'fetch',async()=>{
        saves++
        const base=bjh?{errno:0,errmsg:'success',ret:{article_id:id}}:{code:0,data:{pgc_id:id}}
        if(issue==='error with id')Object.assign(base,bjh?{errno:500,errmsg:'未保存'}:{code:500})
        if(issue==='nested error')base.error={code:500}
        if(issue==='invalid success')base.success='false'
        if(issue==='conflicting sign-in')Object.assign(base,bjh?{errmsg:'请先登录'}:{message:'请先登录'})
        const headers=issue==='partial'?{'Content-Range':'bytes 0-20/99'}:issue==='cooldown'?{'Retry-After':'60'}:{}
        return new Response(JSON.stringify(base).replace('"'+id+'"',id),{headers})
      })
      const result=await page('save',post)
      if(issue==='valid number')assert.equal(result.id,id)
      else{
        assert.equal(result.id,undefined)
        assert.match(result.error||'',/未确认保存/)
        assert.doesNotMatch(result.error,/^请(?:先)?登录/)
      }
      assert.equal(saves,1)
    })
  }
  for(const stage of ['session','layout','save','verify','verify twice','changed','switch during read','upload',...bjh?['list','user tab','pending']:[]]){
    test(platform+' handles a stalled news editor at '+stage,async t=>{
      const calls=[],tabs=[],closed=[],records={},saved=[]
      const switched=stage==='changed'||stage==='switch during read'
      let reads=0
      const timer=globalThis.setTimeout
      t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
      t.mock.method(AbortSignal,'timeout',()=>{
        const c=new AbortController()
        setImmediate(()=>c.abort())
        return c.signal
      })
      globalThis.FileReader=class{
        async readAsDataURL(blob){this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}
      }
      const own={id:88,url,active:true,status:'complete'}
      const frame=result=>[{result}]
      const never=()=>new Promise(()=>{})
      globalThis.chrome={
        storage:{local:{
          async get(){return structuredClone(records)},
          async set(delta){Object.assign(records,structuredClone(delta))},
          async remove(key){delete records[key]}
        }},
        tabs:{
          async create(opts){const tab={...opts,id:tabs.length+1,status:'complete'};tabs.push(tab);return tab},
          async get(id){
            if(id===own.id)return own
            const tab=tabs[id-1]
            return stage==='pending'?{...tab,pendingUrl:url}:tab
          },
          async query(){return stage==='user tab'?[own]:[]},
          async remove(id){closed.push(id)}
        },scripting:{async executeScript({target,func,args}){
          const action=({prepareToutiaoHtml:'layout',draftCards:'list',verifyInWriter:'verify'})[func.name]||args?.[0]
          calls.push(action)
          if(action==='verify'){
            reads++
            if((['verify','changed'].includes(stage)&&reads===1)||stage==='verify twice'||stage==='user tab')return never()
            return frame(bjh?{ready:true}:{verified:true})
          }
          if(action===stage)return never()
          if(action==='session')return frame({ready:true,account:switched&&reads?'other':'author'})
          if(action==='layout')return frame(job.html)
          if(action==='slots')return frame({slots:['photo1']})
          if(action==='save')return frame({id})
          if(action==='list')return frame({addresses:[url]})
          assert.fail('Unexpected call '+action+' on '+target.tabId)
        }}
      }
      t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
      const job={platform,...post}
      if(stage==='list')job.verifyOnly=true
      if(stage==='user tab')Object.assign(job,{verifyOnly:true,openOnly:true,receiptId:id,numbered:true})
      if(stage==='upload')Object.assign(job,{html:'<p><img src="photo1"></p>',images:[{marker:'photo1',source:'data:image/png;base64,AA=='}]})
      let watchdog
      const attempt=Promise.race([write(job,()=>{},(...values)=>saved.push(values)),new Promise((_,reject)=>{
        watchdog=timer(()=>reject(Error('页面一直未返回')),700)
      })]).finally(()=>clearTimeout(watchdog))
      if(stage==='verify'||bjh&&stage==='save'){
        const result=await attempt
        assert.equal(result.url,url)
        assert.ok(!result.verificationWarning)
        assert.equal(saved.length,1)
      }else if(bjh&&(switched||['user tab','verify twice'].includes(stage))){
        const result=await attempt
        assert.match(result.verificationWarning,switched?/账号已切换/:/未响应/)
      }else{
        const reason=switched?/账号已切换/:stage==='list'?/暂时无法读取草稿箱/:
          stage==='pending'?/未进入|未就绪|正在导航/:stage==='save'?/未确认保存/:/未响应|连接中断/
        await assert.rejects(attempt,reason)
      }
      if(stage==='pending')assert.deepEqual(calls,[])
      if(stage==='user tab')assert.equal(tabs.length,0)
      if(stage==='verify twice')assert.equal(reads,2)
      if(stage==='verify')assert.equal(reads,2)
      if(switched){
        assert.equal(reads,1)
        assert.equal(saved.length,1)
      }
      if(stage==='save')assert.equal(calls.filter(c=>c==='save').length,1)
      if(stage==='upload')assert.equal(calls.filter(c=>c==='upload').length,1)
      assert.ok(calls.filter(c=>c==='save').length<=1)
      assert.ok(saved.every(([receipt])=>receipt===id))
      assert.deepEqual(closed,tabs.map(p=>p.id))
    })
  }
}
