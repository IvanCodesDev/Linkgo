import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'

const origin='https://cloud.tencent.com'
const entry='/developer/article/write-new'
const draft=entry+'?draftId=first_7'
const writer=(t,options)=>browserWriter(t,{origin,fixture:'./tencentFixture.js',options,pages:url=>{
  const save='<button class="save" disabled>存草稿</button>'
  if(url.pathname===entry)return '<header><a href="/developer/user/42">作者</a></header>'+
    (options.ambiguous?'<input placeholder="另一篇标题">':'')+
    (options.hidden?'<input style="visibility:hidden" placeholder="旧标题"><input placeholder="副标题">':'')+
    '<input id="title" placeholder="请填写标题"><div class="toolbar"><input type="file" accept="image/*" hidden></div>'+
    '<main></main><button class="publish">发布</button>'+
    (options.nested?'<div class="header-btn">'+save+'</div>':save)+
    (options.twoSaves?'<button type="button">存草稿</button>':'')+'<script src="/writer.js"></script>'
}})
const article={platform:'tencent',title:'图文混排与代码',markdown:'## 正文\n\n段落'}
for(const interrupt of ['input','remount','reload','unhandled'])test('Tencent / CodeMirror 6 preserves seven pictures after a second upload '+interrupt,async t=>{
  const {deliver,events,visits,pictures}=await writer(t,{interrupt})
  const images=pictures.slice(0,7)
  const markdown=article.markdown+'\n\n'+images.map((p,i)=>'### 第 '+(i+1)+' 段\n\n![示意图]('+p.marker+')').join('\n\n')+'\n\n~~~js\nconst a = 1\n~~~'
  const result=await deliver({...article,images,markdown},155000)
  assert.equal(result.url,origin+draft,JSON.stringify({result,events,visits}))
  assert.deepEqual(events.filter(e=>'uploaded' in e).map(e=>e.uploaded),[0,1,2,3,4,5,6])
  assert.equal(events.filter(e=>'saved' in e).length,1)
  const fallback=['reload','unhandled'].includes(interrupt)
  assert.deepEqual(events.filter(e=>e.picked===1).map(e=>e.via),fallback?['picker','paste']:['picker'])
  assert.deepEqual(events.at(-1).opened,{
    title:article.title,markdown:markdown.replace(/picture-(\d+)/g,origin+'/image-$1.png')
  })
  assert.equal(visits.at(-1),draft)
})
for(const mode of ['restoreOnTitle','redirect','switchAccount'])test('Tencent / CodeMirror 6 stops before saving on '+mode,async t=>{
  const {deliver,events}=await writer(t,{[mode]:true})
  const result=await deliver({...article,images:[]})
  assert.equal(events.filter(e=>'saved' in e).length,0,JSON.stringify({events,result}))
  assert.equal(events.filter(e=>'opened' in e).length,1)
  assert.match(result.error||'',/变化|已切换|已恢复|停止|核对/)
})
for(const mode of ['nested','hidden','twoSaves','ambiguous'])test('Tencent / CodeMirror 6 distinguishes '+mode+' controls',async t=>{
  const {deliver,events}=await writer(t,{[mode]:true})
  const result=await deliver({...article,images:[]})
  const reject=['ambiguous','twoSaves'].includes(mode)
  assert.equal(events.filter(e=>e.saved).length,reject?0:1,JSON.stringify({events,result}))
  if(reject){
    assert.match(result.error||'',/多个|无法确认/)
    if(mode==='ambiguous')assert.ok(!events.some(e=>e.titleInput))
  }else assert.equal(result.url,origin+draft)
})

test('Tencent / reads a draft link when a save does not navigate the current editor',async t=>{
  const {deliver,events,visits}=await writer(t,{linkOnly:true})
  const result=await deliver({...article,images:[]},18000)
  assert.equal(result.url,origin+draft,JSON.stringify(result))
  assert.equal(events.filter(e=>e.saved).length,1)
  assert.equal(visits.at(-1),draft)
  assert.deepEqual(events.at(-1).opened,{title:article.title,markdown:article.markdown})
})

for(const permanent of [false,true])test('Tencent / CodeMirror 6 rejects a '+(permanent?'persistent':'transient')+' stale COS object with a fresh signature',async t=>{
  const {deliver,events,pictures}=await writer(t,{stale:true,permanent})
  const images=pictures.slice(0,2)
  const result=await deliver({...article,markdown:'![一](picture-0)\n\n![二](picture-1)',images})
  assert.equal(events.filter(e=>e.picked===0).length,1)
  if(permanent){
    assert.match(result.error||'',/第 2\/2 张图片.*重复|上一张/)
    assert.ok(!result.url)
    assert.ok(!events.some(e=>e.saved))
    assert.ok(events.filter(e=>e.picked===1).length<=3)
  }else{
    assert.equal(result.url,origin+draft,JSON.stringify({events,result}))
    assert.equal(events.filter(e=>e.saved).length,1)
    assert.deepEqual(events.filter(e=>e.picked===1).map(e=>e.via),['picker','paste'])
    assert.match(events.at(-1).opened.markdown,/image-0\.png.*image-1\.png/s)
  }
})
