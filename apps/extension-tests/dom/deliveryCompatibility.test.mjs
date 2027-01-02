import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {JSDOM} from 'jsdom'
import {hooks,studio} from './studioHooks.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser','HTMLImageElement','HTMLAnchorElement'])globalThis[key]=dom.window[key]
const {inspectArticle}=await import('../../studio/src/preflight.ts')
const {inspectConversions,inspectionFor}=await import('../../studio/src/deliveryCompatibility.ts')
const {targets}=await import('../../studio/src/deliveryTargets.ts')
const {taskBodies}=await import('../../studio/src/sendDraft.ts')
const {deliverySnapshot}=await import('../../studio/src/deliverySnapshot.ts')
const {renderDraftBody}=await import('../../studio/src/markdown.ts')
const {forTarget,coversFor}=await import('../../studio/src/variants.ts')

const source='https://example.org/share.png'
const signed=source+'?token=PRIVATE'
const local='/_linkgo/images/local.png'
const prose='A real paragraph containing enough detail for the question editor. '.repeat(5).trim()
const article=(ids,values={})=>({id:'draft',title:'Example of a coding question',body:'<p>'+prose+'</p>',targets:ids,...values})
const check=(doc,prepare=taskBodies(doc),signal=new AbortController().signal,progress)=>
  inspectConversions(doc,inspectArticle(doc,doc.targets),inspectionFor(doc,prepare),signal,progress)
const note=(result,id,label)=>result.compatibility.platforms[id]?.find(item=>item.label===label)
const complex=[prose+' $x$','![]('+source+')','| a | b |\n|---|---|\n| 2 | $c$ |','$$\nx\n=\ny\n$$',
  '~~~md\n$$sample$$\n![example](https://example.org/fake.png)\n~~~'].join('\n\n')

for(const [name,variant] of [['default',null],['edited title',{title:'自定义文章标题'}],['legacy',{cover:source}]]){
  test('Baijiahao / keep the manual cover reminder but exclude the file on '+name,async()=>{
    const coverCrop={original:local,ratio:'16:9',x:.5,y:.5,zoom:1}
    const doc=article(['baijiahao','juejin'],{cover:signed,coverCrop,variants:variant?{baijiahao:variant}:undefined})
    const before=structuredClone(doc)
    const result=await check(doc)
    assert.deepEqual(result.blocked,[])
    assert.equal(note(result,'baijiahao','封面')?.value,'请在百家号编辑页自行选择')
    const output=forTarget(doc,'baijiahao')
    assert.equal(output.cover,undefined)
    assert.equal(output.coverCrop,undefined)
    assert.equal(output.title,variant?.title??doc.title)
    assert.deepEqual(coversFor(doc,['baijiahao']),[])
    assert.deepEqual(coversFor(doc,doc.targets),[signed])
    assert.equal(forTarget(doc,'juejin').coverCrop,coverCrop)
    assert.equal(note(await check(article(['baijiahao'])),'baijiahao','封面'),undefined)
    assert.deepEqual(doc,before)
  })
}

test('all targets rehearse the actual article without reading files, calling extensions or exposing content',async t=>{
  const doc=article(Object.keys(targets),{markdown:complex,cover:signed,excerpt:'介'.repeat(99)+'🌱'+'字'.repeat(22)})
  const original=structuredClone(doc)
  const requests=[]
  t.mock.method(globalThis,'fetch',async()=>{requests.push('fetch');throw Error('no external requests')})
  const progress=[]
  const result=await check(doc,undefined,undefined,(done,total)=>progress.push([done,total]))
  assert.deepEqual(result.blocked,[])
  assert.equal(result.allowed.length,35)
  assert.deepEqual(Object.keys(result.compatibility.platforms),doc.targets)
  assert.equal(result.compatibility.summary,deliverySnapshot(renderDraftBody(doc)).summary)
  assert.match(result.compatibility.summary,/1 处配图 · 1 张表格 · 3 处公式 · 1 段代码/)
  assert.deepEqual(progress,doc.targets.map((_,i)=>[i+1,doc.targets.length]))
  assert.deepEqual(requests,[])
  assert.deepEqual(doc,original)
  assert.doesNotMatch(JSON.stringify([result.compatibility,result.changes,result.blocked]),/PRIVATE|https?|example\.org|linkgoasset|coding|paragraph|介介介|🌱/)
  for(const id of doc.targets){
    const labels=result.compatibility.platforms[id].map(n=>n.label)
    assert.equal(labels.length,new Set(labels).size,id)
    for(const label of ['代码','封面','配图','简介','表格','公式'])assert.ok(labels.includes(label),id+' '+label)
  }
  const value=(id,field)=>note(result,id,field).value
  assert.match(value('juejin','简介'),/截短后发送 99 字/)
  assert.match(value('wechat','简介'),/120 字/)
  assert.match(value('douyin','简介'),/30 字/)
  assert.match(value('csdn','简介'),/122 字，完整发送/)
  assert.match(value('notion','简介'),/不单独/)
  assert.match(value('obsidian','简介'),/笔记属性/)
  assert.match(value('csdn','封面'),/首图/)
  assert.match(value('juejin','封面'),/独立/)
  assert.match(value('baijiahao','封面'),/自行选择/)
  assert.match(value('csdn','公式'),/1 处转为图片，2 处保留 LaTeX/)
  assert.match(value('wechat','公式'),/3 处转为图片/)
  assert.match(value('primebot','公式'),/1 处转为图片，2 处转为行内文字/)
  assert.match(value('notion','公式'),/3 处写入 Notion/)
  assert.match(value('obsidian','公式'),/3 处保留 LaTeX/)
  assert.match(value('reddit','公式'),/3 处保留 LaTeX/)
  assert.match(value('feishu','公式'),/选定位置/)
  for(const id of ['51cto','csdn','reddit','stackoverflow'])assert.match(value(id,'表格'),/1 张使用 Markdown 表格/)
  for(const id of ['x','douyin'])assert.match(value(id,'表格'),/转为逐行文字/)
  for(const id of ['tencentdocs','dingtalk'])assert.match(value(id,'配图'),/Word/)
})

test('35 targets use the same one-line summary and keep every confirmation inside its own disclosure',async()=>{
  const {createElement}=studio('react')
  const {renderToStaticMarkup}=studio('react-dom/server')
  const {DeliveryReview}=await import('../../studio/src/DeliveryReview.tsx')
  const draft=article(Object.keys(targets),{markdown:complex,cover:signed,excerpt:'摘'.repeat(150)})
  const report=await check(draft)
  const template=document.createElement('template')
  template.innerHTML=renderToStaticMarkup(createElement(DeliveryReview,{review:{article:draft,report},original:draft}))
  const panel=template.content
  assert.equal(panel.querySelectorAll('.review-row').length,35)
  assert.equal(panel.querySelectorAll('details[open],.review-filters,.review-compatibility,dl').length,0)
  assert.equal(panel.querySelector('.review-note span').textContent,'已选 35 / 35')
  for(const id of draft.targets){
    const row=panel.querySelector('[data-platform="'+id+'"]')
    const label=row.querySelector('summary')
    const status=label.querySelector('small').textContent
    assert.match(status,/^(需补图|有调整|格式通过)$/)
    assert.equal(label.textContent,targets[id].name+status,id)
    const messages=[...row.querySelectorAll('details > .review-message')].map(el=>el.textContent)
    assert.equal(messages.length,new Set(messages).size,id)
    for(const change of report.changes.filter(item=>item.platform===id))assert.ok(messages.includes(change.message),id)
    assert.doesNotMatch(row.textContent,/PRIVATE|linkgoasset|非空白字符/)
  }
})

test('repeated images, cover insertion and per-platform settings keep the writer’s picture numbers',async()=>{
  const markdown=['![]('+signed+')',prose,'![]('+source+') ![]('+local+') ![]('+signed+') ![]('+source+')'].join('\n\n')
  const doc=article(['reddit','stackoverflow','csdn','juejin'],{markdown,cover:signed,excerpt:'导语'.repeat(80),
    variants:{stackoverflow:{cover:local},csdn:{cover:''},juejin:{excerpt:'仅此一次'}}})
  const result=await check(doc)
  assert.deepEqual(result.blocked,[])
  assert.match(note(result,'reddit','配图').value,/待补配图 1、3–4，2 处保留为链接/)
  assert.match(note(result,'reddit','封面').value,/与首图相同/)
  assert.match(note(result,'stackoverflow','配图').value,/待补配图 2、4–5，2 处保留为链接/)
  assert.equal(note(result,'stackoverflow','封面').tone,'repair')
  assert.equal(note(result,'csdn','封面'),undefined)
  assert.equal(note(result,'juejin','简介').value,'4 字，完整发送')
  assert.ok(result.changes.some(n=>n.platform==='stackoverflow'&&n.message.includes('2、4–5')))
  assert.ok(!result.changes.some(n=>n.provisional))
  assert.match(note(await check({...doc,variants:{},targets:['csdn']}),'csdn','封面').value,/不重复插入/)
})

test('only a public image link needs no replacement and private mixed anchors block just the forums',async()=>{
  const doc=article(['reddit','stackoverflow','csdn'],{markdown:prose+'\n\n[caption ![]('+source+')](https://example.org/more)'})
  const result=await check(doc)
  assert.deepEqual(result.blocked,[])
  assert.equal(note(result,'reddit','配图').tone,'change')
  assert.equal(note(result,'reddit','配图').value,'1 处保留为链接')
  assert.ok(!result.changes.some(i=>i.message.includes('补图')))
  const restricted=await check({...doc,markdown:doc.markdown.replace('more','more?token=PRIVATE')})
  assert.deepEqual(restricted.allowed,['csdn'])
  assert.equal(restricted.blocked.length,2)
  for(const issue of restricted.blocked){
    assert.match(issue.message,/第 1 张图带有受限链接/)
    assert.doesNotMatch(issue.message,/PRIVATE|https/)
  }
})

test('Stack Overflow uses the final substituted Markdown at both length boundaries',async()=>{
  const replacement=' [配图 1](<'+source+'>)'
  for(const size of [219,220,30000,30001]){
    const markdown='a'.repeat(size-replacement.length)+' ![]('+source+')'
    const result=await check(article(['stackoverflow','reddit'],{markdown}))
    if(size===219||size===30001){
      assert.deepEqual(result.allowed,['reddit'])
      assert.match(result.blocked[0].message,new RegExp('当前 '+size+' 个字符'))
    }else{
      assert.deepEqual(result.blocked,[])
      assert.match(note(result,'stackoverflow','正文').value,new RegExp(size+' / 30000'))
      assert.ok(!result.changes.some(n=>n.message.includes('220')))
    }
  }
})

test('a site rejecting an equation, table or a missing glyph does not prevent a safe route',async()=>{
  const bad=article(['wechat','primebot','csdn','notion','obsidian'],{markdown:prose+'\n\n$x$\n\n$$\\frac{$$'})
  const eq=await check(bad)
  assert.deepEqual(eq.allowed,['csdn','notion','obsidian'])
  assert.deepEqual(eq.blocked.map(error=>error.platform),['wechat','primebot'])
  for(const error of eq.blocked)assert.match(error.message,/第 2 处公式转换失败/)
  const tooLong=await check(article(['notion','csdn'],{markdown:'$'+'a'.repeat(1001)+'$'}))
  assert.deepEqual(tooLong.allowed,['csdn'])
  assert.match(tooLong.blocked[0].message,/Notion 公式.*1000/)
  const broken=await check(bad,async target=>{
    if(target==='wechat')throw Error('转换后正文 '+signed)
    return '<p>普通文章</p>'
  })
  assert.deepEqual(broken.blocked,[{platform:'wechat',message:'未能完成格式转换，请检查原文排版或重新检查'}])
  const grid='<table><tr><td rowspan="2">a</td><td>b</td></tr><tr><td>c</td></tr></table>'
  const result=await check(article(['csdn','51cto','x'],{body:grid}))
  assert.deepEqual(result.blocked,[])
  assert.match(note(result,'csdn','表格').value,/保留 HTML/)
  assert.ok(result.changes.some(n=>n.platform==='csdn'&&n.message.includes('保留 HTML')))
  assert.match(note(result,'51cto','表格').value,/Markdown/)
  assert.ok(!result.changes.some(n=>n.platform==='51cto'))
  const nested=await check(article(['51cto','obsidian'],{body:'<table><tr><td>'+grid+'</td></tr></table>'}))
  assert.deepEqual(nested.allowed,['obsidian'])
  assert.match(nested.blocked[0].message,/嵌套表格/)
})

test('a Feishu folder selects the actual conversion pass, and an unset folder does not assume either route',async()=>{
  const draft=article(['feishu'],{markdown:'一个符号 $x$ 和一行说明。\n\n$$a=b$$'})
  const deferred=await check(draft)
  assert.deepEqual(deferred.blocked,[])
  assert.match(note(deferred,'feishu','正文').value,/选择保存位置/)
  assert.doesNotMatch(note(deferred,'feishu','公式').value,/\d 处/)
  const personal=await check({...draft,destinations:{feishu:{id:'personal-drive'}}})
  assert.match(note(personal,'feishu','正文').value,/Word/)
  assert.match(note(personal,'feishu','公式').value,/1 处转为图片，1 处转为行内文字/)
  assert.ok(personal.changes.some(n=>n.message.includes('行内文字')))
  const cloud=await check({...draft,destinations:{feishu:{id:'other-folder'}}})
  assert.match(note(cloud,'feishu','公式').value,/2 处保留 LaTeX/)
  assert.deepEqual(cloud.changes,[])
})

test('Obsidian validates the same assets and compact tables without opening a vault',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('inspection must not fetch attachments'))
  const doc=article(['obsidian'],{markdown:'![]('+source+')\n\n![]('+source+')\n\n| 甲 | 乙 |\n| --- | --- |\n| A | B |',cover:source})
  const result=await check(doc)
  assert.deepEqual(result.blocked,[])
  assert.match(note(result,'obsidian','正文').value,/1 个素材文件/)
  assert.match(note(result,'obsidian','配图').value,/2 处/)
  assert.match(note(result,'obsidian','表格').value,/1 张使用 Markdown/)
  const invalid=await check(article(['obsidian'],{markdown:prose+'\n\n![private-label](./missing-image.png)'}))
  assert.equal(invalid.allowed.length,0)
  assert.match(invalid.blocked[0].message,/图片或附件/)
  assert.doesNotMatch(invalid.blocked[0].message,/private|missing-image/)
})

test('format rehearsals are coalesced per conversion and stopped on cancellation, even after an await',async()=>{
  const doc=article(['csdn','tencent','juejin','huawei','wechat','infoq','primebot'],{body:'<p>说明 $x$ </p>'})
  const calls=[]
  const prepare=taskBodies(doc)
  const result=await check(doc,async target=>{calls.push(target);return prepare(target)})
  assert.deepEqual(result.allowed,doc.targets)
  assert.deepEqual(calls,[undefined,'markdown','wechat','infoq'])
  assert.match(note(result,'huawei','公式').value,/LaTeX/)
  const controller=new AbortController()
  const progress=[]
  const interrupted=check(doc,async target=>{
    if(target==='wechat')controller.abort()
    return prepare(target)
  },controller.signal,done=>progress.push(done))
  await assert.rejects(interrupted,{name:'AbortError'})
  assert.deepEqual(progress,[1,2,3,4])
  await assert.rejects(check(doc,()=>assert.fail('already aborted'),controller.signal),{name:'AbortError'})
  const blocked=article(['wechat'],{title:''})
  assert.equal((await check(blocked,()=>assert.fail('invalid title'))).allowed.length,0)
})

test('an HTML cell with a linked caption retains the number without advertising the image as a public link',async()=>{
  const markdown=prose+'\n\n<table><tr><td rowspan="2"><a href="https://example.org/page">caption <img src="'+source+'"></a></td><td>other</td></tr><tr><td>end</td></tr></table>'
  const result=await check(article(['reddit','stackoverflow'],{markdown}))
  assert.deepEqual(result.blocked,[])
  for(const id of result.allowed){
    assert.equal(note(result,id,'配图').tone,'repair')
    assert.match(note(result,id,'配图').value,/配图 1 仅保留图号/)
    assert.ok(!result.changes.some(i=>i.message.includes('保留为链接')))
  }
})

test('changing a target cover changes picture offset without mutating the earlier rehearsal',async()=>{
  const draft=article(['reddit','stackoverflow'],{markdown:prose+'\n\n![]('+signed+')',cover:source})
  const previous=await check(draft)
  const changed=await check({...draft,variants:{reddit:{cover:''}}})
  assert.match(note(previous,'reddit','配图').value,/待补配图 2/)
  assert.match(note(changed,'reddit','配图').value,/待补配图 1/)
  assert.equal(note(changed,'reddit','封面'),undefined)
  assert.match(note(changed,'stackoverflow','配图').value,/待补配图 2/)
})

test('personal Feishu filenames are checked only for that route and allow a per-target title',async()=>{
  const personal={feishu:{id:'personal-drive'}}
  for(const title of ['章节 / 示例','暂定:第 2 篇','示例\n附录','🌱'.repeat(80)+'x']){
    const draft=article(['feishu','csdn'],{title,destinations:personal})
    const result=await check(draft)
    assert.deepEqual(result.allowed,['csdn'])
    assert.match(result.blocked[0].message,/文件名|160/)
    assert.deepEqual((await check({...draft,destinations:{feishu:{id:'work'}}})).blocked,[])
    assert.deepEqual((await check({...draft,destinations:undefined})).blocked,[])
    assert.deepEqual((await check({...draft,variants:{feishu:{title:'🌱'.repeat(80)}}})).blocked,[])
  }
})

test('the Huawei Developer length check runs after conversion, independently of Huawei Cloud and shared tables',async()=>{
  const ids=['oschina','huaweidev','huawei','volcengine']
  const make=markdown=>check(article(ids,{markdown}))
  for(const n of [50000,50001]){
    const checked=await make('文'.repeat(n))
    if(n===50000){
      assert.deepEqual(checked.allowed,ids)
      assert.match(note(checked,'huaweidev','正文').value,/50000 \/ 50000/)
    }else{
      assert.deepEqual(checked.allowed,['oschina','huawei','volcengine'])
      assert.match(checked.blocked[0].message,/50000/)
    }
    assert.match(note(checked,'volcengine','正文').value,/100000/)
  }
  const joined=await make('文'.repeat(49997)+'\r\n\r\nA')
  assert.deepEqual(joined.blocked,[])
  const images=await make('文'.repeat(49970)+' ![]('+source+')')
  assert.equal(note(images,'huaweidev','正文').tone,'change')
  assert.match(note(images,'huaweidev','正文').value,/49976 .*未含图片地址/)
  assert.equal(note(images,'volcengine','正文').tone,'info')
  const compact=await make('文'.repeat(49800)+'\n\n<table><tr><th>编号</th><th>面积</th></tr><tr><td><div class="notion-table-cell">'+(' '.repeat(500))+'1</div></td><td>88</td></tr></table>')
  assert.deepEqual(compact.blocked,[])
  assert.match(note(compact,'huaweidev','表格').value,/Markdown/)
})

test('metadata-only reviews share successful conversions while changes to source, covers and file checks are honored',async()=>{
  const doc=article(['juejin','wechat','reddit','stackoverflow'],{
    markdown:prose+' $x$\n\n![]('+signed+')',cover:source,excerpt:'短简介'
  })
  let calls=0
  const real=taskBodies(doc)
  const session=inspectionFor(doc,async target=>{calls++;return real(target)})
  const run=(article,report=inspectArticle(article,article.targets))=>
    inspectConversions(article,report,session,new AbortController().signal)
  const first=await run(doc)
  assert.match(note(first,'reddit','配图').value,/待补配图 2/)
  const adjusted={...doc,variants:{juejin:{excerpt:'摘'.repeat(105)}}}
  assert.equal(inspectionFor(adjusted,taskBodies(adjusted),session),session)
  const originalCalls=calls
  const recheck=await run(adjusted)
  assert.equal(calls,originalCalls)
  assert.match(note(recheck,'juejin','简介').value,/100 字/)
  assert.ok(recheck.changes.some(n=>n.platform==='juejin'&&n.message.includes('100')))
  assert.match(note(first,'juejin','简介').value,/3 字/)
  const newPlan=inspectArticle(adjusted,adjusted.targets)
  newPlan.allowed=newPlan.allowed.filter(id=>id!=='wechat')
  newPlan.blocked.push({platform:'wechat',message:'封面图片无法读取'})
  const missing=await run(adjusted,newPlan)
  assert.ok(!missing.allowed.includes('wechat'))
  assert.ok(!missing.changes.some(n=>n.platform==='wechat'))
  const coverChanged=await run({...doc,variants:{reddit:{cover:''}}})
  assert.equal(calls,originalCalls+1)
  assert.match(note(coverChanged,'reddit','配图').value,/待补配图 1/)
  assert.match(note(coverChanged,'stackoverflow','配图').value,/待补配图 2/)
  for(const patch of [{markdown:prose},{body:'<p>Different image bytes</p>'}]){
    const other={...doc,...patch}
    assert.notEqual(inspectionFor(other,taskBodies(other),session),session)
    await assert.rejects(run(other),/稿件已更改/)
  }
})

test('a transient conversion error is not retained during the next review of the same draft',async()=>{
  const doc=article(['primebot','infoq'],{body:'<p>$x$</p>'})
  const real=taskBodies(doc)
  let attempts=0
  const session=inspectionFor(doc,async id=>{
    if(id&&++attempts===1)throw Error('short failure')
    return real(id)
  })
  const run=()=>inspectConversions(doc,inspectArticle(doc,doc.targets),session,new AbortController().signal)
  assert.deepEqual((await run()).allowed,[])
  assert.equal(attempts,1)
  assert.deepEqual((await run()).allowed,doc.targets)
  assert.equal(attempts,2)
})

test('a linked local original is one picture on all publishing paths and remains clickable in Markdown backups',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('no downloads during inspection'))
  const {prepareContent}=await import('../../studio/src/deliveryContent.ts')
  const {renderDraftBody}=await import('../../studio/src/markdown.ts')
  const path='/_linkgo/files/image/99'
  const markup=[
    prose,
    '[![封面]('+path+' "图 1")]('+path+')',
    '[![案例][图]][图]',
    '[图]: '+path,
    '<table><tr><td><a href="'+path+'"><img src="'+path+'" alt="表内"></a></td><td>列</td></tr></table>',
    '[![链接图]('+path+')](https://example.org/article)',
    '~~~md\n[![literal](path)](path)\n~~~'
  ].join('\n\n')
  const doc=article(Object.keys(targets),{markdown:markup})
  const review=await check(doc)
  assert.deepEqual(review.blocked,[])
  const original=renderDraftBody(doc)
  for(const id of doc.targets){
    if(id==='obsidian')continue
    const result=prepareContent(doc,id,original)
    const html=result.fragment.innerHTML
    assert.doesNotMatch(html,/_linkgo\/files/,id)
    assert.doesNotMatch(result.markdown,/_linkgo\/files/,id)
    assert.equal(result.fragment.content.querySelectorAll('img').length,4,id)
    assert.equal(result.fragment.content.querySelectorAll('a').length,1,id)
    assert.equal(result.fragment.content.querySelector('a')?.getAttribute('href'),'https://example.org/article',id)
    assert.equal(result.markers.size,1)
    assert.equal(result.positions.get(path)?.join(','),'1,2,3,4')
    if(result.markdown){
      assert.ok(result.markdown.includes('https://example.org/article'),id)
      assert.ok(result.markdown.includes('[![literal](path)](path)'),id)
    }
    if(id==='reddit'||id==='stackoverflow'){
      assert.equal(result.postPictures.length,4)
      assert.equal(result.postPictures.filter(p=>p.wrapper).length,1)
    }
  }
  assert.equal(doc.markdown,markup)
  assert.equal(renderDraftBody(doc),original)
  assert.ok(original.includes('href="'+path+'"'))
})

test('self-link handling never drops a caption, a download or a link to a different local file',async()=>{
  const {prepareContent}=await import('../../studio/src/deliveryContent.ts')
  const local='/_linkgo/files/image/99'
  for(const [href,sub,attr] of [[local,'查看原图',''],[local+'9','',''],[local+'#other','',''],[local,'','download']]){
    const body='<p>本地文件 <a href="'+href+'" '+attr+'><img src="'+local+'" alt="样本">'+sub+'</a></p>'
    const doc=article(['csdn','obsidian'],{body})
    assert.ok(inspectArticle(doc,doc.targets,undefined,body).blocked.some(item=>item.platform==='csdn'))
    assert.throws(()=>prepareContent(doc,'csdn',body),/本地音视频或附件/)
  }
})

test('Notion row blocking carries only the row number, before media or other target processing',async t=>{
  const requests=[]
  t.mock.method(globalThis,'fetch',async url=>{requests.push(url);throw Error('no media allowed')})
  const cell='<td>PRIVATE'+('数'.repeat(76000))+'</td>'
  const body='<p>开头</p><table><tr><td>甲</td><td>乙</td></tr><tr>'+cell+cell+'</tr></table>'
  const result=await check(article(['notion'],{body}))
  assert.equal(result.allowed.length,0)
  assert.match(result.blocked[0].message,/Notion 表格第 2 行/)
  assert.doesNotMatch(result.blocked[0].message,/PRIVATE/)
  assert.deepEqual(requests,[])
})

test('a code image only blocks ModelScope even when another rich platform was inspected first',async()=>{
  const body='<p>前文</p><pre>保留图片<img src="'+signed+'"></pre>'
  for(const ids of [['modelscope','primebot'],['primebot','modelscope']]){
    const result=await check(article(ids,{body}))
    assert.deepEqual(result.allowed,['primebot'])
    assert.equal(result.blocked[0].platform,'modelscope')
    assert.match(result.blocked[0].message,/魔搭代码块.*图片/)
    assert.doesNotMatch(JSON.stringify(result.blocked),/PRIVATE|example\.org/)
  }
})
