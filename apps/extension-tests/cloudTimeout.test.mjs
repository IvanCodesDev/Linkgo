import test from 'node:test'
import assert from 'node:assert/strict'
import {personalDraft} from '../extension/feishuWeb.js'
import {yuqueDraft} from '../extension/yuque.js'
import {imageDigest} from '../extension/uploadCache.js'

const link='https://my.feishu.cn/docx/Document12345'
async function exercise(t,platform,step,variant='normal'){
  const feishu=platform==='feishu'
  const owner=feishu?'self':await imageDigest('yuque:42')
  const destination={id:feishu?'personal-drive':'11',account:owner}
  const input={platform,destination,title:'图文草稿',taskId:platform+'-test',html:'<p>正文</p>',markdown:'正文',images:[],word:'UEsDBtest'}
  if(feishu&&variant!=='legacy')input.integrityVersion=1
  if(variant==='missingImage')input.driveHint={pictures:1}
  const calls=[],tabs=[],closed=[],ids=[],memory={}
  const stall=Promise.withResolvers()
  const timer=globalThis.setTimeout
  const count=op=>calls.filter(x=>x===op).length
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  t.mock.method(AbortSignal,'timeout',ms=>{
    assert.ok(ms>=2000&&ms<=260000)
    const signal=new AbortController()
    setImmediate(()=>signal.abort())
    return signal.signal
  })
  globalThis.chrome={
    tabs:{
      async create(options){const tab={...options,id:tabs.length+1,status:'complete'};tabs.push(tab);return tab},
      async remove(id){closed.push(id)},
      async get(id){return {...tabs[id-1]}},
      async query(){return []}
    },
    storage:{local:{
      async get(){return structuredClone(memory)},
      async set(values){Object.assign(memory,structuredClone(values))},
      async remove(key){delete memory[key]}
    }},
    scripting:{async executeScript({args:[action,data],target:{tabId}}){
      calls.push(action)
      if(action===step&&tabId===1){
        if(variant==='missing')return []
        return stall.promise
      }
      const reply=result=>[{result}]
      const switched=tabId>1&&variant==='changed'
      switch(action){
        case 'feishu':
          assert.equal(data,'read')
          return reply({opened:true,checks:{body:variant==='different'?'changed':'text'}})
        case 'identity':return reply({account:switched?'other':'self'})
        case 'prepare':return reply({ready:true})
        case 'submit':return reply({submitted:true})
        case 'status':return reply({completed:true})
        case 'find':return reply(count('submit')&&variant!=='absent'?{exists:true,url:link}:{exists:false})
        case 'folders':return reply({uid:switched?'77':'42',folders:[{id:tabId>1&&variant==='moved'?'12':'11'}],routes:{11:'user/book'}})
        case 'create':return reply({id:'1257'})
        case 'save':return reply({saved:true})
        case 'verify':
          assert.deepEqual(data,{book:'11',id:'1257',title:input.title,html:input.html})
          return reply(variant==='different'?{ok:false,reason:'正文不符'}:{ok:true})
        case 'catalog':return reply({entry:{parent:''}})
        default:throw Error('unexpected '+action)
      }
    }}
  }
  let watchdog
  const result=Promise.race([
    (feishu?personalDraft:yuqueDraft)(input,()=>{},async id=>{ids.push(id)}),
    new Promise((_,reject)=>{watchdog=timer(()=>reject(Error('stuck')),500)})
  ]).finally(()=>clearTimeout(watchdog))
  t.after(async()=>{
    const before=calls.slice()
    stall.resolve([{result:{saved:true,submitted:true}}])
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(calls,before)
    // A successful read opens the document inside the fresh list tab's
    // lifetime. Only the timed-out writer must close before the other two.
    assert.equal(closed[0],1)
    assert.deepEqual(closed.toSorted((a,b)=>a-b),tabs.map(tab=>tab.id))
  })
  return {result,count,ids,tabs}
}

for(const [platform,step] of [['feishu','identity'],['feishu','find'],['feishu','prepare'],['yuque','folders'],['yuque','create']]){
  test(platform+' / suspended '+step+' cannot reach a later write',async t=>{
    const {result,count,ids,tabs}=await exercise(t,platform,step)
    await assert.rejects(result,/超时|未响应/)
    assert.equal(count(step),1)
    assert.equal(count('submit')+count('save'),0)
    assert.equal(tabs.length,1)
    assert.deepEqual(ids,[])
  })
}

for(const step of ['submit','status'])for(const variant of ['normal','changed','absent','different','legacy','missingImage']){
  test('feishu / suspended '+step+' reopens only the owned drive list, '+variant,async t=>{
    const {result,count,ids,tabs}=await exercise(t,'feishu',step,variant)
    if(variant==='normal')assert.equal((await result).url,link)
    else await assert.rejects(result,({changed:/账号/,absent:/未找到/,different:/未能核对正文/,legacy:/未确认/,missingImage:/配图/})[variant])
    assert.equal(count('submit'),1)
    assert.equal(count('prepare'),1)
    assert.equal(count('find'),['changed','legacy'].includes(variant)?1:2)
    assert.equal(tabs.length,variant==='legacy'?1:['different','normal','missingImage'].includes(variant)?3:2)
    assert.equal(ids.length,1)
    assert.match(ids[0],/^web_/)
  })
}

for(const variant of ['normal','changed','moved','different']){
  test('yuque / suspended save reopens only the pinned book and document, '+variant,async t=>{
    const {result,count,ids,tabs}=await exercise(t,'yuque','save',variant)
    if(variant==='normal')assert.deepEqual(await result,{url:'https://www.yuque.com/go/doc/1257/edit',cataloged:true})
    else await assert.rejects(result,({changed:/账号/,moved:/知识库/,different:/正文不符/})[variant])
    assert.deepEqual(ids,['1257'])
    assert.equal(count('create'),1)
    assert.equal(count('save'),1)
    assert.equal(count('verify'),['changed','moved'].includes(variant)?0:1)
    assert.equal(tabs.length,2)
  })
}

test('yuque / a missing injection response is not evidence of sign-out',async t=>{
  const {result}=await exercise(t,'yuque','folders','missing')
  await assert.rejects(result,/未返回/)
})
