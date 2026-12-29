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
      async create(options){created.push(options);const tab={id:created.length,...options};tabs.set(tab.id,tab);return tab},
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

test('Only stable editor IDs re-open. Never follow login pages, tracking params or a blank composer',()=>{
  assert.equal(creatorAddress('x',x+'?tracking=123#fragment'),x)
  assert.equal(creatorAddress('douyin',dy+'&next=other'),dy)
  for(const url of [x+'/other',x.replace('x.com','x.com.example.org'),x.replace('x.com','user@x.com'),x.replace('https','http'),dy])assert.equal(creatorAddress('x',url),undefined)
  for(const url of [dy+'&type=new',dy.replace('mock9','%2Fhello'),dy.replace('creation_id','other'),x])assert.equal(creatorAddress('douyin',url),undefined)
})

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
  assert.deepEqual(actions,['account','account','save','check','check'])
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
    return oschinaDraft({...article,images,markdown:images.map(img=>'![]('+img.marker+')').join('\n')},noop)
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

test('OSChina uses first-party upload and private Markdown draft routes only',async()=>{
  const calls=[]
  const request=runInNewContext('('+oscRequest.toString()+')',{
    AbortSignal,Blob,FormData,atob,location:{origin:'https://my.oschina.net'},
    fetch:async(url,options)=>{
      calls.push({url,options})
      const result=[{userId:23},'https://static.oschina.net/p.png',{id:456}][calls.length-1]
      return {ok:true,json:async()=>({success:true,result})}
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
  await creatorDraft({...article,platform:'douyin',images:[{marker,source:'data:image/png;base64,AA=='}]},noop)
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
  const markdown='说明 (a|b)\n\n| 图片 | 值 |\n| --- | --- |\n| ![图]('+marker+') | 0 |'
  const images=[{marker,source:'data:image/png;base64,AA=='}]
  await oschinaDraft({...article,images,markdown},noop)
  assert.equal(sent,markdown.replace(marker,'https://static.oschina.net/m%28a%7Cb%29.png?crop=a%7Cb&amp;copy;=1'))
  assert.equal(actions.filter(mode=>mode==='image').length,1)
})
