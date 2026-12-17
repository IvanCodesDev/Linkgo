import assert from 'node:assert/strict'
import test from 'node:test'
import {socialDraft} from '../extension/socialDraft.js'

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

function longArticle(t,read){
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
      if(html&&mode==='recover')assert.equal(html.match(/<img /g).length,2)
      else if(html)assert.equal(html.match(/data:image/g).length,2)
      else assert.equal(mode,'recover')
      return [{result:read(mode,saved)}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'xiaohongshu',taskId:'red1',title:'两处用图',html:'<img src="abc"><p>中间</p><img src="abc">',
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  return {article,store,modes,events,send:(verifyOnly,repair=false)=>socialDraft({...article,verifyOnly,repair},()=>{})}
}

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
