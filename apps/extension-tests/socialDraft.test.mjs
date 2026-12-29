import assert from 'node:assert/strict'
import test from 'node:test'
import {socialDraft} from '../extension/socialDraft.js'

const zhihuUrl='https://zhuanlan.zhihu.com/p/34567/edit'
function zhihuWriter(t,store={}){
  const opened=[],modes=[],tabs=new Map()
  let redirect,writeError,receipt=zhihuUrl
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  globalThis.chrome={
    tabs:{
      query:async()=>[],
      create:async({url,active})=>{
        assert.equal(active,false)
        const id=opened.push(url)
        tabs.set(id,redirect||url)
        return {id}
      },
      get:async id=>({url:tabs.get(id)}),remove:async id=>tabs.delete(id)
    },
    storage:{local:{get:async key=>key==null?{...store}:Object.fromEntries([key].flat().map(k=>[k,store[k]])),
      set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='zhihuSaveReceipt')return [{result:{url:receipt}}]
      assert.equal(func.name,'editRich')
      modes.push(args[1])
      if(args[1]==='verify'){
        assert.equal(args[4].url,zhihuUrl)
        return [{result:{ok:true}}]
      }
      return [{result:writeError?{error:writeError,pasted:true}:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'zhihu',taskId:'zhihu-photo',integrityVersion:1,title:'图文',html:'<p>原稿</p><img src="marker">',
    images:[{marker:'marker',source:'data:image/png;base64,AA=='}]}
  return {article,store,opened,modes,tabs,redirect:url=>{redirect=url},fail:message=>{writeError=message},receipt:url=>{receipt=url}}
}

test('Zhihu rechecks the original editor after a partial paste without a new write or local images',async t=>{
  const writer=zhihuWriter(t)
  const {article,store,opened,modes,tabs}=writer
  const origin='http://localhost:5176'
  const error='平台已接收部分内容，正文第 91 字起不符（P → FIGCAPTION，差异区间 2041 → 2437 字），请核对草稿箱'
  let receive
  const noop={addListener(){}}
  Object.assign(chrome.tabs,{onRemoved:noop,onUpdated:noop})
  chrome.windows={onRemoved:noop}
  chrome.runtime={onMessage:noop,onConnectExternal:noop,onMessageExternal:{addListener:fn=>{receive=fn}}}
  await import('../extension/worker.js?zhihuReadback')
  const send=(type,params=article)=>new Promise(resolve=>receive({...params,type},{origin,frameId:0},resolve))
  const run=async params=>{
    assert.deepEqual(await send('deliveryStart',params),{accepted:true})
    for(let i=0;i<20;i++){
      const {result}=await send('deliveryStatus')
      if(result)return result
      await new Promise(resolve=>setImmediate(resolve))
    }
    assert.fail('No terminal receipt')
  }
  writer.fail(error)
  assert.deepEqual(await run(article),{error,canCheckZhihu:true})
  assert.equal(store['editor:zhihu:zhihu-photo'],zhihuUrl)
  delete store['editor:zhihu:zhihu-photo']
  assert.deepEqual((await send('deliveryStatus')).result,{error,canCheckZhihu:false})
  store['editor:zhihu:zhihu-photo']=zhihuUrl
  const check={...article,verifyOnly:true,images:[{marker:'marker',source:''}]}
  const verified=await run(check)
  assert.equal(verified.url,zhihuUrl)
  assert.equal(verified.integrity.images,'positions')
  assert.deepEqual(opened,['https://zhuanlan.zhihu.com/write',zhihuUrl])
  assert.deepEqual(modes,['write','verify'])
  assert.equal(tabs.size,0)
})

test('Zhihu never records an unrelated origin as a recoverable editor after paste',async t=>{
  const writer=zhihuWriter(t)
  writer.fail('平台已接收部分内容，请核对草稿箱')
  writer.receipt('https://example.org/p/34567/edit')
  await assert.rejects(socialDraft(writer.article,()=>{}),/核对草稿箱/)
  assert.equal(writer.store['editor:zhihu:zhihu-photo'],undefined)
  await assert.rejects(socialDraft({...writer.article,verifyOnly:true},()=>{}),/地址/)
  assert.deepEqual(writer.opened,['https://zhuanlan.zhihu.com/write'])
})

test('Zhihu verifies a fresh draft on a second page and keeps subsequent retries read-only',async t=>{
  const {article,opened,modes}=zhihuWriter(t)
  assert.deepEqual(await socialDraft(article,()=>{}),{url:zhihuUrl})
  assert.deepEqual(await socialDraft({...article,confirmedNoDraft:true},()=>{}),{url:zhihuUrl})
  assert.deepEqual(opened,['https://zhuanlan.zhihu.com/write',zhihuUrl,zhihuUrl])
  assert.deepEqual(modes,['write','verify','verify'])
})

test('Zhihu refuses missing, unrelated and redirected editor addresses on readback',async t=>{
  const {article,store,opened,modes,redirect}=zhihuWriter(t)
  const check=()=>socialDraft({...article,verifyOnly:true},()=>{})
  await assert.rejects(check(),/地址/)
  store['editor:zhihu:zhihu-photo']='https://example.org/p/34567/edit'
  await assert.rejects(check(),/地址/)
  assert.deepEqual(opened,[])
  delete store['editor:zhihu:zhihu-photo']
  store['draft:zhihu:zhihu-photo']='34567'
  redirect(zhihuUrl.replace('34567','99999'))
  await assert.rejects(check(),/指定草稿/)
  assert.deepEqual(modes,[])
  assert.equal(store['editor:zhihu:zhihu-photo'],undefined)
  redirect(null)
  assert.deepEqual(await check(),{url:zhihuUrl})
  assert.deepEqual(modes,['verify'])
})

test('InfoQ readback uses one existing draft and no source files',async t=>{
  const url='https://xie.infoq.cn/draft/33'
  const store={'editor:infoq:old':url}
  const html='<img src="marker"><p>末段</p>'
  const calls=[]
  globalThis.chrome={
    tabs:{create:async opts=>{assert.deepEqual(opts,{url,active:false});calls.push('open');return {id:1}},
      get:async()=>({url}),remove:async()=>{calls.push('close')}},
    storage:{local:{get:async()=>store,set:async v=>assert.deepEqual(v,store)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      assert.deepEqual(args,['infoq','verify','示例',html,{url}])
      calls.push(args[1])
      return [{result:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'old',title:'示例',html,images:[{marker:'marker',source:''}],verifyOnly:true}
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(calls,['open','verify','close'])
})

test('InfoQ retries read the recorded draft before any write, even after a no-draft confirmation',async t=>{
  const url='https://xie.infoq.cn/draft/42'
  const store={'editor:infoq:partial':url}
  const modes=[]
  let error
  globalThis.chrome={
    tabs:{create:async opts=>{assert.equal(opts.url,url);return {id:1}},get:async()=>({url}),remove:async()=>{}},
    storage:{local:{get:async()=>store,set:async values=>assert.deepEqual(values,store)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      modes.push(args[1])
      assert.equal(args[4].url,url)
      return [{result:error?{error}:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'partial',title:'原稿',html:'<p>段落</p><img src="abc">'.repeat(12),
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  error='重开草稿后已确认尾部配图（9/12），请核对草稿箱'
  await assert.rejects(socialDraft(article,()=>{}),{message:error})
  error='InfoQ 重开后文章标题不符，请核对草稿箱'
  await assert.rejects(socialDraft({...article,confirmedNoDraft:true},()=>{}),{message:error})
  error='InfoQ 重开后标题和正文均为空，未确认保存，请核对草稿箱'
  await assert.rejects(socialDraft({...article,verifyOnly:true},()=>{}),{message:error})
  error=undefined
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(modes,['verify','verify','verify','verify'])
})

function longArticle(t,read,imageCount=2){
  const store={},modes=[],events=[]
  const url='https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
  globalThis.chrome={
    tabs:{create:async()=>({id:events.push('create')}),get:async()=>({url}),remove:async()=>{events.push('close')}},
    storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      if(func.name==='saveLongArticle'){events.push('stage');return [{result:{staged:true}}]}
      if(func.name!=='editRich')return [{result:0}]
      const [,mode,,html,saved]=args
      modes.push(mode)
      events.push(mode)
      if(html&&mode==='recover')assert.equal(html.match(/<img /g).length,imageCount)
      else if(html)assert.equal(html.match(/data:image/g).length,imageCount)
      else assert.equal(mode,'recover')
      return [{result:read(mode,saved)}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'xiaohongshu',taskId:'red1',title:'两处用图',html:'<img src="abc"><p>中间</p><img src="abc">',
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  return {article,store,modes,events,send:(verifyOnly,repair=false)=>socialDraft({...article,verifyOnly,repair},()=>{})}
}

test('XHS continues a stalled fresh paste once from its own pending receipt',async t=>{
  const receipt={uid:'same',hash:'v2:sample',imageCount:2}
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='write')return {...receipt,interrupted:true,message:'平台仍在上传',inserted:1}
    if(mode==='repair'){
      assert.deepEqual(saved,{...receipt,inserted:1,pending:true})
      return {...receipt,ready:true,insertedNow:1}
    }
    return {...receipt,opened:true}
  })
  assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
  assert.deepEqual(run.modes,['write','repair','recover'])
})

for(const stalled of [true,false])test('XHS only continues an increasing image suffix on the same article, stalled='+stalled,async t=>{
  const receipt={uid:'same',hash:'v2:test',imageCount:4}
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='recover')return {...receipt,opened:true}
    if(saved?.inserted===3)return {...receipt,ready:true,insertedNow:1}
    const inserted=saved&&!stalled?saved.inserted+1:1
    return {...receipt,interrupted:true,message:'平台提示图片上传失败',inserted}
  },4)
  run.article.html=run.article.html.repeat(2)
  if(stalled){
    await assert.rejects(run.send(false),/可继续补齐配图/)
    assert.deepEqual(run.modes,['write','repair'])
    assert.ok(!run.events.includes('stage'))
  }else{
    assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
    assert.deepEqual(run.modes,['write','repair','repair','repair','recover'])
    assert.equal(run.events.filter(e=>e==='stage').length,1)
  }
})

for(const state of ['图片状态未稳定','平台仍在上传 0/1','仍为临时预览'])
test('InfoQ continues only the verified suffix after '+state+' without pasting twice',async t=>{
  const store={},tabs=new Map(),calls=[],url='https://xie.infoq.cn/draft/42'
  let id=0
  globalThis.chrome={
    tabs:{create:async opts=>{tabs.set(++id,opts.url);return {id}},get:async i=>({url:tabs.get(i)}),remove:async i=>tabs.delete(i)},
    storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args,target})=>{
      if(func.name==='enterInfoq'){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      assert.equal(tabs.get(target.tabId),url)
      calls.push(args[1])
      if(args[1]==='write')return [{result:{error:'InfoQ 第 1/2 张图片未确认上传或位置（'+state+'），请核对草稿箱'}}]
      if(calls.length===2)return [{result:{error:'重开草稿后已确认尾部配图（1/2），请核对草稿箱'}}]
      if(args[1]==='repair')assert.deepEqual(args[4],{url,imagesOnly:true,suffix:1})
      return [{result:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'info1',title:'两图',html:'<img src="abc"><p>中段</p><img src="abc">',
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(calls,['write','verify','repair','verify'])
  assert.equal(tabs.size,0)
})

for(const stalled of [false,true])test('InfoQ rechecks the same draft after a second stall, no progress='+stalled,async t=>{
  const store={},tabs=new Map(),calls=[],url='https://xie.infoq.cn/draft/514'
  let id=0,checks=0
  globalThis.chrome={
    tabs:{create:async opts=>{tabs.set(++id,opts.url);return {id}},get:async i=>({url:tabs.get(i)}),remove:async i=>tabs.delete(i)},
    storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args,target})=>{
      if(func.name==='enterInfoq'){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(tabs.get(target.tabId),url)
      const mode=args[1]
      calls.push(mode)
      if(mode==='verify'){
        if(++checks>2)return [{result:{ok:true}}]
        return [{result:{error:'重开草稿后已确认尾部配图（'+(checks===1||stalled?6:10)+'/13），请核对草稿箱'}}]
      }
      if(mode==='repair'){
        assert.deepEqual(args[4],{url,imagesOnly:true,suffix:checks===1?6:10})
        if(checks===2)return [{result:{ok:true}}]
      }
      return [{result:{error:'InfoQ 第 2/13 张图片未确认上传或位置（平台仍在上传 0/1），请核对草稿箱'}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'info2',title:'多次暂停',html:'<p>段落</p><img src="abc">'.repeat(13),
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  const result=socialDraft(article,()=>{})
  if(stalled)await assert.rejects(result,/尾部配图/)
  else assert.deepEqual(await result,{url})
  assert.deepEqual(calls,['write','verify','repair','verify',...stalled?[]:['repair','verify']])
  assert.equal(tabs.size,0)
})

test('XHS checks expired image slots without source files and never repairs without a receipt',async t=>{
  const run=longArticle(t,mode=>{
    assert.equal(mode,'recover')
    return {error:'小红书重开后图片仍未载入，请核对草稿箱'}
  })
  await assert.rejects(run.send(false,true),/缺少小红书原稿配图回执/)
  assert.deepEqual(run.events,[])
  run.article.images[0].source=''
  await assert.rejects(run.send(true),/图片仍未载入/)
  assert.deepEqual(run.events,['create','recover','close'])
  assert.deepEqual(run.store,{})
})

test('long article requires a re-opened matching draft and recovers without another write',async t=>{
  const receipt={uid:'user',hash:'verified',imageCount:2}
  const run=longArticle(t,(mode,saved)=>{
    assert.deepEqual(saved,mode==='write'?null:receipt)
    return {opened:true,...receipt}
  })
  assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
  assert.deepEqual(run.store['red-editor:red1'],receipt)
  await run.send(false)
  assert.deepEqual(run.modes,['write','recover'])
})

test('long article closes the original tab before readback and only repairs the same receipt',async t=>{
  const receipt={uid:'user',hash:'verified',imageCount:13}
  let broken=true
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='write'||mode==='repair')return {ready:true,...receipt}
    assert.equal(saved.uid,receipt.uid)
    return broken?{error:'小红书重开后图片仍未载入（已加载 0/13 张），请核对草稿箱'}:{opened:true,...receipt}
  })
  await assert.rejects(run.send(false),/0\/13/)
  assert.deepEqual(run.events,['create','write','stage','close','create','recover','close'])
  assert.deepEqual(run.store['red-editor:red1'],{...receipt,pending:true})
  await assert.rejects(run.send(false),/0\/13/)
  await assert.rejects(run.send(true,true),/指定草稿/)
  broken=false
  assert.deepEqual(await run.send(false,true),{mediaId:'local-red1'})
  assert.deepEqual(run.store['red-editor:red1'],receipt)
  assert.deepEqual(run.modes,['write','recover','recover','repair','recover'])
})

test('a different account or missing pictures after staging are not proof of save',async t=>{
  const run=longArticle(t,mode=>mode==='write'?{ready:true,uid:'one',hash:'expected',imageCount:2}:
    {opened:true,uid:'two',hash:'expected',imageCount:1})
  await assert.rejects(run.send(false),/未确认草稿正文/)
  assert.equal(run.store['red-editor:red1'].pending,true)
})

test('an interrupted long article keeps a minimal checkpoint until explicit repair and fresh readback',async t=>{
  const receipt={uid:'one',hash:'v2:expected',imageCount:2}
  const checkpoint={...receipt,inserted:1,pending:true}
  let repaired=false
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='write')return {...receipt,interrupted:true,message:'第 1 张图片上传超时',inserted:1,html:'not persisted'}
    if(mode==='repair'){
      assert.deepEqual(saved,checkpoint)
      repaired=true
      return {ready:true,...receipt}
    }
    if(!repaired)return {error:'部分图片未加载，请核对草稿箱'}
    return {opened:true,...receipt}
  })
  await assert.rejects(run.send(false),/可继续补齐配图/)
  assert.deepEqual(run.store['red-editor:red1'],checkpoint)
  assert.ok(!run.events.includes('stage'))
  await assert.rejects(run.send(false),/部分图片未加载/)
  assert.deepEqual(run.store['red-editor:red1'],checkpoint)
  assert.deepEqual(await run.send(false,true),{mediaId:'local-red1'})
  assert.deepEqual(run.store['red-editor:red1'],receipt)
  assert.deepEqual(run.modes,['write','recover','repair','recover'])
  assert.equal(run.events.filter(e=>e==='stage').length,1)
})

test('long article never claims an interrupted image upload or an unconfirmed save',async t=>{
  const run=longArticle(t,mode=>mode==='write'?{error:'图片加载失败，请核对草稿箱'}:{opened:true})
  await assert.rejects(run.send(false),/图片加载失败/)
  await assert.rejects(run.send(true),/未确认草稿正文/)
  assert.deepEqual(run.modes,['write','recover'])
  assert.deepEqual(run.store,{})
})
