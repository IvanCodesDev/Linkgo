import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {targets} from '../../studio/src/deliveryTargets.ts'
import {platforms} from '../../studio/src/data.ts'
import {mockReceipts} from './mockReceipts.mjs'

const file=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8')
const site=path=>file('website/'+path)
test('quick start links to the tested archive and both browser install paths',t=>{
  const guide=new JSDOM(site('docs/quick-start/index.html'))
  t.after(()=>guide.window.close())
  assert.ok(guide.window.document.querySelector('#example ~ a[download][href="../../downloads/linkgo-example.zip"]'))
  assert.match(site('index.html'),/docs\/quick-start\/#example/)
  assert.match(site('docs/index.html'),/quick-start\/#example/)
  assert.match(site('install/index.html'),/加载未打包的扩展程序/)
  assert.match(site('install/index.html'),/加载解压缩的扩展/)
})
function catalog(t,hash=''){
  const dom=new JSDOM(site('platforms/index.html'),{url:'https://example.org/platforms/'+hash,runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {window}=dom
  window.HTMLElement.prototype.scrollIntoView=()=>{}
  window.eval(site('platforms/catalog.js'))
  return window.document
}
const visible=doc=>[...doc.querySelectorAll('.catalog li:not([hidden])')].map(el=>el.id)

test('public platform list, home links and studio match actual extension capabilities',async t=>{
  let receive,capabilities
  const noop={addListener(){}}
  const manifest=JSON.parse(file('extension/manifest.json'))
  globalThis.chrome={tabs:{onRemoved:noop,onUpdated:noop},windows:{onRemoved:noop},runtime:{
    getManifest:()=>manifest,onConnectExternal:noop,onMessage:noop,onMessageExternal:{addListener(fn){receive=fn}}
  }}
  t.after(()=>{delete globalThis.chrome})
  await import('../../extension/worker.js')
  receive({type:'capabilities'},{origin:'http://127.0.0.1:5176',frameId:0},reply=>{capabilities=reply})
  const doc=catalog(t)
  const home=new JSDOM(site('index.html'),{url:'https://example.org/'})
  t.after(()=>home.window.close())
  assert.deepEqual(capabilities.loginChecks.sort(),['aliyun','juejin','volcengine','xiaohongshu'])
  const sender={origin:'http://127.0.0.1:5176',frameId:0}
  const responses=[new Response(null,{status:401}),new Response(null,{status:403}),Response.json({code:'40001'}),Response.json({data:{user_id:'0'}})]
  const reads=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    reads.push(url)
    assert.equal(options.redirect,'error')
    return responses.shift()
  })
  const check=platform=>new Promise(resolve=>receive({type:'checkLogin',platform},sender,resolve))
  for(const [id,required] of [['juejin',true],['xiaohongshu',false],['aliyun',true],['volcengine',true],['unknown',false]]){
    assert.deepEqual(await check(id),{loginRequired:required})
  }
  for(const other of [{...sender,frameId:1},{...sender,origin:'http://127.0.0.1:5173'}]){
    assert.equal(receive({type:'checkLogin',platform:'juejin'},other,()=>assert.fail('wrong origin')),undefined)
  }
  assert.equal(reads.length,4)
  assert.deepEqual(capabilities.accountPlatforms.slice().sort(),Object.keys(targets).sort())
  responses.push(Response.json({data:{user_id:'889988',name:'private'}}))
  const probe={type:'accountStatus',platform:'juejin'}
  assert.deepEqual(await new Promise(resolve=>receive(probe,sender,resolve)),{status:'in'})
  for(const other of [{...sender,frameId:1},{...sender,origin:'http://127.0.0.1:5173'}]){
    assert.equal(receive(probe,other,()=>assert.fail('wrong origin')),undefined)
  }
  assert.equal(reads.length,5)
  const active=[...doc.querySelectorAll('[data-kind=draft],[data-kind=document]')].map(el=>el.id).sort()
  assert.deepEqual(active,Object.keys(targets).sort())
  assert.deepEqual(active,[...capabilities.platforms].sort())
  assert.deepEqual(active,Object.keys(mockReceipts('coverage')).sort())
  const listed=platforms.map(([id])=>id).sort()
  assert.deepEqual([...doc.querySelectorAll('.catalog li')].map(el=>el.id).sort(),listed)
  assert.deepEqual([...home.window.document.querySelectorAll('.platform-group a')].map(a=>a.hash.slice(1)).sort(),listed)
  assert.deepEqual(listed.filter(id=>!active.includes(id)),['notion','obsidian'])
  assert.equal(doc.querySelector('[data-extension-version]').textContent,capabilities.version)
  assert.doesNotMatch(home.window.document.body.textContent,/待填写|即将上线|地址待配置/)
})

test('platform directory filters, searches aliases, handles empty results and resets pagination',t=>{
  const doc=catalog(t)
  assert.equal(visible(doc).length,20)
  doc.querySelector('#next').click()
  assert.ok(visible(doc).includes('yuque'))
  assert.equal(doc.activeElement.id,visible(doc)[0])
  doc.querySelector('[data-filter=source]').click()
  assert.deepEqual(visible(doc),['wechat','csdn','notion'])
  assert.equal(doc.querySelector('.pager').hidden,true)
  doc.querySelector('[data-filter=other]').click()
  assert.deepEqual(visible(doc),['notion','obsidian'])
  doc.querySelector('[data-filter=document]').click()
  assert.deepEqual(visible(doc),['feishu','yuque'])
  const search=doc.querySelector('input')
  search.value='b站'
  search.dispatchEvent(new doc.defaultView.Event('input'))
  assert.equal(visible(doc).length,0)
  assert.match(doc.querySelector('[role=status]').textContent,/没有匹配/)
  doc.querySelector('[data-filter=all]').click()
  assert.deepEqual(visible(doc),['bilibili'])
})
test('direct platform links reveal targets beyond the first page',t=>{
  const doc=catalog(t,'#yuque')
  assert.ok(visible(doc).includes('yuque'))
  doc.querySelector('#prev').click()
  assert.ok(visible(doc).includes('wechat'))
})

test('home reserves the title size and defers offscreen images without depending on scripts',t=>{
  const dom=new JSDOM(site('index.html'))
  t.after(()=>dom.window.close())
  const doc=dom.window.document
  const lead=doc.querySelector('h1 img')
  assert.equal(lead.getAttribute('fetchpriority'),'high')
  assert.notEqual(lead.getAttribute('loading'),'lazy')
  for(const img of doc.images){
    assert.ok(img.getAttribute('src'))
    if(img!==lead)assert.equal(img.getAttribute('loading'),'lazy',img.src)
    if(img.alt)assert.ok(img.width>0&&img.height>0,img.src)
  }
  assert.equal(doc.querySelectorAll('.creator-art img[loading=lazy]').length,3)
})

test('home pauses offscreen animations and coalesces pointer updates, including leave before paint',t=>{
  const dom=new JSDOM(site('index.html'),{runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {window}=dom,doc=window.document
  let notify,frame
  const observed=[]
  window.IntersectionObserver=class{
    constructor(callback){notify=callback}
    observe(el){observed.push(el)}
  }
  window.ResizeObserver=class{observe(){}}
  window.matchMedia=()=>({matches:false,addEventListener(){}})
  window.requestAnimationFrame=fn=>{assert.equal(frame,undefined);frame=fn;return 0}
  window.cancelAnimationFrame=id=>{assert.equal(id,0);frame=undefined}
  window.eval(site('home.js'))
  const scene=doc.querySelector('.illustration')
  const pupils=scene.querySelector('.pupils')
  assert.deepEqual(observed,[scene,...doc.querySelectorAll('.scene-demo')])
  for(const isIntersecting of [false,true]){
    notify([{target:scene,isIntersecting}])
    assert.equal(scene.classList.contains('offscreen'),!isIntersecting)
  }
  scene.getBoundingClientRect=()=>({left:0,top:0,width:100,height:100})
  const move=clientX=>scene.dispatchEvent(new window.MouseEvent('pointermove',{clientX,clientY:20}))
  move(10)
  move(90)
  frame()
  frame=undefined
  assert.equal(pupils.style.transform,'translate(2px,0px)')
  move(50)
  scene.dispatchEvent(new window.Event('pointerleave'))
  assert.equal(frame,undefined)
  assert.equal(pupils.style.transform,'')
})
