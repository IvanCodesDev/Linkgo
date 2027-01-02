import assert from 'node:assert/strict'
import {test,after} from 'node:test'
import {createRequire,registerHooks} from 'node:module'
import {createContext,runInContext} from 'node:vm'
import {readFileSync} from 'node:fs'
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
const {inspectArchive,inspectBackupFolder,openArticleZip}=await import('../../studio/src/markdownArchive.ts')
const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
const {articleResources,renameResource,replaceResource}=await import('../../studio/src/editorResources.ts')
const {fileMarkup,storeFile}=await import('../../studio/src/articleFiles.ts')
const {clipboardImages}=await import('../../studio/src/clipboardImages.ts')
const {prepareImport}=await import('../../studio/src/sourceArticle.ts')
const {inspectMarkdown,importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {inspectFolderMarkdown}=await import('../../studio/src/obsidianImport.ts')
const {backupLibrary,inspectLibrary}=await import('../../studio/src/libraryBackup.ts')
const {ctoMarkdown}=await import('../../studio/src/ctoTables.ts')
const {pastedMarkdown,distributionMarkdown,compactDeliveryTables,renderMarkdown,createEditorRenderer,renderDraftBody,checkConvertedMarkdown}=await import('../../studio/src/markdown.ts')
const {hasFormula}=await import('../../studio/src/formulaSyntax.ts')
const {inspectArticle,inspectBody,checkPictures,createPictureCheck,imageProblems}=await import('../../studio/src/preflight.ts')
const {inspectPictureChanges,checkDistributionPictures}=await import('../../studio/src/preflight.ts')
const {createTaskPictureCheck,pictureReport}=await import('../../studio/src/taskPictures.ts')
const {taskImages,taskBodies,sendDraft,checkExtension,syncDetachedDelivery,deliver,sendUnsent,unsentTargets,recoverDelivery,awaitingReceipt}=await import('../../studio/src/sendDraft.ts')
const {detachedReceiptReader,verifyPending,checkableTargets,allDraftsReady}=await import('../../studio/src/sendDraft.ts')
const {reportProgress,subscribeProgress,updateProgress,pollReceipt}=await import('../../studio/src/deliveryProgress.ts')
const {withDeliverySession,watchDeliverySession}=await import('../../studio/src/deliverySession.ts')
const {saveTask,readTasks,readHistoryPage,reserveDelivery,preparingDelivery,saveTaskResult,cancelTask}=await import('../../studio/src/tasks.ts')
after(()=>hooks.deregister())

function capture(url,markup,setup){
  const doc=new JSDOM(markup,{url,runScripts:'outside-only'})
  doc.window.TextEncoder=TextEncoder
  try{
    setup?.(doc.window.document)
    const original=doc.window.document.body.innerHTML
    const result=runInContext('('+captureArticle.toString()+')',doc.getInternalVMContext())(articleSource(url)?.platform,url)
    assert.equal(doc.window.document.body.innerHTML,original)
    return {...result,source:articleSource(url)}
  }finally{doc.window.close()}
}
const controller=new AbortController()
const local='/_linkgo/files/image/0123a'
test('a local ZIP restores its own cover, repeated charts, table, code and math without external media',async()=>{
  const bytes=readFileSync(new URL('./article-import.zip',import.meta.url))
  const signal=new AbortController().signal
  const plan=await inspectArchive(new File([bytes],'article-import.zip'),signal)
  assert.deepEqual(plan.missing,[])
  assert.equal(plan.files.length,2)
  assert.equal(plan.pictures.length,3)
  assert.equal(plan.archive.cover.name,'cover.png')
  const draft=await importMarkdown(plan,signal,()=>{},async file=>local+(file===plan.archive.cover?'c':file===plan.files[0]?'a':'b'))
  assert.equal(draft.title,'雨后骑行流量复盘')
  assert.equal(draft.cover,local+'c')
  assert.equal(draft.markdown.split(local+'a').length,3)
  assert.equal(draft.markdown.split(local+'b').length,2)
  assert.doesNotMatch(draft.markdown,/https?:|assets\//)
  assert.match(draft.body,/<table/)
  assert.match(draft.markdown,/\\frac/)
  assert.match(draft.markdown,/\n    growth = /)
  assert.ok(draft.markdown.trim().endsWith('本次记录止于 18:00。'))
})
const prepare=(article,save=async()=>local,cache=new Map())=>prepareImport(article,'draft',cache,()=>{},controller.signal,save)
const template=body=>{const t=document.createElement('template'); t.innerHTML=body; return t.content}

test('Markdown delivery reuses the marked template without serializing it or mutating fallback HTML',()=>{
  const doc=document.createElement('template')
  const html='<h3>标题</h3><figure><img src="asset" alt="甲"></figure>'
  doc.innerHTML=html
  assert.equal(distributionMarkdown(undefined,doc),distributionMarkdown(undefined,html))
  assert.equal(distributionMarkdown('no image',doc),distributionMarkdown('no image',html))
  assert.equal(doc.innerHTML,html)
  Object.defineProperty(doc,'innerHTML',{get:()=>assert.fail('unexpected serialization')})
  assert.equal(distributionMarkdown('### 标题\n\n![甲](url)',doc),'### 标题\n\n![甲](asset)')
})

test('payload check identifies the first changed heading or photo even with repeated images and identical titles',()=>{
  const source='## 记录\n\n![甲](image1)\n\n### 记录\n\n![乙](image2)\n\n![甲](image1)'
  const doc=template(renderMarkdown(source,new Map()))
  checkConvertedMarkdown(doc,source)
  assert.throws(()=>checkConvertedMarkdown(doc,source.replace('###','##')),/第 2 个标题/)
  assert.throws(()=>checkConvertedMarkdown(doc,source.replace('image2','image1')),/第 2 张图片/)
  assert.throws(()=>checkConvertedMarkdown(doc,source.slice(0,source.lastIndexOf('!'))),/第 3 张图片/)
  assert.throws(()=>checkConvertedMarkdown(doc,source+'\n\n![甲](image1)'),/第 4 张图片/)
  const pictures=template('<p><img src="first"><img src="second"></p>')
  assert.throws(()=>checkConvertedMarkdown(pictures,'![](second) ![](first)'),/第 1 张图片/)
  checkConvertedMarkdown(pictures,'![](second) ![](first)',false)
})

test('delivery checks fragment targets even when link labels and hrefs stay identical',()=>{
  const mark='<span id="lg-ref-0123456789ab-1"></span>'
  const source='[详情](#lg-ref-0123456789ab-1)\n\n甲'+mark+'乙'
  const expected=template(renderMarkdown(source,new Map()))
  checkConvertedMarkdown(expected,source)
  const missing=source.replace(mark,'')
  for(const changed of [missing,missing+mark,source+mark,source.replace('ab-1"></span>','ab-2"></span>')]){
    assert.throws(()=>checkConvertedMarkdown(expected,changed),/文内跳转目标/)
  }
})

test('delivery verifies the destination and text range of repeated labels and linked pictures',()=>{
  const source='[资料](https://example.org/a) 与 [资料](https://example.org/b) [![图](photo)](https://example.org/view)'
  const expected=template(renderMarkdown(source,new Map()))
  checkConvertedMarkdown(expected,source)
  assert.throws(()=>checkConvertedMarkdown(expected,source.replace('/b)','/a)')),/第 2 个链接/)
  assert.throws(()=>checkConvertedMarkdown(expected,source.replace('与 [资料]','[与 资料]')),/第 2 个链接/)
  assert.throws(()=>checkConvertedMarkdown(expected,source.replace('[![图](photo)](https://example.org/view)','![图](photo)')),/第 3 个链接/)
  const literal=template('<p>https://example.org/start 和 www.example.org 或 hello@example.org</p>')
  checkConvertedMarkdown(literal,literal.textContent)
  assert.throws(()=>checkConvertedMarkdown(template('<p>查看资料</p>'),'[查看资料](https://example.org/)'),/第 1 个链接/)
  assert.throws(()=>checkConvertedMarkdown(template('<p>文字内容</p>'),'文字内客'),/正文文字/)
})

test('repeated photos keep both their captions and their place among paragraphs and inline text',()=>{
  const source='甲![左](same)乙\n\n![右](same)\n\n丙'
  const doc=template(renderMarkdown(source,new Map()))
  checkConvertedMarkdown(doc,source)
  assert.throws(()=>checkConvertedMarkdown(doc,source.replace('右','左')),/第 2 张图片/)
  assert.throws(()=>checkConvertedMarkdown(doc,source.replace('甲![左](same)','![左](same)甲')),/第 1 张图片/)
  assert.throws(()=>checkConvertedMarkdown(doc,source.replace('乙\n\n','乙')),/第 2 张图片/)
  assert.equal(doc.querySelectorAll('img').length,2)
})

test('delivery checks nested list boundaries, numbering and text independently of marker syntax',()=>{
  const source='7. 第一项\n   - 一\n   - 二\n8. 第二项'
  const expected=template(renderMarkdown(source,new Map()))
  assert.equal(expected.querySelectorAll('ol ul li').length,2)
  checkConvertedMarkdown(expected,source.replaceAll('   - ','   * '))
  assert.throws(()=>checkConvertedMarkdown(expected,source.replace('7.','1.')),/第 1 个列表/)
  assert.throws(()=>checkConvertedMarkdown(expected,source.replaceAll('   - ','- ')),/列表/)
  assert.throws(()=>checkConvertedMarkdown(expected,source.replace('一\n   - 二','二\n   - 一')),/列表/)
  assert.throws(()=>checkConvertedMarkdown(expected,source.replace('   - 一\n   - 二','   1. 一\n   2. 二')),/第 2 个列表/)
})

test('payload verification catches a changed indent or lost blank line in a repeated code block',()=>{
  const block='~~~python\nif ready:\n\n    run()\n~~~'
  const source=block+'\n\n'+block
  const doc=template(renderMarkdown(source,new Map()))
  checkConvertedMarkdown(doc,source)
  for(const broken of [block.replace('    ','  '),block.replace('\n\n','\n'),'']){
    assert.throws(()=>checkConvertedMarkdown(doc,block+'\n\n'+broken),/第 2 个代码块/)
  }
})

test('payload verification checks table geometry and picture positions even with identical image sequences',()=>{
  const first='| 区域 | 值 |\n| --- | ---: |\n| 北 | 12 |'
  const row='<tr><td rowspan="2">乙</td><td><img src="same">丙</td></tr><tr><td>尾</td></tr>'
  const build=body=>first+'\n\n<table>'+body+'</table>'
  const doc=template(renderMarkdown(build(row),new Map()))
  checkConvertedMarkdown(doc,build(row))
  assert.throws(()=>checkConvertedMarkdown(doc,build(row).replace('---:','---')),/第 1 张表格/)
  for(const broken of [row.replace('2','1'),row.replace('尾','末'),row.replace('乙','乙<img src="same">').replace('<img src="same">丙','丙')]){
    assert.throws(()=>checkConvertedMarkdown(doc,build(broken)),/第 2 张表格/)
  }
  assert.equal(doc.querySelectorAll('img').length,1)
})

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

test('background history suspends polling and catches up once when it becomes visible',async t=>{
  let reads=0
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
  const stop=pollReceipt(async()=>{reads++;return undefined},()=>{},60000)
  t.after(()=>{stop();delete document.visibilityState})
  window.dispatchEvent(new window.Event('focus'))
  assert.equal(reads,0)
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'})
  document.dispatchEvent(new window.Event('visibilitychange'))
  window.dispatchEvent(new window.Event('focus'))
  assert.equal(reads,1)
  stop()
  document.dispatchEvent(new window.Event('visibilitychange'))
  assert.equal(reads,1)
})

test('restoring six full history rows bounds concurrent reads and discards queued checks after unmount',async t=>{
  const started=[]
  const gate=Promise.withResolvers()
  let concurrent=0,peak=0
  const stops=Array.from({length:126},(_,index)=>pollReceipt(async()=>{
    started.push(index)
    peak=Math.max(peak,++concurrent)
    await gate.promise
    concurrent--
  },()=>{},60000))
  t.after(()=>{gate.resolve();stops.forEach(stop=>stop())})
  const restored=()=>window.dispatchEvent(new window.PageTransitionEvent('pageshow',{persisted:true}))
  window.dispatchEvent(new window.PageTransitionEvent('pageshow'))
  assert.equal(started.length,0)
  restored()
  assert.equal(started.length,12)
  for(const event of ['focus','online','focus'])window.dispatchEvent(new window.Event(event))
  stops[20]()
  stops[125]()
  gate.resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(peak,12)
  assert.deepEqual(started,stops.map((_,i)=>i).filter(i=>i!==20&&i!==125))
  stops.forEach(stop=>stop())
  restored()
  assert.equal(started.length,124)
})

test('hiding the tab suspends queued receipt reads until visible again',async t=>{
  const gate=Promise.withResolvers()
  const calls=[]
  const stops=Array.from({length:20},(_,i)=>pollReceipt(async()=>{
    calls.push(i)
    await gate.promise
  },()=>{},60000))
  t.after(()=>{gate.resolve();stops.forEach(stop=>stop());delete document.visibilityState})
  window.dispatchEvent(new window.Event('focus'))
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
  document.dispatchEvent(new window.Event('visibilitychange'))
  gate.resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,12)
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'})
  document.dispatchEvent(new window.Event('visibilitychange'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls.slice(12),stops.map((_,i)=>i))
})

test('a stalled receipt releases its controls and resumes on a new progress step or reconnection',async t=>{
  let now=0
  t.mock.method(Date,'now',()=>now)
  let progress={percent:81,label:'保存草稿'}
  const values=[]
  const stop=pollReceipt(async()=>progress,value=>values.push(value?.percent),60000)
  t.after(stop)
  async function refresh(){
    window.dispatchEvent(new window.Event('online'))
    await new Promise(resolve=>setImmediate(resolve))
  }
  await refresh()
  now+=180001
  await refresh()
  progress={percent:85,label:'核对草稿'}
  await refresh()
  stop()
  await refresh()
  assert.deepEqual(values,[81,undefined,85])
})

test('closing a read drops late callbacks and stuck folder or article reads become retryable',async t=>{
  const {listFolders}=await import('../../studio/src/documentAccess.ts')
  const {readSourceArticle,readNotionImage}=await import('../../studio/src/extensionClient.ts')
  const callbacks=[],messages=[]
  window.chrome={runtime:{sendMessage(id,message,reply){
    messages.push(message.type)
    callbacks.push(reply)
  }}}
  t.after(()=>{delete window.chrome})
  t.mock.timers.enable({apis:['setTimeout']})
  const cancelled=new AbortController()
  const image=readNotionImage('attachment:test','a','b',cancelled.signal)
  cancelled.abort()
  await assert.rejects(image,{name:'AbortError'})
  await assert.rejects(listFolders('yuque',undefined,cancelled.signal),{name:'AbortError'})
  callbacks[0]({data:'data:image/png;base64,AA=='})
  const source=readSourceArticle('ticket')
  const folders=listFolders('yuque')
  t.mock.timers.tick(20000)
  await assert.rejects(source,/读取原文超时/)
  t.mock.timers.tick(40000)
  await assert.rejects(folders,/读取保存位置超时/)
  const again=listFolders('yuque')
  callbacks[2]({account:'old',folders:[]})
  callbacks[3]({account:'new',folders:[{id:'1',name:'新目录'}]})
  assert.equal((await again).account,'new')
  assert.deepEqual(messages,['importNotionImage','readArticle','documentFolders','documentFolders'])
  for(const bad of [null,{id:'',name:'空编号'},{id:'1',name:{}}]){
    const malformed=listFolders('yuque')
    callbacks.at(-1)({account:'new',folders:[bad]})
    await assert.rejects(malformed,/未读取到保存位置/)
  }
})

test('consuming an import ticket requires a positive acknowledgement and ignores late replies',{timeout:2000},async t=>{
  const {finishImport}=await import('../../studio/src/extensionClient.ts')
  const replies=[]
  window.chrome={runtime:{sendMessage(id,m,reply){replies.push(reply)}}}
  t.after(()=>{delete window.chrome})
  t.mock.timers.enable({apis:['setTimeout']})
  const missing=finishImport('first')
  t.mock.timers.tick(20000)
  await assert.rejects(missing,/超时/)
  replies[0]({ok:true})
  const cancel=new AbortController()
  const aborted=finishImport('second',cancel.signal)
  cancel.abort()
  await assert.rejects(aborted,{name:'AbortError'})
  replies[1]({ok:true})
  for(const response of [{ok:false},{},{ok:'true'}]){
    const malformed=finishImport('third')
    replies.at(-1)(response)
    await assert.rejects(malformed,/未确认/)
  }
  assert.equal(replies.length,5)
})

test('a missing extension callback times out without starting another distribution',async t=>{
  const messages=[]
  window.chrome={runtime:{sendMessage(id,message){messages.push(message.type)}}}
  t.after(()=>{delete window.chrome})
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=syncDetachedDelivery({id:'slow',tencent:{state:'sending'}},'tencent')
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
  replies.shift()({result:{mediaId:'101'}})
  await Promise.all(checks)
  assert.deepEqual(messages.map(m=>m.type),['deliveryStatus','deliveryStatus','wechatStatus'])
  assert.ok(messages.every(m=>!m.article&&!m.images&&!m.html))
  const [saved]=await readTasks(task.id)
  assert.equal(saved.juejin.state,'created')
  assert.equal(saved.wechat.state,'created')
})

function mockDeliveryWindow(t,{notionOutline=true}={}){
  const original=globalThis.CustomEvent
  Object.assign(globalThis,{location:window.location,indexedDB:new IDBFactory(),CustomEvent:window.CustomEvent})
  t.after(()=>{delete window.chrome;delete globalThis.location;delete globalThis.indexedDB;globalThis.CustomEvent=original})
  const messages=[]
  window.chrome={runtime:{sendMessage(id,message,reply){
    if(message.type==='capabilities')return reply({platforms:['juejin','csdn','wechat','infoq','xiaohongshu','notion'],notionOutline,redReadback:true,deliveryJobs:true,quietDelivery:true,infoqReadback:true,socialRepair:true,wechatJobs:true,wechatPageSave:true,wechatEditor:true})
    messages.push(message)
    if(message.type==='wechatStatus')return reply({unknown:true})
    if(message.type==='deliveryStatus'){
      if(message.platform==='xiaohongshu')return reply({result:{mediaId:'local-'+message.taskId}})
      const url={notion:'https://www.notion.so/0123456789abcdef0123456789abcdef',csdn:'https://editor.csdn.net/md/?articleId=11',juejin:'https://juejin.cn/editor/drafts/22',infoq:'https://xie.infoq.cn/draft/33'}[message.platform]
      return reply({result:{url}})
    }
    reply({accepted:true})
  }}}
  return messages
}

test('a late Markdown preview must not create a second draft or change the receipt snapshot',async t=>{
  const messages=mockDeliveryWindow(t)
  const markdown='## 最新段落\n\n![配图](linkgo-image/key)\n\n最新结论'
  const original='data:image/png;base64,AA=='
  const preview=src=>renderMarkdown(markdown,new Map([['linkgo-image/key',src]]))
  const article={id:'draft-late',title:'预览延迟',targets:['csdn'],markdown,
    body:preview(original).replace('最新结论','上次预览')+'<p>已删内容</p>'}
  let id
  await sendDraft(article,value=>{id=value})
  const previous=await sendDraft({...article,body:preview(original)},()=>assert.fail('stale preview led to duplicate send'))
  assert.deepEqual(previous,[{platform:'csdn',state:'created',id}])
  const [task]=await readTasks(id)
  assert.equal(task.article.body,preview(original))
  assert.match(article.body,/上次预览/)
  assert.equal(renderDraftBody(task.article),preview(original))
  const replacement='data:image/png;base64,AQ=='
  let next
  await sendDraft({...article,body:preview(replacement)},value=>{next=value})
  assert.ok(next&&next!==id)
  assert.deepEqual(messages.filter(m=>m.type==='deliveryStart').map(m=>m.images[0]?.source),[original,replacement])
})

test('an inconsistent link stops only the affected delivery before loading assets or posting a job',async t=>{
  const messages=mockDeliveryWindow(t)
  const markdown='[资料](https://example.org/one) 与 [资料](https://example.org/two)\n\n![图]('+local+')'
  const body=renderMarkdown(markdown,new Map())
  const article={id:'references',targets:['csdn','juejin'],title:'参考资料',body,markdown}
  const {task}=await reserveDelivery(article,article.targets)
  const reads=[]
  const read=async src=>{reads.push(src);return 'data:image/png;base64,AA=='}
  const bad=await deliver({...task},'csdn',{},read,async()=>body.replace('/two','/one'))
  assert.equal(bad.state,'error')
  assert.match(bad.message,/第 2 个链接/)
  assert.deepEqual(reads,[])
  assert.deepEqual(messages,[])
  const ok=await deliver({...task},'juejin',{},read)
  assert.equal(ok.state,'created',ok.message)
  assert.deepEqual(reads,[local])
  assert.deepEqual(messages.filter(m=>m.type==='deliveryStart').map(m=>m.platform),['juejin'])
  assert.equal((await readTasks(task.id))[0].csdn.state,'error')
})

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

test('restored tabs ask for current progress, ignore malformed updates and release each platform independently',async t=>{
  const locks=new Map(),received=[],requests=[]
  Object.defineProperty(window.navigator,'locks',{configurable:true,value:{
    request:async(name,options,callback)=>{locks.set(name,callback)}
  }})
  const original=globalThis.BroadcastChannel
  let channel
  globalThis.BroadcastChannel=class{
    constructor(){channel=this}
    postMessage(message){requests.push(message)}
    close(){}
  }
  const stop=watchDeliverySession('resume',(tick,ended)=>received.push([tick,ended]))
  t.after(()=>{stop();delete window.navigator.locks;globalThis.BroadcastChannel=original})
  const restore=()=>window.dispatchEvent(new window.PageTransitionEvent('pageshow',{persisted:true}))
  restore()
  document.dispatchEvent(new window.Event('visibilitychange'))
  assert.deepEqual(requests,['snapshot','snapshot','snapshot'])
  const emit=(platform,percent,attempt='shared')=>channel.onmessage({data:{attempt,platform,progress:{percent,label:'读取',body:'private'}}})
  emit('unknown',22)
  emit('csdn',-1)
  emit('juejin',101)
  emit('csdn',50,'')
  assert.equal(received.length,0)
  emit('csdn',32)
  emit('juejin',42)
  assert.equal(locks.size,2)
  assert.deepEqual(received[0][0].progress,{percent:32,label:'读取'})
  for(const release of locks.values())release()
  assert.deepEqual(received.slice(2).map(([tick,ended])=>[tick.platform,ended]),[['csdn',true],['juejin',true]])
  stop()
  restore()
  emit('csdn',60)
  assert.equal(requests.length,3)
  assert.equal(received.length,4)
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

test('history refresh reads only handed-off jobs, keeping existing receipts and article snapshots',async t=>{
  const messages=mockDeliveryWindow(t)
  const article={id:'a',title:'历史记录',body:'<p>原稿</p>',cover:'photo',targets:['juejin','csdn','infoq','wechat','tencent']}
  const task={id:'history',created:1,article,juejin:{state:'sending',attempt:'one'},csdn:{state:'created',url:'saved'},
    infoq:preparingDelivery(),wechat:{state:'error',message:'未登录'}}
  await saveTask(task)
  const [summary]=(await readHistoryPage(1)).rows
  assert.equal(summary.article.body,undefined)
  await syncDetachedDelivery({...summary,cancelledAt:2},'juejin')
  await Promise.all(article.targets.map(target=>syncDetachedDelivery(summary,target)))
  assert.deepEqual(messages,[{type:'deliveryStatus',taskId:task.id,platform:'juejin'}])
  const [after]=await readTasks(task.id)
  assert.equal(after.juejin.state,'created')
  assert.equal(after.juejin.coverPlacement,'native')
  assert.deepEqual(after.article,article)
  assert.deepEqual(after.csdn,task.csdn)
  assert.deepEqual(after.infoq,task.infoq)
})

test('a new handoff ignores an empty status and an earlier error, then accepts the current link without replaying',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'accept-race',created:1,article:{id:'a',title:'测试',body:'<p>原文</p>',targets:['juejin']}}
  await saveTask(task)
  const standard=window.chrome.runtime.sendMessage
  const delayed=[{unknown:true},{attempt:'other',result:{error:'请登录'}}]
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type!=='deliveryStatus'||!delayed.length)return standard(id,m,reply)
    messages.push(m)
    reply(delayed.shift())
  }
  await deliver(task,'juejin')
  assert.equal((await readTasks(task.id))[0].juejin.url,'https://juejin.cn/editor/drafts/22')
  assert.deepEqual(messages.map(m=>m.type),['deliveryStart','deliveryStatus','deliveryStatus','deliveryStatus'])
  assert.ok(messages.slice(1).every(m=>!m.html&&!m.images&&!m.markdown))
})

test('wrong article links and unrelated local IDs cannot confirm a draft or start a second send',async t=>{
  const messages=mockDeliveryWindow(t)
  const broken={
    tencent:{url:'https://cloud.tencent.com/developer/article/2'},
    '51cto':{url:'https://blog.51cto.com/blogger/publish?draftId=123'},
    csdn:{url:'https://editor.csdn.net/md/'},
    juejin:{url:'https://juejin.cn/login'},
    wechat:{mediaId:'not-a-wechat-article'},
    douyin:{mediaId:'douyin-foreign'},x:{mediaId:'x-foreign'},xiaohongshu:{mediaId:'local-foreign'}
  }
  const task={id:'links',created:1,article:{id:'draft',title:'地址核对',body:'<p>原稿</p>',targets:Object.keys(broken)}}
  for(const key of Object.keys(broken))task[key]={state:'sending',attempt:key}
  await saveTask(task)
  window.chrome.runtime.sendMessage=(id,m,reply)=>{messages.push(m);reply({result:broken[m.platform]})}
  for(const key of Object.keys(broken)){
    await assert.rejects(syncDetachedDelivery(task,key),/回执格式无效/)
  }
  assert.deepEqual((await readTasks(task.id))[0],task)
  const url='https://developer.cloud.tencent.com/article/write-new?draftId=real-119'
  for(const result of [{url,error:'保存失败'},{url,coverPlacement:'invalid'},{url,verificationWarning:42}]){
    broken.tencent=result
    await assert.rejects(syncDetachedDelivery(task,'tencent'),/回执格式无效/)
  }
  Object.assign(broken,{
    tencent:{url},wechat:{mediaId:'1234567890'},xiaohongshu:{mediaId:'local-links'},
    x:{mediaId:'x-links'},douyin:{mediaId:'douyin-links'}
  })
  for(const key of ['tencent','wechat','xiaohongshu','x','douyin'])await syncDetachedDelivery(task,key)
  const [saved]=await readTasks(task.id)
  assert.equal(saved.tencent.url,'https://cloud.tencent.com/developer/article/write-new?draftId=real-119')
  for(const key of ['wechat','xiaohongshu','x','douyin'])assert.equal(saved[key].mediaId,broken[key].mediaId)
  assert.ok(messages.every(m=>m.type==='deliveryStatus'||m.type==='wechatStatus'))
})

test('opening an old reading link only recovers its task receipt, persists the editor and never resends',async t=>{
  const messages=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const task={id:'old-link',created:1,article:{id:'a',title:'旧稿',body:'<p>正文</p>',targets:['tencent']},
    tencent:{state:'created',url:'https://cloud.tencent.com/developer/article/23',coverPlacement:'firstImage'}}
  await saveTask(task)
  let status={unknown:true}
  const url='https://cloud.tencent.com/developer/article/write-new?draftId=actual'
  window.chrome.runtime.sendMessage=(_,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['tencent'],deliveryJobs:true,quietDelivery:true})
    messages.push(m)
    if(m.type==='deliveryStatus')return reply(status)
    assert.equal(m.type,'openLinkedDraft')
    assert.equal(m.url,url)
    reply({opened:true})
  }
  await openSavedDraft(task,'tencent')
  const [unchanged]=await readTasks(task.id)
  assert.equal(unchanged.tencent.url,task.tencent.url)
  assert.match(unchanged.tencent.editorError,/核对平台草稿箱/)
  status={result:{url:url+'&from=archive'}}
  await openSavedDraft(unchanged,'tencent')
  const [fixed]=await readTasks(task.id)
  assert.deepEqual(fixed.tencent,{state:'created',url,coverPlacement:'firstImage'})
  await openSavedDraft(fixed,'tencent')
  assert.deepEqual(messages.map(m=>m.type),['deliveryStatus','deliveryStatus','openLinkedDraft','openLinkedDraft'])
  assert.ok(messages.every(m=>!m.html&&!m.title&&!m.markdown&&!m.images))
})

for(const platform of ['wechat','juejin'])test(platform+' open observes manual excerpt approval while the extension probe is pending',async t=>{
  const messages=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const editor=platform==='wechat'?{mediaId:'782'}:{url:'https://juejin.cn/editor/drafts/789'}
  const receipt={state:'created',...editor,excerptMismatch:true}
  const task={id:'review-probe-'+platform,created:5,[platform]:receipt,
    article:{id:'a',title:'摘要核对',excerpt:'不再覆盖',body:'<p>摘要核对正文</p>',targets:[platform]}}
  await saveTask(task)
  const probing=Promise.withResolvers()
  window.chrome.runtime.sendMessage=(_,message,reply)=>{
    if(message.type==='capabilities')return probing.resolve(reply)
    messages.push(message)
    reply({opened:true,excerptMatches:false})
  }
  const opening=openSavedDraft(task,platform)
  const reply=await probing.promise
  const checked={...receipt,excerptMismatch:false}
  assert.equal(await saveTaskResult({...task,[platform]:checked},platform,receipt),true)
  reply({platforms:[platform],quietDelivery:true,wechatEditor:true})
  await opening
  assert.deepEqual(messages,[platform==='wechat'?{type:'wechatOpenEditor',...editor,title:task.article.title}:
    {type:'openLinkedDraft',platform,...editor}])
  assert.deepEqual((await readTasks(task.id))[0][platform],checked)
})

for(const otherTabFixed of [false,true])test('opening a legacy link survives a concurrent '+(otherTabFixed?'link repair':'excerpt decision')+' during receipt lookup',async t=>{
  const calls=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const task={id:'review-repair',created:9,article:{id:'a',title:'旧稿',excerpt:'不应覆盖',body:'正文',targets:['tencent']},
    tencent:{state:'created',url:'https://cloud.tencent.com/developer/article/23',excerptMismatch:true,coverPlacement:'firstImage'}}
  await saveTask(task)
  const base='https://cloud.tencent.com/developer/article/write-new?draftId='
  const lookup=Promise.withResolvers()
  window.chrome.runtime.sendMessage=(_,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['tencent'],deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return lookup.resolve(reply)
    calls.push(m)
    reply({opened:true})
  }
  const opening=openSavedDraft(task,'tencent')
  const reply=await lookup.promise
  const checked={...task.tencent,excerptMismatch:false}
  if(otherTabFixed)checked.url=base+'newer'
  assert.equal(await saveTaskResult({...task,tencent:checked},'tencent',task.tencent),true)
  reply({result:{url:base+'old',excerptMismatch:true}})
  await opening
  const url=otherTabFixed?checked.url:base+'old'
  assert.deepEqual(calls,[{type:'openLinkedDraft',platform:'tencent',url}])
  assert.deepEqual((await readTasks(task.id))[0].tencent,{...checked,url})
})

test('repairing an old editor link never re-arms an acknowledged excerpt, even from a stale tab',async t=>{
  const calls=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const task={id:'review-old',created:9,article:{id:'a',title:'旧稿',excerpt:'不应覆盖',body:'正文',targets:['tencent']},
    tencent:{state:'created',url:'https://cloud.tencent.com/developer/article/23',excerptMismatch:true}}
  await saveTask(task)
  const url='https://cloud.tencent.com/developer/article/write-new?draftId=review'
  window.chrome.runtime.sendMessage=(_,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['tencent'],deliveryJobs:true,quietDelivery:true})
    calls.push(m)
    if(m.type==='deliveryStatus')return reply({result:{url,excerptMismatch:true}})
    assert.deepEqual(m,{type:'openLinkedDraft',platform:'tencent',url})
    reply({opened:true})
  }
  const checked={...task,tencent:{...task.tencent,excerptMismatch:false}}
  assert.equal(await saveTaskResult(checked,'tencent',task.tencent),true)
  await openSavedDraft(task,'tencent')
  const [fixed]=await readTasks(task.id)
  assert.deepEqual(fixed.tencent,{state:'created',url,excerptMismatch:false})
  await recoverDelivery(fixed,'tencent')
  const [recovered]=await readTasks(task.id)
  assert.deepEqual(recovered.tencent,fixed.tencent)
  await openSavedDraft({...fixed,tencent:{...fixed.tencent,excerptMismatch:true}},'tencent')
  assert.deepEqual(calls.map(m=>m.type),['deliveryStatus','openLinkedDraft','deliveryStatus','openLinkedDraft'])
})

test('linked editor readback flags only the right platform and clears only on definite agreement',async t=>{
  const calls=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const article={id:'a',title:'同一篇稿件',body:'独立正文',excerpt:'字'.repeat(100)+'附加说明',targets:['juejin','tencent']}
  const task={id:'read-linked',created:4,article,
    juejin:{state:'created',url:'https://juejin.cn/editor/drafts/23',coverPlacement:'native'},
    tencent:{state:'created',url:'https://cloud.tencent.com/developer/article/write-new?draftId=36',excerptMismatch:true}}
  await saveTask(task)
  const current=async()=>(await readTasks(task.id))[0]
  const answers=[false,undefined,'true',true,false]
  window.chrome.runtime.sendMessage=(_,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:article.targets,quietDelivery:true})
    calls.push(m)
    reply({opened:true,excerptMatches:answers.shift()})
  }
  for(let i=0;i<4;i++){
    await openSavedDraft(task,'juejin')
    const saved=await current()
    assert.deepEqual(saved.juejin,i===3?{...task.juejin,integrity:{version:1,platform:'juejin',excerpt:'match'}}:{...task.juejin,excerptMismatch:true})
    assert.deepEqual(saved.tencent,task.tencent)
    assert.deepEqual(saved.article,article)
  }
  const reviewed={...task,tencent:{...task.tencent,excerptMismatch:false}}
  assert.equal(await saveTaskResult(reviewed,'tencent',task.tencent),true)
  await openSavedDraft(task,'tencent')
  assert.deepEqual((await current()).tencent,reviewed.tencent)
  assert.equal(calls.length,5)
  assert.ok(calls.every(m=>m.type==='openLinkedDraft'&&!m.markdown&&!m.html&&!m.images))
  assert.ok(calls.slice(0,4).every(m=>m.excerpt==='字'.repeat(100)))
  assert.equal(calls[4].excerpt,undefined)
})

test('a cached receipt cannot reinstate an excerpt warning cleared by opening that exact draft',async t=>{
  mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const article={id:'a',title:'重新核对',body:'正文',excerpt:'已修改为一致',targets:['juejin','wechat']}
  const receipts={wechat:{mediaId:'785'},juejin:{url:'https://juejin.cn/editor/drafts/134'}}
  const task={id:'stale-intro',created:8,article}
  for(const id of article.targets)task[id]={state:'created',...receipts[id],excerptMismatch:true}
  await saveTask(task)
  window.chrome.runtime.sendMessage=(_,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:article.targets,quietDelivery:true,deliveryJobs:true,wechatEditor:true,wechatJobs:true})
    if(['wechatOpenEditor','openLinkedDraft'].includes(m.type))return reply({opened:true,excerptMatches:true})
    assert.ok(['wechatStatus','deliveryStatus'].includes(m.type))
    reply({result:{...receipts[m.type==='wechatStatus'?'wechat':'juejin'],excerptMismatch:true}})
  }
  const current=async()=>(await readTasks(task.id))[0]
  for(const id of article.targets){
    await openSavedDraft(await current(),id)
    const checked=await current()
    assert.deepEqual(checked[id],{state:'created',...receipts[id],integrity:{version:1,platform:id,excerpt:'match'}})
    await recoverDelivery(checked,id)
    assert.deepEqual((await current())[id],checked[id])
  }
})

test('a missing open acknowledgement releases the button and a late callback never opens a second tab',async t=>{
  const calls=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const task={id:'open-timeout',created:1,article:{id:'a',title:'打开草稿',body:'正文',targets:['juejin']},
    juejin:{state:'created',url:'https://juejin.cn/editor/drafts/32'}}
  await saveTask(task)
  const started=Promise.withResolvers()
  t.mock.timers.enable({apis:['setTimeout']})
  window.chrome.runtime.sendMessage=(_,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['juejin'],quietDelivery:true})
    calls.push(m)
    started.resolve(reply)
  }
  const open=openSavedDraft(task,'juejin')
  const reply=await started.promise
  t.mock.timers.tick(120000)
  await open
  reply({opened:true})
  const [after]=await readTasks(task.id)
  assert.equal(after.juejin.url,task.juejin.url)
  assert.match(after.juejin.editorError,/标签页/)
  assert.deepEqual(calls.map(m=>m.type),['openLinkedDraft'])
})

test('a missing 51CTO wait receipt still accepts late confirmation and rejects contradictory replies',async t=>{
  const calls=mockDeliveryWindow(t)
  const {syncWaitingCto}=await import('../../studio/src/sendDraft.ts')
  const task={id:'waiting',created:1,article:{id:'a',title:'测试',body:'<p>原文</p>',targets:['51cto']},
    '51cto':{state:'waitingEditor',message:'等待'}}
  await saveTask(task)
  const url='https://blog.51cto.com/blogger/publish?did=123'
  const replies=[{unknown:true},{unknown:true,result:{url}},{result:{url},progress:{percent:12,label:'准备'}},{result:{url}}]
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m);reply(replies.shift())}
  await syncWaitingCto(task)
  const [pending]=await readTasks(task.id)
  assert.ok(awaitingReceipt(pending['51cto']))
  assert.ok(awaitingReceipt({state:'error',message:'未收到草稿回执，请核对平台草稿箱'}))
  const read=detachedReceiptReader(pending,'51cto')
  await assert.rejects(read(),/回执格式无效/)
  await assert.rejects(read(),/回执格式无效/)
  assert.deepEqual((await readTasks(task.id))[0],pending)
  await read()
  assert.equal((await readTasks(task.id))[0]['51cto'].url,url)
  assert.ok(calls.every(m=>m.type==='deliveryStatus'))
})

test('manual WeChat recovery keeps summary evidence, uses the snapshot on open, and respects subsequent review',async t=>{
  const messages=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const article={id:'wx',title:'测试',body:'<p>原文</p>',excerpt:'  '+ '表'.repeat(119)+'🌿多余部分',cover:local,targets:['wechat']}
  const task={id:'wechat-intro',created:1,article,wechat:{state:'sending',attempt:'wx'}}
  await saveTask(task)
  const standard=window.chrome.runtime.sendMessage
  let match
  const mediaId='1234567890123456789'
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return standard(id,m,reply)
    messages.push(m)
    if(m.type==='wechatStatus')return reply({attempt:'wx',result:{mediaId,excerptMismatch:true}})
    assert.equal(m.type,'wechatOpenEditor')
    reply({opened:true,excerptMatches:match})
  }
  const current=async()=>(await readTasks(task.id))[0]
  await recoverDelivery(task,'wechat')
  const initial=await current()
  const saved={state:'created',mediaId,coverPlacement:'native'}
  assert.deepEqual(initial.wechat,{...saved,excerptMismatch:true})
  assert.equal(messages[0].excerpt,undefined)
  await openSavedDraft(initial,'wechat')
  assert.deepEqual((await current()).wechat,initial.wechat)
  assert.equal(messages[1].excerpt,'表'.repeat(119)+'🌿')
  match=true
  await openSavedDraft(initial,'wechat')
  assert.deepEqual((await current()).wechat,{...saved,integrity:{version:1,platform:'wechat',excerpt:'match'}})
  match=false
  await openSavedDraft(await current(),'wechat')
  assert.deepEqual((await current()).wechat,initial.wechat)
  const reviewed={...saved,excerptMismatch:false}
  assert.equal(await saveTaskResult({...initial,wechat:reviewed},'wechat',initial.wechat),true)
  await openSavedDraft(initial,'wechat')
  assert.equal(messages.at(-1).excerpt,undefined)
  assert.deepEqual((await current()).wechat,reviewed)
  assert.deepEqual((await current()).article,article)
  assert.equal(messages.length,5)
  assert.ok(messages.every(m=>!m.html&&!m.markdown&&!m.images))
})

test('a delayed WeChat editor check cannot undo a manual review or replace the pinned media ID',async t=>{
  const messages=mockDeliveryWindow(t)
  const {openSavedDraft}=await import('../../studio/src/sendDraft.ts')
  const task={id:'wechat-open-review',created:1,article:{id:'a',title:'原文',body:'正文',excerpt:'原摘要',targets:['wechat']},
    wechat:{state:'created',mediaId:'121',excerptMismatch:true}}
  await saveTask(task)
  const opening=Promise.withResolvers()
  const standard=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return standard(id,m,reply)
    messages.push(m.type)
    if(m.type==='wechatOpenEditor')opening.resolve(reply)
    if(m.type==='wechatStatus')reply({result:{mediaId:'122'}})
  }
  const pending=openSavedDraft(task,'wechat')
  const respond=await opening.promise
  const checked={...task,wechat:{...task.wechat,excerptMismatch:false}}
  assert.equal(await saveTaskResult(checked,'wechat',task.wechat),true)
  respond({opened:true,excerptMatches:true})
  await pending
  await assert.rejects(recoverDelivery(checked,'wechat'),/公众号草稿编号已变化/)
  assert.deepEqual((await readTasks(task.id))[0].wechat,checked.wechat)
  assert.deepEqual(messages,['wechatOpenEditor','wechatStatus'])
})

test('a lost receipt stays read-only until the extension returns the saved draft, even after reopening history',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'late',created:1,article:{id:'a',title:'测试',body:'<p>原文</p>',targets:['wechat']}}
  await saveTask(task)
  await deliver(task,'wechat')
  const [summary]=(await readHistoryPage(1)).rows
  assert.equal(summary.wechat.reason,'receipt')
  assert.equal(awaitingReceipt(summary.wechat),true)
  const [stored]=await readTasks(task.id)
  await assert.rejects(deliver(stored,'wechat'),/核对草稿箱/)
  await syncDetachedDelivery(summary,'wechat')
  assert.deepEqual((await readTasks(task.id))[0],stored)
  const replies=[{progress:{percent:94,label:'正在核对'}},{result:{mediaId:'102'}}]
  window.chrome.runtime.sendMessage=(id,m,reply)=>{messages.push(m);reply(replies.shift())}
  assert.equal((await syncDetachedDelivery(summary,'wechat')).percent,94)
  await syncDetachedDelivery(summary,'wechat')
  assert.equal((await readTasks(task.id))[0].wechat.mediaId,'102')
  assert.equal(messages.filter(m=>m.type==='wechatStart').length,1)
  assert.ok(messages.slice(1).every(m=>m.type==='wechatStatus'&&!m.html&&!m.images))
})

test('interrupted legacy jobs accept a late receipt but cannot overwrite a newer retry in another window',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'later',created:1,article:{id:'a',title:'文章',body:'<p>图文</p>',targets:['juejin','csdn','infoq']},
    juejin:{state:'error',message:'分发回执暂时不可用，请恢复扩展连接后核对结果'},
    csdn:{state:'error',message:'正文第 2 张图片读取失败，请检查原图后重试'},
    infoq:{state:'error',message:'未确认保存，请核对草稿箱'}}
  await saveTask(task)
  const next=preparingDelivery({confirmedNoDraft:true})
  await saveTaskResult({...task,juejin:next},'juejin',task.juejin)
  for(const platform of task.article.targets)await syncDetachedDelivery(task,platform)
  assert.deepEqual(calls.map(m=>m.platform),['juejin'])
  const [after]=await readTasks(task.id)
  assert.deepEqual(after.juejin,next)
  assert.deepEqual(after.infoq,task.infoq)
  assert.deepEqual(after.csdn,task.csdn)
})

test('a confirmed retry adopts a draft that finished just before the click and refuses a still-active upload',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'before-click',created:1,article:{id:'a',title:'文章',body:'正文',targets:['juejin']},
    juejin:{state:'error',reason:'receipt',message:'保存待确认'}}
  await saveTask(task)
  const replies=[{progress:{percent:83,label:'保存中'}},{result:{url:'https://juejin.cn/editor/drafts/555'}}]
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m);reply(replies.shift())}
  await assert.rejects(deliver({...task},'juejin',{confirmedNoDraft:true}),/仍在处理/)
  assert.deepEqual((await readTasks(task.id))[0].juejin,task.juejin)
  await deliver({...task},'juejin',{confirmedNoDraft:true})
  assert.equal((await readTasks(task.id))[0].juejin.url,'https://juejin.cn/editor/drafts/555')
  assert.deepEqual(calls.map(m=>m.type),['deliveryStatus','deliveryStatus'])
})

test('a resumed confirmed retry adopts a late receipt before reading images or starting another job',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'retry-reload',created:1,article:{id:'a',title:'草稿',body:'正文',targets:['juejin']},
    juejin:preparingDelivery({confirmedNoDraft:true})}
  await saveTask(task)
  const [reloaded]=await readTasks(task.id)
  await deliver(reloaded,'juejin')
  assert.deepEqual(calls.map(m=>m.type),['deliveryStatus'])
  assert.equal((await readTasks(task.id))[0].juejin.url,'https://juejin.cn/editor/drafts/22')
})

for(const source of ['sender','observer'])test('a late '+source+' link wins during retry preparation but cannot overwrite a new handoff',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'retry-preparing-'+source,created:1,article:{id:'a',title:'草稿',body:'<p>原文</p>',targets:['juejin']},
    juejin:{state:'error',reason:'receipt',receiptAttempt:'original',message:'保存待确认'}}
  await saveTask(task)
  const expected=source==='sender'?{state:'sending',attempt:'original'}:task.juejin
  const link={state:'created',url:'https://juejin.cn/editor/drafts/79'}
  const send=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(!calls.length&&m.type==='deliveryStatus'){calls.push(m);return reply({unknown:true})}
    send(id,m,reply)
  }
  let accepted,wrong,failed
  await deliver({...task},'juejin',{confirmedNoDraft:true},undefined,async()=>{
    wrong=await saveTaskResult({...task,juejin:link},'juejin',{state:'sending',attempt:'other'})
    failed=await saveTaskResult({...task,juejin:{state:'error',message:'迟到的错误'}},'juejin',expected)
    accepted=await saveTaskResult({...task,juejin:link},'juejin',expected)
    return task.article.body
  })
  assert.deepEqual([wrong,failed,accepted],[false,false,true])
  assert.deepEqual(calls.map(m=>m.type),['deliveryStatus'])
  assert.deepEqual((await readTasks(task.id))[0].juejin,link)
  const second={...task,id:task.id+'-later',juejin:preparingDelivery({confirmedNoDraft:true},task.juejin)}
  await saveTask(second)
  const handed={state:'sending',attempt:second.juejin.attempt}
  assert.equal(await saveTaskResult({...second,juejin:handed},'juejin',second.juejin),true)
  assert.equal(await saveTaskResult({...second,juejin:link},'juejin',expected),false)
  assert.deepEqual((await readTasks(second.id))[0].juejin,handed)
})

test('a resumed confirmed retry keeps the original attempt when the worker is still waiting',async t=>{
  const calls=mockDeliveryWindow(t)
  const prior={state:'error',reason:'receipt',receiptAttempt:'first',message:'保存待确认'}
  const task={id:'retry-wait',created:1,article:{id:'a',title:'草稿',body:'正文',targets:['51cto']},
    '51cto':preparingDelivery({confirmedNoDraft:true},prior)}
  await saveTask(task)
  const replies=[{attempt:'stale',result:{error:'旧错误'}},{attempt:'first',progress:{percent:60,label:'保存中'}},
    {attempt:'first',result:{waitForEditor:true,error:'等待编辑器',lookupOnly:true}}]
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m);reply(replies.shift())}
  await assert.rejects(deliver({...task},'51cto'),/未收到任务回执/)
  await assert.rejects(deliver({...task},'51cto'),/仍在处理/)
  assert.deepEqual((await readTasks(task.id))[0]['51cto'],task['51cto'])
  await deliver({...task},'51cto')
  assert.deepEqual((await readTasks(task.id))[0]['51cto'],{state:'waitingEditor',attempt:'first',message:'等待编辑器',lookupOnly:true})
  assert.deepEqual(calls.map(m=>m.type),Array(3).fill('deliveryStatus'))
})

test('a confirmed retry that fails during preparation checks again after reconnect',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'retry-reconnect',created:1,article:{id:'a',title:'草稿',body:'正文',targets:['juejin']},
    juejin:{state:'error',reason:'receipt',receiptAttempt:'first',message:'保存待确认'}}
  await saveTask(task)
  const standard=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(!calls.length&&m.type==='deliveryStatus'){calls.push(m);return reply({unknown:true})}
    standard(id,m,reply)
  }
  await deliver({...task},'juejin',{confirmedNoDraft:true},undefined,async()=>{throw Error('准备正文失败')})
  const [failed]=await readTasks(task.id)
  assert.equal(failed.juejin.message,'准备正文失败')
  await deliver(failed,'juejin')
  assert.deepEqual(calls.map(m=>m.type),['deliveryStatus','deliveryStatus'])
  assert.equal((await readTasks(task.id))[0].juejin.url,'https://juejin.cn/editor/drafts/22')
})

test('51CTO inherits the waiting attempt and rejects a stale stop or status across windows',async t=>{
  const calls=mockDeliveryWindow(t)
  const {syncWaitingCto,stopWaitingCto}=await import('../../studio/src/sendDraft.ts')
  const task={id:'waiting-attempt',created:1,article:{id:'a',title:'测试',body:'<p>原文</p>',targets:['51cto']},
    '51cto':{state:'waitingEditor',message:'等待'}}
  await saveTask(task)
  let status={attempt:'first',result:{waitForEditor:true,lookupOnly:true,error:'等待'}}
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    calls.push(m)
    if(m.type==='ctoCancelWait')return reply({cancelled:true})
    reply(status)
  }
  await syncWaitingCto(task)
  const [current]=await readTasks(task.id)
  assert.equal(current['51cto'].attempt,'first')
  assert.equal(current['51cto'].lookupOnly,true)
  status={attempt:'older',result:{error:'过期结果'}}
  await assert.rejects(syncWaitingCto(current),/未收到任务回执/)
  status={attempt:'first',result:{waitForEditor:true,lookupOnly:'false'}}
  await assert.rejects(syncWaitingCto(current),/回执格式无效/)
  const later={...current,'51cto':{...current['51cto'],attempt:'second'}}
  assert.equal(await saveTaskResult(later,'51cto',current['51cto']),true)
  status={attempt:'first',result:{error:'已停止'}}
  await stopWaitingCto(current)
  assert.equal(calls.at(-2).attempt,'first')
  assert.equal(calls.at(-2).lookupOnly,true)
  assert.deepEqual((await readTasks(task.id))[0],later)
  assert.ok(calls.every(m=>m.type==='deliveryStatus'||m.type==='ctoCancelWait'))
})

test('after an explicit empty-draft confirmation only one retry starts when the original receipt remains unknown',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'retry-missing',created:1,article:{id:'a',title:'文章',body:'正文',targets:['csdn']},
    csdn:{state:'error',reason:'receipt',message:'保存待确认'}}
  await saveTask(task)
  const standard=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(!calls.length&&m.type==='deliveryStatus'){calls.push(m);return reply({unknown:true})}
    standard(id,m,reply)
  }
  await deliver({...task},'csdn',{confirmedNoDraft:true})
  assert.deepEqual(calls.map(m=>m.type),['deliveryStatus','deliveryStart','deliveryStatus'])
  assert.equal(calls[1].confirmedNoDraft,true)
  assert.equal((await readTasks(task.id))[0].csdn.state,'created')
})

test('stalled progress is not reactivated by the same tick and an explicit rejection ends passive checks',async t=>{
  const calls=mockDeliveryWindow(t)
  const stalled={percent:90,label:'保存'}
  const task={id:'stalled',created:1,article:{id:'a',title:'文章',body:'正文',targets:['juejin']},
    juejin:{state:'error',reason:'receipt',message:'保存待确认',stalled}}
  await saveTask(task)
  const replies=[{progress:stalled},{progress:{percent:103,label:'异常'}},{progress:{percent:94,label:'核对'}},{result:{error:'请登录掘金'}}]
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m);reply(replies.shift())}
  const check=()=>syncDetachedDelivery(task,'juejin')
  assert.equal(await check(),undefined)
  await assert.rejects(check(),/回执格式无效/)
  assert.equal((await check()).percent,94)
  await check()
  const [updated]=await readTasks(task.id)
  assert.equal(updated.juejin.message,'请登录掘金')
  assert.equal(awaitingReceipt(updated.juejin),false)
  await syncDetachedDelivery(updated,'juejin')
  assert.equal(calls.length,4)
  assert.ok(calls.every(m=>m.type==='deliveryStatus'))
})

test('a stale retry cannot submit again after another window receives the same failure text',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'failed',created:1,article:{id:'a',title:'稿件',targets:['csdn'],body:'<p>内容</p>'},csdn:{state:'error',message:'上传失败'}}
  await saveTask(task)
  const old=(await readTasks(task.id))[0]
  await saveTaskResult({...old},'csdn',old.csdn)
  const [newer]=await readTasks(task.id)
  assert.ok(newer.csdn.failureId)
  await deliver(old,'csdn',{confirmedNoDraft:true})
  assert.deepEqual(messages,[])
  assert.deepEqual((await readTasks(task.id))[0].csdn,newer.csdn)
  await deliver(newer,'csdn')
  assert.equal(messages.filter(m=>m.type==='deliveryStart').length,1)
})

test('an old NetEase browser error can be verified in batch without a Word import or image uploads',async t=>{
  const messages=mockDeliveryWindow(t)
  const error='Frame with ID 0 is showing error page'
  const url='https://mp.163.com/subscribe_v4/index.html#/article-publish?docId=LG53241'
  const task={id:'legacy-netease',created:1,article:{id:'a',title:'模拟稿件',targets:['netease','sohu'],
    body:'<p>开头</p><img src="'+local+'"><p>末段</p>'},
    netease:{state:'error',message:error},sohu:{state:'error',message:error,notSubmitted:true}}
  await saveTask(task)
  assert.deepEqual(checkableTargets(task),['netease'])
  await assert.rejects(deliver({...task},'netease'),/尚未确认保存/)
  let started=false
  window.chrome.runtime.sendMessage=(id,msg,reply)=>{
    if(msg.type==='capabilities')return reply({platforms:task.article.targets,deliveryJobs:true,quietDelivery:true})
    messages.push(msg)
    if(msg.type==='deliveryStart'){started=true;return reply({accepted:true})}
    reply({result:started?{url}:{error}})
  }
  await verifyPending(task,(_,verify)=>verify())
  const jobs=messages.filter(m=>m.type==='deliveryStart')
  assert.equal(jobs.length,1)
  const [job]=jobs
  assert.equal(job.platform,'netease')
  assert.ok(job.verifyOnly&&!job.confirmedNoDraft&&!job.repair)
  assert.equal(job.word,undefined)
  assert.deepEqual(job.images,[])
  assert.match(job.html,/开头.*<img.*末段/s)
  assert.ok(!job.html.includes(local))
  const [stored]=await readTasks(task.id)
  assert.equal(stored.netease.url,url)
  assert.deepEqual(stored.sohu,task.sohu)
  assert.deepEqual(checkableTargets(stored),[])
})

test('batch verification checks only uncertain destinations, without retrying writes or repairs',async t=>{
  const messages=mockDeliveryWindow(t)
  const error={state:'error',message:'请核对草稿箱'}
  const article={id:'d',title:'批量核对',body:'<p>正文</p>',targets:['juejin','csdn','wechat','infoq','x','douyin','51cto','tencent','baijiahao','infoq']}
  const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=1234567890123456789'
  const task={id:'receipt-batch',created:2,article:{...article,cover:local},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=11'},juejin:error,infoq:error,
    wechat:{state:'error',message:'请登录微信公众号'},x:{...error,resume:{mode:'repair'}},douyin:{...error,notSubmitted:true},
    '51cto':{state:'waitingEditor'},tencent:preparingDelivery(),baijiahao:{state:'created',url,verificationWarning:'正文待核对'}}
  assert.deepEqual(checkableTargets(task),['juejin','infoq','baijiahao'])
  assert.deepEqual(checkableTargets({...task,cancelledAt:4}),[])
  assert.equal(allDraftsReady({...task,article:{...article,targets:['baijiahao']}}),false)
  await saveTask(task)
  const started=new Set()
  window.chrome.runtime.sendMessage=(id,msg,reply)=>{
    if(msg.type==='capabilities')return reply({platforms:article.targets,deliveryJobs:true,quietDelivery:true,infoqReadback:true})
    messages.push(msg)
    if(msg.type==='deliveryStart'){started.add(msg.platform);return reply({accepted:true})}
    if(!started.has(msg.platform))return reply({result:task[msg.platform]===task.baijiahao?{url,verificationWarning:'正文待核对'}:{error:'请核对草稿箱'}})
    if(msg.platform==='juejin')return reply({result:{error:'未收到草稿编号，请核对草稿箱'}})
    reply({result:msg.platform==='infoq'?{url:'https://xie.infoq.cn/draft/33'}:{url,coverPlacement:'native'}})
  }
  await verifyPending(task,(_,verify)=>verify())
  const jobs=messages.filter(m=>m.type==='deliveryStart')
  assert.deepEqual(jobs.map(m=>m.platform).sort(),['baijiahao','infoq','juejin'])
  assert.ok(jobs.every(m=>m.verifyOnly&&!m.repair&&!m.confirmedNoDraft&&!m.openOnly&&m.images.every(img=>!img.source)))
  const [updated]=await readTasks(task.id)
  assert.equal(updated.baijiahao.coverPlacement,undefined)
  assert.equal(updated.baijiahao.verificationWarning,undefined)
  assert.equal(updated.infoq.state,'created')
  assert.deepEqual(checkableTargets(updated),['juejin'])
  for(const id of ['csdn','wechat','x','douyin','51cto','tencent'])assert.deepEqual(updated[id],task[id])
})

for(const platform of ['infoq','xiaohongshu'])test(platform+' verification keeps missing image positions without fetching expired local files',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'verify-missing',created:1,article:{id:'a',title:'测试',targets:[platform],body:'<p>段落</p><img src="'+local+'"><p>末段</p><img src="'+local+'">'}}
  await saveTask(task)
  await deliver({...task},platform,{mode:'verify'},()=>assert.fail('read expired original'))
  assert.equal((await readTasks(task.id))[0][platform].state,'created')
  const job=messages.find(m=>m.type==='deliveryStart')
  assert.equal(job?.verifyOnly,true)
  assert.equal(job.images.length,1)
  assert.equal(job.images[0].source,'')
  assert.equal(job.html.split(job.images[0].marker).length,3)
})

test('Juejin checks stay pinned across a lost reply, reload and a stale retry without reading the image',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'verify-offline',created:1,article:{id:'a',title:'原稿',targets:['juejin'],body:'<p>正文</p><img src="'+local+'">'},
    juejin:{state:'error',reason:'draftId',message:'请核对草稿箱'}}
  await saveTask(task)
  const runtime=window.chrome.runtime,send=runtime.sendMessage
  const started=Promise.withResolvers()
  let reads=0
  const missing=async()=>{reads++;throw Error('missing')}
  runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='deliveryStart'){messages.push(m);started.resolve(reply);return}
    send(id,m,reply)
  }
  const checking=deliver({...task},'juejin',{confirmedNoDraft:true},missing)
  const finish=await started.promise
  const [snapshot]=await readTasks(task.id)
  assert.equal(snapshot.juejin.requireDraftId,true)
  assert.equal(snapshot.juejin.preparing,undefined)
  runtime.sendMessage=(id,m,reply)=>reply({unknown:true})
  let now=0
  t.mock.method(Date,'now',()=>now)
  const poll=detachedReceiptReader(snapshot,'juejin')
  for(now of [0,5100])await assert.rejects(poll(),/未收到任务回执/)
  now=11000
  await poll()
  const [pending]=await readTasks(task.id)
  assert.equal(awaitingReceipt(pending.juejin),true)
  assert.equal(pending.juejin.requireDraftId,true)
  assert.deepEqual(unsentTargets(pending),[])
  runtime.sendMessage=send
  await deliver({...pending},'juejin',{confirmedNoDraft:true},missing)
  finish({accepted:true})
  await checking
  assert.equal(reads,0)
  const attempts=messages.filter(m=>m.type==='deliveryStart')
  assert.equal(attempts.length,2)
  for(const m of attempts){
    assert.equal(m.verifyOnly,true)
    assert.equal(m.requireDraftId,true)
    assert.equal(m.confirmedNoDraft,false)
    assert.equal(m.images[0].source,'')
  }
  assert.equal((await readTasks(task.id))[0].juejin.url,'https://juejin.cn/editor/drafts/22')
})

test('InfoQ heading repair skips expired originals only with worker support, never for an empty body',async t=>{
  const messages=mockDeliveryWindow(t)
  const send=window.chrome.runtime.sendMessage
  let supported=true
  window.chrome.runtime.sendMessage=(id,m,reply)=>send(id,m,value=>reply(m.type==='capabilities'?
    {...value,infoqHeadingOnly:supported}:value))
  for(const scenario of ['headings','empty','older']){
    supported=scenario!=='older'
    const message=scenario==='empty'?'InfoQ 原稿仅有标题，正文为空，请核对草稿箱':'重开草稿后标题数量不符（1/2），请核对草稿箱'
    const task={id:'infoq-structure-'+scenario,created:1,article:{id:'a',title:'旧稿',targets:['infoq'],
      body:'<h2>示例</h2><h6>图片</h6><img src="'+local+'">'},infoq:{state:'error',message}}
    await saveTask(task)
    let reads=0
    await deliver({...task},'infoq',{mode:'repair'},async()=>{
      reads++
      if(scenario==='headings')throw Error('原图已过期')
      return 'data:image/png;base64,QQ=='
    })
    assert.equal(reads,scenario==='headings'?0:1)
    const job=messages.find(m=>m.type==='deliveryStart'&&m.taskId===task.id)
    assert.equal(job.headingsOnly,scenario==='headings'?true:undefined)
    assert.equal(job.images[0].source,scenario==='headings'?'':'data:image/png;base64,QQ==')
    assert.equal(job.repair,true)
    assert.equal(job.verifyOnly,false)
    assert.match(job.html,/<img /)
  }
})

test('InfoQ missing-image repair reads only missing sources while keeping every position, including duplicates',async t=>{
  const messages=mockDeliveryWindow(t)
  const send=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>send(id,m,value=>reply(m.type==='capabilities'?
    {...value,infoqImageRepair:true,infoqPartialImages:true}:value))
  const sources=[local,local+'b',local,...Array.from({length:9},(_,i)=>local+i)]
  sources[8]=local
  const task={id:'infoq-partial',created:1,article:{id:'a',title:'配图',targets:['infoq'],
    body:sources.map((src,i)=>'<p>段落'+i+'</p><img src="'+src+'">').join('')},
    infoq:{state:'error',message:'重开草稿后已确认尾部配图（9/12），请核对草稿箱'}}
  await saveTask(task)
  const reads=[]
  await deliver({...task},'infoq',{mode:'repair',imagesOnly:true},async src=>{
    reads.push(src)
    if(!sources.slice(0,3).includes(src))throw Error('原图已过期')
    return 'data:image/png;base64,QQ=='
  })
  assert.deepEqual(reads.sort(),[local,local+'b'])
  const job=messages.find(m=>m.type==='deliveryStart')
  assert.equal(job.images.length,2)
  assert.equal(job.expectedSuffix,9)
  assert.equal(job.html.match(/<img\b/g).length,12)
  assert.equal((await readTasks(task.id))[0].infoq.state,'created')
})

test('InfoQ image repair waits for a capable extension and preserves its scope across recovery',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'infoq-images-only',created:1,article:{id:'a',title:'测试',targets:['infoq'],body:'<p>测试</p>'}}
  await saveTask(task)
  await deliver(task,'infoq',{mode:'repair',imagesOnly:true})
  const [stored]=await readTasks(task.id)
  assert.deepEqual(stored.infoq.resume,{mode:'repair',imagesOnly:true})
  assert.match(stored.infoq.message,/补齐 InfoQ 配图需要重新加载最新版 LinkGo 扩展/)
  assert.equal(messages.length,0)
  const send=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>send(id,m,value=>reply(m.type==='capabilities'?{...value,infoqImageRepair:true}:value))
  await deliver(stored,'infoq')
  const [start]=messages
  assert.equal(start.type,'deliveryStart')
  assert.equal(start.repair,true)
  assert.equal(start.imagesOnly,true)
  assert.equal(start.verifyOnly,false)
})

test('failed preparation retains the original verify or repair action after reconnecting',async t=>{
  const messages=mockDeliveryWindow(t)
  const runtime=window.chrome
  delete window.chrome
  const task={id:'offline',created:1,article:{id:'a',title:'测试',targets:['juejin','infoq'],body:'<p>原稿</p>'}}
  await saveTask(task)
  await deliver({...task},'juejin',{mode:'verify'})
  await deliver({...task},'infoq',{mode:'repair'})
  const [stored]=await readTasks(task.id)
  assert.equal(stored.juejin.resume.mode,'verify')
  assert.equal(stored.infoq.resume.mode,'repair')
  window.chrome=runtime
  await deliver(stored,'juejin',{mode:'send'})
  await deliver(stored,'infoq')
  assert.deepEqual(messages.filter(m=>m.type==='deliveryStart').map(m=>[m.verifyOnly,m.repair]),[[true,false],[false,true]])
})

test('resumed deliveries stop before handoff for missing paste assets but still allow read-only checks and code samples',async t=>{
  const messages=mockDeliveryWindow(t)
  const code='<pre><code>〔图片未导入〕</code></pre>'
  const article={id:'a',title:'检查图片',targets:['juejin','csdn'],body:code+'<p>〔图片未导入〕和〔Notion 图片未导入：示例〕及〔图片未导入：图表〕</p>'}
  const {task}=await reserveDelivery(article,article.targets)
  await sendUnsent(task)
  assert.deepEqual(messages,[])
  const [blocked]=await readTasks(task.id)
  for(const platform of article.targets){
    assert.equal(blocked[platform].state,'error')
    assert.match(blocked[platform].message,/3 处图片缺失/)
  }
  await deliver(blocked,'juejin',{mode:'verify'})
  const {task:example}=await reserveDelivery({...article,id:'b',body:code,targets:['csdn']},['csdn'])
  await deliver(example,'csdn')
  const sent=messages.filter(message=>message.type==='deliveryStart')
  assert.deepEqual(sent.map(m=>[m.platform,m.verifyOnly]),[['juejin',true],['csdn',false]])
  assert.match(sent[1].html,/<code>〔图片未导入〕<\/code>/)
})

test('worker progress overrides an ambiguous start error and prevents replay after the status disappears',async t=>{
  const calls=mockDeliveryWindow(t)
  const runtime=window.chrome.runtime
  const send=runtime.sendMessage
  const progress={percent:82,label:'正在提交'}
  let reads=0
  runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='deliveryStart'){calls.push(m);return reply({error:'连接意外断开'})}
    if(m.type==='deliveryStatus'&&++reads<=4){calls.push(m);return reply(reads===1?{progress}:{unknown:true})}
    send(id,m,reply)
  }
  const article={id:'late',title:'校验',body:'<p>正文</p>',targets:['csdn']}
  const {task}=await reserveDelivery(article,article.targets)
  await deliver(task,'csdn')
  const [pending]=await readTasks(task.id)
  assert.equal(pending.csdn.reason,'receipt')
  assert.deepEqual(pending.csdn.stalled,progress)
  const {retryableTargets}=await import('../../studio/src/sendDraft.ts')
  assert.deepEqual(retryableTargets(pending),[])
  await assert.rejects(deliver({...pending},'csdn'),/核对/)
  await syncDetachedDelivery(pending,'csdn')
  assert.equal((await readTasks(task.id))[0].csdn.state,'created')
  assert.equal(calls.filter(m=>m.type==='deliveryStart').length,1)
})

test('a missing start acknowledgement recovers the receipt without a duplicate send',async t=>{
  const messages=mockDeliveryWindow(t)
  const runtime=window.chrome.runtime
  const send=runtime.sendMessage
  const started=Promise.withResolvers()
  runtime.sendMessage=(id,message,reply)=>{
    if(message.type==='deliveryStart'){messages.push(message);started.resolve();return}
    return send(id,message,reply)
  }
  const article={id:'a',title:'文章',targets:['csdn'],body:'<p>原文</p>'}
  const {task}=await reserveDelivery(article,article.targets)
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=deliver(task,'csdn')
  await started.promise
  t.mock.timers.tick(10000)
  await pending
  assert.deepEqual(messages.map(m=>m.type),['deliveryStart','deliveryStatus'])
  assert.equal((await readTasks(task.id))[0].csdn.state,'created')
})

test('bulk resume leaves the original receipts intact when the snapshot is missing files',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'batch-missing',created:2,article:{id:'a',title:'测试',body:'<p>原稿</p>',cover:local,targets:['juejin','csdn','infoq']},
    juejin:preparingDelivery(),csdn:preparingDelivery(),infoq:{state:'created',url:'https://xie.infoq.cn/draft/33'}}
  await saveTask(task)
  const before=await readTasks(task.id)
  const check=createTaskPictureCheck(task.article,async sources=>sources)
  const ready=check(controller.signal)
  const requested=[]
  await sendUnsent(task,async(platform,send)=>{
    requested.push(platform)
    if(!(await ready).failed.length)await send()
  })
  assert.deepEqual(requested,['juejin','csdn'])
  assert.deepEqual(messages,[])
  assert.deepEqual(await readTasks(task.id),before)
})

test('only proven pre-handoff failures can join a batch after an extension disconnect',async t=>{
  const calls=mockDeliveryWindow(t)
  const runtime=window.chrome
  delete window.chrome
  const article={id:'a',title:'离线恢复',body:'<p>原稿</p>',targets:['csdn','juejin','infoq','wechat']}
  const {task}=await reserveDelivery(article,article.targets)
  await sendUnsent(task)
  const [offline]=await readTasks(task.id)
  assert.deepEqual(unsentTargets(offline),article.targets)
  assert.ok(article.targets.every(p=>offline[p].notSubmitted))
  await deliver({...offline},'infoq',{mode:'repair'})
  await deliver({...offline},'wechat',{confirmedNoDraft:true})
  const [retry]=await readTasks(task.id)
  assert.deepEqual(unsentTargets(retry),['csdn','juejin'])
  window.chrome=runtime
  await sendUnsent(retry)
  assert.deepEqual(calls.filter(m=>m.type==='deliveryStart').map(m=>m.platform).sort(),['csdn','juejin'])
  const [done]=await readTasks(task.id)
  assert.deepEqual(unsentTargets(done),[])
  assert.equal(done.csdn.state,'created')
  assert.equal(done.juejin.state,'created')
  assert.deepEqual(done.infoq,retry.infoq)
  assert.deepEqual(done.wechat,retry.wechat)
})

test('checks, repairs and confirmed retries cannot be included in a bulk resume',async t=>{
  const messages=mockDeliveryWindow(t)
  const send=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='deliveryStatus'&&m.platform==='csdn'&&!messages.some(item=>item.platform==='csdn')){
      messages.push(m)
      return reply({unknown:true})
    }
    send(id,m,reply)
  }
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

test('single-pass Markdown cleanup keeps safe table, headings, math and media while removing executable markup',()=>{
  const render=createEditorRenderer()
  const data='data:image/png;base64,YQ=='
  const source=['## 公式 $a+b$','<table><tr><td onclick="bad()">内容<script>bad()</script></td></tr></table>',
    '![图](linkgo-image/1)','[记录](/_linkgo/files/audio/456)','[外链](javascript:alert%281%29)'].join('\n\n')
  const html=render(source,new Map([['linkgo-image/1',data]]))
  const root=template(html)
  assert.equal(root.querySelector('td').textContent,'内容')
  assert.equal(root.querySelector('h2').textContent,'公式 $a+b$')
  assert.equal(root.querySelector('img').getAttribute('src'),data)
  assert.equal(root.querySelector('audio').getAttribute('src'),'/_linkgo/files/audio/456')
  assert.doesNotMatch(html,/script|onclick|bad\(\)/i)
  assert.equal(render('',new Map()),'')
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

test('Obsidian LinkGo notes restore their own front matter and linked files from a folder or ZIP',async()=>{
  const note='LinkGo/记录.md',dir='LinkGo/assets/task-12/'
  const source=['---','title: "完整标题"','description: "独立简介"','cover: "assets/task-12/cover.png"','---','',
    '![图](assets/task-12/file-1.png)','','[报告.pdf](assets/task-12/file-2.pdf#page=2)',
    '','[音频](assets/task-12/file-3.mp3)','','[补充.md][补]','','[补]: assets/task-12/file-4.md',
    '','[已删]: assets/task-12/file-5.pdf'].join('\n')
  const entries={[note]:source,[dir+'cover.png']:'封面',[dir+'file-1.png']:'插图',[dir+'file-2.pdf']:'报告',
    [dir+'file-3.mp3']:'音频',[dir+'file-4.md']:'补充','LinkGo/assets/other/file-2.pdf':'其他任务'}
  const folder=Object.entries(entries).map(([path,part])=>selected('资料/'+path,part))
  const zip=new File([zipSync(Object.fromEntries(Object.entries(entries).map(([name,value])=>[name,strToU8(value)])))],'资料.zip')
  for(const plan of [await inspectFolderMarkdown(folder[0],folder),
    await inspectFolderMarkdown(folder[0],[...folder,selected('资料/.obsidian/config.json'),selected('资料/assets/task-12/cover.png','无关封面')]),
    (await openArticleZip(zip,controller.signal)).plan]){
    assert.equal(plan?.title,'完整标题')
    assert.equal(plan.excerpt,'独立简介')
    assert.equal(await plan.obsidian.cover.text(),'封面')
    assert.equal(await plan.files[0].text(),'插图')
    assert.deepEqual(await Promise.all(plan.archive.attachments.map(file=>file.text())),['报告','音频','补充'])
    assert.equal(plan.archive.attachments[0].name,'报告.pdf')
    const draft=await importMarkdown(plan,controller.signal,()=>{},async file=>file===plan.obsidian.cover?local+'e':local,
      async file=>file.type==='audio/mpeg'?'/_linkgo/files/audio/abc':'/_linkgo/files/file/123')
    assert.equal(draft.cover,local+'e')
    assert.match(draft.markdown,/files\/file\/123#page=2/)
    assert.match(draft.markdown,/files\/audio\/abc/)
    assert.doesNotMatch(draft.markdown,/title:|assets\/task-12\/file-[1234]\./)
  }
  await assert.rejects(inspectFolderMarkdown(folder[0],folder.filter(f=>!f.webkitRelativePath.endsWith(dir+'file-2.pdf'))),/缺少附件/)
  const missing=await inspectFolderMarkdown(folder[0],[
    ...folder.filter(f=>!f.name.endsWith('.png')),selected('资料/.obsidian/config.json'),
    selected('资料/assets/task-12/file-1.png'),selected('资料/assets/task-12/cover.png')])
  assert.deepEqual(missing.missing,['资料/'+dir+'file-1.png','资料/'+dir+'cover.png'])
  const lone=new File([zipSync({[dir+'file-4.md']:strToU8('单独导入补充材料')})],'资料.zip')
  assert.equal((await openArticleZip(lone,controller.signal)).plan.source,'单独导入补充材料')
})

test('folder detection scopes vault metadata to the selected note and preserves ordinary Markdown examples',async()=>{
  const settings=selected('文章/资料库/.obsidian/app.json')
  settings.arrayBuffer=()=>assert.fail('vault settings must not be read')
  const src='---\ntitle: 新标题\nsummary: 简介\ncover: 图.png\n---\n正文'
  const note=selected('文章/资料库/章节/笔记.md',src)
  const photo=selected('文章/资料库/资源/图.png')
  const plain=selected('文章/教程.md',src+'\n\n~~~md\n![[照片.png]]\n~~~\n\n\x60[[笔记]]\x60 $[[x]]$ \\[[字面量]]\n\n[[文字]](https://example.org)\n\na == b && c == d')
  const selection=[plain,note,photo,settings]
  const plan=await inspectFolderMarkdown(note,selection)
  assert.equal(plan.obsidian.cover,photo)
  assert.equal(plan.title,'新标题')
  assert.equal(plan.excerpt,'简介')
  assert.deepEqual(await inspectFolderMarkdown(plain,selection),await inspectMarkdown(plain,selection))
  const exported=selected('文章/资料库/备份.md','---\nlinkgo: 1\ndescription: "简介"\n---\n\n原样保留 [[显示文字]]')
  assert.deepEqual(await inspectFolderMarkdown(exported,[exported,settings]),await inspectMarkdown(exported,[exported,settings]))
  const cover=selected('文章/cover.png'),minimal=selected('文章/图文.md','正文\n\n![[cover.png]]')
  assert.equal(await inspectBackupFolder([minimal,cover],controller.signal),undefined)
  assert.deepEqual((await inspectFolderMarkdown(minimal,[minimal,cover])).files,[cover])
})

test('Obsidian tolerates trailing whitespace on the YAML fence without importing hidden properties',async()=>{
  const settings=selected('库/.obsidian/app.json')
  const front='--- \t\r\ntitle: 会议纪要\r\ndescription: 会议概要\r\nprivate: 内部属性\r\n--- \t\r\n\r\n'
  const note=selected('库/记录.md',front+'第一段\r\n\r\n---\r\n\r\n第二段')
  const plan=await inspectFolderMarkdown(note,[note,settings])
  assert.equal(plan.source,'第一段\n\n---\n\n第二段')
  assert.equal(plan.title,'会议纪要')
  assert.equal(plan.excerpt,'会议概要')
  await assert.rejects(inspectFolderMarkdown(selected('库/有误.md','---  \nprivate: 不能发出\n正文'),[settings]),/属性区/)
  const body=selected('库/无属性.md','---正文\n\n保留')
  assert.equal((await inspectFolderMarkdown(body,[settings])).source,'---正文\n\n保留')
})

test('an Obsidian ZIP keeps private YAML and settings out of the article even without wiki markup',async()=>{
  const bytes=zipSync({
    '仓库/.obsidian/app.json':strToU8('private settings'),
    '仓库/章节/笔记.md':strToU8('---\ntitle: 观察记录\ndescription: 独立简介\nprivate: 内部属性\ncover: 配图.png\n---\n\n正文'),
    '仓库/配图.png':strToU8('本库图片')
  })
  const {plan,files}=await openArticleZip(new File([bytes],'笔记.zip'),controller.signal)
  assert.equal(plan.source,'正文')
  assert.equal(plan.title,'观察记录')
  assert.equal(plan.excerpt,'独立简介')
  assert.equal(await plan.obsidian.cover.text(),'本库图片')
  assert.ok(files.every(file=>!file.webkitRelativePath.includes('/.obsidian/')||file.size===0))
  const templates=new File([zipSync({
    '库/.obsidian/plugins/template.md':strToU8('内部模板'),
    '库/.obsidian/plugins/icon.png':strToU8('图标'),
    '库/普通笔记.md':strToU8('正文')
  })],'模板.zip')
  const result=await openArticleZip(templates,controller.signal)
  assert.deepEqual(result.files.filter(file=>file.size).map(file=>file.name),['普通笔记.md'])
  assert.equal(result.plan.source,'正文')
})

test('nested vaults never borrow a namesake image or cover from a different vault',async()=>{
  const note=selected('总目录/甲/章节/笔记.md','---\ncover: 封面.png\n---\n![[图.png]]')
  const own=selected('总目录/甲/素材/图.png','own')
  const selection=[note,own,selected('总目录/甲/.obsidian/app.json'),
    selected('总目录/甲/子库/.obsidian/app.json'),selected('总目录/甲/子库/图.png'),
    selected('总目录/乙/封面.png'),selected('总目录/乙/图.png')]
  const plan=await inspectFolderMarkdown(note,selection)
  assert.deepEqual(plan.files,[own])
  assert.equal(plan.obsidian.cover,undefined)
  assert.deepEqual(plan.missing,['总目录/甲/章节/封面.png'])
  for(const source of ['![[../../乙/图.png]]','![图](../../乙/图.png)','![[../子库/图.png]]']){
    await assert.rejects(inspectFolderMarkdown(selected('总目录/甲/章节/另一篇.md',source),selection),/笔记库/)
  }
})

test('LinkGo metadata and ordinary Markdown cannot pull pictures from adjacent vaults or plugin settings',async()=>{
  const header='---\nlinkgo: 1\ndescription: "简介"\n---\n\n'
  const own=selected('集合/笔记库/图.png','本人图片')
  const files=[own,selected('集合/笔记库/.obsidian/app.json'),selected('集合/笔记库/.obsidian/icon.png'),
    selected('集合/笔记库/内部/.obsidian/app.json'),selected('集合/笔记库/内部/图.png'),selected('集合/外部/图.png')]
  const backup=src=>selected('集合/笔记库/备份.md',header+'![图片]('+src+')')
  const localPlan=await inspectFolderMarkdown(backup('图.png'),files)
  assert.deepEqual(localPlan.files,[own])
  assert.equal(localPlan.excerpt,'简介')
  for(const article of [backup('../外部/图.png'),backup('内部/图.png'),backup('.obsidian/icon.png'),
    selected('集合/文章.md','![图片](笔记库/图.png)')]){
    await assert.rejects(inspectFolderMarkdown(article,files),/笔记库|隐藏/)
  }
})

test('Obsidian selects one note, resolves vault names, keeps code and only saves referenced files',async()=>{
  const src=['---','title: 观察笔记','description: >-','  摘要第一行','  与第二行','cover: "[[素材/封面.png]]"','private: internal','---',
    '# 观察笔记','','## 记录','','查看 [[其他目录/原始笔记#统计|结果]] 和 ==关键数据==。',
    '%%私密评论\n![[不要读取.png]]%%','![[图 1(示意).png|600]]','','![[素材/图 1(示意).png|同一张]]',
    '','![常规](../素材/另一张.jpg)','','\x60![[例子.png]]\x60','','~~~md','![[样例.png]]','~~~','','$$x_i=2$$'].join('\n')
  const note=selected('库/文章/笔记.md',src)
  const other=selected('库/其他目录/原始笔记.md','不应导入')
  other.arrayBuffer=()=>assert.fail('must not read linked note')
  const cover=selected('库/素材/封面.png'),photo=selected('库/素材/图 1(示意).png'),next=selected('库/素材/另一张.jpg')
  const plan=await inspectFolderMarkdown(note,[note,other,cover,photo,next,selected('库/未引用.png')])
  assert.deepEqual(plan.missing,[])
  assert.equal(plan.obsidian.links,1)
  assert.deepEqual(plan.files,[photo,next])
  assert.equal(plan.pictures.length,3)
  const saved=[]
  const draft=await importMarkdown(plan,new AbortController().signal,()=>{},async file=>'/_linkgo/files/image/'+saved.push(file))
  assert.deepEqual(saved,[photo,next,cover])
  assert.equal(draft.title,'观察笔记')
  assert.deepEqual(draft.source,{platform:'obsidian'})
  assert.equal(draft.excerpt,'摘要第一行 与第二行')
  assert.equal(draft.cover,'/_linkgo/files/image/3')
  assert.match(draft.body,/<h2>记录<\/h2>/)
  assert.match(draft.body,/查看 结果 和 <mark>关键数据<\/mark>/)
  assert.match(draft.markdown,/!\[\[例子.png\]\]/)
  assert.match(draft.markdown,/!\[\[样例.png\]\]/)
  assert.match(draft.markdown,/\$\$x_i=2\$\$/)
  assert.doesNotMatch(draft.markdown,/私密|原始笔记|其他目录|internal|不要读取|不应导入/)
})

test('Obsidian blocks ambiguous images until selected, never reads nested notes or escaped paths',async()=>{
  const {matchImportPictures,supplyImportPictures}=await import('../../studio/src/markdownImport.ts')
  const note=selected('库/文稿.md','![[图.png]]')
  const first=selected('库/一/图.png'),second=selected('库/二/图.png')
  const plan=await inspectFolderMarkdown(note,[note,first,second])
  assert.deepEqual(plan.obsidian.ambiguous,['库/图.png'])
  assert.deepEqual(plan.missing,['库/图.png'])
  assert.throws(()=>matchImportPictures(plan,note,[selected('库/图.png')]),/没有匹配/)
  const supplied=supplyImportPictures(plan,new Map([['库/图.png',second]]))
  assert.deepEqual(supplied.files,[second])
  assert.deepEqual(supplied.obsidian.ambiguous,[])
  const sub=selected('库/文稿.md','![[内部/图.png]]')
  const subPlan=await inspectFolderMarkdown(sub,[sub])
  assert.throws(()=>matchImportPictures(subPlan,sub,[selected('内部/.obsidian/config.json'),selected('内部/图.png')]),/没有匹配/)
  const fixed=await inspectFolderMarkdown(note,[note,first,second],new Map([['库/图.png',second]]))
  assert.deepEqual(fixed.files,[second])
  assert.deepEqual(fixed.missing,[])
  const settings=selected('库/.obsidian/app.json')
  for(const value of ['![[../越界.png]]','![[笔记#片段]]','![[文档.pdf]]','![[.obsidian/隐藏.png]]','%%未结束','---\nsecret: 私密\n正文']){
    await assert.rejects(inspectFolderMarkdown(selected('库/文稿.md',value),[settings]))
  }
  const ordinary=selected('库/文稿.md','![图](图.png)')
  assert.deepEqual((await inspectMarkdown(ordinary,[ordinary,first,second])).missing,['库/图.png'])
  const nested=selected('库/章节/文稿.md','![](一/图.png)\n\n![](图.png)')
  assert.deepEqual((await inspectFolderMarkdown(nested,[nested,first,settings])).files,[first])
  const root=selected('库/图.png')
  const both=selected('库/文稿.md','![[图.png]]\n\n![[./图.png]]')
  const pending=await inspectFolderMarkdown(both,[both,root,first])
  assert.deepEqual(pending.files,[root])
  assert.equal(pending.missing.length,1)
  const chosen=await inspectFolderMarkdown(both,[both,root,first],new Map([[pending.missing[0],first]]))
  assert.deepEqual(chosen.files,[first,root])
})

for(const zipped of [false,true])test('Obsidian '+(zipped?'ZIP':'folder')+' matches clickable pictures by resolved vault paths without binding missing or ambiguous links',async()=>{
  const source=[
    '# 相册','',
    '![缩略](photo%20a.png#xywh=0,0,32,32) [打开原图](../assets/photo%20a.png#view) [当前文件夹](./photo%20a.png)',
    '![[地图.png]] [地图下载][地图]',
    '![[assets/chart.png]] [同名图](chart.png) [另一张图](../other/chart.png)',
    '[未引用](private.png) [笔记](draft.md) [外部](https://example.org/chart.png)','',
    '[地图]: 地图.png "原始地图"'
  ].join('\n')
  const entries={'库/文章/正文.md':source,'库/.obsidian/app.json':'{}','库/assets/photo a.png':'photo',
    '库/assets/地图.png':'map','库/assets/chart.png':'chart','库/other/chart.png':'other','库/other/private.png':'private'}
  const files=Object.entries(entries).map(([name,text])=>selected(name,text))
  const zip=()=>new File([zipSync(Object.fromEntries(Object.entries(entries).map(([name,text])=>[name,strToU8(text)])))],'库.zip')
  const plan=zipped?(await openArticleZip(zip(),controller.signal)).plan:await inspectFolderMarkdown(files[0],files)
  assert.deepEqual(plan.missing,[])
  assert.deepEqual(plan.obsidian.ambiguous,[])
  const stored=[]
  const draft=await importMarkdown(plan,controller.signal,()=>{},async file=>{
    stored.push(await file.text())
    return local+stored.length
  })
  assert.deepEqual(stored,['photo','map','chart'])
  const content=template(draft.body)
  assert.deepEqual([...content.querySelectorAll('a')].map(a=>decodeURI(a.getAttribute('href'))),[
    local+'1#view','./photo a.png',local+'2','chart.png','../other/chart.png','private.png','draft.md','https://example.org/chart.png'
  ])
  assert.equal(content.querySelector('img').getAttribute('src'),local+'1#xywh=0,0,32,32')
  assert.ok(draft.markdown.includes('[地图]: '+local+'2 "原始地图"'))
})

test('Obsidian comment boundaries ignore literal delimiters and do not expose hidden notes or images',async()=>{
  const marker=selected('库/.obsidian/app.json','{}')
  for(const example of ['\x60%%\x60','\\%%','\n~~~txt\n%%\n~~~\n']){
    const note=selected('库/文章.md','前文%%说明'+example+'私密内容 ![[内部.png]]'+example+'注释结束%%后文')
    const plan=await inspectFolderMarkdown(note,[note,marker])
    assert.equal(plan.source,'前文后文')
    assert.deepEqual(plan.missing,[])
    const open=selected('库/文章.md','前文%%未闭合'+example+'私密内容')
    await assert.rejects(inspectFolderMarkdown(open,[open,marker]),/未闭合/)
  }
})

test('Obsidian keeps first section and literal code and strips hidden text before formatting',async()=>{
  const note=selected('库/文稿.md','---\ntitle: 文章\n---\n# 第一节\n\n==前%%私人%%后== \x60%%代码%%\x60\n\n[[笔记|外%%隐藏%%部]]')
  const plan=await inspectFolderMarkdown(note,[note])
  assert.equal(plan.title,'文章')
  assert.equal(plan.source,'# 第一节\n\n<mark>前后</mark> \x60%%代码%%\x60\n\n外部')
  const nested=selected('库/文稿.md','\x60%%\x60 %%私密%%==[[内部|结果]]==')
  const signal=new AbortController().signal
  const draft=await importMarkdown(await inspectFolderMarkdown(nested,[nested]),signal,()=>{})
  assert.equal(draft.markdown,'\x60%%\x60 <mark>结果</mark>')
  const {blob}=await backupLibrary([draft],signal,()=>{})
  const restored=await inspectLibrary(blob,signal,()=>{})
  assert.deepEqual(restored.articles[0].source,{platform:'obsidian'})
})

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
  const restored=await importMarkdown(conflict,controller.signal,()=>{},async()=>local)
  assert.equal(restored.markdown,'![图][img]\n[查看图片][img]\n\n[img]: '+local)
  assert.equal(template(restored.body).querySelector('a').getAttribute('href'),local)
})

test('ZIP image downloads decode Markdown character references once just like the preview',async()=>{
  const source=[
    '[![缩略](a&amp;b.png)](a&#38;b.png#view) [下载][原图]',
    '![副本](a&amp;amp;b.png) [副本](a&amp;amp;b.png)',
    '![符号](a&copy;b.png) [符号](a&copy;b.png) [同名](a&notreal;b.png)',
    '![普通](a&notreal;b.png) [字面量](a%26amp%3Bb.png)',
    '','[原图]: a&#x26;b.png "保留说明"'
  ].join('\n')
  const packed=zipSync({'正文.md':strToU8(source),'a&b.png':strToU8('first'),'a&amp;b.png':strToU8('second'),
    'a©b.png':strToU8('third'),'a&notreal;b.png':strToU8('fourth')})
  const {plan}=await openArticleZip(new File([packed],'相册.zip'),controller.signal)
  assert.deepEqual(plan.missing,[])
  const saved=[]
  const draft=await importMarkdown(plan,controller.signal,()=>{},async file=>{
    saved.push(await file.text())
    return local+saved.length
  })
  assert.deepEqual(saved,['first','second','third','fourth'])
  assert.deepEqual([...template(draft.body).querySelectorAll('a')].map(a=>a.getAttribute('href')),
    ['1#view','1','2','3','4','2'].map(value=>local+value))
  assert.ok(draft.markdown.includes('[原图]: '+local+'1 "保留说明"'))
})

test('a regular ZIP keeps clickable local pictures, independent download references and literal examples',async()=>{
  const source=['# 图册','','[![左图](../图片/左%20图.png)](<../图片/左 图.png> "下载左图")',
    '![右图][右] [原图][打开] [其他](../其他/右.jpg) [网络](https://example.org/右.jpg)',
    '','~~~md','[例](../图片/右.jpg)','~~~','','[右]: ../图片/右.jpg "右侧说明"','[打开]: ../图片/右.jpg'].join('\n')
  const packed=zipSync({'文章/正文.md':strToU8(source),'图片/左 图.png':strToU8('left'),
    '图片/右.jpg':strToU8('right'),'其他/右.jpg':strToU8('unrelated')})
  const {plan}=await openArticleZip(new File([packed],'图册.zip'),controller.signal)
  assert.deepEqual(plan.missing,[])
  const saved=[]
  const draft=await importMarkdown(plan,controller.signal,()=>{},async file=>{
    saved.push(await file.text())
    return local+saved.length
  })
  assert.deepEqual(saved,['left','right'])
  const body=template(draft.body)
  assert.equal(body.querySelector('a img').getAttribute('src'),local+'1')
  const links=[...body.querySelectorAll('a')].map(a=>decodeURI(a.getAttribute('href')))
  assert.deepEqual(links,[local+'1',local+'2','../其他/右.jpg','https://example.org/右.jpg'])
  // The sanitized preview drops tooltip attributes. Keep authored titles
  // in editable Markdown for the next export.
  assert.ok(draft.markdown.includes(']('+local+'1 "下载左图")'))
  assert.ok(draft.markdown.includes('[右]: '+local+'2 "右侧说明"'))
  assert.equal(body.querySelector('pre').textContent,'[例](../图片/右.jpg)')
  const backup=await exportMarkdown(snapshot(draft.markdown),controller.signal,()=>{},async()=>png())
  const again=await inspectArchive(new File([backup.blob],backup.filename),controller.signal)
  const restored=await importMarkdown(again,controller.signal,()=>{},async file=>local+file.name.split('.')[0].at(-1))
  assert.deepEqual([...template(restored.body).querySelectorAll('a')].map(a=>decodeURI(a.getAttribute('href'))),links)
})

test('a missing backup image can be supplied once for both its link and preview',async()=>{
  const doc=selected('备份/文章.md','[![缩略图](assets/file-1.png)](assets/file-1.png)')
  const missing=await inspectBackupFolder([doc],controller.signal)
  assert.deepEqual(missing.missing,['assets/file-1.png'])
  const replacement=selected('替换.png','仅此一张')
  const plan=await inspectBackupFolder([doc],controller.signal,new Map([['assets/file-1.png',replacement]]))
  const draft=await importMarkdown(plan,controller.signal,()=>{},async file=>{
    assert.equal(file,replacement)
    return local
  })
  assert.equal(draft.markdown,'[![缩略图]('+local+')]('+local+')')
})

test('a late invalid cover or cancelled decode leaves no partial image cache and retries reuse only checked files',async t=>{
  const {repairImportPicture,PictureDecodeError}=await import('../../studio/src/markdownImport.ts')
  const written=[],decoded=[],closed=[]
  let cancel
  const bitmap=async file=>{
    const value=await file.text()
    decoded.push(value)
    if(value==='bad')throw Error('坏图')
    if(value==='last')cancel?.abort()
    return {close:()=>closed.push(value)}
  }
  const cache={match:async()=>undefined,put:async(url,res)=>written.push(await res.text())}
  for(const [obj,key,value] of [[navigator,'serviceWorker',{controller:{scriptURL:window.location.origin+'/article-files.js'}}],
    [globalThis,'location',window.location],[globalThis,'caches',{open:async()=>cache}],[globalThis,'createImageBitmap',bitmap]]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  const source='![图](assets/file-1.png)\n\n![图](assets/file-1.png)\n\n![末图](assets/file-2.png)'
  const plan=await inspectBackupFolder([selected('备份/文章.md',source),selected('备份/assets/file-1.png','first'),
    selected('备份/assets/file-2.png','last'),selected('备份/cover.png','bad')],controller.signal)
  cancel=new AbortController()
  await assert.rejects(importMarkdown(plan,cancel.signal,()=>{}),{name:'AbortError'})
  assert.deepEqual(written,[])
  assert.deepEqual(closed,['first','last'])
  cancel=undefined
  await assert.rejects(importMarkdown(plan,controller.signal,()=>{}),e=>e instanceof PictureDecodeError&&e.file===plan.archive.cover)
  assert.deepEqual(written,[])
  const fixed=repairImportPicture(plan,plan.archive.cover,selected('新图.png','repaired'))
  const result=await importMarkdown(fixed,controller.signal,()=>{})
  assert.ok(result.cover)
  assert.deepEqual(written,['first','last','repaired'])
  assert.deepEqual(decoded,['first','last','last','bad','repaired'])
  assert.deepEqual(closed,['first','last','last','repaired'])
})

test('repairing one linked picture preserves distinct directories, escaped paths and external links',async()=>{
  const {repairImportPicture}=await import('../../studio/src/markdownImport.ts')
  const file=selected('文档/笔记.md',['![甲](left/a%281%29.png) [下载](left/a\\(1\\).png)',
    '![乙](right/a%281%29.png) [另一张](./right/a%281%29.png)',
    '[网页](https://example.org/left/a%281%29.png) [目录](#test) [其他](other/a%281%29.png)'].join('\n\n'))
  const left=selected('文档/left/a(1).png'),right=selected('文档/right/a(1).png')
  const original=await inspectMarkdown(file,[file,left,right,selected('文档/other/a(1).png')])
  const replacement=selected('原图.jpg')
  const plan=repairImportPicture(original,left,replacement)
  assert.deepEqual(plan.files,[replacement,right])
  const draft=await importMarkdown(plan,controller.signal,()=>{},async input=>input===replacement?local:local+'b')
  const content=template(draft.body)
  assert.deepEqual([...content.querySelectorAll('img')].map(i=>i.getAttribute('src')),[local,local+'b'])
  assert.deepEqual([...content.querySelectorAll('a')].map(a=>a.getAttribute('href')),
    [local,local+'b','https://example.org/left/a%281%29.png','#test','other/a%281%29.png'])
})

test('rejects invalid Markdown files and unsafe, ambiguous or unparseable local image destinations',async()=>{
  for(const dest of ['../../secret.png','%2e%2e/%2e%2e/a.png','file:///C:/img.jpg','C:\\private\\a.png','//host/1.png','/other/x.png','%2Ffolder%2F1.png']){
    await assert.rejects(inspectMarkdown(selected('root/sub/a.md','正文\n![图]('+dest+')'),[]),/相对图片路径/)
  }
  await assert.rejects(inspectMarkdown(selected('a.md','![示例](a b.jpg)'),[]),/空格/)
  await assert.rejects(inspectMarkdown(selected('a.md','<img alt="没有路径">'),[]),/HTML/)
  assert.deepEqual((await inspectMarkdown(selected('a.md','<img src="example.png">'),[])).missing,['example.png'])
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

test('CSDN personal blogs accept different author labels but never profiles, lookalikes or non-article paths',()=>{
  for(const author of ['alice','dev-lab','writer_2026','a','12345']){
    const origin='https://'+author+'.blog.csdn.net'
    const url=origin+'/article/details/123456'
    assert.deepEqual(articleSource(url+'/?spm=tracking#comments'),{platform:'csdn',url})
    assert.equal(articleSource(origin+'/'),undefined)
    assert.equal(articleSource(origin+'/article/list/1'),undefined)
  }
  for(const origin of ['https://user.blog.csdn.net.other.test','https://sub.user.blog.csdn.net',
    'https://someone@user.blog.csdn.net','http://user.blog.csdn.net','https://user.blog.csdn.net:8443',
    'https://blog.csdn.net','https://writer-blog.csdn.net','https://user.csdn.net']){
    assert.equal(articleSource(origin+'/article/details/123456'),undefined)
  }
})

test('popup sends the current personal CSDN article with images to the bound editor tab',async t=>{
  const url='https://dev-lab.blog.csdn.net/article/details/123456?spm=1001.2014.3001.5502'
  const page='<h1 id="articleContentId">图文测试</h1><div id="content_views"><p>第一段</p>'+
    '<img src="https://i-blog.csdnimg.cn/direct/test.png"><p>最后一段</p></div>'
  const popup=new JSDOM(readFileSync(new URL('../../extension/popup.html',import.meta.url),'utf8'))
  const original=document
  globalThis.document=popup.window.document
  t.after(()=>{globalThis.document=original;delete globalThis.chrome;popup.window.close()})
  const values={},tabs=[],origin='http://127.0.0.1:5176'
  let current=url
  globalThis.chrome={
    storage:{local:{get:async()=>({})},session:{get:async()=>values,set:async rows=>Object.assign(values,rows)}},
    tabs:{query:async()=>[{id:4,url}],get:async()=>({url:current}),
      create:async tab=>{tabs.push(tab);return {id:5}},
      update:async(id,tab)=>{assert.equal(id,5);tabs.push(tab)}},
    scripting:{executeScript:async({target,func,args})=>{
      assert.equal(target.tabId,4)
      assert.equal(func,captureArticle)
      assert.deepEqual(args,['csdn',url])
      const {title,html,count}=capture(url,page)
      return [{result:{title,html,count}}]
    }}
  }
  await import('../../extension/popup.js?personal-csdn')
  await new Promise(resolve=>setImmediate(resolve))
  const button=document.querySelector('#open')
  assert.equal(document.querySelector('#title').textContent,'图文测试')
  assert.equal(button.textContent,'导入到文章编辑器')
  current=url.replace('123456','321')
  await button.onclick()
  assert.equal(tabs.length,0)
  current=url
  await button.onclick()
  assert.equal(tabs.length,2)
  const target=new URL(tabs[1].url)
  assert.equal(target.origin,origin)
  assert.match(target.hash,/^#import\/[a-f0-9-]{36}$/)
  const {article}=await importMessage({type:'readArticle',ticket:target.hash.split('/')[1]},{tab:{id:5},frameId:0,origin})
  globalThis.document=original
  const draft=await prepare(article)
  assert.equal(draft.source.url,url.split('?')[0])
  assert.equal(draft.title,'图文测试')
  assert.match(draft.markdown,/第一段[\s\S]+_linkgo\/files\/image\/0123a[\s\S]+最后一段/)
})

test('live article capture keeps selected responsive photos after filtering controls and prefers explicit originals',()=>{
  const article=capture(wechat,'<h1 id="activity-name">图集</h1><div id="js_content">'+
    '<button><img src="/toolbar.png"></button><picture><source srcset="/large.jpg 2x">'+
    '<img width="1" height="1" src="data:image/gif;base64,abc"></picture>'+
    '<img data-original="/original.jpg" src="/small.jpg"><img src="/fallback.jpg"></div>',doc=>{
    const urls=['https://img.test/icon','https://mmbiz.qpic.cn/mmbiz/large.jpg?format=webp,w_900','https://img.test/thumb','blob:local']
    doc.querySelectorAll('img').forEach((img,i)=>Object.defineProperty(img,'currentSrc',{value:urls[i]}))
  })
  assert.equal(article.count,3)
  assert.deepEqual([...template(article.html).querySelectorAll('img')].map(img=>img.getAttribute('src')),[
    'https://mmbiz.qpic.cn/mmbiz/large.jpg?format=webp,w_900','https://mp.weixin.qq.com/original.jpg','https://mp.weixin.qq.com/fallback.jpg'
  ])
})

for(const [url,head,body] of [[wechat,'activity-name','js_content'],[csdn,'articleContentId','content_views']]){
  test(new URL(url).hostname+' skips placeholder and self-referential lazy addresses without losing real images',async()=>{
    const markup=content=>'<h1 id="'+head+'">图片地址</h1><div id="'+body+'">'+content+'</div>'
    const draft=capture(url,markup('<img data-original="#" data-src="?scene=old" src="/first.png">'+
      '<img data-original="'+url+'" data-actualsrc="/second.png">'+
      '<img data-original="undefined" data-src="null" src="/third.png">'+
      '<img width="1" height="1" data-url="/fourth.png" src="#">'))
    assert.equal(draft.count,4,draft.error)
    assert.deepEqual([...template(draft.html).querySelectorAll('img')].map(i=>new URL(i.src).pathname),
      ['/first.png','/second.png','/third.png','/fourth.png'])
    assert.doesNotMatch(draft.html,/utm_source|scene=|comments|sample-article/)
    const missing=capture(url,markup('<img src="/ok.png"><img data-src="#anchor" src="?scene=42">'))
    assert.match(missing.error,/第 2 张图片没有可用的原图地址/)
  })
}

for(const [url,heading,body,host] of [
  [wechat,'activity-name','js_content','https://mmbiz.qpic.cn'],
  [csdn,'articleContentId','content_views','https://i-blog.csdnimg.cn']
]){
  const site=new URL(url).hostname
  const page=content=>'<h1 id="'+heading+'">已发表文章</h1><div id="'+body+'">'+content+'</div>'
  const picture=(old,next)=>'<img data-original="'+host+'/'+old+'" data-src="'+host+'/'+next+'">'
  test(site+' rejects stale hidden roots and multiple articles instead of copying the first page',()=>{
    for(const attr of ['style="display:none"','style="opacity:0"','inert','hidden','aria-hidden="true"']){
      const hidden='<section '+attr+'>'+page('旧稿')+'</section>'
      assert.ok(capture(url,hidden).error)
      const fresh=capture(url,hidden+page('本篇'))
      assert.equal(fresh.html,'本篇',fresh.error)
    }
    assert.match(capture(url,page('第一篇')+page('第二篇')).error,/多个正文/)
  })
  test(site+' chooses real responsive originals without exposing a placeholder, untrusted URL or descriptor',async()=>{
    const result=capture(url,page('<img data-srcset="'+host+'/small 300w,'+host+'/wide?width=1600,quality=90 1600w, '+host+'/zero 0w" src="/thumb">'+
      '<img data-original-src="'+host+'/original" data-actual-src="//other.invalid/track" src="/preview">'+
      '<img width="1" height="1" data-lazyload="true" data-echo="'+host+'/third">'+
      '<img data-src="'+host+'/placeholder.png" data-origin-src="'+host+'/last">'))
    assert.equal(result.count,4,result.error)
    const reads=[]
    const draft=await prepare(result,async src=>{reads.push(src);return local})
    assert.deepEqual(reads,['wide?width=1600,quality=90','original','third','last'].map(path=>host+'/'+path))
    assert.doesNotMatch(draft.markdown,/placeholder|quality=|third|other\.invalid|original|1600w|srcset/)
    assert.equal(draft.alternatives,undefined)
  })
  test(site+' coalesces a missing URL but resolves original pictures per slot and retains only completed reads',async()=>{
    const {MissingImage}=await import('../../extension/imageMetadata.mjs')
    const article=capture(url,page(picture('gone','first')+'<p>中间</p>'+picture('gone','last')+picture('gone','first')+picture('end','none')))
    const reads=[],cache=new Map()
    const save=async src=>{
      reads.push(src)
      if(src===host+'/gone')throw new MissingImage()
      if(src===host+'/end')throw Error('连接中断')
      return src===host+'/first'?local:local+'b'
    }
    await assert.rejects(prepare(article,save,cache),/第 4 张图片无法存入/)
    assert.equal(reads.filter(src=>src===host+'/gone').length,1)
    assert.deepEqual([...cache.keys()].sort(),[host+'/first',host+'/last'])
    const earlier=reads.length
    const draft=await prepare(article,async src=>{reads.push(src);return local+'c'},cache)
    assert.deepEqual(reads.slice(earlier),[host+'/end'])
    assert.deepEqual([...template(draft.body).querySelectorAll('img')].map(el=>el.getAttribute('src')),
      [local,local+'b',local,local+'c'])
  })
  test(site+' never borrows another slot, a shared fallback, a foreign host, a credential or a mismatched index',async()=>{
    const {MissingImage}=await import('../../extension/imageMetadata.mjs')
    for(const urls of [[host+'/b'],[host+'/same'],['https://example.org/a'],['https://account@'+new URL(host).host+'/x'],
      ['http://'+new URL(host).host+'/a'],[host+'/v#section'],[host+'/a'],[host+'/1',host+'/2',host+'/3']]){
      const article=capture(url,page(picture('a','same')+picture('b','same')))
      article.alternatives[0].urls=urls
      const reads=[]
      await assert.rejects(prepare(article,async src=>{
        reads.push(src)
        if(src===host+'/a')throw new MissingImage()
        return local
      }),/第 1 张/)
      assert.deepEqual(reads,[host+'/a',host+'/b'])
    }
    const single=capture(url,page(picture('old','safe')))
    single.alternatives[0].index=1
    let calls=0
    await assert.rejects(prepare(single,async()=>{calls++;throw new MissingImage()}),/第 1 张/)
    assert.equal(calls,1)
  })
  test(site+' never follows alternates for denied, partial, corrupted or rate-limited downloads',async()=>{
    const {ImageBackoff,IncompleteImage}=await import('../../extension/imageMetadata.mjs')
    for(const error of [new ImageBackoff(),new IncompleteImage(),new TypeError('failed'),Error('denied'),
      new DOMException('full','QuotaExceededError')]){
      const article=capture(url,page(picture('old','safe')))
      const reads=[]
      await assert.rejects(prepare(article,async src=>{reads.push(src);throw error}),
        error.name==='QuotaExceededError'?/存储空间不足/:error instanceof ImageBackoff?/受限/:/第 1 张/)
      assert.deepEqual(reads,[host+'/old'])
    }
  })
}

test('live capture retains accessible fractions, original TeX, display mode and the next digit',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">公式图文</h1><div id="content_views">'+
    '<p>取<mjx-container><svg><text>重复图层</text></svg><mjx-assistive-mml><math>'+
    '<msub><mi onclick="bad()">x</mi><mi>i</mi></msub></math></mjx-assistive-mml></mjx-container>2</p>'+
    '<math display="block"><mfrac><mn>1</mn><mi>y</mi></mfrac></math>'+
    '<p><span data-tex="$z_i$">重复文本</span>3，<span class="MathJax_Preview">重复预览</span>'+
    '<span class="MathJax"><math><mi>w</mi></math></span><script type="math/tex">w</script>。</p>'+
    '<p>末段<img src="https://i-blog.csdnimg.cn/direct/a.png"></p></div>')
  assert.equal(original.error,undefined)
  assert.equal(original.count,1)
  assert.doesNotMatch(original.html,/onclick|bad\(|重复/)
  const article=await prepare(original,async()=>local)
  const doc=template(article.body)
  assert.deepEqual([...doc.querySelectorAll('.article-formula')].map(el=>el.textContent),['\\(x_{i}\\)','$$\\frac{1}{y}$$','\\(z_i\\)','$w$'])
  assert.equal(doc.querySelector('img').getAttribute('src'),local)
  assert.match(doc.textContent,/\\\)2/)
  assert.match(doc.textContent,/\\\)3/)
})

test('live article math drops duplicate descriptions and retains the visible equation, spacing and accent',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">学习笔记</h1><div id="content_views">'+
    '<p>正文<mjx-container><img src="https://i-blog.csdnimg.cn/direct/preview.png">'+
    '<math><semantics><mrow><mover accent="true"><mi>x</mi><mo>^</mo></mover>'+
    '<mspace width="0.2em" onclick="bad()"/><mo>=</mo><mn>2</mn></mrow>'+
    '<annotation encoding="text/plain">替代说明</annotation>'+
    '<annotation-xml><img src="https://i-blog.csdnimg.cn/direct/private.png"></annotation-xml>'+
    '</semantics></math></mjx-container>3处</p>'+
    '<p><span data-tex=" " data-latex="y_i">重复显示</span></p></div>')
  assert.equal(original.error,undefined)
  assert.equal(original.count,0)
  assert.doesNotMatch(original.html,/bad\(|onclick|替代说明|private\.png|preview\.png|重复显示/)
  const article=await prepare(original,async()=>assert.fail('no images'))
  const body=template(article.body)
  assert.deepEqual([...body.querySelectorAll('.article-formula')].map(el=>el.textContent),['\\(\\hat{x}\\hspace{0.2em}=2\\)','$y_i$'])
  assert.match(body.textContent,/\\\)3处/)
})

test('capture does not collapse grouped math into its first expression',async()=>{
  const original=capture(wechat,'<h1 id="activity-name">组合公式</h1><div id="js_content">'+
    '<p>取<span class="MathJax"><math><mi>x</mi></math>和<math><mi>y</mi></math></span>。</p></div>')
  const article=await prepare(original,async()=>assert.fail('no images'))
  const body=template(article.body)
  assert.deepEqual([...body.querySelectorAll('.article-formula')].map(el=>el.textContent),['\\(x\\)','\\(y\\)'])
  assert.equal(body.textContent.trim(),'取\\(x\\)和\\(y\\)。')
})

test('article capture preserves live checklist state, image position, accessible levels and reversed numbering',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">任务核对</h1><div id="article_content"><div id="content_views">'+
    '<div role="blockquote"><div role="list"><div role="listitem" aria-level="3"><label><input type="checkbox" name="private" value="private"></label>'+
    '<div><p>校对<img src="https://i-blog.csdnimg.cn/direct/a.png">原图</p></div></div>'+
    '<div role="listitem" aria-level="4" data-checked="false">子项</div></div></div>'+
    '<ol reversed><li>两次</li><li>一次</li></ol><form><input type="checkbox" checked></form><p>结束</p></div></div>',
    doc=>{doc.querySelector('input').checked=true})
  assert.doesNotMatch(original.html,/input|private|<form/)
  const view=template((await prepare(original)).body)
  assert.deepEqual([...view.querySelectorAll('.md-check')].map(node=>node.textContent.trim()),['☑','☐'])
  assert.equal(view.querySelector('blockquote ul ul li').textContent.trim(),'☐ 子项')
  assert.equal(view.querySelector('blockquote img').getAttribute('src'),local)
  assert.deepEqual([...view.querySelectorAll('ol')].map(list=>list.start),[2,1])
  assert.equal(view.lastElementChild.textContent,'结束')
})

test('article capture reconstructs CSS and accessible tables without forwarding unrelated styles',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">表格对照</h1><div id="article_content"><div id="content_views">'+
    '<div style="display:table; background-image:url(https://img.test/ignored.png)"><div style="display:table-row">'+
    '<span style="display:table-cell;white-space:pre-line;color:red">上\n下</span>'+
    '<div style="display:table-cell;text-align:right;font-weight:bold">42</div></div></div>'+
    '<section role="grid"><div role="row"><span role="columnheader" aria-colspan="2">列名</span></div>'+
    '<div role="row"><div role="gridcell">图前<img src="https://i-blog.csdnimg.cn/direct/a.png">图后</div>'+
    '<div role="gridcell"><pre><code>one\n\n  two</code></pre></div></div></section>'+
    '<p>结束</p></div></div>')
  assert.doesNotMatch(original.html,/ignored|background|color:/)
  const view=template((await prepare(original)).body)
  const [styled,grid]=view.querySelectorAll('table')
  assert.equal(styled.rows[0].cells[0].innerHTML,'上<br>下')
  assert.equal(styled.rows[0].cells[1].getAttribute('align'),'right')
  assert.equal(styled.querySelector('strong').textContent,'42')
  assert.equal(grid.querySelector('th').colSpan,2)
  assert.equal(grid.rows[1].cells[0].querySelector('img').getAttribute('src'),local)
  assert.equal(grid.rows[1].cells[1].querySelector('code').textContent,'one\n\n  two')
  assert.equal(view.querySelector('[style]'),null)
  assert.equal(view.lastElementChild.textContent,'结束')
})

for(const [source,heading,body] of [[csdn,'articleContentId','content_views'],[wechat,'activity-name','js_content'],
  ['https://mp.weixin.qq.com/s?__biz=MzI%3D&mid=314&idx=1&sn=aa','activity-name','js_content']]){
  const canonical=articleSource(source).url
  test(canonical+' drops tracking from a missing anchor, keeps local references and excludes hidden layout copies',async()=>{
    const url=canonical+(canonical.includes('?')?'&':'?')+'token=private&scene=tracking#view'
    const another=canonical.includes('?')?canonical.replace('314','325'):canonical.replace(/[^/]+$/,'54321')
    const article=capture(url,'<style>.only-phone{display:none}</style><h1 id="'+heading+'">出处</h1><article id="'+body+'">'+
      '<section class="only-phone"><p>隐藏副本</p><img src="blob:old"><iframe></iframe></section>'+
      '<p><a href="'+canonical+'#step">目录</a> <a href="#comments">查看评论</a></p>'+
      '<h2 id="step">第一节</h2><p><a href="'+another+'#step">对照文章</a></p>'+
      '<p><a href="https://example.org/doc?token=plain#example">文档</a></p></article>')
    assert.equal(article.count,0,article.error)
    assert.doesNotMatch(article.html,/隐藏副本|private|tracking|iframe/)
    const result=await prepare(article)
    assert.doesNotMatch(result.markdown,/private|tracking/)
    const view=template(result.body)
    const links=[...view.querySelectorAll('a')].map(el=>el.getAttribute('href'))
    assert.match(links[0],/^#/)
    assert.ok(view.querySelector('[data-lg-anchor="'+links[0].slice(1)+'"]'))
    assert.deepEqual(links.slice(1),[canonical+'#comments',another+'#step','https://example.org/doc?token=plain#example'])
  })
}

test('a deferred picture selects only the matching media and preserves the URL containing commas',async()=>{
  const article=capture(wechat,'<h1 id="activity-name">自适应配图</h1><div id="js_content">'+
    '<picture><source media="print" data-srcset="/print.png 1800w">'+
    '<source type="image/webp" media="screen" data-srcset="/thumb.webp 1x,/full.webp?x=1,w_2100 2x">'+
    '<source data-srcset="/later.png 3000w"><img alt="屏幕图" loading="lazy"></picture></div>',doc=>{
      doc.defaultView.matchMedia=media=>({matches:media==='screen'})
    })
  assert.equal(article.count,1,article.error)
  assert.equal(template(article.html).querySelector('img').getAttribute('src'),'https://mp.weixin.qq.com/full.webp?x=1,w_2100')
  assert.doesNotMatch(JSON.stringify(article),/print\.png|later\.png/)
})

test('captured article retains both directions of a footnote and drops unrelated page IDs and controls',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">引文核对</h1><div id="article_content"><div id="content_views">'+
    '<p id="private">正文<sup id="source"><a href="#note">1</a></sup>。</p><footer>推荐按钮</footer>'+
    '<footer role="doc-endnotes"><ol><li id="note"><p>出处 <a href="#source">返回</a></p></li></ol></footer></div></div>')
  assert.doesNotMatch(original.html,/推荐按钮|private|utm_source| id=/)
  const view=template((await prepare(original)).body)
  const links=view.querySelectorAll('a')
  assert.equal(links.length,2)
  for(const [i,link] of links.entries()){
    const target=view.querySelector('[data-lg-anchor="'+link.getAttribute('href').slice(1)+'"]')
    assert.ok(target.closest(i?'p':'li'))
  }
  assert.equal(view.textContent.replace(/\s/g,''),'正文1。出处返回')
})

test('web capture keeps code row markers without pre and the literal labels of a repeated image',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">样本</h1><div id="article_content"><div id="content_views">'+
    '<figure><img src="https://i-blog.csdnimg.cn/direct/a.png" alt="~~一~~"><figcaption>重复图注</figcaption></figure>'+
    '<p><code data-lang="js"><span class="line">if (ok) {</span><span class="line"><br></span>'+
    '<span class="line">  run()</span><span class="line">}</span></code></p>'+
    '<figure><img src="https://i-blog.csdnimg.cn/direct/a.png" alt="图[二](细节)"><figcaption>重复图注</figcaption></figure>'+
    '<p>结束</p></div></div>')
  let saves=0
  const view=template((await prepare(original,async()=>{saves++;return local})).body)
  assert.equal(saves,1)
  assert.deepEqual([...view.querySelectorAll('img')].map(el=>el.alt),['~~一~~','图[二](细节)'])
  assert.equal(view.querySelector('pre code.language-js').textContent,'if (ok) {\n\n  run()\n}')
  assert.equal(view.textContent.match(/重复图注/g).length,2)
  assert.equal(view.lastElementChild.textContent,'结束')
})

test('captured code and numbering reach the same rich conversion as clipboard paste',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">对照</h1><div id="article_content"><div id="content_views">'+
    '<pre data-language="js"><button>复制</button><code><span class="wrapper"><span class="line"><span class="line-number">1</span>if (ok) {</span>'+
    '<span class="line"><br></span><span class="line">  <span class="token">run()</span></span><span class="line">}</span></span></code></pre>'+
    '<pre><span>起点</span><ol><li>甲</li><li>乙</li></ol>末行</pre>'+
    '<ol start="2"><li>正文</li><li value="8">结论</li></ol><p>最后一行</p></div></div>')
  const result=await prepare(original,async()=>assert.fail('no images'))
  const root=template(result.body)
  assert.deepEqual([...root.querySelectorAll('pre code')].map(code=>[code.className,code.textContent]),[
    ['language-js','if (ok) {\n\n  run()\n}'],['','起点\n甲\n乙\n末行']
  ])
  assert.deepEqual([...root.querySelectorAll('ol')].map(list=>list.start),[2,8])
  assert.equal(root.lastElementChild.textContent,'最后一行')
})

test('CSDN extension import verifies table captions and footer images in the same order as browser paste',async()=>{
  const image=n=>'<img src="https://i-blog.csdnimg.cn/direct/'+n+'.png" alt="'+n+'">'
  const original=capture(csdn,'<h1 id="articleContentId">图文表格</h1><div id="article_content"><div id="content_views">'+
    '<table><caption>图例'+image(1)+'</caption><tfoot><tr><td colspan="2">合计'+image(3)+'</td></tr></tfoot>'+
    '<tbody><tr><td>地区</td><td>详情'+image(2)+'</td></tr></tbody></table><p>结束</p></div></div>')
  assert.equal(original.count,3)
  const result=await prepare(original,async src=>local+src.at(-5))
  const root=template(result.body)
  assert.equal(root.textContent.replace(/\s/g,''),'图例地区详情合计结束')
  assert.deepEqual([...root.querySelectorAll('img')].map(img=>img.getAttribute('src')),[local+1,local+2,local+3])
  assert.equal(root.querySelector('table').rows[1].cells[0].colSpan,2)
})

test('rich-text delivery protects literal punctuation and inline semantics when Markdown is absent or stale',()=>{
  const html='<p>字面值 ~~保留~~ 和 &lt;sup&gt;，温度 10<sup>2</sup>，H<sub>2</sub>O，'+
    '<u>下划线</u>、<del>旧值</del>、<mark>高亮</mark>。</p><p><img src="linkgoasset123" alt="图一"></p>'
  for(const source of [undefined,'旧版正文']){
    const markdown=distributionMarkdown(source,html)
    const result=template(renderMarkdown(markdown,new Map()))
    assert.equal(result.querySelector('p').textContent,template(html).querySelector('p').textContent)
    assert.deepEqual([...result.querySelectorAll('sup,sub,u,del,mark')].map(el=>el.outerHTML),
      ['<sup>2</sup>','<sub>2</sub>','<u>下划线</u>','<del>旧值</del>','<mark>高亮</mark>'])
    assert.equal(result.querySelector('img').getAttribute('src'),'linkgoasset123')
  }
})

test('plain clipboard tables avoid inventing headers or losing uneven columns, blank cells and mixed alignment',()=>{
  for(const [rows,values] of [
    ['<tr><td>甲</td></tr><tr><td>乙</td></tr>',['甲','乙']],
    ['<tr><th>甲</th><th>乙</th></tr><tr><td>1</td></tr>',['甲','乙','1']],
    ['<tr><td></td><td></td></tr>',['','']],
    ['<tr><th>甲</th></tr><tr><td align="right">乙</td></tr>',['甲','乙']]
  ]){
    const markdown=pastedMarkdown('<table>'+rows+'</table>',undefined,undefined,true)
    assert.match(markdown,/<table>/)
    const result=template(renderMarkdown(markdown,new Map()))
    assert.deepEqual([...result.querySelectorAll('td,th')].map(el=>el.textContent),values)
  }
})

function legacyNotionGrid(rows){
  return '<table><tbody>'+rows.map((row,i)=>{
    const tag=i?'td':'th'
    return '<tr>'+row.map(value=>'<'+tag+'><div class="notion-table-cell"><div class="notion-table-cell-text content-editable-leaf-rtl notranslate">'+value+'</div><div><div></div></div></div></'+tag+'>').join('')+'</tr>'
  }).join('')+'</tbody></table>'
}

test('CSDN saves compact native Markdown for legacy Notion tables, keeping code and links editable',async t=>{
  const messages=mockDeliveryWindow(t)
  const table=legacyNotionGrid([['字段','说明'],['<code>file_name</code>','<strong>文件</strong> | 目录'],
    ['HTML_CSS_06','<a href="https://example.org/read">文档</a>'],['<code>$var</code>','']])
  const markdown=['## 参数','字段如下',table,'结束'].join('\n\n')
  const article={id:'csdn-table',title:'文档',targets:['csdn','juejin'],body:renderMarkdown(markdown,new Map()),markdown}
  const task={id:'csdn-table-job',created:1,article}
  await saveTask(task)
  await Promise.all(article.targets.map(async platform=>{
    const result=await deliver({...task},platform)
    assert.equal(result?.state,'created',result?.message)
  }))
  const jobs=messages.filter(m=>m.type==='deliveryStart')
  assert.equal(jobs.length,2)
  const job=jobs.find(m=>m.platform==='csdn')
  const {csdnEditor}=await import('../../extension/csdn.js')
  let posted
  const client={request:async({method,body})=>{
    if(method==='POST')posted=body
    return {body:{code:200,data:{id:'11',title:posted.title,markdowncontent:posted.markdowncontent}}}
  }}
  const load=Object.assign(()=>({A:client}),{m:{58230:true}})
  const editor=runInContext('('+csdnEditor.toString()+')',createContext({
    location:new URL('https://editor.csdn.net/md/'),crypto,window:{webpackChunkcsdnEdit:{push:entry=>entry[2](load)}}
  }))
  const receipt=await editor('save',job)
  assert.equal(receipt.id,'11')
  assert.equal(posted.pubStatus,'draft')
  assert.equal(posted.markdowncontent,jobs.find(m=>m.platform==='juejin').markdown)
  assert.doesNotMatch(posted.markdowncontent,/<table|<div|notion-table/)
  assert.ok(posted.markdowncontent.length<markdown.length/4)
  assert.ok(posted.markdowncontent.includes('| 字段 | 说明 |\n| --- | --- |'))
  assert.ok(posted.markdowncontent.includes('| `file_name` | **文件** \\| 目录 |'))
  assert.ok(posted.markdowncontent.includes('[文档](https://example.org/read)'))
  assert.doesNotMatch(posted.content,/notion-table/)
  checkConvertedMarkdown(template(article.body),posted.markdowncontent)
  assert.equal((await editor('verify',{...job,...receipt})).verified,true)
  const [saved]=await readTasks(task.id)
  assert.equal(saved.article.markdown,markdown)
  assert.deepEqual(saved.pipeTables,{csdn:true,juejin:true})
})

for(const current of [true,false])test('Notion keeps the submitted outline across a restart with '+(current?'new':'old')+' extension capabilities',async t=>{
  const messages=mockDeliveryWindow(t,{notionOutline:current})
  const markdown='4. 第四节\n   - 补充\n5. 第五节'
  const article={id:'notion-outline',title:'目录',targets:['notion'],body:renderMarkdown(markdown,new Map()),markdown,
    destinations:{notion:{account:'local',id:'private',label:'私人页面'}}}
  const first={id:'accepted',created:1,article}
  await saveTask(first)
  const result=await deliver(first,'notion')
  assert.equal(result?.state,'created',result?.message)
  const [stored]=await readTasks(first.id)
  assert.equal(!!stored.notionOutline,current)
  const job=messages.find(m=>m.type==='deliveryStart')
  assert.equal(job.blocks.length,current?2:3)
  if(current){
    assert.equal(job.blocks[0].paragraph.children[0].type,'bulleted_list_item')
    assert.equal(job.blocks[0].paragraph.rich_text[0].text.content,'4. ')
  }
  for(const layout of current?[true,false]:[false]){
    const task={id:'verify-layout-'+layout,created:1,article,notion:{state:'error',reason:'receipt',message:'待核对',requireDraftId:true},
      ...(layout?{notionOutline:true}:{})}
    await saveTask(task)
    const [old]=await readTasks(task.id)
    const verified=await deliver(old,'notion',{mode:'verify',requireDraftId:true})
    assert.equal(verified?.state,'created',verified?.message)
    const check=messages.find(m=>m.type==='deliveryStart'&&m.taskId===task.id)
    assert.equal(check.verifyOnly,true)
    assert.equal(check.blocks.length,layout?2:3)
    if(layout===current)assert.deepEqual(check.blocks,job.blocks)
  }
})

test('read-only checks reproduce the actual submitted table syntax for both old and new receipts',async t=>{
  const messages=mockDeliveryWindow(t)
  const markdown=legacyNotionGrid([['名称'],['数据']])
  const article={id:'table-formats',title:'数据表',targets:['juejin'],body:renderMarkdown(markdown,new Map()),markdown}
  for(const compact of [true,false]){
    const task={id:'check-table-'+compact,created:1,article,juejin:{state:'error',reason:'receipt',message:'待核对'},
      ...(compact?{pipeTables:{juejin:true}}:{})}
    await saveTask(task)
    const [stored]=await readTasks(task.id)
    const result=await deliver(stored,'juejin',{mode:'verify'})
    assert.equal(result?.state,'created',result?.message)
    const job=messages.find(m=>m.type==='deliveryStart'&&m.taskId===task.id)
    assert.equal(job.verifyOnly,true)
    assert.equal(job.markdown,compact?'| 名称 |\n| --- |\n| 数据 |':markdown)
  }
})

test('Markdown delivery respects adjacent tables, column alignment, formulas, image markers and literal examples',()=>{
  const html='<table><thead><tr><th>名称</th><th align="right">数量</th></tr></thead>'+
    '<tbody><tr><td><code>a|b</code></td><td align="right">$x_i$</td></tr>'+
    '<tr><td><img src="linkgoasset123" alt="示意图"></td><td align="right"></td></tr></tbody></table>'
  const other='<table><tr><th>比较</th></tr><tr><td>3 &lt; 4 | 5 &gt; 2</td></tr></table>'
  const examples=['~~~html',other,'~~~','','\x60'+other+'\x60','','| 已有 |','|:---:|','| 原值 |'].join('\n')
  const source=[examples,'段落\n'+html+other,'## 结束'].join('\n\n')
  for(const newline of ['\n','\r\n']){
    const original=source.replaceAll('\n',newline)
    const sent=compactDeliveryTables(original)
    assert.ok(sent.startsWith(examples.replaceAll('\n',newline)))
    const converted=sent.slice(sent.indexOf('段落'))
    assert.doesNotMatch(converted,/<table|<img|<td/)
    assert.ok(converted.includes('| --- | ---: |'))
    assert.ok(converted.includes('| \x60a\\|b\x60 | $x_i$ |'))
    assert.ok(converted.includes('![示意图](linkgoasset123)'))
    assert.ok(converted.includes('| 比较 |'))
    assert.equal(compactDeliveryTables(sent),sent)
    checkConvertedMarkdown(template(renderMarkdown(original,new Map())),sent)
  }
})

test('lossless table delivery falls back per table without flattening spans, extra paragraphs or headerless data',()=>{
  const simple=legacyNotionGrid([['名称','值'],['甲','乙']])
  const merged=legacyNotionGrid([['名称','值'],['甲']]).replace('<td>','<td colspan="2">')
  const complex=[
    '<table><tr><th>名称</th></tr><tr><td>第一行<br>第二行</td></tr></table>',
    '<table><tr><th>名称</th></tr><tr><td><p>第一段</p><p>第二段</p></td></tr></table>',
    '<table><tr><td>甲</td></tr><tr><td>乙</td></tr></table>',
    '<table><tr><th>一</th><th>二</th></tr><tr><td>甲</td></tr></table>',
    '<table><tr><th>一</th></tr><tr><td align="right">乙</td></tr></table>',
    '<table><tr><th>嵌套</th></tr><tr><td>'+simple+'</td></tr></table>'
  ]
  const source=[simple+merged,...complex,'末段'].join('\n\n')
  const sent=compactDeliveryTables(source)
  assert.ok(sent.startsWith('| 名称 | 值 |\n| --- | --- |\n| 甲 | 乙 |\n\n<table>'))
  assert.ok(sent.includes('<td colspan="2">甲</td>'))
  for(const block of complex)assert.ok(sent.includes(block))
  checkConvertedMarkdown(template(renderMarkdown(source,new Map())),sent)
})

test('Volcengine preflight counts compact Markdown instead of the imported editor markup',()=>{
  const table=legacyNotionGrid([['字段','说明'],['a_b','值']])
  const markdown='文'.repeat(99800)+'\n\n'+table
  assert.ok(markdown.length>100000)
  const article={title:'表格长度',body:'',markdown,targets:['volcengine']}
  assert.deepEqual(inspectArticle(article,article.targets).blocked,[])
  assert.equal(inspectArticle({...article,markdown:'文'.repeat(200)+markdown},article.targets).blocked.length,1)
})

test('51CTO sends compact references once and observes a late first receipt without a second write',async t=>{
  const messages=mockDeliveryWindow(t)
  const {extensionId}=await import('../../studio/src/extensionClient.ts')
  globalThis.location={origin:'chrome-extension://'+extensionId,pathname:'/index.html',protocol:'chrome-extension:'}
  let reads=0
  const url='https://blog.51cto.com/blogger/draft/123'
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['51cto'],deliveryJobs:true,quietDelivery:true,cachedPictures:true})
    if(m.type==='deliveryStatus')return reply(++reads<=4?{unknown:true}:{attempt:messages[0].attempt,result:{url}})
    messages.push(m)
    reply({accepted:true})
  }
  const pictures=Array.from({length:15},(_,i)=>'https://cdn.example.org/'+i+'.png')
  const savedPictures=new Map(pictures.map((src,i)=>[src,'/_linkgo/files/image/'+String(i).padStart(64,'0')]))
  const article={id:'cto-first',targets:['51cto'],title:'多图稿',savedPictures,
    body:'<p>正文</p>'+pictures.map(src=>'<p><img src="'+src+'"></p>').join('')}
  const task={id:'cto-first-job',created:1,article}
  await saveTask(task)
  const result=await deliver(task,'51cto')
  assert.equal(result?.state,'created',result?.message)
  assert.equal(result.url,url)
  assert.deepEqual(messages.map(m=>m.type),['deliveryStart'])
  assert.deepEqual(messages[0].images.map(img=>[img.cachedHash,img.source]),[...savedPictures.values()].map(key=>[key.slice(-64),'']))
  assert.equal(reads,5)
})

for(const mode of ['recover','missing','timeout'])test('51CTO shares one bounded read budget across mixed first responses: '+mode,async t=>{
  const calls=mockDeliveryWindow(t)
  const url='https://blog.51cto.com/blogger/draft/321'
  const task={id:'cto-mixed-'+mode,created:1,article:{id:'a',title:'测试',body:'<p>原文</p>',targets:['51cto']}}
  await saveTask(task)
  let now=0,reads=0,attempt
  const timer=globalThis.setTimeout
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    if(ms!==1000)return timer(fn,ms,...args)
    now+=ms
    queueMicrotask(fn)
  })
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['51cto'],deliveryJobs:true,quietDelivery:true})
    calls.push(m.type)
    if(m.type==='deliveryStart'){attempt=m.attempt;return reply({accepted:true})}
    reads++
    if(mode==='timeout'){now+=8000;return reply(undefined)}
    if(mode==='recover'&&reads===7)return reply({attempt,result:{url}})
    if(reads%3===1)return reply({unknown:true})
    if(reads%3===2)return reply(undefined)
    reply({attempt:'older',result:{error:'上次的错误'}})
  }
  await deliver(task,'51cto')
  const row=(await readTasks(task.id))[0]['51cto']
  assert.ok(attempt)
  assert.equal(reads,mode==='timeout'?3:7)
  assert.deepEqual(calls,['deliveryStart',...Array(reads).fill('deliveryStatus')])
  if(mode==='recover')assert.equal(row.url,url)
  else{
    assert.equal(row.reason,'receipt')
    assert.equal(row.receiptAttempt,attempt)
    assert.doesNotMatch(row.message,/上次的错误/)
  }
})

test('a reopened 51CTO job keeps its last progress through six misses, then accepts the original draft',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'cto-reopened',created:1,article:{id:'a',title:'测试',body:'<p>原文</p>',targets:['51cto']},
    '51cto':{state:'sending',attempt:'original'}}
  await saveTask(task)
  let now=0
  t.mock.method(Date,'now',()=>now)
  const url='https://blog.51cto.com/blogger/draft/321'
  const progress={percent:78,label:'上传图片 5/5'}
  const replies=[{progress},...Array(6).fill({unknown:true}),{attempt:'original',result:{url}}]
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m.type);reply(replies.shift())}
  const read=detachedReceiptReader(task,'51cto')
  const recent=[]
  const stop=pollReceipt(read,value=>recent.push(value),60000,'51cto','original')
  t.after(stop)
  for(let i=0;i<7;i++){
    now+=3500
    window.dispatchEvent(new window.Event('focus'))
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal((await readTasks(task.id))[0]['51cto'].state,'sending')
  }
  assert.deepEqual(recent,[progress])
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(async()=>assert.equal((await readTasks(task.id))[0]['51cto'].url,url))
  assert.deepEqual(calls,Array(8).fill('deliveryStatus'))
})

test('51CTO retains its queued attempt during a transient empty receipt on editor handoff',async t=>{
  const calls=mockDeliveryWindow(t)
  const {syncWaitingCto}=await import('../../studio/src/sendDraft.ts')
  const task={id:'waiting-handoff',created:1,article:{id:'a',title:'测试',body:'<p>原文</p>',targets:['51cto']},
    '51cto':{state:'waitingEditor',attempt:'original',message:'等待'}}
  await saveTask(task)
  const url='https://blog.51cto.com/blogger/draft/123'
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    calls.push(m.type)
    reply(calls.length<=4?{unknown:true}:{attempt:'original',result:{url}})
  }
  await syncWaitingCto(task)
  assert.deepEqual(calls,Array(5).fill('deliveryStatus'))
  assert.equal((await readTasks(task.id))[0]['51cto'].url,url)
})

test('51CTO sends a legacy Notion table as editable Markdown without touching the article or code examples',async t=>{
  const messages=mockDeliveryWindow(t)
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['51cto'],deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url:'https://blog.51cto.com/blogger/draft/123'}})
    messages.push(m)
    reply({accepted:true})
  }
  const rows=[['编号','面积 / 平方米','房龄 / 年','距地铁 / 公里','成交价 / 万元'],['1','88','6','0.4','420'],['2','120','12','','550']]
  const table=legacyNotionGrid(rows)
  const code='~~~html\n<table><tr><td>示例</td></tr></table>\n~~~'
  const markdown=['### 1.1.1 样本、特征与标签','估价时已知哪些字段？',table,code,'###### 结束'].join('\n\n')
  const article={id:'cto-table',targets:['51cto'],title:'数据表示',body:renderMarkdown(markdown,new Map()),markdown}
  const task={id:'cto-table-job',created:1,article}
  await saveTask(task)
  const result=await deliver(task,'51cto')
  assert.equal(result?.state,'created',result?.message)
  const job=messages.find(m=>m.type==='deliveryStart')
  const {saveCtoDraft}=await import('../../extension/save51cto.js')
  let submitted
  const save=runInContext('('+saveCtoDraft.toString()+')',createContext({
    location:new URL('https://blog.51cto.com/blogger/publish'),URLSearchParams,AbortSignal,
    document:{querySelector:s=>s.startsWith('meta')?{content:'test'}:{maxLength:100}},
    fetch:async(path,{body})=>{
      assert.equal(path,'/blogger/draft')
      submitted=body.get('content')
      return Response.json({status:1,data:{did:'123'}})
    }
  }))
  const saved=await save('save',job.title,job.markdown,'')
  assert.equal(saved.url,'https://blog.51cto.com/blogger/draft/123')
  assert.equal(submitted,job.markdown)
  assert.ok(submitted.includes(code))
  assert.doesNotMatch(submitted.replace(code,''),/notion-table|<table|<div/)
  assert.ok(job.markdown.includes('| 编号 | 面积 / 平方米 | 房龄 / 年 | 距地铁 / 公里 | 成交价 / 万元 |\n| --- | --- | --- | --- | --- |'))
  const sent=template(renderMarkdown(submitted,new Map()))
  assert.deepEqual([...sent.querySelectorAll('tr')].map(row=>[...row.cells].map(c=>c.textContent)),rows)
  assert.equal(sent.querySelector('h6').textContent,'结束')
  assert.equal((await readTasks(task.id))[0].article.markdown,markdown)
  assert.equal(distributionMarkdown(markdown,article.body),markdown)
})

test('51CTO retains rich cells, literal pipes, image markers and native tables',()=>{
  const native='| 原表 |\n| --- |\n| 原值 |'
  const html='<table><tr><td>编号</td><td>链接</td></tr><tr><td><strong>北桥</strong> | <code>x_y</code></td><td><a href="https://example.org/doc">参考</a></td></tr></table>'
  const other='<table><tr><th>图例</th></tr><tr><td><img alt="测试图" src="linkgoasset123"></td></tr></table>'
  const source=[native,html,other,'末段'].join('\n\n')
  const doc=template(renderMarkdown(source,new Map()))
  const md=ctoMarkdown(source,doc)
  assert.doesNotMatch(md,/<table|<td|<img/)
  assert.ok(md.startsWith(native))
  checkConvertedMarkdown(doc,md)
  const sent=template(renderMarkdown(md,new Map()))
  assert.equal(sent.querySelectorAll('table').length,3)
  assert.equal(sent.querySelector('strong').textContent,'北桥')
  assert.equal(sent.querySelector('code').textContent,'x_y')
  assert.equal(sent.querySelector('img').getAttribute('src'),'linkgoasset123')
})

test('51CTO keeps adjacent tables separate and protects inline examples and formulas',()=>{
  const table='<table><tbody><tr><th>特征</th><th>值</th></tr><tr><td>$x_i$</td><td>0.4</td></tr></tbody></table>'
  const sample='`<table>示例</table>`'
  const source=[sample,'前一段\n'+table+table,'下一段'].join('\n\n')
  const doc=template(renderMarkdown(source,new Map()))
  const md=ctoMarkdown(source,doc)
  assert.ok(md.includes(sample))
  assert.match(md,/前一段\n\n\| 特征/)
  assert.ok(md.includes('$x_i$'))
  assert.equal(template(renderMarkdown(md,new Map())).querySelectorAll('table').length,2)
  checkConvertedMarkdown(doc,md)
})

test('51CTO expands merged cells without shifting or repeating content',()=>{
  const html='<table><tr><th>名称</th><th>数量</th></tr><tr><td colspan="2"><p>暂缺</p><p>待复核</p></td></tr></table>'
  const doc=template(html)
  const md=ctoMarkdown(html,doc)
  checkConvertedMarkdown(doc,md)
  assert.equal(md,'| 名称 | 数量 |\n| --- | --- |\n| 暂缺 / 待复核 |  |')
})

test('Notion table handles stay out of editable Markdown and column alignment survives delivery',async()=>{
  const cell=(tag,value,align='')=>'<'+tag+'><div class="notion-table-cell">'+
    '<div class="notion-table-cell-text content-editable-leaf-rtl notranslate" style="text-align:'+align+'">'+value+'</div>'+
    '<div><div></div></div><div class="notion-simple-table-selector"></div><div class="notion-simple-table-selector"></div></div></'+tag+'>'
  const html='<h2>采样</h2><table><tbody><tr class="notion-table-row">'+cell('th','项目')+cell('th','数量','right')+
    '</tr><tr class="notion-table-row">'+cell('td','北桥 | 路口')+cell('td','12','right')+
    '</tr><tr class="notion-table-row">'+cell('td','南桥')+cell('td','','right')+'</tr></tbody></table><p>记录结束</p>'
  const content={html,source:{url:'https://www.notion.so/'+'c'.repeat(32),platform:'notion'},count:0,title:'路口'}
  const draft=await prepareImport(content,'notion-table',new Map(),()=>{},new AbortController().signal)
  for(const markdown of [draft.markdown,pastedMarkdown(html,undefined,undefined,true),distributionMarkdown(undefined,draft.body)]){
    assert.doesNotMatch(markdown,/notion-|<table|<div/)
    assert.ok(markdown.includes('| 项目 | 数量 |\n| --- | ---: |\n| 北桥 \\| 路口 | 12 |'))
    const doc=template(renderMarkdown(markdown,new Map()))
    assert.deepEqual([...doc.querySelectorAll('th,td')].map(el=>el.textContent),['项目','数量','北桥 | 路口','12','南桥',''])
    assert.equal(doc.querySelector('td:last-child').getAttribute('align'),'right')
    assert.equal(doc.querySelector('p').textContent,'记录结束')
  }
})

test('rich clipboard tables preserve merged cells, prose beside Notion leaves, formulas, inline code and repeated images',()=>{
  const html='<table><tr class="notion-table-row"><th>测点</th><th>数据</th></tr>'+
    '<tr><td rowspan="2"><div class="notion-table-cell"><div class="notion-table-cell-text">甲</div>'+
    '<div>乙</div><div class="notion-simple-table-selector"></div></div></td>'+
    '<td><strong>重点</strong><code>a_b</code><img src="'+local+'" alt="图一"></td></tr>'+
    '<tr><td><span data-tex="x_i"></span><br><a href="/guide">链接</a></td></tr></table>'+
    '<p>第二次<img src="'+local+'" alt="图二"></p>'
  const markdown=pastedMarkdown(html,csdn,undefined,true)
  assert.doesNotMatch(markdown,/notion-simple-table-selector|notion-table-row/)
  assert.match(markdown,/<table>/)
  const body=renderMarkdown(markdown,new Map())
  const sent=distributionMarkdown(markdown,body.replaceAll(local,'linkgoasset123'))
  const doc=template(renderMarkdown(sent,new Map()))
  assert.equal(doc.querySelector('td').rowSpan,2)
  assert.deepEqual([...doc.querySelectorAll('td:first-child > div > div')].map(el=>el.textContent),['甲','乙'])
  assert.equal(doc.querySelector('code').textContent,'a_b')
  assert.equal(doc.querySelector('strong').textContent,'重点')
  assert.equal(doc.querySelector('a').getAttribute('href'),'https://blog.csdn.net/guide')
  assert.match(sent,/\$x_i\$/)
  assert.deepEqual([...doc.querySelectorAll('img')].map(el=>[el.alt,el.getAttribute('src')]),[['图一','linkgoasset123'],['图二','linkgoasset123']])
})

test('multi-block link cards keep the destination on every line through CSDN import, paste and marker replacement',async()=>{
  const card='<a href="/guide/read?q=1&amp;v=2"><div><img src="https://i-blog.csdnimg.cn/direct/cover.png" alt="封面"></div>'+
    '<section><h3>项目资料</h3><p><strong>说明</strong>与<code>run()</code></p></section></a>'
  const html='<p>上文</p>'+card+'<p>下文</p>'
  const captured=capture(csdn,'<h1 id="articleContentId">项目介绍</h1><div id="article_content"><div id="content_views">'+html+'</div></div>')
  const draft=await prepare(captured,async()=>local)
  const pasted=pastedMarkdown(html,csdn,undefined,true)
  for(const source of [pasted,draft.markdown]){
    const body=template(renderMarkdown(source,new Map()))
    body.querySelector('img').setAttribute('src','linkgoasset123')
    const container=document.createElement('template')
    container.content.append(body.cloneNode(true))
    const outgoing=distributionMarkdown(source,container)
    checkConvertedMarkdown(body,outgoing)
    const doc=template(renderMarkdown(outgoing,new Map()))
    const href='https://blog.csdn.net/guide/read?q=1&v=2'
    assert.equal(doc.querySelector('img').closest('a').getAttribute('href'),href)
    assert.equal(doc.querySelector('h3 a').textContent,'项目资料')
    assert.equal(doc.querySelector('code').closest('a').getAttribute('href'),href)
    assert.equal(doc.querySelector('strong').textContent,'说明')
    assert.equal(doc.querySelectorAll('a').length,3)
    assert.equal(doc.textContent.replace(/\s/g,''),'上文项目资料说明与run()下文')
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

test('a quota failure stops the other article workers before a retry can see stale files',async()=>{
  const article=capture(wechat,'<h1 id="activity-name">图集</h1><div id="js_content">'+Array.from({length:12},(_,n)=>'<img data-src="https://mmbiz.qpic.cn/s/'+n+'">').join('')+'</div>')
  const completed=new Map(),workers=[],progress=[]
  const gate=Promise.withResolvers()
  const save=async(src,signal)=>{
    workers.push(signal)
    if(src.endsWith('/0'))throw new DOMException('full','QuotaExceededError')
    await gate.promise
    return 'old'
  }
  await assert.rejects(prepareImport(article,'quota',completed,s=>progress.push(s),new AbortController().signal,save),/存储空间不足/)
  assert.equal(workers.length,4)
  assert.ok(workers.every(signal=>signal.aborted))
  const retry=await prepare(article,async()=>local,completed)
  gate.resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(progress.length,1)
  assert.equal(completed.size,12)
  assert.deepEqual([...new Set(completed.values())],[local])
  assert.equal(template(retry.body).querySelectorAll('img').length,12)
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

test('clipboard code preserves rows, indentation, blank lines, languages and the following heading',()=>{
  const html='<pre data-lang="python"><button>复制</button><span>if ok:</span><br><br>&nbsp;   print("$x$")</pre>'+
    '<pre><code class="language-c#">int x = 1;</code><code><br></code><code>return x;</code></pre>'+
    '<pre class="lang-ts"><code><div>let a = 1</div><div><br></div><div>  a++</div></code></pre>'+
    '<pre><code class="language-js"><ol><li>const s = 1</li><li><br></li><li>    f(s)</li></ol></code></pre>'+
    '<pre><code>one<br>two<span class="line-numbers-rows">1 2</span></code></pre><h4>下一节</h4>'
  const source=pastedMarkdown(html)
  const body=template(renderMarkdown(source,new Map()))
  assert.deepEqual([...body.querySelectorAll('pre > code')].map(code=>[code.className,code.textContent]),[
    ['language-python','if ok:\n\n    print("$x$")'],['language-c#','int x = 1;\n\nreturn x;'],
    ['language-ts','let a = 1\n\n  a++'],['language-js','const s = 1\n\n    f(s)'],['','one\ntwo']
  ])
  assert.equal(body.querySelector('h4').textContent,'下一节')
  assert.equal(body.querySelector('pre .math-inline'),null)
})

test('desktop inline styles survive paste without duplicate emphasis, raw CSS or link decoration',()=>{
  const source=pastedMarkdown('<p><span style="font-weight:700;color:red">重要</span> '+
    '<span style="font-style:italic">补充</span> <span style="text-decoration:underline">下划线</span> '+
    '<strong><span style="font-weight:bold">单层</span></strong> <a href="https://example.org"><span style="text-decoration:underline">链接</span></a> '+
    '<span style="font-family:monospace">a_b</span> <span style="text-decoration-line:line-through">删除</span></p>')
  const body=template(renderMarkdown(source,new Map()))
  assert.equal(body.querySelector('strong strong,a u,[style]'),null)
  for(const [selector,text] of [['strong','重要'],['em','补充'],['u','下划线'],['a','链接'],['code','a_b'],['del','删除']])
    assert.equal(body.querySelector(selector)?.textContent,text)
})

test('clipboard task lists keep completion, rich labels and nesting after paste',()=>{
  const html='<ul><li><input type="checkbox" checked> 本地校对<ul><li><input type="checkbox"> 核对原文</li></ul></li>'+
    '<li><span role="checkbox" aria-checked="true"><strong>保留标签</strong></span></li></ul>'
  const source=pastedMarkdown(html)
  const doc=template(renderMarkdown(source,new Map()))
  assert.deepEqual([...doc.querySelectorAll('.md-check')].map(node=>node.textContent.trim()),['☑','☐','☑'])
  assert.match(doc.querySelector('li li').textContent,/核对原文/)
  assert.equal(doc.querySelector('strong').textContent,'保留标签')
  assert.equal(doc.querySelector('input'),null)
})

test('clipboard applies the 24 MiB limit to decoded raster bytes even with folded Base64',async()=>{
  const limit=24*1024*1024
  for(const over of [false,true]){
    const owned=document.createElement('template')
    owned.innerHTML='<p>甲<img>乙</p>'
    // Build the attribute directly so the HTML parser need not tokenize 32 MiB.
    const block='AAAA'.repeat(1024)
    const payload=(block+'\r\n').repeat(limit/3072)+(over?'AQ==':'')
    owned.content.querySelector('img').setAttribute('src','data:image/png;base64,'+payload)
    const paste=clipboardImages(owned,[])
    let saved=0
    const {missing}=await paste(new AbortController().signal,()=>{},async file=>{
      saved=file.size
      return '/_linkgo/files/image/123'
    })
    assert.equal(missing,Number(over))
    assert.equal(saved,over?0:limit)
  }
})

test('clipboard uses exact CID filenames before order and keeps missing attachment positions',async()=>{
  const owned=document.createElement('template')
  owned.innerHTML='<p>甲<img src="cid:image001.png@id">乙<img src="cid:other@id">丙<img src="cid:image001.png@id"></p>'
  const file=new File(['value'],'image001.png',{type:'image/png'})
  const paste=clipboardImages(owned,[file])
  let count=0
  const {source,missing}=await paste(new AbortController().signal,()=>{},async f=>{
    count++
    assert.equal(f,file)
    return '/_linkgo/files/image/123'
  })
  assert.equal(count,1)
  assert.equal(missing,1)
  assert.equal(owned.content.querySelector('img').getAttribute('src'),'/_linkgo/files/image/123')
  assert.match(source,/甲.*123.*乙〔图片未导入〕丙.*123/)
})

test('clipboard resolves lazy originals, responsive images and embedded fallbacks without retaining desktop URLs',async()=>{
  const html='<img data-lazy-src="/photo.png" src="data:image/gif;base64,QQ==">'+
    '<img srcset="//example.org/responsive.webp 1x, //example.org/big.webp 2x" src="blob:old">'+
    '<img data-original="file:///private/screen.png" src="data:image/png;base64,QQ==">'+
    '<img data-url="https://example.org/b.png" src="about:blank">'+
    '<a href="https://who:secret@example.org">文字</a>'
  const paste=clipboardImages(html,[],'https://example.org/reference')
  let calls=0
  const {source,missing}=await paste(new AbortController().signal,()=>{},async file=>{
    calls++
    assert.equal(file.type,'image/png')
    return '/_linkgo/files/image/abc'
  })
  assert.equal(missing,0)
  assert.equal(calls,1)
  assert.doesNotMatch(source,/secret|file:|blob:|about:|data:image/)
  assert.deepEqual(inspectBody(renderMarkdown(source,new Map())).pictures,[
    'https://example.org/photo.png','https://example.org/responsive.webp','/_linkgo/files/image/abc','https://example.org/b.png'
  ])
})

test('mixed clipboard keeps paragraphs, captions and formula sources with local and public pictures in order',async()=>{
  const html='<h2>试验记录</h2><p>正文 <img src="cid:second.png" alt="标记"> 后半段</p>'+
    '<figure><a href="file:///private/1"><img src="file:///private/%E5%9B%BE.png"></a><figcaption>图注</figcaption></figure>'+
    '<p><img data-tex="x^2" src="blob:math"><img src="data:image/png;base64,QQ=="></p>'+
    '<img src="data:image/png;base64,QQ=="><img src="blob:preview" data-original="https://example.org/a.png">'+
    '<pre><code>console.log(1)</code></pre>'
  const file=(name,data)=>new File([data],name,{type:'image/png'})
  const paste=clipboardImages(html,[file('图.png','1'),file('second.png','2')])
  const progress=[],writes=[]
  const {source,missing}=await paste(new AbortController().signal,(...p)=>progress.push(p),async f=>{
    const value=await f.text()
    writes.push(value)
    return '/_linkgo/files/image/'+value
  })
  assert.equal(missing,0)
  assert.deepEqual(writes.sort(),['1','2','A'])
  assert.deepEqual(progress,Array.from({length:5},(_,i)=>[i,4]))
  assert.doesNotMatch(source,/file:|blob:|cid:|data:image|private/)
  assert.match(source,/## 试验记录[\s\S]*正文.*标记.*后半段[\s\S]*图注[\s\S]*\$x\^2\$[\s\S]*console.log\(1\)/)
  const body=renderMarkdown(source,new Map())
  assert.deepEqual(inspectBody(body).pictures,['2','1','A','A'].map(x=>'/_linkgo/files/image/'+x).concat('https://example.org/a.png'))
  assert.equal(clipboardImages('<img src="https://example.org/ok.png">',[]),undefined)
  assert.equal(clipboardImages('<img data-latex="y" src="cid:unused">',[]),undefined)
})

test('incomplete clipboard blocks distribution at each gap and ignores code examples',async()=>{
  const paste=clipboardImages('<p>前<img src="file:///user/personal.png">中<img src="cid:missing">后</p>'+
    '<p><code>〔图片未导入〕</code><img src="data:image/png;base64,%%%"></p>',[new File(['1'],'other.png',{type:'image/png'})])
  const {source,missing}=await paste(new AbortController().signal,()=>{},async()=>assert.fail())
  assert.equal(missing,3)
  assert.match(source,/前〔图片未导入〕中〔图片未导入〕后/)
  assert.doesNotMatch(source,/personal|file:|cid:|data:image/)
  const body=renderMarkdown(source,new Map())
  const result=inspectArticle({title:'标题',body},['csdn'])
  assert.match(result.blocked[0].message,/3 处粘贴/)
  assert.deepEqual(result.allowed,[])
  assert.equal(inspectBody('<code>〔图片未导入〕</code>').missingClipboard,0)
})

test('mixed clipboard storage failure and late cancellation do not insert partial results',async()=>{
  const paste=()=>clipboardImages('<p>文字<img src="cid:img"></p>',[new File(['1'],'img',{type:'image/png'})])
  const control=new AbortController()
  const quota=new DOMException('空间不足','QuotaExceededError')
  await assert.rejects(paste()(control.signal,()=>{},async()=>{throw quota}),error=>error===quota)
  const progress=[]
  await assert.rejects(paste()(control.signal,n=>progress.push(n),async()=>{
    control.abort()
    return '/_linkgo/files/image/1'
  }),{name:'AbortError'})
  assert.deepEqual(progress,[0])
})

test('Notion task controls keep nested labels and text links after clipboard conversion',async()=>{
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  const html='<div class="notion-page"><div class="notion-to_do-block">'+
    '<span role="checkbox" aria-checked="true"><strong>图文</strong> <a href="https://example.org/items">校对</a></span></div>'+
    '<div class="notion-to_do-block"><div class="checkbox-off"></div><div><p>待检查</p></div></div></div>'
  const work=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files:[]})
  const {source}=await work(new AbortController().signal,()=>{})
  const body=template(renderMarkdown(source,new Map()))
  assert.deepEqual([...body.querySelectorAll('.md-check')].map(node=>node.textContent),['☑','☐'])
  assert.equal(body.querySelector('strong').textContent,'图文')
  assert.equal(body.querySelector('a').href,'https://example.org/items')
  assert.equal(body.textContent.replace(/\s/g,''),'☑图文校对☐待检查')
})

test('Notion clipboard pairs repeated filenames with their own bytes, preserving caption and image order',async t=>{
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const service={controller:{scriptURL:window.location.origin+'/article-files.js'}}
  const entries=new Map()
  const cache={match:async key=>entries.get(key),put:async (key,value)=>{entries.set(key,value)}}
  for(const [target,key,value] of [[navigator,'serviceWorker',service],[globalThis,'location',window.location],
    [globalThis,'caches',{open:async()=>cache}]]){
    const previous=Object.getOwnPropertyDescriptor(target,key)
    Object.defineProperty(target,key,{value,configurable:true})
    t.after(()=>previous?Object.defineProperty(target,key,previous):Reflect.deleteProperty(target,key))
  }
  const file=(value,name='image.png')=>new File([value],name,{type:'image/png'})
  const first=file('first'),second=file('second'),third=file('third','末图.png')
  const [one,two,three]=await Promise.all([first,second,third].map(imagePath))
  const paste=async(urls,files)=>{
    const html='<div class="notion-page">'+urls.map((u,i)=>'<p>位置 '+i+'</p><img src="'+u+'" alt="图'+i+'">').join('')+'</div>'
    const parse=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files})
    const {source,failed}=await parse(new AbortController().signal,()=>{})
    assert.equal(failed,0)
    const body=template(renderMarkdown(source,new Map()))
    assert.deepEqual([...body.querySelectorAll('img')].map(img=>img.alt),urls.map((_,i)=>'图'+i))
    return [...body.querySelectorAll('img')].map(img=>img.getAttribute('src'))
  }
  const a='https://file.notion.so/a/image.png?download=1',b='https://file.notion.so/b/image.png'
  const c='attachment:11111111-2222-3333-4444-555555555555:末图.png'
  assert.deepEqual(await paste([a,b,c],[third,first,second]),[one,two,three])
  assert.deepEqual(await paste([a,c,a],[third,first]),[one,three,one])
  assert.deepEqual(await paste(['blob:unknown',c],[third,second]),[two,three])
  assert.equal(entries.size,3)
  const selection=html=>notionPaste({types:['text/html','text/plain'],getData:key=>key==='text/html'?'<div class="notion-page">'+html+'</div>':key==='text/plain'?'不可导入隐藏文字':'',files:[first,second]})
  const selected=selection('<div hidden>隐藏文字<img src="'+a+'"></div><p>可见<a href="https://example.org/article"><img src="'+b+'" alt="可见图"></a></p>')
  const visible=await selected(new AbortController().signal,()=>{})
  const shown=template(renderMarkdown(visible.source,new Map()))
  assert.deepEqual([...shown.querySelectorAll('img')].map(img=>img.getAttribute('src')),[two])
  assert.equal(shown.querySelector('a')?.getAttribute('href'),'https://example.org/article')
  assert.doesNotMatch(visible.source,/隐藏/)
  const hidden=selection('<p style="display:none">隐藏文字<img src="'+a+'"><img src="'+b+'"></p>')
  await assert.rejects(hidden(new AbortController().signal,()=>{}),/隐藏/)
  assert.equal(entries.size,3)
  const preview='<mjx-container><img src="blob:preview"><math><mi>x</mi></math></mjx-container>'
  for(const keep of [true,false]){
    const html='<div class="notion-page"><p>公式'+preview+'后'+(keep?'<img src="blob:real" alt="配图">':'')+'结尾</p></div>'
    const files=[new File(['preview'],'image.png',{type:'image/png'}),...keep?[second]:[]]
    const work=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files})
    const {source,failed}=await work(new AbortController().signal,()=>{})
    assert.equal(failed,0)
    const body=template(renderMarkdown(source,new Map()))
    assert.equal(body.textContent.trim(),'公式$x$后结尾')
    assert.deepEqual([...body.querySelectorAll('img')].map(img=>img.getAttribute('src')),keep?[two]:[])
    assert.equal(entries.size,3)
  }
  const type='web text/_notion-blocks-v3-local'
  const image=(id,title)=>({value:{id,type:'image',properties:{caption:[[title]]}}})
  const block={b:image('b','图注乙'),a:image('a','图注甲'),math:{value:{type:'equation',id:'math',properties:{title:[['x_i']]}}}}
  for(const math of [false,true]){
    const blocks=(math?['a','math','b']:['a','b']).map((blockId,i)=>i?{blockId}:{blockId,blockSubtree:{block}})
    // HTML thumbnails and the clipboard file list follow their own original order.
    const html='<figure data-block-id="b"><a href="'+b+'"><img src="'+b+'"></a></figure>'+(math?preview:'')+
      '<figure data-block-id="a"><a href="https://example.org/read"><img src="'+a+'"></a></figure>'
    const files=[second,...math?[file('preview')]:[],first]
    const values={[type]:JSON.stringify({blocks}),'text/html':html}
    const work=notionPaste({types:Object.keys(values),getData:key=>values[key]||'',files})
    const {source,failed}=await work(new AbortController().signal,()=>{})
    assert.equal(failed,0,source)
    const body=template(renderMarkdown(source,new Map()))
    assert.deepEqual([...body.querySelectorAll('img')].map(img=>img.getAttribute('src')),[one,two],source)
    assert.deepEqual([...body.querySelectorAll('a')].map(el=>el.getAttribute('href')),['https://example.org/read'])
    for(const img of body.querySelectorAll('img'))img.replaceWith('['+img.alt+']')
    assert.equal(body.textContent.replace(/\s/g,''),'[图注甲]图注甲'+(math?'$$x_i$$':'')+'[图注乙]图注乙')
    assert.equal(entries.size,3)
  }
  cache.put=async()=>{throw new DOMException('full','QuotaExceededError')}
  await assert.rejects(paste([a],[file('new')]),{name:'QuotaExceededError'})
})

test('failed Notion downloads leave a visible gap without retaining a signed link or blocking public images',async t=>{
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:403}))
  const signed='https://file.notion.so/f/a.png?X-Amz-Signature=temporary'
  const stable='https://example.org/diagram.png?size=larger'
  const html='<div class="notion-page"><p>开头</p><a href="'+signed+'"><img alt="图甲" src="'+signed+'"></a>'+
    '<p>图注甲</p><img alt="图乙" src="'+stable+'"><p>结尾</p></div>'
  const paste=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files:[]})
  const result=await paste(new AbortController().signal,()=>{})
  assert.equal(result.failed,2)
  assert.doesNotMatch(result.source,/Signature|temporary|file\.notion\.so/)
  const body=renderMarkdown(result.source,new Map())
  assert.match(template(body).textContent,/开头[\s\S]*〔Notion 图片未导入：图甲〕[\s\S]*图注甲[\s\S]*结尾/)
  assert.deepEqual(inspectBody(body).pictures,[stable])
  assert.equal(inspectBody(body).missingNotion,1)
})

test('image imports refill free slots, cancel queued files and ignore work completed after cancellation',async()=>{
  const {importImages}=await import('../../studio/src/importImages.ts')
  const tasks=Array.from({length:8},()=>Promise.withResolvers())
  const started=[],progress=[]
  const abort=new AbortController()
  const result=importImages(tasks,abort.signal,async item=>{
    started.push(item)
    await item.promise
  },n=>progress.push(n))
  assert.deepEqual(started,tasks.slice(0,4))
  tasks[2].resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(started,tasks.slice(0,5))
  abort.abort()
  tasks.forEach(item=>item.resolve())
  await assert.rejects(result,{name:'AbortError'})
  assert.equal(started.length,5)
  assert.deepEqual(progress,[0,1])
})

test('preflight catches missing Notion images without blocking code samples',()=>{
  const sample='<pre><code>〔Notion 图片未导入〕</code></pre>'
  const article={title:'测试',body:sample+'<p>〔Notion 图片未导入：图一〕〔Notion 图片未导入〕</p>'}
  const report=inspectArticle(article,['csdn','juejin'])
  assert.deepEqual(report.allowed,[])
  assert.match(report.blocked[0].message,/2 张 Notion 图片/)
  assert.deepEqual(inspectArticle({...article,body:sample},['csdn']).allowed,['csdn'])
})

test('excerpt length adjustments are shown before dispatch and only affect the matching platforms',()=>{
  const draft={title:'测量结果',body:'<p>正文</p>',excerpt:'文'.repeat(121)}
  const selected=['juejin','wechat','csdn','douyin','huawei','baijiahao']
  const plan=inspectArticle(draft,selected)
  assert.deepEqual(plan.allowed,selected)
  assert.deepEqual(plan.changes.map(item=>[item.platform,Number(item.message.match(/\d+/)[0])]),[
    ['juejin',100],['wechat',120],['douyin',30]
  ])
  assert.equal(draft.excerpt.length,121)
  assert.deepEqual(inspectArticle({...draft,excerpt:'   '},selected).changes,[])
})

test('preflight separates platform limits from all-platform media errors, preserving target order',()=>{
  const selected=['csdn','toutiao','douyin','huawei','volcengine','primebot']
  const article={title:'旅'.repeat(51),excerpt:'文'.repeat(201),body:'<h3>标题</h3><p>说明</p>'}
  const report=inspectArticle(article,selected)
  assert.deepEqual(report.allowed,['csdn','huawei','primebot'])
  assert.equal(report.blocked.length,3)
  assert.deepEqual(report.changes,[{platform:'huawei',message:'简介将保留前 200 个字'}])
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

test('preflight follows the outgoing Markdown even when a restored HTML preview is stale',()=>{
  const draft={title:'新版',body:'<p>旧版</p><img src="/old.png">',markdown:'正文\n\n![图](https://example.org/new.png)'}
  const inspect=markdown=>inspectArticle({...draft,markdown},['csdn'])
  assert.deepEqual(inspect(draft.markdown).pictures,['https://example.org/new.png'])
  assert.match(inspect('正文\n\n〔图片未导入〕').blocked[0].message,/图片未导入/)
  assert.deepEqual(inspect('正文').pictures,[])
  assert.deepEqual(inspect('').allowed,[])
  assert.deepEqual(inspect('~~~\n〔图片未导入〕\n~~~').allowed,['csdn'])
})

test('invisible editor placeholders do not satisfy title or body rules and inline joiners are preserved',()=>{
  const blank='\u200b\u2060\u200f\ufeff'
  const article={title:'👩‍💻',body:'<p>'+blank+'</p>'}
  assert.deepEqual(inspectArticle(article,['juejin']).allowed,[])
  article.body+='<img src="/img.png">'
  assert.deepEqual(inspectArticle(article,['juejin','douyin','x']).allowed,['juejin'])
  article.body+='<p>👩‍💻</p>'
  assert.deepEqual(inspectArticle({...article,title:blank},['juejin']).allowed,[])
  article.variants={x:{title:blank}}
  assert.deepEqual(inspectArticle(article,['juejin','douyin','x']).allowed,['juejin','douyin'])
})

test('body limits use platform counting rules and leave unrelated targets available',()=>{
  const targets=['douyin','volcengine','csdn']
  const inspect=text=>inspectArticle({title:'边界',body:'<p>'+text+'</p>',markdown:text},targets)
  assert.deepEqual(inspect('🌏'.repeat(20000)).allowed,targets)
  assert.deepEqual(inspect('🌏'.repeat(20000)+'字').allowed,['volcengine','csdn'])
  assert.deepEqual(inspect('文'.repeat(100000)).allowed,['volcengine','csdn'])
  const large=inspect('文'.repeat(100001))
  assert.deepEqual(large.allowed,['csdn'])
  assert.match(large.blocked[1].message,/100001/)
  const code=inspectArticle({title:'代码',body:'<pre>'+('行\n'.repeat(10001))+'</pre>'},['douyin'])
  assert.deepEqual(code.allowed,['douyin'])
  assert.match(code.changes[0].message,/转换/)
})

test('Volcengine counts the actual first-image prefix and markers, never the embedded image bytes',()=>{
  const cover='data:image/png;base64,'+'a'.repeat(101000)
  const body='<p><img src="'+cover+'"></p><p>正文</p>'
  const inspect=(markdown,cover)=>inspectArticle({title:'封面',body,markdown,cover},['volcengine','juejin'])
  const markdown='![]('+cover+')\n\n'+'文'.repeat(99950)
  assert.deepEqual(inspect(markdown,cover).allowed,['volcengine','juejin'])
  assert.deepEqual(inspect(markdown,'https://example.org/cover.png').allowed,['juejin'])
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

test('a failed final probe invalidates only that address in the preview cache',async()=>{
  const reads=[]
  const check=createPictureCheck(async src=>{reads.push(src);return reads.length<=2})
  const {signal}=new AbortController()
  const urls=['https://example.org/a','https://example.org/b']
  assert.deepEqual(await check(urls,signal),[])
  check.invalidate([urls[1]])
  assert.deepEqual(await check(urls,signal),[urls[1]])
  assert.deepEqual(reads,[...urls,urls[1]])
})

test('task image repair uses snapshot order, checks local files only and shares concurrent retries',async()=>{
  const first='/_linkgo/files/image/'+'a'.repeat(64)
  const last='/_linkgo/files/image/'+'b'.repeat(64)
  const snapshot=Object.freeze({
    body:'<p>旧版预览</p>',cover:first,
    markdown:['![](https://example.org/remote.png)','![]('+first+')','![]('+last+')','![]('+first+')','`![]('+local+')`'].join('\n\n')
  })
  const files=new Set()
  const probes=[]
  const scan=createTaskPictureCheck(snapshot,(sources,signal)=>checkPictures(sources,signal,async src=>{
    probes.push(src)
    return files.has(src)
  }))
  const {signal}=new AbortController()
  const [one,two]=await Promise.all([scan(signal),scan(signal)])
  assert.equal(one,two)
  assert.deepEqual(probes,[first,last])
  assert.deepEqual(one.problems,['正文第 2、3、4 张图片无法读取','封面图片无法读取'])
  files.add(first)
  assert.deepEqual((await scan(signal)).problems,['正文第 3 张图片无法读取'])
  files.add(last)
  assert.deepEqual((await scan(signal)).failed,[])
  files.delete(first)
  assert.deepEqual((await scan(signal)).problems,['正文第 2、4 张图片无法读取','封面图片无法读取'])
})

test('task picture checks skip remote-only manuscripts and stop on navigation even after the last read',async()=>{
  const remote=createTaskPictureCheck({body:'<p><img src="https://example.org/p.png"></p>'},()=>assert.fail())
  assert.deepEqual(await remote(controller.signal),{failed:[],problems:[]})
  const cancel=new AbortController()
  const scan=createTaskPictureCheck({cover:local,body:'<p>正文</p>'},async sources=>{
    assert.deepEqual(sources,[local])
    cancel.abort()
    return []
  })
  await assert.rejects(scan(cancel.signal),{name:'AbortError'})
  await assert.rejects(scan(cancel.signal),{name:'AbortError'})
})

test('InfoQ and Xiaohongshu expose static bitmap conversion without flattening animated AVIF',()=>{
  const plan={blocked:[],changes:[],pictures:['a','b','a'],allowed:['infoq','xiaohongshu','csdn']}
  const info={bytes:700,width:129,height:120}
  const images=new Map([['a',{...info,type:'image/bmp'}],['b',{...info,type:'image/avif'}]])
  const report=inspectPictureChanges(plan,undefined,images)
  assert.deepEqual(report.allowed,plan.allowed)
  assert.deepEqual(report.changes.map(item=>item.platform),['infoq','xiaohongshu'])
  for(const item of report.changes)assert.match(item.message,/第 1、2、3 张图片.*PNG/)
  images.get('b').animated=true
  const animation=inspectPictureChanges(plan,undefined,images)
  assert.deepEqual(animation.allowed,['csdn'])
  assert.deepEqual(animation.changes,[])
  for(const item of animation.blocked)assert.match(item.message,/第 2 张图片.*动画/)
  images.get('b').type='image/webp'
  assert.deepEqual(inspectPictureChanges(plan,undefined,images).blocked,[])
})

test('image preflight reports exact positions and applies the correct per-platform upload budget',()=>{
  const mb=1024*1024
  const png={type:'image/png',bytes:4*mb,width:800,height:600}
  const plan={blocked:[],changes:[],pictures:['big','small','big'],allowed:['tencent','primebot','oschina','volcengine','douyin','x','csdn']}
  const report=inspectPictureChanges(plan,'big',new Map([['big',png],['small',{...png,width:90,bytes:3000}]]))
  assert.deepEqual(report.blocked,[])
  assert.deepEqual(report.changes.map(i=>i.platform),['tencent','primebot','douyin'])
  assert.match(report.changes[0].message,/第 1、3 张图片和封面.*3 MB.*JPEG/)
  assert.match(report.changes[1].message,/^封面超过 3 MB/)
  assert.match(report.changes[2].message,/第 2 张图片.*110/)
  assert.equal(plan.changes.length,0)
  const exact=inspectPictureChanges(plan,undefined,new Map([['big',{...png,bytes:3*mb}]]))
  assert.deepEqual(exact.changes,[])
  const gif=inspectPictureChanges(plan,'big',new Map([['big',{...png,type:'image/gif',height:100}]]))
  assert.deepEqual(gif.blocked.map(i=>i.platform),['primebot','douyin'])
  assert.ok(gif.allowed.includes('csdn'))
  assert.deepEqual(gif.changes,[])
})

test('image preflight distinguishes animation loss, exact upload boundaries and platform-specific limits',async t=>{
  const mb=1024*1024
  const src='data:image/webp;base64,'+Buffer.from('524946462000000057454250565038580a00000002','hex').toString('base64')
  const plan={blocked:[],changes:[],pictures:[src,src],allowed:['tencent','notion','csdn','51cto','baijiahao']}
  const prev=globalThis.Image
  globalThis.Image=class{naturalWidth=200;naturalHeight=150;set src(value){queueMicrotask(()=>this.onload())}}
  t.after(()=>{globalThis.Image=prev})
  const {report}=await checkDistributionPictures(plan,undefined,true,new AbortController().signal)
  assert.deepEqual(report.allowed,['csdn','51cto'])
  assert.ok(report.blocked.every(({message})=>/1、2 张图片.*丢失动画/.test(message)))
  const targets=['microsoft','googledev','notion','yuque','sohu','huaweidev','huawei','netease']
  const inspect=(type,bytes)=>inspectPictureChanges({...plan,allowed:targets},undefined,new Map([[src,{type,bytes,width:900,height:600}]]))
  assert.deepEqual(inspect('image/png',5*mb).changes.map(i=>i.platform),['microsoft','googledev','huaweidev'])
  assert.deepEqual(inspect('image/png',9*mb).changes.map(i=>i.platform),targets.slice(0,6))
  assert.deepEqual(inspect('image/gif',6*mb).blocked.map(i=>i.platform),['notion','huaweidev'])
})

test('Alliance GIF cover and body limits do not affect Huawei Cloud',()=>{
  const plan={blocked:[],changes:[],pictures:['animation'],allowed:['huawei','huaweidev']}
  const metadata=new Map([['animation',{type:'image/gif',bytes:5000}]])
  const cover=inspectPictureChanges(plan,'animation',metadata)
  assert.deepEqual(cover.allowed,['huawei'])
  assert.match(cover.blocked[0].message,/^封面.*JPG/)
  assert.deepEqual(inspectPictureChanges(plan,undefined,metadata).blocked,[])
  metadata.get('animation').bytes=5*1024*1024
  const body=inspectPictureChanges(plan,undefined,metadata)
  assert.deepEqual(body.allowed,['huawei'])
  assert.match(body.blocked[0].message,/正文第 1 张图片.*5 MB/)
})

async function localPictures(t){
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const files=new Map()
  for(let i=0;i<8;i++){
    const file=new Blob(['image'+i],{type:'image/png'})
    files.set(await imagePath(file),file)
  }
  class Preview{
    naturalWidth=120
    naturalHeight=64
    set src(value){queueMicrotask(()=>this.onload?.())}
  }
  const service={controller:{scriptURL:window.location.origin+'/article-files.js'}}
  const storage={open:async()=>{throw Error('unexpected open')}}
  for(const [obj,key,value] of [[navigator,'serviceWorker',service],[globalThis,'location',window.location],
    [globalThis,'caches',storage],[globalThis,'Image',Preview]]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  return {files,paths:[...files.keys()],storage}
}

for(const issue of ['open','stale handle','body'])test('local preflight shares one recovery across eight images after a cold '+issue,async t=>{
  const {storage,paths,files}=await localPictures(t)
  let opens=0
  const reads=[]
  storage.open=async()=>{
    const cold=++opens===1
    if(cold&&issue==='open')throw new DOMException('starting','UnknownError')
    return {match:async path=>{
      reads.push(path)
      if(cold&&issue==='stale handle')throw new TypeError('stale')
      const stored=new Response(files.get(path))
      if(issue==='body'&&reads.length===1)stored.blob=async()=>{throw new DOMException('interrupted','NotReadableError')}
      return stored
    }}
  }
  const plan={blocked:[],changes:[],pictures:[...paths,paths[0]+'#duplicate'],allowed:['wechat','infoq']}
  const {failed,report}=await checkDistributionPictures(plan,paths[0],true,new AbortController().signal)
  assert.deepEqual(failed,[])
  assert.deepEqual(report.allowed,plan.allowed)
  assert.equal(report.restoreImages,undefined)
  assert.equal(opens,2)
  assert.equal(reads.length,issue==='open'?8:issue==='body'?9:12)
  assert.deepEqual(new Set(reads),new Set(paths))
})

test('persistent cache faults stay bounded and denied or invalid preflight pictures remain blocked',async t=>{
  const {storage,paths,files}=await localPictures(t)
  for(const issue of ['unavailable','blocked','missing','changed','partial','cancelled']){
    const controller=new AbortController()
    let opens=0,reads=0
    storage.open=async()=>{
      opens++
      if(issue==='unavailable')throw new DOMException('cold','TimeoutError')
      if(issue==='blocked')throw new DOMException('denied','SecurityError')
      return {match:async path=>{
        reads++
        if(issue==='cancelled'){
          controller.abort()
          throw new TypeError('interrupted')
        }
        if(path!==paths[0])return new Response(files.get(path))
        if(issue==='changed')return new Response(files.get(paths[1]))
        if(issue==='partial')return new Response(files.get(path),{status:206})
      }}
    }
    const scan=checkPictures(issue==='cancelled'?paths.slice(0,1):paths,controller.signal)
    if(issue==='cancelled')await assert.rejects(scan,{name:'AbortError'})
    else assert.deepEqual(await scan,['blocked','unavailable'].includes(issue)?paths:[paths[0]],issue)
    assert.equal(opens,issue==='unavailable'?2:1,issue)
    assert.equal(reads,issue==='cancelled'?1:['blocked','unavailable'].includes(issue)?0:8,issue)
  }
})

test('local Markdown export recovers file reads without bypassing the byte limit or digest check',async t=>{
  const {archiveFileReader}=await import('../../studio/src/markdownExport.ts')
  const {storage,paths,files}=await localPictures(t)
  const signal=new AbortController().signal
  let opens=0,reads=0
  storage.open=async()=>{
    const cold=++opens===1
    return {match:async path=>{
      reads++
      if(cold)throw new DOMException('starting','NetworkError')
      return new Response(files.get(path),{headers:{'Content-Length':'6'}})
    }}
  }
  const read=archiveFileReader()
  assert.equal(await (await read(paths[0],signal)).text(),'image0')
  await assert.rejects(read(paths[1],signal,1),/256 MB/)
  files.set(paths[2],files.get(paths[3]))
  await assert.rejects(read(paths[2],signal),/校验失败/)
  assert.equal(opens,2)
  assert.equal(reads,4)
})

test('distribution checks a repeated image once and uses the actual size even without a length header',async t=>{
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const file=new Blob([new Uint8Array(4*1024*1024)],{type:'image/gif'})
  const src=await imagePath(file)
  let requests=0,loads=0
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:window.location.origin+'/article-files.js'}},configurable:true})
  globalThis.location=window.location
  globalThis.caches={open:async()=>({match:async()=>{
    requests++
    return new Response(file)
  }})}
  globalThis.Image=class{
    naturalWidth=64
    naturalHeight=48
    set src(value){loads++;queueMicrotask(()=>this.onload?.())}
  }
  t.after(()=>{delete navigator.serviceWorker;delete globalThis.caches;delete globalThis.location;delete globalThis.Image})
  const plan={blocked:[],changes:[],pictures:[src,src],allowed:['primebot','douyin','infoq']}
  const {failed,report}=await checkDistributionPictures(plan,src,true,new AbortController().signal)
  assert.deepEqual(failed,[])
  assert.deepEqual(report.allowed,['infoq'])
  assert.equal(requests,1)
  assert.equal(loads,1)
  assert.match(report.blocked[1].message,/1、2 张图片和封面/)
})

test('initial submission, preview and task repair reject changed bytes and recover after restoring the original',async t=>{
  const {imagePath,repairFiles}=await import('../../studio/src/articleFiles.ts')
  const original=new File(['right'],'chart.png',{type:'image/png'})
  const path=await imagePath(original)
  const entries=new Map([[path,new Response('wrong',{headers:{'Content-Type':'image/png','Content-Length':'5'}})]])
  const service={controller:{scriptURL:window.location.origin+'/article-files.js'}}
  const cache={match:async src=>entries.get(src)?.clone(),put:async(src,response)=>entries.set(src,response)}
  class Decoded{
    naturalWidth=32
    set src(value){queueMicrotask(()=>this.onload?.())}
  }
  for(const [obj,key,value] of [[navigator,'serviceWorker',service],[globalThis,'location',window.location],
    [globalThis,'caches',{open:async()=>cache}],[globalThis,'Image',Decoded]]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  const draft={title:'原稿',body:'<p>正文</p>',targets:['yuque','x','infoq'],variants:{x:{cover:path}}}
  const scan=createTaskPictureCheck(draft)
  const {signal}=new AbortController()
  const preview=createPictureCheck()
  const submit=(plan,previewed)=>checkDistributionPictures(plan,undefined,previewed,signal)
  const variants=inspectArticle(draft,draft.targets)
  const body={...variants,pictures:[path,path]}
  assert.deepEqual(await preview([path],signal),[path])
  for(const previewed of [true,false]){
    assert.deepEqual((await submit(body,previewed)).failed,[path])
    const {failed,report}=await submit(variants,previewed)
    assert.deepEqual(failed,[])
    assert.deepEqual(report.allowed,['yuque','infoq'])
    assert.deepEqual(report.blocked.map(item=>item.platform),['x'])
  }
  const initial=await scan(signal)
  assert.deepEqual(initial.failed,[path])
  const others=await scan(signal,['yuque','infoq'])
  assert.deepEqual(others.failed,[])
  assert.deepEqual(pictureReport(draft,['yuque','infoq'],others,initial).failed,[path])
  assert.deepEqual(await repairFiles([path],[original],signal,()=>{}),[path])
  assert.deepEqual(await preview([path],signal),[])
  assert.deepEqual((await submit(body,true)).failed,[])
  assert.deepEqual((await submit(variants,true)).report.allowed,draft.targets)
  assert.deepEqual((await scan(signal,['x'])).failed,[])
  assert.equal(await entries.get(path).clone().text(),'right')
})

for(const legacy of [true,false])test('preflight and task reads reject incomplete '+(legacy?'legacy':'indexed')+' image responses even if bytes decode',async t=>{
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const original=new Blob(['right'],{type:'image/png'})
  const path=legacy?'/_linkgo/files/image/old-id':await imagePath(original)
  const service={controller:{scriptURL:window.location.origin+'/article-files.js'}}
  let response,decodes=0,encoded=0,reads=0
  class Decoded{
    naturalWidth=32
    set src(value){decodes++;queueMicrotask(()=>this.onload?.())}
  }
  class Reader{
    async readAsDataURL(blob){encoded++;this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}
  }
  const cache={match:async url=>{assert.equal(url,path);reads++;return response.clone()}}
  for(const [obj,key,value] of [[navigator,'serviceWorker',service],[globalThis,'location',window.location],
    [globalThis,'caches',{open:async()=>cache}],[globalThis,'Image',Decoded],[globalThis,'FileReader',Reader]]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  t.mock.method(globalThis,'fetch',async()=>response.clone())
  const {signal}=new AbortController(),read=taskImages()
  const draft={title:'本机图片',body:'<p>正文</p><img src="'+path+'">',targets:['csdn']}
  const plan=inspectArticle(draft,draft.targets),scan=createTaskPictureCheck(draft)
  for(const init of [{status:206},{headers:{'content-range':'bytes 0-4/16'}},{headers:{'content-length':'16'}},{headers:{'content-length':'abc'}}]){
    response=new Response(original,init)
    assert.deepEqual((await checkDistributionPictures(plan,undefined,true,signal)).failed,[path])
    assert.deepEqual((await scan(signal)).failed,[path])
    await assert.rejects(read(path,'csdn',false),/不完整/)
  }
  assert.equal(decodes,0)
  assert.equal(encoded,0)
  response=new Response(original)
  assert.deepEqual((await scan(signal)).failed,[])
  const pictures=[path,window.location.origin+path+'#xywh=1,2,3,4',path+'#fragment']
  reads=0
  const previous=decodes
  assert.deepEqual((await checkDistributionPictures({...plan,pictures},undefined,true,signal)).failed,[])
  assert.equal(reads,1)
  assert.equal(decodes-previous,3)
  if(!legacy){
    const compact=await Promise.all(pictures.map(src=>read(src,'csdn',false,true)))
    assert.deepEqual(compact,[path,path,path])
    assert.equal(encoded,0,'the workbench should not create Base64 just to return a file key')
    // A cancelled inline export must not poison the shared file, strand the
    // encoder slot, or cause a compact recipient to fall back to Base64.
    const aborted=t.mock.method(Reader.prototype,'readAsDataURL',function(){
      queueMicrotask(()=>this.onabort())
    },{times:1})
    const inline=pictures.map(src=>read(src,'feishu',false))
    const parallel=read(path,'infoq',false,true)
    await Promise.all(inline.map(pending=>assert.rejects(pending,{name:'AbortError'})))
    assert.equal(aborted.mock.callCount(),1)
    assert.equal(await parallel,path)
  }
  const urls=await Promise.all(pictures.map(src=>read(src,'csdn',false)))
  assert.deepEqual(urls,pictures.map(()=>'data:image/png;base64,cmlnaHQ='))
  assert.equal(encoded,1)
  response=new Response(original,{status:206})
  assert.deepEqual((await checkDistributionPictures({...plan,pictures},undefined,true,signal)).failed,pictures)
  assert.equal(reads,2)
})

test('a decoded preview cannot mask eviction of the original local file during preflight',async t=>{
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const file=new Blob(['img'],{type:'image/png'})
  const src=await imagePath(file)
  let stored=true
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:window.location.origin+'/article-files.js'}},configurable:true})
  globalThis.location=window.location
  globalThis.caches={open:async()=>({match:async()=>stored?new Response(file):undefined})}
  globalThis.Image=class{
    naturalWidth=1
    set src(value){queueMicrotask(()=>this.onload?.())}
  }
  t.after(()=>{delete navigator.serviceWorker;delete globalThis.caches;delete globalThis.location;delete globalThis.Image})
  const check=createPictureCheck()
  const {signal}=new AbortController()
  assert.deepEqual(await check([src,src],signal),[])
  stored=false
  assert.deepEqual(await check([src,src],signal),[src])
  stored=true
  assert.deepEqual(await check([src,src],signal),[])
})

test('missing picture markers span inline formatting only, never distinct blocks, code examples or media',()=>{
  const body='<p>〔图片<strong>未导</strong>入〕</p><p>〔Notion 图片未<em>导入</em>：甲〕</p>'+
    '<p>〔图片</p><p>未导入〕</p><p>〔<code>x</code>图片未导入〕</p>'+
    '<p>〔图片未导入<br>〕</p><p>〔Notion <img src="/a">图片未导入〕</p>'+
    '<table><tr><td>〔图片未导入</td><td>〕</td></tr></table><pre>〔图片未导入〕</pre>'
  const info=inspectBody(body)
  assert.equal(info.missingNotion,1)
  assert.equal(info.missingClipboard,1)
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

test('parallel distribution shares image data by output scale and isolates tasks',async()=>{
  const calls=[]
  const load=async(src,scale)=>{calls.push([src,scale]);return src+'-'+scale}
  const read=taskImages(load)
  const platforms=['huawei','juejin','wechat','primebot','x','douyin']
  const sources=await Promise.all(platforms.map(platform=>read(local,platform,false)))
  assert.equal(new Set(sources).size,1)
  assert.equal(calls.length,1)
  const svg='data:image/svg+xml,svg'
  const converted=await Promise.all(platforms.map(platform=>read(svg,platform,true)))
  // Formula images are always rasterized, including on Markdown targets.
  // Ordinary SVGs on those targets still use the unconverted source.
  assert.deepEqual(converted,[1,1,1,1,2,2].map(s=>svg+'-'+s))
  assert.equal(await read(svg,'juejin',false),svg+'-0')
  assert.equal(await read(svg,'huawei',false),svg+'-0')
  assert.equal(await read(svg,'wechat',false),svg+'-2')
  assert.equal(calls.length,4)
  await taskImages(load)(local,'juejin',false)
  assert.equal(calls.length,5)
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
  assert.equal(calls,12+8)
  assert.equal(results.filter(r=>r.status==='rejected').length,3)
  assert.equal(results.at(-1).status,'fulfilled')
})

test('one failed image stops the remaining queue and a retry reuses only successful reads',async t=>{
  const jobs=mockDeliveryWindow(t)
  const urls=Array.from({length:30},(_,i)=>local+i)
  const body=urls.map(src=>'<p><img src="'+src+'"></p>').join('')
  const task={id:'retry-image',created:1,article:{id:'a',title:'图集',targets:['csdn'],body}}
  await saveTask(task)
  const calls=[]
  const gate=Promise.withResolvers()
  const read=taskImages(async src=>{
    calls.push(src)
    if(calls.length===1)throw new Error('temporary')
    await gate.promise
    return 'png-'+src
  })
  const failed=await deliver(task,'csdn',{},read)
  assert.equal(failed.notSubmitted,true)
  assert.match(failed.message,/第 1 张图片读取失败/)
  assert.equal(jobs.length,0)
  assert.deepEqual(calls,urls.slice(0,4))
  gate.resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,4)
  const ok=await deliver(task,'csdn',{},read)
  assert.equal(ok.state,'created',ok.message)
  assert.equal(calls.length,urls.length+1)
  assert.equal(calls.filter(src=>src===urls[0]).length,2)
  const sent=jobs.filter(m=>m.type==='deliveryStart')
  assert.equal(sent.length,1)
  assert.deepEqual(sent[0].images.map(img=>img.source),urls.map(src=>'png-'+src))
})

test('hashed SVG files share reads and PNG conversions without blocking the task queue',{timeout:4000},async()=>{
  const urls=Array.from({length:12},(_,i)=>local+i)
  const svg='data:image/svg+xml;base64,'
  const calls=[]
  const read=taskImages(async(src,scale)=>{
    calls.push([src,scale])
    await new Promise(resolve=>setImmediate(resolve))
    return scale?'png-'+src:svg+urls.indexOf(src)
  })
  const jobs=['wechat','csdn','juejin'].map(platform=>Promise.all(urls.map(src=>read(src,platform,false))))
  const [wx,csdn,juejin]=await Promise.all(jobs)
  assert.deepEqual(wx,csdn)
  assert.deepEqual(juejin,urls.map((_,i)=>svg+i))
  assert.deepEqual(wx,juejin.map(src=>'png-'+src))
  assert.equal(calls.length,24)
  assert.equal(calls.filter(([,scale])=>scale===2).length,12)
})

test('a platform-specific PNG failure leaves the concurrent original-image handoff ordered and complete',async t=>{
  const jobs=mockDeliveryWindow(t)
  const urls=Array.from({length:18},(_,i)=>local+i)
  const body=urls.map(src=>'<p><img src="'+src+'"></p>').join('')
  const task={id:'parallel-images',created:1,article:{id:'a',title:'图集',targets:['csdn','juejin'],body}}
  await saveTask(task)
  const svg='data:image/svg+xml;base64,'
  const calls=[]
  const read=taskImages(async(src,scale)=>{
    if(scale)throw new Error('decode')
    calls.push(src)
    const index=urls.indexOf(src)
    if(index%3===0)await new Promise(resolve=>setImmediate(resolve))
    return svg+index
  })
  const [failed,ok]=await Promise.all(task.article.targets.map(p=>deliver({...task},p,{},read)))
  assert.equal(failed.notSubmitted,true)
  assert.equal(ok.state,'created',ok.message)
  assert.equal(calls.length,urls.length)
  const sent=jobs.filter(m=>m.type==='deliveryStart')
  assert.deepEqual(sent.map(job=>job.platform),['juejin'])
  assert.deepEqual(sent[0].images.map(img=>img.source),urls.map((_,i)=>svg+i))
  assert.deepEqual(Array.from(template(sent[0].html).querySelectorAll('img'),img=>img.getAttribute('src')),
    sent[0].images.map(img=>img.marker))
})

test('SVG rasterization respects formula sizes and releases bounded canvases on success and failure',async t=>{
  const {imageFile}=await import('../../studio/src/sendWechat.ts')
  const created=[],freed=[],sizes=[]
  const original=document.createElement.bind(document)
  t.mock.method(document,'createElement',name=>{
    if(name!=='canvas')return original(name)
    const canvas={getContext:()=>({drawImage:(_,x,y,w,h)=>sizes.push([w,h])}),
      toBlob:cb=>cb(created.length===4?null:new Blob(['png'],{type:'image/png'}))}
    created.push(canvas)
    return canvas
  })
  t.mock.method(URL,'revokeObjectURL',url=>freed.push(url))
  t.mock.method(URL,'createObjectURL',()=>''+created.length)
  globalThis.location=window.location
  globalThis.Image=class{
    constructor(){this.naturalWidth=this.naturalHeight=created.length===3?20000:32}
    async decode(){}
  }
  t.after(()=>{delete globalThis.location;delete globalThis.Image})
  const source='data:image/svg+xml,%3Csvg%2F%3E'
  for(const scale of [1,2,2])assert.equal((await imageFile(source,scale)).type,'image/png')
  await assert.rejects(imageFile(source),/图片转换失败/)
  assert.deepEqual(sizes,[[32,32],[64,64],[4096,4096],[64,64]])
  assert.deepEqual(freed,['1','2','3','4'])
  assert.ok(created.every(c=>c.width===0&&c.height===0))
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
  await assert.rejects(openImport(article,'https://other.test'),/文章编辑器地址无效/)
  let removed
  chrome.tabs.remove=async id=>{removed=id}
  chrome.tabs.update=async()=>{throw new Error('failed')}
  await assert.rejects(openImport(article),/暂存失败/)
  assert.equal(removed,75)
  assert.deepEqual(values,{other:'unrelated'})
})

test('an import ticket acknowledges once across overlapping requests and isolates storage failures by tab',async t=>{
  const origin='http://127.0.0.1:5176'
  const sender=id=>({tab:{id},frameId:0,origin})
  const ticket=crypto.randomUUID()
  const ack={type:'articleImported',ticket},read={type:'readArticle',ticket}
  const row={ticket,origin,expires:Date.now()+60000,article:{title:'隔离模拟稿'}}
  const rows={'source-import:1':row,'source-import:2':row,'source-import:3':row}
  const removed=[]
  let release,fail=true
  const barrier=new Promise(resolve=>{release=resolve})
  globalThis.chrome={storage:{session:{
    get:async key=>({[key]:rows[key]}),
    remove:async key=>{
      if(key==='source-import:1')await barrier
      if(key==='source-import:3'&&fail)throw Error('暂存不可用')
      removed.push(key)
      delete rows[key]
    }
  }}}
  t.after(()=>{release();delete globalThis.chrome})
  const first=importMessage(ack,sender(1))
  const replay=importMessage(ack,sender(1))
  const reload=importMessage(read,sender(1))
  assert.deepEqual(await importMessage(ack,sender(2)),{ok:true})
  release()
  assert.deepEqual(await first,{ok:true})
  assert.ok((await replay).error)
  assert.ok((await reload).error)
  assert.deepEqual(removed,['source-import:2','source-import:1'])
  await assert.rejects(importMessage(ack,sender(3)),/暂存不可用/)
  fail=false
  assert.deepEqual(await importMessage(read,sender(3)),{article:row.article})
  assert.deepEqual(await importMessage(ack,sender(3)),{ok:true})
})

test('a failed Notion import navigation removes both temporary bindings and always closes the blank tab',async t=>{
  const rows={other:'keep'},removed=[]
  let broken=false
  globalThis.chrome={storage:{session:{get:async()=>rows,set:async data=>Object.assign(rows,data),
    remove:async keys=>{
      if(broken)throw Error('无法清理')
      for(const key of [keys].flat())delete rows[key]
    }}},tabs:{create:async()=>({id:83}),update:async()=>{throw Error('打开失败')},remove:async id=>removed.push(id)}}
  t.after(()=>{delete globalThis.chrome})
  const attempt=()=>openImport({title:'模拟标题'},undefined,{tab:6,page:'test',targets:['csdn']})
  await assert.rejects(attempt,/暂存失败/)
  assert.deepEqual(rows,{other:'keep'})
  broken=true
  await assert.rejects(attempt,/暂存失败/)
  assert.deepEqual(removed,[83,83])
})

test('the image reader accepts only known TLS image hosts and checks destination after redirects',async t=>{
  for(const src of ['http://mmbiz.qpic.cn/a','https://mmbiz.qpic.cn.bad.test/a','https://img.csdnimg.cn:888/a','https://user@mmbiz.qpic.cn/a','https://127.0.0.1/a']){
    assert.equal(isArticleCdn(new URL(src)),false)
  }
  const routes={}
  sourceImages.configureServer({middlewares:{use:(name,handler)=>{routes[name]=handler}}})
  const read=async (url,origin='http://127.0.0.1:5176')=>{
    const req={headers:{'content-type':'application/json',host:'127.0.0.1:5176',origin},method:'POST',async *[Symbol.asyncIterator](){yield JSON.stringify({address:url})}}
    const res={statusCode:200,headers:new Headers(),setHeader(k,v){this.headers.set(k,v)},end(bytes){this.bytes=bytes}}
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
    if(address.pathname==='/absent')return new Response(null,{status:404})
    if(address.pathname==='/gone')return new Response(null,{status:410})
    if(address.pathname==='/denied')return new Response(null,{status:403})
    if(address.pathname==='/wait')return new Response(null,{status:404,headers:{'Retry-After':'60'}})
    if(address.pathname==='/html')return new Response('login',{headers:{'Content-Type':'text/html'}})
    return new Response('photo',{headers:{'Content-Type':'image/png'}})
  }
  assert.equal((await read('https://localhost/a')).statusCode,400)
  assert.equal((await read('https://mmbiz.qpic.cn/img','https://bad.test')).statusCode,403)
  assert.equal(calls.length,0)
  assert.equal((await read('https://i-blog.csdnimg.cn/redirect')).statusCode,404)
  assert.equal(calls.length,1)
  assert.equal((await read('https://mmbiz.qpic.cn/html')).statusCode,404)
  const {readImageResponse,MissingImage,ImageBackoff}=await import('../../extension/imageMetadata.mjs')
  for(const name of ['absent','gone','denied','html','redirect','wait']){
    const reply=await read('https://mmbiz.qpic.cn/'+name)
    assert.equal(reply.statusCode,name==='wait'?429:404)
    const response=new Response(null,{status:reply.statusCode,headers:reply.headers})
    await assert.rejects(readImageResponse(response,{localReader:true}),error=>{
      assert.equal(error instanceof MissingImage,['absent','gone'].includes(name),name)
      assert.equal(error instanceof ImageBackoff,name==='wait',name)
      return true
    })
  }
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

test('Notion media timeout retries just the current hop and does not repeat a refusal',async t=>{
  const routes={}
  sourceImages.configureServer({middlewares:{use:(name,handler)=>{routes[name]=handler}}})
  const id='11111111-2222-3333-4444-555555555555'
  const req={headers:{'content-type':'application/json',host:'127.0.0.1:5176',origin:'http://127.0.0.1:5176'},method:'POST',
    async *[Symbol.asyncIterator](){yield JSON.stringify({address:'attachment:'+id+':photo.png',blockId:id,spaceId:id})}}
  const res={statusCode:200,setHeader(){},end(bytes){this.bytes=bytes}}
  const hosts=[]
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    hosts.push(url.hostname)
    assert.equal(options.redirect,'manual')
    if(url.hostname==='app.notion.com')return Response.redirect('https://img.notionusercontent.com/image')
    if(hosts.length===2)throw new TypeError('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}})
    if(hosts.length>3)return new Response(null,{status:403})
    return new Response('photo',{headers:{'Content-Type':'image/png'}})
  })
  await routes['/_linkgo/notion-image'](req,res)
  assert.equal(res.bytes.toString(),'photo')
  assert.deepEqual(hosts,['app.notion.com','img.notionusercontent.com','img.notionusercontent.com'])
  await routes['/_linkgo/notion-image'](req,res)
  assert.equal(res.statusCode,404)
  assert.equal(hosts.length,5)
})

function mockRemoteReader(t){
  const jobs=mockDeliveryWindow(t)
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  t.after(()=>{delete globalThis.FileReader})
  return jobs
}

test('dispatch recovers retained clipboard CDN images once, without forwarding signed links to the two editors',async t=>{
  const jobs=mockRemoteReader(t)
  const src='https://developer.qcloudimg.com/http-save/figure.png?signature=private'
  const markdown='前段\n\n![配图]('+src+')\n\n末段'
  const calls=[]
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    assert.equal(path,'/_linkgo/article-image')
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    assert.equal(options.referrerPolicy,'no-referrer')
    calls.push(JSON.parse(options.body).address)
    if(calls.length===1)return new Response(null,{status:504})
    return new Response('png',{headers:{'content-type':'image/png'}})
  })
  await sendDraft({id:'linked',title:'图片回读',markdown,body:renderMarkdown(markdown,new Map()),targets:['csdn','juejin']},()=>{})
  assert.deepEqual(calls,[src,src])
  const requests=jobs.filter(m=>m.type==='deliveryStart')
  assert.equal(requests.length,2)
  for(const job of requests){
    assert.equal(job.images.length,1)
    assert.equal(job.images[0].source,'data:image/png;base64,cG5n')
    assert.doesNotMatch(JSON.stringify(job),/signature=private/)
  }
})

test('dispatch retries failed slots only on demand and reads only canonical Notion attachment references',async t=>{
  mockRemoteReader(t)
  const {desktopImageUrl}=await import('../../extension/notionAttachment.mjs')
  const id='11111111-1111-1111-1111-111111111111'
  const address='attachment:'+id+':figure.png'
  const src=desktopImageUrl(address,id,id).href
  const read=taskImages(),calls=[]
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    calls.push([path,JSON.parse(options.body)])
    if(calls.length===1)return new Response(null,{status:403})
    return new Response('png',{headers:{'content-type':'image/png'}})
  })
  for(const url of [src+'&extra=1','https://i-blog.csdnimg.cn/direct/a.png','https://developer.qcloudimg.com.other.example/a.png']){
    assert.equal(await read(url,'juejin',false),url)
  }
  assert.equal(calls.length,0)
  const cdn='https://wx1.sinaimg.cn/large/figure.png'
  await assert.rejects(read(cdn,'juejin',false),/无法获取原图/)
  assert.equal(calls.length,1)
  assert.equal(await read(cdn,'juejin',false),'data:image/png;base64,cG5n')
  assert.equal(await read(src,'tencent',false),'data:image/png;base64,cG5n')
  assert.deepEqual(calls[2],['/_linkgo/notion-image',{address,blockId:id,spaceId:id}])
})

test('a late partial cache entry blocks both jobs until an explicit retry reads the repaired image',async t=>{
  const jobs=mockDeliveryWindow(t)
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const image=new Blob(['right'],{type:'image/png'})
  const path=await imagePath(image)
  const body='<p>正文</p><p><img src="'+path+'"></p><p><img src="'+path+'"></p>'
  const task={id:'late-partial',created:1,article:{id:'a',title:'恢复测试',targets:['csdn','juejin'],body}}
  await saveTask(task)
  let damaged=true,reads=0
  t.mock.method(globalThis,'fetch',async()=>{
    reads++
    // During a worker update the first window can still receive raw
    // partial bytes while the next already gets an integrity rejection.
    if(damaged&&reads===2)return new Response(null,{status:422})
    return new Response(image,damaged?{headers:{'content-range':'bytes 0-4/50'}}:{})
  })
  const old=globalThis.FileReader
  globalThis.FileReader=class {
    async readAsDataURL(blob){this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}
  }
  t.after(()=>{if(old)globalThis.FileReader=old;else delete globalThis.FileReader})
  const read=taskImages()
  for(const target of task.article.targets){
    const failure=await deliver(task,target,{},read)
    assert.equal(failure.notSubmitted,true)
    assert.match(failure.message,/正文第 1、2 张图片不完整/)
  }
  assert.equal(reads,2)
  assert.deepEqual(jobs,[])
  damaged=false
  for(const target of task.article.targets)assert.equal((await deliver(task,target,{},read)).state,'created')
  assert.equal(reads,3)
  assert.deepEqual(jobs.filter(m=>m.type==='deliveryStart').map(m=>m.platform),task.article.targets)
})

test('a task rejects swapped local bytes before sending and can read a repaired original once for all destinations',async t=>{
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const path=await imagePath(new Blob(['right'],{type:'image/png'}))
  const original=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{value:window.location,configurable:true})
  t.after(()=>original?Object.defineProperty(globalThis,'location',original):Reflect.deleteProperty(globalThis,'location'))
  let reads=0
  t.mock.method(globalThis,'fetch',async()=>{
    reads++
    return new Response(reads===1?'wrong':'right',{headers:{'content-type':'image/png'}})
  })
  class Reader{
    async readAsDataURL(blob){this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}
  }
  const previous=globalThis.FileReader
  globalThis.FileReader=Reader
  t.after(()=>{if(previous)globalThis.FileReader=previous;else delete globalThis.FileReader})
  for(const src of [path,window.location.origin+path]){
    reads=0
    const read=taskImages()
    await assert.rejects(read(src,'juejin',false),/原图不符/)
    const images=await Promise.all(['juejin','tencent'].map(id=>read(src,id,false)))
    assert.deepEqual(images,['data:image/png;base64,cmlnaHQ=','data:image/png;base64,cmlnaHQ='])
    assert.equal(reads,2)
  }
})

test('large two-platform dispatch reads 10 MB once and preserves every picture and section',async t=>{
  const jobs=mockDeliveryWindow(t)
  globalThis.FileReader=window.FileReader
  t.after(()=>{delete globalThis.FileReader})
  // Exercise the real local read, base64 conversion, snapshot and dispatch.
  // These blobs model transfer size only. No decoding or network is involved.
  const pictures=Array.from({length:10},(_,i)=>local+i)
  const reads=[]
  t.mock.method(globalThis,'fetch',async address=>{
    const index=pictures.indexOf(address.pathname)
    assert.ok(index>=0)
    reads.push(address.pathname)
    return {ok:true,status:200,headers:new Headers({'Content-Length':'1000000'}),blob:async()=>new window.Blob([Buffer.alloc(1_000_000,index)],{type:'image/png'})}
  })
  const markdown=pictures.map((src,i)=>[
    '![配图]('+src+')','#'.repeat(i%6+1)+' 路段 '+(i+1),'步行观测记录'.repeat(166)+'记录完毕',
    '系数 $x_i$','~~~python\n    print('+i+')\n~~~'
  ].join('\n\n')).join('\n\n')
  const body=renderMarkdown(markdown,new Map())
  const targets=['csdn','juejin']
  const durations=[]
  const runs=Math.max(1,Number(process.env.LINKGO_BENCH_RUNS)||1)
  for(let i=0;i<runs;i++){
    jobs.length=reads.length=0
    const article={id:'large'+i,title:'双平台图文 '+i,body,markdown,cover:pictures[0],targets}
    const start=performance.now()
    let id
    await sendDraft(article,value=>{id=value})
    const [task]=await readTasks(id)
    durations.push(performance.now()-start)
    assert.equal(task.csdn.state,'created',task.csdn.message)
    assert.equal(task.juejin.state,'created',task.juejin.message)
    assert.deepEqual(reads.sort(),pictures)
    const requests=jobs.filter(m=>m.type==='deliveryStart')
    assert.equal(requests.length,2)
    for(const request of requests){
      assert.equal(request.images.length,10)
      assert.equal(request.cover,request.images[0].marker)
      assert.equal(request.coverFirst,true)
      assert.equal(request.markdown.match(/^#{1,6} /gm).length,10)
      assert.equal(request.markdown.match(/    print\(/g).length,10)
      assert.doesNotMatch(request.markdown,/_linkgo|data:image/)
      for(const {source,marker} of request.images){
        assert.equal(source.length,'data:image/png;base64,'.length+4*Math.ceil(1_000_000/3))
        assert.equal(request.markdown.split(marker).length,2)
      }
    }
  }
  if(runs>1){
    durations.sort((a,b)=>a-b)
    const percentile=p=>Math.round(durations[Math.ceil(p*runs)-1])
    t.diagnostic('Local dispatch only, '+runs+' runs, P50 '+percentile(.5)+' ms, P95 '+percentile(.95)+' ms')
  }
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
    return {ok:true,status:200,headers:new Headers(),blob:async()=>new win.Blob(['test'],{type:'image/png'})}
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

test('Weibo and Bilibili share rendered formulas but keep distinct cover placement and editor links',async t=>{
  const messages=mockDeliveryWindow(t)
  const urls={weibo:'https://card.weibo.com/article/v5/editor#/draft/987654321098765432',
    bilibili:'https://member.bilibili.com/platform/upload/text/edit?aid=42'}
  const targets=Object.keys(urls)
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:targets,deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url:urls[m.platform]}})
    messages.push(m)
    reply({accepted:true})
  }
  const article={id:'columns',title:'专栏模拟图文',cover:local,targets,
    body:'<h2>小节</h2><p>速度 $v$</p><p>$$v=d/t$$</p><img src="'+local+'2">'}
  const task={id:'column-images',created:1,article}
  await saveTask(task)
  const prepare=taskBodies(article)
  const read=taskImages(async()=> 'data:image/png;base64,AA==')
  await Promise.all(targets.map(platform=>deliver({...task},platform,{},read,prepare)))
  const [saved]=await readTasks(task.id)
  for(const platform of targets){
    const job=messages.find(m=>m.platform===platform&&m.type==='deliveryStart')
    assert.equal(job.images.length,3)
    assert.equal(job.images.filter(i=>i.formula).length,1)
    assert.doesNotMatch(job.html,/\$/)
    assert.match(job.html,/<h2>小节<\/h2>/)
    assert.equal(job.html.includes(job.cover),platform==='bilibili')
    assert.equal(saved[platform].url,urls[platform])
    assert.equal(saved[platform].coverPlacement,platform==='weibo'?'native':'firstImage')
  }
})

test('OSC keeps unmatched dollars inside inline code, escaped text and link URLs separate from the next formula',async()=>{
  const {renderedMathMarkdown}=await import('../../studio/src/markdown.ts')
  const source=['\x60$var\x60 与 $x_i$','[链接](https://example.org/$file) 与 $x_i$','\\$5 与 $x_i$',
    '~~~js\nconst price = "$item"\n~~~'].join('\n\n')
  const html='<span class="article-formula">xᵢ</span>'.repeat(3)
  assert.equal(renderedMathMarkdown(source,html),source.replaceAll('$x_i$','xᵢ'))
})

test('OSC exports formulas as upload markers and symbols without rewriting fenced code, lists or GFM tables',async t=>{
  const messages=mockDeliveryWindow(t)
  const url='https://my.oschina.net/u/1/blog/ai-write/draft/5678'
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['oschina'],deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url}})
    messages.push(m)
    reply({accepted:true})
  }
  const formula='$$\n\\bar{x}=\\frac{1}{n}\\sum_{i=1}^{n}x_i\n$$'
  const code='~~~python\n# $x$ 是代码注释\nprint("$x_i$")\n~~~'
  const table='| 站点 | 时段 |\n| --- | ---: |\n| 北桥 | 74 |'
  const markdown=['# 均值 $x_i$',code,table,'1. 第 $i$ 个时段\n2. 变化量 $\\Delta x$','\x60$z$\x60',formula,
    '![图](https://example.org/chart.png)',formula,'###### 结尾'].join('\n\n')
  const article={id:'osc-formulas',title:'模拟骑行',cover:local,targets:['oschina'],body:renderMarkdown(markdown,new Map()),markdown}
  const task={id:'osc-math',created:1,article}
  await saveTask(task)
  const result=await deliver(task,'oschina',{},taskImages(async()=>'data:image/png;base64,AA=='))
  assert.equal(result?.state,'created',result?.message)
  const job=messages.find(m=>m.type==='deliveryStart')
  assert.equal(job.images.length,3)
  const math=job.images.find(i=>i.formula)
  assert.equal(job.markdown.split(math.marker).length-1,2)
  assert.match(job.markdown,/^!\[文章封面\].*\n\n# 均值 xᵢ/)
  assert.ok(job.markdown.includes(table)&&job.markdown.includes(code)&&job.markdown.includes('\x60$z$\x60'))
  assert.ok(job.markdown.includes('1. 第 i 个时段\n2. 变化量 Δx'))
  assert.match(job.markdown,/###### 结尾$/)
  assert.doesNotMatch(job.markdown,/\\frac|\\Delta|data:image|example\.org/)
  assert.equal(article.markdown,markdown)
})

test('Baijiahao excludes cover data while other destinations still receive it',async t=>{
  const messages=mockDeliveryWindow(t)
  const targets=['baijiahao','csdn']
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:targets,deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url:m.platform==='baijiahao'
      ?'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=12345'
      :'https://editor.csdn.net/md/?articleId=11'}})
    messages.push(m)
    reply({accepted:true})
  }
  const article={id:'a',title:'模拟图文测试',body:'<p>正文</p><img src="'+local+'2">',cover:local,targets}
  const task={id:'cover-targets',created:1,article}
  await saveTask(task)
  const reads=[]
  const read=async (src,platform)=>{reads.push([src,platform]);return 'data:image/png;base64,AA=='}
  for(const platform of targets)await deliver({...task},platform,{},read)
  const [news,blog]=messages.filter(m=>m.type==='deliveryStart')
  assert.deepEqual(reads,[[local+'2','baijiahao'],[local+'2','csdn'],[local,'csdn']])
  assert.equal('cover' in news,false)
  assert.equal('coverFirst' in news,false)
  assert.equal(news.images.length,1)
  assert.doesNotMatch(news.html,/文章封面/)
  assert.ok(blog.cover)
  assert.equal(blog.images.length,2)
  assert.match(blog.html,/文章封面/)
  const [saved]=await readTasks(task.id)
  assert.equal(saved.baijiahao.state,'created')
  assert.equal(saved.baijiahao.coverPlacement,undefined)
  assert.equal(saved.csdn.coverPlacement,'firstImage')
})

test('missing standalone cover does not block initial distribution or retry to Baijiahao',async t=>{
  mockDeliveryWindow(t)
  const article={title:'模拟图文测试',body:'<p>正文</p>',cover:local,targets:['baijiahao','csdn']}
  const {signal}=new AbortController()
  const inspect=async (draft,targets)=>checkDistributionPictures(inspectArticle(draft,targets),draft.cover,true,signal)
  const {failed,report}=await inspect(article,article.targets)
  assert.deepEqual(failed,[])
  assert.deepEqual(report.allowed,['baijiahao'])
  assert.deepEqual(report.blocked.map(b=>b.platform),['csdn'])
  assert.deepEqual((await inspect(article,['baijiahao'])).failed,[])
  const scan=createTaskPictureCheck(article,async sources=>sources)
  const [news,blog]=await Promise.all([scan(signal,['baijiahao']),scan(signal,['csdn'])])
  assert.deepEqual(news.failed,[])
  assert.deepEqual(blog.failed,[local])
  const embedded={...article,body:article.body+'<img src="'+local+'">'}
  assert.deepEqual((await inspect(embedded,['baijiahao'])).failed,[local])
  assert.deepEqual((await createTaskPictureCheck(embedded,async sources=>sources)(signal,['baijiahao'])).failed,[local])
})

test('cancelling a preparing task in another window prevents both extension handoffs', {timeout:5000},async t=>{
  const messages=mockDeliveryWindow(t)
  const article={id:'draft',title:'并发取消',body:'<p>取消前的稿件</p>',targets:['csdn','juejin']}
  const {task}=await reserveDelivery(article,article.targets)
  const both=Promise.withResolvers(),resume=Promise.withResolvers()
  let count=0
  const prepare=async()=>{
    if(++count===2)both.resolve()
    await resume.promise
    return article.body
  }
  const sends=article.targets.map(platform=>deliver({...task},platform,{},undefined,prepare))
  try{
    await both.promise
    const cancelled=await cancelTask(task.id)
    assert.ok(cancelled.cancelledAt)
    assert.deepEqual(unsentTargets(cancelled),[])
  }finally{resume.resolve();await Promise.all(sends)}
  assert.equal(messages.length,0)
  assert.ok((await readTasks(task.id))[0].cancelledAt)
  assert.ok((await reserveDelivery(article,article.targets)).task)
})

test('partial cancellation during preparation blocks just one handoff and still permits a later independent send', {timeout:5000},async t=>{
  const messages=mockDeliveryWindow(t)
  const article={id:'a',title:'部分取消测试',body:'<p>保留正文</p>',targets:['juejin','csdn']}
  const {task}=await reserveDelivery(article,article.targets)
  const ready=Promise.withResolvers(),resume=Promise.withResolvers()
  const sending=deliver({...task},'csdn',{},undefined,async()=>{
    ready.resolve()
    await resume.promise
    return article.body
  })
  try{
    await ready.promise
    await deliver({...task},'juejin')
    await cancelTask(task.id,{platform:'csdn',expected:task.csdn})
  }finally{resume.resolve();await sending}
  const [updated]=await readTasks(task.id)
  assert.deepEqual(updated.csdn,{state:'cancelled'})
  assert.equal(updated.juejin.state,'created')
  assert.deepEqual(checkableTargets(updated),[])
  assert.deepEqual(unsentTargets(updated),[])
  const count=messages.length
  await deliver({...updated},'csdn')
  await recoverDelivery(updated,'csdn')
  await sendUnsent(task)
  assert.equal(messages.length,count)
  assert.deepEqual(messages.filter(m=>m.type==='deliveryStart').map(m=>m.platform),['juejin'])
  const next=await reserveDelivery(article,['csdn'])
  await sendUnsent(next.task)
  assert.deepEqual(messages.filter(m=>m.type==='deliveryStart').map(m=>m.platform),['juejin','csdn'])
})

test('resume and readback batches respect their visible scope and cannot pull in other jobs',async t=>{
  const messages=mockDeliveryWindow(t)
  const article={id:'b',title:'剩余任务',body:'<p>分批恢复</p>',targets:['juejin','csdn','infoq','wechat','x']}
  const error={state:'error',message:'未收到任务回执，请先核对平台草稿箱'}
  const task={id:'scoped-resume',article,created:1,juejin:preparingDelivery(),csdn:preparingDelivery(),
    infoq:error,wechat:error,x:{state:'cancelled'}}
  await saveTask(task)
  const selected=['csdn','infoq','x']
  await Promise.all([sendUnsent(task,undefined,selected),verifyPending(task,(_,check)=>check(),selected)])
  assert.deepEqual(messages.filter(m=>m.type==='deliveryStart').map(m=>m.platform),['csdn'])
  assert.deepEqual([...new Set(messages.map(m=>m.platform))].sort(),['csdn','infoq'])
  const [after]=await readTasks(task.id)
  assert.equal(after.infoq.state,'created')
  assert.equal(after.csdn.state,'created')
  assert.deepEqual(unsentTargets(after),['juejin'])
  assert.deepEqual(checkableTargets(after),['wechat'])
  assert.deepEqual(after.x,task.x)
})

test('Zhihu check reopens a recorded draft without reading expired files or sending again',async t=>{
  const messages=mockDeliveryWindow(t)
  const url='https://zhuanlan.zhihu.com/p/34567/edit'
  const error='平台已接收部分内容，正文第 91 字起不符（P → FIGCAPTION，差异区间 2041 → 2437 字），请核对草稿箱'
  const task={id:'zhihu-caption',created:1,article:{id:'a',title:'图文',body:'<p>原稿</p><img src="'+local+'">',targets:['zhihu']},
    zhihu:{state:'error',message:error}}
  await saveTask(task)
  let canCheckZhihu=false
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['zhihu'],deliveryJobs:true,quietDelivery:true})
    messages.push(m)
    if(m.type==='deliveryStatus')return reply({result:messages.some(item=>item.type==='deliveryStart')?{url}:{error,canCheckZhihu}})
    reply({accepted:true})
  }
  await assert.rejects(recoverDelivery(task,'zhihu'),/草稿地址/)
  assert.equal((await readTasks(task.id))[0].zhihu.message,error)
  assert.ok(messages.every(m=>m.type==='deliveryStatus'))
  canCheckZhihu=true
  await recoverDelivery(task,'zhihu')
  const checks=messages.filter(m=>m.type==='deliveryStart')
  assert.equal(checks.length,1)
  assert.equal(checks[0].verifyOnly,true)
  assert.equal(checks[0].confirmedNoDraft,false)
  assert.equal(checks[0].images[0].source,'')
  assert.equal((await readTasks(task.id))[0].zhihu.url,url)
})

test('XHS checks an older task-bound receipt after a refused retry without re-uploading',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'xhs-interrupted',created:1,article:{id:'a',title:'原测试稿',body:'<p>原稿</p>',targets:['xiaohongshu']},
    xiaohongshu:{state:'error',message:'未收到任务回执，请先核对平台草稿箱',reason:'receipt',receiptAttempt:'refused'}}
  await saveTask(task)
  const original=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='deliveryStatus'&&!messages.some(v=>v.type==='deliveryStart'))
      return reply({attempt:'original',result:{error:'小红书长文编辑页加载超时，请核对草稿箱'}})
    return original(id,m,reply)
  }
  await recoverDelivery(task,'xiaohongshu')
  const checks=messages.filter(m=>m.type==='deliveryStart')
  assert.equal(checks.length,1)
  assert.equal(checks[0].verifyOnly,true)
  assert.equal(checks[0].repair,false)
  assert.equal((await readTasks(task.id))[0].xiaohongshu.state,'created')
})

test('a second window cannot commit an old failure between retry handoff and extension acceptance',async t=>{
  const calls=mockDeliveryWindow(t)
  const retry={id:'prior-failure',created:1,article:{id:'a',title:'稿件',body:'正文',targets:['csdn']},
    csdn:{state:'error',message:'请登录'}}
  await saveTask(retry)
  const original=window.chrome.runtime.sendMessage
  const handoff=Promise.withResolvers()
  let accepted=false
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return original(id,m,reply)
    calls.push(m)
    if(m.type==='deliveryStart'){handoff.resolve(()=>{accepted=true;reply({accepted:true})});return}
    if(!accepted)return reply({attempt:'previous',result:{error:'请登录'}})
    reply({attempt:calls[0].attempt,result:{url:'https://editor.csdn.net/md/?articleId=123'}})
  }
  const writing=deliver({...retry},'csdn')
  const accept=await handoff.promise
  const [snapshot]=await readTasks(retry.id)
  assert.ok(calls[0].attempt)
  assert.equal(snapshot.csdn.attempt,calls[0].attempt)
  await assert.rejects(syncDetachedDelivery(snapshot,'csdn'),/未收到任务回执/)
  await assert.rejects(recoverDelivery(snapshot,'csdn'),/未收到任务回执/)
  assert.deepEqual((await readTasks(retry.id))[0].csdn,snapshot.csdn)
  accept()
  await writing
  assert.equal((await readTasks(retry.id))[0].csdn.state,'created')
  assert.equal(calls.filter(m=>m.type==='deliveryStart').length,1)
})

test('a malformed success after handoff stays pending until a real link arrives, without a second send',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'bad-link',created:1,article:{id:'a',title:'稿件',body:'正文',targets:['juejin']}}
  await saveTask(task)
  const original=window.chrome.runtime.sendMessage
  const seen=[Promise.withResolvers(),Promise.withResolvers(),Promise.withResolvers()]
  let reads=0
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type!=='deliveryStatus')return original(id,m,reply)
    calls.push(m)
    seen[reads++].resolve()
    reply({result:{url:'https://example.org/wrong'}})
  }
  t.mock.timers.enable({apis:['setTimeout']})
  const writing=deliver({...task},'juejin')
  for(const tick of seen.slice(0,2)){
    await tick.promise
    await new Promise(resolve=>setImmediate(resolve))
    t.mock.timers.tick(1000)
  }
  await writing
  const [pending]=await readTasks(task.id)
  assert.equal(awaitingReceipt(pending.juejin),true)
  assert.equal(pending.juejin.receiptAttempt,calls[0].attempt)
  assert.match(pending.juejin.message,/回执格式无效/)
  await assert.rejects(deliver({...pending},'juejin'),/核对/)
  window.chrome.runtime.sendMessage=original
  await syncDetachedDelivery(pending,'juejin')
  assert.equal((await readTasks(task.id))[0].juejin.state,'created')
  assert.equal(calls.filter(m=>m.type==='deliveryStart').length,1)
})

test('a detached handoff tolerates empty replies, resets on progress, then enters read-only recovery',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'lost-link',created:1,article:{id:'a',title:'断线恢复',body:'<p>原稿</p>',targets:['juejin']},
    juejin:{state:'sending',attempt:'original'}}
  await saveTask(task)
  let now=0
  t.mock.method(Date,'now',()=>now)
  let status={unknown:true}
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m);reply(status)}
  const read=detachedReceiptReader(task,'juejin')
  for(const at of [0,500,1000]){
    now=at
    await assert.rejects(read(),/未收到任务回执/)
  }
  assert.deepEqual((await readTasks(task.id))[0].juejin,task.juejin)
  status={progress:{percent:58,label:'上传图片'}}
  assert.deepEqual(await read(),status.progress)
  status={unknown:true}
  for(const at of [15000,21000]){
    now=at
    await assert.rejects(read(),/未收到任务回执/)
  }
  assert.equal((await readTasks(task.id))[0].juejin.state,'sending')
  now=26000
  await read()
  const [pending]=await readTasks(task.id)
  assert.equal(awaitingReceipt(pending.juejin),true)
  assert.deepEqual(checkableTargets(pending),['juejin'])
  assert.deepEqual(unsentTargets(pending),[])
  await assert.rejects(deliver({...pending},'juejin'),/先核对/)
  const reader=detachedReceiptReader(pending,'juejin')
  await reader()
  assert.deepEqual((await readTasks(task.id))[0].juejin,pending.juejin)
  status={result:{url:'https://juejin.cn/editor/drafts/123'}}
  await reader()
  assert.equal((await readTasks(task.id))[0].juejin.url,status.result.url)
  const afterCommit=calls.length
  await reader()
  assert.equal(calls.length,afterCommit)
  assert.ok(calls.every(m=>m.type==='deliveryStatus'&&!m.html&&!m.images))
})

test('invalid replies and disconnected extensions do not leave history stuck or turn into success',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'no-worker',created:1,article:{id:'b',title:'回执',body:'正文',targets:['wechat','csdn']},
    wechat:{state:'sending',attempt:'wx'},csdn:{state:'sending',attempt:'blog'}}
  await saveTask(task)
  let now=0
  t.mock.method(Date,'now',()=>now)
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    calls.push(m)
    reply(m.platform==='wechat'?undefined:{result:{url:'https://example.org/other'}})
  }
  const history=(await readHistoryPage(1)).rows[0]
  const read=detachedReceiptReader(history,'wechat')
  const invalid=detachedReceiptReader(history,'csdn')
  for(const at of [0,6000]){
    now=at
    await assert.rejects(read(),/暂时无法读取任务回执/)
    await assert.rejects(invalid(),/回执格式无效/)
  }
  now=12000
  await Promise.all([read(),invalid()])
  const [pending]=await readTasks(task.id)
  assert.match(pending.wechat.message,/恢复扩展连接/)
  assert.match(pending.csdn.message,/回执格式无效/)
  assert.deepEqual(checkableTargets(pending),task.article.targets)
  assert.equal((await readHistoryPage(1,{status:'attention'})).total,1)
  assert.equal((await readHistoryPage(1,{status:'created'})).total,0)
  assert.ok(calls.every(m=>m.type==='wechatStatus'||m.type==='deliveryStatus'))
  assert.deepEqual(pending.article,task.article)
})

test('alternating upload and recovery ticks eventually unblock controls but never submit again',async t=>{
  const calls=mockDeliveryWindow(t)
  const article={id:'loops',title:'轮询',body:'<p>模拟稿件</p>',targets:['tencent']}
  const task={id:'repeat-worker',created:1,article,tencent:{state:'sending',attempt:'original'}}
  await saveTask(task)
  let now=0
  t.mock.method(Date,'now',()=>now)
  const upload={percent:55,label:'上传图片 7/11'},reset={percent:34,label:'恢复上传'}
  let progress=upload
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m);reply({progress})}
  const read=detachedReceiptReader(task,'tencent')
  for(const [at,tick] of [[0,upload],[20000,reset],[200000,upload],[410000,reset],[620001,upload]]){
    now=at
    progress=tick
    await read()
  }
  const [pending]=await readTasks(task.id)
  assert.equal(pending.tencent.reason,'receipt')
  assert.deepEqual(pending.tencent.stalled,upload)
  assert.deepEqual(checkableTargets(pending),['tencent'])
  await assert.rejects(deliver({...pending},'tencent'),/核对/)
  assert.ok(calls.every(m=>m.type==='deliveryStatus'))
})

test('distinct pictures sharing the same percent and new save steps get a fresh receipt deadline',async t=>{
  const {progressDeadline}=await import('../../studio/src/deliveryProgress.ts')
  let now=0
  t.mock.method(Date,'now',()=>now)
  const expired=progressDeadline()
  for(let i=1;i<=6;i++){
    now+=190000
    assert.equal(expired({percent:71,label:'图片 '+i+'/1000'}),false)
  }
  assert.equal(expired({percent:94,label:'正在保存'}),false)
  now+=120000
  assert.equal(expired({percent:94,label:'核对图片'}),false)
  now+=180001
  assert.equal(expired({percent:94,label:'正在保存'}),true)
  assert.equal(expired({percent:96,label:'核对图片'}),false)
})

test('InfoQ keeps polling a slow upload across refresh and accepts its receipt without sending again',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'slow-infoq',created:1,article:{id:'c',title:'多图',body:'正文',targets:['infoq']},
    infoq:{state:'sending',attempt:'infoq-1'}}
  await saveTask(task)
  let now=0
  t.mock.method(Date,'now',()=>now)
  const progress={percent:84,label:'写入标题和正文'}
  const url='https://xie.infoq.cn/draft/123'
  let reply={progress}
  window.chrome.runtime.sendMessage=(id,m,cb)=>{calls.push(m);cb(reply)}
  const read=detachedReceiptReader(task,'infoq')
  assert.deepEqual(await read(),progress)
  now=185000
  assert.deepEqual(await read(),progress)
  assert.equal((await readTasks(task.id))[0].infoq.state,'sending')
  reply={result:{url}}
  await read()
  assert.deepEqual((await readTasks(task.id))[0].infoq,{state:'created',url})
  assert.ok(calls.every(m=>m.type==='deliveryStatus'))
})

test('InfoQ bounds idle upload, suffix recovery and each readback independently',async t=>{
  const {progressDeadline}=await import('../../studio/src/deliveryProgress.ts')
  let now=0
  t.mock.method(Date,'now',()=>now)
  const stale=progressDeadline('infoq')
  const upload={percent:89,label:'载入正文图片 6/10'}
  const check={percent:94,label:'核对草稿'}
  assert.equal(stale(check),false)
  now+=120000
  assert.equal(stale(upload),false)
  now+=180001
  assert.equal(stale(upload),false)
  now+=420000
  assert.equal(stale(upload),true)
  const retry={percent:94,label:'重开并核对 InfoQ 草稿（2/3）'}
  assert.equal(stale(retry),false)
  now+=180001
  assert.equal(stale(retry),true)
})

test('stale progress after refresh stays suppressed across reopens and accepts only the matching late link',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'slow-worker',created:1,article:{id:'c',title:'保存中',body:'正文',targets:['tencent']},
    tencent:{state:'sending',attempt:'tencent-1'}}
  await saveTask(task)
  let now=0
  t.mock.method(Date,'now',()=>now)
  const progress={percent:92,label:'保存中'}
  window.chrome.runtime.sendMessage=(id,m,reply)=>{calls.push(m);reply({progress})}
  const read=detachedReceiptReader(task,'tencent')
  assert.deepEqual(await read(),progress)
  now=180001
  assert.equal(await read(),undefined)
  const [pending]=await readTasks(task.id)
  assert.equal(pending.tencent.reason,'receipt')
  assert.deepEqual(pending.tencent.stalled,progress)
  assert.equal(await syncDetachedDelivery(pending,'tencent'),undefined)
  const link={...task,tencent:{state:'created',url:'https://cloud.tencent.com/developer/article/write-new?draftId=123'}}
  assert.equal(await saveTaskResult(link,'tencent',{state:'sending',attempt:'earlier'}),false)
  assert.equal(await saveTaskResult(link,'tencent',{...task.tencent,preparing:{}}),false)
  assert.equal(await saveTaskResult(link,'tencent',task.tencent),true)
  assert.deepEqual((await readTasks(task.id))[0].tencent,link.tencent)
  assert.ok(calls.every(m=>m.type==='deliveryStatus'))
})

test('checking an active worker after disconnection returns immediately and never posts another draft',async t=>{
  const messages=mockDeliveryWindow(t)
  const task={id:'manual-check',created:1,article:{id:'a',body:'内容',title:'测试',targets:['wechat','juejin']},
    wechat:{state:'sending',attempt:'wx'},juejin:{state:'error',message:'未确认',reason:'receipt'}}
  await saveTask(task)
  const standard=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return standard(id,m,reply)
    messages.push(m)
    if(messages.length>2)return reply({error:'重复查询'})
    reply({progress:{percent:92,label:'保存中'}})
  }
  for(const platform of task.article.targets)await assert.rejects(recoverDelivery(task,platform),/文章编辑器会继续核对/)
  assert.deepEqual(messages.map(m=>m.type),['wechatStatus','deliveryStatus'])
  assert.deepEqual((await readTasks(task.id))[0],task)
})

test('a saved ID in a live or detached receipt prevents media reads and another write',async t=>{
  const starts=mockDeliveryWindow(t)
  const task={id:'draft-id',created:1,article:{id:'a',title:'原稿',body:'<p>内容<img src="https://example.com/old.png"></p>',targets:['toutiao']}}
  await saveTask(task)
  const url='https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=123'
  let result={error:'编辑器未就绪',hasDraftId:true}
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['toutiao'],deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStart'){starts.push(m);return reply({accepted:true})}
    reply({result})
  }
  await deliver({...task},'toutiao',{},async()=>'image')
  const [snapshot]=await readTasks(task.id)
  assert.equal(snapshot.toutiao.reason,'draftId')
  assert.deepEqual(checkableTargets(snapshot),['toutiao'])
  const detached={...task,id:'detached-id',toutiao:{state:'error',reason:'receipt',message:result.error}}
  await saveTask(detached)
  await syncDetachedDelivery(detached,'toutiao')
  assert.equal((await readTasks(detached.id))[0].toutiao.reason,'draftId')
  result={url}
  await deliver(snapshot,'toutiao',{confirmedNoDraft:true},async()=>assert.fail('expired image'))
  assert.equal(starts.length,2)
  assert.equal(starts[1].verifyOnly,true)
  assert.equal(starts[1].confirmedNoDraft,false)
  assert.deepEqual(starts[1].images.map(i=>i.source),[''])
  assert.equal((await readTasks(task.id))[0].toutiao.url,url)
})

for(const [platform,url] of [
  ['csdn','https://editor.csdn.net/md/?articleId=123'],
  ['huawei','https://huaweicloud.atomgit.com/creator/post?type=article&id=456']
])test(platform+' recovers the issued ID without re-rendering the body or loading expired files',async t=>{
  mockDeliveryWindow(t)
  const starts=[]
  const article={id:'a',title:'核对稿件',excerpt:'这是一段简介',targets:[platform],cover:'/_linkgo/files/image/expired',
    body:'<p>原稿正文<img src="https://example.org/missing"></p>',markdown:'原稿正文'}
  const task={id:'check-digest-'+platform,created:1,article,[platform]:{state:'error',reason:'draftId',message:'重开失败'}}
  await saveTask(task)
  window.chrome.runtime.sendMessage=(_,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:[platform],deliveryJobs:true,quietDelivery:true,articleExcerpt:true})
    if(m.type==='deliveryStart'){starts.push(m);return reply({accepted:true})}
    assert.equal(m.type,'deliveryStatus')
    if(!starts.length)return reply({result:{error:'重开失败',hasDraftId:true}})
    reply({attempt:starts.at(-1).attempt,result:{url,excerptMismatch:true}})
  }
  await recoverDelivery(task,platform)
  const [saved]=await readTasks(task.id)
  assert.equal(starts.length,1)
  const [check]=starts
  assert.equal(check.verifyOnly,true)
  assert.equal(check.requireDraftId,true)
  assert.equal(check.confirmedNoDraft,false)
  assert.deepEqual(check.images,[])
  assert.equal(check.excerpt,article.excerpt)
  assert.equal(check.html,'')
  assert.equal(check.markdown,'')
  assert.doesNotMatch(JSON.stringify(check),/expired|missing|原稿正文/)
  assert.deepEqual(saved[platform],{state:'created',url,excerptMismatch:true,coverPlacement:platform==='huawei'?'native':'firstImage'})
  const missing={...task,id:'missing-digest-'+platform}
  await saveTask(missing)
  for(const status of [{unknown:true},{result:{error:'没有找到回执'}}]){
    window.chrome.runtime.sendMessage=(_,m,reply)=>{
      if(m.type==='capabilities')return reply({platforms:[platform],deliveryJobs:true,quietDelivery:true})
      assert.equal(m.type,'deliveryStatus')
      reply(status)
    }
    await assert.rejects(recoverDelivery(missing,platform),/原稿编号记录/)
    assert.equal((await readTasks(missing.id))[0][platform].reason,'draftId')
  }
})

test('a late Baijiahao hint survives detached recovery, opening and resetting only issue checks',async t=>{
  mockDeliveryWindow(t)
  const candidateId='9876543210987654321'
  const task={id:'check-bjh',created:1,article:{id:'a',title:'测试稿',body:'<p>正文</p>',targets:['baijiahao']},
    baijiahao:{state:'sending',attempt:'pending'}}
  await saveTask(task)
  const starts=[]
  let result={error:'百家号未确认保存。已找到同名草稿',candidateId}
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return reply({platforms:['baijiahao'],deliveryJobs:true,quietDelivery:true,baijiahaoHint:true})
    if(m.type==='deliveryStatus')return reply({result})
    assert.equal(m.type,'deliveryStart')
    starts.push(m)
    if(m.resetCandidate)result={error:'百家号未确认保存。当前草稿列表未找到同名稿件'}
    reply({accepted:true})
  }
  await syncDetachedDelivery(task,'baijiahao')
  const [failed]=await readTasks(task.id)
  assert.equal(failed.baijiahao.candidateId,candidateId)
  await recoverDelivery(failed,'baijiahao',false,candidateId,true)
  const [checked]=await readTasks(task.id)
  assert.equal(checked.baijiahao.candidateId,candidateId)
  assert.equal(checked.baijiahao.state,'error')
  await recoverDelivery(checked,'baijiahao',false,'')
  assert.equal(starts.length,2)
  assert.equal(starts[0].candidateId,candidateId)
  assert.equal(starts[0].waitForCandidate,true)
  assert.equal(starts[1].resetCandidate,true)
  assert.equal(starts[1].candidateId,undefined)
  assert.ok(starts.every(m=>m.verifyOnly&&!m.confirmedNoDraft&&!m.repair))
  assert.equal((await readTasks(task.id))[0].baijiahao.candidateId,undefined)
})

test('invalid draft ID flags cannot promote a job to saved or lock an unrelated adapter',async t=>{
  mockDeliveryWindow(t)
  const {readJobStatus}=await import('../../studio/src/deliveryReceipts.ts')
  for(const [platform,result] of [
    ['toutiao',{url:'https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=123',hasDraftId:true}],
    ['toutiao',{error:'登录过期',hasDraftId:'true'}],
    ['aliyun',{error:'登录过期',hasDraftId:true}],
    ['csdn',{error:'未确认',candidateId:'123'}],
    ['baijiahao',{error:'未确认',candidateId:'123&next=other'}],
    ['baijiahao',{error:'未确认',candidateId:'123',hasDraftId:true}],
    ['baijiahao',{url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=123',candidateId:'123'}]
  ]){
    window.chrome.runtime.sendMessage=(id,m,reply)=>reply({result})
    await assert.rejects(readJobStatus('wrong-id',platform),{name:'Error'})
  }
})

test('a manual check with a missing local receipt keeps late CSDN and WeChat recovery active',async t=>{
  const messages=mockDeliveryWindow(t)
  const article={id:'a',title:'原稿',body:'正文',targets:['wechat','csdn']}
  const task={id:'manual-empty',created:1,article,wechat:{state:'sending',attempt:'wx'},csdn:{state:'sending',attempt:'blog'}}
  await saveTask(task)
  const standard=window.chrome.runtime.sendMessage
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    if(m.type==='capabilities')return standard(id,m,reply)
    messages.push(m)
    reply({unknown:true})
  }
  await Promise.all(article.targets.map(p=>recoverDelivery(task,p)))
  const [pending]=await readTasks(task.id)
  assert.ok(article.targets.every(p=>awaitingReceipt(pending[p])))
  for(const platform of article.targets)await assert.rejects(recoverDelivery(pending,platform),/扩展没有这条任务的回执/)
  assert.deepEqual((await readTasks(task.id))[0],pending)
  window.chrome.runtime.sendMessage=(id,m,reply)=>{
    messages.push(m)
    reply({result:m.platform==='wechat'?{mediaId:'103'}:{url:'https://editor.csdn.net/md/?articleId=567'}})
  }
  await Promise.all(article.targets.map(p=>syncDetachedDelivery(pending,p)))
  const [after]=await readTasks(task.id)
  assert.equal(after.wechat.mediaId,'103')
  assert.equal(after.csdn.state,'created')
  assert.ok(messages.every(m=>m.type.endsWith('Status')))
})

test('managing a nested image leaves URL parentheses, the outer link and its title intact',()=>{
  const md='[![图 1](https://cdn.example/photo(v2).png?size=(50) "图片标题")](https://example.org "网页")'
  const [item]=articleResources(md)
  assert.equal(item.url,'https://cdn.example/photo(v2).png?size=(50)')
  const named=md.slice(0,item.from)+renameResource(item,'图 [第二版]')+md.slice(item.to)
  assert.equal(named,md.replace('图 1','图 \\[第二版\\]'))
  assert.equal(articleResources(named)[0].label,'图 [第二版]')
  const content=document.createElement('template')
  content.innerHTML=renderMarkdown(named,new Map())
  const image=content.content.querySelector('a img')
  assert.equal(image.alt,'图 [第二版]')
  assert.equal(image.getAttribute('src'),item.url)
  assert.equal(image.parentElement.getAttribute('href'),'https://example.org')
})

test('file management skips code, resolves references and edits only the selected occurrence',()=>{
  const src=['    ![缩进](ignore.png)','', '~~~~md','![示例](ignore.png)','~~~','![示例](ignore2.png)','~~~~',
    '', '\x60\x60![文字](ignore.png)\x60\x60','', '![第一处][PHOTO] ![photo][] ![photo]','',
    '[photo]: <https://example.org/测试 图(2).png> "说明"','', '[photo]: ignore.png'].join('\n')
  const items=articleResources(src)
  assert.equal(items.length,3)
  assert.ok(items.every(item=>item.url==='https://example.org/测试 图(2).png'))
  assert.deepEqual(items.map(i=>i.markup),['![第一处][PHOTO]','![photo][]','![photo]'])
  for(const item of items){
    const named=src.slice(0,item.from)+renameResource(item,'新名称')+src.slice(item.to)
    const next=articleResources(named)
    assert.deepEqual(next.map(i=>i.url),items.map(i=>i.url))
    assert.equal(next.filter(i=>i.label==='新名称').length,1)
    const removed=src.slice(0,item.from)+src.slice(item.to)
    assert.equal(articleResources(removed).length,2)
  }
})

test('uploaded filenames stay literal when renaming attachments and unrelated text links stay out of the list',()=>{
  const url='/_linkgo/files/file/c001-abc'
  const name='草稿 [2] **修改** <u> .pdf'
  const md=fileMarkup(name,url,'file')+'\n\n[文档](https://example.org) [另一份][doc]\n\n[doc]: '+url
  const files=articleResources(md)
  assert.deepEqual(files.map(item=>item.kind),['file','file'])
  assert.equal(files[0].label,name)
  assert.equal(renameResource(files[1],'副本'),'[副本][doc]')
  const doc=document.createElement('template')
  doc.innerHTML=renderMarkdown(md,new Map())
  assert.equal(doc.content.querySelector('.md-attachment').textContent,name)
  assert.equal(doc.content.querySelector('strong,u'),null)
})

const {unzipSync,strFromU8,zipSync,strToU8}=createRequire(new URL('../../studio/package.json',import.meta.url))('fflate')
const unpack=async blob=>unzipSync(new Uint8Array(await blob.arrayBuffer()))
const snapshot=source=>({title:'散步 #1 [东区] 🌳',source,images:new Map()})
const png=()=>new Blob(['png'],{type:'image/png'})

test('Batch repair matches unique names only, ignores picker order, ambiguous signatures and code',async()=>{
  const {matchOriginals}=await import('../../studio/src/editorResources.ts')
  const source=[
    '![第一处](https://img.test/%E7%8C%AB.png?sign=secret)',
    '![第二处](https://img.test/%E7%8C%AB.png?sign=secret)',
    '![有歧义](https://img.test/repeat.jpg?a=1)',
    '![不同图](https://img.test/repeat.jpg?a=2)',
    '![重复文件](https://img.test/copy.png)',
    '〔图片未导入：café.png〕',
    '![不猜测](https://img.test/opaque)',
    '~~~','![示例](https://img.test/example.png)','~~~'
  ].join('\n\n')
  const files=['cafe\u0301.png','repeat.jpg','example.png','copy.png','COPY.PNG','猫.PNG','extra.png']
    .map(name=>new File(['png'],name,{type:'image/png'}))
  const matches=matchOriginals(articleResources(source),files)
  assert.deepEqual(matches.map(m=>[m.file.name,m.items.map(i=>i.line)]),[['猫.PNG',[1,3]],['cafe\u0301.png',[11]]])
})

test('Preflight uses the frozen file size and MIME even when the external preview already loaded',async()=>{
  const src='https://img.test/file'
  const files=new Map([[src,new Blob([new Uint8Array(5*1024*1024)],{type:'image/gif'})]])
  const plan={pictures:[src],allowed:['huaweidev','csdn'],changes:[],blocked:[]}
  const {failed,report}=await checkDistributionPictures(plan,undefined,true,controller.signal,undefined,files)
  assert.deepEqual(failed,[])
  assert.deepEqual(report.allowed,['csdn'])
  assert.match(report.blocked[0].message,/第 1 张图片.*GIF/)
})

test('Frozen task files are checked once by stored path and attributed to their body positions and cover',async()=>{
  const {references}=await import('../../studio/src/storageUsage.ts')
  const src='https://img.test/file?token=private'
  const path='/_linkgo/files/image/'+'1'.repeat(64)
  const article={body:'<p><img src="'+src+'"><img src="'+src+'"></p>',targets:['csdn'],cover:src,
    savedPictures:new Map([[src,path]])}
  assert.deepEqual([...references(article)],[path])
  const calls=[]
  const result=await createTaskPictureCheck(article,async keys=>{calls.push(keys);return keys})(controller.signal)
  assert.deepEqual(calls,[[path]])
  assert.deepEqual(result.failed,[path])
  assert.deepEqual(result.problems,['正文第 1、2 张图片无法读取','封面图片无法读取'])
})

test('preflight refreshes an empty cached 200 once and respects refusal, backoff and cancellation',async t=>{
  const {fetchSourceImage}=await import('../../studio/src/sourceArticle.ts')
  const {IncompleteImage,ImageBackoff}=await import('../../extension/imageMetadata.mjs')
  const url='https://images.example.org/p.png?sig=private'
  const headers={'content-type':'image/png'}
  const responses=[],requests=[]
  const signal=new AbortController()
  t.mock.method(globalThis,'fetch',async(address,options)=>{
    assert.equal(address.href,url)
    requests.push(options)
    return responses.shift()
  })
  const read=()=>fetchSourceImage(url,signal.signal,true,true)
  responses.push(new Response('',{headers}),new Response('ok',{headers}))
  assert.equal(await (await read()).text(),'ok')
  assert.equal(requests.length,2)
  assert.equal(requests[0].cache,undefined)
  assert.equal(requests[1].cache,'reload')
  assert.equal(requests[1].signal,requests[0].signal)
  assert.equal(requests[1].credentials,'omit')
  responses.push(new Response('',{headers}),new Response('',{headers}))
  await assert.rejects(read(),IncompleteImage)
  assert.equal(requests.length,4)
  for(const [reply,expected] of [
    [new Response('',{headers:{...headers,'retry-after':'20'}}),ImageBackoff],
    [new Response(null,{status:403}),/无法获取原图/],
    [new Response('<html>login</html>',{headers}),/未返回图片/],
    [new Response(null,{status:204,headers}),/无法获取原图/]
  ]){
    responses.push(reply)
    const count=requests.length
    await assert.rejects(read(),expected)
    assert.equal(requests.length,count+1)
  }
  responses.push(new Response('',{headers}))
  const pending=read()
  setTimeout(()=>signal.abort(),20)
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(requests.length,9)
})

test('A shared eight-image check isolates failed positions and retries only those originals',async t=>{
  const {prepareOriginals}=await import('../../studio/src/distributionImages.ts')
  globalThis.location=new URL('chrome-extension://test/index.html')
  t.after(()=>{delete globalThis.location})
  const originals=new Map(),calls=[]
  const pictures=Array.from({length:8},(_,i)=>'https://cdn.example.org/img/'+i+'?sign=secret')
  const allowed=['csdn','wechat','tencent','51cto','infoq','juejin','zhihu','huawei','huaweidev','aliyun','volcengine','bilibili','toutiao']
  const plan={allowed,blocked:[],changes:[],pictures:[...pictures,pictures[0]]}
  let denied=true
  const scan=()=>prepareOriginals(plan,undefined,originals,controller.signal,()=>{},async src=>{
    calls.push(src)
    if(denied&&src===pictures[0])throw new TypeError(src)
    return png()
  })
  const report=await scan()
  assert.deepEqual(report.allowed,['infoq','zhihu'])
  assert.equal(report.blocked.length,11)
  assert.match(report.remoteIssue,/第 1 张图片.*11 个平台/)
  assert.doesNotMatch(report.remoteIssue,/secret|sign|\/img/)
  denied=false
  assert.deepEqual((await scan()).allowed,allowed)
  assert.equal(calls.length,9)
  assert.equal(calls.at(-1),pictures[0])
  assert.equal(originals.size,8)
  const cover={...plan,covers:{wechat:'https://cdn.example.org/cover'}}
  const review=await prepareOriginals(cover,undefined,originals,controller.signal,()=>{},async()=>{throw Error('private')})
  assert.deepEqual(review.blocked.map(b=>b.platform),['wechat'])
  assert.match(review.remoteIssue,/封面/)
})

test('Offline export freezes linked files only, keeps ordinary links and refuses partial output',async t=>{
  const address='https://cdn.example.org/asset.png?sig=test'
  const source='[链接]('+address+')\n\n![示例]('+address+')\n\n![重复][picture]\n\n[picture]: '+address+'\n\n`'+address+'`'
  const item={...snapshot(source),excerpt:'独立摘要',cover:address}
  let requested=0,denied=false
  globalThis.createImageBitmap=async()=>({close(){}})
  t.after(()=>{delete globalThis.createImageBitmap})
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requested++
    assert.equal(String(url),address)
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    if(denied)return new Response('error',{status:403})
    return new Response(png())
  })
  await exportMarkdown(item,controller.signal,()=>{})
  assert.equal(requested,0)
  const {blob,filename}=await exportMarkdown({...item,offline:true},controller.signal,()=>{})
  assert.equal(requested,1)
  const bundle=await unpack(blob)
  const md=strFromU8(Object.entries(bundle).find(([path])=>path.endsWith('.md'))[1])
  assert.ok(md.includes('[链接]('+address+')'))
  assert.ok(md.includes('`'+address+'`'))
  assert.equal((md.match(/cover\.png/g)||[]).length,2)
  const plan=await inspectArchive(new File([blob],filename),controller.signal)
  assert.equal(plan.pictures.length,2)
  assert.ok(plan.pictures.every(p=>p.file))
  denied=true
  await assert.rejects(exportMarkdown({...item,offline:true},controller.signal,()=>{}),/第 1 个素材无法读取/)
})

test('single article Markdown and ZIP keep the exact excerpt outside body rendering and local assets',async()=>{
  const excerpt='  文档 "v1" 👩‍💻\r\n---\n# 不是标题\n![独立](missing.png) <img src="x"> \\alpha\u2028尾部  '
  const {signal}=controller
  for(const cover of [undefined,local]){
    const source='## 章节\n\n$a_b$\n\n'+(cover?'![图片]('+local+')':'正文')
    const data={...snapshot(source),excerpt,cover}
    const {blob,filename}=await exportMarkdown(data,signal,()=>{},async()=>png())
    const file=new File([blob],filename)
    const plan=cover?await inspectArchive(file,signal):await inspectMarkdown(file,[])
    assert.equal(plan.title,data.title)
    assert.equal(plan.excerpt,excerpt)
    assert.deepEqual(plan.missing,[])
    assert.equal(plan.pictures.length,cover?1:0)
    const restored=await importMarkdown(plan,signal,()=>{},async()=>local)
    assert.equal(restored.excerpt,excerpt)
    assert.equal(restored.cover,cover)
    assert.equal(restored.markdown,source)
    assert.doesNotMatch(restored.body,/missing\.png|description|不是标题/)
    if(!cover){
      const raw=await blob.text()
      assert.ok(raw.startsWith('---\nlinkgo: 1\ndescription: "'))
      assert.ok(!raw.includes('<img'))
      const windows=await inspectMarkdown(selected(filename,'\ufeff'+raw.replaceAll('\n','\r\n')),[])
      assert.equal(windows.excerpt,excerpt)
      assert.equal(windows.source,source)
    }
  }
})

test('extension capture preserves keyboard samples and only forwards the canonical monospace font',async()=>{
  const original=capture(csdn,'<h1 id="articleContentId">技术文章</h1><div id="article_content"><div id="content_views">'+
    '<p>按 <kbd>Ctrl</kbd> + <kbd>K</kbd>，运行 <span style="font-family:Consolas;font-weight:bold;background:url(https://example.org/a)">npm test</span></p>'+
    '<p>输出 <samp>ok</samp> 与 <var>n</var></p>'+
    '<p><span style="white-space:pre-wrap;font-family:monospace">first\n  second</span></p></div></div>')
  assert.doesNotMatch(original.html,/example\.org|Consolas/i)
  const view=template((await prepare(original)).body)
  assert.equal(view.querySelector('strong code').textContent,'npm test')
  assert.deepEqual([...view.querySelectorAll('p code')].map(n=>n.textContent),['Ctrl','K','npm test','ok'])
  assert.equal(view.querySelector('pre code').textContent,'first\n  second')
  assert.equal(view.querySelector('em').textContent,'n')
})

test('plain and bundled backups preserve URL titles and never consume an untitled first section',async()=>{
  const source='# 一级标题\n\n正文'
  for(const title of ['我的主页 https://example.com/path','作者 alice@example.com','www.example.com','']){
    for(const cover of [undefined,local]){
      const excerpt=cover?'章节简介':undefined
      const {blob,filename}=await exportMarkdown({...snapshot(source),title,cover,excerpt},controller.signal,()=>{},async()=>png())
      const file=new File([blob],filename)
      const plan=cover?await inspectArchive(file,controller.signal):await inspectMarkdown(file,[])
      const restored=await importMarkdown(plan,controller.signal,()=>{},async()=>local)
      assert.equal(restored.title,title)
      assert.equal(restored.excerpt,excerpt)
      assert.equal(restored.markdown,source)
    }
  }
})

test('local reference pictures keep literal Markdown punctuation in their captions after restore',async()=>{
  const {pictureLabel}=await import('../../studio/src/articleFiles.ts')
  const labels=['~~删除~~','[原图](https://example.com)','&copy;','a **strong** b','注释[^1]']
  const source=labels.map(label=>'!['+pictureLabel(label)+'][ref]').join('\n\n')+'\n\n[ref]: sample.png'
  const plan=await inspectMarkdown(selected('sample.md',source),[selected('sample.png','picture')])
  const restored=await importMarkdown(plan,controller.signal,()=>{},async()=>local)
  assert.deepEqual(Array.from(template(restored.body).querySelectorAll('img'),img=>img.alt),labels)
})

test('blank excerpts keep legacy Markdown, unrelated or damaged metadata stays in the article',async()=>{
  const {blob}=await exportMarkdown({...snapshot('正文'),title:'标题',excerpt:' \n '},controller.signal,()=>{})
  assert.equal(await blob.text(),'# 标题\n\n正文')
  for(const content of ['description: "别人写的"','linkgo: 2\ndescription: "未来格式"',
    'linkgo: 1\ndescription: "正文"\ntags: [a]','linkgo: 1\ndescription: "bad\\q"']){
    const source='---\n'+content+'\n---\n\n# 标题\n\n正文'
    const plan=await inspectMarkdown(selected('test.md',source),[])
    assert.equal(plan.source,source)
    assert.equal(plan.excerpt,undefined)
  }
  await assert.rejects(inspectMarkdown(selected('test.md','---\nlinkgo: 1\ndescription: "只有简介"\n---\n'),[]),/正文/)
})

test('Markdown and ZIP export editable Typora math without changing the draft, code, metadata or image paths',async()=>{
  const equation='v=\\frac{1200}{900}\\approx 1.33'
  const source=['## 晨间路线','### 速度校对','用 $v=d/t$ 计算均速。','$$'+equation+'$$',
    '行内 \\( x_i \\) 与 \\(x\\)2。','\\[a+b\\]','~~~python\nprint("$$x$$")\n~~~','末段'].join('\n\n')
  const expected=source.replace('$$'+equation+'$$',()=>['$$',equation,'$$'].join('\n'))
    .replace('\\( x_i \\)','$x_i$').replace('\\[a+b\\]',()=> '$$\na+b\n$$')
  for(const bundled of [false,true]){
    const tail=bundled?'\n\n![实测图]('+local+')':''
    const data={...snapshot(source+tail),excerpt:'简介 $$a$$'}
    const {blob,filename}=await exportMarkdown(data,controller.signal,()=>{},async()=>png())
    assert.equal(data.source,source+tail)
    const file=new File([blob],filename)
    const plan=bundled?await inspectArchive(file,controller.signal):await inspectMarkdown(file,[])
    assert.equal(plan.excerpt,data.excerpt)
    assert.deepEqual(plan.missing,[])
    assert.equal(plan.source,expected+(bundled?'\n\n![实测图](assets/file-1.png)':''))
    const draft=await importMarkdown(plan,controller.signal,()=>{},async()=>local)
    assert.equal(template(draft.body).querySelectorAll('.article-formula').length,5)
  }
})

test('export keeps math fences stable, respects quote and list prefixes and skips examples, links and table cells',async()=>{
  const literal=['\x60$$inline code$$\x60','    $$indented$$','\\$5 与 \\$8','[链接](https://example.org/$$file$$)',
    '![\\(alt\\)](https://example.org/i.png)','|说明|公式|\n|---|---|\n|费用|$$x$$|','$$\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n$$'].join('\n\n')
  const source=literal+'\n\n> $$x$$\n\n1. $$y$$\n\n\\[\nz\n\\]'
  const expected=literal+'\n\n> $$\n> x\n> $$\n\n1. $$\n   y\n   $$\n\n$$\nz\n$$'
  for(const body of [source,expected]){
    const {blob}=await exportMarkdown(snapshot(body),controller.signal,()=>{})
    assert.ok((await blob.text()).endsWith('\n\n'+expected),await blob.text())
  }
})

test('a literal backslash before an opening bracket cannot consume the next editable equation',async()=>{
  const {markdownFormulaRanges}=await import('../../studio/src/markdown.ts')
  const source='保留 \\\\( 和 \\\\[，行内 \\(x_i\\) 与 $y$。\n\n\\[z\\]'
  const formulas=Array.from(markdownFormulaRanges(source),({start,length})=>source.slice(start,start+length))
  assert.deepEqual(formulas,['\\(x_i\\)','$y$','\\[z\\]'])
  const {blob,filename}=await exportMarkdown(snapshot(source),controller.signal,()=>{})
  const plan=await inspectMarkdown(new File([blob],filename),[])
  assert.equal(plan.source,'保留 \\\\( 和 \\\\[，行内 $x_i$ 与 $y$。\n\n$$\nz\n$$')
  const draft=await importMarkdown(plan,controller.signal,()=>{},async()=>local)
  assert.equal(template(draft.body).querySelectorAll('.article-formula').length,3)
})

test('nested list and quote formulas keep their containers through Markdown and ZIP round trips',async()=>{
  const samples=[
    ['- > $$x_1$$','- > $$\n  > x_1\n  > $$','ul > li > blockquote','x_1'],
    ['12. > - \\[y_2\\]','12. > - $$\n    >   y_2\n    >   $$','ol > li > blockquote > ul > li','y_2'],
    ['> - 1. $$z_3$$','> - 1. $$\n>      z_3\n>      $$','blockquote > ul > li > ol > li','z_3'],
    ['> $$\n> a+b\n>   $$','> $$\n> a+b\n>   $$','blockquote','a+b']
  ]
  for(const [source,expected,selector,tex] of samples){
    for(const bundled of [false,true]){
      const tail=bundled?'\n\n![图]('+local+')':''
      for(const input of new Set([source,expected])){
        const {blob,filename}=await exportMarkdown(snapshot(input+tail),controller.signal,()=>{},async()=>png())
        const file=new File([blob],filename)
        const plan=bundled?await inspectArchive(file,controller.signal):await inspectMarkdown(file,[])
        assert.equal(plan.source,expected+(bundled?'\n\n![图](assets/file-1.png)':''))
        const draft=await importMarkdown(plan,controller.signal,()=>{},async()=>local)
        const formula=template(draft.body).querySelector(selector+' .article-formula')
        assert.equal(formula?.textContent.slice(2,-2).trim(),tex,draft.body)
      }
    }
  }
})

test('Markdown export keeps literal code, equations and network images without requesting them',async()=>{
  const body=['###### 公式 $a_b$','![外链](https://example.org/a_(b).jpg)','~~~','![例]('+local+')','~~~'].join('\n')
  const {filename,blob}=await exportMarkdown(snapshot(body),controller.signal,()=>{},()=>assert.fail('unexpected file'))
  assert.equal(filename,'散步 #1 [东区] 🌳.md')
  const content=await blob.text()
  assert.ok(content.endsWith('\n\n'+body))
  const result=await inspectMarkdown(selected(filename,content),[])
  assert.equal(result.title,snapshot('').title)
  assert.deepEqual(result.missing,[])
  const reserved=await exportMarkdown({...snapshot('test'),title:'CON'},controller.signal,()=>{})
  assert.equal(reserved.filename,'_CON.md')
})

test('Markdown ZIP keeps image crops, PDF pages and clip offsets without duplicating the file',async()=>{
  const doc='/_linkgo/files/file/1234',clip='/_linkgo/files/video/abcd'
  const source=['[![细节]('+local+'#xywh=1,2,30,40)]('+local+')','[报告.pdf]('+doc+'#page=4)',
    '[另页.pdf]('+doc+'#page=7)','[片段]('+clip+'#t=5,8)','![原图]('+local+')',
    '[远端](https://example.org/report.pdf#page=9)'].join('\n\n')
  const reads=[]
  const {blob,filename}=await exportMarkdown(snapshot(source),controller.signal,()=>{},async path=>{
    reads.push(path)
    return path===local?png():new Blob([path],{type:path===doc?'application/pdf':'video/mp4'})
  })
  assert.equal(reads.length,3)
  const plan=await inspectArchive(new File([blob],filename),controller.signal)
  assert.match(plan.source,/\.png#xywh=1,2,30,40/)
  assert.match(plan.source,/\.pdf#page=7/)
  assert.match(plan.source,/\.mp4#t=5,8/)
  assert.equal(plan.archive.attachments.length,2)
  const restored=await importMarkdown(plan,controller.signal,()=>{},async()=>local,async file=>file.text())
  assert.equal(restored.markdown,source)
  assert.ok(restored.body.includes(doc+'#page=4'))
  assert.ok(restored.body.includes(clip+'#t=5,8'))
})

test('folder imports keep distinct anchors on shared captions and links with an encoded hash in the file name',async()=>{
  const path='图片/样例%23测试.png'
  const source=['![表头][pic]','[打开表头][pic]','[打开第二处]('+path+'#xywh=8,9,20,20)',
    '![完整图片]('+path+')','[pic]: '+path+'#xywh=1,2,30,40 "标注"'].join('\n\n')
  const file=selected('资料/文章.md',source),image=selected('资料/图片/样例#测试.png','图片')
  const plan=await inspectMarkdown(file,[file,image])
  assert.deepEqual(plan.missing,[])
  assert.equal(plan.files.length,1)
  const restored=await importMarkdown(plan,controller.signal,()=>{},async()=>local)
  assert.equal(restored.markdown,source.replaceAll(path,local))
  const content=template(restored.body)
  assert.deepEqual([...content.querySelectorAll('img')].map(el=>el.getAttribute('src')),[local+'#xywh=1,2,30,40',local])
  assert.deepEqual([...content.querySelectorAll('a')].map(el=>el.getAttribute('href')),[local+'#xywh=1,2,30,40',local+'#xywh=8,9,20,20'])
})

test('Markdown export deduplicates and round-trips local pictures, captions and reference syntax',async()=>{
  const body=['![甲](<'+local+'> "说明")','![乙][配图]','![丙](linkgo-image/0)','',
    '[配图]: '+local,'','~~~','![例]('+local+')','~~~'].join('\n')
  const draft={...snapshot(body),cover:local+'b',images:new Map([['linkgo-image/0',local]])}
  const logs=[],reads=[]
  const {filename,blob}=await exportMarkdown(draft,controller.signal,item=>logs.push(item),async url=>{reads.push(url);return png()})
  assert.ok(filename.endsWith('.zip'))
  const files=await unpack(blob)
  assert.deepEqual(reads,[local,local+'b'])
  assert.equal(logs.length,2)
  const name=draft.title+'.md'
  assert.deepEqual(Object.keys(files).sort(),['assets/file-1.png','cover.png',name].sort())
  assert.equal(strFromU8(files['cover.png']),'png')
  const source=strFromU8(files[name])
  assert.ok(source.includes('![甲](assets/file-1.png "说明")'))
  assert.ok(source.includes('[配图]: assets/file-1.png'))
  assert.ok(source.includes('![例]('+local+')'))
  const folder=Object.entries(files).map(([path,data])=>selected('稿件/'+path,data))
  const plan=await inspectMarkdown(folder.find(f=>f.name===name),folder)
  assert.deepEqual(plan.missing,[])
  assert.equal(plan.files.length,1)
  const restored=await importMarkdown(plan,controller.signal,()=>{},async()=>local+'cc')
  assert.deepEqual(Array.from(template(restored.body).querySelectorAll('img'),img=>img.getAttribute('src')),Array(3).fill(local+'cc'))
})

test('a title starting with a dot does not turn the exported manuscript into a hidden ZIP entry',async()=>{
  for(const title of ['.NET 9 实践','...笔记','._备份']){
    const data={...snapshot('第一段\n\n![配图]('+local+')'),title}
    const {filename,blob}=await exportMarkdown(data,controller.signal,()=>{},async()=>png())
    const restored=await inspectArchive(new File([blob],filename),controller.signal)
    assert.equal(restored.title,title)
    assert.ok(!filename.startsWith('.'))
    assert.equal(restored.files.length,1)
  }
})

test('a ZIP sharing a reference between pictures and text links keeps both and the optional title',async()=>{
  const body=['![图 A][pic]','[打开原图][PIC]','![pic][]','[pic]','',
    '[pic]: '+local+' "图表说明"','','~~~','[pic]: ignore.png','~~~'].join('\n')
  for(const cover of [undefined,local]){
    const {filename,blob}=await exportMarkdown({...snapshot(body),cover},controller.signal,()=>{},async()=>png())
    const files=Object.entries(await unpack(blob)).map(([path,data])=>selected('文章/'+path,data))
    for(const plan of [await inspectArchive(new File([blob],filename),controller.signal),await inspectBackupFolder(files,controller.signal)]){
      let saves=0
      const restored=await importMarkdown(plan,controller.signal,()=>{},async()=>{saves++;return local+'b'})
      assert.equal(saves,1)
      assert.equal(restored.markdown,body.replace(local,local+'b'))
      const content=template(restored.body)
      assert.deepEqual([...content.querySelectorAll('img')].map(el=>el.alt),['图 A','pic'])
      assert.deepEqual([...content.querySelectorAll('a')].map(el=>el.getAttribute('href')),[local+'b',local+'b'])
    }
  }
})

test('shared backup references survive a missing picture replacement and match only their own definitions',async()=>{
  const body=['[![缩略图][图]][图]','![图][]','![副图][副]','[其他地址](https://example.org/)','',
    '[图]: assets/file-1.png','[副]: assets/file-2.png "可见说明"'].join('\n')
  const files=[selected('文章/记录.md',body),selected('文章/assets/file-2.png','副图')]
  const missing=await inspectBackupFolder(files,controller.signal)
  assert.deepEqual(missing.missing,['assets/file-1.png'])
  const replacement=selected('补选.png','原图')
  const plan=await inspectBackupFolder(files,controller.signal,new Map([[missing.missing[0],replacement]]))
  assert.deepEqual(plan.missing,[])
  const restored=await importMarkdown(plan,controller.signal,()=>{},async file=>file===replacement?local:local+'b')
  assert.equal(restored.markdown,body.replace('assets/file-1.png',local).replace('assets/file-2.png',local+'b'))
  const content=template(restored.body)
  assert.equal(content.querySelector('a img').getAttribute('src'),local)
  assert.deepEqual([...content.querySelectorAll('a')].map(el=>el.getAttribute('href')),[local,'https://example.org/'])
})

test('footnote paragraphs survive offline ZIP restore with repeated pictures, code and backlinks',async()=>{
  const body=['资料[^1] 和复核[^1]','','[^1]: 首段','','    第二段 ![原图][pic]','',
    '    ~~~','    ![示例](example.png)','    ~~~','','    - ![复用]('+local+')',
    '    - ![尾图]('+local+'a)','','[pic]: '+local,'','## 末尾'].join('\n')
  const {blob}=await exportMarkdown(snapshot(body),controller.signal,()=>{},async()=>png())
  const files=await unpack(blob)
  const doc=Object.keys(files).find(name=>name.endsWith('.md'))
  assert.doesNotMatch(strFromU8(files[doc]),/\/_linkgo\//)
  const plan=await inspectArchive(new File([blob],'notes.zip'),controller.signal)
  assert.equal(plan.files.length,2)
  const restored=await importMarkdown(plan,controller.signal,()=>{},async file=>local+(file.name.includes('1.')?'1':'2'))
  const content=template(restored.body)
  const images=[...content.querySelectorAll('img')]
  assert.deepEqual(images.map(el=>el.alt),['原图','复用','尾图'])
  assert.equal(images[0].src,images[1].src)
  assert.notEqual(images[0].src,images[2].src)
  assert.equal(content.querySelector('pre').textContent,'![示例](example.png)')
  assert.equal(content.querySelectorAll('a[href^="#lg-note-1-"]').length,2)
  assert.equal(content.querySelector('h2').textContent,'末尾')
  checkConvertedMarkdown(content,restored.markdown)
})

test('copied merged tables and disclosures round-trip with ordinary Markdown images in the same ZIP',async()=>{
  const body=['![甲]('+local+')','<table><tr><td rowspan="2">数值</td><td><img src="'+local+'" alt="甲 &gt; 乙"></td></tr><tr><td>乙</td></tr></table>',
    '<details><summary>补充</summary><img alt="附图" src="'+local+'a"></details>','![末尾]('+local+'a)'].join('\n\n')
  const {blob}=await exportMarkdown(snapshot(body),controller.signal,()=>{},async()=>png())
  const files=await unpack(blob)
  const doc=Object.keys(files).find(name=>name.endsWith('.md'))
  assert.doesNotMatch(strFromU8(files[doc]),/\/_linkgo\//)
  assert.equal(Object.keys(files).length,3)
  const plan=await inspectArchive(new File([blob],'test.zip'),controller.signal)
  assert.equal(plan.files.length,2)
  const restored=await importMarkdown(plan,controller.signal,()=>{},async file=>local+(file.name.includes('1.')?'1':'2'))
  const content=template(restored.body)
  assert.equal(content.querySelector('td').rowSpan,2)
  assert.equal(content.querySelector('td img').alt,'甲 > 乙')
  assert.equal(content.querySelector('details img').alt,'附图')
  assert.deepEqual(Array.from(content.querySelectorAll('img'),img=>img.getAttribute('src')),[local+'1',local+'1',local+'2',local+'2'])
  await assert.rejects(exportMarkdown(snapshot(body.replace('乙</td>','<a href="/_linkgo/files/file/abc">本地附件</a></td>')),controller.signal,()=>{}),/HTML/)
})

test('Markdown export never trusts attachment names or stores a duplicate of a reused cover',async()=>{
  const body='![图]('+local+')\n\n[../../doc.pdf](/_linkgo/files/file/abc)'
  const draft={...snapshot(body),cover:local,title:'../稿件'}
  const {blob}=await exportMarkdown(draft,controller.signal,()=>{},async url=>url===local?png():new Blob(['pdf']))
  const files=await unpack(blob)
  assert.deepEqual(Object.keys(files),['cover.png','assets/file-2.pdf','_.._稿件.md'])
  const source=strFromU8(files['_.._稿件.md'])
  assert.ok(source.includes('![图](cover.png)'))
  assert.ok(source.includes('[../../doc.pdf](assets/file-2.pdf)'))
  const plan=await inspectArchive(new File([blob],'备份.zip'),controller.signal)
  assert.equal(plan.title,draft.title)
  assert.equal(plan.archive.cover,plan.files[0])
})

test('destination rewrites keep URL captions, linked images and same-origin attachment autolinks distinct',async()=>{
  const pdf='/_linkgo/files/file/abf'
  const here=window.location.origin
  const picture=here+local
  const external='https://other.example'+local
  const body=['['+picture+']('+here+pdf+')','[![图]('+picture+')]('+pdf+')',
    '<'+here+pdf+'>',here+pdf,'![网络]('+external+')','~~~\n'+here+pdf+'\n~~~'].join('\n\n')
  const items=articleResources(body)
  assert.equal(items[0].url,here+pdf)
  assert.equal(replaceResource(items[0],'/new'),'['+picture+'](/new)')
  const reads=[]
  const {blob}=await exportMarkdown(snapshot(body),controller.signal,()=>{},async url=>{
    reads.push(url)
    return url===pdf?new Blob(['data']):png()
  })
  assert.deepEqual(reads,[pdf,local])
  const files=await unpack(blob)
  const md=strFromU8(files[snapshot(body).title+'.md'])
  assert.ok(md.includes('['+picture+'](assets/file-1.bin)'),md)
  assert.ok(md.includes('[![图](assets/file-2.png)](assets/file-1.bin)'))
  assert.equal(md.split('['+here+pdf+'](assets/file-1.bin)').length,3)
  assert.ok(md.includes('![网络]('+external+')'))
  assert.ok(md.includes('~~~\n'+here+pdf+'\n~~~'))
  const plan=await inspectArchive(new File([blob],'测试.zip'),controller.signal)
  const copy=await importMarkdown(plan,controller.signal,()=>{},async()=>local,async()=>pdf)
  assert.ok(copy.markdown.includes('['+picture+']('+pdf+')'))
  assert.ok(!copy.markdown.includes('assets/'))
  await assert.rejects(exportMarkdown(snapshot('<img src="'+picture+'">'),controller.signal,()=>{}),/HTML/)
})

test('archive MIME mapping keeps audio and video separate when their container extensions match',async()=>{
  const media=['audio/webm','video/webm','audio/ogg','video/ogg','audio/flac','audio/aac']
  const source=media.map((mime,index)=>'[媒体.'+mime.split('/')[1]+'](/_linkgo/files/'+mime.split('/')[0]+'/'+index+')').join('\n\n')
  const {blob}=await exportMarkdown(snapshot(source),controller.signal,()=>{},async path=>{
    const type=media[Number(path.split('/').at(-1))]
    return new Blob([type],{type})
  })
  const plan=await inspectArchive(new File([blob],'媒体.zip'),controller.signal)
  assert.deepEqual(plan.archive.attachments.map(file=>file.type),media)
})

test('backup restores common media MIME aliases even when the displayed caption has no file extension',async()=>{
  const media=['audio/x-wav','audio/x-m4a','audio/mp3','audio/x-flac','video/x-matroska','video/x-msvideo','audio/opus']
  const source=media.map((type,i)=>'[第 '+i+' 段](/_linkgo/files/'+type.split('/')[0]+'/'+i+')').join('\n\n')
  const {blob}=await exportMarkdown(snapshot(source),controller.signal,()=>{},async path=>{
    const type=media[Number(path.split('/').at(-1))]
    return new Blob([type],{type})
  })
  const plan=await inspectArchive(new File([blob],'媒体.zip'),controller.signal)
  assert.deepEqual(plan.archive.attachments.map(file=>file.type),
    ['audio/wav','audio/mp4','audio/mpeg','audio/flac','video/x-matroska','video/x-msvideo','audio/opus'])
  const restored=await importMarkdown(plan,controller.signal,()=>{},undefined,
    async file=>'/_linkgo/files/'+file.type.split('/')[0]+'/'+media.indexOf(await file.text()))
  assert.equal(restored.markdown,source)
  assert.equal(template(restored.body).querySelectorAll('audio').length,5)
  assert.equal(template(restored.body).querySelectorAll('video').length,2)
})

test('Markdown export refuses broken local resources and never finishes after cancellation',async()=>{
  const draft=snapshot('![照片]('+local+')')
  await assert.rejects(exportMarkdown(draft,controller.signal,()=>{},async()=>{throw new Error('missing')}),/无法读取「照片」/)
  await assert.rejects(exportMarkdown(draft,controller.signal,()=>{},async()=>new Blob(['html'],{type:'text/html'})),/格式/)
  await assert.rejects(exportMarkdown(snapshot('<img src="'+local+'">'),controller.signal,()=>{}),/HTML/)
  await assert.rejects(exportMarkdown(snapshot('![未找到](linkgo-image/42)'),controller.signal,()=>{}),/请重新选择/)
  const cancel=new AbortController()
  await assert.rejects(exportMarkdown(draft,cancel.signal,()=>{},async()=>{cancel.abort();return png()}),{name:'AbortError'})
})

test('mixed retries share one body probe while preserving an unrelated cover warning',async()=>{
  const article={body:'<p><img src="'+local+'"><img src="'+local+'"></p>',cover:local+'f',targets:['baijiahao','juejin']}
  const reads=[]
  const scan=createTaskPictureCheck(article,async files=>{
    reads.push(...files)
    return files.filter(url=>url===article.cover)
  })
  const signal=new AbortController().signal
  const [full,partial]=await Promise.all([scan(signal),scan(signal,['baijiahao'])])
  assert.deepEqual(reads,[local,article.cover])
  assert.deepEqual(full.problems,['封面图片无法读取'])
  assert.deepEqual(partial.problems,[])
  assert.deepEqual(pictureReport(article,['baijiahao'],partial,full),full)
  assert.deepEqual(pictureReport(article,['juejin'],partial,full),partial)
  const same={...article,cover:local}
  assert.deepEqual(pictureReport(same,['baijiahao'],partial,{failed:[local],problems:[]}),partial)
})

test('cancelling a task scan cannot cancel a new caller or start a late cover read',async()=>{
  const article={body:'<p><img src="'+local+'"></p>',cover:local+'e',targets:['juejin']}
  const reads=[]
  const scan=createTaskPictureCheck(article,async files=>{reads.push(...files);return []})
  const stopped=new AbortController()
  const old=scan(stopped.signal)
  const current=scan(new AbortController().signal)
  stopped.abort()
  await assert.rejects(old,{name:'AbortError'})
  assert.deepEqual(await current,{failed:[],problems:[]})
  assert.deepEqual(reads,[local,local,article.cover])
})

test('locating and replacing one image keeps the caption, title and sibling references',()=>{
  const source=['# 标题','','[![旧 **图**](<https://example.org/a(b).jpg> "说明")](https://example.org)',
    '','![相同名称][ref] ![相同名称][ref]','','[ref]: https://example.org/b.jpg'].join('\n')
  const items=articleResources(source)
  assert.deepEqual(items.map(item=>item.line),[3,5,5])
  const [first,second]=items
  assert.equal(replaceResource(first,local),'![旧 **图**]('+local+' "说明")')
  const changed=source.slice(0,second.from)+replaceResource(second,local)+source.slice(second.to)
  const updated=articleResources(changed)
  assert.deepEqual(updated.map(i=>i.url),[first.url,local,'https://example.org/b.jpg'])
  assert.equal(updated[1].label,'相同名称')
  const file=articleResources('[下载资料](/_linkgo/files/file/abc "英文版")')[0]
  assert.equal(replaceResource(file,'/_linkgo/files/file/def'),'[下载资料](/_linkgo/files/file/def "英文版")')
})

test('direct backup import restores the exact images, cover and attachments, ignoring lookalike code',async()=>{
  const attachment='/_linkgo/files/file/0123-abc'
  const audio='/_linkgo/files/audio/123'
  const data=snapshot(['[下载.pdf]('+attachment+' "说明")','[录音]('+audio+')',
    '![配图][图]','[同一文件]('+attachment+')','~~~md','[例](assets/file-9.bin)','~~~','[图]: '+local].join('\n\n'))
  data.cover=local+'e'
  const file=await exportMarkdown(data,controller.signal,()=>{},async src=>src===attachment?new Blob(['pdf']):src===audio?new Blob(['abc'],{type:'audio/mpeg'}):png())
  const plan=await inspectArchive(new File([file.blob],file.filename),controller.signal)
  assert.equal(plan.files.length,1)
  assert.equal(plan.archive.cover.name,'cover.png')
  assert.deepEqual(plan.archive.attachments.map(file=>file.type),['application/octet-stream','audio/mpeg'])
  assert.equal(plan.archive.links.length,3)
  const images=[],attachments=[]
  const draft=await importMarkdown(plan,controller.signal,()=>{},async image=>{
    images.push(image)
    return image===plan.archive.cover?local+'e':local
  },async file=>{
    attachments.push(file)
    return file.type==='audio/mpeg'?audio:attachment
  })
  assert.equal(draft.cover,local+'e')
  assert.equal(draft.title,data.title)
  assert.equal(attachments.length,2)
  assert.equal(images.length,2)
  assert.equal(draft.markdown.split(attachment).length,3)
  assert.ok(draft.markdown.includes('[例](assets/file-9.bin)'))
  assert.ok(draft.markdown.includes('![配图]('+local+')'))
  const result=template(draft.body)
  assert.equal(result.querySelectorAll('a.md-attachment').length,2)
  assert.equal(result.querySelector('audio').getAttribute('src'),audio)
})

test('an extracted article backup restores the same cover, audio, Markdown attachment and photos as ZIP',async()=>{
  const sound='/_linkgo/files/audio/abc',notes='/_linkgo/files/file/123'
  const data={...snapshot(['![原图]('+local+')','[复听]('+sound+')','[备注.md]('+notes+')','[再次引用]('+notes+')'].join('\n\n')),cover:local+'e'}
  const exported=await exportMarkdown(data,controller.signal,()=>{},async url=>url===sound?
    new Blob(['audio'],{type:'audio/mpeg'}):url===notes?new Blob(['记录']):png())
  const zip=new File([exported.blob],exported.filename)
  const entries=unzipSync(new Uint8Array(await zip.arrayBuffer()))
  const files=Object.entries(entries).map(([path,bytes])=>selected('文章目录/'+path,bytes))
  const restore=plan=>importMarkdown(plan,controller.signal,()=>{},async file=>file===plan.archive.cover?local+'e':local,
    async file=>file.type==='audio/mpeg'?sound:notes)
  const original=await restore(await inspectArchive(zip,controller.signal))
  const plan=await inspectBackupFolder(files,controller.signal)
  assert.equal(plan.archive.attachments.length,2)
  assert.equal(plan.archive.links.length,3)
  const extracted=await restore(plan)
  assert.equal(extracted.markdown,data.source)
  assert.equal(extracted.body,original.body)
  assert.equal(extracted.cover,original.cover)
  assert.equal(extracted.title,original.title)
})

test('a repacked article keeps its independent cover, audio and Markdown attachment under wrapper folders',async()=>{
  const entries={
    '导出/深层/assets/file-3.md':strToU8('作为附件的笔记'),
    '导出/深层/assets/file-2.mp3':strToU8('audio'),
    '导出/深层/cover.png':strToU8('封面'),
    '导出/深层/assets/file-1.png':strToU8('配图'),
    '导出/深层/正文.md':strToU8('# 现场记录\n\n![图](assets/file-1.png)\n\n[复听](assets/file-2.mp3)\n\n[笔记](assets/file-3.md)')
  }
  const zip=new File([zipSync(entries)],'归档.zip')
  const opened=await openArticleZip(zip,controller.signal)
  assert.equal(opened.selected?.webkitRelativePath,'归档/导出/深层/正文.md')
  const folder=[selected('归档/.DS_Store'),selected('归档/导出/Thumbs.db'),
    ...Object.entries(entries).map(([path,bytes])=>selected('归档/'+path,bytes))]
  for(const plan of [opened.plan,await inspectBackupFolder(folder,controller.signal)]){
    assert.equal(plan.title,'现场记录')
    assert.equal(await plan.archive.cover.text(),'封面')
    assert.equal(await plan.files[0].text(),'配图')
    assert.deepEqual(await Promise.all(plan.archive.attachments.map(f=>f.text())),['audio','作为附件的笔记'])
    const article=await importMarkdown(plan,controller.signal,()=>{},async file=>file===plan.archive.cover?local+'e':local,
      async file=>file.type==='audio/mpeg'?'/_linkgo/files/audio/abc':'/_linkgo/files/file/123')
    assert.equal(article.cover,local+'e')
    assert.match(article.markdown,/files\/audio\/abc/)
    assert.match(article.markdown,/files\/file\/123/)
    assert.doesNotMatch(article.markdown,/assets\//)
  }
  const sibling={...entries,'另一个目录/正文.md':strToU8('其他文章')}
  assert.equal((await openArticleZip(new File([zipSync(sibling)],'集合.zip'),controller.signal)).plan,undefined)
  delete entries['导出/深层/assets/file-2.mp3']
  await assert.rejects(inspectArchive(new File([zipSync(entries)],'缺附件.zip'),controller.signal),/缺少附件/)
})

test('extracted backups above the ZIP limit pass large media through as Files and stop on cancellation',async()=>{
  const mb=1024*1024
  const block=new Blob([new Uint8Array(mb)])
  const movie=selected('导出/assets/file-1.mp4',new Blob(Array(65).fill(block)))
  const notes=selected('导出/assets/file-2.pdf','笔记')
  const doc=selected('导出/正文.md','[影片](assets/file-1.mp4)\n\n[下载](assets/file-2.pdf)')
  const plan=await inspectBackupFolder([doc,movie,notes],controller.signal)
  const [video,pdf]=plan.archive.attachments
  assert.equal(video.type,'video/mp4')
  assert.equal(video.size,65*mb)
  assert.equal(await pdf.text(),'笔记')
  const writes=[]
  const cancel=new AbortController()
  await assert.rejects(importMarkdown(plan,cancel.signal,()=>{},undefined,async file=>{
    writes.push(file.name)
    cancel.abort()
    return '/_linkgo/files/video/123'
  }),{name:'AbortError'})
  assert.deepEqual(writes,['file-1.mp4'])
  const draft=await importMarkdown(plan,controller.signal,()=>{},undefined,async file=>
    file===video?'/_linkgo/files/video/123':'/_linkgo/files/file/456')
  assert.equal(template(draft.body).querySelector('video').getAttribute('src'),'/_linkgo/files/video/123')
  assert.equal(template(draft.body).querySelector('a').getAttribute('href'),'/_linkgo/files/file/456')
})

test('replacing a Markdown file during the initial read skips parsing the previous selection',async()=>{
  const cancel=new AbortController()
  const doc=selected('过期.md','')
  doc.arrayBuffer=async()=>{cancel.abort();return new Uint8Array([255]).buffer}
  await assert.rejects(inspectMarkdown(doc,[doc],undefined,cancel.signal),{name:'AbortError'})
})

test('choosing one of two extracted backups restores its own cover, excerpt and attachments only',async()=>{
  const group=name=>[
    selected('文库/'+name+'/主文.md','---\nlinkgo: 1\ndescription: "'+name+'简介"\n---\n\n# '+name+'\n\n[材料.pdf](assets/file-1.pdf#page=2)\n\n[记录](assets/file-2.md)'),
    selected('文库/'+name+'/assets/file-1.pdf',name+'材料'),
    selected('文库/'+name+'/assets/file-2.md',name+'记录'),
    selected('文库/'+name+'/cover.png',name+'封面')
  ]
  const a=group('甲'),b=group('乙')
  const all=[...a,...b]
  b[0].arrayBuffer=()=>assert.fail('must not read the second manuscript')
  const plan=await inspectFolderMarkdown(a[0],all,new Map(),controller.signal)
  assert.equal(plan.title,'甲')
  assert.equal(plan.excerpt,'甲简介')
  assert.ok(plan.archive)
  assert.equal(await plan.archive.cover.text(),'甲封面')
  const attachments=[]
  const draft=await importMarkdown(plan,controller.signal,()=>{},async()=>local,async file=>{
    attachments.push(await file.text())
    return '/_linkgo/files/file/'+attachments.length
  })
  assert.deepEqual(attachments,['甲材料','甲记录'])
  assert.ok(draft.markdown.includes('/_linkgo/files/file/1#page=2'))
  await assert.rejects(inspectFolderMarkdown(a[0],all.filter(item=>item!==a[1]),new Map(),controller.signal),/缺少附件/)
})

test('grouped exports keep metadata-only covers but never adopt an unrelated cover or rebase shared pictures',async()=>{
  const note=selected('合集/甲/主稿.md','---\nlinkgo: 1\ndescription: "简介"\n---\n\n# 标题\n\n正文')
  const other=selected('合集/乙/说明.md','普通文章\n\n![图](../assets/file-1.png)')
  const another=selected('合集/丙/说明.md','普通文章，示例 \x60assets/file-1.pdf\x60')
  const shared=selected('合集/assets/file-1.png','shared')
  const files=[note,other,another,shared,selected('合集/甲/cover.png','封面'),selected('合集/乙/cover.png','无关图'),selected('合集/丙/cover.png','示例')]
  const plain=await inspectFolderMarkdown(other,files)
  assert.deepEqual(plain.files,[shared])
  assert.equal(plain.archive,undefined)
  assert.equal((await inspectFolderMarkdown(another,files)).archive,undefined)
  const plan=await inspectFolderMarkdown(note,files)
  assert.equal(await plan.archive.cover.text(),'封面')
  assert.equal(plan.excerpt,'简介')
})

test('folder backup detection avoids unrelated folders and checks missing files before saving',async()=>{
  const doc=selected('文章/正文.md','正文\n\n[材料](assets/file-3.pdf)')
  const cover=selected('文章/cover.png')
  const check=(...files)=>inspectBackupFolder(files,controller.signal)
  assert.equal(await check(doc,selected('文章/其他.md')),undefined)
  assert.equal(await check(doc,selected('其他/cover.png')),undefined)
  assert.equal(await check(doc,selected('文章/图片.png')),undefined)
  assert.equal(await check(selected('正文.md'),selected('cover.png')),undefined)
  await assert.rejects(check(doc,cover),/缺少附件/)
  await assert.rejects(check(doc,cover,selected('文章/cover.jpg')),/封面/)
  await assert.rejects(inspectBackupFolder([doc,cover],AbortSignal.abort()),{name:'AbortError'})
})

test('direct backup import reuses cover bytes already saved as a body image',async()=>{
  const data={...snapshot('![配图]('+local+')'),cover:local}
  const file=await exportMarkdown(data,controller.signal,()=>{},async()=>png())
  const plan=await inspectArchive(new File([file.blob],file.filename),controller.signal)
  let saves=0
  const draft=await importMarkdown(plan,controller.signal,()=>{},async()=>{saves++;return local})
  assert.equal(saves,1)
  assert.equal(draft.cover,local)
  assert.equal(draft.markdown,data.source)
})

test('ordinary ZIP imports nested Markdown, resolves relative images and renders them in document order',async()=>{
  const source=['# 训练日志','','## 对比','','![样本](<../插图/图 1.png>)','![图二](./图%201.png)',
    '![重复][图]','','[图]: ../插图/图%201.png','','| 项目 | 值 |','| --- | --- |','| 均值 | 2 |','','结尾'].join('\r\n')
  for(const level of [0,6]){
    const bytes=zipSync({
      '中文/文章/训练.markdown':[strToU8(source),{extra:{1234:new Uint8Array([1,2])}}],
      '中文/插图/':new Uint8Array(),'中文/插图/图 1.png':strToU8('first'),
      '中文/文章/图 1.png':strToU8('second'),'中文/未使用.jpg':strToU8('unused'),
      '__MACOSX/建议.md':strToU8('ignore'),'.DS_Store':new Uint8Array()
    },{level})
    const progress=[]
    const {selected,plan}=await openArticleZip(new File([bytes],'资料.zip'),controller.signal,p=>progress.push(p))
    assert.equal(progress.at(-1),100)
    assert.equal(selected.webkitRelativePath,'资料/中文/文章/训练.markdown')
    assert.equal(plan.title,'训练日志')
    assert.deepEqual(plan.missing,[])
    const saved=[]
    const draft=await importMarkdown(plan,controller.signal,()=>{},async file=>{
      saved.push(await file.text())
      return local+saved.length
    })
    assert.deepEqual(saved,['first','second'])
    const result=template(draft.body)
    assert.deepEqual([...result.querySelectorAll('img')].map(el=>el.getAttribute('src')),[local+1,local+2,local+1])
    assert.equal(result.querySelector('td').textContent,'均值')
    assert.ok(draft.markdown.endsWith('结尾'))
  }
})

test('ZIP lets the reader choose a manuscript, resolve a missing picture or restore a wiki embed',async()=>{
  const zip=new File([zipSync({'甲/记录.md':strToU8('![图](img/缺.png)'),'乙/记录.md':strToU8('图文\n\n![[图.jpg]]'),
    '乙/img/图.jpg':strToU8('photo')})],'资料.zip')
  const {files,plan,selected}=await openArticleZip(zip,controller.signal)
  assert.equal(plan,undefined)
  assert.equal(selected,undefined)
  const [a,b]=files
  assert.deepEqual((await inspectFolderMarkdown(a,files)).missing,['资料/甲/img/缺.png'])
  const replacement=new File(['new'],'代替.png')
  const fixed=await inspectFolderMarkdown(a,files,new Map([['资料/甲/img/缺.png',replacement]]))
  assert.deepEqual(fixed.files,[replacement])
  const note=await inspectFolderMarkdown(b,files)
  assert.equal(await note.files[0].text(),'photo')
  assert.deepEqual(note.missing,[])
  const single=await openArticleZip(new File([zipSync({'正文.md':strToU8('![图](目录/不存在.jpg)')})],'文.zip'),controller.signal)
  assert.deepEqual(single.plan.missing,['文/目录/不存在.jpg'])
  assert.equal(single.selected.name,'正文.md')
})

test('ZIP checks the actual inflated size, declared budget, CRC, normalized path collisions and cancellation',async()=>{
  const raw=zipSync({'a.md':strToU8('正文'.repeat(40000))},{level:6})
  const read=bytes=>openArticleZip(new File([bytes],'check.zip'),controller.signal)
  for(const length of [20,256*1024*1024+1]){
    const copy=raw.slice(),view=new DataView(copy.buffer)
    view.setUint32(22,length,true)
    view.setUint32(view.getUint32(copy.length-6,true)+24,length,true)
    await assert.rejects(read(copy),length===20?/ZIP/:/256 MB/)
  }
  const damaged=raw.slice()
  damaged[14]^=1
  damaged[new DataView(raw.buffer).getUint32(raw.length-6,true)+16]^=1
  await assert.rejects(read(damaged),/ZIP/)
  await assert.rejects(read(zipSync({'a.md':strToU8('A'),'./a.md':strToU8('B')})),/ZIP/)
  await assert.rejects(read(zipSync({'图.png':strToU8('none')})),/没有找到/)
  const cancel=new AbortController()
  await assert.rejects(openArticleZip(new File([raw],'stop.zip'),cancel.signal,()=>cancel.abort()),{name:'AbortError'})
})

test('direct backup import rejects unsafe ZIP layouts, missing resources, oversized files and interrupted reads',async()=>{
  const pack=(entries,level=0)=>new File([zipSync(Object.fromEntries(Object.entries(entries).map(([path,value])=>[path,strToU8(value)])),{level})],'文章.zip')
  const inspect=entries=>inspectArchive(pack(entries),controller.signal)
  const base={'正文.md':'正文'}
  for(const extra of [{'../x':'a'},{'other.md':'other'},{'assets/../more.png':'x'},{'C:\\images\\x.png':'wrong'},{'cover.png':'a','cover.jpg':'b'}]){
    await assert.rejects(inspect({...base,...extra}),/备份/)
  }
  assert.equal((await inspectArchive(pack(base,6),controller.signal)).source,'正文')
  await assert.rejects(inspect({'正文.md':'![测试](assets/file-1.png)'}),/缺少正文图片/)
  await assert.rejects(inspect({'正文.md':'[文档](assets/file-4.pdf)'}),/缺少附件/)
  await assert.rejects(inspectArchive({size:259*1024*1024},controller.signal),/256 MB/)
  await assert.rejects(inspectArchive(new File(['bad'],'bad.zip'),controller.signal),/备份/)
  const c=new AbortController()
  const pending=inspectArchive(pack(base),c.signal)
  c.abort()
  await assert.rejects(pending,{name:'AbortError'})
  const unused=await inspect({...base,'assets/file-5.pdf':'abc'})
  assert.deepEqual(unused.archive.attachments,[])
})

test('article ZIPs with a thousand illustrations plus the manuscript remain readable',async()=>{
  const entries={'正文.md':strToU8('![开头](assets/file-1.png)\n\n![末尾](assets/file-1000.png)')}
  for(let n=1;n<=1000;n++)entries['assets/file-'+n+'.png']=strToU8('sample-'+n)
  const archive=new File([zipSync(entries,{level:0})],'图集.zip')
  const plan=await inspectArchive(archive,controller.signal)
  assert.equal(plan.files.length,2)
  assert.equal(await plan.files[1].text(),'sample-1000')
})

test('Markdown export warns when its exact UTF-8 size or image payload exceeds re-import limits',async()=>{
  const {markdownBytes,pictureBytes}=await import('../../studio/src/markdownMetadata.ts')
  const base={...snapshot('正文'),title:''}
  const text=await exportMarkdown({...base,source:'字'.repeat(Math.ceil(markdownBytes/3))},controller.signal,()=>{})
  assert.ok(text.blob.size>markdownBytes)
  assert.match(text.warning,/5 MB/)
  const zip=await exportMarkdown({...base,cover:local},controller.signal,()=>{},
    async()=>new Blob([new Uint8Array(pictureBytes+1)],{type:'image/png'}))
  assert.match(zip.warning,/24 MB/)
  assert.equal((await exportMarkdown(base,controller.signal,()=>{})).warning,undefined)
})

test('stored ZIPs reject changed bytes, inconsistent local headers, duplicate entries and broken descriptors',async()=>{
  const pack=zipSync({'a.md':strToU8('hello'),'assets/file-2.pdf':strToU8('report')},{level:0})
  const read=bytes=>inspectArchive(new File([bytes],'备份.zip'),controller.signal)
  const invalid=bytes=>assert.rejects(read(bytes),/备份/)
  assert.equal((await read(pack)).source,'hello')
  // Change a byte in the text and in the unreferenced attachment.
  for(const index of [34,34+5+30+17,30,6,8,18,26,28,pack.length-6,pack.length-12]){
    const copy=pack.slice()
    copy[index]^=1
    await invalid(copy)
  }
  await invalid(pack.slice(0,-1))
  const streamed=await exportMarkdown(snapshot('![照片]('+local+')'),controller.signal,()=>{},async()=>png())
  const raw=new Uint8Array(await streamed.blob.arrayBuffer())
  const descriptor=Buffer.from(raw).indexOf(Buffer.from('504b0708','hex'))
  assert.ok(descriptor>0)
  raw[descriptor+4]^=4
  await invalid(raw)
  const repeated=zipSync({'a.md':strToU8('text'),'assets/file-1.txt':strToU8('a'),'assets/file-2.txt':strToU8('b')},{level:0})
  const address='assets/file-2.txt'
  for(const offset of [Buffer.from(repeated).indexOf(address),Buffer.from(repeated).lastIndexOf(address)]){
    repeated[offset+12]='1'.charCodeAt(0)
  }
  await invalid(repeated)
})

test('archive parsing stops on cancellation between data slices without reading the rest',async()=>{
  const c=new AbortController()
  const input=new File([zipSync({'a.md':strToU8('hello'),'assets/file-1.mp4':new Uint8Array(4*1024*1024+1)},{level:0})],'test.zip')
  input.arrayBuffer=()=>assert.fail('read entire ZIP')
  let count=0
  input.slice=(...args)=>{
    const part=Blob.prototype.slice.call(input,...args)
    if(part.size>=2*1024*1024){
      count++
      c.abort()
    }
    return part
  }
  await assert.rejects(inspectArchive(input,c.signal),{name:'AbortError'})
  assert.equal(count,1)
})

test('a blocked broadcast cannot interrupt or replay a delivery callback',async t=>{
  useBrowserLocks(t)
  const original=globalThis.BroadcastChannel
  let closed=0,started=0
  globalThis.BroadcastChannel=class{
    postMessage(){throw new Error('not available')}
    close(){closed++}
  }
  t.after(()=>{globalThis.BroadcastChannel=original})
  const result=await withDeliverySession('isolated','infoq','i',async publish=>{
    started++
    publish({percent:12,label:'准备图片'})
    publish({percent:86,label:'等待回执'})
    return 'saved'
  })
  assert.equal(result,'saved')
  assert.equal(started,1)
  assert.equal(watchDeliverySession('isolated',()=>assert.fail('observer not connected')),undefined)
  assert.equal(closed,2)
})

test('inline raster cover and archive keep the exact original without a data URL fetch',async t=>{
  const {archiveFileReader}=await import('../../studio/src/markdownExport.ts')
  const {loadCover}=await import('../../studio/src/coverImage.ts')
  const {signal}=new AbortController()
  const read=archiveFileReader()
  const encoded='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const original=Buffer.from(encoded,'base64')
  const src='data:image/png;charset=utf-8;base64,'+encodeURIComponent(encoded)+'#preview'
  const old=globalThis.createImageBitmap
  const images=[]
  globalThis.createImageBitmap=async file=>{
    images.push(file.type)
    return {width:1,height:1,close(){}}
  }
  t.after(()=>old?globalThis.createImageBitmap=old:delete globalThis.createImageBitmap)
  t.mock.method(globalThis,'fetch',async()=>assert.fail('no data URL requests'))
  const cover=await loadCover(src,signal)
  assert.equal(cover.file.type,'image/gif')
  assert.deepEqual(Buffer.from(await cover.file.arrayBuffer()),original)
  assert.deepEqual(Buffer.from(await (await read(src,signal)).arrayBuffer()),original)
  await assert.rejects(read(src,signal,original.length-1),/256 MB/)
  for(const input of ['data:image/png;base64,','data:image/png;base64,broken%GG','data:image/png;base64,PGh0bWw+']){
    await assert.rejects(read(input,signal),/内嵌图片/)
    await assert.rejects(loadCover(input,signal),/内嵌图片/)
  }
  const aborted=AbortSignal.abort()
  await assert.rejects(read(src,aborted),{name:'AbortError'})
  await assert.rejects(loadCover(src,aborted),{name:'AbortError'})
  assert.deepEqual(images,['image/gif'])
})

test('inline raster metadata agrees with handoff across escaping, missing padding and fragments',async t=>{
  await localPictures(t)
  const encoded='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const read=taskImages()
  const plan={blocked:[],changes:[],pictures:[],allowed:['aistudio','wechat']}
  for(const payload of [encoded,encodeURIComponent(encoded),encoded+'#first',encoded.slice(0,7)+'%0A'+encoded.slice(7),
    encoded.slice(0,-2),encoded.slice(0,8)+' \r\n'+encoded.slice(8)]){
    const src='data:image/png;base64,'+payload
    const {report,failed}=await checkDistributionPictures({...plan,covers:{aistudio:src}},src,true,new AbortController().signal)
    assert.deepEqual(failed,[])
    assert.deepEqual(report.allowed,['wechat'])
    assert.match(report.blocked[0].message,/GIF/)
    assert.equal(await read(src,'wechat',false),'data:image/gif;base64,'+encoded)
  }
})

test('legacy inline images become local ZIP assets and unsupported image data cannot leave a broken reference',async()=>{
  const url='linkgo-image/123'
  const draft={...snapshot('![本地图片]('+url+')'),images:new Map([[url,'data:image/png;base64,YQ==']])}
  const result=await exportMarkdown(draft,controller.signal,()=>{})
  const plan=await inspectArchive(new File([result.blob],result.filename),controller.signal)
  assert.equal(plan.files.length,1)
  assert.equal(await plan.files[0].text(),'a')
  assert.ok(!plan.source.includes(url))
  draft.images.set(url,'data:image/svg+xml,svg')
  await assert.rejects(exportMarkdown(draft,controller.signal,()=>{}),/更换为 PNG/)
})

test('ZIP and extracted backups restore only unambiguous visible attachment names and referenced files',async()=>{
  const source=['[笔记\\_一.pdf][报告]','[再读](assets/file-1.pdf#page=2)','[../私密.pdf](assets/file-2.pdf)',
    '[旧版.csv](assets/file-3.csv)','[新版.csv](assets/file-3.csv)','[CON.txt](assets/file-4.txt)',
    '[报告]: assets/file-1.pdf "说明"','[旧文件]: assets/file-5.txt','[已删除]: assets/file-6.pdf'].join('\n\n')
  const entries={'正文.md':strToU8(source),'assets/file-1.pdf':strToU8('report'),'assets/file-2.pdf':strToU8('doc'),
    'assets/file-3.csv':strToU8('a,b'),'assets/file-4.txt':strToU8('test'),'assets/file-5.txt':strToU8('unused')}
  const zip=new File([zipSync(entries)],'模拟稿.zip')
  const files=Object.entries(entries).map(([path,bytes])=>selected('资料/'+path,bytes))
  for(const plan of [await inspectArchive(zip,controller.signal),await inspectBackupFolder(files,controller.signal)]){
    assert.deepEqual(plan.archive.attachments.map(f=>f.name).sort(),['笔记_一.pdf','file-2.pdf','file-3.csv','file-4.txt'].sort())
    const saved=[]
    const copy=await importMarkdown(plan,controller.signal,()=>{},undefined,async file=>{
      saved.push(await file.text())
      return '/_linkgo/files/file/'+saved.length
    })
    assert.deepEqual(saved.sort(),['report','doc','a,b','test'].sort())
    assert.match(copy.markdown,/\[旧文件\]: assets\/file-5\.txt/)
    assert.match(copy.markdown,/\[已删除\]: assets\/file-6\.pdf/)
    const links=[...template(copy.body).querySelectorAll('a')].map(a=>a.getAttribute('href'))
    assert.equal(links[0]+'#page=2',links[1])
  }
})

test('a private attachment name stays out of Markdown but an edited caption cannot turn a PDF into a video',async t=>{
  const entries=new Map()
  const cache={match:async path=>entries.get(path)?.clone(),put:async(path,r)=>entries.set(path,r)}
  for(const [obj,key,value] of [[navigator,'serviceWorker',{controller:{scriptURL:window.location.origin+'/article-files.js'}}],
    [globalThis,'location',window.location],[globalThis,'caches',{open:async()=>cache}]]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  const doc=await storeFile(new File(['demo'],'内部文件名.pdf',{type:'application/pdf'}))
  const item=snapshot('[查看说明.mp4]('+doc+')')
  const backup=await exportMarkdown(item,controller.signal,()=>{})
  const files=await unpack(backup.blob)
  assert.ok(files['assets/file-1.pdf'])
  assert.doesNotMatch(Object.keys(files).join('')+strFromU8(files[item.title+'.md']),/内部文件名/)
  const plan=await inspectArchive(new File([backup.blob],backup.filename),controller.signal)
  const [attachment]=plan.archive.attachments
  assert.equal(attachment.name,'file-1.pdf')
  assert.equal(attachment.type,'application/octet-stream')
  const restored=await importMarkdown(plan,controller.signal,()=>{})
  assert.ok(!template(restored.body).querySelector('video'))
  assert.equal(template(restored.body).querySelector('a.md-attachment').textContent,'查看说明.mp4')
})

test('backup round trip restores identical cached bytes in a fresh workspace including a multi-slice attachment',async t=>{
  const entries=new Map()
  const cache={
    async match(url){return entries.get(url)?.clone()},
    async put(url,response){entries.set(url,response)}
  }
  const service={controller:{scriptURL:window.location.origin+'/article-files.js'}}
  for(const [target,key,value] of [[navigator,'serviceWorker',service],[globalThis,'location',window.location],
    [globalThis,'caches',{open:async()=>cache}],[globalThis,'createImageBitmap',async()=>({close(){}})]]){
    const old=Object.getOwnPropertyDescriptor(target,key)
    Object.defineProperty(target,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(target,key,old):Reflect.deleteProperty(target,key))
  }
  const data=Uint8Array.from({length:2*1024*1024+47},(_,i)=>i%251)
  const image=await storeFile(new File(['photo'],'图一.png',{type:'image/png'}))
  const doc=await storeFile(new File([data],'附件.pdf',{type:'application/pdf'}))
  const item={...snapshot('![图一]('+image+')\n\n[附件.pdf]('+doc+')'),cover:image}
  const backup=await exportMarkdown(item,controller.signal,()=>{})
  const original=entries.get(doc)
  let read=false
  entries.set(doc,{clone:()=>({ok:true,headers:new Headers({'Content-Length':String(256*1024*1024)}),blob(){read=true}})})
  await assert.rejects(exportMarkdown(item,controller.signal,()=>{}),/超过 256 MB/)
  assert.equal(read,false)
  entries.set(doc,original)
  const damaged=data.slice()
  damaged[0]^=0x33
  entries.set(doc,new Response(damaged,{headers:entries.get(doc).headers}))
  await assert.rejects(exportMarkdown(item,controller.signal,()=>{}),/请补回原文件/)
  entries.clear()
  await assert.rejects(exportMarkdown(item,controller.signal,()=>{}),/无法读取/)
  const plan=await inspectArchive(new File([backup.blob],backup.filename),controller.signal)
  assert.equal(entries.size,0)
  const restored=await importMarkdown(plan,controller.signal,()=>{})
  assert.equal(restored.cover,image)
  assert.equal(entries.size,2)
  const files=articleResources(restored.markdown)
  assert.equal(files[0].url,image)
  assert.equal(files[1].url,doc)
  assert.match(decodeURIComponent(entries.get(doc).headers.get('Content-Disposition')),/附件\.pdf$/)
  assert.equal(await entries.get(image).text(),'photo')
  assert.deepEqual(new Uint8Array(await entries.get(files[1].url).arrayBuffer()),data)
  assert.equal(entries.get(files[1].url).headers.get('Content-Type'),'application/octet-stream')
})

test('formula preview reuses unchanged TeX, drops deleted entries and keeps display variants separate',async t=>{
  const {createFormulaRenderer}=await import('../../studio/src/formulaBody.ts')
  const {doc}=await import('../../studio/src/formulaRenderer.ts')
  const calls=t.mock.method(doc,'convert')
  const preview=createFormulaRenderer()
  const input='<p>$x$ 与 $x$</p><p>$$x$$</p>'
  const initial=preview(input)
  assert.equal(calls.mock.callCount(),2)
  assert.equal(template(initial).querySelectorAll('.math-inline').length,2)
  assert.equal(template(initial).querySelectorAll('.math-display').length,1)
  assert.equal(preview(input+'<p>新增文字</p>'),initial+'<p>新增文字</p>')
  assert.equal(calls.mock.callCount(),2)
  preview('<p>$x$ $y$</p>')
  assert.equal(calls.mock.callCount(),3)
  preview(input)
  assert.equal(calls.mock.callCount(),4)
  preview('<p>普通文字</p>')
  preview(input)
  assert.equal(calls.mock.callCount(),6)
  const exported=createFormulaRenderer('wechat')(input)
  assert.equal(calls.mock.callCount(),8)
  assert.equal(template(exported).querySelectorAll('img[width]').length,3)
  assert.equal(template(initial).querySelectorAll('img[width]').length,0)
})

test('formula cache keeps repeated Primebot scripts intact and never reuses context-dependent labels',async t=>{
  const {createFormulaRenderer}=await import('../../studio/src/formulaBody.ts')
  const {doc}=await import('../../studio/src/formulaRenderer.ts')
  const calls=t.mock.method(doc,'convert')
  const render=createFormulaRenderer('primebot')
  const source='<p>开始 $s_T$ 和 $s_T$ 结束</p><pre>$s_T$</pre>'
  for(let i=0;i<2;i++){
    const view=template(render(source))
    assert.equal(view.querySelectorAll('p sub').length,2)
    assert.equal(view.querySelector('p').textContent,'开始 sT 和 sT 结束')
    assert.equal(view.querySelector('pre').textContent,'$s_T$')
  }
  assert.equal(calls.mock.callCount(),1)
  const tagged='<p>$$x\\tag{7}$$</p>'
  render(tagged)
  render(tagged)
  assert.equal(calls.mock.callCount(),3)
})

test('direct math paste keeps KaTeX, MathML and MathJax expressions once, with block and inline layout',async()=>{
  const html='<p>速度 <span class="katex"><math><annotation encoding="application/x-tex">  v_i  </annotation></math><span>重复图层</span></span> 正常</p>'+
    '<p><mjx-container display="true"><math><semantics><annotation encoding="application/x-tex">x^2 + y^2</annotation></semantics></math></mjx-container></p>'+
    '<p>直接 <math><semantics><mi>a</mi><annotation encoding="application/x-tex">a_b</annotation></semantics></math> 和 <span data-formula="x_1">内容</span></p>'+
    '<p><span class="MathJax_Preview">预览层</span><span class="MathJax">旧排版</span>\n<script type="math/tex; mode=display">\\frac{1}{2}</script></p>'+
    '<p>还有 <span data-latex="\\alpha"></span> 及 <span data-tex="\\beta"></span></p>'+
    '<pre><code><span class="katex" data-formula="x">示例 $a$</span></code></pre>'
  const md=pastedMarkdown(html)
  assert.match(md,/速度 \$v_i\$ 正常/)
  assert.ok(md.includes('$$x^2 + y^2$$'))
  assert.ok(md.includes('$$\\frac{1}{2}$$'))
  assert.doesNotMatch(md,/重复图层|预览层|旧排版|LINKGOMATH/)
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const rendered=template(formulaBody(renderMarkdown(md,new Map())))
  assert.deepEqual(Array.from(rendered.querySelectorAll('.math-inline'),img=>img.alt),['v_i','a_b','x_1','\\alpha','\\beta'])
  assert.equal(rendered.querySelectorAll('.math-display').length,2)
  assert.equal(rendered.querySelector('code').textContent,'示例 $a$')
})

test('bulk math paste preserves every placeholder position, dollar sign and literal example',()=>{
  const math=Array.from({length:250},(_,i)=>'$a_{'+i+'}$').join('，')
  const output=pastedMarkdown('<p>'+math+'</p><pre><code>LINKGOMATH23Z</code></pre>')
  assert.equal(output.split('\n')[0],math)
  assert.ok(output.includes('LINKGOMATH23Z'))
})

test('preview isolates a single failed conversion, skips attachment filenames and retries the bad expression later',async t=>{
  const {createFormulaRenderer}=await import('../../studio/src/formulaBody.ts')
  const {doc}=await import('../../studio/src/formulaRenderer.ts')
  const original=doc.convert.bind(doc)
  let failing=true
  t.mock.method(doc,'convert',(tex,options)=>{
    if(failing&&tex==='y')throw new Error('conversion failed')
    return original(tex,options)
  })
  const preview=createFormulaRenderer()
  const file='<a download="a" href="/_linkgo/files/file/ab">$price$.txt</a>'
  assert.equal(hasFormula(file),false)
  const source=file+'<p>$x$ 中间 $y$ 结束 $z$</p>'
  const partial=template(preview(source))
  assert.equal(partial.querySelector('p').textContent,' 中间 $y$ 结束 ')
  assert.equal(partial.querySelector('a').textContent,'$price$.txt')
  assert.deepEqual(Array.from(partial.querySelectorAll('img'),img=>img.alt),['x','z'])
  assert.throws(()=>createFormulaRenderer('wechat')(source),/第 2 处公式转换失败/)
  failing=false
  assert.equal(template(preview(source)).querySelectorAll('img').length,3)
})

test('equation labels are local to each preview, export and revision, including forward references',async()=>{
  const {createFormulaRenderer}=await import('../../studio/src/formulaBody.ts')
  const preview=createFormulaRenderer()
  const source='<p>见 $\\eqref{sample}$</p><p>$$x\\tag{7}\\label{sample}$$</p><p>编号 $\\ref{sample}$</p>'
  const first=preview(source)
  assert.equal(template(first).querySelectorAll('img').length,3)
  assert.equal(preview(source),first)
  const prepare=taskBodies({body:source})
  const [wx,inline]=await Promise.all([prepare('wechat'),prepare('primebot')])
  assert.doesNotMatch(wx+inline,/data-mjx-error|merror/)
  assert.equal(template(wx).querySelectorAll('img[width]').length,3)
  assert.equal(template(inline).textContent,'见 (7)编号 7')
  assert.equal(template(createFormulaRenderer('infoq')(source.replace('tag{7}','tag{8}'))).textContent,'见 (8)编号 8')
  const missing='<p>见 $\\eqref{sample}$</p>'
  assert.equal(preview(missing),missing)
  assert.throws(()=>createFormulaRenderer('wechat')(missing),/第 1 处公式转换失败/)
  assert.throws(()=>createFormulaRenderer('wechat')(source+source),/第 5 处公式转换失败/)
})

test('context-dependent equations do not disable reuse of independent symbols in a long article',async t=>{
  const {createFormulaRenderer}=await import('../../studio/src/formulaBody.ts')
  const {doc}=await import('../../studio/src/formulaRenderer.ts')
  const calls=t.mock.method(doc,'convert')
  const preview=createFormulaRenderer()
  const source='<p>$x_i$</p>'.repeat(100)+'<p>$$y\\tag{4}$$</p>'
  preview(source)
  const changed=preview(source+'<p>收尾</p>')
  assert.equal(template(changed).querySelectorAll('img').length,101)
  assert.equal(calls.mock.callCount(),3)
})

test('real TeX errors keep the source and never reach the extension as error images',async t=>{
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const jobs=mockDeliveryWindow(t)
  const body='<p>$x$ 中间 $\\frac{1}$ 和 $\\unknown$ 末尾 $y$</p>'
  const preview=template(formulaBody(body))
  assert.equal(preview.textContent,' 中间 $\\frac{1}$ 和 $\\unknown$ 末尾 ')
  assert.equal(preview.querySelectorAll('img').length,2)
  const article={id:'malformed',title:'模拟稿',targets:['wechat','infoq'],body}
  let id
  await sendDraft(article,value=>{id=value})
  const [saved]=await readTasks(id)
  for(const platform of article.targets){
    assert.match(saved[platform].message,/第 2 处公式转换失败/)
    assert.equal(saved[platform].notSubmitted,true)
  }
  assert.equal(jobs.length,0)
})

test('clipboard expressions already wrapped in delimiters keep the intended display mode',()=>{
  const source=pastedMarkdown('<p><span data-latex="$a_b$"></span> 和 <span data-tex="\\(x\\)"></span></p>'+
    '<p><span data-formula="$$\\sum_i y_i$$"></span></p>')
  assert.equal(source,'$a_b$ 和 $x$\n\n$$\\sum_i y_i$$')
})

test('supplemental font errors are retriable and parallel targets wait for complete paths',async()=>{
  const {deferGlyphs}=await import('../../studio/src/formulaGlyphs.ts')
  const font={42:[1,1,1,{p:''}]}
  let requests=0
  const response=Promise.withResolvers()
  deferGlyphs(font,[42],1,async()=>{
    if(++requests===1)throw new Error('offline')
    return response.promise
  })
  const prepare=taskBodies({body:'<p>$x$</p>'},article=>article.body,async()=>({
    formulaBody:(_body,target)=>target+':'+font[42][3].p
  }))
  const failed=await Promise.allSettled([prepare('wechat'),prepare('primebot')])
  assert.equal(requests,1)
  assert.ok(failed.every(r=>r.status==='rejected'&&/数学字形加载失败/.test(r.reason.message)))
  const jobs=Promise.all([prepare('wechat'),prepare('primebot'),prepare('infoq')])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(requests,2)
  response.resolve({default:['other','restored']})
  assert.deepEqual(await jobs,['wechat:restored','primebot:restored','primebot:restored'])
  assert.equal(requests,2)
})

test('mixed formula families share requests and retry only the interrupted group',async()=>{
  const {deferGlyphs}=await import('../../studio/src/formulaGlyphs.ts')
  const requests=[0,0,0]
  const fonts=requests.map((_,i)=>{
    const font={42:[1,1,1,{p:''}]}
    deferGlyphs(font,[42],0,async()=>{
      if(++requests[i]===1&&i===1)throw new Error('interrupted')
      return {default:['path'+i]}
    })
    return font
  })
  const prepare=taskBodies({body:'<p>$x$</p>'},article=>article.body,async()=>({
    formulaBody:()=>fonts.map(font=>font[42][3].p).join(' ')
  }))
  const deliver=()=>['wechat','primebot','infoq'].map(platform=>prepare(platform))
  const failed=await Promise.allSettled(deliver())
  assert.ok(failed.every(r=>r.status==='rejected'&&/数学字形加载失败/.test(r.reason.message)))
  assert.deepEqual(requests,[1,1,0])
  assert.deepEqual(await Promise.all(deliver()),Array(3).fill('path0 path1 path2'))
  assert.deepEqual(requests,[1,2,1])
})

test('HTML import keeps local images and summary but drops script and form content',async()=>{
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const file=new File(['<title>HTML 标题</title><meta name="description" content="摘要"><h2>章节</h2><form>private</form><script>danger()</script><p>正文<img src="a.png"><img src="data:image/png;base64,YWJj"></p>'],'test.html')
  const signal=new AbortController().signal
  const plan=await inspectDocument(file,[file,new File(['data'],'a.png')],new Map(),signal)
  assert.equal(plan.excerpt,'摘要')
  assert.doesNotMatch(plan.source,/danger|private|base64/)
  assert.match(plan.source,/## 章节/)
  assert.equal(plan.files.length,2)
  assert.equal(plan.title,'HTML 标题')
})

test('HTML data images never impersonate missing relative pictures or collide with selected files',async()=>{
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const source='<p>图文<img src="data:image/png;base64,YWJj" alt="插图"><img src="./embedded%2D0.png" alt="原图">'+
    '<img src="data:image/png;base64,YWJj" alt="复用"></p>'
  const file=selected('导入/子目录/资料.html',source)
  const path='导入/子目录/embedded-0.png'
  const photo=selected(path,'来自磁盘')
  const read=(files=[],fix=new Map())=>inspectDocument(file,[file,...files],fix,controller.signal)
  const pending=await read()
  assert.deepEqual(pending.missing,[path])
  assert.equal(pending.files.length,1)
  for(const plan of [await read([photo,selected('导入/子目录/embedded-1.png')]),await read([],new Map([[path,photo]]))]){
    assert.deepEqual(plan.missing,[])
    assert.equal(plan.files.length,2)
    assert.equal(await plan.files[0].text(),'abc')
    assert.equal(plan.files[1],photo)
    const imported=await importMarkdown(plan,controller.signal,()=>{},async f=>f===photo?local+'b':local)
    assert.deepEqual([...template(imported.body).querySelectorAll('img')].map(i=>[i.alt,i.getAttribute('src')]),
      [['插图',local],['原图',local+'b'],['复用',local]])
  }
})

test('Word imports packaged images, inline formatting and headings and rejects empty equations',async()=>{
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const {zipSync,strToU8}=createRequire(new URL('../../studio/package.json',import.meta.url))('fflate')
  const doc=(fragment)=>new File([zipSync({
    'word/document.xml':strToU8('<w:document xmlns:w="urn:w" xmlns:a="urn:a" xmlns:r="urn:r"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>测试标题</w:t></w:r></w:p><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>文字</w:t>'+fragment+'</w:r></w:p></w:body></w:document>'),
    'word/_rels/document.xml.rels':strToU8('<Relationships><Relationship Id="img" Target="media/image1.png"/></Relationships>'),
    'word/media/image1.png':strToU8('test')
  })],'test.docx')
  const read=fragment=>inspectDocument(doc(fragment),[],new Map(),new AbortController().signal)
  const plan=await read('<w:drawing><a:blip r:embed="img"/></w:drawing>')
  assert.equal(plan.title,'测试标题')
  assert.match(plan.source,/\*\*文字/)
  assert.equal(plan.files.length,1)
  await assert.rejects(read('<w:oMath/>'),/公式/)
  await assert.rejects(read('<w:drawing><a:blip r:link="remote"/></w:drawing>'),/外链图片/)
})

test('split preview scroll follows either pane, suppresses echo and removes listeners',async t=>{
  const {pairScroll}=await import('../../studio/src/pairedScroll.ts')
  let pending
  const old=globalThis.requestAnimationFrame,stop=globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame=fn=>{pending=fn;return 1}
  globalThis.cancelAnimationFrame=()=>{pending=undefined}
  t.after(()=>{globalThis.requestAnimationFrame=old;globalThis.cancelAnimationFrame=stop})
  const source=Object.assign(new EventTarget(),{scrollTop:100,scrollHeight:300,clientHeight:100})
  const preview=Object.assign(new EventTarget(),{scrollTop:0,scrollHeight:500,clientHeight:100})
  const detach=pairScroll(source,preview)
  pending();pending=undefined
  assert.equal(preview.scrollTop,200)
  preview.dispatchEvent(new Event('scroll'))
  assert.equal(pending,undefined)
  preview.scrollTop=300
  preview.dispatchEvent(new Event('scroll'));pending()
  assert.equal(source.scrollTop,150)
  source.dispatchEvent(new Event('scroll'))
  preview.dispatchEvent(new Event('load'))
  detach()
  preview.dispatchEvent(new Event('scroll'))
  assert.equal(pending,undefined)
})

test('bulk retries cannot replay pending saves or login, repair and denied requests',async()=>{
  const {retryableTargets,continuableTargets}=await import('../../studio/src/sendDraft.ts')
  const error=message=>({state:'error',message})
  const task={article:{targets:['juejin','tencent','x','aliyun','zhihu','csdn','infoq']},
    juejin:error('掘金第 2/11 张图片：未分配图片上传地址（无可用上传节点）'),
    tencent:error('腾讯云第 4/11 张图片上传失败：超时'),
    x:{...error('登录已失效'),notSubmitted:true},aliyun:{...error('未确认保存'),candidateId:'id'},
    zhihu:{...error('知乎要求绑定手机号'),notSubmitted:true},csdn:{...error('拒绝保存'),notSubmitted:true},
    infoq:{...error('继续修复'),notSubmitted:true,resume:{mode:'repair'}}}
  assert.deepEqual(retryableTargets(task),['juejin','tencent'])
  assert.deepEqual(continuableTargets(task),[])
  task.juejin.reason='receipt'
  task.tencent.candidateId='123'
  assert.deepEqual(retryableTargets(task),[])
})

test('mid-document edits match full renders for duplicate paragraphs, Unicode, formatting and hidden destinations',()=>{
  const images=new Map([['linkgo-image/ref','data:image/png;base64,QQ==']])
  const editor=createEditorRenderer()
  const intro='## 测量记录\n\n![照片](linkgo-image/ref)\n\n'+'整段重复数据\n\n'.repeat(260)
  const end='\n\n[查看原文][url]\n\n~~~python\nprint("text")\n~~~\n\n[url]: https://example.org'
  const check=source=>assert.equal(editor(source,images),renderMarkdown(source,images))
  for(const middle of ['第十七组','第十七组数据','替代段落','替代段落一','整段重复数据','正文','**重点**','甲 & 乙',
    '含有 $x$ 的一句','甲','甲乙','甲\n\n新段落','<details><summary>说明</summary>内容</details>','末段','末段。']){
    check(intro+middle+end)
  }
  images.set('linkgo-image/ref','data:image/png;base64,Qg==')
  check(intro+'末段修改'+end)
  check(intro+'末段修改二'+end.replace('example.org','example.com'))
  check('短文')
  check(intro+'末段修改三'+end)
})

test('a shared transient image read retries once before handoff and permanent errors never retry',async()=>{
  let attempts=0
  const read=taskImages(async()=>{
    if(!attempts++)throw new TypeError('Failed to fetch')
    return 'data:image/png;base64,QQ=='
  })
  const src='https://example.org/pic.png'
  const results=await Promise.all(['csdn','juejin','tencent'].map(id=>read(src,id,false)))
  assert.equal(attempts,2)
  assert.deepEqual(results,Array(3).fill('data:image/png;base64,QQ=='))
  for(const [message,expected] of [['无法读取稿件图片',1],['signal timed out',2]]){
    let calls=0
    const fail=taskImages(async()=>{calls++;throw Error(message)})
    await assert.rejects(fail(src,'juejin',false),{message})
    assert.equal(calls,expected)
  }
})

test('a disconnected readback still requires verification after reconnecting to a logged-out account',async t=>{
  const calls=mockDeliveryWindow(t)
  const task={id:'offline-readback',created:1,article:{id:'a',title:'文章',body:'正文',targets:['juejin']},
    juejin:{state:'error',message:'signal timed out'}}
  await saveTask(task)
  const chrome=window.chrome
  delete window.chrome
  await deliver({...task},'juejin',{mode:'verify'})
  const [offline]=await readTasks(task.id)
  assert.equal(offline.juejin.resume.mode,'verify')
  window.chrome=chrome
  const send=chrome.runtime.sendMessage
  chrome.runtime.sendMessage=(id,m,reply)=>send(id,m,response=>reply(m.type==='deliveryStatus'?
    {result:{error:'请登录掘金'}}:response))
  await deliver({...offline},'juejin')
  const [login]=await readTasks(task.id)
  assert.equal(login.juejin.message,'请登录掘金')
  assert.equal(login.juejin.checkFirst,true)
  await assert.rejects(deliver({...login},'juejin'),/先核对/)
  chrome.runtime.sendMessage=send
  await recoverDelivery(login,'juejin')
  assert.equal((await readTasks(task.id))[0].juejin.state,'created')
  assert.deepEqual(calls.filter(m=>m.type==='deliveryStart').map(m=>m.verifyOnly),[true])
})

test('failed verification after an ambiguous write retains the guard across reload and login',async t=>{
  const calls=mockDeliveryWindow(t)
  const {retryableTargets}=await import('../../studio/src/sendDraft.ts')
  const task={id:'verify-login',created:1,article:{id:'a',title:'文章',body:'正文',targets:['juejin']},
    juejin:{state:'error',message:'signal timed out'}}
  await saveTask(task)
  const check=preparingDelivery({mode:'verify'})
  const handed={state:'sending',attempt:check.attempt}
  assert.equal(await saveTaskResult({...task,juejin:check},'juejin',task.juejin),true)
  assert.equal(await saveTaskResult({...task,juejin:handed},'juejin',check),true)
  assert.equal(await saveTaskResult({...task,juejin:{state:'error',message:'请登录掘金'}},'juejin',handed),true)
  const [reopened]=await readTasks(task.id)
  assert.equal(reopened.juejin.checkFirst,true)
  assert.deepEqual(retryableTargets(reopened),[])
  await assert.rejects(deliver({...reopened},'juejin'),/先核对/)
  assert.equal(calls.length,0)
  await recoverDelivery(reopened,'juejin')
  assert.equal((await readTasks(task.id))[0].juejin.state,'created')
  assert.ok(!calls.some(m=>m.type==='deliveryStart'))
})

test('a timeout after handoff cannot be replayed and a late receipt wins over a confirmed retry',async t=>{
  const calls=mockDeliveryWindow(t)
  const {checkableTargets,retryableTargets}=await import('../../studio/src/sendDraft.ts')
  const task={id:'late-timeout',created:1,article:{id:'a',title:'文章',body:'正文',targets:['juejin','tencent','csdn','infoq']},
    juejin:{state:'error',message:'signal timed out'},tencent:{state:'error',message:'腾讯云第 4/11 张图片上传失败：请求超时'},
    csdn:{state:'error',message:'HTTP 504'},infoq:{state:'error',notSubmitted:true,message:'Failed to fetch'}}
  await saveTask(task)
  assert.deepEqual(checkableTargets(task),['juejin','csdn'])
  assert.deepEqual(retryableTargets(task),['tencent','infoq'])
  await assert.rejects(deliver({...task},'juejin'),/先核对/)
  await assert.rejects(deliver({...task},'csdn'),/先核对/)
  assert.equal(calls.length,0)
  await deliver({...task},'juejin',{confirmedNoDraft:true})
  assert.deepEqual(calls.map(m=>m.type),['deliveryStatus'])
  assert.equal((await readTasks(task.id))[0].juejin.url,'https://juejin.cn/editor/drafts/22')
})

test('long-tail editing matches a full render across formatting, links, references and image changes',()=>{
  const render=createEditorRenderer(),images=new Map([['linkgo-image/1','/_linkgo/files/image/0011']])
  const prefix='[引用][r]\n\n![图](linkgo-image/1)\n\n'+'## 标题\n\n中间段落\n\n'.repeat(180)
  const check=source=>assert.equal(render(source,images),renderMarkdown(source,images))
  for(const tail of ['甲','甲乙','丙 1-2','<img onerror=bad()>','引用','[r]: https://example.org/','**加粗**','英文 English','日文','---','1. 列表','甲','乙'])check(prefix+tail)
  images.set('linkgo-image/1','/_linkgo/files/image/0022')
  check(prefix+'丙')
  check(prefix.replace('中间段落','另一段落')+'丙')
  check(prefix+'末尾')
  check(prefix+'结束')
})

test('Obsidian code and URL delimiters cannot turn a hidden comment into a displayed paragraph',async()=>{
  const marker=selected('库/.obsidian/app.json','{}')
  for(const [before,formula] of [
    ['~~~md\n$$\n~~~','$$z$$'],['\x60\\[\x60','\\[x\\]'],['[示例](https://example.org/a$$b)','$$z$$'],
    ['[示例](https://example.org "%%")','$$z$$'],['示例 \\$\\$','$$x$$']
  ]){
    const hidden='%%个人批注 ![[隐图.png]] [链接](内部记录.pdf)%%'
    const kept=before+'\n\n前后\n\n'+formula
    const file=selected('库/笔记.md',before+'\n\n前'+hidden+'后\n\n'+formula)
    for(const selection of [[file],[file,marker]]){
      const plan=await inspectFolderMarkdown(file,selection)
      assert.equal(plan.source,kept)
      assert.deepEqual(plan.missing,[])
      assert.equal(plan.obsidian.links,0)
      const draft=await importMarkdown(plan,controller.signal,()=>{})
      assert.doesNotMatch(draft.body+draft.markdown,/个人批注|内部记录|隐图/)
    }
    const incomplete=selected('库/笔记.md',before+'\n\n前%%个人批注\n\n'+formula)
    await assert.rejects(inspectFolderMarkdown(incomplete,[incomplete,marker]),/未闭合/)
  }
})

test('Obsidian pairs both highlight marks outside literal code, formulas, links and equals signs',async()=>{
  const source='==示例 \x60==\x60 $x==y$ 和 [链接](https://example.org/?a==b) 与 x=y=='
  const tail='，正文 a===b=== 和 a == b == c，\\==字面量\\=='
  const note=selected('库/文档.md',source+tail)
  const plan=await inspectFolderMarkdown(note,[note])
  assert.equal(plan.source,'<mark>'+source.slice(2,-2)+'</mark>'+tail)
  const draft=await importMarkdown(plan,controller.signal,()=>{})
  const mark=template(draft.body).querySelector('mark')
  assert.equal(mark.querySelector('code').textContent,'==')
  assert.equal(mark.querySelector('a').getAttribute('href'),'https://example.org/?a==b')
})

test('Obsidian respects even backslash runs before comments and wiki links',async()=>{
  const marker=selected('库/.obsidian/app.json','{}')
  const note=selected('库/笔记.md','\\\\%%隐藏%%保留\\\\[[笔记|标题]]，\\%%保留\\%%，\\[[示例]]')
  const plan=await inspectFolderMarkdown(note,[note,marker])
  assert.equal(plan.source,'\\\\保留\\\\标题，\\%%保留\\%%，\\[[示例]]')
})

test('Obsidian vault folders and ZIPs hide later comments even when the note began as a LinkGo export',async()=>{
  const header='---\nlinkgo: 1\ndescription: "保留简介 %% 示例"\n---\n\n'
  const source=header+'# 标题\n\n\x60$$\x60\n\n甲%%内部备注 ![藏图](藏图.png)%%乙\n\n$$v$$\n\n原样 [[链接示例]]'
  const files={'笔记.md':source,'藏图.png':'private','图.png':'unused','.obsidian/app.json':'{}'}
  const folder=Object.entries(files).map(([path,value])=>selected('库/'+path,value))
  const zip=new File([zipSync(Object.fromEntries(Object.entries(files).map(([path,value])=>[path,strToU8(value)])))],'笔记.zip')
  for(const plan of [await inspectFolderMarkdown(folder[0],folder),(await openArticleZip(zip,controller.signal)).plan]){
    assert.equal(plan.source,'\x60$$\x60\n\n甲乙\n\n$$v$$\n\n原样 [[链接示例]]')
    assert.equal(plan.excerpt,'保留简介 %% 示例')
    assert.deepEqual(plan.files,[])
    assert.deepEqual(plan.missing,[])
  }
  // A regular LinkGo export outside a vault still uses literal Markdown.
  assert.ok((await inspectFolderMarkdown(folder[0],folder.slice(0,2))).source.includes('%%内部备注'))
})

test('source image proxy respects backoff, malformed bodies and true raster type on both routes',async t=>{
  const routes={}
  sourceImages.configureServer({middlewares:{use:(name,handler)=>{routes[name]=handler}}})
  const id='11111111-2222-3333-4444-555555555555'
  const headers={'Content-Type':'image/png'}
  const images=[]
  t.mock.method(globalThis,'fetch',async()=>images.shift())
  for(const notion of [true,false]){
    const args=notion?{address:'attachment:'+id+':photo.png',blockId:id,spaceId:id}:{address:'https://mmbiz.qpic.cn/photo'}
    const req={headers:{'content-type':'application/json',host:'127.0.0.1:5176',origin:'http://127.0.0.1:5176'},method:'POST',
      async *[Symbol.asyncIterator](){yield JSON.stringify(args)}}
    async function read(){
      const res={statusCode:200,setHeader(name,value){this[name]=value},end(bytes){this.bytes=bytes}}
      await routes['/_linkgo/'+(notion?'notion':'article')+'-image'](req,res)
      return res
    }
    images.push(new Response(null,{status:503,headers:{'retry-after':'30'}}),
      new Response('ab',{headers:{...headers,'Content-Range':'bytes 0-1/3'}}),
      new Response('ab',{headers:{...headers,'Content-Length':'3'}}),
      new Response('<html>sign in</html>',{headers}),
      new Response('GIF89a\u0002\u0000\u0003\u0000',{headers}),
      new Response('photo',{headers:{'content-type':'image/jfif'}}))
    assert.equal((await read()).statusCode,429)
    assert.equal(images.length,5)
    assert.equal((await read()).statusCode,502)
    assert.equal((await read()).statusCode,502)
    assert.equal((await read()).statusCode,404)
    assert.equal((await read())['Content-Type'],'image/gif')
    assert.equal((await read())['Content-Type'],'image/jpeg')
    assert.equal(images.length,0)
  }
})

test('image and attachment fragments do not split Markdown tables or decode character references twice',async()=>{
  const doc='/_linkgo/files/file/1234'
  const values=[
    ['left\\|right','left%7Cright'],['a&#124;b','a%7Cb'],['a&#91;b&#93;','a%5Bb%5D'],
    ['a&amp;copy;','a%26copy;'],['a&copy;','a%C2%A9'],['&#x4E2D;','%E4%B8%AD'],
    ['阅读位置','%E9%98%85%E8%AF%BB%E4%BD%8D%E7%BD%AE'],['x%7Cy','x%7Cy'],
    ['page=3&amp;view=Fit','page=3&view=Fit'],['xywh=1,2,30,40','xywh=1,2,30,40']
  ]
  const source=['|预览|文件|','|---|---|',...values.map(([value])=>
    '|![图]('+local+'#'+value+')|[报告.pdf]('+doc+'#'+value+')|')].join('\n')
  const reads=[]
  const {blob,filename}=await exportMarkdown(snapshot(source),controller.signal,()=>{},async path=>{
    reads.push(path)
    return path===local?png():new Blob([path],{type:'application/pdf'})
  })
  assert.equal(reads.length,2)
  const plan=await inspectArchive(new File([blob],filename),controller.signal)
  const restored=await importMarkdown(plan,controller.signal,()=>{},async()=>local,async file=>file.text())
  const rows=Array.from(template(restored.body).querySelectorAll('tbody tr'))
  assert.equal(rows.length,values.length)
  for(const [i,row] of rows.entries()){
    assert.equal(row.cells.length,2)
    assert.equal(row.querySelector('img').getAttribute('src'),local+'#'+values[i][1])
    assert.equal(row.querySelector('a').getAttribute('href'),doc+'#'+values[i][1])
  }
})

test('a shared picture definition and the HTML copy of it retain independent fragments',async()=>{
  const root='资料/'
  const source=['[![放大][pic]](image.png#left&#124;right)',
    '<table><tr><td><a href="image.png#A&amp;copy;"><img src="image.png#A&#124;B" alt="图"></a></td></tr></table>',
    '[pic]: image.png#A&amp;copy; "图"'].join('\n\n')
  const file=selected(root+'文档.md',source),image=selected(root+'image.png','图片')
  const plan=await inspectMarkdown(file,[file,image])
  const draft=await importMarkdown(plan,controller.signal,()=>{},async()=>local)
  const attrs=(body,selector,field)=>Array.from(template(body).querySelectorAll(selector),x=>x.getAttribute(field))
  const compare=body=>{
    assert.deepEqual(attrs(body,'img','src'),[local+'#A%26copy;',local+'#A%7CB'])
    assert.deepEqual(attrs(body,'a','href'),[local+'#left%7Cright',local+'#A%26copy;'])
  }
  compare(draft.body)
  const {blob,filename}=await exportMarkdown(snapshot(draft.markdown),controller.signal,()=>{},async()=>png())
  const again=await inspectArchive(new File([blob],filename),controller.signal)
  const next=await importMarkdown(again,controller.signal,()=>{},async()=>local)
  compare(next.body)
})

test('Obsidian export only normalizes Markdown fragments on new reservations',async()=>{
  const original='![图片]('+local+'#A&amp;copy;)'
  for(const previous of [true,false]){
    const files=new Map()
    const {blob}=await exportMarkdown(snapshot(original),controller.signal,()=>{},async()=>png(),
      {folder:'assets/run',files,originalImageNames:previous,picture:async()=>png()})
    const path=Array.from(files.keys())[0]
    assert.ok((await blob.text()).endsWith('![图片]('+path+(previous?'#A&amp;copy;':'#A%26copy;')+')'))
  }
})

test('a shared CDN failure has only one retry budget, even across three pending platforms',async t=>{
  mockRemoteReader(t)
  const src='https://developer.qcloudimg.com/http-save/demo.png'
  const attempts=[]
  t.mock.method(globalThis,'fetch',async (url,{signal})=>{
    attempts.push(signal)
    throw new TypeError('Failed to fetch')
  })
  const read=taskImages()
  const results=await Promise.allSettled(['cnblogs','modelscope','aistudio'].map(id=>read(src,id,false)))
  assert.deepEqual(results.map(r=>r.status),['rejected','rejected','rejected'])
  assert.equal(attempts.length,2)
  assert.equal(attempts[0],attempts[1])
  // An explicit retry may read the recovered source. Never cache the failure.
  t.mock.method(globalThis,'fetch',async()=>new Response('png',{headers:{'content-type':'image/png'}}))
  assert.equal(await read(src,'cnblogs',false),'data:image/png;base64,cG5n')
})

test('both a relative studio asset and the SVG converter reject incomplete files before handoff',async t=>{
  mockRemoteReader(t)
  const {imageFile}=await import('../../studio/src/sendWechat.ts')
  const read=taskImages()
  const source='/assets/placeholder.png'
  const headers={'content-type':'image/png'}
  let response
  t.mock.method(globalThis,'fetch',async()=>response)
  for(const load of [()=>read(source,'wechat',false),()=>imageFile(source)]){
    for(const extra of [{'content-range':'bytes 0-2/9'},{'content-length':'9'}]){
      response=new Response('png',{headers:{...headers,...extra}})
      await assert.rejects(load(),/未传输完整|无法读取/)
    }
    response=new Response('png',{headers})
    assert.ok(await load())
  }
})

test('a shared CDN timeout cannot start a second read window',async t=>{
  mockRemoteReader(t)
  const src='https://developer.qcloudimg.com/http-save/sample.png'
  let attempts=0
  t.mock.method(globalThis,'fetch',async()=>{
    attempts++
    throw new DOMException(src,'TimeoutError')
  })
  await assert.rejects(taskImages()(src,'tencent',false),/^Error: 原图读取超时，请稍后重试$/)
  assert.equal(attempts,1)
})

test('source imports pause queued originals during a rate limit and retry only missing positions',async()=>{
  const {ImageBackoff}=await import('../../extension/imageMetadata.mjs')
  const article=capture(wechat,'<h1 id="activity-name">图集</h1><div id="js_content">'+
    Array.from({length:8},(_,i)=>'<img data-src="https://mmbiz.qpic.cn/s/'+i+'">').join('')+'<p>尾声</p></div>')
  const completed=new Map(),reads=[],next=[]
  await assert.rejects(prepare(article,async src=>{
    reads.push(src.split('/').at(-1))
    if(src.endsWith('/0'))throw new ImageBackoff()
    return local
  },completed),/第 1、5、6、7、8 张图片.*请求受限/)
  assert.deepEqual(reads,['0','1','2','3'])
  assert.equal(completed.size,3)
  const recovered=await prepare(article,async src=>{next.push(src.split('/').at(-1));return local},completed)
  assert.deepEqual(next,['0','4','5','6','7'])
  assert.equal(completed.size,8)
  assert.equal(template(recovered.body).querySelectorAll('img').length,8)
  assert.match(recovered.markdown,/尾声/)
})

test('preflight recognizes a padded APNG after a long image comment in cache and wrapped data URLs',async t=>{
  const {annotatedPng}=await import('../fixturePng.mjs')
  const bytes=annotatedPng(150001)
  const cache={match:async()=>new Response(bytes,{headers:{'Content-Type':'image/png'}})}
  const service={controller:{scriptURL:window.location.origin+'/article-files.js'}}
  class Picture{naturalWidth=1;naturalHeight=1;set src(value){queueMicrotask(()=>this.onload())}}
  for(const [obj,key,value] of [[navigator,'serviceWorker',service],[globalThis,'location',window.location],
    [globalThis,'caches',{open:async()=>cache}],[globalThis,'Image',Picture]]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  const encoded=bytes.toString('base64').replace(/.{76}/g,'$&\r\n')
  for(const src of [local,'data:image/png;base64,'+encoded,'data:image/png;base64,'+encodeURIComponent(encoded)+'#frame']){
    const plan={blocked:[],changes:[],pictures:[src,src],allowed:['douyin','cnblogs','modelscope','aistudio']}
    const {report,failed}=await checkDistributionPictures(plan,undefined,true,new AbortController().signal)
    assert.equal(failed.length,0)
    assert.deepEqual(report.allowed,['cnblogs','modelscope','aistudio'])
    assert.equal(report.blocked.length,1)
    assert.match(report.blocked[0].message,/1、2 张图片.*丢失动画/)
  }
})
