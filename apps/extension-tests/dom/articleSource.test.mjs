import assert from 'node:assert/strict'
import {test,after} from 'node:test'
import {registerHooks} from 'node:module'
import {runInContext} from 'node:vm'
import {JSDOM} from 'jsdom'
import {IDBFactory} from 'fake-indexeddb'
import {articleSource,captureArticle} from '../../extension/articleSource.js'
import {openImport,importMessage,pruneSources,lastStudio} from '../../extension/sourceTransfer.js'
import {isArticleCdn} from '../../extension/articleCdn.mjs'
import sourceImages from '../../studio/scripts/sourceImages.mjs'

const csdn='https://blog.csdn.net/walker/article/details/123456?utm_source=reader#comments'
const wechat='https://mp.weixin.qq.com/s/sample-article_2?scene=42'
const workbench=new JSDOM('',{url:'http://127.0.0.1:5176'})
for(const key of ['window','document','NodeFilter','Node','HTMLElement','Element','DOMParser']){
  globalThis[key]=workbench.window[key]
}
after(()=>workbench.window.close())
// Run the actual workbench converter with Node's TypeScript loader.
const hooks=registerHooks({resolve(name,context,next){
  if(context.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',context)
  return next(name,context)
}})
const {prepareImport}=await import('../../studio/src/sourceArticle.ts')
const {inspectMarkdown,importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {distributionMarkdown,renderMarkdown,createEditorRenderer,renderDraftBody}=await import('../../studio/src/markdown.ts')
const {hasFormula}=await import('../../studio/src/formulaSyntax.ts')
const {inspectArticle,inspectBody,checkPictures,createPictureCheck,imageProblems}=await import('../../studio/src/preflight.ts')
const {taskImages,taskBodies,sendDraft,checkExtension,syncDetachedDelivery,deliver,sendUnsent,unsentTargets,recoverDelivery}=await import('../../studio/src/sendDraft.ts')
const {reportProgress,subscribeProgress,updateProgress,pollReceipt}=await import('../../studio/src/deliveryProgress.ts')
const {withDeliverySession,watchDeliverySession}=await import('../../studio/src/deliverySession.ts')
const {saveTask,readTasks,reserveDelivery,preparingDelivery,saveTaskResult}=await import('../../studio/src/tasks.ts')
after(()=>hooks.deregister())

function capture(url,markup){
  const doc=new JSDOM(markup,{url,runScripts:'outside-only'})
  doc.window.TextEncoder=TextEncoder
  try{
    const original=doc.window.document.body.innerHTML
    const result=runInContext('('+captureArticle.toString()+')',doc.getInternalVMContext())(articleSource(url)?.platform,url)
    assert.equal(doc.window.document.body.innerHTML,original)
    return {...result,source:articleSource(url)}
  }finally{doc.window.close()}
}
const controller=new AbortController()
const local='/_linkgo/files/image/0123a'
const prepare=(article,save=async()=>local,cache=new Map())=>prepareImport(article,'draft',cache,()=>{},controller.signal,save)
const template=body=>{const t=document.createElement('template'); t.innerHTML=body; return t.content}

test('task progress ignores duplicate ticks and unrelated tasks without losing other targets',()=>{
  let renders=0
  const off=subscribeProgress('one',()=>renders++)
  const tick={percent:53,label:'上传图片'}
  reportProgress('two','tencent',tick)
  reportProgress('one','tencent',tick)
  reportProgress('one','tencent',{...tick})
  reportProgress('one','juejin')
  assert.equal(renders,1)
  reportProgress('one','tencent',{...tick,label:'检查图片'})
  assert.equal(renders,2)
  off()
  reportProgress('one','tencent')
  reportProgress('two','tencent')
  assert.equal(renders,2)
  const current={tencent:tick,csdn:tick}
  assert.equal(updateProgress(current,'tencent',tick),current)
  assert.deepEqual(updateProgress(current,'csdn'),{tencent:tick})
})

test('independent receipt queries tolerate interruptions, skip overlapping reads and discard late progress',async t=>{
  const values=[]
  const slow=Promise.withResolvers()
  let pending=0,requests=0
  const stopSlow=pollReceipt(async()=>{pending++;return slow.promise},v=>values.push(v),60000)
  const stopFast=pollReceipt(async()=>{
    requests++
    if(requests===1||requests===5)return {percent:40+requests,label:'上传图片'}
    throw new Error('temporary')
  },v=>values.push(v?.percent),60000)
  t.after(()=>{stopSlow();stopFast()})
  const focus=async()=>{
    window.dispatchEvent(new window.Event('focus'))
    await new Promise(resolve=>setImmediate(resolve))
  }
  await focus()
  await focus()
  await focus()
  assert.deepEqual(values,[41])
  await focus()
  await focus()
  assert.equal(pending,1)
  assert.deepEqual(values,[41,undefined,45])
  stopSlow()
  stopFast()
  slow.resolve({percent:22,label:'旧进度'})
  await focus()
  assert.deepEqual(values,[41,undefined,45])
})

test('concurrent checks share a capability probe but a later reconnect gets a fresh reply',async t=>{
  let calls=0
  globalThis.location=window.location
  t.after(()=>{delete globalThis.location;delete window.chrome})
  window.chrome={runtime:{sendMessage(id,message,reply){
    assert.equal(message.type,'capabilities')
    calls++
    reply({platforms:calls===1?['juejin']:['juejin','tencent']})
  }}}
  const batch=await Promise.all(Array.from({length:17},()=>checkExtension()))
  assert.equal(calls,1)
  assert.ok(batch.every(r=>r.state==='connected'&&r.platforms.length===1))
  assert.equal((await checkExtension()).platforms.length,2)
  assert.equal(calls,2)
})

test('a missing extension callback times out without starting another distribution',async t=>{
  const messages=[]
  window.chrome={runtime:{sendMessage(id,message){messages.push(message.type)}}}
  t.after(()=>{delete window.chrome})
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=syncDetachedDelivery({id:'slow'},'tencent')
  t.mock.timers.tick(8000)
  await assert.rejects(pending,/读取任务回执超时/)
  assert.deepEqual(messages,['deliveryStatus'])
})

test('leaving a task discards a delayed status reply and reconnecting never submits an article',async t=>{
  const oldEvent=globalThis.CustomEvent
  Object.assign(globalThis,{indexedDB:new IDBFactory(),CustomEvent:window.CustomEvent})
  t.after(()=>{delete window.chrome;delete globalThis.indexedDB;globalThis.CustomEvent=oldEvent})
  const task={id:'detached',created:1,article:{id:'demo',body:'<p>内容</p>',targets:['juejin','wechat'],title:'测试'},juejin:{state:'sending'},wechat:{state:'sending'}}
  await saveTask(task)
  const messages=[]
  const replies=[]
  window.chrome={runtime:{sendMessage(id,message,reply){messages.push(message);replies.push(reply)}}}
  const controller=new AbortController()
  const pending=syncDetachedDelivery(task,'juejin',controller.signal)
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  replies.shift()({result:{error:'expired'}})
  assert.equal((await readTasks(task.id))[0].juejin.state,'sending')
  const checks=[syncDetachedDelivery(task,'juejin'),syncDetachedDelivery(task,'wechat')]
  replies.shift()({result:{url:'https://juejin.cn/editor/drafts/123'}})
  replies.shift()({result:{mediaId:'wx-demo'}})
  await Promise.all(checks)
  assert.deepEqual(messages.map(m=>m.type),['deliveryStatus','deliveryStatus','wechatStatus'])
  assert.ok(messages.every(m=>!m.article&&!m.images&&!m.html))
  const [saved]=await readTasks(task.id)
  assert.equal(saved.juejin.state,'created')
  assert.equal(saved.wechat.state,'created')
})

function mockDeliveryWindow(t){
  const original=globalThis.CustomEvent
  Object.assign(globalThis,{location:window.location,indexedDB:new IDBFactory(),CustomEvent:window.CustomEvent})
  t.after(()=>{delete window.chrome;delete globalThis.location;delete globalThis.indexedDB;globalThis.CustomEvent=original})
  const messages=[]
  window.chrome={runtime:{sendMessage(id,message,reply){
    if(message.type==='capabilities')return reply({platforms:['juejin','csdn','wechat','infoq'],deliveryJobs:true,quietDelivery:true,socialRepair:true,wechatJobs:true,wechatPageSave:true,wechatEditor:true})
    messages.push(message)
    if(message.type==='wechatStatus')return reply({unknown:true})
    if(message.type==='deliveryStatus'){
      const url={csdn:'https://editor.csdn.net/md/?articleId=11',juejin:'https://juejin.cn/editor/drafts/22',infoq:'https://xie.infoq.cn/draft/33'}[message.platform]
      return reply({result:{url}})
    }
    reply({accepted:true})
  }}}
  return messages
}

function useBrowserLocks(t){
  Object.defineProperty(window.navigator,'locks',{value:navigator.locks,configurable:true})
  t.after(()=>{delete window.navigator.locks})
}

test('a late observer receives current progress, follows changes and clears them when the owner exits',{timeout:4000},async t=>{
  useBrowserLocks(t)
  const initial=Promise.withResolvers(),next=Promise.withResolvers(),released=Promise.withResolvers()
  const seen=[]
  let stop
  t.after(()=>stop?.())
  await assert.rejects(withDeliverySession('live','tencent','attempt',async publish=>{
    publish({percent:14,label:'准备图片',body:'private'})
    stop=watchDeliverySession('live',(tick,ended)=>{
      if(ended){released.resolve();return}
      seen.push(tick)
      if(tick.progress.percent===14)initial.resolve()
      if(tick.progress.percent===24)next.resolve()
    })
    await initial.promise
    publish({percent:14,label:'准备图片'})
    publish({percent:24,label:'读取封面'})
    await next.promise
    throw new Error('interrupted')
  }),/interrupted/)
  await released.promise
  assert.deepEqual(seen,[
    {platform:'tencent',attempt:'attempt',progress:{percent:14,label:'准备图片'}},
    {platform:'tencent',attempt:'attempt',progress:{percent:24,label:'读取封面'}}
  ])
})

test('only one window prepares shared files while different platforms and tasks run independently',{timeout:4000},async t=>{
  useBrowserLocks(t)
  const messages=mockDeliveryWindow(t)
  const article={id:'local',targets:['csdn'],title:'测试图文',body:'<p>图文</p>'}
  const {task}=await reserveDelivery(article,article.targets)
  const started=Promise.withResolvers(),resume=Promise.withResolvers()
  let parses=0
  const prepare=async()=>{
    parses++
    started.resolve()
    await resume.promise
    return article.body
  }
  const owner=deliver({...task},'csdn',{},undefined,prepare)
  try{
    await started.promise
    await deliver({...task},'csdn',{},undefined,prepare)
    assert.equal(parses,1)
    assert.equal(messages.length,0)
    assert.equal(await withDeliverySession(task.id,'tencent','other',async()=>1),1)
    assert.equal(await withDeliverySession('different','csdn','other',async()=>2),2)
  }finally{resume.resolve();await owner}
  assert.equal(messages.filter(m=>m.type==='deliveryStart').length,1)
  assert.equal((await readTasks(task.id))[0].csdn.state,'created')
})

test('a denied browser lock falls back once but a failed delivery callback is never replayed',async t=>{
  const locks={request:async()=>{throw new Error('denied')}}
  Object.defineProperty(window.navigator,'locks',{value:locks,configurable:true})
  t.after(()=>{delete window.navigator.locks})
  let count=0
  assert.equal(await withDeliverySession('restricted','csdn','one',async()=>++count),1)
  locks.request=async(name,options,run)=>run({name})
  await assert.rejects(withDeliverySession('restricted','csdn','two',async()=>{
    count++
    throw new Error('failed after start')
  }),/failed after start/)
  assert.equal(count,2)
})

test('two windows resuming the same interrupted preparation hand each missing platform off once',async t=>{
  const messages=mockDeliveryWindow(t)
  const article={id:'local',targets:['juejin','csdn','wechat'],title:'原稿',body:'<p>分发时的正文</p>'}
  const {task}=await reserveDelivery(article,article.targets)
  await saveTaskResult({...task,wechat:{state:'created',mediaId:'already-saved'}},'wechat',task.wechat)
  article.body='修改后的内容'
  const [left,right]=await Promise.all([readTasks(task.id),readTasks(task.id)])
  assert.deepEqual(unsentTargets(left[0]),['juejin','csdn'])
  await syncDetachedDelivery(left[0],'juejin')
  assert.equal(messages.length,0)
  await Promise.all([sendUnsent(left[0]),sendUnsent(right[0])])
  const jobs=messages.filter(m=>m.type==='deliveryStart')
  assert.deepEqual(jobs.map(job=>job.platform).sort(),['csdn','juejin'])
  assert.ok(jobs.every(job=>job.html.includes('分发时的正文')))
  const [done]=await readTasks(task.id)
  assert.equal(done.wechat.mediaId,'already-saved')
  assert.equal(done.csdn.state,'created')
  assert.equal(done.juejin.state,'created')
  assert.deepEqual(unsentTargets(done),[])
  await sendUnsent(left[0])
  assert.equal(messages.filter(m=>m.type==='deliveryStart').length,2)
})

test('checks, repairs and confirmed retries cannot be included in a bulk resume',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'special',created:2,article:{id:'d',title:'测试',body:'<p>正文</p>',targets:['juejin','infoq','csdn','wechat']},
    juejin:preparingDelivery({mode:'verify'}),infoq:preparingDelivery({mode:'repair'}),
    csdn:preparingDelivery({confirmedNoDraft:true}),wechat:{state:'sending'}}
  await saveTask(task)
  await sendUnsent(task)
  assert.equal(messages.length,0)
  await deliver({...task},'juejin')
  await deliver({...task},'infoq')
  await deliver({...task},'csdn')
  const jobs=messages.filter(m=>m.type==='deliveryStart')
  assert.deepEqual(jobs.map(m=>[m.verifyOnly,m.repair,m.confirmedNoDraft]),[[true,false,false],[false,true,false],[false,false,true]])
  await assert.rejects(deliver({...task},'wechat'),/先核对/)
  await recoverDelivery(task,'wechat')
  assert.equal(messages.filter(m=>m.type==='wechatStart').length,0)
  const [checked]=await readTasks(task.id)
  assert.equal(checked.wechat.state,'error')
  assert.match(checked.wechat.message,/核对公众号草稿箱/)
})

test('a delayed receipt cannot replace a newer attempt in the same sending state',async t=>{
  mockDeliveryWindow(t)
  const prior={state:'sending',attempt:'old'}
  const task={id:'stale',created:1,article:{id:'local',title:'测试',body:'<p>正文</p>',targets:['csdn']},csdn:prior}
  await saveTask(task)
  const current=preparingDelivery()
  assert.equal(await saveTaskResult({...task,csdn:current},'csdn',prior),true)
  const sent={state:'sending',attempt:current.attempt}
  assert.equal(await saveTaskResult({...task,csdn:sent},'csdn',current),true)
  await syncDetachedDelivery(task,'csdn')
  assert.deepEqual((await readTasks(task.id))[0].csdn,sent)
  await syncDetachedDelivery({...task,csdn:sent},'csdn')
  assert.equal((await readTasks(task.id))[0].csdn.state,'created')
})

test('skip the formula engine for code, attributes and ordinary articles',async()=>{
  const body='<pre><code>$x$</code></pre><a href="https://example.org/$abc$">价格 $10</a><img alt="$foo$">'
  assert.equal(hasFormula(body),false)
  for(const tex of ['$x$','$$a\n+b$$','\\(x\\)','\\[y\\]','&#36;x&#36;']){
    assert.equal(hasFormula(body+'<p>'+tex+'</p>'),true)
  }
  const prepare=taskBodies({body},renderDraftBody,()=>assert.fail('loaded MathJax'))
  assert.equal(await prepare('wechat'),await prepare())
})

test('concurrent deliveries reuse one source and isolate WeChat, inline and Markdown formulas',async()=>{
  const draft={body:'',markdown:'## 测试\n\n前 $x$ 后\n\n$$y^2$$\n\n![图](https://example.org/a.png)'}
  let parses=0,conversions=0
  const prepare=taskBodies(draft,article=>{parses++;return renderDraftBody(article)},async()=>{
    const {formulaBody}=await import('../../studio/src/formulaBody.ts')
    return {formulaBody(...args){conversions++;return formulaBody(...args)}}
  })
  const [md,wx,inline,other]=await Promise.all([prepare(),prepare('wechat'),prepare('primebot'),prepare('infoq')])
  assert.equal(parses,1)
  assert.equal(conversions,2)
  assert.equal(inline,other)
  assert.match(template(md).textContent,/\$x\$/)
  assert.equal(template(wx).querySelectorAll('img.math-inline').length,1)
  assert.match(template(inline).textContent,/前 x 后/)
  for(const body of [wx,inline])assert.equal(template(body).querySelectorAll('img.math-display').length,1)
  const first=template(inline)
  first.querySelector('img[alt="图"]').src='linkgoasset1'
  assert.equal(template(await prepare('toutiao')).querySelector('img[alt="图"]').src,'https://example.org/a.png')
  assert.match(await taskBodies({...draft,markdown:'新稿'})('wechat'),/新稿/)
})

test('editor and delivery retain embedded image bytes, local media and attachment names',()=>{
  const source=['![本地图](linkgo-image/1)','[录像](/_linkgo/files/video/v)','[录音](/_linkgo/files/audio/a)','[说明](/_linkgo/files/file/f)'].join('\n\n')
  const image='data:image/png;base64,aGVsbG8='
  const body=createEditorRenderer()(source,new Map([['linkgo-image/1',image]]))
  const delivered=template(renderDraftBody({body,markdown:source}))
  assert.equal(delivered.querySelector('img').getAttribute('src'),image)
  assert.equal(delivered.querySelector('video').getAttribute('src'),'/_linkgo/files/video/v')
  assert.equal(delivered.querySelector('audio').getAttribute('src'),'/_linkgo/files/audio/a')
  assert.equal(delivered.querySelector('a').download,'说明')
  const noImages=template(renderDraftBody({body:'',markdown:'[附件](/_linkgo/files/file/test)'}))
  assert.equal(noImages.querySelector('a').download,'附件')
})

test('editing prose reuses code highlighting until the code, language or document changes',()=>{
  let count=0
  const render=createEditorRenderer((text,language)=>{count++;return language+' '+text})
  const images=new Map()
  const block='~~~js\nconst x=1\n~~~'
  render(block,images)
  render('新段落\n\n'+block,images)
  assert.equal(count,1)
  assert.match(render(block.replace('js','ts'),images),/ts const x=1/)
  assert.match(render(block.replace('1','2'),images),/js const x=2/)
  render('',images)
  render(block,images)
  assert.equal(count,4)
  const code='~~~js\nconst html="<script>bad()</script>"\n~~~'
  const actual=createEditorRenderer()
  assert.equal(actual(code,images),renderMarkdown(code,images))
  assert.equal(template(actual(code,images)).querySelector('script'),null)
})

function selected(path,content='image bytes'){
  const file=new File([content],path.split('/').at(-1))
  if(path.includes('/'))Object.defineProperty(file,'webkitRelativePath',{value:path})
  return file
}

test('folder import preserves Markdown and matches image paths exactly, including Windows and reference syntax',async()=>{
  const first=selected('笔记/图/示意 1.png'),other=selected('笔记/文章/示意 1.png')
  const sample=['\ufeff# **散步**笔记','','## 路线','![图一](<../图/示意 1.png> "线路")','![图二](.\\示意%201.png)',
    '![再次引用][ref]','![外链](https://example.com/a.jpg)','###### 公式 $a_i$','',
    '~~~js','  const image = "![示例](missing.png)"','~~~','','[ref]: ../图/示意%201.png'].join('\r\n')
  const file=selected('笔记/文章/文章.MD',sample)
  const plan=await inspectMarkdown(file,[file,other,first,selected('笔记/未引用.png')])
  assert.equal(plan.title,'散步笔记')
  assert.deepEqual(plan.missing,[])
  assert.deepEqual(plan.files,[first,other])
  const saved=[]
  const draft=await importMarkdown(plan,controller.signal,()=>{},async image=>{
    saved.push(image)
    return local+saved.length
  })
  assert.deepEqual(saved,[first,other])
  assert.deepEqual(draft.targets,[])
  assert.equal(draft.source.platform,'markdown')
  assert.match(draft.markdown,/###### 公式 \$a_i\$/)
  assert.doesNotMatch(draft.markdown,/散步|\r|示意|\[ref\]/)
  const doc=template(draft.body)
  assert.equal(doc.querySelector('pre').textContent,'  const image = "![示例](missing.png)"')
  assert.deepEqual(Array.from(doc.querySelectorAll('img'),el=>el.getAttribute('src')),[local+1,local+2,local+1,'https://example.com/a.jpg'])
  assert.equal(doc.querySelector('h6').textContent,'公式 $a_i$')
})

test('standalone Markdown uses its filename and only writes after all referenced files are selected',async()=>{
  const md=selected('课件.markdown','## 第一步\n![图](assets/a.png?v=1)\n![同图](assets/a.png)\n![补充](b.jpg)')
  const missing=await inspectMarkdown(md,[md,selected('a.png')])
  assert.deepEqual(missing.missing,['assets/a.png','b.jpg'])
  await assert.rejects(importMarkdown(missing,controller.signal,()=>{},()=>assert.fail('partial write')),/补齐/)
  const ready=await inspectMarkdown(md,[md,selected('assets/a.png'),selected('b.jpg')])
  assert.equal(ready.title,'课件')
  assert.deepEqual(ready.missing,[])
  const cancel=new AbortController()
  let count=0
  await assert.rejects(importMarkdown(ready,cancel.signal,()=>{},async()=>{count++;cancel.abort();return local}),{name:'AbortError'})
  assert.equal(count,1)
  await assert.rejects(importMarkdown(ready,controller.signal,()=>{},async()=>{throw new Error('图片损坏')}),/图片损坏/)
})

test('missing image replacements are per path, and shared reference definitions cannot break a link',async()=>{
  const md=selected('package/post.md','![a][]\n![B]\n![再来一次][a]\n\n[a]: left/test.png\n[B]: right/test.png')
  const left=selected('替换.jpg'),right=selected('package/right/test.png')
  const plan=await inspectMarkdown(md,[md,right],new Map([['package/left/test.png',left]]))
  assert.deepEqual(plan.missing,[])
  assert.deepEqual(plan.files,[left,right])
  const draft=await importMarkdown(plan,controller.signal,()=>{},async f=>local+(f===left?'1':'2'))
  assert.doesNotMatch(draft.markdown,/test\.png|left|right/)
  assert.deepEqual([...template(draft.body).querySelectorAll('img')].map(i=>i.getAttribute('src')),[local+1,local+2,local+1])
  const shared=selected('post.md','![图][img]\n[查看图片][img]\n\n[img]: image.png')
  const conflict=await inspectMarkdown(shared,[shared,selected('image.png')])
  await assert.rejects(importMarkdown(conflict,controller.signal,()=>{},async()=>local),/共用/)
})

test('rejects invalid Markdown files and unsafe, ambiguous or unparseable local image destinations',async()=>{
  for(const dest of ['../../secret.png','%2e%2e/%2e%2e/a.png','file:///C:/img.jpg','C:\\private\\a.png','//host/1.png','/other/x.png','%2Ffolder%2F1.png']){
    await assert.rejects(inspectMarkdown(selected('root/sub/a.md','正文\n![图]('+dest+')'),[]),/相对图片路径/)
  }
  await assert.rejects(inspectMarkdown(selected('a.md','![示例](a b.jpg)'),[]),/空格/)
  await assert.rejects(inspectMarkdown(selected('a.md','<img src="example.png">'),[]),/HTML/)
  await assert.rejects(inspectMarkdown(selected('a.md',new Uint8Array([255,254,252])),[]),/UTF-8/)
  await assert.rejects(inspectMarkdown(selected('a.md','  \n '),[]),/为空/)
  await assert.rejects(inspectMarkdown(selected('a.md','![图](a.png)'),[selected('a.png'),selected('a.png')]),/同名/)
})

test('article sources only recognize public CSDN and WeChat URLs and discard tracking parameters',()=>{
  assert.equal(articleSource(csdn).url,csdn.split('?')[0])
  assert.equal(articleSource(wechat).url,wechat.split('?')[0])
  const query='https://mp.weixin.qq.com/s?__biz=MzI%3D&mid=314&idx=1&sn=aa'
  assert.equal(articleSource(query+'&scene=6&token=private').url,query)
  for(const url of ['https://blog.csdn.net/walker','https://mp.weixin.qq.com/s?token=123','https://mp.weixin.qq.com/cgi-bin/appmsg',
    wechat.replace('qq.com','qq.com.example.org'),csdn.replace('https:','http:'),csdn.replace('blog','test@blog')]){
    assert.equal(articleSource(url),undefined)
  }
})

test('CSDN article imports all heading levels, numbered code, math, a table and repeated pictures with original order',async()=>{
  const original=capture(csdn,'<div>首页</div><h1 id="articleContentId">混排样稿</h1><div id="article_content"><div id="content_views">'+
    Array.from({length:6},(_,i)=>'<h'+(i+1)+'>第 '+(i+1)+' 级</h'+(i+1)+'>').join('')+
    '<p>段落 <strong>重点</strong> <a href="/guide/path(a)">说明</a> <a href="javascript:alert(1)">标记</a></p>'+
    '<pre class="language-python"><code><ol><li>if True:</li><li>    print(1)</li></ol></code><button>复制代码</button></pre>'+
    '<p>公式 <span class="katex"><math><annotation encoding="application/x-tex">x_1</annotation></math><span>重复文字</span></span></p>'+
    '<figure><img data-original="//i-blog.csdnimg.cn/direct/a(1).png" alt="图一" src="empty.png" onerror="err()"><figcaption>图注</figcaption></figure>'+
    '<blockquote>引用</blockquote><table><tr><th>表头</th></tr><tr><td>值</td></tr></table>'+
    '<p>第二次出现<img src="https://i-blog.csdnimg.cn/direct/a(1).png" alt="图二"></p>'+
    '<aside>广告</aside><script>unsafe()</script><!-- test --></div><div>推荐</div></div><div>评论</div>')
  assert.equal(original.count,2)
  assert.doesNotMatch(original.html,/err\(|unsafe|复制代码|推荐|评论|首页|广告|javascript:|重复文字/)
  const calls=[]
  const result=await prepare(original,async src=>{calls.push(src);return local})
  assert.deepEqual(calls,['https://i-blog.csdnimg.cn/direct/a(1).png'])
  assert.deepEqual(result.targets,[])
  assert.equal(result.title,'混排样稿')
  assert.match(result.markdown,/###### 第 6 级/)
  assert.match(result.markdown,/\$x_1\$/)
  assert.match(result.markdown,/python\nif True:\n    print\(1\)/)
  const doc=template(result.body)
  assert.equal(doc.querySelectorAll('img').length,2)
  assert.deepEqual([...doc.querySelectorAll('img')].map(n=>n.alt),['图一','图二'])
  assert.equal(doc.querySelector('a').getAttribute('href'),'https://blog.csdn.net/guide/path(a)')
  assert.equal(doc.querySelector('td').textContent,'值')
  const marked=result.body.replaceAll(local,'linkgoasset123')
  const payload=distributionMarkdown(result.markdown,marked)
  assert.equal(payload.split('linkgoasset123').length-1,2)
  assert.ok(!payload.includes('/_linkgo/'))
  assert.equal(template(renderMarkdown(payload,new Map())).querySelector('pre').textContent,doc.querySelector('pre').textContent)
})

test('hidden CSDN controls do not block import, while visible SVG charts are never silently dropped',async()=>{
  const extract=elements=>capture(csdn,'<style>#content_views > svg.widget{display:none}</style>'+
    '<h1 id="articleContentId">图文</h1><div id="content_views"><p>图前</p>'+elements+
    '<p><img src="https://i-blog.csdnimg.cn/example.png">图后</p></div>')
  const hidden='<svg class="widget"><path/></svg><svg style="width:0px"><path/></svg>'
  const original=extract(hidden)
  assert.equal(original.count,1)
  assert.doesNotMatch(original.html,/svg/)
  assert.match((await prepare(original)).markdown,/图前[\s\S]*图后/)
  assert.match(extract(hidden+'<svg viewBox="0 0 50 50"><path/></svg>').error,/矢量图/)
})

test('literal numbers split by CSDN inline styles survive beside true lists and code',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">行内编号</h1><div id="content_views">'+
    '<p>数据<br> 1.<span> 数据来源</span><br> 2) 数据结果</p>'+
    '<ol start="3"><li>真正的列表</li></ol><pre><code>1. 代码</code></pre></div>')
  const view=template((await prepare(original)).body)
  assert.match(view.querySelector('p').textContent,/1\.\s*数据来源\s*2\)\s*数据结果/)
  assert.equal(view.querySelectorAll('ol').length,1)
  assert.equal(view.querySelector('ol').start,3)
  assert.equal(view.querySelector('code').textContent,'1. 代码')
})

test('WeChat imports lazy images, line-based code with blank lines, nested formatting and captions',async()=>{
  const original=capture(wechat,'<h1 id="activity-name">公众号样稿</h1><div id="js_content">'+
    '<section><h2>段落</h2><section>图前</section><section><img data-src="https://mmbiz.qpic.cn/mmbiz_png/a/640?wx_fmt=png&amp;x=2" src="data:image/gif;base64,abc"/></section><p>图后</p></section>'+
    '<section class="code-snippet__fix"><ul class="code-snippet__line-index"><li>1</li></ul><pre class="code-snippet__js"><code>const x = 1</code><code><br></code><code>&nbsp;&nbsp;next(x)</code></pre></section>'+
    '<ol><li>甲</li><li>乙</li></ol><p>文末</p></div><div id="js_pc_qr_code">二维码</div>')
  const result=await prepare(original,async src=>{
    assert.equal(src,'https://mmbiz.qpic.cn/mmbiz_png/a/640?wx_fmt=png&x=2')
    return local
  })
  assert.match(result.markdown,/图前[\s\S]*!\[\]\(\/_linkgo\/files\/image\/0123a\)[\s\S]*图后/)
  assert.match(result.markdown,/js\nconst x = 1\n\n  next\(x\)/)
  assert.equal(template(result.body).querySelectorAll('li').length,2)
  assert.doesNotMatch(result.body,/二维码|data:image/)
})

test('article paragraphs can contain a plain URL, styled text, bracketed captions and literal formula examples',async()=>{
  const original=capture(wechat,'<h1 id="activity-name">来源文章</h1><div id="js_content">'+
    '<section><span style="font-weight: 700">重点</span>，示例 https://example.org/guide</section>'+
    '<p><span style="font-style:italic">提示</span> <a href="https://example.org/docs">文档</a></p>'+
    '<img data-src="https://mmbiz.qpic.cn/pic/1" alt="图 [1]"><pre><code>$x_2$</code></pre><p>末尾</p></div>')
  const result=await prepare(original)
  const view=template(result.body)
  assert.equal(view.querySelector('strong')?.textContent,'重点')
  assert.equal(view.querySelector('em')?.textContent,'提示')
  assert.equal(view.querySelector('img').alt,'图 [1]')
  assert.equal(view.querySelector('pre').textContent,'$x_2$')
  assert.ok(view.querySelector('a[href="https://example.org/docs"]'))
})

test('an interrupted 13-image import retries only the missing image and never leaves a half article',async()=>{
  const article=capture(wechat,'<h1 id="activity-name">图集</h1><div id="js_content">'+Array.from({length:13},(_,n)=>'<p>第 '+n+' 张</p><img data-src="https://mmbiz.qpic.cn/s/'+n+'">').join('')+'</div>')
  const completed=new Map(),requests=[]
  let active=0,max=0
  const save=async src=>{
    requests.push(src)
    max=Math.max(++active,max)
    await new Promise(resolve=>setImmediate(resolve))
    active--
    if(src.endsWith('/7')&&requests.length<=13)throw new Error('offline')
    return local+src.split('/').at(-1)
  }
  await assert.rejects(prepare(article,save,completed),/第 8 张图片/)
  assert.equal(completed.size,12)
  const result=await prepare(article,save,completed)
  assert.equal(requests.length,14)
  assert.equal(max,4)
  assert.equal(template(result.body).querySelectorAll('img').length,13)
  assert.equal((await prepare(article,save,completed)).markdown,result.markdown)
  assert.equal(requests.length,14)
})

test('missing source fields, embedded videos, invalid picture addresses and count mismatch stop the import',async()=>{
  assert.match(capture(csdn,'<h1>列表</h1>').error,/标题或正文/)
  const extract=text=>capture(wechat,'<h1 id="activity-name">标题</h1><div id="js_content">'+text+'</div>')
  assert.match(extract('<p>   </p>').error,/为空/)
  assert.match(capture(wechat,'<h1 id="activity-name">标题</h1><div hidden id="js_content">未加载</div>').error,/尚未显示/)
  assert.match(extract('文中<mpvideo></mpvideo>').error,/视频/)
  assert.match(extract('文中<img src="blob:sample">').error,/第 1 张/)
  await assert.rejects(prepare({...extract('正文'),count:1}),/图片数量/)
})

test('preflight separates platform limits from all-platform media errors, preserving target order',()=>{
  const selected=['csdn','toutiao','douyin','huawei','volcengine','primebot']
  const article={title:'旅'.repeat(51),excerpt:'文'.repeat(201),body:'<h3>标题</h3><p>说明</p>'}
  const report=inspectArticle(article,selected)
  assert.deepEqual(report.allowed,['csdn','primebot'])
  assert.equal(report.blocked.length,4)
  assert.deepEqual(report.changes,[])
  assert.deepEqual(inspectArticle({...article,title:'字',excerpt:''},selected).allowed,selected.filter(p=>p!=='toutiao'))
  assert.deepEqual(inspectArticle({...article,title:'🌏'.repeat(30),excerpt:''},selected).allowed,selected.filter(p=>p!=='volcengine'))
  for(const content of ['<a href="/_linkgo/files/file/123">附件</a>','<audio src="sound"></audio>','<video src="video"></video>']){
    const result=inspectArticle({...article,body:article.body+content},['juejin','primebot'])
    assert.deepEqual(result.allowed,[])
    assert.match(result.blocked[0].message,/附件/)
  }
  const table=inspectArticle({title:'标题',body:'<table><tr><td>内容</td></tr></table>'},['x','csdn','douyin'])
  assert.deepEqual(table.changes.map(change=>change.platform),['x','douyin'])
  assert.equal(table.allowed.length,3)
})

test('target changes reuse body facts but still recalculate title and table restrictions',()=>{
  const article={title:'游记',body:'<table><tr><td>正文</td></tr></table><img src="a" alt="首图"><img src="a"><img src="b">'}
  const info=inspectBody(article.body)
  assert.equal(info.images[0].alt,'首图')
  assert.deepEqual(info.pictures,['a','a','b'])
  assert.deepEqual(inspectArticle(article,['csdn'],info).changes,[])
  assert.equal(inspectArticle(article,['douyin'],info).changes.length,1)
  const edit={...article,title:'字'.repeat(31)}
  assert.deepEqual(inspectArticle(edit,['douyin','csdn'],info).allowed,['csdn'])
})

test('cover changes and retries only load new, failed or expired images within a single article',async t=>{
  let now=1000
  t.mock.method(Date,'now',()=>now)
  const seen=[]
  const load=async src=>{seen.push(src);return src!=='b'||seen.filter(s=>s==='b').length>1}
  const check=createPictureCheck(load)
  const {signal}=new AbortController()
  assert.deepEqual(await check(['a','b','a','cover'],signal),['b'])
  assert.deepEqual(await check(['a','b','a','cover'],signal),[])
  await check(['a','b','a','new'],signal)
  assert.deepEqual(seen,['a','b','cover','b','new'])
  await check(['a','b','cover'],signal)
  assert.equal(seen.at(-1),'cover')
  now+=61_000
  await check(['a','b','cover'],signal)
  assert.deepEqual(seen.slice(-3),['a','b','cover'])
  await createPictureCheck(load)(['b'],signal)
  assert.equal(seen.at(-1),'b')
})

test('cancelled preview checks cannot validate an image in the replacement preview',async()=>{
  const cancel=new AbortController()
  let count=0
  const check=createPictureCheck(async()=>{count++;cancel.abort();return true})
  await assert.rejects(check(['a'],cancel.signal),{name:'AbortError'})
  await check(['a'],new AbortController().signal)
  assert.equal(count,2)
})

test('preflight includes every position of a missing image, checks the cover and supports aborting on edits',async()=>{
  const seen=[]
  const failed=await checkPictures(['a','b','a','cover','b'],controller.signal,async src=>{seen.push(src);return src==='a'})
  assert.deepEqual(seen,['a','b','cover'])
  assert.deepEqual(imageProblems(['a','b','a','b'],'cover',failed),['正文第 2、4 张图片无法读取','封面图片无法读取'])
  const cancel=new AbortController()
  await assert.rejects(checkPictures(['a'],cancel.signal,async()=>{cancel.abort();return true}),{name:'AbortError'})
})

test('parallel distribution reads local image data once per task and never shares platform-specific SVG conversions',async()=>{
  const calls=[]
  const load=async(src,platform,formula)=>{calls.push([src,platform,formula]);return src+platform}
  const read=taskImages(load)
  const platforms=['huawei','juejin','wechat','primebot']
  const sources=await Promise.all(platforms.map(platform=>read(local,platform,false)))
  assert.equal(new Set(sources).size,1)
  assert.equal(calls.length,1)
  await Promise.all(platforms.map(platform=>read('data:image/svg+xml,svg',platform,true)))
  assert.equal(calls.length,5)
  await taskImages(load)(local,'juejin',false)
  assert.equal(calls.length,6)
})

test('all targets share a four-image limit and a failed conversion releases its slot',async()=>{
  let active=0,peak=0,calls=0
  const read=taskImages(async src=>{
    calls++
    peak=Math.max(peak,++active)
    await new Promise(resolve=>setImmediate(resolve))
    active--
    if(src==='broken')throw new Error('failed')
    return src
  })
  const jobs=['wechat','primebot','toutiao'].flatMap(platform=>[
    read('broken',platform,false),
    ...Array.from({length:11},(_,i)=>read('image'+i,platform,false)),
    ...Array.from({length:8},(_,i)=>read('data:image/svg+xml,'+i,platform,true))
  ])
  const results=await Promise.allSettled(jobs)
  assert.equal(peak,4)
  assert.equal(active,0)
  assert.equal(calls,12+3*8)
  assert.equal(results.filter(r=>r.status==='rejected').length,3)
  assert.equal(results.at(-1).status,'fulfilled')
})

test('handoff is local to a single studio tab, origin and ticket, expiring after ten minutes or acknowledgement',async t=>{
  const values={},calls=[]
  globalThis.chrome={storage:{session:{get:async key=>key?{[key]:values[key]}:values,set:async v=>Object.assign(values,v),
    remove:async keys=>{for(const key of [keys].flat())delete values[key]}}},tabs:{create:async()=>({id:75}),update:async(id,tab)=>calls.push(tab)}}
  t.after(()=>{delete globalThis.chrome})
  const origin='http://127.0.0.1:5176',sender={tab:{id:75},frameId:0,origin}
  const article={title:'private',html:'private body'}
  await openImport(article)
  assert.equal(calls.length,1)
  assert.ok(calls[0].url.startsWith(origin+'/#import/'))
  assert.ok(!calls[0].url.includes('private'))
  const message={type:'readArticle',ticket:calls[0].url.split('/').at(-1)}
  for(const invalid of [{frameId:2},{tab:{id:77}},{origin:'http://localhost:5176'}])assert.ok((await importMessage(message,{...sender,...invalid})).error)
  assert.ok((await importMessage({...message,ticket:'other'},sender)).error)
  assert.deepEqual((await importMessage(message,sender)).article,article)
  await importMessage({...message,type:'articleImported'},sender)
  assert.ok((await importMessage(message,sender)).error)
  values['source-import:88']={expires:1}
  values.other='unrelated'
  await pruneSources()
  assert.deepEqual(values,{other:'unrelated'})
  chrome.storage.local={get:async()=>({studioOrigin:'http://localhost:5176'})}
  assert.equal(await lastStudio(),'http://localhost:5176')
  chrome.storage.local.get=async()=>({studioOrigin:'https://other.test'})
  assert.equal(await lastStudio(),'http://127.0.0.1:5176')
  await assert.rejects(openImport(article,'https://other.test'),/工作台地址无效/)
  let removed
  chrome.tabs.remove=async id=>{removed=id}
  chrome.tabs.update=async()=>{throw new Error('failed')}
  await assert.rejects(openImport(article),/暂存失败/)
  assert.equal(removed,75)
  assert.deepEqual(values,{other:'unrelated'})
})

test('the image reader accepts only known TLS image hosts and checks destination after redirects',async t=>{
  for(const src of ['http://mmbiz.qpic.cn/a','https://mmbiz.qpic.cn.bad.test/a','https://img.csdnimg.cn:888/a','https://user@mmbiz.qpic.cn/a','https://127.0.0.1/a']){
    assert.equal(isArticleCdn(new URL(src)),false)
  }
  const routes={}
  sourceImages.configureServer({middlewares:{use:(name,handler)=>{routes[name]=handler}}})
  const read=async (url,origin='http://127.0.0.1:5176')=>{
    const req={headers:{'content-type':'application/json',host:'127.0.0.1:5176',origin},method:'POST',async *[Symbol.asyncIterator](){yield JSON.stringify({address:url})}}
    const res={statusCode:200,setHeader(){},end(bytes){this.bytes=bytes}}
    await routes['/_linkgo/article-image'](req,res)
    return res
  }
  const originalFetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=originalFetch})
  const calls=[]
  globalThis.fetch=async (address,options)=>{
    calls.push(address.href)
    assert.equal(options.redirect,'manual')
    if(address.pathname==='/redirect')return Response.redirect('https://bad.test/track')
    if(address.pathname==='/html')return new Response('login',{headers:{'Content-Type':'text/html'}})
    return new Response('photo',{headers:{'Content-Type':'image/png'}})
  }
  assert.equal((await read('https://localhost/a')).statusCode,400)
  assert.equal((await read('https://mmbiz.qpic.cn/img','https://bad.test')).statusCode,403)
  assert.equal(calls.length,0)
  assert.equal((await read('https://i-blog.csdnimg.cn/redirect')).statusCode,404)
  assert.equal(calls.length,1)
  assert.equal((await read('https://mmbiz.qpic.cn/html')).statusCode,404)
  assert.equal((await read('https://mmbiz.qpic.cn/image')).bytes.toString(),'photo')
})

test('desktop Notion reader still resolves its own attachment and cannot redirect to an article CDN',async t=>{
  const routes={}
  sourceImages.configurePreviewServer({middlewares:{use:(name,handler)=>{routes[name]=handler}}})
  const id='11111111-2222-3333-4444-555555555555'
  const req={headers:{'content-type':'application/json',host:'127.0.0.1:5176',origin:'http://127.0.0.1:5176'},method:'POST',
    async *[Symbol.asyncIterator](){yield JSON.stringify({address:'attachment:'+id+':photo.png',blockId:id,spaceId:id})}}
  const originalFetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=originalFetch})
  let cdn='https://img.notionusercontent.com/image'
  globalThis.fetch=async url=>url.hostname==='app.notion.com'?Response.redirect(cdn):new Response('photo',{headers:{'Content-Type':'image/png'}})
  const res={statusCode:200,setHeader(){},end(bytes){this.bytes=bytes}}
  await routes['/_linkgo/notion-image'](req,res)
  assert.equal(res.bytes.toString(),'photo')
  cdn='https://mmbiz.qpic.cn/media'
  await routes['/_linkgo/notion-image'](req,res)
  assert.equal(res.statusCode,404)
})

test('web articles and Markdown files reach the same two-platform dispatch with local media, headings and no duplicate send',async t=>{
  const win=workbench.window
  const originalFetch=globalThis.fetch
  const oldEvent=globalThis.CustomEvent
  Object.assign(globalThis,{location:win.location,FileReader:win.FileReader,indexedDB:new IDBFactory(),CustomEvent:win.CustomEvent})
  t.after(()=>{
    delete win.chrome
    delete globalThis.indexedDB
    delete globalThis.location
    delete globalThis.FileReader
    globalThis.fetch=originalFetch
    globalThis.CustomEvent=oldEvent
  })
  const jobs=[]
  const reads=[]
  globalThis.fetch=async address=>{
    reads.push(address.pathname)
    return {ok:true,blob:async()=>new win.Blob(['test'],{type:'image/png'})}
  }
  win.chrome={runtime:{sendMessage(id,message,reply){
    if(message.type==='capabilities')return reply({platforms:['csdn','juejin'],quietDelivery:true,deliveryJobs:true})
    if(message.type==='deliveryStart'){jobs.push(message);return reply({accepted:true})}
    assert.equal(message.type,'deliveryStatus')
    const url=message.platform==='csdn'?'https://editor.csdn.net/md/?articleId=1234':'https://juejin.cn/editor/drafts/1234'
    reply({result:{url}})
  }}}
  const file=selected('文章.md','# 本地文章\n\n## 段落\n![图](photo.png)\n\n~~~python\nfor x in data:\n    print(x)\n~~~\n\n![图](photo.png)\n\n###### 结尾')
  const plan=await inspectMarkdown(file,[file,selected('photo.png')])
  const articles=[await importMarkdown(plan,controller.signal,()=>{},async()=>local)]
  for(const [url,heading,root] of [[csdn,'articleContentId','content_views'],[wechat,'activity-name','js_content']]){
    const source=capture(url,'<h1 id="'+heading+'">'+root+'</h1><div id="'+root+'"><h2>段落</h2><img data-src="https://mmbiz.qpic.cn/image">'+
      '<pre><code>for x in data:\n    print(x)</code></pre><img data-src="https://mmbiz.qpic.cn/image"><h6>结尾</h6></div>')
    articles.push(await prepare(source))
  }
  for(const draft of articles){
    const article={...draft,targets:['csdn','juejin']}
    let taskId
    await sendDraft(article,id=>{taskId=id})
    const [task]=await readTasks(taskId)
    assert.equal(task.csdn.state,'created',task.csdn.message)
    assert.equal(task.juejin.state,'created',task.juejin.message)
    assert.equal(task.article.source.platform,article.source.platform)
    const previous=await sendDraft({...article,id:'second'},()=>assert.fail('repeat created a task'))
    assert.ok(previous.length===2&&previous.every(entry=>entry.id===taskId))
  }
  assert.equal(jobs.length,6)
  assert.deepEqual(reads,[local,local,local])
  for(const job of jobs){
    assert.equal(job.images.length,1)
    const [{source,marker}]=job.images
    assert.ok(source.startsWith('data:image/png'))
    assert.equal(job.markdown.split(marker).length-1,2)
    assert.equal(job.html.split(marker).length-1,2)
    assert.match(job.markdown,/## 段落[\s\S]*\n    print\(x\)[\s\S]*###### 结尾/)
    assert.doesNotMatch(job.markdown,/_linkgo|mmbiz/)
  }
})
