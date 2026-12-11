import {test} from 'node:test'
import assert from 'node:assert/strict'
import {coverInEditor} from '../extension/baijiahaoCover.js'
import {repairBaijiahaoCover} from '../extension/deliveryJobs.js'

const id='1880000000000000001',title='测试稿',origin='http://127.0.0.1:5176'
const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+id
const message={taskId:'old-draft',url,title,source:'data:image/png;base64,YQ=='}

test('refuses to touch an editor for another article',async t=>{
  globalThis.location=new URL(url+'0')
  t.after(()=>delete globalThis.location)
  assert.match((await coverInEditor({id,title,data:message.source})).error,/离开指定/)
})

test('can only repair the draft recorded in the extension and verifies it in a fresh tab',async t=>{
  const key='delivery:'+origin+':baijiahao:old-draft'
  const storage={[key]:{receiptId:id,result:{url,coverPlacement:'firstImage',verificationWarning:'正文待核对'}}}
  let updated=0,reopened=0
  const actions=[]
  globalThis.chrome={
    storage:{local:{get:async()=>storage,set:async v=>Object.assign(storage,v)}},
    tabs:{get:async()=>({url}),create:async opts=>{assert.deepEqual(opts,{url,active:false});return {id:7+reopened++}},remove:async tab=>assert.ok([7,8].includes(tab))},
    scripting:{executeScript:async({target,args,func})=>{
      assert.equal(func,coverInEditor)
      const payload=args[0]
      assert.equal(payload.id,id)
      if(payload.data)updated++
      actions.push([target.tabId,!!payload.data])
      return [{result:{src:'https://example.com/cover.jpg?size='+target.tabId}}]
    }}
  }
  globalThis.FileReader=class{readAsDataURL(){this.result=message.source;this.onload()}}
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  await assert.rejects(repairBaijiahaoCover({...message,url:url+'0'},origin),/先核对/)
  assert.equal(updated,0)
  const receipt=await repairBaijiahaoCover(message,origin)
  assert.equal(receipt.coverPlacement,'native')
  assert.equal(receipt.verificationWarning,'正文待核对')
  assert.deepEqual(actions,[[7,true],[8,false]])
  await repairBaijiahaoCover(message,origin)
  assert.equal(updated,1)
  assert.equal(reopened,2)
})

test('read-only cover check accepts a background thumbnail in the independent cover slot',async t=>{
  globalThis.location=new URL(url)
  const img={
    closest:()=>null,getClientRects:()=>[{}],getBoundingClientRect:()=>({width:198,height:134})
  }
  globalThis.getComputedStyle=()=>({visibility:'visible',backgroundImage:'url("https://example.com/cover.webp")'})
  const row={textContent:'设置封面 单图 三图 更换',querySelectorAll:selector=>selector==='*'?[img]:[]}
  const radio={textContent:'单图',getClientRects:()=>[{}],parentElement:row,closest:sel=>sel.includes('label')?radio:null}
  globalThis.document={querySelectorAll:selector=>
    selector.includes('news-title-input')?[{textContent:title}]:selector.includes('radio')?[radio]:[]}
  t.after(()=>{delete globalThis.location;delete globalThis.getComputedStyle;delete globalThis.document})
  assert.deepEqual(await coverInEditor({id,title,data:null}),{src:'https://example.com/cover.webp'})
  let now=0
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{now+=ms;queueMicrotask(fn)})
  // The placeholder itself may contain an icon, even a large one.
  row.querySelectorAll=selector=>selector==='*'?[img]:[{...img,textContent:'选择封面'}]
  assert.match((await coverInEditor({id,title,data:null})).error,/单图栏仍显示选择封面/)
  // An unrelated recommendation card with a cover image is not evidence.
  row.querySelectorAll=()=>[]
  const query=document.querySelectorAll
  document.querySelectorAll=selector=>selector.includes('cover')?[img]:query(selector)
  assert.match((await coverInEditor({id,title,data:null})).error,/未在独立封面栏读到图片/)
})

test('only clicks the draft action in the publishing toolbar after a separate thumbnail appears',async t=>{
  let now=0,open=false,uploaded=false,selected=false
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{now+=ms;queueMicrotask(fn)})
  const clicks=[]
  const node=textContent=>({textContent,closest:()=>null,getClientRects:()=>[{}],getAttribute:()=>null,
    querySelectorAll:()=>[],getBoundingClientRect:()=>({width:198,height:148}),scrollIntoView(){},click(){clicks.push(textContent)}})
  const thumb={...node(''),src:'https://example.com/upload.png',naturalWidth:1080,width:198}
  const tile={...node('选择封面'),click(){open=true}}
  const row={...node('设置封面 单图 三图 优质封面'),querySelectorAll:selector=>selected?(selector==='*'?[thumb]:[]):[tile]}
  const radio={...node('单图'),parentElement:row,closest:sel=>sel.includes('label')?radio:null,querySelector:()=>true}
  const confirm={...node('确定 (1)'),click(){selected=true;open=false}}
  const input={accept:'image/*',dispatchEvent(){uploaded=true}}
  const dialog={...node('选择封面 本地上传'),getClientRects:()=>open?[{}]:[],querySelectorAll:sel=>
    sel==='input[type=file]'?[input]:sel==='button'&&uploaded?[confirm]:sel==='img'&&uploaded?[thumb]:[]}
  const toolbar=node('存草稿 预览 定时发布 发布')
  const actions=['预览','发布','定时发布','存 草 稿'].map(text=>({...node(text),parentElement:toolbar}))
  globalThis.document={querySelector:()=>null,querySelectorAll:sel=>
    sel.includes('news-title-input')?[{textContent:title}]:sel.includes('radio')?[radio]:
      sel.includes('dialog')?[dialog]:sel.includes('button')?[node('存草稿'),...actions]:[]}
  globalThis.location=new URL(url)
  globalThis.getComputedStyle=()=>({visibility:'visible'})
  globalThis.DataTransfer=class{items={add:()=>{}}}
  t.after(()=>{delete globalThis.document;delete globalThis.location;delete globalThis.getComputedStyle;delete globalThis.DataTransfer})
  assert.deepEqual(await coverInEditor({id,title,data:message.source}),{src:thumb.src,saveClicked:true,saveAcknowledged:false})
  selected=false
  assert.deepEqual(await coverInEditor({id,title,data:message.source,fillOnly:true}),{src:thumb.src,filled:true})
  assert.deepEqual(clicks,['存 草 稿'])
})

test('new article uses separate cover upload and returns native only after a new read',async t=>{
  const {baijiahaoDraft}=await import('../extension/baijiahaoDraft.js')
  const steps=[]
  const urls=[]
  globalThis.chrome={
    tabs:{
      create:async opts=>{assert.equal(opts.active,false);urls.push(opts.url);return {id:urls.length}},
      get:async id=>({url:urls[id-1],status:'complete'}),
      query:async()=>[],remove:async()=>{}
    },
    scripting:{executeScript:async({args,func})=>{
      if(func===coverInEditor){
        steps.push(args[0].data?'setCover':'readCover')
        assert.equal(args[0].id,id)
        return [{result:{src:'https://example.com/cover.png'}}]
      }
      const [action,payload]=args
      steps.push(action)
      if(action==='save'){
        assert.deepEqual(payload.assets,[])
        assert.equal(payload.html,'<p>正文</p>')
        return [{result:{id}}]
      }
      return [{result:{ready:true}}]
    }}
  }
  globalThis.FileReader=class{readAsDataURL(){this.result=message.source;this.onload()}}
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const result=await baijiahaoDraft({title,html:'<p>正文</p>',images:[{marker:'cover',source:message.source}],cover:'cover'},()=>{})
  assert.deepEqual(result,{url,coverPlacement:'native'})
  assert.deepEqual(steps,['session','save','setCover','readCover','verify'])
  assert.deepEqual(urls.slice(1),[url,url,url])
})

test('clicking open binds to the new tab, waits for navigation and rechecks in a separate background tab',async t=>{
  const {setBaijiahaoCover}=await import('../extension/baijiahaoDraft.js')
  const calls=[],closed=[]
  let loading=true
  globalThis.chrome={
    tabs:{
      get:async tab=>{
        if(tab===11&&loading){loading=false;return {url:'about:blank'}}
        return {url}
      },
      create:async opts=>{
        assert.deepEqual(opts,opts.active?{url,active:true,windowId:4}:{url,active:false})
        return {id:opts.active?11:12}
      },
      remove:async id=>closed.push(id)
    },
    scripting:{executeScript:async({args,target,func})=>{
      assert.equal(func,coverInEditor)
      calls.push([target.tabId,!!args[0].data,args[0].id])
      return [{result:{src:'https://example.com/cover.png'}}]
    }}
  }
  globalThis.FileReader=class{readAsDataURL(){this.result=message.source;this.onload()}}
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  assert.deepEqual(await setBaijiahaoCover(id,title,message.source,true,4),{coverPlacement:'native'})
  assert.deepEqual(calls,[[11,true,id],[12,false,id]])
  assert.deepEqual(closed,[12])
  chrome.tabs.query=async()=>[{id:55,url,active:true},{id:56,url,active:false},{id:57,url:url+'0',active:true}]
  assert.deepEqual(await setBaijiahaoCover(id,title,message.source,false,4),{coverPlacement:'native'})
  assert.deepEqual(calls.slice(-2),[[55,true,id],[12,false,id]])
  assert.deepEqual(closed,[12,12])
  chrome.scripting.executeScript=async({args})=>[{result:args[0].data?{src:'https://example.com/cover.png'}:{error:'未在独立封面栏读到图片'}}]
  await assert.rejects(setBaijiahaoCover(id,title,message.source,true,4),/未在独立封面栏读到图片/)
  const operations=[]
  chrome.scripting.executeScript=async({args:[payload],target})=>{
    operations.push([target.tabId,!!payload.data,payload.fillOnly])
    if(!payload.data)return [{result:{error:'单图栏仍显示选择封面'}}]
    return [{result:{src:'https://example.com/cover.png',existing:!payload.fillOnly,filled:payload.fillOnly}}]
  }
  const repaired=await setBaijiahaoCover(id,title,message.source,false,4)
  assert.equal(repaired.coverPlacement,'editor')
  assert.match(repaired.coverWarning,/单图栏仍显示选择封面/)
  assert.deepEqual(operations,[[55,true,false],[12,false,false],[55,true,true]])
  operations.length=0
  assert.deepEqual(await setBaijiahaoCover(id,title,message.source,true,4),{coverPlacement:'editor'})
  assert.deepEqual(operations,[[11,true,true]])
})
