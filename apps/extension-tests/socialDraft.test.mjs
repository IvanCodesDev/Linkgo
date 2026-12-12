import assert from 'node:assert/strict'
import test from 'node:test'
import {socialDraft} from '../extension/socialDraft.js'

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
      if(html)assert.equal(html.match(/data:image/g).length,2)
      else assert.equal(mode,'recover')
      return [{result:read(mode,saved)}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'xiaohongshu',taskId:'red1',title:'两处用图',html:'<img src="abc"><p>中间</p><img src="abc">',
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  return {store,modes,events,send:(verifyOnly,repair=false)=>socialDraft({...article,verifyOnly,repair},()=>{})}
}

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

test('long article never claims an interrupted image upload or an unconfirmed save',async t=>{
  const run=longArticle(t,mode=>mode==='write'?{error:'图片加载失败，请核对草稿箱'}:{opened:true})
  await assert.rejects(run.send(false),/图片加载失败/)
  await assert.rejects(run.send(true),/未确认草稿正文/)
  assert.deepEqual(run.modes,['write','recover'])
  assert.deepEqual(run.store,{})
})
