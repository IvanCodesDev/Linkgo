import test from 'node:test'
import assert from 'node:assert/strict'
import {techDraft} from '../../extension/techDraft.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {page} from './draftHarness.mjs'
import {openLinkedDraft} from '../../extension/openLinkedDraft.js'
import {imageDigest} from '../../extension/uploadCache.js'
import {modelscopeContent} from '../../extension/modelscopeContent.js'
import {techSites} from '../../extension/techSites.mjs'
import {draftLink} from '../../extension/draftLinks.mjs'
import {identityStatus} from '../../extension/accountStatus.js'
import {simulate,doc,tags,platforms,ids,addresses,urls,owner,saveRoute,pic,png,gif,title,intro} from './techHarness.mjs'

const {deliver,taskImages,taskBodies,retryableTargets}=await import('../../studio/src/sendDraft.ts')
const {readTasks,saveTask,uncertainSave}=await import('../../studio/src/tasks.ts')
const {renderMarkdown}=await import('../../studio/src/markdown.ts')
const {inspectArticle,inspectPictureChanges,checkDistributionPictures}=await import('../../studio/src/preflight.ts')

for(const platform of platforms){
  test(platform+' — Studio → upload → draft → exact readback → editor link',async t=>{
    const {state,sent,tabs,storage}=simulate(t,platform)
    const task=doc(platform)
    state.delay=1
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [saved]=await readTasks(task.id),result=saved[platform]
    assert.equal(result.state,'created',JSON.stringify(result))
    assert.equal(result.url,addresses[platform])
    assert.equal(result.coverPlacement,platform==='cnblogs'?'firstImage':'native')
    assert.ok(!result.excerptMismatch)
    assert.equal(result.integrity.body,platform==='modelscope'?'blocks':'markdown')
    assert.equal(state.saves,1)
    assert.equal(state.reads,2)
    assert.equal(state.uploads,1)
    assert.equal(state.unexpected,undefined)
    assert.equal(tabs.size,1)
    assert.equal(sent.length,1)
    const f=state.form
    assert.doesNotMatch(JSON.stringify(f),/linkgoasset|_linkgo|data:image|signature=|never-persist/)
    assert.doesNotMatch(JSON.stringify(storage),/signature=|data:image|linkgoasset|研究简介|正文开头|never-persist|local-only/)
    assert.ok(state.requests.every(request=>!request.pathname.includes('publish')))
    assert.ok(state.requests.filter(request=>request.method==='GET').every(request=>request.origin===techSites[platform].origin))
    if(platform==='modelscope'){
      assert.equal(f.Type,'2')
      assert.equal(f.Title,title)
      assert.equal(f.Description,intro)
      assert.equal(f.ImageUrl,urls.modelscope)
      assert.ok(!('Id' in f)&&!('Status' in f)&&!('Content' in f))
      assert.equal(state.imageRequest.Type,'RACE_IMAGE')
      assert.equal(state.imageRead.FileUrl,'https://unit.oss-cn-hangzhou.aliyuncs.com/upload/1')
      const put=state.requests.find(r=>r.method==='PUT')
      assert.equal(put.credentials,'omit')
      assert.equal(put.headers['X-CSRF-TOKEN'],undefined)
      const post=state.requests.find(r=>r.pathname===saveRoute.modelscope)
      assert.equal(post.headers['X-CSRF-TOKEN'],'local-only')
      assert.equal(post.headers['X-XSRF-TOKEN'],'local-xsrf')
      const root=JSON.parse(f.ContentDraft)
      assert.equal(root[0],'root')
      assert.equal(tags(root,'h2').length,1)
      assert.equal(tags(root,'tc').length,9)
      assert.equal(tags(root,'code')[0][1].syntax,'python')
      assert.match(tags(root,'code')[0][1].code,/x < 5:\n    print/)
      assert.equal(tags(root,'a')[0][1].href,'https://example.org/notes')
      assert.equal(tags(root,'img').length,3)
      assert.equal(tags(root,'p').filter(p=>p[1].list?.level===1).length,1)
      assert.match(f.ContentDraft,/最后一段保留 0，END。/)
      assert.doesNotMatch(f.ContentDraft,/\\frac|<table|~~~python/)
    }else{
      const body=f.content??f.postBody
      assert.equal(f.title,title)
      assert.match(body,/^## 目标/m)
      assert.match(body,/\| 甲 \| 0 \|/)
      assert.match(body,/if x < 5:\n    print/)
      assert.match(body,/\\frac\{1\}\{2\}/)
      assert.match(body,/最后一段保留 0，END。/)
      assert.equal(state.file.type,'image/png')
      assert.ok(state.file.size>0)
      if(platform==='cnblogs'){
        assert.equal(f.id,null)
        assert.equal(f.description,intro)
        assert.equal(f.isPublished,false)
        assert.equal(f.isDraft,true)
        assert.equal(f.isMarkdown,true)
        assert.equal(body.split(urls.cnblogs).length-1,3)
      }else{
        assert.equal(f.coverUrl,urls.aistudio)
        assert.equal(body.split(urls.aistudio).length-1,2)
        assert.ok(!('blogId' in f))
        assert.ok(!JSON.stringify(f).includes(intro))
      }
    }
    assert.deepEqual(draftLink(platform,result.url),{id:ids[platform],url:addresses[platform],direct:true})
  })

  test(platform+' — a known receipt can only re-read the original draft, even with a lost response',async t=>{
    const {state,sent,storage}=simulate(t,platform)
    const task=doc(platform)
    state.wrongBody=true
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [uncertain]=await readTasks(task.id)
    assert.equal(uncertain[platform].state,'error')
    assert.match(uncertain[platform].message,/核对草稿箱/)
    assert.ok(JSON.stringify(storage).includes('bodyDigest'))
    const writes=state.requests.filter(r=>r.method!=='GET').length
    state.wrongBody=false
    await deliver(uncertain,platform,{mode:'verify'},()=>assert.fail('no media reads after saving'))
    const [recovered]=await readTasks(task.id)
    assert.equal(recovered[platform].state,'created',JSON.stringify(recovered[platform]))
    assert.equal(recovered[platform].url,addresses[platform])
    assert.equal(sent[1].verifyOnly,true)
    assert.deepEqual(sent[1].images,[])
    assert.equal(state.requests.filter(r=>r.method!=='GET').length,writes)
    assert.equal(state.saves,1)
  })
}

for(const platform of platforms){
  test(platform+' — per-platform metadata and grapheme boundaries survive recovery without changing the source',async t=>{
    const {state,sent}=simulate(t,platform)
    const task=doc(platform)
    const alternate='只给当前平台的标题'
    const prefix='图'.repeat(199)
    const summary=prefix+'👩‍💻\r\n  补充说明'
    task.article.variants={[platform]:{title:alternate,excerpt:summary,cover:''}}
    const expected=platform==='cnblogs'?prefix+'👩‍💻 补充说明':platform==='modelscope'?prefix:undefined
    const original=structuredClone(task.article)
    state.stale=true
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [lost]=await readTasks(task.id)
    assert.equal(lost[platform].state,'error')
    assert.equal(sent[0].title,alternate)
    assert.equal(sent[0].excerpt,expected)
    const form=state.form
    assert.equal(form.title??form.Title,alternate)
    assert.equal(form.description??form.Description,expected)
    assert.ok(!form.ImageUrl&&!form.coverUrl&&!form.postBody?.includes('文章封面'))
    const body=form.postBody??form.ContentDraft??form.content
    assert.ok(!body.includes(prefix)&&!body.includes(intro))
    state.stale=false
    await deliver(lost,platform,{mode:'verify'},()=>assert.fail('readback only'))
    const [saved]=await readTasks(task.id)
    assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
    assert.ok(!saved[platform].excerptMismatch&&!saved[platform].coverPlacement)
    assert.equal(state.saves,1)
    assert.equal(sent[1].title,alternate)
    assert.equal(sent[1].excerpt,expected)
    assert.deepEqual(saved.article,original)
  })
}

for(const platform of ['cnblogs','modelscope']){
  test(platform+' — clearing only this summary opts out of the shared excerpt and any auto-summary comparison',async t=>{
    const {state,sent}=simulate(t,platform)
    state.generated=true
    const task=doc(platform)
    task.article.variants={[platform]:{excerpt:''}}
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [saved]=await readTasks(task.id)
    assert.equal(saved[platform].state,'created')
    assert.ok(!saved[platform].excerptMismatch)
    assert.equal(sent[0].excerpt,undefined)
    assert.equal(state.form.Description??state.form.description,'')
    assert.equal(state.reads,1)
    assert.equal(saved.article.excerpt,intro)
  })
}

test('native identity checks require actual account evidence, not just a public landing page',()=>{
  for(const p of platforms){
    assert.equal(identityStatus(p,owner(p,55)),'in')
    assert.equal(identityStatus(p,{}),'unknown')
    assert.equal(identityStatus(p,{errorCode:0,result:{userCreateBlog:false}}),'unknown')
    assert.throws(()=>draftLink(p,addresses[p]+'?redirect=other'))
    assert.throws(()=>draftLink(p,addresses[p].replace('https://','https://evil.')))
    assert.throws(()=>draftLink(p,addresses[p].replace(ids[p],'0')))
  }
  assert.equal(identityStatus('modelscope',{Code:10010101003,Success:false}),'out')
  assert.equal(identityStatus('aistudio',{errorCode:500,errorMsg:'用户不存在'}),'out')
  assert.equal(identityStatus('aistudio',{errorCode:500,errorMsg:'用户不存在',statusCode:503}),'unknown')
  assert.equal(identityStatus('aistudio',{errorCode:500,errorMsg:'用户不存在',status_code:429},true),'blocked')
  assert.equal(identityStatus('cnblogs',{code:500,message:'会话已过期',err_no:503}),'unknown')
  assert.equal(identityStatus('modelscope',{Code:500,Message:'服务开小差，可能会话已过期'}),'unknown')
})

// All faults are injected below the page boundary. Exercise the real save
// path even on negative cases and assert what reached the simulated server.
for(const platform of platforms){
  test(platform+' — block guests and account changes before the first save',async t=>{
    const {state}=simulate(t,platform)
    const task=doc(platform)
    const message={platform,taskId:task.id,title,markdown:'first',html:'<p>first</p>'}
    const checkpoint=()=>assert.fail('no draft')
    state.guest=true
    await assert.rejects(techDraft(message,()=>{},checkpoint),/请登录/)
    state.guest=false
    state.identity=0
    state.switch=true
    await assert.rejects(techDraft(message,()=>{},checkpoint),/账号已切换/)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,0)
    assert.equal(state.unexpected,undefined)
  })
  test(platform+' — ambiguous save and lost ID stop after one attempt',async t=>{
    const {state,storage}=simulate(t,platform)
    state.timeout=true
    const task=doc(platform)
    const message={platform,taskId:task.id,title,markdown:'body',html:'<p>body</p>'}
    await startDelivery(message,location.origin,techDraft,{waitForResult:true})
    const outcome=await deliveryStatus(message,location.origin)
    assert.equal(storage[['delivery',location.origin,platform,task.id].join(':')].needsCheck,true)
    assert.match(outcome.result.error,/核对草稿箱/)
    await startDelivery({...message,attempt:crypto.randomUUID()},location.origin,techDraft,{waitForResult:true})
      .catch(error=>assert.match(error.message,/核对|确认|草稿/))
    assert.equal(state.saves,1)
    assert.equal(state.reads,0)
    state.timeout=false
    state.missingId=true
    await assert.rejects(techDraft({...message,taskId:crypto.randomUUID()},()=>{},()=>assert.fail('no draft ID')),
      error=>error.needsCheck===true&&/核对草稿箱/.test(error.message))
    assert.equal(state.saves,2)
    assert.equal(state.reads,0)
  })
  test(platform+' — account login during read-back never authorizes another save',async t=>{
    const {state,storage}=simulate(t,platform)
    state.readLogin=true
    const id=crypto.randomUUID()
    const message={platform,taskId:id,title,html:'<p>article</p>',markdown:'article',attempt:crypto.randomUUID()}
    await startDelivery(message,location.origin,techDraft,{waitForResult:true})
    const initial=await deliveryStatus(message,location.origin)
    assert.match(initial.result.error,/请登录/)
    assert.ok(JSON.stringify(storage).includes('bodyDigest'))
    state.readLogin=false
    state.owner=102
    const again={...message,attempt:crypto.randomUUID(),verifyOnly:true,requireDraftId:true}
    await startDelivery(again,location.origin,techDraft,{waitForResult:true})
    const wrong=await deliveryStatus(again,location.origin)
    assert.match(wrong.result.error,/账号已切换/)
    state.owner=101
    const final={...again,attempt:crypto.randomUUID()}
    await startDelivery(final,location.origin,techDraft,{waitForResult:true})
    const result=await deliveryStatus(final,location.origin)
    assert.equal(result.result.url,addresses[platform])
    assert.equal(state.saves,1)
    assert.equal(state.reads,2)
  })
  test(platform+' — a mismatched draft ID cannot confirm a save',async t=>{
    const {state}=simulate(t,platform)
    state.otherId=true
    const message={platform,taskId:crypto.randomUUID(),title,html:'<p>body</p>',markdown:'body'}
    await assert.rejects(techDraft(message,()=>{},async()=>{}),err=>err.needsCheck===true&&/核对草稿箱/.test(err.message))
    assert.equal(state.saves,1)
    assert.equal(state.reads,3)
  })
}
for(const platform of ['cnblogs','modelscope']){
  test(platform+' — a generated summary is surfaced against the supplied excerpt',async t=>{
    const {state}=simulate(t,platform)
    const task=doc(platform)
    state.generated=true
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [stored]=await readTasks(task.id)
    assert.equal(stored[platform].state,'created')
    assert.equal(stored[platform].excerptMismatch,true)
    assert.equal(stored[platform].integrity.excerpt,undefined)
    assert.equal(state.saves,1)
  })
}
test('AI Studio requires blog permission even if the account is logged in',async t=>{
  const {state}=simulate(t,'aistudio')
  state.permission=false
  const message={platform:'aistudio',taskId:crypto.randomUUID(),title,markdown:'body'}
  await assert.rejects(techDraft(message,()=>{},async()=>{}),/博客创作权限/)
  assert.equal(state.uploads,0)
  assert.equal(state.saves,0)
  assert.ok(state.requests.every(req=>req.method==='GET'))
})
test('ModelScope refuses a signed upload on an unrelated origin before sending any bytes',async t=>{
  const {state}=simulate(t,'modelscope')
  const task=doc('modelscope')
  state.badUpload='https://modelscope.cn.invalid/image/put?signature=bad'
  await saveTask(task)
  await deliver(task,'modelscope',{},taskImages(async()=>png),taskBodies(task.article))
  const [stored]=await readTasks(task.id)
  assert.match(stored.modelscope.message,/上传失败/)
  assert.equal(state.uploads,0)
  assert.equal(state.saves,0)
  assert.equal(state.unexpected,undefined)
})
test('a published CNBlogs post is never accepted as the draft receipt',async t=>{
  const {state}=simulate(t,'cnblogs')
  state.published=true
  await assert.rejects(techDraft({platform:'cnblogs',title,taskId:crypto.randomUUID(),markdown:'article'},()=>{},async()=>{}),
    error=>error.needsCheck===true)
  assert.equal(state.saves,1)
})

test('a definitive size rejection has a clear action and does not record an imaginary draft',async t=>{
  const {state}=simulate(t,'aistudio')
  state.reject=413
  const message={platform:'aistudio',taskId:crypto.randomUUID(),title,markdown:'body'}
  await assert.rejects(techDraft(message,()=>{},()=>assert.fail('no id')),
    error=>/稿件过大/.test(error.message)&&!error.needsCheck)
  assert.equal(state.saves,1)
  assert.equal(state.reads,0)
})

test('ModelScope keeps loose clipboard list fragments and direct sublists in their original positions',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const marker='linkgoasset'+'f'.repeat(32)
  const result=convert('<ol start="4">引言 <em>内容</em>\n<li>甲</li>\n<ul><li>备注</li></ul>'+
    '<div>图示<img src="'+marker+'"></div><li>乙</li>收尾</ol><p>下文</p>',[{marker,url:urls.modelscope}])
  const root=JSON.parse(result)
  const paragraphs=tags(root,'p')
  const texts=paragraphs.map(p=>tags(p,'span').filter(n=>n[1]['data-type']==='leaf').map(n=>n[2]).join('').trim())
  assert.deepEqual(texts,['引言 内容','甲','备注','图示','乙','收尾','下文'])
  assert.equal(tags(paragraphs[0],'span').find(n=>n[2]==='内容')[1].italic,true)
  assert.equal(paragraphs[1][1].list.start,4)
  assert.equal(paragraphs[2][1].list.level,1)
  assert.equal(paragraphs[4][1].list.listId,paragraphs[1][1].list.listId)
  assert.equal(paragraphs[4][1].list.start,undefined)
  assert.equal(tags(paragraphs[3],'img')[0][1].src,urls.modelscope)
})

test('ModelScope preserves a table caption and its picture in archived rich HTML',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const marker='linkgoasset'+'e'.repeat(32)
  const result=convert('<p>上文</p><table><caption>表头 <strong>温度</strong><img src="'+marker+'"></caption>'+
    '<tr><th>月份</th><th>平均</th></tr><tr><td>六月</td><td>0</td></tr></table><p>下文</p>',
    [{marker,url:urls.modelscope}])
  const root=JSON.parse(result)
  assert.deepEqual(root.slice(2).map(n=>n[0]),['p','p','table','p'])
  assert.match(result,/上文.*表头.*温度.*img.*月份.*平均.*六月.*下文/)
  assert.equal(tags(root,'img').length,1)
  assert.equal(tags(root,'tc').length,4)
})

test('ModelScope keeps merged cells, inline code and text around images while excluding pasted controls',t=>{
  const view=page(t,'https://www.modelscope.cn/','')
  const src='linkgoasset'+'a'.repeat(32)
  const convert=view.run(modelscopeContent)
  const raw=convert('<h3>前半<code>score</code>后半</h3><p>甲<img src="'+src+'" width="24" height="12" onerror="bad()">乙</p>'+
    '<table><tr><th rowspan="2">合并</th><th colspan="2">数据</th></tr><tr><td>0</td><td></td></tr></table>'+
    '<blockquote><p><a href="javascript:bad()">保留文字</a></p></blockquote>',
    [{marker:src,url:urls.modelscope,width:2048,height:1024}])
  const tree=JSON.parse(raw)
  assert.equal(tags(tree,'tc').length,4)
  assert.equal(tags(tree,'tc')[0][1].rowSpan,2)
  assert.equal(tags(tree,'tc')[1][1].colSpan,2)
  assert.equal(tags(tree,'table')[0][1].colsWidth.length,3)
  assert.equal(tags(tree,'img')[0][1].width,24)
  assert.equal(tags(tree,'img')[0][1].height,12)
  assert.match(raw,/前半.*inlineCode.*score.*后半.*甲.*img.*乙.*合并.*数据.*blockquote.*保留文字/)
  assert.doesNotMatch(raw,/javascript|onerror|bad\(\)|linkgoasset/)
  assert.throws(()=>convert('<p><img src="'+src+'"></p>',[]),/配图/)
  assert.equal(page(t,'https://www.example.org/','').run(modelscopeContent)('<h2>private</h2>',[]),undefined)
})

test('CNBlogs reuses an existing lead cover, including when followed by a pipe table',async t=>{
  const {state}=simulate(t,'cnblogs')
  const task=doc('cnblogs')
  task.article.markdown='![cover]('+pic+')\n\n| x | value |\n| --- | --- |\n| 5 | 0 |'
  task.article.body=renderMarkdown(task.article.markdown,new Map())
  await saveTask(task)
  await deliver(task,'cnblogs',{},taskImages(async()=>png),taskBodies(task.article))
  const [back]=await readTasks(task.id)
  assert.equal(back.cnblogs.state,'created')
  assert.equal(state.uploads,1)
  assert.equal(state.form.postBody.split(urls.cnblogs).length-1,1)
  assert.doesNotMatch(state.form.postBody,/<table|linkgoasset/)
})

test('ModelScope ignores HTML formatting whitespace and keeps intentional line breaks',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const html=renderMarkdown('## 第一节\n\n段落甲  \n下一行\n\n段落乙\n\n> 引用\n\n~~~python\nif x:\n    f()\n~~~',new Map())
  const root=JSON.parse(convert(html,[]))
  assert.deepEqual(root.slice(2).map(node=>node[0]),['h2','p','p','p','code'])
  const text=node=>tags(node,'span').filter(n=>n[1]['data-type']==='leaf').map(n=>n[2]).join('')
  assert.equal(text(root[3]),'段落甲\n下一行')
  assert.equal(text(root[4]),'段落乙')
  assert.equal(text(root[5]),'引用')
  assert.equal(root[5][1].blockquote,true)
  assert.match(root[6][1].code,/if x:\n    f\(\)/)
  const intentional=JSON.parse(convert('<p>甲<br>乙</p>\n<p><br></p>\n<p><strong>保留</strong> 空格</p>',[]))
  assert.deepEqual(intentional.slice(2).map(text),['甲\n乙','\n','保留 空格'])
})

for(const platform of platforms){
  test(platform+' — retry after the second upload preserves repeated images, cover and order',async t=>{
    const {state,storage,tabs}=simulate(t,platform)
    const first=urls[platform],second=first.replace('.png','-second.gif')
    state.images=[first,null,second]
    state.failImage=2
    const task=doc(platform)
    const pic2='/_linkgo/files/image/213'
    task.article.markdown=['![封面]('+pic+')','甲','![插图]('+pic2+')','乙','![再次出现]('+pic+')'].join('\n\n')
    task.article.body=renderMarkdown(task.article.markdown,new Map())
    const read=taskImages(async src=>src===pic?png:gif)
    await saveTask(task)
    await deliver(task,platform,{},read,taskBodies(task.article))
    const [unfinished]=await readTasks(task.id)
    assert.equal(unfinished[platform].state,'error')
    assert.match(unfinished[platform].message,/图片上传失败（正文第 2 张）/)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,2)
    assert.equal(tabs.size,1)
    await deliver(unfinished,platform,{},read,taskBodies(task.article))
    const [done]=await readTasks(task.id)
    assert.equal(done[platform].state,'created',JSON.stringify(done[platform]))
    assert.equal(state.uploads,3)
    assert.equal(state.saves,1)
    assert.equal(state.reads,1)
    const f=state.form
    const content=f.ContentDraft??f.content??f.postBody
    const urlsSent=platform==='modelscope'?tags(JSON.parse(content),'img').map(img=>img[1].src):
      [...content.matchAll(/!\[.*?\]\(([^)]+)\)/g)].map(match=>match[1])
    assert.deepEqual(urlsSent,[first,second,first])
    if(platform!=='cnblogs')assert.equal(f.ImageUrl??f.coverUrl,first)
    assert.equal(Object.keys(storage).filter(k=>k.startsWith('linkgo:uploads:')).length,0)
    assert.equal(tabs.size,1)
    const opened=await openLinkedDraft(platform,done[platform].url,1,title)
    assert.equal(opened.opened,true)
    assert.equal([...tabs.values()].at(-1).url,addresses[platform])
    assert.equal(state.saves,1)
  })
}
// One cover and twelve different inline images. Reuse the same tiny GIF
// fixture with a different palette entry so the real byte cache sees twelve
// distinct uploads without external files or network access.
for(const platform of platforms){
  test(platform+' — resume a long article at image 11 and keep every image, table, code block and final paragraph',async t=>{
    const {state,storage}=simulate(t,platform)
    const task=doc(platform)
    const sources=new Map([[pic,png]])
    const urlsInOrder=[urls[platform]]
    const sections=['![封面]('+pic+')']
    for(let i=1;i<=12;i++){
      const path='/_linkgo/files/image/'+(212+i)
      const data=Buffer.from(gif.split(',')[1],'base64')
      data[16]=i
      sources.set(path,'data:image/gif;base64,'+data.toString('base64'))
      urlsInOrder.push(urls[platform].replace('.png','-part'+i+'.gif'))
      sections.push('## 第 '+i+' 段',
        '记录 $x$ 的变化。'+('根据同一条路线，逐次记录距离和步数并复查数据。'.repeat(32)),
        '![第 '+i+' 张]('+path+')',
        '| 场次 | 距离 |\n| --- | ---: |\n| '+i+' | 0 |',
        '~~~python\nif x < '+i+':\n    print("第 '+i+' 次")\n~~~')
    }
    sections.push('![回顾第一张](/_linkgo/files/image/213)','![对照封面]('+pic+')','最终记录结束，保留 0 和 🌱。')
    task.article.markdown=sections.join('\n\n')
    task.article.body=renderMarkdown(task.article.markdown,new Map())
    const read=taskImages(async src=>{
      assert.ok(sources.has(src),src)
      return sources.get(src)
    })
    state.failImage=11
    state.images=[...urlsInOrder.slice(0,10),null,...urlsInOrder.slice(10)]
    await saveTask(task)
    await deliver(task,platform,{},read,taskBodies(task.article))
    const [interrupted]=await readTasks(task.id)
    assert.equal(interrupted[platform].state,'error')
    assert.match(interrupted[platform].message,/图片上传失败（正文第 11 张）/)
    assert.equal(state.saves,0)
    assert.equal(state.uploads,11)
    assert.equal(state.identity,3) // start, first six, last four before the failure
    const verified=Object.keys(storage).find(k=>k.startsWith('linkgo:uploads:'))
    assert.equal(Object.keys(storage[verified].entries).length,10)
    await deliver(interrupted,platform,{},read,taskBodies(interrupted.article))
    assert.equal(state.identity,5) // resuming ten cached items adds no identity requests
    const [saved]=await readTasks(task.id)
    assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
    assert.equal(state.uploads,14)
    assert.equal(state.saves,1)
    assert.equal(state.reads,1)
    const f=state.form,body=f.ContentDraft??f.postBody??f.content
    const rich=f.ContentDraft&&JSON.parse(f.ContentDraft)
    const order=rich?tags(rich,'img').map(img=>img[1].src):[...body.matchAll(/!\[.*?\]\(([^)]+)\)/g)].map(m=>m[1])
    assert.deepEqual(order,[...urlsInOrder,urlsInOrder[1],urlsInOrder[0]])
    assert.equal(rich?tags(rich,'table').length:body.match(/^\| 场次 \| 距离 \|/gm)?.length,12)
    assert.equal(rich?tags(rich,'code').length:body.match(/^    print\("第 \d+ 次"\)/gm)?.length,12)
    assert.match(body,/最终记录结束，保留 0 和 🌱。/)
    assert.doesNotMatch(body,/linkgoasset|_linkgo|data:image|signature=/)
    assert.equal(Object.keys(storage).filter(k=>k.startsWith('linkgo:uploads:')).length,0)
  })
}

test('a concurrent three-site job isolates the saved, pending and interrupted targets across independent retries',async t=>{
  const {byPlatform,sent,storage,tabs}=simulate(t,platforms)
  const {cnblogs:cn,modelscope:ms,aistudio:ai}=byPlatform
  const aiCover=urls.aistudio.replace('.png','-cover.png')
  cn.summaryDelay=1
  ms.stale=true
  ai.failImage=2
  ai.images=[urls.aistudio,null,aiCover]
  const task=doc('cnblogs')
  const cover='/_linkgo/files/image/270'
  const body='## 记录\n\n第一段 $x$\n\n![照片]('+pic+')\n\n图后文字\n\n![复查]('+pic+')\n\n末段'
  Object.assign(task.article,{targets:platforms,markdown:body,body:renderMarkdown(body,new Map()),cover,
    variants:{cnblogs:{title:'园 · 标题',excerpt:'园 · 介绍',cover:''},
      modelscope:{title:'魔搭 · 标题',excerpt:'魔搭 · 介绍',cover:pic},
      aistudio:{title:'飞桨 · 标题',excerpt:'此处不发送'}}})
  const original=structuredClone(task.article)
  const loads=[]
  const read=taskImages(async src=>{loads.push(src);return src===cover?png:gif})
  const prepare=taskBodies(task.article)
  await saveTask(task)
  await Promise.all(platforms.map(platform=>deliver(task,platform,{},read,prepare)))
  const [partial]=await readTasks(task.id)
  assert.equal(partial.cnblogs.state,'created',JSON.stringify(partial.cnblogs))
  assert.equal(partial.modelscope.state,'error')
  assert.equal(uncertainSave('modelscope',partial.modelscope),true)
  assert.equal(partial.aistudio.state,'error')
  assert.match(partial.aistudio.message,/图片上传失败（封面）/)
  assert.equal(ai.saves,0)
  assert.deepEqual(loads.sort(),[pic,cover].sort())
  const before=cn.requests.length
  ms.stale=false
  await Promise.all([
    deliver(partial,'cnblogs',{},read,prepare),
    deliver(partial,'modelscope',{mode:'verify'},()=>assert.fail('no re-upload'),()=>assert.fail('no re-render')),
    deliver(partial,'aistudio',{},read,prepare)
  ])
  const [saved]=await readTasks(task.id)
  assert.deepEqual(saved.article,original)
  assert.equal(cn.requests.length,before)
  assert.equal(sent.length,5)
  assert.equal(tabs.size,1)
  assert.deepEqual([cn.uploads,ms.uploads,ai.uploads],[1,1,3])
  assert.equal(cn.form.description,'园 · 介绍')
  assert.equal(ms.form.Description,'魔搭 · 介绍')
  assert.equal(ms.form.ImageUrl,urls.modelscope)
  assert.equal(ai.form.coverUrl,aiCover)
  assert.ok(!JSON.stringify(ai.form).includes('此处不发送'))
  assert.deepEqual(loads.sort(),[pic,cover].sort())
  for(const name of platforms){
    const {form,saves}=byPlatform[name]
    const text=form.postBody??form.ContentDraft??form.content
    assert.equal(saved[name].state,'created')
    assert.ok(!saved[name].excerptMismatch)
    assert.equal(saved[name].url,addresses[name])
    assert.equal(saves,1)
    assert.equal(form.title??form.Title,original.variants[name].title)
    assert.match(text,/图后文字.*末段/s)
    assert.equal(text.split(urls[name]).length-1,2)
    for(const other of platforms)if(other!==name)assert.ok(!text.includes(urls[other]))
  }
  assert.equal(Object.keys(storage).filter(k=>k.startsWith('linkgo:uploads:')).length,0)
})

test('AI Studio rejects a GIF cover before uploading it or saving the draft',async t=>{
  const {state}=simulate(t,'aistudio')
  const key='linkgoasset'+'b'.repeat(32)
  const message={platform:'aistudio',taskId:crypto.randomUUID(),title,markdown:'正文',cover:key,images:[{source:gif,marker:key}]}
  await assert.rejects(techDraft(message,()=>{},async()=>{}),/飞桨封面需使用 JPG 或 PNG/)
  assert.equal(state.uploads,0)
  assert.equal(state.saves,0)
})

for(const platform of platforms){
  test(platform+' — the same 503 before and during save has different recovery actions',async t=>{
    const {state}=simulate(t,platform)
    const task=doc(platform)
    const read=taskImages(async()=>png)
    state.accountStatus=503
    await saveTask(task)
    await deliver(task,platform,{},read,taskBodies(task.article))
    let [failed]=await readTasks(task.id)
    assert.match(failed[platform].message,/登录状态检查失败.*503/)
    assert.equal(uncertainSave(platform,failed[platform]),false)
    state.accountStatus=0
    if(platform==='aistudio'){
      state.permissionStatus=503
      await deliver(failed,platform,{},read,taskBodies(task.article))
      ;[failed]=await readTasks(task.id)
      assert.match(failed[platform].message,/创作权限检查失败.*503/)
      assert.equal(uncertainSave(platform,failed[platform]),false)
      state.permissionStatus=200
    }
    assert.equal(state.saves,0)
    assert.equal(state.uploads,0)
    state.reject=503
    await deliver(failed,platform,{},read,taskBodies(task.article))
    const [pending]=await readTasks(task.id)
    assert.match(pending[platform].message,/核对草稿箱.*503/)
    assert.equal(uncertainSave(platform,pending[platform]),true)
    await assert.rejects(deliver(pending,platform,{},read,taskBodies(task.article)),/先核对草稿箱/)
    assert.equal(state.saves,1)
  })
}
for(const platform of ['aistudio','modelscope']){
  test(platform+' — a changed native cover does not confirm an intact draft',async t=>{
    const {state}=simulate(t,platform)
    const task=doc(platform)
    state.changedCover=true
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [pending]=await readTasks(task.id)
    assert.equal(pending[platform].state,'error')
    assert.match(pending[platform].message,/封面不一致/)
    assert.equal(state.saves,1)
    assert.equal(state.reads,3)
  })
}

test('ModelScope retains ordered restarts, heading items and task state without double bullets',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const sample='5. 从这里开始\n   1. 第一个子项\n   2. 第二个子项\n6. 下一步\n\n中间的说明。\n\n12. ## 分组\n13. 继续\n\n- [x] 观察 **样本**\n- [ ] 再试\n- 普通项有 ☑ 字符'
  const html=renderMarkdown(sample,new Map())
  const root=JSON.parse(convert(html,[]))
  const items=root.slice(2).filter(n=>n[1].list)
  const lists=items.map(n=>n[1].list)
  assert.equal(items.length,9)
  assert.equal(lists[0].start,5)
  assert.equal(lists[0].listId,lists[3].listId)
  assert.equal(lists[3].start,undefined)
  assert.equal(lists[1].level,1)
  assert.equal(lists[1].listId,lists[2].listId)
  assert.notEqual(lists[1].listId,lists[0].listId)
  assert.equal(lists[4].start,12)
  assert.equal(items[4][0],'h2')
  assert.notEqual(lists[0].listId,lists[4].listId)
  assert.deepEqual(lists.slice(-3).map(a=>[a.isTaskList,a.isChecked]),[[true,true],[true,false],[false,false]])
  assert.doesNotMatch(JSON.stringify(items.slice(-3,-1)),/[☑☐]/)
  assert.match(JSON.stringify(items.at(-1)),/普通项有 ☑ 字符/)
  assert.ok(tags(items.at(-3),'span').some(n=>n[1].bold&&n[2]==='样本'))
  assert.deepEqual(tags(items.at(-3),'span').filter(n=>typeof n[2]==='string').map(n=>n[2]),['观察 ','样本'])
})
test('ModelScope carries Markdown column alignment and code breaks through rich conversion',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const sample='| 时间 | 次数 | 对照 |\n| :- | -: | :-: |\n| 周一 | 108 | 0 |'
  const html=renderMarkdown(sample,new Map())+'<pre><code class="language-py">if x:<br>  run()<br><br>done()</code></pre>'
  const root=JSON.parse(convert(html,[]))
  assert.deepEqual(tags(root,'tc').map(tc=>tc[2][1].jc),['left','right','center','left','right','center'])
  const block=tags(root,'code')[0]
  assert.equal(block[1].code,'if x:\n  run()\n\ndone()')
  assert.equal(block[2][2][2],block[1].code)
})
test('ModelScope does not lose an image embedded inside an unsupported code block',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const marker='linkgoasset'+'c'.repeat(32)
  assert.throws(()=>convert('<pre>line<img src="'+marker+'">end</pre>',[{marker,url:urls.modelscope}]),/代码块.*图片/)
})

test('oversize GIF alerts follow the right platform limit and distinguish the cover',()=>{
  const source='https://example.org/animation.gif'
  const plan=inspectArticle({id:'gif',title,body:'<p>说明<img src="'+source+'"><img src="'+source+'"></p>',targets:platforms},platforms)
  const inspect=(bytes,cover)=>inspectPictureChanges(plan,cover,new Map([[source,{type:'image/gif',bytes,width:900,height:500}]]))
  const mb=1024*1024
  assert.deepEqual(inspect(5*mb).blocked,[])
  const partial=inspect(5*mb+1)
  assert.deepEqual(partial.allowed,['aistudio'])
  assert.deepEqual(partial.blocked.map(r=>r.platform),['cnblogs','modelscope'])
  for(const r of partial.blocked)assert.match(r.message,/正文第 1、2 张.*GIF.*5 MB/)
  assert.deepEqual(inspect(10*mb).allowed,['aistudio'])
  const oversized=inspect(10*mb+1)
  assert.deepEqual(oversized.allowed,[])
  assert.match(oversized.blocked[2].message,/GIF.*10 MB/)
  const noCover=inspect(100,source)
  assert.deepEqual(noCover.allowed,['cnblogs','modelscope'])
  assert.match(noCover.blocked[0].message,/封面.*GIF/)
})
test('a GIF which was too large to measure at review is stopped by the writer',async t=>{
  const {state}=simulate(t,'cnblogs')
  const marker='linkgoasset'+'d'.repeat(32)
  const oversized='data:image/gif;base64,'+Buffer.alloc(5*1024*1024+1).toString('base64')
  const message={platform:'cnblogs',title,taskId:crypto.randomUUID(),markdown:'正文\n\n![]('+marker+')',images:[{marker,source:oversized}]}
  await assert.rejects(techDraft(message,()=>{},async()=>{}),/GIF.*5 MB/)
  assert.equal(state.uploads,0)
  assert.equal(state.saves,0)
})
test('ModelScope catches a misplaced image before reading or uploading other pictures',async t=>{
  const {state}=simulate(t,'modelscope')
  const task=doc('modelscope')
  delete task.article.markdown
  task.article.body='<p>说明<img src="'+pic+'"></p><pre>foo<img src="'+pic+'"></pre>'
  await saveTask(task)
  let reads=0
  await deliver(task,'modelscope',{},taskImages(async()=>{reads++;return png}),taskBodies(task.article))
  const [row]=await readTasks(task.id)
  assert.equal(row.modelscope.state,'error')
  assert.match(row.modelscope.message,/代码块.*图片/)
  assert.equal(reads,0)
  assert.equal(state.uploads,0)
  assert.equal(state.saves,0)
})

for(const platform of ['cnblogs','modelscope']){
  test(platform+' — a summary reaching the draft after the body can be confirmed without a second save',async t=>{
    const {state}=simulate(t,platform)
    state.summaryDelay=1
    const task=doc(platform)
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [stored]=await readTasks(task.id)
    assert.equal(stored[platform].state,'created')
    assert.equal(stored[platform].integrity.excerpt,'match')
    assert.ok(!stored[platform].excerptMismatch)
    assert.equal(state.reads,2)
    assert.equal(state.saves,1)
  })
  test(platform+' — an earlier body match never hides changed content while waiting for the summary',async t=>{
    const {state}=simulate(t,platform)
    state.summaryDelay=1
    state.onRead=(body,count)=>count===1?body:body.replace('最后一段保留 0','遗漏')
    const task=doc(platform)
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [stored]=await readTasks(task.id)
    assert.equal(stored[platform].state,'error')
    assert.match(stored[platform].message,/正文、配图或封面不一致/)
    assert.equal(state.reads,3)
    assert.equal(state.saves,1)
  })
}
test('ModelScope verifies equivalent rich nodes after editor-generated IDs change',async t=>{
  const {state}=simulate(t,'modelscope')
  state.onRead=body=>{
    const ids=new Map()
    return JSON.stringify(JSON.parse(body),(key,value)=>{
      if(key==='uuid')return crypto.randomUUID()
      if(key!=='listId')return value
      if(!ids.has(value))ids.set(value,crypto.randomUUID())
      return ids.get(value)
    })
  }
  const task=doc('modelscope')
  await saveTask(task)
  await deliver(task,'modelscope',{},taskImages(async()=>png),taskBodies(task.article))
  const [stored]=await readTasks(task.id)
  assert.equal(stored.modelscope.state,'created')
  assert.equal(state.reads,1)
  assert.equal(state.saves,1)
})
for(const [caseName,change] of [
  ['numbering',tree=>{tags(tree,'p').find(n=>n[1].list).at(1).list.start=99}],
  ['list grouping',tree=>{for(const n of tags(tree,'p'))if(n[1].list)n[1].list.listId='same-list'}],
  ['hyperlink',tree=>{tags(tree,'a')[0][1].href='https://example.org/changed'}],
  ['code indentation',tree=>{const b=tags(tree,'code')[0];b[1].code=b[1].code.replace('    print','print')}],
  ['cell text',tree=>{tags(tree,'tc')[4][2][2][2][2]='9'}]
]){
  test('ModelScope still detects a change to '+caseName+' after normalization',async t=>{
    const {state}=simulate(t,'modelscope')
    let changed=0
    state.onRead=body=>{
      const tree=JSON.parse(body)
      change(tree)
      const rewritten=JSON.stringify(tree)
      if(rewritten!==body)changed++
      return rewritten
    }
    const task=doc('modelscope')
    await saveTask(task)
    await deliver(task,'modelscope',{},taskImages(async()=>png),taskBodies(task.article))
    const [stored]=await readTasks(task.id)
    assert.equal(changed,3)
    assert.equal(stored.modelscope.state,'error')
    assert.match(stored.modelscope.message,/正文、配图或封面不一致/)
    assert.equal(state.saves,1)
  })
}

test('ModelScope can still verify an interrupted draft using the previous exact-node fingerprint',async t=>{
  const {state}=simulate(t,'modelscope')
  const original=['root',{},['p',{},['a',{uuid:'previous-uid',href:'https://example.org/docs'},['span',{'data-type':'text'},['span',{'data-type':'leaf'},'文档']]]]]
  state.form={Title:title,Description:intro,ContentDraft:JSON.stringify(original)}
  const sorted=JSON.stringify(original,(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value)
  const digest=await imageDigest(JSON.stringify(['modelscope',title,sorted,'']))
  const message={platform:'modelscope',taskId:crypto.randomUUID(),verifyOnly:true,receiptId:ids.modelscope,title,excerpt:intro,bodyDigest:digest}
  const result=await techDraft(message,()=>{})
  assert.equal(result.url,addresses.modelscope)
  state.form.ContentDraft=state.form.ContentDraft.replace('文档','改动')
  await assert.rejects(techDraft(message,()=>{}),/正文、配图或封面不一致/)
  assert.ok(state.requests.every(req=>req.method==='GET'))
})

test('a CNBlogs template without a stable ID can only reuse matching pixels within one upload',async t=>{
  const {state,storage}=simulate(t,'cnblogs')
  state.owner=0
  const [a,b]=['a','b'].map(c=>'linkgoasset'+c.repeat(32))
  const message={platform:'cnblogs',taskId:crypto.randomUUID(),title,markdown:'![侧面]('+a+')\n\n![细节]('+b+')',images:[{marker:a,source:png},{marker:b,source:png}]}
  const delivered=await techDraft(message,()=>{},async()=>{})
  assert.equal(delivered.url,addresses.cnblogs)
  assert.equal(state.uploads,1)
  assert.equal(state.form.postBody.split(urls.cnblogs).length-1,2)
  assert.deepEqual(Object.keys(storage),[])
  await techDraft({...message,taskId:crypto.randomUUID()},()=>{},async()=>{})
  assert.equal(state.uploads,2)
})
for(const platform of platforms){
  test(platform+' — match both versions of each inline picture and leave literal markers as text',async t=>{
    const {state}=simulate(t,platform)
    const [a,b]=['a','b'].map(c=>'linkgoasset'+c.repeat(32))
    const message={platform,taskId:crypto.randomUUID(),title,markdown:'![]('+a+')\n\n![]('+b+')',
      html:'<p><img src="'+a+'"><img src="'+b+'"></p>',images:[{marker:a,source:png},{marker:b,source:gif}]}
    const send=changes=>techDraft({...message,...changes},()=>{},async()=>{})
    await assert.rejects(send({markdown:'![]('+b+')\n\n![]('+a+')'}),/顺序/)
    await assert.rejects(send({html:'<p>'+a+'<img src="'+b+'"></p>',markdown:a+' ![]('+b+')'}),/图片位置/)
    await assert.rejects(send({images:[...message.images,message.images[0]]}),/重复/)
    assert.equal(state.uploads,0)
    assert.equal(state.saves,0)
    const lead='原文 '+a
    const html='<p>'+lead+'</p><img src="'+a+'">'
    const markdown=platform==='modelscope'?'':lead+'\n\n![]('+a+')'
    assert.equal((await send({images:message.images.slice(0,1),html,markdown})).url,addresses[platform])
    const body=state.form.postBody??state.form.ContentDraft??state.form.content
    assert.ok(body.includes(lead))
    assert.equal(body.split(a).length,2)
    assert.equal(state.uploads,1)
    assert.equal(state.saves,1)
  })
  test(platform+' — missing attachment references are rejected before the first upload',async t=>{
    const {state}=simulate(t,platform)
    const [a,b]=['a','b'].map(c=>'linkgoasset'+c.repeat(32))
    const message={platform,taskId:crypto.randomUUID(),title,markdown:'![]('+a+')\n\n![]('+b+')',
      html:'<p><img src="'+a+'"><img src="'+b+'"></p>',images:[{marker:a,source:png}]}
    await assert.rejects(techDraft(message,()=>{},async()=>{}),/第 2 张图片缺少唯一原图/)
    assert.equal(state.uploads,0)
    assert.equal(state.saves,0)
  })
}
for(const platform of ['cnblogs','aistudio'])for(const unit of ['s','ms']){
  test(platform+' — a slow second upload renews only the expired first link ('+unit+'), including cover and repeated references',async t=>{
    const {state}=simulate(t,platform)
    const initial=Date.now()
    t.mock.method(Date,'now',()=>initial+(state.uploads>=2?100000:0))
    const first=urls[platform]+'?Expires='+(unit==='ms'?initial+90000:Math.floor(initial/1000)+90)
    const second=urls[platform].replace('.png','-second.gif')
    const fresh=urls[platform].replace('.png','-renewed.png')
    state.images=[first,second,fresh]
    const task=doc(platform)
    task.article.markdown='![首张]('+pic+')\n\n记录\n\n![第二张](/_linkgo/files/image/213)\n\n![回顾]('+pic+')'
    task.article.body=renderMarkdown(task.article.markdown,new Map())
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async src=>src===pic?png:gif),taskBodies(task.article))
    const [saved]=await readTasks(task.id)
    assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
    assert.equal(state.uploads,3)
    assert.equal(state.saves,1)
    const body=state.form.postBody??state.form.content
    assert.deepEqual([...body.matchAll(/!\[.*?\]\(([^)]+)\)/g)].map(match=>match[1]),[fresh,second,fresh])
    if(platform==='aistudio')assert.equal(state.form.coverUrl,fresh)
  })
}

test('renewal never substitutes changed remote pixels or posts a mixed draft',async t=>{
  const {state}=simulate(t,'cnblogs')
  const initial=Date.now()
  t.mock.method(Date,'now',()=>initial+(state.uploads>=2?100000:0))
  state.images=[urls.cnblogs+'?Expires='+(Math.floor(initial/1000)+90),urls.cnblogs.replace('.png','-other.gif')]
  const path='https://example.org/rotating.png'
  state.remote={path,reads:0}
  const first='linkgoasset'+'a'.repeat(32),second='linkgoasset'+'b'.repeat(32)
  const message={platform:'cnblogs',taskId:crypto.randomUUID(),title,markdown:'![甲]('+first+')\n\n![乙]('+second+')',
    images:[{marker:first,source:path},{marker:second,source:gif}]}
  await assert.rejects(techDraft(message,()=>{},async()=>{}),/原图已更改/)
  assert.equal(state.remote.reads,2)
  assert.equal(state.uploads,2)
  assert.equal(state.saves,0)
})

test('the final account check cannot race a media deadline into a stale draft',async t=>{
  const {state}=simulate(t,'cnblogs')
  const initial=Date.now()
  t.mock.method(Date,'now',()=>initial+(state.identity>=2?100000:0))
  state.images=[urls.cnblogs+'?Expires='+(Math.floor(initial/1000)+90)]
  const key='linkgoasset'+'a'.repeat(32)
  const message={platform:'cnblogs',taskId:crypto.randomUUID(),title,markdown:'![甲]('+key+')',
    images:[{marker:key,source:png}]}
  await assert.rejects(techDraft(message,()=>{},async()=>{}),/图片地址已过期/)
  assert.equal(state.uploads,1)
  assert.equal(state.saves,0)
})

test('a CNBlogs media link with an expired timestamp is not saved in Markdown',async t=>{
  const {state}=simulate(t,'cnblogs')
  state.images=[urls.cnblogs+'?Expires=1']
  const task=doc('cnblogs')
  await saveTask(task)
  await deliver(task,'cnblogs',{},taskImages(async()=>png),taskBodies(task.article))
  const [result]=await readTasks(task.id)
  assert.equal(result.cnblogs.state,'error')
  assert.match(result.cnblogs.message,/图片上传失败/)
  assert.equal(state.uploads,1)
  assert.equal(state.saves,0)
})

for(const platform of platforms){
  test(platform+' — upload errors locate all body references and a shared cover using original document positions',async t=>{
    const {state,storage}=simulate(t,platform)
    state.failImage=1
    const task=doc(platform)
    task.article.markdown=['![图]('+pic+')','一段说明','![另一张](/_linkgo/files/image/290)','![再次出现]('+pic+')'].join('\n\n')
    task.article.body=renderMarkdown(task.article.markdown,new Map())
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async src=>src===pic?png:gif),taskBodies(task.article))
    const [failed]=await readTasks(task.id)
    assert.match(failed[platform].message,/图片上传失败（正文第 1、3 张和封面）/)
    assert.equal(uncertainSave(platform,failed[platform]),false)
    assert.deepEqual(retryableTargets(failed),[platform])
    assert.doesNotMatch(JSON.stringify(storage),/一段说明|_linkgo|data:image|linkgoasset/)
    assert.equal(state.saves,0)
  })
  test(platform+' — file number two may actually be the third body image after deduplication',async t=>{
    const {state}=simulate(t,platform)
    const task=doc(platform)
    state.failImage=2
    task.article.markdown=['![图]('+pic+')','![重复]('+pic+')','![图](/_linkgo/files/image/291)'].join('\n\n')
    task.article.body=renderMarkdown(task.article.markdown,new Map())
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async src=>src===pic?png:gif),taskBodies(task.article))
    const [failed]=await readTasks(task.id)
    assert.match(failed[platform].message,/图片上传失败（正文第 3 张）/)
    assert.deepEqual(retryableTargets(failed),[platform])
    assert.equal(state.saves,0)
  })
}

test('ModelScope distinguishes a rendered equation upload from a missing article picture',async t=>{
  const {state,sent}=simulate(t,'modelscope')
  const task=doc('modelscope')
  state.failImage=1
  task.article.markdown='$$\n\\frac{1}{2}\n$$\n\n![图]('+pic+')'
  task.article.body=renderMarkdown(task.article.markdown,new Map())
  await saveTask(task)
  await deliver(task,'modelscope',{},taskImages(async src=>src===pic?png:gif),taskBodies(task.article))
  const [failed]=await readTasks(task.id)
  assert.equal(sent[0].images[0].formula,true)
  assert.match(failed.modelscope.message,/图片上传失败（公式）/)
  assert.deepEqual(retryableTargets(failed),['modelscope'])
  assert.equal(state.saves,0)
})

test('ModelScope clamps vertical merges to the current header or body without shifting later cells',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const key='linkgoasset'+'8'.repeat(32)
  const html='<table><caption>销售记录</caption>'+
    '<thead><tr><th rowspan="0">项目</th><th>年份</th></tr><tr><th>合计</th></tr></thead>'+
    '<tbody><tr><td rowspan="9">A</td><td>0</td></tr><tr><td>1</td></tr></tbody>'+
    '<tbody><tr><td>B</td><td><img src="'+key+'"></td></tr></tbody>'+
    '<tfoot><tr><td colspan="2">结束</td></tr></tfoot></table>'
  const result=convert(html,[{marker:key,url:urls.modelscope}])
  const tree=JSON.parse(result)
  assert.equal(tags(tree,'table')[0][1].colsWidth.length,2)
  assert.deepEqual(tags(tree,'tc').map(c=>c[1].rowSpan),[2,1,1,2,1,1,1,1,1])
  assert.match(result,/销售记录.*项目.*年份.*合计.*A.*0.*1.*B.*img.*结束/)
  assert.equal(tags(tree,'img').length,1)
})

for(const [name,table,reason] of [
  ['a conflicting merge','<tr><td>A</td><td rowspan="2">B</td></tr><tr><td colspan="2">C</td></tr>',/合并区域重叠/],
  ['empty rows','<tr></tr>',/表格列数/],
  ['an oversized column set','<tr><td colspan="1000">A</td><td>B</td></tr>',/表格列数/]
]){
  test('ModelScope detects '+name+' before loading any image or opening the remote writer',async t=>{
    const {state,sent}=simulate(t,'modelscope')
    const task=doc('modelscope')
    delete task.article.markdown
    task.article.body='<p>说明<img src="'+pic+'"></p><table>'+table+'</table>'
    await saveTask(task)
    let reads=0
    await deliver(task,'modelscope',{},taskImages(async()=>{reads++;return png}),taskBodies(task.article))
    const [row]=await readTasks(task.id)
    assert.equal(row.modelscope.state,'error')
    assert.match(row.modelscope.message,reason)
    assert.equal(reads,0)
    assert.equal(sent.length,0)
    assert.equal(state.requests.length,0)
    const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
    assert.throws(()=>convert('<table>'+table+'</table>',[]),reason)
  })
}

test('preflight reads the same raster type as the worker for MIME parameters and mislabeled covers',async t=>{
  const previous=globalThis.Image
  globalThis.Image=class{naturalWidth=350;naturalHeight=220;set src(_){queueMicrotask(()=>this.onload())}}
  t.after(()=>{globalThis.Image=previous})
  const inspect=async src=>{
    const plan={blocked:[],changes:[],pictures:[src,src],allowed:platforms}
    const result=await checkDistributionPictures(plan,src,true,new AbortController().signal)
    assert.deepEqual(result.failed,[])
    return result.report
  }
  for(const src of [gif.replace('gif;','gif;name=x.gif;'),gif.replace('gif;','jpeg;'),gif.replace('data:image/gif;','DATA:IMAGE/GIF;CHARSET=utf-8;')]){
    const report=await inspect(src)
    assert.deepEqual(report.allowed,['cnblogs','modelscope'])
    assert.match(report.blocked[0].message,/^封面为 GIF/)
  }
  const still=await inspect(png.replace('png;','gif;'))
  assert.deepEqual(still.allowed,platforms)
  const encoded=Buffer.from('524946462000000057454250565038580a00000002','hex').toString('base64')
  for(const [label,payload] of [['webp;name=x.webp',encoded],['png',encoded],['png',encoded.slice(0,5)+'\r\n '+encoded.slice(5)]]){
    const blocked=await inspect('data:image/'+label+';base64,'+payload)
    assert.deepEqual(blocked.allowed,[])
    assert.equal(blocked.blocked.length,3)
    for(const {message} of blocked.blocked)assert.match(message,/正文第 1、2 张图片和封面.*丢失动画/)
  }
})

for(const platform of ['cnblogs','aistudio']){
  test(platform+' — a CDN path with parentheses and pipes cannot split Markdown columns or change query entities',async t=>{
    const {state}=simulate(t,platform)
    const base=urls[platform].replace('.png','(A|B).png')
    const address=base+'?width=23&copy;=name&v=a|b&lang=zh'
    state.images=[address]
    const task=doc(platform)
    const sample='| 序号 | 配图 | 数值 |\n| --- | --- | --- |\n| 1 | ![图]('+pic+') | 0 |'
    task.article.markdown=['![封面]('+pic+')',sample,'保留结尾'].join('\n\n')
    task.article.body=renderMarkdown(task.article.markdown,new Map())
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [saved]=await readTasks(task.id)
    assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
    const body=state.form.postBody??state.form.content
    const preview=document.createElement('template')
    preview.innerHTML=renderMarkdown(body,new Map())
    const cells=[...preview.content.querySelectorAll('tbody td')]
    assert.equal(cells.length,3)
    assert.equal(cells[2].textContent.trim(),'0')
    assert.equal(cells[1].querySelector('img')?.alt,'图')
    const images=Array.from(preview.content.querySelectorAll('img'),i=>decodeURIComponent(i.getAttribute('src')))
    assert.deepEqual(images,[address,address])
    assert.match(body,/保留结尾$/)
    assert.equal(state.uploads,1)
    assert.equal(state.saves,1)
    if(platform==='aistudio')assert.equal(state.form.coverUrl,address)
  })
}

test('ModelScope stores the exact public path in native image nodes and the cover without Markdown escaping',async t=>{
  const platform='modelscope'
  const {state}=simulate(t,platform)
  const address=urls[platform].replace('.png','(A|B)&copy;.png')
  state.images=[address]
  const task=doc(platform)
  await saveTask(task)
  await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
  const [saved]=await readTasks(task.id)
  assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
  assert.equal(state.form.ImageUrl,address)
  const nodes=tags(JSON.parse(state.form.ContentDraft),'img')
  assert.deepEqual(nodes.map(img=>img[1].src),[address,address,address])
  assert.equal(state.uploads,1)
  assert.equal(state.saves,1)
})

for(const platform of platforms){
  test(platform+' — a corrupt photo stops before requesting an upload, publishing bytes or creating a draft',async t=>{
    const {state}=simulate(t,platform)
    const task=doc(platform)
    let probes=0
    state.decode=async()=>{
      probes++
      throw Error('decoder details should stay local')
    }
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>'data:image/png;base64,iVBORw0KGgo='),taskBodies(task.article))
    const [saved]=await readTasks(task.id)
    assert.equal(state.uploads,0)
    assert.equal(state.saves,0)
    assert.equal(state.imageRequest,undefined)
    assert.equal(probes,1)
    assert.equal(saved[platform].state,'error')
    assert.match(saved[platform].message,/正文第.*无法解码/)
    assert.doesNotMatch(saved[platform].message,/decoder|base64|https:/)
  })
}

test('ModelScope checks the native size before upload and preserves single-side image proportions',async t=>{
  const platform='modelscope'
  const {state}=simulate(t,platform)
  let closed=0
  state.decode=async file=>{
    assert.equal(file.type,'image/png')
    assert.equal(state.imageRequest,undefined)
    return {width:800,height:400,close(){closed++}}
  }
  const task=doc(platform)
  const table='<table><tr><td><img src="'+pic+'" height="48" alt="指定高度"></td>'+
    '<td><img src="'+pic+'" width="36" alt="指定宽度"></td></tr></table>'
  task.article.markdown=['# 原始比例',table,
    '![原图]('+pic+')','最后一段'].join('\n\n')
  task.article.body=renderMarkdown(task.article.markdown,new Map())
  await saveTask(task)
  await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
  const [saved]=await readTasks(task.id)
  assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
  const images=tags(JSON.parse(state.form.ContentDraft),'img').map(([,img])=>[img.alt,img.width,img.height])
  assert.deepEqual(images,[['指定高度',96,48],['指定宽度',36,18],['原图',800,400]])
  assert.equal(closed,1)
  assert.equal(state.uploads,1)
  assert.equal(state.saves,1)
})

test('table pictures keep pixel dimensions only, without reviving inline styles, unrelated attributes or fake formula markers',()=>{
  const table='<table width="55"><tr height="24"><td width="300">'+
    '<img src="'+pic+'" width="48" height="36" style="display:none" onload="bad()">'+
    '<img src="'+pic+'" width="20%" height="-32"><img src="'+pic+'" width="0" height="200px">'+
    '<img src="'+pic+'" width="99999999999999" height="3.5"><img src="'+pic+'" class="math-inline" width="60"></td></tr></table>'
  const root=document.createElement('template')
  root.innerHTML=renderMarkdown(table,new Map())
  const [first,...rest]=root.content.querySelectorAll('img')
  assert.equal(first.getAttribute('width'),'48')
  assert.equal(first.getAttribute('height'),'36')
  for(const image of rest)assert.ok(!image.matches('[width],[height]'))
  assert.equal(root.content.querySelectorAll('table[width],td[width],tr[height],[style],[onload]').length,0)
})

for(const platform of platforms){
  test(platform+' — archived rich lists preserve reverse numbering, jumps and nested items through delivery',async t=>{
    const {state}=simulate(t,platform)
    const task=doc(platform)
    delete task.article.markdown
    delete task.article.cover
    const raw='<p>上文</p><ol reversed start="9"><li>甲<ol start="11"><li>内甲</li><li value="16">内乙</li></ol></li>'+
      '<li>乙</li><li value="13">丙</li><li>丁</li></ol><p>末段</p>'
    task.article.body=raw
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
    const [saved]=await readTasks(task.id)
    assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
    assert.equal(task.article.body,raw)
    const numbers=[9,11,16,8,13,12]
    if(platform==='modelscope'){
      const paragraphs=tags(JSON.parse(state.form.ContentDraft),'p')
      const lists=paragraphs.flatMap(p=>p[1].list?[p[1].list]:[])
      assert.deepEqual(lists.map(list=>list.start),numbers)
      assert.deepEqual(lists.map(list=>list.level),[0,1,1,0,0,0])
    }else{
      const body=state.form.postBody??state.form.content
      assert.doesNotMatch(body,/<(?:li|ol)\b/i)
      assert.deepEqual(Array.from(body.matchAll(/^[ \t]*(\d+)[.)]\s/gm),m=>+m[1]),numbers)
      assert.match(body,/上文[\s\S]*甲[\s\S]*内甲[\s\S]*内乙[\s\S]*乙[\s\S]*丙[\s\S]*丁[\s\S]*末段/)
    }
    assert.equal(state.saves,1)
    assert.equal(state.uploads,0)
  })
}

test('ModelScope native reverse numbering respects resets without counting notes as list items',t=>{
  const convert=page(t,'https://www.modelscope.cn/','').run(modelscopeContent)
  const html='<ol reversed><li>甲</li><div>注释</div><li value="7">乙</li><li value="bad">丙</li><li>丁</li></ol>'
  const root=JSON.parse(convert(html,[]))
  const lists=tags(root,'p').flatMap(p=>p[1].list?[p[1].list]:[])
  assert.deepEqual(lists.map(list=>list.start),[4,7,6,5])
})

for(const platform of platforms)test(platform+' — pipes in code, links and a picture caption stay inside the correct cells through readback',async t=>{
  const {state}=simulate(t,platform)
  const task=doc(platform)
  delete task.article.cover
  const raw=['## 表格复核','','| 步骤 | 配图 | 备注 |','|:---|---|---:|',
    '| \x60npm ls | grep pkg\x60 | ![早|晚]('+pic+') | 校对完成 |',
    '| [条件 A|B](https://example.org/doc) | 说明 | 最后一列 |','','末段内容'].join('\n')
  task.article.markdown=raw
  task.article.body=renderMarkdown(raw,new Map())
  await saveTask(task)
  await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
  const [saved]=await readTasks(task.id)
  assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
  assert.equal(task.article.markdown,raw)
  assert.equal(state.uploads,1)
  assert.equal(state.saves,1)
  if(platform==='modelscope'){
    const rows=tags(JSON.parse(state.form.ContentDraft),'tr')
    assert.equal(rows.length,3)
    const cells=rows.map(row=>tags(row,'tc'))
    assert.deepEqual(cells.map(row=>row.length),[3,3,3])
    assert.match(JSON.stringify(cells[1][0]),/npm ls \| grep pkg/)
    assert.match(JSON.stringify(cells[1][2]),/校对完成/)
    assert.match(JSON.stringify(cells[2][0]),/条件 A\|B/)
    assert.match(JSON.stringify(cells[2][2]),/最后一列/)
  }else{
    const body=state.form.postBody??state.form.content
    assert.match(body,/npm ls \\\| grep pkg/)
    assert.match(body,/早\\\|晚/)
    const view=document.createElement('template')
    view.innerHTML=renderMarkdown(body,new Map())
    const rows=view.content.querySelectorAll('tr')
    assert.equal(rows.length,3)
    assert.equal(rows[1].cells[0].textContent,'npm ls | grep pkg')
    assert.ok(rows[1].cells[1].querySelector('img'))
    assert.equal(rows[1].cells[2].textContent,'校对完成')
    assert.equal(rows[2].cells[2].textContent,'最后一列')
  }
})

for(const platform of platforms)test(platform+' — an existing Markdown gallery carries the images, linked caption and code without raw figure markup',async t=>{
  const {state}=simulate(t,platform)
  const task=doc(platform)
  delete task.article.cover
  const link='https://example.org/diagram?x=1&amp;y=2'
  const first='<figure onclick="skip()"><a href="'+link+'"><img src="'+pic+'" alt="架构 > 图" onload="skip()"></a>'+
    '<figcaption><strong>图一</strong>结构</figcaption></figure>'
  const second='<figure><img src="'+pic+'" alt="测试图"><figcaption>图二 <a href="https://example.org/source">来源</a></figcaption></figure>'
  const raw=['前文',first+second,'~~~html\n<figure><img src="sample.png"></figure>\n~~~','末段'].join('\n\n')
  task.article.markdown=raw
  task.article.body=renderMarkdown(raw,new Map())
  const preview=document.createElement('template')
  preview.innerHTML=task.article.body
  assert.deepEqual(Array.from(preview.content.querySelectorAll('img'),i=>i.alt),['架构 > 图','测试图'])
  assert.doesNotMatch(task.article.body,/skip\(\)/)
  await saveTask(task)
  await deliver(task,platform,{},taskImages(async()=>png),taskBodies(task.article))
  const [saved]=await readTasks(task.id)
  assert.equal(saved[platform].state,'created',JSON.stringify(saved[platform]))
  assert.equal(state.uploads,1)
  assert.equal(state.saves,1)
  assert.equal(task.article.markdown,raw)
  assert.doesNotMatch(JSON.stringify(state.form),/_linkgo|linkgoasset|skip\(\)/)
  if(platform==='modelscope'){
    const root=JSON.parse(state.form.ContentDraft)
    assert.deepEqual(tags(root,'img').map(item=>item[1].alt),['架构 > 图','测试图'])
    assert.deepEqual(tags(root,'a').map(item=>item[1].href),['https://example.org/diagram?x=1&y=2','https://example.org/source'])
    assert.deepEqual(tags(root,'p').map(item=>tags(item,'img').length),[0,1,0,1,0,0])
    assert.match(tags(root,'code')[0][1].code,/sample\.png/)
  }else{
    const md=state.form.postBody??state.form.content
    assert.equal(md.split('<figure>').length,2)
    assert.match(md,/!\[测试图\]\(https:/)
    preview.innerHTML=renderMarkdown(md,new Map())
    const view=preview.content
    assert.deepEqual(Array.from(view.querySelectorAll('p'),item=>item.textContent.trim()||item.querySelector('img')?.alt),
      ['前文','架构 > 图','图一结构','测试图','图二 来源','末段'])
    assert.equal(view.querySelector('a[href] img')?.getAttribute('src'),urls[platform])
    assert.equal(view.querySelector('a')?.getAttribute('href'),'https://example.org/diagram?x=1&y=2')
    assert.equal(view.querySelector('strong')?.textContent,'图一')
    assert.match(view.querySelector('pre')?.textContent,/sample\.png/)
  }
})

for(const platform of ['cnblogs','aistudio']){
  test(platform+' — a slow local checkpoint cannot let an expiring picture escape into the final draft POST',async t=>{
    const {state}=simulate(t,platform)
    const initial=Date.now()
    let persisted=false
    t.mock.method(Date,'now',()=>initial+(persisted?100000:0))
    state.images=[urls[platform]+'?Expires='+(Math.floor(initial/1000)+90)]
    const key='linkgoasset'+'a'.repeat(32)
    const message={platform,taskId:crypto.randomUUID(),title,markdown:'![甲]('+key+')',
      ...(platform==='aistudio'?{cover:key}:{}),images:[{marker:key,source:png}]}
    const checkpoint=Object.assign(()=>assert.fail('no ID before save'),{beforeSave:async()=>{persisted=true}})
    await assert.rejects(techDraft(message,()=>{},checkpoint),/图片地址已过期/)
    assert.equal(persisted,true)
    assert.equal(state.uploads,1)
    assert.equal(state.saves,0)
    assert.equal(state.reads,0)
  })
}
