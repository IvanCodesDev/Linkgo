import assert from 'node:assert/strict'
import test from 'node:test'
import {browserWriter} from './browserHarness.mjs'

const origin='https://developer.huawei.com'
const entry='/consumer/cn/blog/create'
const draft=origin+'/consumer/cn/blog/edit?did=0123456789198765432&editorType=2'
const article={platform:'huaweidev',taskId:'creator-huawei-test',title:'华为开发者社区图文测试',excerpt:'保留摘要',
  markdown:'## 案例\n\n![第一张](picture-0)\n\n段落\n\n![第二张](picture-1)\n\n末尾',
  html:'<h2>案例</h2><p><img src="picture-0"></p><p>段落</p><p><img src="picture-1"></p><p>末尾</p>',
  cover:'picture-2'}
const writer=(t,options)=>browserWriter(t,{origin,fixture:'./allianceFixture.js',options,
  imageHosts:['communityfile-drcn.op.hicloud.com'],pages:url=>{
    if(url.pathname!==entry)return
    const nav=options.otherRoot?'<nav ng-version="18">社区导航</nav>':''
    return nav+'<main id="writer" ng-version="18"></main><script src="/writer.js"></script>'
  }})
for(const [scenario,options] of [
  ['a slowly mounted editor',{delay:1350}],
  ['a late account',{authDelay:2050}],
  ['a separate navigation root',{otherRoot:true}],
  ['a refresh during the second upload',{reloadOnSecond:true}],
  ['a refresh following a confirmed save',{reloadAfterSave:true}]
]){
  test('Huawei Developer / packaged extension recovers from '+scenario,async t=>{
    const {deliver,pictures,events,visits}=await writer(t,options)
    const result=await deliver({...article,images:pictures.slice(0,3)})
    assert.equal(result.url,draft,JSON.stringify({result,events,visits}))
    assert.deepEqual(events.filter(e=>'uploaded' in e).map(e=>e.uploaded),[0,1,2])
    assert.equal(events.filter(e=>'saved' in e).length,1)
    assert.ok(events.some(e=>e.checked==='0123456789198765432'))
    const {saved}=events.find(e=>e.saved)
    assert.equal(saved.title,article.title)
    assert.equal(saved.summary,article.excerpt)
    assert.match(saved.coverPic,/\/image-2\.png$/)
    assert.match(saved.mdContent,/案例.*cid:pic_1.*段落.*cid:pic_2.*末尾/s)
    assert.ok(!saved.blogId)
    if(options.reloadOnSecond||options.reloadAfterSave)assert.ok(visits.length>=2)
  })
}
test('Huawei Developer / verify picture positions before opening a writer and preserve literal text',async t=>{
  const {deliver,pictures,events,visits}=await writer(t,{})
  const images=pictures.slice(0,3)
  const before=visits.slice()
  for(const patch of [
    {attempt:'missing',images:images.slice(0,2)},
    {attempt:'order',html:article.html.replace('picture-1','picture-0')},
    {attempt:'extra',images:pictures.slice(0,4)},
    {attempt:'duplicate',images:[...images,images[0]]}
  ]){
    const result=await deliver({...article,images,...patch})
    assert.match(result.error||'',/图片|配图|封面/,JSON.stringify(result))
    assert.deepEqual(visits,before)
  }
  const intro='picture-0 [链接](picture-2)\n\n'
  const lead='<p>picture-0 <a href="picture-2">链接</a></p>'
  const result=await deliver({...article,attempt:'fixed',images,markdown:intro+article.markdown,html:lead+article.html})
  assert.equal(result.url,draft,JSON.stringify(result))
  assert.deepEqual(events.filter(e=>'uploaded' in e).map(e=>e.uploaded),[0,1,2])
  const saves=events.filter(e=>e.saved)
  assert.equal(saves.length,1)
  assert.ok(saves[0].saved.mdContent.startsWith(intro))
  assert.ok(saves[0].saved.content.startsWith(lead))
  assert.equal(saves[0].saved.pictureList.length,2)
  assert.match(saves[0].saved.coverPic,/\/image-2\.png$/)
})
for(const mode of ['uploadConflict','saveConflict'])test('Huawei Developer / conflicting reply during '+mode,async t=>{
  const {deliver,pictures,events}=await writer(t,{[mode]:true})
  const result=await deliver({...article,images:pictures.slice(0,3)})
  const saving=mode==='saveConflict'
  assert.match(result.error||'',saving?/核对草稿箱/:/未确认图片上传/,JSON.stringify(result))
  assert.deepEqual(events.filter(e=>'uploaded' in e).map(e=>e.uploaded),saving?[0,1,2]:[0])
  assert.equal(events.filter(e=>e.saved).length,Number(saving))
  assert.ok(!events.some(e=>e.checked))
})
test('Huawei Developer / distinct files sharing a repeated address never enter save',async t=>{
  const {deliver,pictures,events}=await writer(t,{repeated:true})
  const result=await deliver({...article,images:pictures.slice(0,3)})
  assert.ok(!events.some(e=>e.saved||e.checked))
  assert.match(result.error||'',/第 2\/3 张图片.*重复/)
  assert.deepEqual(events.filter(e=>'uploaded' in e).map(e=>e.uploaded),[0,1])
})
test('Huawei Developer / the same file can appear twice in the body',async t=>{
  const {deliver,pictures,events}=await writer(t,{})
  const images=[pictures[0],{...pictures[1],source:pictures[0].source},pictures[2]]
  const result=await deliver({...article,images})
  assert.equal(result.url,draft,JSON.stringify(result))
  assert.equal(events.filter(e=>e.saved).length,1)
  const {saved}=events.find(e=>e.saved)
  assert.deepEqual(saved.pictureList.map(p=>p.filePath),['image-0.png','image-0.png'].map(p=>'https://communityfile-drcn.op.hicloud.com/'+p))
})
for(const mode of ['truncate','reorder','navigate','changeOnResume'])test('Huawei Developer / packaged extension guards writes on '+mode,async t=>{
  const {deliver,pictures,events}=await writer(t,{[mode]:true,reloadOnSecond:mode==='changeOnResume'})
  const result=await deliver({...article,images:pictures.slice(0,3)})
  assert.ok(!result.url,JSON.stringify({result,events}))
  assert.match(result.error||'',mode==='changeOnResume'?/账号已切换/:mode==='navigate'?/未就绪/:/未完整转换/)
  assert.deepEqual(events.filter(e=>'uploaded' in e).map(e=>e.uploaded),mode==='changeOnResume'?[0]:[0,1,2])
  assert.ok(!events.some(e=>e.saved||e.checked))
})
for(const scenario of ['multiple','guest','swap'])test('Huawei Developer / packaged extension refuses '+scenario,async t=>{
  const {deliver,pictures,events}=await writer(t,{[scenario]:true})
  const result=await deliver({...article,images:pictures.slice(0,3)})
  assert.ok(!result.url,JSON.stringify({result,events}))
  assert.match(result.error||'',scenario==='swap'?/核对草稿箱/:scenario==='guest'?/请登录/:/多个|不唯一|无法确认/)
  assert.equal(events.filter(e=>'saved' in e).length,scenario==='swap'?1:0)
  if(scenario!=='swap')assert.ok(!events.some(e=>'picked' in e))
})
