import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {creatorAddress,creatorDraft,openCreatorDraft} from '../extension/creatorDraft.js'
import {oschinaDraft,oscRequest} from '../extension/oschinaDraft.js'
import {openLinkedDraft} from '../extension/openLinkedDraft.js'

const x='https://x.com/compose/articles/edit/2131566663221018624'
const dy='https://creator.douyin.com/creator-micro/content/post/article?creation_id=mock9&enter_from=draft&init_timestamp=12345'
const article={taskId:'article-1',title:'示例',html:'<p>内容</p>',images:[],markdown:'内容'}
const noop=()=>{}

function mockBrowser(t,step){
  const db={},created=[],tabs=new Map(),actions=[],activated=[]
  const previous=globalThis.chrome
  globalThis.chrome={
    storage:{local:{async get(k){return {[k]:db[k]}},async set(o){Object.assign(db,structuredClone(o))},async remove(k){delete db[k]}}},
    tabs:{
      async create(options){created.push(options);const tab={id:created.length,status:'complete',...options};tabs.set(tab.id,tab);return tab},
      async query({windowId}){return [...tabs.values()].filter(tab=>tab.windowId===windowId)},
      async update(id,options){if(options.active)activated.push(id)},
      async get(id){return tabs.get(id)},async remove(id){tabs.delete(id)}
    },
    scripting:{async executeScript({func,args,target}){
      const action=func===oscRequest?args[0]:func.name==='checkOscDraft'?'check':args[1]
      actions.push(action)
      return [{result:await step(action,tabs.get(target.tabId),args)}]
    }}
  }
  t.after(()=>{globalThis.chrome=previous})
  return {db,created,actions,activated}
}

test('an uncommitted writer URL is not a logout and never receives a script until committed',async t=>{
  const {actions}=mockBrowser(t,()=>({error:'当前 X 账号未开通 Articles 长文权限'}))
  let urls=['','about:blank','https://x.com/compose/articles']
  chrome.tabs.get=async id=>({id,url:urls.shift()})
  await assert.rejects(creatorDraft({...article,platform:'x'},noop),/长文权限/)
  assert.deepEqual(actions,['new'])
  urls=['https://example.org/login']
  await assert.rejects(creatorDraft({...article,platform:'x'},noop),/站点已改变/)
  assert.deepEqual(actions,['new'])
  urls=['https://x.com/i/flow/login']
  await assert.rejects(creatorDraft({...article,platform:'x'},noop),/^Error: 请登录/)
  assert.deepEqual(actions,['new'])
})

test('Only stable editor IDs re-open. Never follow login pages, tracking params or a blank composer',()=>{
  assert.equal(creatorAddress('x',x+'?tracking=123#fragment'),x)
  assert.equal(creatorAddress('douyin',dy+'&next=other'),dy)
  for(const url of [x+'/other',x.replace('x.com','x.com.example.org'),x.replace('x.com','user@x.com'),x.replace('https','http'),dy])assert.equal(creatorAddress('x',url),undefined)
  for(const url of [dy+'&type=new',dy.replace('mock9','%2Fhello'),dy.replace('creation_id','other'),x])assert.equal(creatorAddress('douyin',url),undefined)
  for(const url of [dy+'&creation_id=other',dy+'&type=edit&type=new',dy.replace('mock9','undefined'),
    dy.replace('mock9','null'),dy.replace('mock9','0'),dy.replace('creation_id','draft_id')+'&draftId=other'])
    assert.equal(creatorAddress('douyin',url),undefined,url)
})

for(const [platform,url] of [['douyin',dy],['x',x]]){
  test(platform+' pins the account through a frozen save and rechecks only that draft after a switch',async t=>{
    const owner='a'.repeat(64),key='creator:'+platform+':article-1'
    let changed=true
    t.mock.method(AbortSignal,'timeout',()=>{
      const controller=new AbortController()
      setImmediate(()=>controller.abort())
      return controller.signal
    })
    const {actions,db,created}=mockBrowser(t,async(mode,tab,args)=>{
      if(mode==='new'){tab.url=url;return {ok:true,url}}
      if(mode==='plan')return {hash:'h',owner,pictures:[],url}
      assert.equal(args[2].owner,owner)
      if(mode==='save')return new Promise(()=>{})
      if(mode==='verify'&&changed)return {error:'账号已切换，请切回原账号后重试'}
      return {ok:true,url}
    })
    await assert.rejects(creatorDraft({...article,platform},noop),/账号已切换/)
    assert.equal(db[key].owner,owner)
    assert.equal(db[key].verified,undefined)
    assert.deepEqual(actions,['new','plan','write','save','verify'])
    changed=false
    const result=await creatorDraft({...article,platform,verifyOnly:true},noop)
    assert.equal(result.mediaId,platform+'-article-1')
    assert.equal(db[key].verified,true)
    assert.deepEqual(actions,['new','plan','write','save','verify','verify'])
    assert.deepEqual(created.slice(1).map(tab=>tab.url),[url,url])
  })
  test(platform+' frozen readback retries once without repeating the writer',async t=>{
    const owner='f'.repeat(64),key='creator:'+platform+':article-1'
    t.mock.method(AbortSignal,'timeout',()=>{
      const controller=new AbortController()
      setImmediate(()=>controller.abort())
      return controller.signal
    })
    const {actions,db,created}=mockBrowser(t,async(mode,tab,args)=>{
      assert.equal(mode,'verify')
      assert.equal(args[2].owner,owner)
      if(actions.length===1)return new Promise(()=>{})
      return {ok:true,url:tab.url}
    })
    db[key]={title:article.title,hash:'h',owner,url}
    await creatorDraft({...article,platform,verifyOnly:true},noop)
    assert.deepEqual(actions,['verify','verify'])
    assert.deepEqual(created.map(tab=>tab.url),[url,url])
    assert.equal(db[key].verified,true)
  })
  test(platform+' invalid account markers never get accepted or silently dropped on a repair',async t=>{
    const key='creator:'+platform+':article-1',owner='a'.repeat(64)
    const {actions,db}=mockBrowser(t,async mode=>mode==='new'?{ok:true,url}:
      {hash:'h',owner:[owner],pictures:[],url})
    await assert.rejects(creatorDraft({...article,platform},noop),/原账号/)
    assert.deepEqual(actions,['new','plan'])
    db[key]={title:article.title,hash:'h',url,owner:[owner]}
    await assert.rejects(creatorDraft({...article,platform,repair:true},noop),/原账号/)
    assert.deepEqual(actions,['new','plan'])
    db[key].owner=owner
    await assert.rejects(creatorDraft({...article,platform,repair:true},noop),/原账号/)
    assert.deepEqual(actions,['new','plan','resume'])
  })
  for(const action of ['plan','verify','save'])test(platform+' never adopts a different draft ID during '+action,async t=>{
    const next=platform==='x'?x+'1':dy.replace('mock9','newid')
    const {actions,db}=mockBrowser(t,async mode=>{
      const address=mode===action?next:url
      if(mode==='plan')return {url:address,pictures:[],hash:'h'}
      return {ok:true,url:address}
    })
    await assert.rejects(creatorDraft({...article,platform},noop),/草稿编号|原稿地址/)
    const current=db['creator:'+platform+':article-1']
    assert.notEqual(current?.url,next)
    assert.ok(!current?.verified)
    assert.equal(actions.at(-1),action)
    if(action==='plan')assert.ok(!actions.includes('write'))
  })
  test(platform+' a corrupt persisted URL cannot fall back to looking up a same-title draft',async t=>{
    const {actions,db,created}=mockBrowser(t,async()=>({ok:true,url}))
    db['creator:'+platform+':article-1']={url:'https://example.org/other',title:article.title,hash:'orig'}
    await assert.rejects(creatorDraft({...article,platform,verifyOnly:true},noop),/地址|编号/)
    assert.deepEqual(actions,[])
    assert.deepEqual(created,[])
  })
}

test('X pins a chosen blank before readiness checks and reuses its existing tab without opening a new article',async t=>{
  let ready=false
  const {created,actions,db}=mockBrowser(t,async(mode,tab,args)=>{
    if(mode==='plan'){
      assert.equal(args[2].requireBlank,true)
      assert.equal(args[2].url,x)
      return ready?{url:x,pictures:[],hash:'hash'}:{error:'编辑器未就绪'}
    }
    return {ok:true,url:x}
  })
  const data={...article,platform:'x'}
  const xBlankId=x.split('/').pop()
  chrome.tabs.query=async()=>[{id:77,url:x}]
  chrome.tabs.get=async id=>({id,url:x})
  await assert.rejects(creatorDraft({...data,xBlankId:xBlankId+'/edit'},noop),/不可用/)
  await assert.rejects(creatorDraft({...data,xBlankId},noop),/未就绪/)
  assert.equal(db['creator:x:article-1'].url,x)
  assert.equal(created.length,0)
  ready=true
  await creatorDraft({...data,repair:true},noop)
  assert.deepEqual(actions,['plan','plan','write','save','verify'])
  assert.deepEqual(created.map(tab=>tab.url),[x])
  assert.equal(db['creator:x:article-1'].requireBlank,undefined)
})

for(const [platform,url] of [['douyin',dy],['x',x]]){
  test(platform+' preserves one create through a document transition and retries only a lost read on the same ID',async t=>{
    const timer=setTimeout
    t.mock.method(globalThis,'setTimeout',fn=>timer(fn,0))
    let reads=0
    const {db,actions}=mockBrowser(t,(mode,tab)=>{
      if(mode==='new'){
        tab.url=platform==='x'?x:dy.split('?')[0]+'?type=new'
        throw Error('Frame with ID 0 was removed.')
      }
      if(mode==='plan')return {url:tab.url,pictures:[],hash:'plan'}
      if(mode==='write'){tab.url=url;return {ok:true,url}}
      if(mode==='save'){
        assert.equal(db['creator:'+platform+':article-1'].url,url)
        throw Error('Document was unloaded')
      }
      if(mode==='verify'){
        assert.equal(tab.url,url)
        if(!reads++)return undefined
        return {ok:true,url}
      }
      assert.fail(mode)
    })
    const result=await creatorDraft({...article,platform},noop)
    assert.equal(result.mediaId,platform+'-article-1')
    assert.deepEqual(actions,['new','plan','write','save','verify','verify'])
  })
  test(platform+' never repeats a lost create or accepts a redirect to an unrelated site',async t=>{
    const {actions}=mockBrowser(t,(mode,tab)=>{
      tab.url='https://example.org/compose/articles/edit/431'
      return undefined
    })
    await assert.rejects(creatorDraft({...article,platform},noop),/站点|核对草稿箱/)
    assert.deepEqual(actions,['new'])
  })
}

test('X only reuses one exact, settled tab on explicit readback and requires the native saved state',async t=>{
  const {db,actions,created,activated}=mockBrowser(t,async(mode,tab,args)=>{
    assert.equal(mode,'verify')
    assert.equal(args[2].requireSaved,true)
    return {ok:true,url:x}
  })
  db['creator:x:article-1']={title:article.title,url:x,hash:'test',count:0}
  chrome.tabs.query=async()=>[{id:4,url:x+'9'},{id:5,url:x,pendingUrl:x+'8'},{id:6,url:x}]
  chrome.tabs.get=async id=>{assert.equal(id,6);return {id,url:x}}
  await creatorDraft({...article,platform:'x',verifyOnly:true},noop)
  assert.deepEqual(actions,['verify'])
  assert.deepEqual([created,activated],[[],[]])
})

test('Douyin prepares a late summary before writing the title and only reads on recovery',async t=>{
  const calls=[]
  const {actions}=mockBrowser(t,async (mode,tab,args)=>{
    if(mode==='new')tab.url=dy
    if(mode==='plan')return {url:dy,pictures:[],hash:'hash'}
    if(mode===article.title){
      calls.push(args)
      return {matches:true}
    }
    return {ok:true,url:dy}
  })
  const data={...article,platform:'douyin',excerpt:'简介'}
  await creatorDraft(data,noop)
  await creatorDraft({...data,verifyOnly:true},noop)
  assert.ok(actions.indexOf(article.title)<actions.indexOf('write'))
  assert.equal(actions.filter(step=>step==='write').length,1)
  assert.deepEqual(calls.map(args=>args.slice(1)),[true,'verify','verify'].map(mode=>[article.title,'简介',mode]))
})

for(const [platform,url] of [['douyin',dy],['x',x]]){
  test(platform+' requires fresh readback before returning a draft, never re-creates it on retry',async t=>{
    let ok=false
    const {created,actions,activated}=mockBrowser(t,async mode=>{
      if(mode==='plan')return {url,pictures:[],hash:'hash'}
      if(mode==='verify')return {ok,url}
      return {ok:true,url}
    })
    const data={...article,platform}
    await assert.rejects(creatorDraft(data,noop),/核对草稿箱/)
    await assert.rejects(openCreatorDraft(platform,platform+'-article-1',1),/未|没有/)
    await assert.rejects(creatorDraft({...data,confirmedNoDraft:true},noop),/核对草稿箱/)
    ok=true
    const result=await creatorDraft({...data,verifyOnly:true},noop)
    assert.equal(actions.filter(m=>m==='new').length,1)
    assert.equal(actions.filter(m=>m==='write').length,1)
    assert.equal(actions.filter(m=>m==='verify').length,3)
    assert.ok(created.every(tab=>tab.active===false))
    await openCreatorDraft(platform,result.mediaId,2)
    assert.deepEqual(created.at(-1),{url,active:true,windowId:2})
    const total=created.length
    await openCreatorDraft(platform,result.mediaId,2)
    assert.deepEqual(activated,[total])
    assert.equal(created.length,total)
  })
  test(platform+' explicit repair requires a matching receipt and never starts a new article',async t=>{
    const {db,actions}=mockBrowser(t,async mode=>mode==='resume'?{url,hash:'h',pictures:[],hasText:true}:{ok:true,url})
    const data={...article,platform,repair:true}
    await assert.rejects(creatorDraft(data,noop),/核对草稿箱/)
    db['creator:'+platform+':article-1']={url,title:data.title,hash:'h'}
    await creatorDraft(data,noop)
    assert.deepEqual(actions,['resume','save','verify'])
  })
}

for(const stage of ['account','save','check','twice','changed']){
  test('OSChina keeps one draft when a page freezes on '+stage,async t=>{
    t.mock.method(AbortSignal,'timeout',()=>{
      const controller=new AbortController()
      setImmediate(()=>controller.abort())
      return controller.signal
    })
    let checks=0
    const {db,created,actions}=mockBrowser(t,async mode=>{
      if(stage===mode&&mode!=='check')return new Promise(()=>{})
      if(mode==='account')return {id:stage==='changed'&&checks?'93':'42'}
      if(mode==='save')return {id:'98765'}
      if(mode==='check'){
        if(++checks===1||stage==='twice')return new Promise(()=>{})
        return {ok:true}
      }
      assert.fail(mode)
    })
    const attempt=oschinaDraft(article,noop)
    const key='osc-draft:'+article.taskId
    if(stage==='account'){
      await assert.rejects(attempt,/未响应/)
      assert.deepEqual(actions,['account','account'])
      assert.ok(!db[key])
      return
    }
    if(stage==='save'){
      await assert.rejects(attempt,/未确认保存/)
      assert.equal(db[key].pending,true)
      await assert.rejects(oschinaDraft(article,noop),/未确认保存/)
      assert.deepEqual(actions,['account','account','save'])
      return
    }
    if(stage==='changed')await assert.rejects(attempt,/账号已切换/)
    else if(stage==='twice')await assert.rejects(attempt,/98765.*未响应/)
    else assert.equal((await attempt).url,'https://my.oschina.net/u/42/blog/ai-write/draft/98765')
    assert.equal(db[key].id,'98765')
    assert.equal(actions.filter(m=>m==='save').length,1)
    assert.equal(checks,stage==='changed'?1:2)
    assert.equal(created.length,3)
    assert.equal(created[1].url,created[2].url)
  })
}
test('OSChina recovers a first account timeout and an empty editor by reading the same draft without reposting',async t=>{
  t.mock.method(AbortSignal,'timeout',()=>{
    const controller=new AbortController()
    setImmediate(()=>controller.abort())
    return controller.signal
  })
  let accounts=0,checks=0
  const {created,actions}=mockBrowser(t,async mode=>{
    if(mode==='account')return ++accounts===1?new Promise(()=>{}):{id:'42'}
    if(mode==='save')return {id:'98765'}
    if(mode==='check')return ++checks===1?{mismatch:true,cold:true,detail:'未读到 Markdown 正文'}:{ok:true}
    assert.fail(mode)
  })
  const result=await oschinaDraft(article,noop)
  assert.equal(result.url,'https://my.oschina.net/u/42/blog/ai-write/draft/98765')
  assert.deepEqual(actions,['account','account','account','save','account','check','account','check','account'])
  assert.equal(created[1].url,created[2].url)
})
test('OSChina does not interpret unrelated redirects or a query mentioning login as logout',async t=>{
  const {actions}=mockBrowser(t,async()=>({status:403}))
  for(const [url,error] of [['https://my.oschina.net/?from=/login',/拒绝读取账号/],
    ['https://www.oschina.net/user/login',/请登录/],['https://example.org/login',/未进入指定页面/]]){
    chrome.tabs.get=async()=>({url,status:'complete'})
    await assert.rejects(oschinaDraft(article,noop),error)
  }
  assert.deepEqual(actions,['account'])
})
test('OSChina reuses a private draft receipt if the first readback fails',async t=>{
  let ok=false
  const {created,actions}=mockBrowser(t,async mode=>{
    if(mode==='account')return {id:'42'}
    if(mode==='save')return {id:'98765'}
    if(mode==='check')return {ok}
    assert.fail(mode)
  })
  await assert.rejects(oschinaDraft(article,noop),/98765/)
  ok=true
  const {url}=await oschinaDraft({...article,verifyOnly:true},noop)
  assert.equal(url,'https://my.oschina.net/u/42/blog/ai-write/draft/98765')
  assert.equal(created.at(-1).url,url)
  assert.deepEqual(actions,['account','account','save','account','check','account','check','account'])
})
test('OSChina checks the bound author before reading the saved document after a switch',async t=>{
  let owner='42'
  const {actions}=mockBrowser(t,async mode=>{
    if(mode==='account')return {id:owner}
    if(mode==='save'){owner='77';return {id:'98765'}}
    if(mode==='check')return {ok:true}
    assert.fail(mode)
  })
  await assert.rejects(oschinaDraft(article,noop),/账号已切换/)
  await assert.rejects(oschinaDraft({...article,verifyOnly:true},noop),/账号已切换/)
  assert.deepEqual(actions,['account','account','save','account','account'])
  owner='42'
  const result=await oschinaDraft({...article,verifyOnly:true},noop)
  assert.equal(result.url,'https://my.oschina.net/u/42/blog/ai-write/draft/98765')
  assert.equal(actions.filter(item=>item==='save').length,1)
  assert.equal(actions.filter(item=>item==='check').length,1)
})
test('OSChina checks the bound author again after the saved document finishes loading',async t=>{
  let owner='42',first=true
  const {actions,db}=mockBrowser(t,async mode=>{
    if(mode==='account')return {id:owner}
    if(mode==='save')return {id:'98765'}
    if(mode==='check'&&first){owner='77';first=false}
    return {ok:true}
  })
  await assert.rejects(oschinaDraft(article,noop),/账号已切换/)
  assert.equal(db['osc-draft:article-1'].id,'98765')
  await assert.rejects(oschinaDraft({...article,verifyOnly:true},noop),/账号已切换/)
  owner='42'
  const result=await oschinaDraft({...article,verifyOnly:true},noop)
  assert.equal(result.url,'https://my.oschina.net/u/42/blog/ai-write/draft/98765')
  assert.equal(actions.filter(action=>action==='save').length,1)
  assert.equal(actions.filter(action=>action==='check').length,2)
})

test('OSChina compares the receipt author even when the separate account binding is missing',async t=>{
  let user='77'
  const {db,actions}=mockBrowser(t,async mode=>mode==='account'?{id:user}:{ok:true})
  db['osc-draft:article-1']={id:'98765',user:'42',expected:'c'.repeat(64)}
  const read=()=>oschinaDraft({...article,verifyOnly:true},noop)
  await assert.rejects(read(),/账号已切换/)
  assert.deepEqual(actions,['account'])
  user='42'
  assert.equal((await read()).url,'https://my.oschina.net/u/42/blog/ai-write/draft/98765')
  assert.deepEqual(actions,['account','account','check','account'])
})

test('OSChina opens both legacy and current receipts in the current editor with the same author and draft IDs',async t=>{
  const {created}=mockBrowser(t,()=>assert.fail('opening a receipt must not write'))
  const url='https://my.oschina.net/u/42/blog/ai-write/draft/98765'
  for(const address of [url,url.replace('ai-write','write')+'?old=1']){
    await openLinkedDraft('oschina',address,3)
    assert.deepEqual(created.at(-1),{url,active:true,windowId:3})
  }
  await assert.rejects(openLinkedDraft('oschina',url.replace('98765','new'),3))
  assert.equal(created.length,2)
})

test('OSChina changes of account stop before any write',async t=>{
  let id=1
  const {actions}=mockBrowser(t,async()=>({id:String(id++)}))
  await assert.rejects(oschinaDraft(article,noop),/账号已切换/)
  assert.deepEqual(actions,['account','account'])
})

test('OSChina / validate the slots locally before upload but rely on a saved receipt for readback',async t=>{
  const {created,db,actions}=mockBrowser(t,async mode=>{
    if(mode==='account')return {id:'42'}
    assert.equal(mode,'check')
    return {ok:true}
  })
  const marker='linkgoasset'+'a'.repeat(32)
  const markdown='![配图]('+marker+')'
  const file={marker,source:'data:image/png;base64,AQID'}
  const input={...article,markdown,images:[file]}
  await assert.rejects(oschinaDraft(input,noop),/数量或顺序/)
  await assert.rejects(oschinaDraft({...input,images:[file,file]},noop),/标识无效或重复/)
  await assert.rejects(oschinaDraft({...input,markdown:'[文章]('+marker+')'},noop),/缺少图片位置/)
  await assert.rejects(oschinaDraft({...input,images:[]},noop),/缺少唯一原图/)
  assert.deepEqual(created,[])
  db['osc-draft:article-1']={id:'98765',user:'42',expected:'c'.repeat(64)}
  const result=await oschinaDraft({...article,verifyOnly:true,markdown:'',images:[]},noop)
  assert.equal(result.url,'https://my.oschina.net/u/42/blog/ai-write/draft/98765')
  assert.deepEqual(actions,['account','check','account'])
})

test('OSChina resumes a 20-image draft at image 18 after a failed upload and marker regeneration',async t=>{
  const positions=[]
  let interrupted=false
  const {db,actions}=mockBrowser(t,async(mode,tab,args)=>{
    if(mode==='account')return {id:'42'}
    if(mode==='image'){
      const {index}=args[1]
      positions.push(index)
      if(index===18&&!interrupted){interrupted=true;return {status:403}}
      return {src:'https://static.oschina.net/'+index+'.png'}
    }
    if(mode==='save'){
      assert.equal(args[1].content.split('static.oschina.net').length,21)
      return {id:'98765'}
    }
    if(mode==='check')return {ok:true}
    assert.fail(mode)
  })
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  t.after(()=>{delete globalThis.FileReader})
  function run(offset){
    const images=Array.from({length:20},(_,i)=>({marker:'linkgoasset'+String(i+offset).padStart(32,'0'),source:'data:image/png;base64,'+btoa(String(i))}))
    const html=images.map(img=>'<img src="'+img.marker+'">').join('')
    return oschinaDraft({...article,images,html,markdown:images.map(img=>'![]('+img.marker+')').join('\n')},noop)
  }
  await assert.rejects(run(0),/18\/20/)
  assert.equal(actions.includes('save'),false)
  await run(100)
  assert.deepEqual(positions,[...Array.from({length:18},(_,i)=>i+1),18,19,20])
  assert.equal(actions.filter(mode=>mode==='save').length,1)
  assert.deepEqual(Object.keys(db).sort(),['linkgo:owner:v1:oschina:article-1','osc-draft:article-1'])
  assert.match(db['linkgo:owner:v1:oschina:article-1'],/^[a-f0-9]{64}$/)
})

test('X reopens only the reserved ID once if its form fails to mount before writing',async t=>{
  let plans=0
  const {actions,created}=mockBrowser(t,async mode=>{
    if(mode==='plan'&&!plans++)return {error:'X 长文编辑器未就绪，未找到标题和正文输入框'}
    return {ok:true,url:x,hash:'test',pictures:[]}
  })
  const result=await creatorDraft({...article,platform:'x'},noop)
  assert.equal(result.mediaId,'x-'+article.taskId)
  assert.deepEqual(actions,['new','plan','plan','write','save','verify'])
  assert.ok(created.slice(1).every(tab=>tab.url===x&&!tab.active))
})

test('The ID returned by X is reserved even if the article form never mounted',async t=>{
  let fail=true
  const {actions,created}=mockBrowser(t,async mode=>{
    if(mode==='plan'&&fail)return {error:'编辑器未就绪'}
    return {ok:true,url:x,hash:'test',pictures:[]}
  })
  const data={...article,platform:'x'}
  await assert.rejects(creatorDraft(data,noop),/核对草稿箱/)
  fail=false
  await creatorDraft({...data,repair:true},noop)
  assert.equal(actions.filter(m=>m==='new').length,1)
  assert.ok(created.slice(1).every(tab=>tab.url===x))
})

test('OSChina signed-out response keeps the task retryable without sending the article',async t=>{
  const {actions}=mockBrowser(t,async()=>({status:401}))
  await assert.rejects(oschinaDraft(article,noop),/请登录开源中国/)
  assert.deepEqual(actions,['account'])
})

for(const action of ['account','image','save']){
  for(const [name,root,extra,expected] of [
    ['empty diagnostics',{errors:[]},{error:{},errors:{},err_no:0,error_code:'0'},'valid'],
    ['error map',{errors:{request:'invalid'}}],['nested errors',{}, {errors:['invalid']}],
    ['nested error',{}, {error:{message:'failed'}}],['nested service failure',{}, {error_code:'503'},503],
    ['stale login hint',{code:401,message:'请登录'}, {err_no:'429'},429],
    ['gateway',{Code:503}, {},503],['errno',{errno:17}],['redirect',{}]
  ])test('OSChina '+action+' response / '+name,async()=>{
    const fields=action==='account'?{userId:'123',code:'public-profile'}:
      action==='image'?{url:'https://static.oschina.net/photo.png'}:{id:'7410382050908812571'}
    let calls=0
    const request=runInNewContext('('+oscRequest.toString()+')',{
      AbortSignal,Blob,FormData,atob,location:new URL('https://my.oschina.net/'),
      fetch:async(url,options)=>{
        calls++
        assert.equal(options.redirect,'error')
        const response=Response.json({success:true,result:{...fields,...extra},...root})
        if(name==='redirect')Object.defineProperty(response,'redirected',{value:true})
        return response
      }
    })
    const answer=await request(action,{user:'123',title:'标题',content:'内容',data:'data:image/png;base64,YQ==',index:1})
    assert.equal(calls,1)
    if(expected==='valid')assert.equal(answer.id||answer.src,fields.userId||fields.url||fields.id)
    else{
      assert.equal(answer.id,undefined)
      assert.equal(answer.src,undefined)
      if(expected)assert.equal(answer.status,expected)
      else assert.ok(answer.invalid||answer.partial)
      assert.equal(!!answer.cooldown,expected===429)
    }
  })
}

test('OSChina cannot validate an account on another article after the check',async()=>{
  const location=new URL('https://my.oschina.net/u/42/blog/ai-write/draft/98765')
  let calls=0
  const request=runInNewContext('('+oscRequest.toString()+')',{
    location,AbortSignal,fetch:async()=>{
      calls++
      location.pathname='/u/42/blog/ai-write/draft/12345'
      return Response.json({success:true,result:{userId:'42'}})
    }
  })
  const payload={path:location.pathname}
  assert.equal((await request('account',payload)).wrongPage,true)
  assert.equal((await request('account',payload)).wrongPage,true)
  assert.equal(calls,1)
})

test('OSChina / conflicting service codes take precedence over success fields and stale login hints',async()=>{
  let payload
  const request=runInNewContext('('+oscRequest.toString()+')',{
    AbortSignal,Blob,FormData,atob,location:{origin:'https://my.oschina.net'},
    fetch:async()=>Response.json(payload)
  })
  for(const [reply,status] of [
    [{success:true,statusCode:'503',result:{userId:'77'}},503],
    [{success:false,code:401,status_code:429,message:'请登录'},429],
    [{success:false,code:503,message:'登录失效'},503],
    [{success:false,code:401,message:'未登录'},401],
    [{success:true,result:{userId:'77',errorCode:429}},429]
  ]){
    payload=reply
    const result=await request('account')
    assert.equal(result.id,undefined)
    assert.equal(result.status,status)
    assert.equal(!!result.cooldown,status===429)
  }
  for(const overrides of [{ok:false},{statusCode:'500'},{errCode:1},{result:{id:456,success:false}}]){
    payload={success:true,result:{id:456},...overrides}
    const saved=await request('save',{user:'42',title:'标题',content:'正文'})
    assert.ok(saved.invalid||saved.status)
    assert.equal(saved.id,undefined)
  }
  payload={success:true,code:'0',statusCode:200,result:{userId:'42',status:1,code:'profile',errorCode:'0'}}
  assert.equal((await request('account')).id,'42')
})

test('OSChina uses first-party upload and private Markdown draft routes only',async()=>{
  const calls=[]
  const request=runInNewContext('('+oscRequest.toString()+')',{
    AbortSignal,Blob,FormData,atob,location:{origin:'https://my.oschina.net'},
    fetch:async(url,options)=>{
      calls.push({url,options})
      const result=[{userId:23},'https://static.oschina.net/p.png',{id:456}][calls.length-1]
      return Response.json({success:true,result})
    }
  })
  const user=(await request('account')).id
  const image=await request('image',{data:'data:image/png;base64,AQID',index:1})
  const content='![封面]('+image.src+')\n\n## 标题\n\n'+article.markdown
  const id=(await request('save',{user,content,title:article.title,excerpt:'简短说明'})).id
  assert.equal(id,'456')
  assert.equal((await request('publish',{})).wrongPage,true)
  assert.deepEqual(calls.map(c=>new URL(c.url).pathname),[
    '/oschinapi/user/myDetails','/oschinapi/ai/creation/project/uploadDetail','/oschinapi/api/draft/save_draft'
  ])
  assert.equal(calls[1].options.body.get('file').size,3)
  const body=JSON.parse(calls[2].options.body)
  assert.equal(body.summary,'简短说明')
  assert.equal(body.privacy,true)
  assert.equal(body.user,23)
  assert.equal(body.contentType,1)
  assert.equal(body.content,'![封面](https://static.oschina.net/p.png)\n\n## 标题\n\n内容')
})

test('X cold verification reloads only the recorded URL and never invokes Write again',async t=>{
  let reads=0
  const {created,db,actions}=mockBrowser(t,async mode=>{
    assert.equal(mode,'verify')
    return reads++?{ok:true,url:x}:{error:'X 长文编辑器未就绪，未找到标题和正文输入框'}
  })
  db['creator:x:article-1']={url:x,title:article.title,hash:'hash'}
  await creatorDraft({...article,platform:'x',verifyOnly:true},noop)
  assert.deepEqual(actions,['verify','verify'])
  assert.ok(created.every(tab=>!tab.active&&tab.url===x))
})

for(const [platform,url] of [['douyin',dy],['x',x]]){
  for(const mode of ['pending','accepted','switched','blank','stale','twice','unbound','close']){
    test(platform+' / frozen fifth native photo on a pinned article / '+mode,async t=>{
      const owner='a'.repeat(64),order='b'.repeat(64)+'.'+'c'.repeat(64)
      const images=Array.from({length:7},(_,i)=>({marker:'linkgoasset'+String(i).repeat(32),source:'data:image/png;base64,'+btoa(String(i))}))
      const pictures=images.map(item=>item.marker),offsets=pictures.map((_,i)=>i)
      const before={createImageBitmap:globalThis.createImageBitmap,FileReader:globalThis.FileReader}
      t.after(()=>{for(const [k,v] of Object.entries(before))if(v===undefined)delete globalThis[k];else globalThis[k]=v})
      let conversions=0
      globalThis.createImageBitmap=async()=>({width:512,height:512,close(){}})
      globalThis.FileReader=class{async readAsDataURL(blob){
        conversions++
        this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
        this.onload()
      }}
      t.mock.method(AbortSignal,'timeout',()=>{
        const controller=new AbortController()
        setImmediate(()=>controller.abort())
        return controller.signal
      })
      const sent=[],closed=[]
      const {actions,created}=mockBrowser(t,async (step,tab,[,,data])=>{
        if(step==='new')tab.url=url
        const plan={url,hash:'v2:fixture',owner:mode==='unbound'?undefined:owner,pictures,offsets}
        if(step==='plan')return plan
        if(step==='picture'){
          sent.push(data.index)
          assert.equal(data.file,images[data.index].source)
          if(data.index===2&&(tab.id===1||mode==='twice'))return new Promise(()=>{})
          return {url,batchOrder:order}
        }
        if(step==='resume'){
          assert.deepEqual(closed,[1])
          assert.equal(tab.url,url)
          assert.deepEqual(data.recovery,{count:4,order})
          return {...plan,owner:mode==='switched'?'d'.repeat(64):owner,hasText:mode!=='blank',
            recovered:true,inserted:mode==='stale'?3:mode==='accepted'?5:4}
        }
        return {url,ok:true}
      })
      const remove=chrome.tabs.remove
      chrome.tabs.remove=async id=>{
        if(mode==='close')throw Error('关闭失败')
        closed.push(id)
        await remove(id)
      }
      const html=article.html+pictures.map(key=>'<p><img src="'+key+'"></p>').join('')
      const send=creatorDraft({...article,platform,images,html},noop)
      const complete=mode==='pending'||mode==='accepted'
      if(complete)await send
      else await assert.rejects(send,/草稿箱|未能关闭/)
      assert.equal(conversions,7)
      assert.ok(created.slice(1).every(tab=>tab.url===url&&!tab.active))
      assert.equal(actions.filter(s=>s==='new').length,1)
      assert.equal(actions.filter(s=>s==='write').length,1)
      assert.equal(actions.filter(s=>s==='resume').length,['unbound','close'].includes(mode)?0:1)
      assert.equal(actions.filter(s=>s==='save').length,Number(complete))
      assert.deepEqual(sent,[6,5,4,3,2,...(mode==='pending'?[2,1,0]:mode==='accepted'?[1,0]:mode==='twice'?[2]:[])])
    })
  }
}

for(const [platform,url] of [['douyin',dy],['x',x]]){
  for(const variant of ['native','firstImage','swap','lost','no placement']){
    test(platform+' validates the editor picture plan before writing / '+variant,async t=>{
      const images=['a','b','c'].map((digit,i)=>({marker:'linkgoasset'+digit.repeat(32),source:'data:image/png;base64,'+btoa(String(i))}))
      const [a,b,cover]=images.map(item=>item.marker)
      const body=[a,b,a]
      const html=article.html+body.map(key=>'<p><img src="'+key+'"></p>').join('')
      const placement=variant==='no placement'?undefined:variant==='firstImage'?'firstImage':'native'
      const pictures=variant==='swap'?[b,a,a]:variant==='lost'?[a,b]:variant==='firstImage'?[cover,...body]:body
      const before={createImageBitmap:globalThis.createImageBitmap,FileReader:globalThis.FileReader}
      t.after(()=>{for(const [k,v] of Object.entries(before))if(v===undefined)delete globalThis[k];else globalThis[k]=v})
      globalThis.createImageBitmap=async()=>({width:512,height:512,close(){}})
      globalThis.FileReader=class{async readAsDataURL(blob){
        this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
        this.onload()
      }}
      const received=[]
      const {actions}=mockBrowser(t,async(mode,tab,[,,data])=>{
        if(mode==='new')tab.url=url
        if(mode==='plan')return {url,hash:'h',pictures,offsets:pictures.map((_,i)=>i),coverPlacement:placement}
        if(mode==='picture'||mode==='cover')received.push(data.file)
        return {ok:true,url}
      })
      const sending=creatorDraft({...article,html,images,cover,coverFirst:false,platform},noop)
      if(variant==='native'||variant==='firstImage'){
        assert.equal((await sending).coverPlacement,placement)
        assert.deepEqual(received,[0,1,0,2].map(i=>images[i].source))
        assert.equal(actions.filter(mode=>mode==='cover').length,Number(variant==='native'))
      }else{
        await assert.rejects(sending,/与稿件不匹配/)
        assert.deepEqual(actions,['new','plan'])
      }
    })
  }
}

test('Douyin resumes an interrupted image on its exact draft once without replaying text',async t=>{
  const marker='linkgoasset'+'f'.repeat(32)
  const before={createImageBitmap:globalThis.createImageBitmap,FileReader:globalThis.FileReader}
  t.after(()=>{for(const [k,v] of Object.entries(before))if(v===undefined)delete globalThis[k];else globalThis[k]=v})
  globalThis.createImageBitmap=async()=>({width:512,height:512,close(){}})
  globalThis.FileReader=class{readAsDataURL(){this.result='data:image/png;base64,AA==';this.onload()}}
  const {created,actions}=mockBrowser(t,async(mode,tab)=>{
    if(mode==='new')tab.url=dy
    if(mode==='plan'||mode==='resume')return {url:dy,hash:'h',pictures:[marker],offsets:[0],inserted:mode==='resume'?1:0,hasText:mode==='resume'}
    if(mode==='picture')return {error:'抖音 第 1 处图片未上传完成（已读到 1 张，图位 1 个）'}
    return {ok:true,url:dy}
  })
  await creatorDraft({...article,platform:'douyin',html:'<p><img src="'+marker+'"></p>'+article.html,images:[{marker,source:'data:image/png;base64,AA=='}]},noop)
  assert.deepEqual(actions,['new','plan','write','picture','resume','save','verify'])
  assert.ok(created.slice(1).every(tab=>!tab.active&&tab.url===dy))
})

test('Douyin only reloads a known pre-write media stall and fills the resumed summary once',async t=>{
  let reads=0
  const intro=[]
  const {created,db,actions}=mockBrowser(t,async(mode,tab,args)=>{
    if(mode==='resume'&&!reads++)return {error:'抖音 草稿中的配图仍在加载，已停止填写'}
    if(mode==='resume')return {url:dy,hash:'h',pictures:[],hasText:true}
    if(mode===article.title)intro.push(args[3])
    return {ok:true,url:dy,matches:true}
  })
  db['creator:douyin:article-1']={url:dy,title:article.title,hash:'h'}
  await creatorDraft({...article,platform:'douyin',repair:true,excerpt:'已填标题的稿件'},noop)
  assert.deepEqual(actions,['resume','resume',article.title,'save','verify',article.title])
  assert.deepEqual(intro,[false,'verify'])
  assert.ok(created.every(tab=>!tab.active&&tab.url===dy))
})

test('Douyin never repeats a failed save even if the error mentions pending images',async t=>{
  const {db,actions}=mockBrowser(t,async mode=>mode==='resume'?{url:dy,hash:'h',pictures:[],hasText:true}:
    {error:'抖音 草稿中的配图仍在加载，已停止填写'})
  db['creator:douyin:article-1']={url:dy,title:article.title,hash:'h'}
  await assert.rejects(creatorDraft({...article,platform:'douyin',repair:true},noop),/核对草稿箱/)
  assert.deepEqual(actions,['resume','save'])
})

test('OSChina protects image parameters from splitting a Markdown table without escaping prose',async t=>{
  let sent
  const {actions}=mockBrowser(t,async(mode,_,args)=>{
    if(mode==='account')return {id:'42'}
    if(mode==='image')return {src:'https://static.oschina.net/m(a|b).png?crop=a|b&copy;=1'}
    if(mode==='save'){sent=args[1].content;return {id:'98765'}}
    if(mode==='check')return {ok:true}
    assert.fail(mode)
  })
  globalThis.FileReader=class{readAsDataURL(){this.result='data:image/png;base64,AA==';this.onload()}}
  t.after(()=>{delete globalThis.FileReader})
  const marker='linkgoasset'+'c'.repeat(32)
  const markdown='说明 (a|b) '+marker+' [链接]('+marker+')\n\n| 图片 | 值 |\n| --- | --- |\n| ![图]('+marker+') | 0 |'
  const images=[{marker,source:'data:image/png;base64,AA=='}]
  await oschinaDraft({...article,html:undefined,images,markdown},noop)
  assert.equal(sent,markdown.replace('![图]('+marker+')','![图](https://static.oschina.net/m%28a%7Cb%29.png?crop=a%7Cb&amp;copy;=1)'))
  assert.equal(actions.filter(mode=>mode==='image').length,1)
})
