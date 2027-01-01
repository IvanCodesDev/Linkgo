import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {JSDOM} from 'jsdom'
import {hooks} from './studioHooks.mjs'
import {articleReceipt,readIntegrity} from '../../extension/deliveryIntegrity.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser'])globalThis[key]=dom.window[key]
const {needsAttention}=await import('../../studio/src/tasks.ts')
const {deliveryCorrection}=await import('../../studio/src/correctionHints.ts')
const {deliverySnapshot}=await import('../../studio/src/deliverySnapshot.ts')
const {renderDraftBody}=await import('../../studio/src/markdown.ts')
const {targets}=await import('../../studio/src/deliveryTargets.ts')
const {savedDraft}=await import('../../studio/src/deliveryReceipts.ts')
const article={targets:[],title:'secret TITLE',excerpt:'private intro',body:'<p>Private body</p>'}
const task=values=>({id:'private-task',created:123,...values,article:{...article,targets:Object.keys(values)}})
const created=(platform,checks)=>({state:'created',integrity:{platform,version:1,...checks}})
const correctionFor=(id,result,changes={})=>{
  const record=task({[id]:result})
  Object.assign(record.article,changes)
  return deliveryCorrection(record,id)
}

test('the original counts include duplicate image positions and real formulas but not code samples or cover',()=>{
  const markdown=['A $x$ and \\(z\\) with \x60$literal$\x60.',
    '![a](https://example.org/img.png) ![b](https://example.org/img.png)',
    '| a | b |\n|---|---|\n| 2 | $c$ |',
    '$$\nx\n=\ny\n$$',
    '~~~md\n$$example$$\n![example](https://example.org/img.png)\n~~~'].join('\n\n')
  const info=deliverySnapshot(renderDraftBody({...article,cover:'https://example.org/cover.png',markdown}))
  assert.equal(info.images,2)
  assert.equal(info.math,4)
  assert.equal(info.protectedMath,1)
  assert.equal(info.tables,1)
  assert.equal(info.code,1)
})

test('a general spacing warning does not load the article, a damaged old draft keeps the generic warning',()=>{
  const record=task({dingtalk:{...created('dingtalk',{body:'text',wordSpacing:'changed'}),url:'draft'}})
  let reads=0
  Object.defineProperty(record.article,'body',{get(){reads++;throw Error('unreadable')}})
  assert.equal(deliveryCorrection(record,'dingtalk').hint,'请核对正文空格')
  assert.equal(reads,0)
  Object.assign(record.dingtalk.integrity,{tables:'changed',changedTable:1})
  const result=deliveryCorrection(record,'dingtalk')
  assert.equal(reads,1)
  assert.equal(result.hint,'请核对正文空格、表格')
  assert.equal(result.review.done,false)
})

test('old receipts and successful saves need no additional UI on any destination',()=>{
  for(const id of Object.keys(targets)){
    const record=task({[id]:{state:'created',url:'https://secret.example/token'}})
    // Successful tasks must not even parse the saved article for statistics.
    let reads=0
    Object.defineProperty(record.article,'body',{get(){reads++;return '<p>sample</p>'}})
    assert.equal(deliveryCorrection(record,id),undefined,id)
    record[id]=created(id,{title:'match',body:'text'})
    assert.equal(deliveryCorrection(record,id),undefined,id)
    assert.equal(reads,0,id)
  }
})

test('versioned optional evidence is scoped and bounded and never replaces draft validation',()=>{
  const url='https://editor.csdn.net/md/?articleId=12345'
  const integrity={version:1,platform:'csdn',title:'match',body:'markdown',text:'private content'}
  const clean=readIntegrity(integrity,'csdn')
  assert.deepEqual(clean,{version:1,platform:'csdn',title:'match',body:'markdown'})
  for(const bad of [null,'private',[],{...integrity,version:2},{...integrity,platform:'juejin'},
    {...integrity,images:'https://example.org/token'},{...integrity,body:{}}]){
    assert.equal(readIntegrity(bad,'csdn'),undefined)
    assert.equal(savedDraft({url,integrity:bad},'csdn','task').integrity,undefined)
  }
  assert.deepEqual(savedDraft({url,integrity},'csdn','task').integrity,clean)
  assert.throws(()=>savedDraft({url:'https://example.org',integrity},'csdn','task'))
})

test('a receipt without readback never receives field credit and a mismatch cannot turn into a match',()=>{
  const request={platform:'csdn',excerpt:'intro',integrityVersion:1}
  const good={url:'https://editor.csdn.net/md/?articleId=12345'}
  const response=articleReceipt(request,good)
  assert.equal(response.integrity.body,'markdown')
  assert.equal(response.integrity.excerpt,'match')
  for(const platform of ['51cto','aliyun','weibo','bilibili','dingtalk','reddit','stackoverflow','tencentdocs','wechat'])
    assert.deepEqual(articleReceipt({...request,platform},good),good)
  assert.deepEqual(articleReceipt({platform:'csdn'},good),good)
  assert.equal(articleReceipt(request,{...good,error:'later'}).integrity,undefined)
  assert.equal(articleReceipt(request,{...good,verificationWarning:'not verified'}).integrity,undefined)
  assert.equal(articleReceipt(request,{...good,excerptMismatch:true}).integrity.excerpt,undefined)
  const mismatch={...created('csdn',response.integrity),excerptMismatch:true}
  assert.equal(needsAttention(mismatch),true)
  assert.equal(correctionFor('csdn',mismatch),undefined)
  assert.equal(needsAttention({...mismatch,excerptMismatch:false}),false)
})

test('platform-specific excerpts and covers alone do not generate extra actions',async()=>{
  const {articleExcerpt}=await import('../../studio/src/articleExcerpt.ts')
  const {forTarget}=await import('../../studio/src/variants.ts')
  const record=task({juejin:created('juejin',{excerpt:'match'}),csdn:{state:'created'},
    baijiahao:created('baijiahao',{title:'match',body:'text'}),notion:{state:'created'}})
  record.article.variants={juejin:{excerpt:'私'.repeat(101)},csdn:{excerpt:'',cover:''}}
  record.article.cover='https://private.example/cover'
  const intro=articleExcerpt('juejin',forTarget(record.article,'juejin').excerpt)
  assert.equal(intro.value.length,100)
  assert.ok(intro.truncated)
  assert.equal(forTarget(record.article,'csdn').cover,undefined)
  for(const id of ['csdn','baijiahao','notion'])assert.equal(articleExcerpt(id,forTarget(record.article,id).excerpt).value,'')
  for(const id of record.article.targets)assert.equal(deliveryCorrection(record,id),undefined)
})

test('platform receipts keep image, markup and equation verification distinct from local counts',()=>{
  const view=(platform,destination)=>articleReceipt({platform,destination,integrityVersion:1},{url:'draft'}).integrity
  assert.equal(view('notion').formulas,'equations')
  assert.equal(view('notion').tables,'cells')
  assert.equal(view('csdn').formulas,'source')
  assert.equal(view('csdn').images,'references')
  assert.equal(view('huawei').images,'references')
  assert.equal(view('huaweidev').images,'bytes')
  assert.equal(view('feishu',{id:'personal-drive'}).body,undefined)
  assert.equal(view('feishu',{id:'folder'}).body,'blocks')
  assert.equal(view('douyin').tables,undefined)
  assert.equal(view('infoq').images,'loaded')
})

test('post gaps use the same numbering as the composer, including a leading cover exactly once',()=>{
  const page={body:'<img src="/_linkgo/files/image/1"><img src="https://example.org/ok.png"><img src="/_linkgo/files/image/1"><img src="https://example.org/image?private=1">'}
  const receipt={...created('reddit',{title:'match',body:'text',images:'links'}),coverPlacement:'firstImage'}
  const withPlan=picturePlan=>({...receipt,integrity:{...receipt.integrity,picturePlan}})
  const both=correctionFor('reddit',withPlan('plpp'),{...page,cover:'/_linkgo/files/image/1'})
  assert.match(both.hint,/待补配图 1、3–4，1 处保留为链接/)
  assert.equal(both.hint.match(/待补配图 1/g).length,1)
  const distinct=correctionFor('reddit',withPlan('lplpp'),{...page,cover:'https://example.org/other.png'})
  assert.match(distinct.hint,/待补配图 2、4–5/)
  assert.doesNotMatch(distinct.hint,/待补配图 1/)
  assert.ok(distinct.missingPictures)
  const flattened=correctionFor('reddit',created('reddit',{tables:'changed'}),{body:'<table><tr><td>1</td></tr></table>'})
  assert.match(flattened.hint,/表格/)
})

test('saved post evidence outranks inferred picture availability and does not label captions as links',()=>{
  const page={body:'<img src="https://example.org/a"><img src="https://example.org/b"><img src="https://example.org/c">',cover:'https://example.org/d'}
  const record={version:1,platform:'reddit',title:'match',body:'text',images:'links',picturePlan:'ptpl'}
  const show=proof=>correctionFor('reddit',created('reddit',proof),page)
  const row=show(record)
  assert.ok(row.missingPictures)
  assert.match(row.hint,/待补配图 1（封面）/)
  assert.match(row.hint,/配图 2 仅保留图号/)
  assert.match(row.hint,/待补配图 3/)
  assert.match(row.hint,/1 处保留为链接/)
  assert.equal(show({...record,picturePlan:'ll'}),undefined)
  assert.equal(show({...record,picturePlan:'llll'}),undefined)
  const stale=show({...record,picturePlan:'pp'})
  assert.equal(stale.missingPictures,undefined)
  assert.doesNotMatch(stale.hint,/\d|https|example/)
  for(const picturePlan of ['http://private',null,'l'.repeat(8193),5,'l\n']){
    assert.equal(readIntegrity({...record,picturePlan},'reddit')?.picturePlan,undefined)
  }
  assert.equal(readIntegrity({...record,platform:'csdn'},'csdn')?.picturePlan,undefined)
})

test('only explicit editor matches confirm optional excerpts, including a stricter editor limit',()=>{
  for(const platform of ['tencent','oschina','infoq','douyin','xiaohongshu','toutiao','netease','sohu']){
    const req={platform,integrityVersion:1,excerpt:'personal intro'}
    const receipt={url:'draft',excerptVerified:'match'}
    const received=articleReceipt(req,receipt)
    assert.equal(received.integrity.excerpt,'match',platform)
    assert.equal(received.excerptVerified,undefined)
    assert.deepEqual(articleReceipt({platform},receipt),{url:'draft'})
    assert.equal(articleReceipt({...req,excerpt:''},receipt).integrity.excerpt,undefined)
    assert.equal(articleReceipt(req,{...receipt,excerptMismatch:true}).integrity.excerpt,undefined)
    assert.equal(articleReceipt(req,{url:'draft'}).integrity.excerpt,undefined)
    const limited=articleReceipt(req,{...receipt,excerptVerified:'field'})
    assert.equal(limited.integrity.excerpt,'field')
    assert.equal(correctionFor(platform,created(platform,limited.integrity)),undefined)
  }
})

test('a correction points to the first changed table and code block without copying user data',()=>{
  const change={body:'<table><tr><td>First</td></tr></table><table><tr><td>Second</td></tr></table><pre>source</pre>'}
  const reply={title:'match',body:'text',tables:'changed',changedTable:2,code:'changed',changedCode:1}
  const view=correctionFor('dingtalk',created('dingtalk',reply),change)
  assert.match(view.hint,/第 2 张表格/)
  assert.match(view.hint,/第 1 个代码块/)
  assert.doesNotMatch(view.hint,/First|Second|source/)
  const stale=correctionFor('dingtalk',created('dingtalk',{...reply,changedTable:3,changedCode:'private'}),change)
  assert.doesNotMatch(stale.hint,/第 3|private/)
  assert.equal(readIntegrity({version:1,platform:'dingtalk',code:'text',changedCode:1},'dingtalk').changedCode,undefined)
})

test('error messages and pending requests never create correction controls',()=>{
  const warning='secret https://example.com/private'
  const record=task({
    infoq:{state:'error',message:'平台已接收部分内容，标题数量不符（26/28）'+warning},
    xiaohongshu:{state:'error',message:'小红书重开后图片仍未载入（已加载 0/13 张）'},
    juejin:{state:'error',message:'第 2/11 张图片上传失败'},
    baijiahao:{...created('baijiahao',{code:'changed'}),verificationWarning:'代码块数量不符（3 / 4） '+warning},
    huawei:{state:'error',reason:'draftId',message:warning},
    '51cto':{state:'waitingEditor',message:warning},
    csdn:{state:'sending'},reddit:{state:'cancelled'}})
  for(const id of record.article.targets)assert.equal(deliveryCorrection(record,id),undefined,id)
  assert.ok(needsAttention(record.baijiahao))
})

test('only an active saved draft can be marked handled, never an unrelated or cancelled receipt',()=>{
  const reply={...created('reddit',{images:'links',picturePlan:'p'}),url:'draft'}
  const record=task({reddit:reply,stackoverflow:reply})
  record.article.body='<img src="https://private.example/">'
  assert.equal(deliveryCorrection(record,'stackoverflow'),undefined)
  assert.equal(deliveryCorrection({...record,cancelledAt:2},'reddit'),undefined)
  assert.equal(deliveryCorrection({...record,reddit:{...reply,url:''}},'reddit').review,undefined)
  assert.deepEqual(deliveryCorrection(record,'reddit').review,{done:false,label:'配图'})
  const done=deliveryCorrection({...record,reddit:{...reply,contentReviewed:true}},'reddit')
  assert.deepEqual(done,{review:{done:true,label:'配图'}})
})

test('only explicit content differences need action and manual review leaves the platform receipt intact',async()=>{
  const {confirmedDraft,historyMatcher,relayLabel,historyAction}=await import('../../studio/src/tasks.ts')
  const {retryableTargets,checkableTargets}=await import('../../studio/src/sendDraft.ts')
  const tencentdocs=created('tencentdocs',{title:'match',body:'text',tables:'changed',changedTable:1,code:'changed',changedCode:1})
  const reddit=created('reddit',{title:'match',body:'text',images:'links',picturePlan:'pt'})
  const dingtalk=created('dingtalk',{title:'match'})
  const draft=task({tencentdocs,reddit,dingtalk})
  draft.article.body='<table><tr><td>12</td><td>34</td></tr></table><pre>  code</pre><img src="x"><img src="y">'
  const before=structuredClone(draft)
  for(const [id,result] of [['tencentdocs',tencentdocs],['reddit',reddit]]){
    assert.equal(needsAttention(result),true)
    assert.equal(historyMatcher({status:'attention',target:id})(draft),true)
    assert.equal(confirmedDraft(result),false)
    assert.equal(relayLabel(draft,id),'待核对')
    assert.equal(historyAction(id,result),undefined)
  }
  assert.equal(needsAttention(dingtalk),false)
  assert.equal(needsAttention(created('reddit',{images:'links',picturePlan:'ll'})),false)
  assert.deepEqual(checkableTargets(draft),[])
  assert.deepEqual(retryableTargets(draft),[])
  assert.deepEqual(draft,before)
  const updated={...draft,reddit:{...reddit,contentReviewed:true},tencentdocs:{...tencentdocs,contentReviewed:true}}
  for(const id of ['tencentdocs','reddit','dingtalk'])assert.equal(deliveryCorrection(updated,id),undefined)
  assert.equal(historyMatcher({status:'attention'})(updated),false)
  assert.equal(needsAttention({...updated.reddit,excerptMismatch:true}),true)
  assert.equal(needsAttention({...updated.tencentdocs,editorError:'未打开'}),true)
  assert.equal(confirmedDraft(updated.tencentdocs),true)
  assert.equal(relayLabel(updated,'reddit'),'已建稿')
  assert.deepEqual(retryableTargets(updated),[])
  assert.deepEqual(updated.tencentdocs.integrity,before.tencentdocs.integrity)
  assert.doesNotMatch(JSON.stringify(deliveryCorrection(draft,'tencentdocs')),/Private|secret|private intro|linkgoasset|<table>/)
})

test('drive picture shifts are actionable after a saved receipt, without exposing URLs or confusing a loaded image with the correct position',async()=>{
  const proof={title:'match',body:'text',images:'loaded',imagePositions:'changed',changedImage:2}
  const changes={body:'<p><img src="https://example.org/picture">private text<img src="https://example.org/2"></p>'}
  for(const id of ['tencentdocs','dingtalk']){
    const original={...created(id,proof),url:'https://example.org/secret'}
    const row=correctionFor(id,original,changes)
    assert.equal(needsAttention(original),true)
    assert.match(row.hint,/第 2 处.*位置/)
    assert.equal(row.review.label,'配图')
    assert.doesNotMatch(JSON.stringify(row),/private|example.org|secret/)
    const done={...original,contentReviewed:true}
    assert.equal(needsAttention(done),false)
    assert.equal(correctionFor(id,done,changes).review.done,true)
    assert.equal(readIntegrity({...original.integrity,changedImage:100000},id).changedImage,undefined)
    assert.doesNotMatch(correctionFor(id,created(id,{...proof,changedImage:3}),changes).hint,/第 3/)
    const correct=correctionFor(id,created(id,{...proof,imagePositions:'match'}),changes)
    assert.equal(correct,undefined)
    const pending=correctionFor(id,created(id,{...proof,images:'count',imagePositions:'match'}),changes)
    assert.equal(pending,undefined)
    const cover=correctionFor(id,{...original,coverPlacement:'firstImage',integrity:{...original.integrity,changedImage:1}},
      {cover:'https://example.org/cover.jpg',body:'<p>只有封面</p>'})
    assert.match(cover.hint,/第 1 处图片/)
    assert.equal(cover.missingPictures,undefined)
  }
  const untrusted=created('csdn',proof)
  assert.equal(readIntegrity(untrusted.integrity,'csdn').imagePositions,undefined)
  assert.equal(needsAttention(untrusted),false)
})

test('drive checks retain only the differing text link number and local review does not change read-back',async()=>{
  const body='<p><a href="#part">本节</a><a href="https://a.example.org/a#one">私有</a>和<a href="tel:12345">电话</a></p>'
  const checks={title:'match',body:'text',links:'changed',changedLink:2,target:'private'}
  for(const id of ['tencentdocs','dingtalk','feishu']){
    const result={...created(id,checks),url:'https://secret.example.org/'}
    const row=correctionFor(id,result,{body})
    assert.equal(needsAttention(result),true)
    assert.equal(row.review.label,'链接')
    assert.match(row.hint,/第 2 个文字链接/)
    assert.doesNotMatch(JSON.stringify(row),/example|private|私有|12345/)
    const done={...result,contentReviewed:true}
    assert.equal(needsAttention(done),false)
    assert.equal(correctionFor(id,done,{body}).review.done,true)
    assert.doesNotMatch(correctionFor(id,created(id,{...checks,changedLink:3}),{body}).hint,/第 3/)
    assert.equal(correctionFor(id,created(id,{...checks,links:'match'}),{body}),undefined)
    assert.equal(correctionFor(id,created(id,{title:'match'}),{body}),undefined)
    assert.equal(readIntegrity({...result.integrity,changedLink:513},id).changedLink,undefined)
    assert.equal(readIntegrity({...result.integrity,body:undefined},id).links,undefined)
    assert.equal(readIntegrity(result.integrity,id).target,undefined)
  }
  // Only the personal Word path proves links in the rendered text.
  // A Feishu workspace block readback cannot attest to the same checks.
  assert.equal(readIntegrity(created('feishu',{...checks,body:'blocks'}).integrity,'feishu').links,undefined)
  assert.equal(readIntegrity(created('feishu',{...checks,body:undefined}).integrity,'feishu').links,undefined)
  assert.equal(readIntegrity(created('yuque',checks).integrity,'yuque').links,undefined)
})

test('a changed document outline is localised in the body row without retaining headings or inventing a new verification',()=>{
  const body='<h2>第一章</h2><p>材料</p><h3>第二个标题</h3>'
  const checks={title:'match',body:'text',headings:'changed',changedHeading:2,rawHeading:'第二个标题'}
  for(const id of ['dingtalk','tencentdocs']){
    const result={...created(id,checks),url:'https://example.org/document'}
    const row=correctionFor(id,result,{body})
    assert.equal(needsAttention(result),true)
    assert.equal(row.review.label,'小标题')
    assert.match(row.hint,/第 2 个小标题/)
    assert.doesNotMatch(JSON.stringify(row),/第二个标题|第一章|材料/)
    const done={...result,contentReviewed:true}
    assert.equal(needsAttention(done),false)
    assert.equal(correctionFor(id,done,{body}).review.done,true)
    assert.doesNotMatch(correctionFor(id,created(id,{...checks,changedHeading:3}),{body}).hint,/第 3/)
    assert.equal(correctionFor(id,created(id,{...checks,headings:'match'}),{body}),undefined)
    assert.equal(readIntegrity({...result.integrity,body:undefined},id).headings,undefined)
    assert.equal(readIntegrity({...result.integrity,changedHeading:8193},id).changedHeading,undefined)
    assert.equal(readIntegrity({...result.integrity,platform:'csdn'},'csdn').headings,undefined)
  }
})

test('drive corrections show only in-range cell and line numbers',()=>{
  const body='<table><tr><th rowspan="2">例</th><td>数据</td></tr><tr><td>私有内容</td></tr></table><pre>例\n行2<br>第三行</pre>'
  const details={changedTableRow:2,changedTableColumn:2,changedCodeLine:3}
  const visible={title:'match',body:'text',tables:'changed',changedTable:1,code:'changed',changedCode:1}
  for(const id of ['dingtalk','tencentdocs']){
    const see=extra=>correctionFor(id,created(id,{...visible,...extra}),{body})
    const row=see(details)
    assert.match(row.hint,/第 1 张表格.*第 2 行第 2 列/)
    assert.match(row.hint,/第 1 个代码块.*第 3 行/)
    assert.doesNotMatch(JSON.stringify(row),/私有内容|第三行/)
    assert.equal(row.review,undefined)
    for(const n of [0,-1,1.2,99,Infinity,'1','secret']){
      const stale=see({changedTableRow:n,changedTableColumn:n,changedCodeLine:n})
      assert.equal(stale.hint,see({}).hint)
    }
  }
  for(const integrity of [{platform:'reddit'},{platform:'dingtalk',body:'file'},{platform:'dingtalk',tables:'cells',code:'text'}]){
    const raw={version:1,...visible,...details,...integrity}
    const safe=readIntegrity(raw,raw.platform)
    for(const key of Object.keys(details))assert.equal(safe[key],undefined)
  }
})

test('document word gaps reuse the body row and require explicit evidence for a manual review',()=>{
  const proof={title:'match',body:'text',wordSpacing:'changed',words:'private'}
  for(const id of ['dingtalk','tencentdocs']){
    const result={...created(id,proof),url:'https://example.org/document'}
    assert.equal(needsAttention(result),true)
    const row=correctionFor(id,result)
    assert.match(row.hint,/空格/)
    assert.equal(row.review.label,'正文空格')
    assert.equal(correctionFor(id,{...result,contentReviewed:true}).review.done,true)
    assert.equal(needsAttention({...result,contentReviewed:true}),false)
    const both=correctionFor(id,created(id,{...proof,headings:'changed',changedHeading:1}),{body:'<h2>题目</h2><p>a b</p>'})
    assert.match(both.hint,/小标题.*空格/)
    assert.equal(readIntegrity(result.integrity,id).words,undefined)
    assert.equal(readIntegrity({...result.integrity,body:'html'},id).wordSpacing,undefined)
  }
  assert.equal(needsAttention(created('csdn',proof)),false)
})

test('document ordinals share the existing correction without revealing original values',async()=>{
  const proof={title:'match',body:'text',listNumbering:'changed',ordinals:[3,7,6]}
  for(const id of ['dingtalk','tencentdocs']){
    const saved={...created(id,proof),url:'https://example.org/document'}
    const row=correctionFor(id,saved)
    assert.equal(needsAttention(saved),true)
    assert.match(row.hint,/列表编号/)
    assert.equal(row.review.label,'列表编号')
    assert.equal(readIntegrity(saved.integrity,id).ordinals,undefined)
    assert.equal(readIntegrity({...saved.integrity,body:'file'},id).listNumbering,undefined)
    assert.equal(needsAttention({...saved,contentReviewed:true}),false)
    const mixed=correctionFor(id,created(id,{...proof,headings:'changed',wordSpacing:'changed'}))
    assert.match(mixed.hint,/小标题.*空格.*列表编号/)
    assert.equal(mixed.hint.match(/请核对/g).length,1)
  }
  assert.equal(needsAttention(created('reddit',proof)),false)
  const {prepareDriveReadback}=await import('../../studio/src/driveReadback.ts')
  const template=document.createElement('template')
  template.innerHTML='<ol start="4" reversed="private"><li value="-6">项</li><li value="private">文</li></ol>'+
    '<input value="private"><div start="private" rowspan="private" colspan="private"></div>'
  await prepareDriveReadback(template.content,true)
  assert.doesNotMatch(template.innerHTML,/private/)
  assert.equal(template.content.querySelector('ol').start,4)
  assert.equal(template.content.querySelector('ol').reversed,true)
  assert.equal(template.content.querySelector('li').value,-6)
})
