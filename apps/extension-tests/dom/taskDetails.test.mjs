import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {readFileSync} from 'node:fs'
import {hooks,studio} from './studioHooks.mjs'
import {JSDOM} from 'jsdom'
import {IDBFactory,IDBKeyRange,IDBObjectStore} from 'fake-indexeddb'

// DOMPurify binds to its document on first import. Reset the mounted view
// and tab state between tests but keep that document until the suite ends.
const dom=new JSDOM('<div id="app"></div>',{url:'http://127.0.0.1:5176'})
after(()=>{hooks.deregister();dom.window.close()})

async function setup(t,id){
  dom.reconfigure({url:'http://127.0.0.1:5176'})
  dom.window.sessionStorage.clear()
  delete dom.window.chrome
  for(const key of ['window','document','location','sessionStorage','Node','NodeFilter','HTMLElement','Element','CustomEvent'])globalThis[key]=dom.window[key]
  globalThis.indexedDB=new IDBFactory()
  globalThis.IDBKeyRange=IDBKeyRange
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const root=createRoot(document.getElementById('app'))
  t.after(()=>root.unmount())
  const {Workflow}=await import('../../studio/src/Workflow.tsx')
  const {Library}=await import('../../studio/src/Library.tsx')
  const {History}=await import('../../studio/src/History.tsx')
  const {saveTask,preparingDelivery}=await import('../../studio/src/tasks.ts')
  const {reportProgress}=await import('../../studio/src/deliveryProgress.ts')
  const show=(page,props={})=>root.render(page==='history'||page==='cleanup'
    ?createElement(History,{cleanup:page==='cleanup',...props})
    :createElement(page==='library'?Library:Workflow,{drafts:[],view:{page,id},...props}))
  return {saveTask,preparingDelivery,reportProgress,show,root}
}

for(const cover of [false,true])test('partial local '+(cover?'variant cover':'body crops')+' offers exact repair on task open without resending',async t=>{
  const id='partial-'+cover
  const {show,saveTask}=await setup(t,id)
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const original=new File(['picture'],'photo.png',{type:'image/png'})
  const path=await imagePath(original)
  const message=(cover?'封面':'正文第 1 张图片')+'不完整，请补回原图后再分发'
  const article={id:'draft',title:'稿件',targets:['csdn','baijiahao'],body:cover?'<p>正文</p>':
    '<img src="'+path+'#xywh=0,0,4,4"><img src="'+location.origin+path+'#xywh=4,4,5,5">',
    ...(cover?{variants:{csdn:{cover:path}}}:{})}
  await saveTask({id,created:1,article,csdn:{state:'error',message,notSubmitted:true},baijiahao:{state:'created'}})
  const before=await readTasks(id)
  const writes=[]
  let cached=new Response('pic',{headers:{'Content-Type':'image/png','Content-Length':'7'}})
  globalThis.caches={open:async()=>({
    match:async key=>{assert.equal(key,path);return cached.clone()},
    put:async(key,response)=>{writes.push(key);cached=response}
  })}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  const previous=globalThis.Image
  globalThis.Image=class{naturalWidth=20;set src(value){queueMicrotask(()=>this.onload?.())}}
  t.after(()=>{globalThis.Image=previous;delete globalThis.caches;delete navigator.serviceWorker})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  show('task')
  const report=()=>document.querySelector('.image-report')
  await t.waitFor(()=>assert.match(report()?.textContent??'',/补回原图（1 张）/))
  assert.match(report().textContent,cover?/封面图片无法读取/:/正文第 1、2 张图片无法读取/)
  const picker=report().querySelector('input[type=file]')
  function choose(file){
    Object.defineProperty(picker,'files',{value:[file],configurable:true})
    picker.dispatchEvent(new window.Event('change',{bubbles:true}))
  }
  choose(new File(['changed'],'photo.png',{type:'image/png'}))
  await t.waitFor(()=>assert.match(report().textContent,/没有匹配的原图/))
  assert.deepEqual(writes,[])
  choose(original)
  await t.waitFor(()=>assert.equal(report()?.textContent,undefined))
  assert.match(document.querySelector('.delivery-error').textContent,/本地图片已通过复查/)
  assert.doesNotMatch(document.querySelector('.delivery-error').textContent,/请补回原图/)
  assert.deepEqual(writes,[path])
  assert.equal(await cached.text(),'picture')
  assert.deepEqual(await readTasks(id),before)
})

test('a saved browser error is translated without changing submission certainty',async t=>{
  const id='legacy-page-error'
  const {show,saveTask}=await setup(t,id)
  const pageError={state:'error',message:'Frame with ID 0 is showing error page'}
  await saveTask({id,created:1,article:{id:'a',title:'原任务',body:'正文',targets:['netease','sohu']},
    netease:pageError,sohu:{...pageError,notSubmitted:true}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/平台网页加载失败，请先核对草稿箱/))
  assert.match(document.body.textContent,/平台网页加载失败，尚未提交/)
  assert.doesNotMatch(document.body.textContent,/Frame with ID/)
  const [pending,unsent]=document.querySelectorAll('.delivery-row')
  assert.equal(pending.querySelector('.delivery-status').textContent,'保存待确认')
  const actions=row=>Array.from(row.querySelectorAll('.delivery-actions button'),b=>b.textContent)
  assert.deepEqual(actions(pending),['核对分发结果','已确认无草稿，再试一次'])
  const list=pending.querySelector('.delivery-error a')
  assert.equal(list.href,'https://mp.163.com/subscribe_v4/index.html#/content-manage')
  assert.equal(list.rel,'noreferrer')
  assert.equal(list.target,'_blank')
  assert.ok(actions(unsent).includes('重试此平台'))
  assert.doesNotMatch(unsent.textContent,/核对分发结果|已确认无草稿|打开内容管理/)
})

test('Obsidian offers folder recovery for a generated attachment without saving a broken draft or reusing its ticket',async t=>{
  const key=crypto.randomUUID()
  const {root}=await setup(t,key)
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const {createElement}=studio('react')
  const form=new FormData()
  form.set('note',new File(['[数据](assets/run/file-1.csv)'],'note.md'))
  form.set('meta',JSON.stringify({note:'LinkGo/模拟笔记.md',images:[],targets:['csdn'],excerpt:'独立简介'}))
  const read=t.mock.method(globalThis,'fetch',async()=>new Response(form))
  const open=t.mock.fn(),write=t.mock.fn()
  root.render(createElement(ImportArticle,{ticket:'obsidian-'+key,workspace:{drafts:[],importDraft:write},onImportFiles:open}))
  await t.waitFor(()=>assert.match(document.querySelector('[role=alert]')?.textContent??'',/附件.*LinkGo/),{timeout:5000})
  assert.match(document.querySelector('[role=alert]').textContent,/未分发.*简介.*封面.*平台/)
  assert.equal(document.querySelector('.action-btn')?.textContent,'导入文件夹或 ZIP')
  document.querySelector('.action-btn').click()
  assert.equal(open.mock.callCount(),1)
  assert.equal(read.mock.callCount(),1)
  assert.equal(write.mock.callCount(),0)
  assert.deepEqual(await readTasks(),[])
})

for(const platform of ['notion','obsidian'])test(platform+' late local commit cannot take the user back from another page',async t=>{
  const key=crypto.randomUUID()
  const {root}=await setup(t,key)
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {createElement}=studio('react')
  const ticket=platform==='obsidian'?'obsidian-'+key:key
  window.history.replaceState(null,'','#import/'+ticket)
  const form=new FormData()
  form.set('note',new File(['正文末行'],'note.md'))
  form.set('meta',JSON.stringify({note:'模拟笔记.md',images:[],targets:[],excerpt:'简介'}))
  t.mock.method(globalThis,'fetch',async()=>new Response(form))
  window.chrome={runtime:{sendMessage(id,m,reply){
    if(m.type==='readArticle')return reply({article:{title:'笔记',html:'<p>正文末行</p>',count:0,
      source:{platform:'notion',url:'https://www.notion.so/'+'a'.repeat(32)}}})
    reply({ok:true})
  }}}
  const foreground=t.mock.fn(),background=t.mock.fn()
  const workspace={drafts:[],async importDraft(note){location.hash='library';return note}}
  root.render(createElement(ImportArticle,{ticket,workspace,onSaved:foreground,onLateSave:background}))
  await t.waitFor(()=>assert.equal(foreground.mock.callCount()+background.mock.callCount(),1))
  assert.equal(location.hash,'#library')
  assert.equal(background.mock.callCount(),1)
  assert.match(background.mock.calls[0].arguments[0].markdown,/正文末行/)
})

test('Obsidian import retries a failed local write without fetching the one-use ticket again',async t=>{
  const key=crypto.randomUUID()
  const {root}=await setup(t,key)
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {createElement}=studio('react')
  const form=new FormData()
  form.set('note',new File(['## 测试\n\n正文末行'],'note.md'))
  form.set('meta',JSON.stringify({note:'目录/模拟笔记.md',images:[],targets:[],excerpt:'独立简介'}))
  const read=t.mock.method(globalThis,'fetch',async()=>new Response(form))
  let attempts=0,saved
  const workspace={drafts:[],async importDraft(note){
    if(++attempts===1)throw Error('本机写入失败')
    return note
  }}
  root.render(createElement(ImportArticle,{ticket:'obsidian-'+key,workspace,onSaved:note=>{saved=note}}))
  await t.waitFor(()=>assert.match(document.body.textContent,/重试保存/))
  assert.match(document.body.textContent,/本机写入失败/)
  document.querySelector('.action-btn').click()
  await t.waitFor(()=>assert.equal(saved?.title,'模拟笔记'))
  assert.equal(saved.excerpt,'独立简介')
  assert.match(saved.body,/正文末行/)
  assert.equal(read.mock.callCount(),1)
  assert.equal(attempts,2)
  assert.equal(location.hash,'#editor/source-'+key)
})

for(const uncheck of [false,true])test('Obsidian returns to the reused draft with '+(uncheck?'only still checked targets':'both requested targets'),async t=>{
  const key=crypto.randomUUID()
  const {root}=await setup(t,key)
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {createElement}=studio('react')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete window.HTMLDialogElement.prototype.showModal})
  const form=new FormData()
  form.set('note',new File(['## 样本\n\n表格与公式的完整示例正文。'],'note.md'))
  form.set('meta',JSON.stringify({note:'测试稿件.md',images:[],targets:['csdn','juejin'],excerpt:'来自桌面笔记的简介'}))
  const read=t.mock.method(globalThis,'fetch',async()=>new Response(form))
  let saved,returned
  const workspace={drafts:[],revisionOf:()=>undefined,async importDraft(note){return {...note,id:'source-existing',targets:['wechat']}}}
  root.render(createElement(ImportArticle,{ticket:'obsidian-'+key,workspace,onSaved:d=>{saved=d},
    onEditTargets:(id,targets)=>{returned={id,targets}}}))
  const csdn=()=>document.querySelector('[aria-label="本次分发到CSDN"]')
  await t.waitFor(()=>assert.ok(csdn()?.checked))
  assert.equal(document.querySelector('[aria-label="掘金本次简介"]').value,'来自桌面笔记的简介')
  assert.equal(returned,undefined)
  if(uncheck){
    csdn().click()
    await t.waitFor(()=>assert.equal(csdn().checked,false))
  }
  Array.from(document.querySelectorAll('.review button')).find(b=>b.textContent==='返回编辑').click()
  assert.equal(location.hash,'#editor/source-existing')
  assert.deepEqual(returned,{id:saved.id,targets:uncheck?['juejin']:['csdn','juejin']})
  assert.deepEqual(saved.targets,['wechat'])
  assert.deepEqual(await readTasks(),[])
  assert.equal(read.mock.callCount(),1)
})

for(const reused of [false,true])test('reloading Obsidian review restores only the requested targets for a '+(reused?'reused':'new')+' note',async t=>{
  const key=crypto.randomUUID(),noteId=crypto.randomUUID()
  const {root}=await setup(t,key)
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const {createElement}=studio('react')
  const url='#import/obsidian-'+key
  window.history.replaceState({other:'keep'},'',url)
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete window.HTMLDialogElement.prototype.showModal;window.history.replaceState(null,'','/')})
  const form=new FormData()
  form.set('note',new File(['## 章节\n\n本地模拟笔记正文'],'note.md'))
  form.set('meta',JSON.stringify({note:'模拟标题.md',noteId,images:[],targets:['csdn','juejin'],excerpt:'独立简介'}))
  const read=t.mock.method(globalThis,'fetch',async()=>new Response(form))
  const open=async()=>{
    const workspace=await openWorkspace(()=>({drafts:[],active:''}),body=>body)
    t.after(()=>workspace.close())
    return workspace
  }
  const first=await open()
  if(reused){
    const {prepareObsidian,importObsidian}=await import('../../studio/src/obsidianTransfer.ts')
    const {signal}=new AbortController()
    const note=await importObsidian('another',await prepareObsidian(form,signal),signal,()=>{})
    await first.importDraft({...note,targets:['wechat'],variants:{csdn:{title:'旧配置'}}},signal)
  }
  const render=(workspace,stage)=>root.render(createElement(ImportArticle,{key:stage,ticket:'obsidian-'+key,workspace,
    onSaved:()=>{},onEditTargets:()=>{}}))
  const reviewed=()=>t.waitFor(()=>assert.ok(document.querySelector('[aria-label="本次分发到CSDN"]')?.checked))
  render(first,1)
  await reviewed()
  const [note]=first.drafts
  assert.equal(note.id,reused?'source-another':'source-'+key)
  if(reused)document.querySelector('[aria-label="本次分发到CSDN"]').click()
  root.render(null)
  await t.waitFor(()=>assert.ok(!document.querySelector('.review')))
  const second=await open()
  render(second,2)
  await t.waitFor(()=>assert.ok(read.mock.callCount()>1||location.hash!==url||document.querySelector('.review')))
  assert.equal(read.mock.callCount(),1)
  assert.equal(location.hash,url)
  assert.equal(document.querySelector('[aria-label="本次分发到CSDN"]').checked,!reused)
  assert.equal(document.querySelector('[aria-label="CSDN本次标题"]').value,'模拟标题')
  assert.equal(window.history.state.other,'keep')
  assert.doesNotMatch(JSON.stringify(window.history.state),/独立简介|模拟标题|本地模拟笔记正文|旧配置/)
  assert.ok(document.querySelector('[aria-label="本次分发到掘金"]')?.checked)
  assert.doesNotMatch(document.querySelector('.review').textContent,/微信公众号|旧配置/)
  assert.deepEqual(second.drafts[0].targets,reused?['wechat']:['csdn','juejin'])
  await second.commit([{...second.drafts[0],title:'后来手动修改'}],note.id)
  // Returning through browser history in a stale tab must not revive
  // a review for a version changed by a different editor.
  render(first,3)
  await t.waitFor(()=>assert.match(document.querySelector('[role="alert"]')?.textContent??'',/其他窗口/))
  assert.ok(!document.querySelector('.review'))
  render(await open(),4)
  await t.waitFor(()=>assert.equal(location.hash,'#editor/'+note.id))
  assert.deepEqual(await readTasks(),[])
  assert.equal(read.mock.callCount(),1)
})

test('desktop progress contains no article content and history isolates identical titles',async t=>{
  const id=crypto.randomUUID(),noteId=crypto.randomUUID()
  const {show,saveTask}=await setup(t,id)
  const article={id:'example',title:'同名标题',body:'不应传送',source:{platform:'obsidian',noteId},targets:['csdn']}
  const csdn={state:'created',url:'https://editor.csdn.net/md/?articleId=123'}
  await saveTask({id,created:1,article,csdn})
  await saveTask({id:crypto.randomUUID(),created:2,article:{...article,source:{platform:'obsidian',noteId:crypto.randomUUID()}},csdn})
  const events=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url==='/_linkgo/obsidian')events.push(options)
    return new Response()
  })
  show('task')
  await t.waitFor(()=>assert.ok(events.length))
  assert.equal(events[0].headers['X-LinkGo-Note'],noteId)
  assert.deepEqual(JSON.parse(events[0].body),{id,created:1,rows:[{id:'csdn',label:'已建稿'}]})
  show('history',{obsidianNote:noteId})
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.history-row').length,1))
  assert.equal(document.querySelector('.history-row').getAttribute('href'),'#task/'+id)
})

test('committed desktop receipts survive leaving task details and never report a rejected stale write',async t=>{
  const id=crypto.randomUUID(),noteId=crypto.randomUUID()
  const {saveTask,preparingDelivery}=await setup(t,id)
  const {saveTaskResult,readTasks,cancelTask}=await import('../../studio/src/tasks.ts')
  const article={id:'private',title:'私有标题',excerpt:'私有简介',body:'私有正文',source:{platform:'obsidian',noteId},targets:['csdn','juejin']}
  const task={id,created:1,article,csdn:{state:'sending'},juejin:preparingDelivery()}
  await saveTask(task)
  const events=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    events.push({url,options})
    return new Response()
  })
  const success={state:'created',url:'https://editor.csdn.net/md/?articleId=123'}
  assert.equal(await saveTaskResult({...task,csdn:success},'csdn','sending'),true)
  assert.equal(await saveTaskResult({...task,csdn:{state:'error',message:'晚到的错误'}},'csdn','sending'),false)
  await cancelTask(id,{platform:'juejin',expected:task.juejin})
  const [current]=await readTasks(id)
  assert.equal(current.obsidianRevision,2)
  assert.equal(events.length,2)
  for(const [i,{url,options}] of events.entries()){
    assert.equal(url,'/_linkgo/obsidian')
    assert.equal(options.headers['X-LinkGo-Note'],noteId)
    assert.equal(options.keepalive,true)
    assert.deepEqual(JSON.parse(options.body),{id,created:1,revision:i+1,rows:[
      {id:'csdn',label:'已建稿'},{id:'juejin',label:i?'已取消':'处理中'}
    ]})
  }
  const other=crypto.randomUUID()
  await saveTask({...task,id:other,created:2,csdn:preparingDelivery()})
  await cancelTask(other)
  assert.deepEqual(JSON.parse(events.at(-1).options.body).rows.map(row=>row.label),['已取消','已取消'])
})

test('an aborted task transaction never leaks a desktop success and a missing inbox cannot roll back a retry',async t=>{
  const id=crypto.randomUUID(),noteId=crypto.randomUUID()
  const {saveTask}=await setup(t,id)
  const {saveTaskResult,readTasks}=await import('../../studio/src/tasks.ts')
  const article={id:'a',title:'题目',body:'正文',source:{platform:'obsidian',noteId},targets:['csdn']}
  const task={id,created:10,article,csdn:{state:'sending'}}
  await saveTask(task)
  const attempts=[]
  t.mock.method(globalThis,'fetch',(url,options)=>{
    attempts.push(JSON.parse(options.body))
    throw Error('inbox offline')
  })
  const original=IDBObjectStore.prototype.put
  const failure=t.mock.method(IDBObjectStore.prototype,'put',function(...args){
    const request=original.apply(this,args)
    if(this.name==='tasks')this.transaction.abort()
    return request
  })
  const next={...task,csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=123'}}
  await assert.rejects(saveTaskResult(next,'csdn','sending'))
  assert.deepEqual(attempts,[])
  assert.equal((await readTasks(id))[0].csdn.state,'sending')
  failure.mock.restore()
  assert.equal(await saveTaskResult(next,'csdn','sending'),true)
  assert.equal(attempts.length,1)
  assert.equal(attempts[0].revision,1)
  assert.equal((await readTasks(id))[0].csdn.state,'created')
})

test('a whole-task cancellation reaches the Notion panel even with a pending progress tick',async t=>{
  const id=crypto.randomUUID()
  const {saveTask,preparingDelivery,show,reportProgress}=await setup(t,id)
  const {notionRelay}=await import('../../studio/src/notionRelay.ts')
  const {cancelTask}=await import('../../studio/src/tasks.ts')
  const relay=notionRelay(crypto.randomUUID()),events=[]
  relay.taskId=id
  relay.update=value=>events.push(value)
  t.after(()=>{reportProgress(id,'csdn');relay.close()})
  const article={id:'a',title:'题目',body:'正文',targets:['csdn']}
  await saveTask({id,created:10,article,csdn:preparingDelivery()})
  await cancelTask(id)
  reportProgress(id,'csdn',{percent:15,label:'正在准备'})
  show('task')
  await t.waitFor(()=>assert.ok(events.length))
  assert.equal(events.at(-1).message,'已取消')
  assert.deepEqual(events.at(-1).rows,[{id:'csdn',label:'已取消',open:false}])
  assert.equal(events.at(-1).running,false)
})

test('Obsidian task shows the vault and a direct note link without contacting an extension',async t=>{
  const id='local-note'
  const {show,saveTask}=await setup(t,id)
  const article={id:'n',title:'样稿',body:'<p>正文</p>',targets:['obsidian'],cover:'cover.png',
    destinations:{obsidian:{account:'current',id:'私人笔记',label:'私人笔记 / LinkGo'}}}
  const {obsidianLink}=await import('../../studio/src/obsidianLink.ts')
  const url=obsidianLink('私人笔记','LinkGo/样稿 (2).md')
  await saveTask({id,created:1,article,obsidian:{state:'created',url,coverPlacement:'native'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-actions a')?.getAttribute('href'),url))
  assert.equal(document.querySelector('.delivery-actions a').textContent,'打开笔记')
  assert.match(document.body.textContent,/私人笔记 \/ LinkGo/)
  assert.match(document.body.textContent,/封面路径已写入笔记属性/)
  assert.doesNotMatch(document.body.textContent,/登录|连接扩展|核对并打开/)
})

test('navigation protects targets and parses headings outside code',async t=>{
  await setup(t,'index')
  const {navigationIndex,findPositions}=await import('../../studio/src/editorSearch.ts')
  const source='## **示例** [A](https://demo.test)\n\n~~~md\n# demo\n~~~\n\n章节\n===\n\nDEMO demo ![图](https://demo.test/image.png) [链接][demo]\n\n[demo]: https://demo.test\n\n<https://demo.test>'
  const index=navigationIndex(studio('@codemirror/state').Text.of(source.split('\n')))
  assert.deepEqual(index.sections.map(s=>[s.level,s.title]),[[2,'示例 A'],[1,'章节']])
  assert.deepEqual(findPositions(index,'demo',false),[source.indexOf('# demo')+2,source.indexOf('DEMO'),source.indexOf('demo !')])
  assert.equal(findPositions(index,'demo',true).length,2)
  assert.equal(findPositions(index,'demo.test',false).length,0)
  assert.equal(findPositions(index,'**',true).length,2)
  const refs='[demo] ![demo][] [demo][demo] [demo](https://demo.test) [demo-note]\n\n[demo]: /demo'
  const links=navigationIndex(studio('@codemirror/state').Text.of(refs.split('\n')))
  assert.deepEqual(findPositions(links,'demo',true),['[demo][demo]','[demo](','[demo-note]'].map(label=>refs.indexOf(label)+1))
  for(const label of ['早|晚','早\\|晚']){
    const grid='| 图 | 说明 |\n| --- | --- |\n| !['+label+'][] | 早晚 |\n| [早晚]['+label+'] | 原文 |\n\n[早|晚]: /早.png\n\n## 早安'
    const view=navigationIndex(studio('@codemirror/state').Text.of(grid.split('\n')))
    assert.deepEqual(findPositions(view,'早',true),[grid.indexOf('早晚'),grid.indexOf('[早晚]')+1,grid.lastIndexOf('早')])
    assert.equal(view.sections[0].from,grid.indexOf('##'))
  }
})

test('editor search replaces a single match or all and outline jumps to source',async t=>{
  const {root}=await setup(t,'navigation')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame})
  const source='## 晨间路线\n\nFoo foo [foo](https://foo.test)\n\n### 速度校对\n\n~~~~\n# 示例\n~~~~'
  let draft={id:'nav',title:'样稿',markdown:source,body:'<h2>晨间路线</h2><h3>速度校对</h3>',targets:[]}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,update:change=>{draft={...draft,...change};edit()},onBusy(){},notify(){},coverBusy:false}))
  const find=label=>document.querySelector('[aria-label="'+label+'"]')
  function input(label,value){
    const field=find(label)
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(field,value)
    field.dispatchEvent(new w.Event('input',{bubbles:true}))
  }
  const replace=label=>[...document.querySelectorAll('.md-replace button')].find(node=>node.textContent===label).click()
  const count=expected=>t.waitFor(()=>assert.equal(document.querySelector('.md-find [role=status]')?.textContent,expected))
  edit()
  await t.waitFor(()=>assert.ok(find('查找与替换')))
  find('查找与替换').click()
  await t.waitFor(()=>assert.ok(find('查找内容')))
  input('查找内容','foo')
  await count('1 / 3')
  assert.equal(document.querySelector('.md-find-current')?.textContent,'Foo')
  find('区分大小写').click()
  await count('1 / 2')
  find('下一个匹配').click()
  await count('2 / 2')
  find('展开替换').click()
  await t.waitFor(()=>assert.ok(find('替换为')))
  input('替换为','记录')
  await t.waitFor(()=>assert.equal(find('替换为').value,'记录'))
  replace('替换')
  await t.waitFor(()=>assert.equal(draft.markdown,source.replace('[foo]','[记录]')))
  find('区分大小写').click()
  await count('2 / 2')
  replace('全部替换')
  await t.waitFor(()=>assert.match(draft.markdown,/记录 记录 \[记录\]\(https:\/\/foo.test\)/))
  await count('无匹配')
  find('撤销').click()
  await t.waitFor(()=>assert.equal(draft.markdown,source.replace('[foo]','[记录]')))
  find('关闭查找').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('.md-find-result')))
  find('文章大纲').click()
  const rows=()=>[...document.querySelectorAll('.md-outline-items button')]
  await t.waitFor(()=>assert.deepEqual(rows().map(b=>b.textContent),['晨间路线','速度校对']))
  let scroll
  document.querySelector('.cm-scroller').scrollTo=options=>{scroll=options}
  rows()[1].click()
  await t.waitFor(()=>assert.equal(rows()[1].getAttribute('aria-current'),'location'))
  assert.equal(scroll.behavior,'smooth')
})

test('preview outline follows rendered HTML headings and filters long lists',async t=>{
  const {root}=await setup(t,'html-nav')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame})
  const body=Array.from({length:9},(_,i)=>'<h2>章节 '+(i+1)+'</h2>').join('\n')
  const draft={id:'html-nav',title:'样稿',markdown:body,body,targets:[]}
  const find=label=>document.querySelector('[aria-label="'+label+'"]')
  root.render(createElement(MarkdownEditor,{draft,update(){},onBusy(){},notify(){},coverBusy:false}))
  await t.waitFor(()=>assert.ok(find('预览')))
  find('预览').click()
  await t.waitFor(()=>assert.ok(find('文章预览')))
  find('文章大纲').click()
  const rows=()=>[...document.querySelectorAll('.md-outline-items button')]
  await t.waitFor(()=>assert.equal(rows().length,9))
  const field=find('筛选标题')
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(field,'9')
  field.dispatchEvent(new w.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.deepEqual(rows().map(b=>b.textContent),['章节 9']))
  const preview=find('文章预览')
  let scroll
  preview.scrollTo=options=>{scroll=options}
  preview.lastElementChild.getBoundingClientRect=()=>({top:720})
  rows()[0].click()
  assert.deepEqual(scroll,{behavior:'smooth',top:712})
})

function serveOriginals(t,status=url=>url==='https://sample.test/bad.png'?404:200){
  const bitmap=globalThis.createImageBitmap
  globalThis.createImageBitmap=async()=>({close(){}})
  t.after(()=>{globalThis.createImageBitmap=bitmap})
  return t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.match(String(url),/^https:\/\/(example\.org|sample\.test|pic\.test)\//)
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.referrerPolicy,'no-referrer')
    return new Response('fake PNG',{status:await status(String(url),opts.signal),headers:{'Content-Type':'image/png'}})
  })
}
test('resource check is opt-in, deduplicates images and preserves line numbers after filtering',async t=>{
  const files=serveOriginals(t)
  const {root}=await setup(t,'pictures')
  const {Resources}=await import('../../studio/src/Resources.tsx')
  const {createElement}=studio('react')
  const previous=globalThis.Image,seen=[]
  globalThis.Image=class{
    set src(url){seen.push(url);this.naturalWidth=url.includes('bad')?0:16;queueMicrotask(()=>this.onload?.())}
    removeAttribute(){}
  }
  dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{globalThis.Image=previous;delete dom.window.HTMLDialogElement.prototype.showModal})
  const source='![好](https://sample.test/ok.png)\n![失](https://sample.test/bad.png)\n![失2](https://sample.test/bad.png)\n〔图片未导入：x〕\n![内嵌](linkgo-image/abc)'
  const images=new Map([['linkgo-image/abc','data:image/png;base64,AAAA']])
  let located,replaced
  root.render(createElement(Resources,{source,images,locate:item=>{located=item},replace:item=>{replaced=item}}))
  const button=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  const status=()=>document.querySelector('.resource-check [role=status]')?.textContent
  await t.waitFor(()=>assert.equal(status(),'1 处需处理'))
  assert.deepEqual(seen,[])
  button('检查正文图片').click()
  await t.waitFor(()=>assert.equal(status(),'3 处需处理'))
  assert.equal(files.mock.callCount(),2)
  assert.deepEqual(seen,[...images.values()])
  button('只看需处理').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.resource-row').length,3))
  button('定位').click()
  assert.equal(located.line,2)
  button('补选原图').click()
  assert.equal(replaced.line,4)
  button('显示全部文件').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.resource-row').length,5))
})

test('editor opens the original formula, previews TeX, commits once and can undo',async t=>{
  const {root}=await setup(t,'formula')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame;delete w.HTMLDialogElement.prototype.showModal})
  let draft={id:'math',title:'标题',markdown:'$x$ 是变量',body:'<p>$x$ 是变量</p>',targets:[]}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,update:change=>{draft={...draft,...change};edit()},onBusy(){},notify(){},coverBusy:false}))
  const find=label=>document.querySelector('[aria-label="'+label+'"]')
  const action=label=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===label)
  edit()
  await t.waitFor(()=>assert.ok(find('数学公式')))
  find('数学公式').click()
  await t.waitFor(()=>assert.equal(find('公式源码')?.value,'x'))
  find('公式源码').select()
  action('分数').click()
  await t.waitFor(()=>assert.equal(find('公式源码').value,'\\frac{x}{b}'))
  await t.waitFor(()=>assert.ok(document.querySelector('.formula-result img.math-inline')))
  action('应用修改').click()
  await t.waitFor(()=>assert.equal(draft.markdown,'$\\frac{x}{b}$ 是变量'))
  find('撤销').click()
  await t.waitFor(()=>assert.equal(draft.markdown,'$x$ 是变量'))
  find('数学公式').click()
  await t.waitFor(()=>assert.ok(action('取消')))
  action('独立公式').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.formula-result img.math-display')))
  action('取消').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  assert.equal(draft.markdown,'$x$ 是变量')
})

test('Markdown block tools preserve escaped cells, alignment, adjacent text and literal examples',async t=>{
  await setup(t,'blocks')
  const {openBlock,blockChange,blockMarkdown,pasteGrid}=await import('../../studio/src/editorBlocks.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const at=(text,pos,kind)=>openBlock(kind,text,{from:pos,to:pos})
  const source='上文\n\n项目 | 数值\n:--- | ---:\nA\\|B | **12**\n\n下文'
  const grid=at(source,source.indexOf('12'),'table')
  assert.equal(grid.editing,true)
  assert.deepEqual(grid.grid,{cells:[['项目','数值'],['A|B','**12**']],align:['left','right']})
  grid.grid=pasteGrid(grid.grid,1,1,'10\t$y$\r\n20\t30\r\n')
  assert.deepEqual(grid.grid.cells,[['项目','数值',''],['A|B','10','$y$'],['','20','30']])
  const {changes}=blockChange(source,grid)
  const text=source.slice(0,changes.from)+changes.insert+source.slice(changes.to)
  assert.deepEqual(at(text,text.indexOf('30'),'table').grid,grid.grid)
  const html=renderMarkdown(text,new Map())
  assert.match(html,/<td align="left">A\|B<\/td>/)
  assert.match(html,/<th align="right">数值<\/th>/)
  assert.match(html,/article-formula/)
  assert.match(html,/<p>下文<\/p>/)
  const example='~~~python\nprint("$x$")\n~~~\n\n\\[y^2\\]'
  assert.throws(()=>at(example,example.indexOf('x'),'formula'),/代码/)
  const code=at(example,example.indexOf('print'),'code')
  assert.equal(code.language,'python')
  assert.equal(code.value,'print("$x$")')
  assert.match(blockMarkdown({...code,value:'~~~\nhi'}),/^~~~~python\n/)
  assert.equal(at(example,example.indexOf('y^2'),'formula').value,'y^2')
  const inline=blockChange('得2',{kind:'formula',editing:false,value:'x',from:1,to:1,display:false})
  assert.equal(inline.changes.insert,'\\(x\\)')
})

test('editing and inserting display equations preserves quote and list boundaries outside the TeX',async t=>{
  await setup(t,'contained-equation')
  const {openBlock,blockChange}=await import('../../studio/src/editorBlocks.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const at=(source,pos)=>openBlock('formula',source,{from:pos,to:pos})
  for(const [prefix,indent,selector] of [['> ','> ','blockquote'],['1. > - ','   >   ','ol li blockquote ul li'],['- ','  ','ul li']]){
    for(const body of ['$$x$$','$$\n'+indent+'x\n'+indent+'$$','']){
      const source=prefix+body+'\n\n下文'
      const block=at(source,body?source.indexOf('x'):prefix.length)
      assert.equal(block.value,body?'x':'')
      assert.equal(block.display,true)
      const value='a\n> b'
      const {changes:{from,to,insert}}=blockChange(source,{...block,value})
      const result=source.slice(0,from)+insert+source.slice(to)
      assert.equal(result,prefix+'$$\n'+indent+'a\n'+indent+'> b\n'+indent+'$$\n\n下文')
      assert.equal(at(result,result.indexOf('b')).value,value)
      const fragment=document.createElement('template')
      fragment.innerHTML=renderMarkdown(result,new Map())
      assert.equal(fragment.content.querySelector(selector+' .article-formula')?.textContent,'$$\n'+value+'\n$$')
      assert.equal(fragment.content.lastElementChild.textContent,'下文')
    }
  }
})

test('grid dialog pastes spreadsheets and applies alignment, sizing and undo without changing surrounding text',async t=>{
  const {root}=await setup(t,'table-tool')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock,blockChange}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const original='甲乙'
  const initial=openBlock('table',original,{from:1,to:1})
  let saved
  root.render(createElement(BlockDialog,{initial,close(){},save:b=>{saved=blockChange(original,b)}}))
  const byLabel=name=>document.querySelector('[aria-label="'+name+'"]')
  const action=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  await t.waitFor(()=>assert.ok(document.querySelector('[data-cell="0-0"]')))
  const event=new w.Event('paste',{bubbles:true,cancelable:true})
  event.clipboardData={getData:()=> '项目\t人数\r\n测试\t10\r\n'}
  document.querySelector('[data-cell="0-0"]').dispatchEvent(event)
  await t.waitFor(()=>assert.equal(document.querySelectorAll('[data-cell]').length,4))
  document.querySelector('[data-cell="1-1"]').focus()
  await t.waitFor(()=>assert.equal(byLabel('删除当前行').disabled,false))
  byLabel('右对齐').click()
  await t.waitFor(()=>assert.equal(byLabel('右对齐').getAttribute('aria-pressed'),'true'))
  byLabel('在右侧插入列').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('[data-cell]').length,6))
  byLabel('撤销表格操作').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('[data-cell]').length,4))
  action('预览').click()
  await t.waitFor(()=>assert.equal(document.querySelector('.block-preview td[align=right]')?.textContent,'10'))
  action('插入').click()
  assert.deepEqual(saved.changes,{from:1,to:1,insert:'\n\n| 项目 | 人数 |\n| --- | ---: |\n| 测试 | 10 |\n\n'})
})

test('code dialog applies syntax and preserves indentation',async t=>{
  const {root}=await setup(t,'code-tool')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock,blockMarkdown}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const code='def f():\n    return 42'
  const initial=openBlock('code',code,{from:0,to:code.length})
  let saved
  root.render(createElement(BlockDialog,{initial,close(){},save:b=>{saved=blockMarkdown(b)}}))
  await t.waitFor(()=>assert.ok(document.querySelector('[aria-label="代码语言"]')))
  document.querySelector('[aria-label="代码语言"]').click()
  await t.waitFor(()=>assert.ok(document.querySelector('[role=option]')))
  ;[...document.querySelectorAll('[role=option]')].find(b=>b.textContent==='Python').click()
  await t.waitFor(()=>assert.equal(document.querySelector('code.language-python .hljs-keyword')?.textContent,'def'))
  document.querySelector('dialog .action-btn').click()
  assert.equal(saved,'~~~python\n'+code+'\n~~~')
})

test('the workbench excerpt edits metadata without changing Markdown and stays in sync with the preview',async t=>{
  const {root}=await setup(t,'intro')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const {ArticleOptions}=await import('../../studio/src/ArticleOptions.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame})
  let draft={id:'one',title:'标题',markdown:'测试内容',body:'<p>测试内容</p>',targets:['wechat']}
  const update=change=>{draft={...draft,...change};edit()}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,update,onBusy:()=>{},notify:()=>{},coverBusy:false}))
  edit()
  await t.waitFor(()=>assert.ok(document.querySelector('#article-excerpt')))
  const input=document.querySelector('#article-excerpt')
  assert.equal(input.labels[0].textContent,'文章简介')
  const counter=()=>document.querySelector('.md-excerpt span').textContent
  assert.equal(counter(),'正文 4 字')
  const view=studio('@codemirror/view').EditorView.findFromDOM(document.querySelector('.cm-editor'))
  const replaceBody=insert=>view.dispatch({changes:{from:0,to:view.state.doc.length,insert}})
  replaceBody('**中文** 🌿 [AB](https://example.org)\n\n![配图](https://example.org/a.jpg)')
  await t.waitFor(()=>assert.equal(counter(),'正文 5 字'))
  replaceBody('')
  await t.waitFor(()=>assert.equal(counter(),'正文 0 字'))
  replaceBody('测试内容')
  await t.waitFor(()=>assert.equal(counter(),'正文 4 字'))
  document.querySelector('button[aria-label="媒体与附件"]').click()
  const exportActions=()=>Array.from(document.querySelectorAll('.group-palette button'),b=>b.textContent).filter(s=>s.includes('导出'))
  await t.waitFor(()=>assert.deepEqual(exportActions(),['导出 Markdown','导出离线图文包']))
  const setter=Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,'value').set
  setter.call(input,'样本🌿')
  input.dispatchEvent(new w.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(counter(),'正文 4 字 · 简介 3 字'))
  assert.deepEqual(exportActions(),['导出 Markdown','导出离线图文包','连同简介导出'])
  assert.equal(draft.excerpt,'样本🌿')
  assert.equal(draft.markdown,'测试内容')
  assert.equal(draft.body.trim(),'<p>测试内容</p>')
  root.render(createElement(ArticleOptions,{article:draft,images:[],previewVersion:1,update,onBusy:()=>{}}))
  await t.waitFor(()=>assert.equal(document.querySelector('.article-options textarea')?.value,'样本🌿'))
  const preview=document.querySelector('.article-options textarea')
  setter.call(preview,'改后简介')
  preview.dispatchEvent(new w.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(document.querySelector('#article-excerpt')?.value,'改后简介'))
})

test('the inline introduction hint follows selected destinations and does not trim the original',async t=>{
  const {root}=await setup(t,'limits')
  const {createElement}=studio('react')
  const {ExcerptField}=await import('../../studio/src/ExcerptField.tsx')
  const excerpt='测'.repeat(201)
  const show=targets=>root.render(createElement(ExcerptField,{article:{targets,excerpt},editorBody:'',update:()=>assert.fail('should not edit the article')}))
  show(['huawei','douyin','juejin','x'])
  await t.waitFor(()=>assert.ok(document.querySelector('#excerpt-note')))
  assert.equal(document.querySelector('#excerpt-note').textContent,'华为云开发者社区将保留前 200 字 · 抖音将保留前 30 字 · 掘金将保留前 100 字')
  assert.equal(document.querySelector('#article-excerpt').value,excerpt)
  show(['csdn','baijiahao'])
  await t.waitFor(()=>assert.ok(!document.querySelector('#excerpt-note')))
  assert.equal(document.querySelector('#article-excerpt').value,excerpt)
})

test('legacy tab and layout errors distinguish a safe retry from readback only',async t=>{
  const id='old-receipts'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['tencent','infoq']}
  await saveTask({id,created:1,article,
    tencent:{state:'error',message:'Tabs cannot be edited right now (user may be dragging a tab).'},
    infoq:{state:'error',message:'平台已接收部分内容，标题和图片同时缺失（标题 0/14，图片 0/21），请检查原稿排版，请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  const [cloud,infoq]=document.querySelectorAll('.delivery-row')
  assert.match(cloud.textContent,/标签页/)
  assert.doesNotMatch(cloud.textContent,/Tabs cannot/)
  assert.equal(cloud.querySelector('button').textContent,'重试此平台')
  assert.match(infoq.textContent,/读到标题 0\/14，图片 0\/21/)
  assert.deepEqual([...infoq.querySelectorAll('button')].map(b=>b.textContent),['核对分发结果'])
})

for(const message of ['InfoQ 重开后配图顺序与保存前不符，请核对草稿箱','重开草稿后配图所在的列表项或引用段不符，请核对草稿箱',
  '重开草稿后第 1、2 张配图指向同一地址，请核对草稿箱','重开草稿后原有的不同配图均指向同一地址，请核对草稿箱'])
test('InfoQ image conflicts offer the official draft box and a read without any write action: '+message,async t=>{
  const id='infoq-image-conflict'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'图片顺序',body:'<p>正文</p>',targets:['infoq']}
  await saveTask({id,created:1,article,infoq:{state:'error',message}})
  show('task')
  await t.waitFor(()=>assert.ok(document.querySelector('.delivery-row')))
  const row=document.querySelector('.delivery-row')
  assert.deepEqual([...row.querySelectorAll('button')].map(b=>b.textContent),['核对分发结果'])
  const box=row.querySelector('.delivery-error a')
  assert.equal(box?.href,'https://xie.infoq.cn/draftbox')
  assert.equal(box.rel,'noreferrer')
  assert.equal(box.target,'_blank')
})

for(const message of ['知乎 重开后配图顺序与保存前不符，请核对草稿箱','重开草稿后第 1、2 张配图指向同一地址，请核对草稿箱'])
test('Zhihu offers a read only when a saved draft has conflicting images: '+message,async t=>{
  const id='zhihu-photo-conflict'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'核对图片',body:'<p>正文</p>',targets:['zhihu']}
  await saveTask({id,created:1,article,zhihu:{state:'error',message}})
  show('task')
  await t.waitFor(()=>assert.ok(document.querySelector('.delivery-row')))
  assert.deepEqual([...document.querySelectorAll('.delivery-row button')].map(b=>b.textContent),['核对分发结果'])
})

test('confirmed content conflicts only offer a readback instead of repeating an unsafe write',async t=>{
  const id='conflicting-content'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['infoq','douyin','x']}
  await saveTask({id,created:1,article,
    infoq:{state:'error',message:'重开草稿后标题和图片同时缺失（标题 1/18，图片 0/13），请检查原稿排版，请核对草稿箱'},
    douyin:{state:'error',message:'抖音 未确认保存，请核对草稿箱。原稿内容或图片位置有变化，已停止填写'},
    x:{state:'error',message:'X 标题层级、换行、缩进或链接不符，请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,3))
  for(const row of document.querySelectorAll('.delivery-row')){
    assert.deepEqual([...row.querySelectorAll('button')].map(b=>b.textContent),['核对分发结果'])
  }
})

test('an existing InfoQ draft from a legacy retry goes to read-only verification and then offers only missing pictures',async t=>{
  const id='infoq-occupied'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'原稿',body:'<p>正文</p>',targets:['infoq']}
  const message='编辑页已有其他内容，已停止写入'
  const jobs=[]
  window.chrome={runtime:{sendMessage(_,m,reply){
    if(m.type==='capabilities')return reply({platforms:['infoq'],infoqReadback:true,infoqImageRepair:true,socialRepair:true,deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{error:jobs.length?'重开草稿后已确认尾部配图（9/12），请核对草稿箱':message}})
    if(m.type==='deliveryStart')jobs.push(m)
    reply({accepted:true})
  }}}
  t.after(()=>{delete window.chrome})
  await saveTask({id,created:1,article,infoq:{state:'error',message}})
  show('task')
  const buttons=()=>[...document.querySelectorAll('.delivery-actions button')].map(b=>b.textContent)
  await t.waitFor(()=>assert.deepEqual(buttons(),['核对分发结果']))
  document.querySelector('.delivery-actions button').click()
  await t.waitFor(()=>assert.deepEqual(buttons(),['核对分发结果','补齐原稿配图']),{timeout:3000})
  assert.match(document.body.textContent,/已保存 9\/12 张配图，可补齐前 3 张/)
  assert.equal(jobs.length,1)
  assert.equal(jobs[0].verifyOnly,true)
  assert.equal(jobs[0].repair,false)
})

test('InfoQ partial image uploads never offer the all-missing repair',async t=>{
  const id='infoq-some-images'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['infoq']}
  await saveTask({id,created:1,article,infoq:{state:'error',message:'重开草稿后图片数量不符（2/13），请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/核对分发结果/))
  assert.doesNotMatch(document.body.textContent,/补齐原稿配图/)
})

test('Notion task details open only the page identified by the successful receipt on explicit click',async t=>{
  const id='notion-saved'
  const {show,saveTask}=await setup(t,id)
  const article={id:'n',title:'样稿',body:'<p>正文</p>',targets:['notion'],excerpt:'本地简介',
    destinations:{notion:{account:'current',id:'private',label:'个人 / 私人页面'}}}
  const url='https://www.notion.so/'+'a'.repeat(32)
  const actions=[]
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({platforms:['notion'],deliveryJobs:true,quietDelivery:true})
    actions.push(msg)
    reply({opened:true})
  }}}
  await saveTask({id,created:1,article,notion:{state:'created',url}})
  show('task')
  const action=()=>[...document.querySelectorAll('.delivery-actions button')].find(el=>el.textContent==='打开文档')
  await t.waitFor(()=>assert.ok(action()))
  assert.match(document.body.textContent,/个人 \/ 私人页面/)
  assert.deepEqual(actions,[])
  action().click()
  await t.waitFor(()=>assert.deepEqual(actions,[{type:'openLinkedDraft',platform:'notion',url}]))
})

test('a Yuque-only task resumes an interrupted upload only on explicit click with the stored ID constraint',async t=>{
  const id='yuque-interrupted'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'样稿',body:'<p>正文</p>',targets:['yuque'],destinations:{yuque:{id:'11',account:'account',label:'个人'}}}
  const writes=[]
  window.chrome={runtime:{sendMessage(_,m,reply){
    if(m.type==='capabilities')return reply({platforms:['yuque'],yuqueResume:true,deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url:'https://www.yuque.com/go/doc/123/edit',cataloged:true}})
    if(m.type==='deliveryStart')writes.push(m)
    reply({accepted:true})
  }}}
  t.after(()=>{delete window.chrome})
  await saveTask({id,created:1,article,yuque:{state:'error',reason:'draftId',canResumeYuque:true,message:'语雀未确认保存，请核对知识库'}})
  show('task')
  const action=text=>[...document.querySelectorAll('.delivery-actions button')].find(b=>b.textContent===text)
  await t.waitFor(()=>assert.ok(action('续传到原文档')))
  assert.ok(action('核对原稿'))
  assert.equal(writes.length,0)
  action('续传到原文档').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/打开文档/))
  assert.equal(writes.length,1)
  assert.equal(writes[0].repair,true)
  assert.equal(writes[0].verifyOnly,false)
  assert.equal(writes[0].requireDraftId,true)
  assert.equal(writes[0].receiptId,undefined)
  assert.equal(writes[0].destination.id,'11')
})

test('task diagnostics copy only the preview, omit raw data and fall back to manual selection',async t=>{
  const id='private-task'
  const {show,saveTask}=await setup(t,id)
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    reply({platforms:['notion','tencent','csdn'],deliveryJobs:true,quietDelivery:true,version:'1.0'})
  }}}
  const article={id:'a',title:'私密标题',body:'<p>私密原文</p>',targets:['notion','tencent','csdn'],
    destinations:{notion:{account:'user-secret',id:'remote-id',label:'私人目录'}}}
  await saveTask({id,created:1,article,
    notion:{state:'error',reason:'draftId',message:'Notion 未确认保存，请核对页面。第 4 个内容块文字不符 https://private.invalid/path?token=hidden'},
    tencent:{state:'error',message:'腾讯云第 4/11 张图片上传失败：HTTP 504 user-secret',stalled:{percent:38,label:'hidden-storage-path'}},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=12345678'}})
  show('task')
  const panel=()=>document.querySelector('.delivery-diagnostics')
  await t.waitFor(()=>assert.match(panel()?.textContent||'',/扩展 1\.0/))
  assert.equal(panel().open,false)
  panel().querySelector('summary').click()
  const preview=panel().querySelector('pre').textContent
  assert.match(preview,/Notion · 内容校验 · 已记录草稿编号 · 待核对/)
  assert.match(preview,/HTTP 504 · 图片 4\/11 · 中断于 38%/)
  assert.doesNotMatch(preview,/hidden|secret|private|私密|私人|https|12345678|CSDN|remote-id/)
  const copies=[]
  const original=Object.getOwnPropertyDescriptor(globalThis.navigator,'clipboard')
  Object.defineProperty(globalThis.navigator,'clipboard',{configurable:true,value:{writeText:async value=>{
    if(copies.length)throw Error('blocked')
    copies.push(value)
  }}})
  t.after(()=>{if(original)Object.defineProperty(globalThis.navigator,'clipboard',original);else delete globalThis.navigator.clipboard})
  panel().querySelector('button').click()
  await t.waitFor(()=>assert.match(panel().textContent,/已复制/))
  assert.deepEqual(copies,[preview])
  panel().querySelector('button').click()
  await t.waitFor(()=>assert.match(panel().textContent,/手动选中/))
  assert.ok(calls.every(type=>type==='capabilities'))
})

test('delivery diagnostics distinguish image transfer, link expiry and editor previews without copying platform text',async t=>{
  const id='picture-stages'
  const {show,saveTask}=await setup(t,id)
  const failures={
    infoq:'InfoQ 第 11/15 张图片未确认上传或位置（仍为临时预览），请核对草稿箱',
    huawei:'华为云第 1/10 张图片上传失败：华为云写作页已变化，已停止上传',
    wechat:'第 1/8 张图片：原图未传输完整',
    volcengine:'火山引擎第 4 张图片链接已过期，请重试此平台',
    zhihu:'平台已接收部分内容，第 3 张配图尚未载入或解码，请核对草稿箱',
    tencent:'腾讯云第 2/7 张图片上传失败：编辑器未插入上传的图片',
    csdn:'原图地址未返回图片',
    juejin:'图片服务请求受限，请稍后再试'
  }
  const article={id:'a',title:'私密标题',body:'<p>私人正文</p>',targets:Object.keys(failures)}
  const task={id,created:1,article}
  for(const [target,message] of Object.entries(failures))
    task[target]={state:'error',message:message+' https://private.invalid/a?token=secret'}
  await saveTask(task)
  show('task')
  await t.waitFor(()=>assert.ok(document.querySelector('.delivery-diagnostics pre')))
  const report=document.querySelector('.delivery-diagnostics pre').textContent
  for(const detail of ['临时预览 · 图片 11/15','写作页已变化 · 图片 1/10','传输不完整 · 图片 1/8',
    '图片链接失效 · 图片 4','图片未加载 · 图片 3','图片未插入 · 图片 2/7','原图响应异常','图片服务限流'])
    assert.ok(report.includes('图片处理 · '+detail),detail)
  assert.doesNotMatch(report,/https|private|secret|私人|私密|核对草稿箱/)
  const {failureLabels,summarizeFailure}=await import('../../studio/src/tasks.ts')
  const repeated='重开草稿后原有的不同配图均指向同一地址，请核对草稿箱'
  assert.deepEqual(failureLabels(summarizeFailure({state:'error',message:repeated})),['图片处理','图片地址重复'])
  const partial='重开草稿后第 1、2 张配图指向同一地址，请核对草稿箱'
  assert.deepEqual(failureLabels(summarizeFailure({state:'error',message:partial})),['图片处理','图片地址重复'])
  for(const [message,labels] of [
    ['第 3 张本机图片读取中断，请稍后重试',['本机图片读取中断','图片 3']],
    ['第 4/8 张图片：本机原图读取失败，请检查图片文件',['本机原图读取失败','图片 4/8']],
    ['第 8 张本机图片缺失或已损坏，请补回原图后重试',['本机图片缺失或损坏','图片 8']],
    ['无法访问本机图片，请检查浏览器的存储权限',['本机图片访问受限']]
  ])assert.deepEqual(failureLabels(summarizeFailure({state:'error',message})),['图片处理',...labels])
  for(const message of ['第 999999 张图片','第 0 张图片','第 4/3 张图片','第 2、5 张图片']){
    assert.deepEqual(failureLabels(summarizeFailure({state:'error',message})),['图片处理'])
  }
  for(const total of [-1,1,'3',null,100000]){
    assert.deepEqual(failureLabels({stage:'图片处理',image:2,total}),['图片处理'])
  }
})

test('recovered targets keep only the last safe failure category across tabs and reloads',async t=>{
  const id='recovered-diagnostics'
  const {show,saveTask,preparingDelivery}=await setup(t,id)
  const {readTasks,saveTaskResult,needsAttention}=await import('../../studio/src/tasks.ts')
  const article={id:'a',title:'私人标题',body:'<p>私人内容</p>',targets:['oschina','tencent','csdn','juejin']}
  const task={id,created:1,article,
    oschina:{state:'error',message:'请先登录，user-secret'},
    tencent:{state:'error',message:'正文第 4/11 张图片上传失败 HTTP 504 https://private.invalid?q=secret'},
    csdn:{state:'created'},juejin:{state:'created'},
    lastProblem:{juejin:{stage:'private',detail:'secret',http:'hidden',image:4,total:3}}}
  await saveTask(task)
  const writer=async platform=>{
    const start=preparingDelivery({},task[platform])
    assert.ok(await saveTaskResult({...task,[platform]:start},platform,task[platform]))
    assert.equal(await saveTaskResult({...task,[platform]:start},platform,task[platform]),false)
    return start
  }
  const [first,other]=await Promise.all([writer('oschina'),writer('tencent')])
  assert.ok(await saveTaskResult({...task,oschina:{state:'error',message:'写作页未就绪，网络异常 user-secret'}},'oschina',first))
  const [next]=await readTasks(id)
  const retry=preparingDelivery({},next.oschina)
  assert.ok(await saveTaskResult({...next,oschina:retry},'oschina',next.oschina))
  for(const [platform,attempt] of [['oschina',retry],['tencent',other]])
    assert.ok(await saveTaskResult({...task,[platform]:{state:'created'}},platform,attempt))
  const [saved]=await readTasks(id)
  assert.ok(article.targets.every(platform=>!needsAttention(saved[platform])))
  assert.doesNotMatch(JSON.stringify([saved.lastProblem.oschina,saved.lastProblem.tencent]),/secret|private|https|登录/)
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,4))
  const panel=document.querySelector('.delivery-diagnostics')
  assert.equal(panel?.open,false)
  const report=panel.querySelector('pre').textContent
  assert.match(report,/开源中国 · 已恢复 · 编辑器加载 · 网络异常/)
  assert.match(report,/腾讯云开发者社区 · 已恢复 · 图片处理 · HTTP 504 · 图片 4\/11/)
  assert.doesNotMatch(report,/private|secret|hidden|https|私人|登录|CSDN|掘金|4\/3/)
  assert.equal(document.querySelector('.task-toggle'),null)
})

test('a failed writer identifies an old installed extension without blocking readback or replaying a submission',async t=>{
  const id='old-writer'
  const {show,saveTask}=await setup(t,id)
  const {version:current,version_name:display}=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url),'utf8'))
  let version='0.6.9'
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    reply({platforms:['infoq'],deliveryJobs:true,quietDelivery:true,version})
  }}}
  await saveTask({id,created:1,article:{id:'a',title:'验收',body:'<p>文字</p>',targets:['infoq']},
    infoq:{state:'error',message:'InfoQ 未确认保存，请核对草稿箱'}})
  show('task')
  const hint=()=>document.querySelector('.extension-help')
  await t.waitFor(()=>assert.ok(hint()?.textContent.includes('0.6.9')))
  assert.ok(hint().textContent.includes(display??current))
  assert.equal(hint().querySelector('a').getAttribute('href'),'/downloads/linkgo-extension.zip?v='+current)
  assert.ok([...document.querySelectorAll('button')].some(el=>el.textContent==='核对分发结果'&&!el.disabled))
  for(const next of [current,'0.6.9','99.0','0.6.9','unknown']){
    const count=calls.length
    version=next
    window.dispatchEvent(new window.Event('focus'))
    await t.waitFor(()=>{assert.ok(calls.length>count);assert.equal(!!hint(),version==='0.6.9')})
  }
  assert.ok(calls.every(type=>type==='capabilities'))
})

test('returning from extension reload ignores late replies and keeps the new probe shared',async t=>{
  const id='extension-reload'
  const {show,saveTask}=await setup(t,id)
  const {checkExtension}=await import('../../studio/src/sendDraft.ts')
  const requests=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.type,'capabilities')
    requests.push(reply)
  }}}
  await saveTask({id,created:1,article:{id:'a',title:'验收',body:'<p>文字</p>',targets:['infoq']},
    infoq:{state:'error',message:'InfoQ 未确认保存，请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.equal(requests.length,1))
  const pending=checkExtension()
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.equal(requests.length,2))
  const next=checkExtension()
  assert.notEqual(pending,next)
  const status=version=>({platforms:['infoq'],quietDelivery:true,version})
  requests[0](status('0.6.9'))
  await pending
  assert.equal(checkExtension(),next)
  requests[1](status('0.6.33'))
  await t.waitFor(()=>assert.ok(document.querySelector('.extension-help')?.textContent.includes('0.6.33')))
  assert.equal(requests.length,2)
})

test('missing excerpt support is an update issue only for affected destinations and clears after reload',async t=>{
  const id='intro-capability'
  const {show,saveTask}=await setup(t,id)
  const targets=['csdn','juejin','aliyun']
  let supported=false
  window.chrome={runtime:{sendMessage(_,m,reply){
    assert.equal(m.type,'capabilities')
    reply({platforms:targets,articleExcerpt:supported,quietDelivery:true,version:supported?'99.0':'0.6.33'})
  }}}
  const error={state:'error',reason:'extension',notSubmitted:true,message:'未连接扩展'}
  await saveTask({id,created:1,article:{id:'a',title:'样稿',excerpt:'介绍',body:'<p>正文</p>',targets},
    csdn:error,juejin:error,aliyun:error})
  show('task')
  const states=()=>[...document.querySelectorAll('.delivery-status')].map(el=>el.textContent)
  await t.waitFor(()=>assert.deepEqual(states(),['需更新扩展','需更新扩展','待继续分发']))
  assert.match(document.querySelector('.extension-help').textContent,/更新扩展后继续同步文章简介/)
  assert.match(document.querySelector('.extension-help').textContent,/当前扩展 0\.6\.33/)
  assert.equal(document.querySelectorAll('.extension-help a').length,1)
  const buttons=()=>[...document.querySelectorAll('.delivery-actions button')].filter(el=>el.textContent==='重试此平台')
  assert.deepEqual(buttons().map(el=>el.disabled),[true,true,false])
  assert.doesNotMatch(document.body.textContent,/继续分发到剩余/)
  supported=true
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.deepEqual(states(),targets.map(()=>'待继续分发')))
  assert.equal(document.querySelector('.extension-help'),null)
  assert.match(document.body.textContent,/继续分发到剩余 3 个平台/)
})

test('task snapshot groups equivalent handoffs and copies the exact grapheme-safe introduction',async t=>{
  const id='snapshot-excerpts'
  const {show,saveTask}=await setup(t,id)
  const excerpt='图'.repeat(99)+'🌱完整简介'
  const article={id:'a',title:'样稿',excerpt,body:'<p>正文</p>',targets:['csdn','juejin','baijiahao','huawei','tencent'],variants:{csdn:{excerpt:''}}}
  const results=Object.fromEntries(article.targets.map(key=>[key,{state:'cancelled'}]))
  await saveTask({id,created:1,article,...results})
  const copied=[]
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>copied.push(value)}})
  t.after(()=>{delete navigator.clipboard})
  show('task')
  await t.waitFor(()=>assert.ok(document.querySelector('details.article-options')))
  document.querySelector('details.article-options').open=true
  await t.waitFor(()=>assert.ok(document.querySelector('.snapshot-intros')))
  const panel=document.querySelector('.snapshot-intros')
  panel.open=true
  assert.match(panel.textContent,/CSDN · 本次不发送简介/)
  assert.match(panel.textContent,/百家号 · 不单独发送简介/)
  assert.match(panel.textContent,/掘金（已截短）/)
  assert.deepEqual(Array.from(panel.querySelectorAll('.excerpt-value'),p=>p.textContent),['图'.repeat(99),excerpt])
  panel.querySelector('button').click()
  await t.waitFor(()=>assert.deepEqual(copied,['图'.repeat(99)]))
})

test('excerpt discrepancies appear in attention filters and can be acknowledged without resubmitting',async t=>{
  const id='intro-mismatch'
  const {show,saveTask}=await setup(t,id)
  const {readTasks,readHistoryPage}=await import('../../studio/src/tasks.ts')
  const url='https://editor.csdn.net/md/?articleId=12345'
  const csdn={state:'created',url,excerptMismatch:true,coverPlacement:'firstImage'}
  const article={id:'a',title:'样稿',excerpt:' 原始简介\n'+'图'.repeat(260),body:'<p>正文</p>',targets:['csdn','juejin']}
  await saveTask({id,created:1,article,csdn,juejin:{state:'created',url:'https://juejin.cn/editor/drafts/123'}})
  show('history')
  await t.waitFor(()=>assert.match(document.querySelector('.history-row')?.textContent||'',/简介待核对/))
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'简介待核对'))
  assert.equal((await readHistoryPage(1,{status:'created'})).total,0)
  assert.equal((await readHistoryPage(1,{status:'attention'})).total,1)
  document.querySelector('.task-toggle').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,1))
  assert.match(document.querySelector('.delivery-actions').textContent,/打开草稿编辑页/)
  const copy=[...document.querySelectorAll('button')].find(el=>el.textContent==='复制本次简介')
  const expected='原始简介 '+'图'.repeat(251)
  const copied=[]
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('denied')}}})
  t.after(()=>{delete navigator.clipboard})
  copy.click()
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-error p')?.textContent,expected))
  navigator.clipboard.writeText=async value=>copied.push(value)
  copy.click()
  await t.waitFor(()=>assert.match(document.querySelector('.delivery-error').textContent,/已复制/))
  assert.deepEqual(copied,[expected])
  assert.equal(document.querySelector('.delivery-error p'),null)
  assert.equal((await readHistoryPage(1,{status:'attention'})).total,1)
  const reviewed=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='reviewExcerpt')reviewed.push(message)
    reply({ok:true})
  }}}
  const acknowledge=[...document.querySelectorAll('button')].find(el=>el.textContent==='已核对简介')
  acknowledge.click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  assert.equal((await readHistoryPage(1,{status:'created'})).total,1)
  const [saved]=await readTasks(id)
  assert.deepEqual(saved.csdn,{state:'created',url,coverPlacement:'firstImage',excerptMismatch:false})
  assert.deepEqual(reviewed,[{type:'reviewExcerpt',taskId:id,platform:'csdn'}])
  const sent=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='capabilities')return reply({platforms:['csdn'],quietDelivery:true,articleExcerpt:true})
    sent.push(message)
    reply({opened:true})
  }}}
  document.querySelector('.delivery-actions .action-btn').click()
  await t.waitFor(()=>assert.equal(sent.length,1))
  assert.deepEqual(sent[0],{type:'openLinkedDraft',platform:'csdn',url})
  assert.equal(saved.article.excerpt,article.excerpt)
})

for(const response of [undefined,{ok:false},{ok:'true'}])test('unconfirmed excerpt acknowledgement remains local and warns about previously opened editors '+JSON.stringify(response),async t=>{
  const id='offline-excerpt'
  const {show,saveTask}=await setup(t,id)
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const article={id:'a',title:'标题',body:'正文',excerpt:'已核对',targets:['juejin']}
  const juejin={state:'created',url:'https://juejin.cn/editor/drafts/123',excerptMismatch:true}
  await saveTask({id,created:1,article,juejin})
  if(response)window.chrome={runtime:{sendMessage(_,m,reply){
    assert.equal(m.type,'reviewExcerpt')
    reply(response)
  }}}
  show('task')
  const acknowledge=()=>Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='已核对简介')
  await t.waitFor(()=>assert.ok(acknowledge()))
  acknowledge().click()
  await t.waitFor(()=>assert.match(document.querySelector('.delivery-row').textContent,/未能通知扩展/))
  assert.equal(acknowledge(),undefined)
  assert.deepEqual((await readTasks(id))[0].juejin,{...juejin,excerptMismatch:false})
})

test('a non-boolean Yuque acknowledgement cannot hide an unconfirmed catalog operation',async t=>{
  const id='catalog-ack'
  const {show,saveTask}=await setup(t,id)
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const {savedDraft}=await import('../../studio/src/deliveryReceipts.ts')
  const article={id:'a',title:'模拟笔记',body:'正文',targets:['yuque'],destinations:{yuque:{id:'11',account:'account',label:'个人'}}}
  const yuque={state:'created',url:'https://www.yuque.com/go/doc/123/edit'}
  await saveTask({id,created:1,article,yuque})
  let response={cataloged:'false'}
  window.chrome={runtime:{sendMessage(_,m,reply){
    assert.equal(m.type,'addYuqueEntry')
    reply(response)
  }}}
  show('task')
  const add=()=>Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='加入目录')
  await t.waitFor(()=>assert.ok(add()))
  add().click()
  await t.waitFor(()=>assert.match(document.body.textContent,/语雀未确认目录位置/))
  assert.deepEqual((await readTasks(id))[0].yuque,yuque)
  assert.deepEqual(savedDraft({...yuque,...response},'yuque',id),yuque)
  response={cataloged:true}
  add().click()
  await t.waitFor(()=>assert.doesNotMatch(document.body.textContent,/加入目录|归档中|未确认目录位置|正在归档/))
  assert.deepEqual((await readTasks(id))[0].yuque,{...yuque,...response})
})

test('single-target X failures also probe the extension for blank article support',async t=>{
  const id='x-blank'
  const {show,saveTask}=await setup(t,id)
  window.chrome={runtime:{sendMessage(_,m,reply){
    if(m.type==='capabilities')return reply({platforms:['x'],xBlankDraft:true,deliveryJobs:true,quietDelivery:true})
    assert.fail(m.type)
  }}}
  t.after(()=>{delete window.chrome})
  await saveTask({id,created:1,article:{id:'a',title:'样稿',body:'<p>正文</p>',targets:['x']},x:{state:'error',message:'X 未进入长文编辑器'}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/指定空白稿/))
})

for(const conflict of ['返回的标题或正文与原稿不符','保存结果不一致'])
test('Aliyun opens an exact conflicting draft ID without suggesting another submission: '+conflict,async t=>{
  const id='ali-partial'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['aliyun']}
  const message='阿里云'+conflict+'（草稿编号 9007199254740993），请核对平台草稿箱'
  await saveTask({id,created:1,article,aliyun:{state:'error',message}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/保存待确认/))
  const link=document.querySelector('.delivery-actions a')
  assert.equal(link?.href,'https://developer.aliyun.com/article/new?edit=9007199254740993')
  assert.equal(link.target,'_blank')
  assert.equal(link.rel,'noreferrer')
  assert.doesNotMatch(document.body.textContent,/已确认无草稿|重试此平台|已建稿/)
})

test('ambiguous Aliyun replies cannot inject a draft URL or hide a manual check',async t=>{
  const id='ali-unconfirmed'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['aliyun']}
  const message='阿里云返回的标题或正文与原稿不符（草稿编号 123&next=evil），请核对平台草稿箱'
  await saveTask({id,created:1,article,aliyun:{state:'error',message}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/保存待确认/))
  assert.equal(document.querySelector('.delivery-actions a'),null)
  assert.match(document.body.textContent,/已确认无草稿/)
})

test('InfoQ all-missing picture repair is separate from read-only checks',async t=>{
  const id='infoq-no-images'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['infoq']}
  const calls=[]
  window.chrome={runtime:{sendMessage(_,m,reply){
    calls.push(m)
    if(m.type==='capabilities')return reply({platforms:['infoq'],infoqImageRepair:true,socialRepair:true,deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url:'https://xie.infoq.cn/draft/123'}})
    reply({accepted:true})
  }}}
  t.after(()=>{delete window.chrome})
  await saveTask({id,created:1,article,infoq:{state:'error',message:'重开草稿后图片数量不符（0/13），请核对草稿箱'}})
  show('task')
  const button=text=>[...document.querySelectorAll('.delivery-actions button')].find(b=>b.textContent===text)
  await t.waitFor(()=>assert.ok(button('补齐原稿配图')))
  assert.ok(button('核对分发结果'))
  assert.equal(button('已确认无草稿，再试一次'),undefined)
  assert.equal(calls.filter(m=>m.type==='deliveryStart').length,0)
  button('补齐原稿配图').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/打开草稿编辑页/))
  const writes=calls.filter(m=>m.type==='deliveryStart')
  assert.equal(writes.length,1)
  assert.equal(writes[0].imagesOnly,true)
  assert.equal(writes[0].repair,true)
  assert.equal(writes[0].verifyOnly,false)
})

test('an unconfirmed Baijiahao hint offers a canonical read-only editor link and no retry',async t=>{
  const id='candidate-link'
  const {show,saveTask}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'示例',body:'正文',targets:['baijiahao']},
    baijiahao:{state:'error',candidateId:'9876543210987654321',message:'百家号未确认保存。指定草稿未通过核对。尚未找到这篇草稿的标题栏'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'保存待确认'))
  const link=document.querySelector('.delivery-actions a')
  assert.equal(link.textContent,'打开并核对')
  assert.equal(link.href,'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=9876543210987654321')
  assert.equal(link.rel,'noreferrer')
  assert.equal(link.target,'_blank')
  assert.doesNotMatch(document.querySelector('.delivery-row').textContent,/再试一次|已建稿|重试此平台/)
})

test('a numbered Baijiahao format warning is actionable without offering a resend',async t=>{
  const id='bjh-code'
  const {show,saveTask}=await setup(t,id)
  const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=456'
  const verificationWarning='第 1、4 个代码块的换行或缩进与原稿不符'
  await saveTask({id,created:1,article:{id:'a',title:'测试',body:'正文',targets:['baijiahao']},
    baijiahao:{state:'created',url,verificationWarning}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'内容待核对'))
  assert.equal(document.querySelector('.delivery-error')?.textContent,verificationWarning)
  assert.equal(document.querySelector('.delivery-actions a').href,url)
  assert.doesNotMatch(document.querySelector('.delivery-row').textContent,/再试一次|重试此平台|已建稿/)
})

test('a resumed readback offers login followed by verification, while a first send can continue',async t=>{
  const id='interrupted-readback-login'
  const {show,saveTask}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'示例',body:'<p>正文</p>',targets:['juejin','csdn']},
    juejin:{state:'error',checkFirst:true,message:'请登录掘金'},
    csdn:{state:'error',notSubmitted:true,message:'请登录 CSDN'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  const [lookup,first]=document.querySelectorAll('.delivery-row')
  assert.equal(lookup.querySelector('.delivery-status').textContent,'需登录')
  assert.deepEqual(Array.from(lookup.querySelectorAll('.delivery-actions button'),b=>b.textContent),['登录后核对'])
  assert.match(first.querySelector('.delivery-actions').textContent,/登录后继续/)
  assert.doesNotMatch(first.textContent,/登录后核对/)
})

test('a recorded ID offers only the original draft check, including after login',async t=>{
  const id='recorded-id'
  const {show,saveTask}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'示例',body:'<p>正文</p>',targets:['primebot','weibo']},
    primebot:{state:'error',reason:'draftId',message:'请核对平台草稿箱'},
    weibo:{state:'error',reason:'draftId',message:'请登录微博'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  const [draft,login]=document.querySelectorAll('.delivery-row')
  assert.equal(draft.querySelector('.delivery-status').textContent,'内容待核对')
  assert.equal(login.querySelector('.delivery-status').textContent,'需登录')
  assert.match(login.querySelector('a').textContent,/登录微博/)
  assert.deepEqual(Array.from(document.querySelectorAll('.delivery-actions button'),b=>b.textContent),['核对原稿','登录后核对'])
})

test('old numbered login failures show the login action and never offer a new submission',async t=>{
  const id='legacy-toutiao'
  const {show,saveTask}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'示例',body:'正文',targets:['toutiao']},
    toutiao:{state:'error',message:'头条号未确认保存，请先核对平台草稿箱。草稿编号 LOCAL1234567890123。请登录头条号后继续分发'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'需登录'))
  assert.match(document.querySelector('.delivery-actions a').textContent,/登录头条号/)
  assert.equal(document.querySelector('.delivery-actions button').textContent,'登录后核对')
  assert.doesNotMatch(document.querySelector('.delivery-row').textContent,/草稿编号|再试一次/)
})

test('personal Feishu packs six headings, repeated embedded images, nested lists, code and tables',async t=>{
  await setup(t)
  const {feishuWord}=await import('../../studio/src/feishuWord.ts')
  const {unzipSync,strFromU8}=studio('fflate')
  const template=document.createElement('template')
  template.innerHTML=[1,2,3,4,5,6].map(n=>'<h'+n+'>路线'+n+'</h'+n+'>').join('')+
    '<p><b>公园</b><img src="asset"></p><ul><li>步行<ul><li>休息</li></ul></li></ul>'+
    '<table><tr><td>起点</td><td><img src="asset"></td></tr></table><pre>print(1)\nprint(2)</pre>'
  const media=[{source:'https://example.com/private.png',marker:'asset'}]
  const data=await feishuWord(template.content,media,async()=>({type:'png',data:new Uint8Array([137,80,78,71]),width:50,height:50}))
  const files=unzipSync(new Uint8Array(Buffer.from(data,'base64')))
  const xml=strFromU8(files['word/document.xml'])
  for(let n=1;n<=6;n++)assert.ok(xml.includes('Heading'+n))
  assert.equal(xml.split('<w:drawing>').length-1,2)
  assert.equal(Object.keys(files).filter(k=>k.endsWith('.png')).length,1)
  assert.match(xml,/公园.*步行.*休息.*<w:tbl>.*起点.*print\(1\).*print\(2\)/s)
  assert.doesNotMatch(strFromU8(files['word/_rels/document.xml.rels']),/example.com/)
  await assert.rejects(feishuWord(template.content,[]),/配图位置丢失/)
})

test('Feishu Word retains syntax, blank lines and nested list order from the real Markdown renderer',async t=>{
  await setup(t)
  const {feishuWord}=await import('../../studio/src/feishuWord.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const {unzipSync,strFromU8}=studio('fflate')
  const template=document.createElement('template')
  const source=['- 父条目','','  - 子条目','','  ```python','  if True:',"      print('路线')",'','  # 终点','  ```','','  最后一句'].join('\n')
  template.innerHTML=renderMarkdown(source,new Map())
  const data=await feishuWord(template.content,[])
  const xml=strFromU8(unzipSync(new Uint8Array(Buffer.from(data,'base64')))['word/document.xml'])
  const doc=new dom.window.DOMParser().parseFromString(xml,'application/xml')
  const texts=Array.from(doc.getElementsByTagName('w:p'),p=>p.textContent)
  assert.deepEqual(texts,['父条目','子条目',"if True:    print('路线')# 终点",'最后一句'])
  assert.equal(doc.getElementsByTagName('w:br').length,3)
  for(const color of ['724788','266454','637584','F5F7FA'])assert.ok(xml.includes(color),color)
})

test('Notion only confirms a verified location after returning from the extension, without passing a token to Studio',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const calls=[]
  let connected=false,submission
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    if(message.type==='connectNotion'){
      assert.deepEqual(message,{type:'connectNotion'})
      connected=true
      return reply({opened:true})
    }
    assert.equal(message.type,'documentFolders')
    assert.equal(message.platform,'notion')
    reply(connected?{account:'current',folders:[{id:'private',name:'个人 / 私人页面'}]}:{error:'请连接 Notion 后继续'})
  }}}
  const article={title:'校对',body:'模拟正文',targets:['notion']}
  root.render(createElement(DocumentDestinations,{article,confirm:value=>{submission=value},close(){}}))
  const confirm=()=>document.querySelector('.doc-locations .primary')
  await t.waitFor(()=>assert.ok(document.querySelector('.doc-place [role=alert]')))
  assert.ok(confirm().disabled)
  const button=document.querySelector('.doc-place button')
  assert.equal(button.textContent,'连接 Notion')
  button.click()
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.equal(confirm().disabled,false))
  assert.match(document.querySelector('.doc-place').textContent,/个人 \/ 私人页面/)
  confirm().click()
  assert.deepEqual(submission.destinations,{notion:{account:'current',id:'private',label:'个人 / 私人页面'}})
  assert.deepEqual(calls,['documentFolders','connectNotion','documentFolders'])
})

test('unready personal Feishu offers the drive and refreshes only on return, without submitting',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  t.mock.method(globalThis,'fetch',async()=>Response.json({},{status:503}))
  let reads=0
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.type,'documentFolders')
    assert.equal(message.personal,true)
    if(++reads===1)return reply({error:'飞书个人云盘未就绪，未识别到个人账号头像'})
    reply({account:'test',folders:[{id:'personal-drive',name:'个人云盘'}]})
  }}}
  const article={title:'校对',body:'模拟正文',targets:['feishu']}
  root.render(createElement(DocumentDestinations,{article,confirm:()=>assert.fail('unexpected send'),close(){}}))
  await t.waitFor(()=>assert.ok(document.querySelector('[role=alert] a')))
  const link=document.querySelector('[role=alert] a')
  assert.equal(link.href,'https://my.feishu.cn/drive/home/')
  link.addEventListener('click',event=>event.preventDefault())
  link.click()
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.ok(document.querySelector('.doc-row button')))
  window.dispatchEvent(new window.Event('focus'))
  assert.equal(reads,2)
  assert.equal(document.querySelector('.doc-locations .primary').disabled,true)
})

test('a disconnected Feishu account does not block sending only to the selected Yuque book',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  t.mock.method(globalThis,'fetch',async()=>Response.json({error:'请登录飞书'},{status:401}))
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.type,'documentFolders')
    assert.equal(message.platform,'yuque')
    reply({account:'sample',folders:[{id:'11',name:'私密笔记'}]})
  }}}
  const article={title:'校对',body:'模拟正文',targets:['feishu','yuque']}
  let submission
  root.render(createElement(DocumentDestinations,{article,confirm:value=>{submission=value},close(){}}))
  await t.waitFor(()=>assert.ok(document.querySelector('.doc-row button')))
  assert.equal(document.querySelector('.doc-locations .primary').disabled,true)
  assert.match(document.querySelector('a').href,/feishu\/start$/)
  document.querySelector('.doc-row button').click()
  await t.waitFor(()=>assert.match(document.querySelector('.doc-locations .text-action')?.textContent??'',/仅分发到语雀/))
  document.querySelector('.doc-locations .text-action').click()
  assert.deepEqual(submission.targets,['yuque'])
  assert.deepEqual(submission.destinations,{yuque:{account:'sample',id:'11',label:'私密笔记'}})
  assert.equal(article.destinations,undefined)
})

test('repair matches escaped image URLs to rendered failures without a second probe',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {Resources}=await import('../../studio/src/Resources.tsx')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const {inspectBody,pictureResults}=await import('../../studio/src/preflight.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const source='![通过](https://pic.test/ok.png)\n![失效](https://pic.test/中文.png?x=1&amp;y=2)\n![内嵌](linkgo-image/123)'
  const images=new Map([['linkgo-image/123','data:image/png;base64,AAAA']])
  const {pictures}=inspectBody(renderMarkdown(source,images))
  assert.equal(pictures.length,3)
  const repair={checks:pictureResults(pictures,pictures.slice(1)),resume:()=>assert.fail('unexpected submission')}
  root.render(createElement(Resources,{source,images,repair}))
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.resource-problem').length,2))
  assert.deepEqual([...document.querySelectorAll('.resource-row input')].map(i=>i.value),['失效','内嵌'])
  assert.ok(!document.querySelector('.resume-send'))
})

test('local autosave flushes a pending retry on pagehide and ignores stale completions',async t=>{
  await setup(t,'autosave')
  const {startAutosave}=await import('../../studio/src/autosave.ts')
  const errors=[],saved=[]
  let attempts=0,complete
  const cancel=startAutosave(async()=>{
    if(++attempts===1)throw new DOMException('temporary','AbortError')
    return new Promise(resolve=>{complete=resolve})
  },value=>saved.push(value),message=>errors.push(message),[60000])
  t.after(cancel)
  await t.waitFor(()=>assert.equal(errors.length,1))
  assert.match(errors[0],/自动重试/)
  window.dispatchEvent(new window.Event('pagehide'))
  window.dispatchEvent(new window.Event('pagehide'))
  assert.equal(attempts,2)
  cancel()
  complete('old')
  const finish=startAutosave(async()=>'latest',value=>saved.push(value),assert.fail)
  t.after(finish)
  await t.waitFor(()=>assert.deepEqual(saved,['latest']))
})

test('autosave retries transient failures within a bound and never loops on a full disk',async t=>{
  await setup(t,'autosave-backoff')
  const {startAutosave}=await import('../../studio/src/autosave.ts')
  for(const [name,success,expected] of [['UnknownError',true,3],['AbortError',false,3],['QuotaExceededError',false,1]]){
    const notices=[],saved=[]
    let attempts=0
    const cancel=startAutosave(async()=>{
      if(++attempts===3&&success)return 'ok'
      throw new DOMException('write failure',name)
    },value=>saved.push(value),message=>notices.push(message),[0,0])
    t.after(cancel)
    await t.waitFor(()=>assert.equal(notices.length+saved.length,expected))
    assert.equal(attempts,expected)
    if(success)assert.deepEqual(saved,['ok'])
    else assert.match(notices.at(-1),name==='QuotaExceededError'?/空间不足/:/保存失败/)
    window.dispatchEvent(new window.Event('pagehide'))
    assert.equal(attempts,expected)
    cancel()
  }
})

test('inspection is read-only and lets users recheck a custom title and actual outgoing introduction before sending',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const draft={id:'review',title:'标题'.repeat(20),body:'<p>真实正文</p>',targets:['douyin','juejin','baijiahao'],
    excerpt:'摘'.repeat(99)+'🌱后续',variants:{douyin:{excerpt:'自定义'}}}
  let state
  function View(){state=useDistribution(draft);return state.dialog}
  root.render(createElement(View))
  await t.waitFor(()=>assert.ok(state))
  await state.inspect(draft)
  const field=name=>document.querySelector('[aria-label="'+name+'"]')
  const change=(el,value)=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
    el.dispatchEvent(new window.Event('input',{bubbles:true}))
  }
  await t.waitFor(()=>assert.ok(field('抖音本次标题')))
  assert.equal(document.querySelector('.review-preview').textContent,'将发送的简介'+'摘'.repeat(99))
  assert.equal(field('抖音本次简介').value,'自定义')
  assert.equal(field('百家号本次简介'),null)
  const accounts=[]
  window.chrome={runtime:{sendMessage(id,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:['douyin','juejin','baijiahao','csdn']})
    accounts.push(msg)
    reply({status:'in'})
  }}}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  field('本次分发到百家号').click()
  await t.waitFor(()=>assert.equal(field('本次分发到百家号').checked,false))
  document.querySelector('.review-note button').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.account-row').length,2))
  await t.waitFor(()=>assert.equal(accounts.length,2))
  assert.ok(accounts.every(msg=>msg.type==='accountStatus'))
  assert.deepEqual(accounts.map(msg=>msg.platform).sort(),['douyin','juejin'])
  field('关闭账号状态').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.account-row').length,0))
  assert.match(document.body.textContent,/已选 1 \/ 3/)
  change(field('抖音本次标题'),'本次使用的短标题')
  change(field('掘金本次简介'),'专门为掘金准备的摘要')
  await t.waitFor(()=>assert.equal(document.querySelector('.review .primary').textContent,'重新检查'))
  document.querySelector('.review .primary').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/已选 2 \/ 3/))
  assert.equal(field('本次分发到百家号').checked,false)
  field('本次分发到百家号').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/已选 3 \/ 3/))
  assert.equal(field('抖音本次标题').value,'本次使用的短标题')
  assert.equal(field('掘金本次简介').value,'专门为掘金准备的摘要')
  assert.equal(field('抖音本次简介').value,'自定义')
  assert.equal(document.querySelector('.review-preview'),null)
  field('恢复掘金原设置').click()
  await t.waitFor(()=>assert.equal(field('掘金本次简介').value,draft.excerpt))
  assert.equal(field('抖音本次标题').value,'本次使用的短标题')
  assert.equal(document.querySelector('.review .primary').textContent,'重新检查')
  assert.equal(draft.title,'标题'.repeat(20))
  assert.deepEqual(draft.variants,{douyin:{excerpt:'自定义'}})
  assert.deepEqual(await readTasks(),[])
  field('关闭').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  await state.inspect({...draft,title:'短标题',excerpt:'自定义'})
  await t.waitFor(()=>assert.ok(document.querySelector('dialog')))
  assert.deepEqual(await readTasks(),[])
})

test('preflight keeps each platform to a single summary and discloses only the relevant warnings on demand',async t=>{
  serveOriginals(t)
  const {root}=await setup(t,'preflight-compact')
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {inspectBody}=await import('../../studio/src/preflight.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const previous=globalThis.Image
  globalThis.Image=class{
    naturalWidth=640
    naturalHeight=360
    set src(value){queueMicrotask(()=>this.onload?.())}
  }
  t.after(()=>{globalThis.Image=previous})
  const draft={id:'filters',title:'我的分发示例文章',excerpt:'定'.repeat(112),
    body:'<p>第一段</p><img src="https://example.org/pic.png?secret=PRIVATE"><p>最后一段</p>',
    targets:['csdn','juejin','reddit','volcengine'],variants:{volcengine:{title:'超'.repeat(51)}}}
  const original=structuredClone(draft)
  let state,skipped=[]
  const preview={info:inspectBody(draft.body),reportFailure:()=>assert.fail('image was already displayed')}
  function View(){
    state=useDistribution(draft,preview,false,{onSkip:ids=>{skipped=ids}})
    return state.dialog
  }
  root.render(createElement(View))
  await t.waitFor(()=>assert.ok(state))
  await state.inspect(draft)
  const find=selector=>document.querySelector(selector)
  const all=selector=>[...document.querySelectorAll(selector)]
  const row=id=>find('.review-row[data-platform="'+id+'"]')
  const header=()=>find('.review-note span')?.textContent
  const summary=id=>row(id).querySelector('summary')
  await t.waitFor(()=>assert.equal(header(),'已选 3 / 4'))
  assert.equal(state.error,'')
  assert.deepEqual(all('.review-row').map(el=>el.dataset.platform),['volcengine','reddit','juejin','csdn'])
  assert.equal(all('.review-row[hidden],.review-target[open],.review-filters,.review-note small,.review-target dl').length,0)
  assert.deepEqual(all('.review-target summary small').map(el=>el.textContent),['需处理','需补图','有调整','格式通过'])
  assert.ok(all('.review-target summary').every(el=>el.children.length===3&&!el.querySelector('.review-message')))
  assert.doesNotMatch(find('.review').textContent,/PRIVATE|https:|linkgoasset|非空白字符/)
  assert.ok(!row('volcengine').querySelector(':scope>input'))
  assert.ok(!row('csdn').querySelector('.review-message'))
  assert.match(row('volcengine').querySelector('.review-message').textContent,/当前 51 个字符/)
  assert.match(row('juejin').querySelector('.review-message').textContent,/简介将保留前 100 个字/)
  assert.equal(row('juejin').querySelectorAll('.review-message').length,1)
  summary('reddit').click()
  assert.equal(all('.review-target[open]').length,1)
  assert.match(find('.review-target[open]').textContent,/待补配图 1/)
  assert.doesNotMatch(summary('reddit').textContent,/待补配图|链接|个人资料/)
  summary('reddit').click()
  row('reddit').querySelector('input').click()
  await t.waitFor(()=>assert.equal(header(),'已选 2 / 4'))
  assert.match(find('.review .primary').textContent,/仅分发到其余 2 个平台/)
  assert.deepEqual(skipped,['reddit'])
  summary('juejin').click()
  const intro=row('juejin').querySelector('textarea')
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(intro),'value').set.call(intro,'短简介')
  intro.dispatchEvent(new window.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(find('.review .primary').textContent,'重新检查'))
  assert.ok(!row('juejin').querySelector('.review-message'))
  assert.match(summary('juejin').textContent,/待检查/)
  assert.match(row('reddit').textContent,/待补配图 1/)
  find('.review .primary').click()
  await t.waitFor(()=>assert.equal(header(),'已选 2 / 4'))
  assert.equal(row('juejin').querySelector('textarea').value,'短简介')
  assert.equal(all('.review-target[open]').length,0)
  assert.equal(all('.review-target summary small').filter(el=>el.textContent==='格式通过').length,2)
  assert.equal(row('reddit').querySelector('input').checked,false)
  row('csdn').querySelector('input').click()
  row('juejin').querySelector('input').click()
  await t.waitFor(()=>assert.equal(header(),'请勾选平台'))
  assert.ok(!find('.review .primary'))
  assert.deepEqual(draft,original)
  assert.deepEqual(await readTasks(),[])
})

test('one click catches an unrenderable formula before reserving any task and keeps Markdown viable',async t=>{
  const {root}=await setup(t,'preflight-math-error')
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const draft={id:'math-error',title:'检查数学公式的转换',body:'<p>$x$ 和 $\\frac{$</p>',targets:['csdn','wechat']}
  let state
  function View(){state=useDistribution(draft);return state.dialog}
  root.render(createElement(View))
  await t.waitFor(()=>assert.ok(state))
  await state.start(draft)
  await t.waitFor(()=>assert.match(document.querySelector('.review')?.textContent||'',/第 2 处公式转换失败/))
  assert.equal(document.querySelector('.review .primary').textContent,'仅分发到 CSDN')
  assert.match(document.querySelector('[data-platform=csdn] summary').textContent,/格式通过/)
  assert.doesNotMatch(document.querySelector('[data-platform=wechat] summary').textContent,/第 2 处公式/)
  document.querySelector('[data-platform=wechat] summary').click()
  assert.match(document.querySelector('.review-target[open] .review-message').textContent,/第 2 处公式转换失败/)
  assert.deepEqual(await readTasks(),[])
  document.querySelector('[aria-label="关闭"]').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  assert.equal(location.hash.includes('task/'),false)
})

test('personal Feishu rechecks its filename and formulas once the destination is known, without a location loop',async t=>{
  const {root}=await setup(t,'feishu-review')
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'/_linkgo/feishu/session')
    return Response.json({},{status:503})
  })
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    assert.equal(message.type,'documentFolders')
    reply({account:'test-personal',folders:[{id:'personal-drive',name:'我的文件夹'}]})
  }}}
  const draft={id:'feishu-review',title:'封面 / 正文',body:'<p>简单的符号 $x$ 应当留在这一行。</p>',targets:['feishu']}
  let state,reservations=0
  // Stop at the last read-only guard, before any reservation or writer runs.
  const options={checkSource:async()=>{reservations++;return false}}
  function View(){state=useDistribution(draft,undefined,false,options);return state.dialog}
  root.render(createElement(View))
  await t.waitFor(()=>assert.ok(state))
  const find=s=>document.querySelector(s)
  const primary=()=>find('.review .primary')
  await state.start(draft)
  await t.waitFor(()=>assert.ok(find('.doc-row button')))
  find('.doc-row button').click()
  await t.waitFor(()=>assert.ok(find('.doc-locations .primary:enabled')))
  find('.doc-locations .primary').click()
  await t.waitFor(()=>assert.match(find('.review')?.textContent||'',/文件名/))
  assert.ok(!primary())
  const field=find('.review-fields input')
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,'封面与正文')
  field.dispatchEvent(new window.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(primary()?.textContent,'重新检查'))
  primary().click()
  await t.waitFor(()=>assert.match(find('.review-target summary')?.textContent||'',/有调整/))
  find('.review-target summary').click()
  assert.match(find('.review-target[open] .review-message').textContent,/行内文字/)
  assert.equal(primary().textContent,'确认转换并分发')
  assert.equal(reservations,0)
  primary().click()
  await t.waitFor(()=>assert.equal(reservations,1))
  assert.deepEqual(calls,['documentFolders'])
  assert.deepEqual(await readTasks(),[])
  assert.equal(draft.title,'封面 / 正文')
  assert.ok(!find('.doc-locations'))
})

test('only explicit confirmation sends the reviewed introduction once and the next identical confirmation finds that receipt',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const issued=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='capabilities')return reply({platforms:['juejin','csdn'],deliveryJobs:true,quietDelivery:true,articleExcerpt:true,loginChecks:[]})
    if(message.type==='checkLogin')return reply({loginRequired:false})
    if(message.type==='deliveryStatus')return reply({attempt:message.attempt,result:{state:'created',url:'https://juejin.cn/editor/drafts/4321'}})
    issued.push(message)
    reply({accepted:true})
  }}}
  const draft={id:'mixed-review',title:'稿件标题',body:'<p>正文开头不会代替简介</p>',targets:['juejin','csdn'],excerpt:'通用简介'}
  let state
  function View(){state=useDistribution(draft);return state.dialog}
  root.render(createElement(View))
  await t.waitFor(()=>assert.ok(state))
  await state.inspect(draft)
  const field=name=>document.querySelector('[aria-label="'+name+'"]')
  await t.waitFor(()=>assert.ok(field('掘金本次简介')))
  field('本次分发到CSDN').click()
  const value='独立摘要'.repeat(26)
  const el=field('掘金本次简介')
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
  el.dispatchEvent(new window.Event('input',{bubbles:true}))
  const primary=()=>document.querySelector('.review .primary')
  await t.waitFor(()=>assert.equal(primary().textContent,'重新检查'))
  primary().click()
  await t.waitFor(()=>assert.equal(primary()?.textContent,'仅分发到 掘金'))
  assert.equal(issued.length,0)
  primary().click()
  await t.waitFor(async()=>assert.ok(['error','created'].includes((await readTasks())[0]?.juejin?.state)),{timeout:5000})
  const [task]=await readTasks()
  assert.equal(task.juejin.state,'created',JSON.stringify([task.juejin,issued.map(m=>m.type)]))
  assert.deepEqual(task.article.targets,['juejin'])
  assert.equal(task.article.variants.juejin.excerpt,value)
  assert.equal(draft.variants,undefined)
  assert.deepEqual(issued.map(m=>[m.type,m.platform,m.excerpt]),[['deliveryStart','juejin','独立摘要'.repeat(25)]])
  assert.doesNotMatch(issued[0].html,/独立摘要|通用简介/)
  await state.inspect(task.article)
  await t.waitFor(()=>assert.equal(primary()?.textContent,'确认转换并分发'))
  primary().click()
  await t.waitFor(()=>assert.ok(document.querySelector('#duplicate-heading')))
  assert.equal((await readTasks()).length,1)
  assert.equal(issued.length,1)
})

test('slow preflight shows unique picture progress, cancels queued loads and never dispatches',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const pending=[]
  let cancelled=0
  serveOriginals(t,(_,signal)=>new Promise((resolve,reject)=>{
    const cancel=()=>{cancelled++;reject(signal.reason)}
    signal.addEventListener('abort',cancel,{once:true})
    pending.push(()=>{signal.removeEventListener('abort',cancel);resolve(200)})
  }))
  t.after(()=>{delete proto.showModal})
  const body='<p>图文</p>'+[1,2,3,4,5,5,6,7,8].map(n=>'<img src="https://example.org/'+n+'.jpg">').join('')
  const draft={id:'slow',title:'慢速图片',targets:['juejin'],body}
  let state
  function Probe(){state=useDistribution(draft);return state.dialog??null}
  root.render(createElement(Probe))
  await t.waitFor(()=>assert.ok(state))
  const run=state.start(draft)
  await t.waitFor(()=>assert.equal(document.querySelector('.picture-scan progress')?.max,8))
  assert.equal(pending.length,4)
  pending[2]()
  await t.waitFor(()=>assert.equal(document.querySelector('.picture-scan progress').value,1))
  document.querySelector('.picture-scan button').click()
  await run
  await t.waitFor(()=>assert.ok(!state.busy&&!state.error&&!document.querySelector('dialog')))
  assert.equal(cancelled,4)
  assert.equal(pending.length,5)
  assert.deepEqual(await readTasks(),[])
  await state.inspect({...draft,body:'<p>图文</p>'})
  await t.waitFor(()=>assert.ok(document.querySelector('dialog.review')))
  assert.deepEqual(await readTasks(),[])
})

for(const blocked of [false,true])test('narrowed review keeps '+(blocked?'a previously blocked':'an unchecked')+' target out of a later image recheck',async t=>{
  let short=false,missing=blocked
  serveOriginals(t,url=>missing&&url.endsWith('cover.png')?404:200)
  const {root}=await setup(t,'narrowed-review')
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const previous=globalThis.Image
  globalThis.Image=class{
    set src(value){
      this.naturalWidth=this.naturalHeight=short?80:300
      queueMicrotask(()=>this.onload?.())
    }
    removeAttribute(){}
  }
  t.after(()=>{globalThis.Image=previous;delete proto.showModal})
  const draft={id:'draft',title:'多平台复查',targets:['csdn','baijiahao','douyin'],
    variants:{csdn:{cover:'https://example.org/cover.png'}},body:'<p>正文<img src="https://example.org/body.png"></p>'}
  let state,skip=[]
  function Review(){
    state=useDistribution(draft,undefined,false,{onSkip:ids=>{skip=ids}})
    return state.dialog??null
  }
  const selection=name=>document.querySelector('[aria-label="本次分发到'+name+'"]')
  const primary=()=>document.querySelector('.review .primary')
  root.render(createElement(Review))
  await t.waitFor(()=>assert.ok(state))
  await state.inspect(draft)
  await t.waitFor(()=>assert.ok(selection('百家号')))
  if(!blocked)selection('CSDN').click()
  await t.waitFor(()=>assert.match(primary()?.textContent??'',/仅分发到其余 2 个平台/))
  short=true
  missing=false
  primary().click()
  await t.waitFor(()=>assert.match(document.body.textContent,/短边不足 110/))
  assert.deepEqual(skip,['csdn'])
  assert.equal(!!selection('CSDN'),false)
  selection('百家号').click()
  await t.waitFor(()=>assert.match(primary()?.textContent??'',/仅分发到 抖音/))
  assert.deepEqual(skip,['csdn','baijiahao'])
  document.querySelector('.review [aria-label="关闭"]').click()
  await t.waitFor(()=>assert.ok(!primary()))
  await state.inspect(draft,skip)
  await t.waitFor(()=>assert.ok(selection('CSDN')))
  assert.equal(selection('CSDN').checked,false)
  assert.equal(selection('百家号').checked,false)
  assert.equal(selection('抖音').checked,true)
  assert.deepEqual(await readTasks(),[])
})

for(const variant of [false,true])test('review repairs a missing '+(variant?'platform':'shared')+' cover in place and keeps one-off selections',async t=>{
  const {root}=await setup(t,'review-cover-repair')
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const original=new File(['front'],'cover.png',{type:'image/png'})
  const path=await imagePath(original)
  const draft={id:'source',title:'原稿',targets:['csdn','baijiahao'],body:'<p>正文</p>',excerpt:'原简介',
    ...(variant?{variants:{csdn:{cover:location.origin+path+'#xywh=1,1,2,2'}}}:{cover:path})}
  const before=structuredClone(draft)
  const previous=globalThis.Image
  globalThis.Image=class{naturalWidth=20;set src(value){queueMicrotask(()=>this.onload?.())}}
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  let cached,finish,state
  const writes=[]
  globalThis.caches={open:async()=>({
    match:async key=>{assert.equal(key,path);return cached?.clone()},
    put:async(key,response)=>{writes.push(key);await new Promise(resolve=>{finish=resolve});cached=response}
  })}
  t.after(()=>{delete proto.showModal;globalThis.Image=previous;delete navigator.serviceWorker;delete globalThis.caches})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  function Review(){
    state=useDistribution(draft)
    return state.dialog??null
  }
  root.render(createElement(Review))
  await t.waitFor(()=>assert.ok(state))
  await state.start(draft)
  await t.waitFor(()=>assert.match(document.body.textContent,/封面图片无法读取/))
  assert.match(document.body.textContent,/仅分发到 百家号/)
  assert.match(document.body.textContent,/补回原图（1 张）/)
  const skip=()=>document.querySelector('[aria-label="本次分发到百家号"]')
  const intro=()=>document.querySelector('[aria-label="CSDN本次简介"]')
  skip().click()
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(intro(),'单次简介')
  intro().dispatchEvent(new window.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.match(document.body.textContent,/本次设置已更改/))
  const input=document.querySelector('.review .repair-actions input[type=file]')
  assert.match(input.accept,/\.zip/)
  Object.defineProperty(input,'files',{value:[original]})
  input.dispatchEvent(new window.Event('change',{bubbles:true}))
  await t.waitFor(()=>assert.ok(finish))
  assert.equal(document.querySelector('.review .primary')?.disabled,true)
  finish()
  await t.waitFor(()=>assert.match(document.body.textContent,/仅分发到 CSDN/))
  assert.doesNotMatch(document.body.textContent,/补回原图|封面图片无法读取/)
  assert.equal(intro().value,'单次简介')
  assert.equal(skip().checked,false)
  assert.deepEqual(writes,[path])
  assert.deepEqual(await readTasks(),[])
  assert.deepEqual(draft,before)
  assert.equal(location.hash,'')
})

test('preflight routes only body failures to repair, excluding standalone covers',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  serveOriginals(t,url=>url.endsWith('ok.png')?200:404)
  t.after(()=>{delete proto.showModal})
  const original={id:'a',title:'示例',targets:['csdn'],body:'<p>正文</p>'}
  let state,checks
  function Probe(){
    state=useDistribution(original,undefined,false,{onRepair:results=>{checks=results}})
    return state.dialog??null
  }
  const repair=()=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent==='处理正文图片')
  root.render(createElement(Probe))
  await t.waitFor(()=>assert.ok(state))
  await state.start({...original,body:'<p>〔Notion 图片未导入：示例〕</p>'})
  await t.waitFor(()=>assert.ok(repair()))
  repair().click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  assert.equal(checks.size,0)
  const good='https://pic.test/ok.png',bad='https://pic.test/bad.png',cover='https://pic.test/cover.png'
  await state.start({...original,body:'<p>正文<img src="'+good+'"><img src="'+bad+'"></p>',cover})
  await t.waitFor(()=>assert.ok(repair()))
  repair().click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  assert.deepEqual([...checks],[[good,true],[bad,false]])
  await state.start({...original,cover})
  await t.waitFor(()=>assert.match(document.body.textContent,/封面图片无法读取/))
  assert.match(document.querySelector('.review-note').textContent,/请先处理下方问题/)
  assert.ok(!repair())
  document.querySelector('.review-cover input').click()
  await t.waitFor(()=>assert.equal(document.querySelector('.review .primary').textContent,'重新检查'))
  document.querySelector('.review .primary').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/已选 1 \/ 1/))
  assert.doesNotMatch(document.body.textContent,/封面图片无法读取/)
})

test('content and target checks expose missing imports before allowing delivery',async t=>{
  const {show}=await setup(t,'repair-content')
  const article={id:'repair-content',title:'样稿',targets:['csdn'],body:'<p>〔图片未导入：配图〕</p><pre>〔图片未导入：代码〕</pre>'}
  let received
  const props={drafts:[article],cover:{busy:false,setBusy(){}},repairPictures:(draft,checks)=>{received={draft,checks}}}
  show('content',props)
  await t.waitFor(()=>assert.match(document.body.textContent,/有 1 处图片未导入/))
  assert.doesNotMatch(document.body.textContent,/图片检查通过/)
  assert.ok(!document.querySelector('a[href^="#targets/"]'))
  document.querySelector('.image-report button').click()
  assert.equal(received.draft,article)
  assert.equal(received.checks.size,0)
  show('targets',props)
  await t.waitFor(()=>assert.ok(document.querySelector('.workflow footer button')?.disabled))
  assert.equal(document.querySelector('.image-report button').textContent,'处理正文图片')
})

for(const change of ['edit','delete','review','unchanged','storage error','navigation','edit during hashing','delete during hashing'])test('import checks the saved revision before dispatch after '+change,async t=>{
  const key=crypto.randomUUID()
  const obsidian=change==='review'||change==='unchanged'||change==='delete during hashing'
  const ticket=obsidian?'obsidian-'+key:key
  const {root}=await setup(t,ticket)
  const {createElement}=studio('react')
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const open=async()=>{
    const tab=await openWorkspace(()=>({drafts:[],active:''}),body=>body)
    t.after(()=>tab.close())
    return tab
  }
  const url='#import/'+ticket
  window.history.replaceState(null,'',url)
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete window.HTMLDialogElement.prototype.showModal;window.history.replaceState(null,'','/')})
  const calls=[]
  let ack
  const targets=['csdn','juejin']
  window.chrome={runtime:{sendMessage(id,m,reply){
    calls.push(m.type)
    if(m.type==='readArticle')return reply({article:{title:'本地模拟',html:'<p>原始正文</p>',targets,count:0,
      source:{platform:'notion',url:'https://www.notion.so/'+'a'.repeat(32)}}})
    if(m.type==='articleImported'){ack=reply;return}
    reply({error:'仅本地检查'})
  }}}
  const form=new FormData()
  form.set('note',new File(['## 小节\n\n笔记正文'],'note.md'))
  form.set('meta',JSON.stringify({note:'模拟笔记.md',noteId:crypto.randomUUID(),images:[],targets,excerpt:'原始简介'}))
  const read=t.mock.fn(()=>new Response(form))
  const updates=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const action=options.headers['X-LinkGo-Obsidian']
    if(url==='/_linkgo/obsidian'&&action==='take')return read()
    updates.push({url,action,body:JSON.parse(options.body)})
    return new Response(null,{status:204})
  })
  const tab=await open()
  root.render(createElement(ImportArticle,{ticket,workspace:tab,onSaved(){},onEditTargets(){}}))
  const button=()=>document.querySelector('.review .primary')
  await t.waitFor(()=>assert.ok(obsidian?button():ack))
  const other=await open()
  const [note]=other.drafts
  if(change.endsWith('during hashing')){
    const digest=crypto.subtle.digest.bind(crypto.subtle)
    t.mock.method(crypto.subtle,'digest',async(...args)=>{
      if(change==='delete during hashing')await other.commit([],'',note.id)
      else await other.commit([{...note,excerpt:'另一窗口后来修改的简介'}],note.id)
      return digest(...args)
    },{times:1})
  }
  if(change==='delete')await other.commit([],'',note.id)
  else if(change==='edit'||change==='review')await other.commit([{...note,excerpt:'另一窗口后来修改的简介'}],note.id)
  else if(change==='storage error')tab.close()
  else if(change==='navigation')location.hash='library'
  if(obsidian){
    document.querySelector('[aria-label="本次分发到掘金"]').click()
    await t.waitFor(()=>assert.match(button().textContent,/仅分发到 CSDN/))
    button().click()
  }else ack({ok:true})
  const alert=()=>document.querySelector('[role="alert"]')
  if(change==='navigation'){
    // Hold the old component mounted until React processes the route.
    await t.waitFor(()=>assert.match(document.body.textContent,/已离开导入页/))
    assert.equal(location.hash,'#library')
    assert.deepEqual(await readTasks(),[])
    return
  }
  await t.waitFor(()=>assert.ok(alert()||location.hash.startsWith('#task/')))
  assert.equal(read.mock.callCount(),obsidian?1:0)
  if(change==='unchanged'){
    const tasks=await readTasks()
    assert.equal(tasks.length,1)
    assert.deepEqual(tasks[0].article.targets,['csdn'])
    for(const update of updates){
      assert.equal(update.url,'/_linkgo/obsidian')
      assert.equal(update.action,'progress')
      assert.deepEqual(update.body.rows.map(row=>row.id),['csdn'])
      assert.equal(update.body.id,tasks[0].id)
    }
    return
  }
  assert.deepEqual(updates,[])
  assert.equal(location.hash,url)
  assert.match(alert().textContent,change==='storage error'?/无法核对本机稿件/:/已修改或删除/)
  assert.match(alert().textContent,/未分发/)
  assert.ok(!document.querySelector('.review'))
  assert.deepEqual(calls,obsidian?[]:['readArticle','articleImported'])
  assert.deepEqual(await readTasks(),[])
  const fresh=await open()
  assert.deepEqual(fresh.drafts.map(d=>d.excerpt),change.startsWith('delete')?[]:[change==='storage error'?note.excerpt:'另一窗口后来修改的简介'])
})

for(const ack of ['lost','malformed','success'])test('Notion import protects a reused draft on reload with a '+ack+' acknowledgement',async t=>{
  const ticket=crypto.randomUUID()
  const {root}=await setup(t,ticket)
  const {createElement}=studio('react')
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {prepareImport}=await import('../../studio/src/sourceArticle.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const url='#import/'+ticket
  window.history.replaceState(null,'',url)
  t.after(()=>{delete window.HTMLDialogElement.prototype.showModal;window.history.replaceState(null,'','/')})
  const article={source:{platform:'notion',url:'https://www.notion.so/'+'b'.repeat(32)},
    title:'本地模拟标题',excerpt:'本次简介内容',html:'<p>独立测试内容</p>',targets:['csdn','juejin'],count:0}
  const prior=await prepareImport(article,'source-existing',new Map(),()=>{},new AbortController().signal)
  const open=async()=>{
    const tab=await openWorkspace(()=>({drafts:[{...prior,targets:['wechat'],variants:{csdn:{title:'旧标题'}}}],active:prior.id}),body=>body)
    t.after(()=>tab.close())
    return tab
  }
  const calls=[]
  window.chrome={runtime:{sendMessage(id,m,reply){
    calls.push(m.type)
    if(m.type==='readArticle')return reply(calls.length===1?{article}:{error:'凭据已失效'})
    if(m.type==='articleImported')return reply(ack==='lost'?undefined:{ok:ack==='success'})
    reply({error:'隔离测试不连接平台'})
  }}}
  let saved
  const render=(workspace,key)=>root.render(createElement(ImportArticle,{ticket,key,workspace,onSaved:d=>{saved=d},onEditTargets:()=>{}}))
  render(await open(),1)
  const review=()=>document.querySelector('.review')
  await t.waitFor(()=>assert.ok(review()||document.querySelector('[role="alert"]')||location.hash.startsWith('#task/')))
  assert.equal(saved?.id,prior.id)
  if(ack==='success'){
    await t.waitFor(()=>assert.ok(location.hash.startsWith('#task/')))
    window.history.back()
    await t.waitFor(()=>assert.equal(location.hash,url))
  }else{
    assert.ok(review())
    assert.deepEqual(await readTasks(),[])
    assert.deepEqual(calls,['readArticle','articleImported'])
  }
  root.render(null)
  await t.waitFor(()=>assert.ok(!document.getElementById('app').firstChild))
  const restored=await open()
  render(restored,2)
  const previousTask=()=>document.querySelector('a[href^="#task/"]')
  await t.waitFor(()=>assert.ok(review()||previousTask()||document.querySelector('[role="alert"]')))
  assert.equal(calls.filter(m=>m==='readArticle').length,1)
  assert.equal(calls.filter(m=>m==='articleImported').length,1)
  if(ack==='success'){
    assert.ok(!review())
    assert.equal(previousTask()?.hash,'#task/'+(await readTasks())[0].id)
    assert.match(previousTask().textContent,/任务详情/)
  }else{
    assert.ok(review())
    assert.equal(document.querySelector('[aria-label="CSDN本次标题"]').value,article.title)
    assert.equal(document.querySelector('[aria-label="掘金本次简介"]').value,article.excerpt)
  }
  assert.doesNotMatch(JSON.stringify(window.history.state),/本地模拟标题|本次简介内容|独立测试内容|notion\.so|旧标题/)
  assert.deepEqual(restored.drafts.map(d=>d.targets),[['wechat']])
  assert.equal((await readTasks()).length,ack==='success'?1:0)
})

test('Notion keeps skipped targets when resuming a closed review and returning to the editor',async t=>{
  const ticket=crypto.randomUUID()
  const {root}=await setup(t,ticket)
  const {createElement}=studio('react')
  const {ImportArticle}=await import('../../studio/src/ImportArticle.tsx')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const workspace=await openWorkspace(()=>({drafts:[],active:''}),body=>body)
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  window.history.replaceState(null,'','#import/'+ticket)
  t.after(()=>{workspace.close();delete window.HTMLDialogElement.prototype.showModal;window.history.replaceState(null,'','/')})
  const article={source:{platform:'notion',url:'https://www.notion.so/'+'c'.repeat(32)},
    title:'模拟复查选项',excerpt:'独立简介'.repeat(42),html:'<p>模拟正文</p>',targets:['csdn','juejin'],count:0}
  const calls=[]
  window.chrome={runtime:{sendMessage(id,m,reply){
    calls.push(m.type)
    if(m.type==='readArticle')return reply({article})
    if(m.type==='articleImported')return reply({ok:true})
    reply({error:'隔离测试'})
  }}}
  let returned
  root.render(createElement(ImportArticle,{ticket,workspace,onSaved:()=>{},onEditTargets:(id,targets)=>{returned={id,targets}}}))
  const csdn=()=>document.querySelector('[aria-label="本次分发到CSDN"]')
  await t.waitFor(()=>assert.ok(csdn()?.checked))
  csdn().click()
  await t.waitFor(()=>assert.deepEqual(window.history.state.linkgoReview.skip,['csdn']))
  document.querySelector('.review [aria-label="关闭"]').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.workflow .action-btn')))
  document.querySelector('.workflow .action-btn').click()
  await t.waitFor(()=>assert.ok(csdn()))
  assert.equal(csdn().checked,false)
  assert.match(document.querySelector('.review .primary').textContent,/仅分发到 掘金/)
  const savedId=window.history.state.linkgoReview.id
  Array.from(document.querySelectorAll('.review button')).find(b=>b.textContent==='返回编辑').click()
  assert.deepEqual(returned,{id:savedId,targets:['juejin']})
  assert.deepEqual(calls,['readArticle','articleImported'])
  assert.deepEqual(await readTasks(),[])
})

test('a Notion handoff keeps the progress window separate from an actionable review',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {NotionSend}=await import('../../studio/src/ImportArticle.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  let last
  serveOriginals(t,(_,signal)=>new Promise((resolve,reject)=>{
    last=resolve
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  }))
  t.after(()=>{delete proto.showModal})
  const article={id:'notion-slow',title:'样稿',targets:['csdn'],source:{platform:'notion'},body:'<p>稿件<img src="https://example.org/slow.jpg"></p>'}
  const updates=[]
  const relay={taskId:'',update:value=>updates.push(value)}
  root.render(createElement(NotionSend,{article,relay}))
  await t.waitFor(()=>assert.ok(document.querySelector('.picture-scan button')))
  assert.ok(updates.length&&updates.every(item=>!item.review))
  document.querySelector('.picture-scan button').click()
  await t.waitFor(()=>assert.ok(updates.at(-1).review))
  assert.match(updates.at(-1).message,/暂停/)
  const cancelled=last
  document.querySelector('.action-btn').click()
  await t.waitFor(()=>assert.ok(!updates.at(-1).review&&last!==cancelled))
  last(404)
  await t.waitFor(()=>assert.ok(document.querySelector('.review')&&updates.at(-1).review))
  assert.match(updates.at(-1).message,/确认/)
  // A previously missing image could now load. This second attempt is
  // an explicit review, not another automatic send.
  document.querySelector('.review [aria-label="关闭"]').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.action-btn')))
  const failedImage=last
  document.querySelector('.action-btn').click()
  await t.waitFor(()=>assert.ok(last!==failedImage))
  last(200)
  await t.waitFor(()=>assert.match(document.querySelector('.review')?.textContent??'',/格式通过/))
  assert.equal(relay.taskId,'')
  assert.deepEqual(await readTasks(),[])
})

test('imported targets offer a review even when all selected platforms require the broken cover',async t=>{
  const {show}=await setup(t,'imported-cover')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const oldImage=globalThis.Image
  globalThis.Image=class {
    set src(value){queueMicrotask(()=>this.onerror?.())}
    removeAttribute(){}
  }
  t.after(()=>{delete proto.showModal;globalThis.Image=oldImage})
  const article={id:'imported-cover',title:'样稿',targets:['csdn'],cover:'https://example.org/missing.png',body:'<p>文章正文</p>'}
  // The preview and the uploader read independently. Make both fail
  // locally instead of relying on a response from example.org.
  const reads=[]
  t.mock.method(globalThis,'fetch',async url=>{
    reads.push(String(url))
    return new Response(null,{status:404})
  })
  show('targets',{drafts:[article],cover:{busy:false,setBusy(){}}})
  await t.waitFor(()=>assert.match(document.body.textContent,/封面图片无法读取/))
  const review=document.querySelector('.workflow footer .text-action')
  assert.equal(review.disabled,false)
  assert.equal(document.querySelector('.workflow footer .action-btn').disabled,true)
  review.click()
  await t.waitFor(()=>assert.ok(document.querySelector('.review-cover input')))
  assert.deepEqual(reads,[article.cover])
  document.querySelector('.review-cover input').click()
  await t.waitFor(()=>assert.equal(document.querySelector('.review .primary').textContent,'重新检查'))
  document.querySelector('.review .primary').click()
  await t.waitFor(()=>assert.match(document.querySelector('.review')?.textContent||'',/格式通过/))
  assert.equal(article.cover,'https://example.org/missing.png')
  assert.deepEqual(await readTasks(),[])
})

for(const linked of [false,true])test('editor repairs repeated broken pictures in one undo step and resumes only on click'+(linked?' (linked local originals)':''),async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const stored=[]
  globalThis.caches={open:async()=>({match:async()=>undefined,put:async path=>stored.push(path)})}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{
    delete globalThis.caches
    delete navigator.serviceWorker
    delete globalThis.MutationObserver
    delete w.requestAnimationFrame
    delete w.cancelAnimationFrame
    delete w.HTMLDialogElement.prototype.showModal
  })
  const bad=linked?'/_linkgo/files/image/old':'https://pic.test/bad.png',good='https://pic.test/ok.png'
  const originals=path=>'[![甲]('+path+' "标题")]('+path+')\n\n<table><tr><td><a href="'+path+'"><img src="'+path+'" alt="乙"></a></td></tr></table>'
  const source=linked?originals(bad):'[![甲]('+bad+' "标题")](https://outer.test)\n\n![乙][ref]\n\n[ref]: '+bad+'\n\n![丙]('+good+')\n\n~~~\n![代码]('+bad+')\n~~~'
  let draft={id:'repair',title:'样稿',targets:['csdn','juejin'],body:'<p>正文</p>',markdown:source}
  let resumed
  let repair={checks:new Map([[bad,false],[good,true]]),resume:()=>{resumed=draft},close:()=>{repair=undefined;edit()}}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,repair,update:change=>{draft={...draft,...change};edit()},onBusy(){},notify(){},coverBusy:false}))
  const button=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  edit()
  await t.waitFor(()=>assert.ok(button('替换同图 2 处')))
  assert.equal(document.querySelectorAll('.resource-row').length,2)
  assert.ok(!button('重新检查并分发'))
  button('替换同图 2 处').click()
  const picker=document.querySelector('.md-editor input[type=file]')
  Object.defineProperty(picker,'files',{value:[new File(['picture'],'new.png',{type:'image/png'})],configurable:true})
  picker.dispatchEvent(new w.Event('change',{bubbles:true}))
  await t.waitFor(()=>assert.ok(stored.length&&draft.markdown.includes(stored[0])))
  assert.equal(stored.length,1)
  assert.equal(draft.markdown,linked?originals(stored[0]):source.replace(bad,stored[0]).replace('![乙][ref]','![乙]('+stored[0]+')'))
  assert.ok(!resumed)
  await t.waitFor(()=>assert.ok(button('重新检查并分发')))
  button('重新检查并分发').click()
  assert.equal(resumed,draft)
  assert.deepEqual(resumed.targets,['csdn','juejin'])
  document.querySelector('.resources [aria-label="关闭"]').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('.resources')))
  document.querySelector('[aria-label="撤销"]').click()
  await t.waitFor(()=>assert.equal(draft.markdown,source))
})

test('leaving during lazy distribution startup discards stale checks and permits a fresh attempt',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const draft={id:'a',title:'稿'.repeat(81),targets:['primebot'],body:'<p>正文</p>'}
  let state
  function Probe(){
    state=useDistribution(draft)
    return state.dialog??null
  }
  location.hash='editor/a'
  root.render(createElement(Probe))
  await t.waitFor(()=>assert.ok(state))
  const first=state.start(draft)
  location.hash='library'
  await first
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(document.querySelector('dialog'),null)
  assert.equal(state.error,'')
  location.hash='editor/a'
  await state.start(draft)
  await t.waitFor(()=>assert.match(document.querySelector('dialog[open]')?.textContent??'',/标题需为 1 至 80/))
  assert.equal(state.busy,false)
  assert.equal(location.hash,'#editor/a')
})

test('library rows read bodies only for visible drafts without a custom excerpt',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.close})
  const reads=[]
  const drafts=Array.from({length:8},(_,i)=>({
    id:String(i),title:'记录'+i,targets:[],modified:i,excerpt:i===7?'已保存的摘要':'',
    get body(){reads.push(i);return '<p>正文 '+i+'</p><script>意外内容</script>'}
  }))
  show('library',{drafts})
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.article-row').length,6))
  assert.deepEqual(reads,[6,5,4,3,2])
  assert.equal(document.querySelector('.article-row p').textContent,'已保存的摘要')
  assert.doesNotMatch(document.querySelector('.library-card').textContent,/意外内容/)
  show('library',{drafts:[...drafts]})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(reads,[6,5,4,3,2])
})

test('library search finds user excerpts across pages without scanning bodies or dropping the target filter',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.close})
  // Keep React's development prop-diff logger from enumerating the lazy getter.
  const drafts=Array.from({length:10},(_,i)=>Object.defineProperty({
    id:String(i),title:'稿件'+i,targets:[i===1?'juejin':'wechat'],modified:i,
    excerpt:i<2?'全角 ＬＧ123':'其他文字'
  },'body',{get(){assert.fail('excerpt search must not read draft bodies')}}))
  sessionStorage.setItem('linkgo.list.library',JSON.stringify({query:'',target:'wechat',status:'all',page:1}))
  show('library',{drafts})
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.article-row').length,6))
  const field=document.querySelector('[aria-label="搜索标题或简介"]')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(field,'lg123')
  field.dispatchEvent(new window.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.article-row').length,1))
  assert.equal(document.querySelector('.article-row strong').textContent,'稿件0')
})

test('library can export all filtered pages and rejects a stale page before download',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {inspectLibrary}=await import('../../studio/src/libraryBackup.ts')
  const drafts=Array.from({length:10},(_,i)=>({id:'a'+i,title:(i===9?'其他':'路线')+i,targets:i?['wechat']:[],body:'<p>'+i+'</p>',modified:i}))
  const tab=await openWorkspace(()=>({drafts,active:'a1'}),s=>s)
  const other=await openWorkspace(()=>assert.fail(),s=>s)
  t.after(()=>{tab.close();other.close()})
  sessionStorage.setItem('linkgo.list.library',JSON.stringify({query:'路线',target:'wechat',status:'all',page:2}))
  const downloads=[]
  t.mock.method(URL,'createObjectURL',blob=>{downloads.push(blob);return 'blob:sample'})
  t.mock.method(window.HTMLAnchorElement.prototype,'click',function(){assert.match(this.download,/\.zip$/)})
  const schedule=setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>ms===30000?undefined:schedule(fn,ms,...args))
  show('library',{drafts:tab.drafts,snapshot:tab.backupSnapshot})
  const button=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label)
  await t.waitFor(()=>assert.ok(button('备份与恢复')))
  button('备份与恢复').click()
  assert.ok(button('仅备份本页（2 篇）'))
  button('备份筛选结果（8 篇）').click()
  await t.waitFor(()=>assert.equal(downloads.length,1))
  const inspect=blob=>inspectLibrary(blob,new AbortController().signal,()=>{})
  assert.deepEqual((await inspect(downloads[0])).articles.map(a=>a.title),[8,7,6,5,4,3,2,1].map(i=>'路线'+i))
  await other.commit([],'a2','a1')
  await t.waitFor(()=>assert.ok(button('仅备份本页（2 篇）')))
  button('仅备份本页（2 篇）').click()
  await t.waitFor(()=>assert.match(document.querySelector('.library-backup').textContent,/重新选择/))
  assert.equal(downloads.length,1)
  button('备份全部（10 篇）').click()
  await t.waitFor(()=>assert.equal(downloads.length,2))
  assert.equal((await inspect(downloads[1])).articles.length,9)
  await t.waitFor(()=>assert.match(document.querySelector('.library-backup').textContent,/已生成 9 篇/))
})

test('library restore previews before writing, can be dismissed, and commits copies without touching the original',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {backupLibrary}=await import('../../studio/src/libraryBackup.ts')
  const drafts=Array.from({length:7},(_,i)=>({id:'a'+i,title:'同名',targets:[],body:'<p>正文 '+i+'</p>',modified:i}))
  const initial=await openWorkspace(()=>({drafts,active:'a0'}),s=>s)
  t.after(()=>initial.close())
  let writes=0
  show('library',{drafts,restore:async copies=>{
    writes++
    await initial.restoreCopies(copies,'a0')
  }})
  const button=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label)
  await t.waitFor(()=>assert.ok(button('备份与恢复')))
  const dialog=document.querySelector('.library-backup')
  assert.ok(button('备份全部（7 篇）'))
  assert.ok(button('仅备份本页（6 篇）'))
  const input=dialog.querySelector('input')
  const {blob}=await backupLibrary([drafts[0]],new AbortController().signal,()=>{})
  const select=async file=>{
    if(!dialog.open)button('备份与恢复').click()
    Object.defineProperty(input,'files',{value:[file],configurable:true})
    input.dispatchEvent(new window.Event('change',{bubbles:true}))
  }
  await select(new Blob(['not an archive']))
  await t.waitFor(()=>assert.match(dialog.textContent,/备份不完整/))
  assert.ok(!button('恢复为副本'))
  await select(blob)
  await t.waitFor(()=>assert.match(dialog.textContent,/有 1 篇文章和 0 个本地文件/))
  button('取消').click()
  await t.waitFor(()=>assert.ok(!button('恢复为副本')))
  assert.equal(writes,0)
  await select(blob)
  await t.waitFor(()=>assert.ok(button('恢复为副本')))
  button('恢复为副本').click()
  await t.waitFor(()=>assert.match(dialog.textContent,/已恢复 1 篇/))
  assert.equal(writes,1)
  const reopened=await openWorkspace(()=>assert.fail(),s=>s)
  t.after(()=>reopened.close())
  assert.equal(reopened.drafts.length,8)
  assert.equal(reopened.active,'a0')
  assert.deepEqual(reopened.drafts.find(d=>d.id==='a0'),drafts[0])
  const copy=reopened.drafts.find(d=>d.recovered)
  assert.equal(copy.body,drafts[0].body)
  assert.notEqual(copy.id,'a0')
})

test('local file inventory stays collapsed and lists missing originals without fetching or deleting anything',async t=>{
  const {show,saveTask}=await setup(t,'inventory')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const path='/_linkgo/files/image/'
  const shared=path+'a'.repeat(64),missing=path+'b'.repeat(64)
  const files=new Map([[shared,'1024'],['/_linkgo/files/file/manuscript','256'],['/_linkgo/files/video/unused',null]])
  let reads=0
  globalThis.caches={
    has:async key=>{reads++;assert.equal(key,'linkgo-article-files-v1');return true},
    open:async()=>({
      keys:async()=>Array.from(files.keys(),url=>new Request(location.origin+url)),
      match:async request=>{
        const length=files.get(new URL(request.url).pathname)
        return {ok:true,status:200,headers:new Headers(length?{'Content-Length':length}:{}),blob(){assert.fail('read media body')}}
      }
    })
  }
  t.after(()=>{delete globalThis.caches})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  const draft={id:'article',title:'原文',targets:[],cover:shared,
    body:'<p><img src="'+shared+'"><img src="'+missing+'"><img src="'+missing+'"></p>'+
      '<p><img src="https://other.example'+missing+'"><code>/_linkgo/files/video/unused</code></p>'}
  const workspace=await openWorkspace(()=>({drafts:[draft],active:draft.id}),html=>html)
  workspace.close()
  await saveTask({id:'history',created:1,article:{...draft,title:'历史快照',
    body:'<img src="'+location.origin+shared+'"><a download href="/_linkgo/files/file/manuscript">稿件</a><img src="'+missing+'">'}})
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  assert.equal(reads,0)
  document.querySelector('.local-files summary').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files dl')))
  const panel=document.querySelector('.local-files')
  assert.match(panel.textContent,/缺少 1 个本地文件/)
  assert.match(panel.textContent,/未记录大小/)
  assert.match(panel.textContent,/补回原图（1 张）/)
  assert.deepEqual(Array.from(panel.querySelectorAll('li a'),el=>el.hash),['#content/article','#task/history'])
  const rows=Array.from(panel.querySelectorAll('dl div'),row=>row.textContent)
  assert.deepEqual(rows,['全部缓存文件3 个≥ 1.3 KiB','文章库引用1 个1 KiB','仅历史任务引用1 个256 B','未发现引用1 个大小未知'])
  files.set(missing,'123')
  panel.querySelector('.repair-actions button:last-child').click()
  await t.waitFor(()=>assert.match(panel.textContent,/全部缓存文件4 个/))
  assert.doesNotMatch(panel.textContent,/缺少|补回原图/)
  assert.equal(reads,2)
})

test('the file scan spans cursor batches, includes snapshots and aborts before opening another store',async t=>{
  const {saveTask}=await setup(t,'many')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const drafts=Array.from({length:65},(_,i)=>({id:'a'+i,title:'文章'+i,targets:[],body:'<audio src="/_linkgo/files/audio/'+i+'"></audio>'}))
  const workspace=await openWorkspace(()=>({drafts,active:'a0'}),html=>html)
  workspace.close()
  await Promise.all(drafts.slice(0,33).map((article,i)=>saveTask({id:'t'+i,created:i,article})))
  globalThis.caches={has:async()=>false,open:async()=>assert.fail('no empty cache creation')}
  t.after(()=>{delete globalThis.caches})
  const data=await inspectStorage(new AbortController().signal)
  assert.equal(data.total.count,0)
  assert.equal(data.missing.length,65)
  assert.equal(new Set(data.problems.map(p=>p.href)).size,98)
  const abort=new AbortController()
  globalThis.caches.has=async()=>{abort.abort();return false}
  t.mock.method(indexedDB,'open',()=>assert.fail('cancelled scan opened a database'))
  await assert.rejects(inspectStorage(abort.signal),{name:'AbortError'})
})

test('file inventory includes late Markdown edits but ignores paths in code, failed responses and remote URLs',async t=>{
  await setup(t,'late')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const media='/_linkgo/files/video/1234'
  const body='<p>尚未渲染</p>'
  const markdown=['[视频][录制]','[录制]: '+media,'![例子](https://example.org/_linkgo/files/image/456)','~~~','[示例](/_linkgo/files/file/1234)','~~~'].join('\n\n')
  const workspace=await openWorkspace(()=>({drafts:[{id:'late',body,markdown,title:'测试',targets:[]}],active:'late'}),html=>html)
  workspace.close()
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>[new Request(location.origin+media)],match:async()=>new Response('missing',{status:404})
  })}
  t.after(()=>{delete globalThis.caches})
  const report=await inspectStorage(new AbortController().signal)
  assert.deepEqual(report.missing,[media])
  assert.equal(report.problems[0].href,'#content/late')
  assert.equal(report.total.count,0)
})

test('empty inventory has a single hint and still offers a fresh check',async t=>{
  const {show}=await setup(t)
  globalThis.caches={has:async()=>false}
  t.after(()=>{delete globalThis.caches})
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  const panel=document.querySelector('.local-files')
  panel.querySelector('summary').click()
  await t.waitFor(()=>assert.match(panel.textContent,/没有缓存的本地图片或附件/))
  assert.ok(!panel.querySelector('dl'))
  assert.equal(panel.querySelector('button').textContent,'重新检查')
})

test('file verification isolates unreadable responses, handles regular ZIPs as attachments and repairs mixed library and task references',async t=>{
  const {show,saveTask}=await setup(t,'media')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {storeFile}=await import('../../studio/src/articleFiles.ts')
  const {backupLibrary}=await import('../../studio/src/libraryBackup.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const files=new Map(),writes=[]
  let broken
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>Array.from(files.keys(),url=>new Request(location.origin+url)),
    match:async item=>{
      const path=typeof item==='string'?item:new URL(item.url).pathname
      if(path===broken)throw new Error('unavailable')
      return files.get(path)?.clone()
    },
    put:async(path,response)=>{writes.push(path);files.set(path,response)}
  })}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{delete globalThis.caches;delete navigator.serviceWorker})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  const attachment=new File(['archive'],'数据.zip',{type:'application/zip'})
  const zip=await storeFile(attachment)
  const clip=await storeFile(new File(['clip'],'视频.mp4',{type:'video/mp4'}))
  const sound=await storeFile(new File(['audio'],'录音.mp3',{type:'audio/mpeg'}))
  const draft={id:'mixed',title:'音频和附件',body:'<audio src="'+sound+'"></audio><a href="'+zip+'">附件</a>',targets:[]}
  const snapshot={...draft,title:'仅历史引用',body:'<video src="'+clip+'"></video>'}
  const workspace=await openWorkspace(()=>({drafts:[draft],active:'mixed'}),html=>html)
  workspace.close()
  await saveTask({id:'media',created:1,article:snapshot})
  const before=await readTasks('media')
  const {blob,filename}=await backupLibrary([draft,snapshot],new AbortController().signal,()=>{})
  files.delete(zip)
  files.set(clip,new Response('fake',{headers:{'Content-Type':'video/mp4','Content-Length':'4'}}))
  broken=sound
  writes.length=0
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  const panel=document.querySelector('.local-files')
  panel.querySelector('summary').click()
  await t.waitFor(()=>assert.match(panel.textContent,/校验文件内容（2 个）/))
  assert.match(panel.textContent,/1 个文件暂时无法读取/)
  assert.match(panel.textContent,/1 个文件未记录大小/)
  panel.querySelector('button').click()
  await t.waitFor(()=>assert.match(panel.textContent,/1 个与原文件不符/))
  assert.match(panel.textContent,/1 个文件暂时无法读取/)
  assert.equal(panel.querySelectorAll('li').length,2)
  broken=undefined
  const choose=(selector,file)=>{
    const picker=panel.querySelector(selector)
    Object.defineProperty(picker,'files',{value:[file],configurable:true})
    picker.dispatchEvent(new window.Event('change',{bubbles:true}))
  }
  choose('input:not([accept])',attachment)
  await t.waitFor(()=>assert.match(panel.textContent,/补回原文件（1 个）/))
  assert.deepEqual(writes,[zip])
  choose('input[accept=".zip"]',new File([blob],filename))
  await t.waitFor(()=>assert.match(panel.textContent,/已校验 3 个文件，均与原文件一致/))
  assert.deepEqual(writes,[zip,clip])
  assert.equal(panel.querySelectorAll('li').length,0)
  assert.deepEqual(await readTasks('media'),before)
})

test('file inventory flags unusable range and length metadata before opening bodies, including legacy assets',async t=>{
  await setup(t,'early-check')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const prefix='/_linkgo/files/'
  const paths=['video/legacy','audio/old','image/'+'a'.repeat(64),'image/'+'b'.repeat(64),'file/no-size'].map(p=>prefix+p)
  const files=new Map(paths.map((path,index)=>[path,[
    {status:206},{headers:{'Content-Range':''}},{headers:{'Content-Range':'bytes 0-1/20'}},
    {headers:{'Content-Length':'2.0'}},{}
  ][index]]))
  const draft={id:'a',title:'预检缓存',body:paths.map(path=>'<a href="'+path+'">文件</a>').join(''),targets:[]}
  const db=await openWorkspace(()=>({drafts:[draft],active:'a'}),body=>body)
  db.close()
  let reads=0
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>paths.map(path=>new Request(location.origin+path)),
    match:async request=>{
      const response=new Response('ab',files.get(new URL(request.url).pathname))
      response.blob=async()=>{reads++;throw Error('no body scan')}
      return response
    }
  })}
  t.after(()=>{delete globalThis.caches})
  const report=await inspectStorage(new AbortController().signal)
  assert.deepEqual(report.missing,paths.slice(0,4))
  assert.equal(report.incomplete,4)
  assert.equal(report.problems[0].count,4)
  assert.equal(reads,0)
})

test('opt-in verification flags corrupt cache metadata even when a picture digest matches',async t=>{
  await setup(t,'truncated')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const photo=new Blob(['photo'],{type:'image/png'})
  const path=await imagePath(photo)
  const draft={id:'a',title:'完整性检查',body:'<p>正文</p>',cover:path,targets:[]}
  const db=await openWorkspace(()=>({drafts:[draft],active:'a'}),body=>body)
  db.close()
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>[new Request(location.origin+path)],
    match:async()=>new Response(photo,{headers:{'Content-Length':'7'}})
  })}
  t.after(()=>{delete globalThis.caches})
  const report=await inspectStorage(new AbortController().signal,()=>{})
  assert.equal(report.damaged,1)
  assert.deepEqual(report.missing,[path])
  assert.equal(report.problems[0].count,1)
})

test('opt-in verification reads only referenced images and a library ZIP repairs one damaged image without importing articles',async t=>{
  const {show,saveTask}=await setup(t,'snapshot')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const {backupLibrary}=await import('../../studio/src/libraryBackup.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const original=new Blob(['picture'],{type:'image/png'})
  const shared=await imagePath(original)
  const other=new Blob(['other'],{type:'image/png'})
  const unused=await imagePath(other)
  const files=new Map([[shared,original],[unused,other],['/_linkgo/files/video/aaaa',new Blob(['clip'],{type:'video/mp4'})]])
  const checks=[],writes=[]
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>Array.from(files.keys(),url=>new Request(location.origin+url)),
    match:async item=>{
      const path=typeof item==='string'?item:new URL(item.url).pathname
      const value=files.get(path)
      return {ok:true,status:200,headers:new Headers({'Content-Length':String(value.size)}),blob:async()=>{checks.push(path);return value}}
    },
    put:async(path,response)=>{writes.push(path);files.set(path,await response.blob())}
  })}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{delete globalThis.caches;delete navigator.serviceWorker})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  const draft={id:'only',title:'原稿',body:'<p>正文</p>',cover:shared,targets:['csdn']}
  const workspace=await openWorkspace(()=>({drafts:[draft],active:'only'}),html=>html)
  workspace.close()
  await saveTask({id:'snapshot',created:1,article:{...draft,title:'分发快照'}})
  const before=await readTasks('snapshot')
  const {blob,filename}=await backupLibrary([draft,{...draft,id:'other',cover:unused}],new AbortController().signal,()=>{})
  files.set(shared,new Blob(['corrupt'],{type:'image/png'}))
  checks.length=0
  const cancel=new AbortController()
  await assert.rejects(inspectStorage(cancel.signal,()=>cancel.abort()),{name:'AbortError'})
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  document.querySelector('.local-files summary').click()
  const panel=document.querySelector('.local-files')
  await t.waitFor(()=>assert.match(panel.textContent,/校验图片内容（1 张）/))
  assert.deepEqual(checks,[])
  panel.querySelector('button').click()
  await t.waitFor(()=>assert.match(panel.textContent,/1 张与原图不符/))
  assert.deepEqual(checks,[shared])
  assert.equal(panel.querySelectorAll('li').length,2)
  const picker=panel.querySelector('input[type=file]')
  assert.match(picker.accept,/\.zip/)
  Object.defineProperty(picker,'files',{value:[new File([blob],filename)]})
  picker.dispatchEvent(new window.Event('change',{bubbles:true}))
  await t.waitFor(()=>assert.match(panel.textContent,/均与原图一致/))
  assert.deepEqual(writes,[shared])
  assert.deepEqual(checks,[shared,shared])
  assert.equal(await files.get(shared).text(),'picture')
  assert.equal(panel.querySelectorAll('li').length,0)
  assert.deepEqual(await readTasks('snapshot'),before)
  const reopened=await openWorkspace(()=>assert.fail(),html=>html)
  t.after(()=>reopened.close())
  assert.deepEqual(reopened.drafts,[draft])
})

test('task details cancel one pending platform while retaining the saved editor and history',async t=>{
  const id='partial'
  const {saveTask,preparingDelivery,reportProgress,show}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'多平台图文',body:'<p>测试</p>',targets:['csdn','juejin','infoq','tencent']},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=31'},juejin:preparingDelivery(),infoq:preparingDelivery(),tencent:preparingDelivery()})
  reportProgress(id,'tencent',{percent:15,label:'正在准备配图'})
  show('task')
  const rows=()=>Array.from(document.querySelectorAll('.delivery-row'))
  await t.waitFor(()=>assert.ok(rows().length===4))
  assert.match(document.querySelector('footer').textContent,/继续分发到剩余 2 个平台/)
  assert.equal(rows()[0].querySelector('button').disabled,false)
  rows()[1].querySelector('.cancel-target').click()
  await t.waitFor(()=>assert.ok(rows()[1].textContent.includes('已取消')))
  assert.equal(rows()[1].querySelector('button'),null)
  assert.doesNotMatch(document.querySelector('footer').textContent,/继续分发到剩余/)
  assert.match(rows()[0].textContent,/打开草稿编辑页/)
  assert.equal(rows()[0].querySelector('button').disabled,false)
  assert.match(rows()[3].textContent,/正在准备配图/)
  assert.equal(document.querySelector('progress').value,38)
  reportProgress(id,'tencent')
  sessionStorage.setItem('linkgo.list.history',JSON.stringify({query:'',status:'cancelled',target:'juejin',page:1}))
  show('history')
  await t.waitFor(()=>assert.ok(document.querySelector('.history-row')))
  assert.match(document.querySelector('.history-row').textContent,/已取消/)
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.body.textContent.includes('暂无可清理的记录')))
  assert.equal(document.querySelector('.cleanup-list'),null)
})

test('old draft addresses require one explicit check and cannot turn into a navigation to the wrong page',async t=>{
  const id='legacy-editor'
  const {saveTask,show}=await setup(t,id)
  const calls=[]
  const url='https://cloud.tencent.com/developer/article/write-new?draftId=42'
  const targets=['baijiahao','tencent']
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message)
    if(message.type==='capabilities')return reply({platforms:targets,deliveryJobs:true,quietDelivery:true})
    if(message.type==='deliveryStatus')return reply({result:{url}})
    if(message.type==='openLinkedDraft')return reply({opened:true})
    assert.fail('unexpected write')
  }}}
  await saveTask({id,created:5,article:{id:'legacy',title:'原稿',excerpt:'任务中的简介',body:'<p>正文</p>',targets},
    baijiahao:{state:'created',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'},
    tencent:{state:'created',url:'https://cloud.tencent.com/developer/article/23'}})
  show('task')
  const rows=()=>Array.from(document.querySelectorAll('.delivery-row'))
  await t.waitFor(()=>assert.equal(rows().length,2))
  assert.equal(rows()[0].querySelector('a'),null)
  assert.equal(document.querySelector('progress'),null)
  assert.match(rows()[1].textContent,/地址待核对/)
  const open=rows()[1].querySelector('button')
  assert.equal(open.textContent,'核对并打开')
  assert.deepEqual(calls,[])
  open.click()
  open.click()
  await t.waitFor(()=>assert.match(rows()[1].textContent,/打开草稿编辑页/))
  assert.deepEqual(calls.map(m=>m.type),['capabilities','deliveryStatus','openLinkedDraft'])
  assert.equal(calls[2].url,url)
  assert.equal(calls[2].title,'原稿')
  assert.equal(calls[2].excerpt,'任务中的简介')
  assert.equal(calls[2].taskId,id)
  assert.match(rows()[0].textContent,/地址待核对/)
})

test('history restores all missed rows together after suspension without polling finished drafts',async t=>{
  const {saveTask,show}=await setup(t,'sleep')
  const {saveTaskResult}=await import('../../studio/src/tasks.ts')
  const {IDBObjectStore}=await import('fake-indexeddb')
  let hidden=false
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'})
  t.after(()=>{delete document.visibilityState})
  const requests=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    requests.push(message.type)
    reply({unknown:true})
  }}}
  const tasks=Array.from({length:6},(_,i)=>({
    id:'sleep'+i,created:i,article:{id:'a',title:'稿件 '+i,body:'正文',targets:['juejin','tencent']},
    juejin:{state:'error',message:'请登录掘金'},tencent:{state:'error',message:'请登录腾讯云'}
  }))
  for(const task of tasks)await saveTask(task)
  show('history')
  const labels=()=>Array.from(document.querySelectorAll('.history-row .muted'),row=>row.textContent)
  await t.waitFor(()=>assert.deepEqual(labels(),Array(6).fill('需登录')))
  const reads=t.mock.method(IDBObjectStore.prototype,'getAll')
  const scans=t.mock.method(IDBObjectStore.prototype,'index')
  hidden=true
  document.dispatchEvent(new window.Event('visibilitychange'))
  for(const task of tasks){
    for(const platform of task.article.targets){
      const url=platform==='juejin'?'https://juejin.cn/editor/drafts/1':'https://cloud.tencent.com/developer/article/write-new?draftId=2'
      await saveTaskResult({...task,[platform]:{state:'created',url}},platform,task[platform])
    }
  }
  await new Promise(resolve=>setTimeout(resolve,80))
  assert.equal(scans.mock.callCount(),0)
  assert.deepEqual(labels(),Array(6).fill('需登录'))
  hidden=false
  document.dispatchEvent(new window.Event('visibilitychange'))
  window.dispatchEvent(new window.PageTransitionEvent('pageshow',{persisted:true}))
  await t.waitFor(()=>assert.deepEqual(labels(),Array(6).fill('2 个平台已建稿')))
  assert.equal(scans.mock.callCount(),1)
  assert.equal(reads.mock.callCount(),0)
  assert.deepEqual(requests,[])
})

test('stopping one 51CTO wait is single-flight and leaves the other editor available',async t=>{
  const id='stop-wait'
  const {saveTask,show}=await setup(t,id)
  const waiting={state:'waitingEditor',lookupOnly:true,attempt:'active',message:'等待'}
  await saveTask({id,created:2,article:{id:'a',title:'核对任务',body:'正文',targets:['51cto','juejin']},
    '51cto':waiting,juejin:{state:'created',url:'https://juejin.cn/editor/drafts/123'}})
  let stopped=false
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='ctoCancelWait'){calls.push({message,reply});return}
    assert.equal(message.type,'deliveryStatus')
    reply({attempt:'active',result:stopped?{error:'请核对草稿箱'}:{waitForEditor:true,lookupOnly:true,error:'等待'}})
  }}}
  show('task')
  const button=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label)
  await t.waitFor(()=>assert.ok(button('停止等待')))
  button('停止等待').click()
  button('停止等待').click()
  await t.waitFor(()=>assert.ok(button('停止等待').disabled))
  assert.equal(calls.length,1)
  assert.equal(calls[0].message.lookupOnly,true)
  assert.equal(calls[0].message.attempt,'active')
  assert.equal(button('打开草稿编辑页').disabled,false)
  stopped=true
  calls[0].reply({cancelled:true})
  await t.waitFor(()=>assert.ok(!button('停止等待')))
  assert.equal(button('打开草稿编辑页').disabled,false)
})

test('history reads only pending receipts and stops polling once a late editor link arrives',async t=>{
  const {saveTask,show}=await setup(t,'pending-history')
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message)
    reply({result:{url:'https://juejin.cn/editor/drafts/888'}})
  }}}
  await saveTask({id:'pending-history',created:2,
    article:{id:'b',title:'恢复草稿',body:'<p>正文</p>',targets:['juejin','csdn']},
    juejin:{state:'error',reason:'receipt',message:'等待回执'},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=123'}})
  show('history')
  const status=()=>document.querySelector('.history-row .muted')?.textContent??''
  await t.waitFor(()=>assert.match(status(),/待核对|保存待确认/))
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.equal(status(),'2 个平台已建稿'))
  window.dispatchEvent(new window.Event('focus'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls.map(m=>[m.type,m.platform]),[['deliveryStatus','juejin']])
})

test('a late link replaces only its platform notice after independent checks, without submitting content',async t=>{
  const id='late-link'
  const {saveTask,show}=await setup(t,id)
  const calls=[]
  const targets=['juejin','csdn']
  let checking=false
  let saved=false
  window.chrome={runtime:{sendMessage(_,m,reply){
    calls.push(m)
    if(m.type==='capabilities'){
      checking=true
      return reply({platforms:targets,deliveryJobs:true,quietDelivery:true})
    }
    if(m.platform==='csdn')return reply({error:'连接暂时中断'})
    if(saved)return reply({result:{url:'https://juejin.cn/editor/drafts/888'}})
    if(checking){checking=false;return reply({progress:{percent:91,label:'保存中'}})}
    reply({unknown:true})
  }}}
  const error={state:'error',reason:'receipt',message:'未收到任务回执，请先核对平台草稿箱'}
  await saveTask({id,created:2,article:{id:'b',title:'恢复草稿',body:'<p>正文</p>',targets},juejin:error,csdn:error})
  show('task')
  const rows=()=>Array.from(document.querySelectorAll('.delivery-row'))
  await t.waitFor(()=>assert.equal(rows().length,2))
  document.querySelector('footer button').click()
  await t.waitFor(()=>assert.match(rows()[0].textContent,/文章编辑器会继续核对结果/))
  assert.match(rows()[1].textContent,/连接暂时中断/)
  assert.doesNotMatch(rows()[0].textContent,/未收到任务回执/)
  saved=true
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.match(rows()[0].textContent,/打开草稿编辑页/))
  assert.doesNotMatch(rows()[0].textContent,/继续核对|保存待确认/)
  assert.equal(rows()[0].querySelector('button').disabled,false)
  assert.match(rows()[1].textContent,/连接暂时中断/)
  assert.ok(calls.every(m=>['capabilities','deliveryStatus'].includes(m.type)&&!m.html&&!m.images))
})

test('cleanup selects across pages, reviews only those records and commits after explicit confirmation',async t=>{
  const {saveTask,show}=await setup(t,'unused')
  const {readHistoryPage}=await import('../../studio/src/tasks.ts')
  const article={id:'a',body:'<p>正文</p>',targets:['csdn']}
  for(let n=1;n<=8;n++)await saveTask({id:'c'+n,created:n,article:{...article,title:'已取消 '+n},cancelledAt:n+10})
  await saveTask({id:'active',created:9,article:{...article,title:'保留'},csdn:{state:'created',url:'saved'}})
  show('cleanup')
  const boxes=()=>Array.from(document.querySelectorAll('.cleanup-list input'))
  const click=text=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===text).click()
  await t.waitFor(()=>assert.equal(boxes().length,6))
  boxes()[1].click()
  click('下一页')
  await t.waitFor(()=>assert.equal(boxes().length,2))
  click('全选本页')
  await t.waitFor(()=>assert.ok(boxes().every(b=>b.checked)))
  click('清理所选记录')
  const review=()=>Array.from(document.querySelectorAll('.cleanup-review li span'),e=>e.textContent)
  await t.waitFor(()=>assert.deepEqual(review(),['已取消 7','已取消 2','已取消 1']))
  assert.equal((await readHistoryPage('cleanup')).total,9)
  click('返回选择')
  await t.waitFor(()=>assert.equal(boxes().length,2))
  click('取消本页选择')
  await t.waitFor(()=>assert.ok(boxes().every(b=>!b.checked)))
  click('清理所选记录')
  await t.waitFor(()=>assert.deepEqual(review(),['已取消 7']))
  click('确认删除')
  await t.waitFor(()=>assert.equal(location.hash,'#history'))
  const history=await readHistoryPage(1)
  assert.equal(history.total,8)
  assert.equal(history.rows[0].id,'active')
  assert.equal((await readHistoryPage(1,{query:'已取消 7'})).total,0)
})

test('history choice narrows an action to its actual destination',async t=>{
  const {saveTask,show}=await setup(t,'unused')
  const article={id:'a',body:'<p>正文</p>',targets:['csdn','tencent']}
  const login={state:'error',message:'请先登录'}
  const created={state:'created',url:'saved'}
  await saveTask({id:'a1',created:1,article:{...article,title:'甲'},csdn:login,tencent:created})
  await saveTask({id:'a2',created:2,article:{...article,title:'乙'},csdn:created,tencent:login})
  show('history')
  const rows=()=>Array.from(document.querySelectorAll('.history-row'))
  await t.waitFor(()=>assert.equal(rows().length,2))
  for(const [label,value] of [['按分发状态筛选','需登录'],['按目标平台筛选','CSDN']]){
    document.querySelector('button[aria-label="'+label+'"]').click()
    await t.waitFor(()=>assert.ok(document.querySelector('[role=option]')))
    Array.from(document.querySelectorAll('[role=option]')).find(b=>b.textContent===value).click()
    await t.waitFor(()=>assert.ok(!document.querySelector('[role=option]')))
    if(value==='需登录'){
      await t.waitFor(()=>assert.deepEqual(rows().map(row=>row.querySelectorAll('img').length),[1,1]))
      assert.deepEqual(rows().map(row=>row.querySelector('img').alt),['腾讯云开发者社区','CSDN'])
    }
  }
  await t.waitFor(()=>assert.equal(rows().length,1))
  assert.match(rows()[0].textContent,/甲.*需登录/)
})

test('personal drive retries a missing menu only once on explicit review, respecting cancellation and challenges',async t=>{
  await setup(t,'unused')
  const {scanAccounts}=await import('../../studio/src/accountChecks.ts')
  const missing={status:'unknown',reason:'unrecognized'}
  const replies=[],calls=[]
  window.chrome={runtime:{sendMessage(id,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:['feishu','x'],reviewPlatforms:['feishu','x']})
    calls.push(msg)
    reply(replies.shift())
  }}}
  for(const [platform,expected,...sequence] of [
    ['feishu','in',missing,{status:'in'}],
    ['feishu','unknown',missing,missing],
    ['feishu','unknown',{status:'unknown',reason:'blocked'}],
    ['feishu','unknown',{status:'unknown',reason:'verification'}],
    ['feishu','expired',{status:'expired'}],
    ['feishu','out',{status:'out'}],
    ['x','unknown',missing]
  ]){
    replies.push(...sequence)
    const updates=[]
    await scanAccounts([platform],new AbortController().signal,(id,r)=>updates.push([id,r.status]),'review')
    assert.deepEqual(updates,[[platform,expected]])
    assert.deepEqual(calls.splice(0),sequence.map(()=>({type:'reviewAccount',platform})))
    assert.equal(replies.length,0)
  }
  const controller=new AbortController()
  replies.push(missing)
  const updates=[]
  const pending=scanAccounts(['feishu'],controller.signal,(id,r)=>updates.push(r),'review')
  await t.waitFor(()=>assert.equal(calls.length,1))
  controller.abort()
  await pending
  assert.equal(calls.length,1)
  assert.deepEqual(updates,[])
})

test('account dialog checks all targets, filters, rechecks only the opened site and never distributes',async t=>{
  const {root}=await setup(t,'unused')
  const {createElement}=studio('react')
  const {AccountDialog}=await import('../../studio/src/AccountDialog.tsx')
  const ids=Object.keys((await import('../../studio/src/deliveryTargets.ts')).targets)
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  Object.defineProperty(document,'hidden',{configurable:true,value:false})
  t.after(()=>{delete document.hidden})
  const calls=[]
  let active=0,peak=0,old=false
  const status={juejin:'out',wechat:'expired',x:'unknown'}
  const csdnReturn=[]
  window.chrome={runtime:{sendMessage(id,msg,reply){
    if(msg.type==='capabilities')return reply(old?{version:'0.6.62'}:{accountPlatforms:ids,reviewPlatforms:['x','wechat','feishu','huawei']})
    calls.push(msg)
    if(msg.type==='reviewAccount')return reply({status:'unknown',reason:calls.filter(m=>m.type==='reviewAccount').length<=2?'unrecognized':'blocked'})
    if(msg.type==='openAccountStates')return reply({states:{wechat:'in',x:'in'}})
    peak=Math.max(peak,++active)
    const state=msg.platform==='csdn'&&csdnReturn.length?csdnReturn.shift():status[msg.platform]||'in'
    setTimeout(()=>{active--;reply({status:state})},1)
  }}}
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'/_linkgo/feishu/status')
    return Response.json({status:'in'})
  })
  root.render(createElement(AccountDialog,{close:()=>{}}))
  const find=sel=>document.querySelector(sel)
  const names=()=>Array.from(document.querySelectorAll('.account-row'),el=>el.textContent)
  const total=ids.filter(id=>id!=='obsidian').length
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,new RegExp('已登录 '+(total-3)+' 个')))
  assert.equal(names().length,total)
  assert.equal(calls.filter(m=>m.type==='accountStatus').length,total-1)
  assert.deepEqual(calls.filter(m=>m.type!=='accountStatus'),[{type:'reviewAccount',platform:'x'}])
  assert.ok(peak<=4)
  const filter=label=>Array.from(document.querySelectorAll('.account-filters button')).find(btn=>btn.textContent.startsWith(label))
  assert.equal(filter('已登录')?.textContent,'已登录 '+(total-3))
  filter('已登录').click()
  await t.waitFor(()=>assert.equal(names().length,total-3))
  assert.ok([...document.querySelectorAll('.account-state')].every(el=>el.dataset.state==='in'))
  assert.ok(names().some(name=>name.includes('Notion已连接')))
  filter('需登录').click()
  await t.waitFor(()=>assert.equal(names().length,2))
  assert.match(names()[0],/微信公众号登录已过期/)
  const link=find('a[aria-label="登录稀土掘金"]')
  assert.equal(link.href,'https://juejin.cn/login')
  link.addEventListener('click',event=>event.preventDefault())
  link.click()
  status.juejin='in'
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,new RegExp('已登录 '+(total-2)+' 个')))
  assert.equal(calls.length,total+1)
  assert.equal(calls.at(-1).platform,'juejin')
  assert.equal(names().length,1)
  assert.equal(filter('已登录').textContent,'已登录 '+(total-2))
  status.csdn='unknown'
  find('.account-filters button:first-child').click()
  find('.account-foot .action-btn').click()
  await t.waitFor(()=>assert.ok(find('a[aria-label="打开CSDN"]')))
  const csdn=find('a[aria-label="打开CSDN"]')
  assert.equal(csdn.href,'https://mp.csdn.net/')
  assert.equal(find('a[aria-label="登录CSDN"]'),null)
  csdn.addEventListener('click',event=>event.preventDefault())
  // The first post-login probe must be inconclusive even if the test
  // runner polls calls before the simulated extension timer fires.
  csdnReturn.push('unknown','in')
  csdn.click()
  window.dispatchEvent(new window.Event('focus'))
  document.dispatchEvent(new window.Event('visibilitychange'))
  // Focus debounce (250 ms) plus first retry (850 ms) exceed the 1 s default.
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,new RegExp('已登录 '+(total-2)+' 个')),{timeout:3500})
  assert.deepEqual(calls.slice(2*total+1).map(m=>m.platform),['csdn','csdn'])
  assert.match(find('.account-review').textContent,/1/)
  find('.account-review').click()
  await t.waitFor(()=>assert.ok(names().some(text=>text.includes('X平台拦截'))))
  assert.equal(find('.account-review'),null)
  assert.deepEqual(calls.slice(2*total+3),[{type:'reviewAccount',platform:'x'}])
  assert.equal(names().length,total)
  status.wechat='in'
  for(const value of [true,false]){
    Object.defineProperty(document,'hidden',{configurable:true,value})
    document.dispatchEvent(new window.Event('visibilitychange'))
  }
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,new RegExp('已登录 '+(total)+' 个')))
  assert.deepEqual(calls.slice(2*total+4),[{type:'openAccountStates',platforms:['wechat','x']},{type:'accountStatus',platform:'wechat'}])
  old=true
  find('.account-foot button').click()
  await t.waitFor(()=>assert.match(find('.account-error').textContent,/重新加载/))
  assert.equal(calls.length,2*total+6)
})

test('platform login hints follow the account dialog, scoped refresh and sign-in without touching selections',async t=>{
  const {root}=await setup(t,'unused')
  const {createElement:h}=studio('react')
  const {AccountDialog}=await import('../../studio/src/AccountDialog.tsx')
  const {PlatformPicker}=await import('../../studio/src/PlatformPicker.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  Object.defineProperty(document,'hidden',{configurable:true,value:false})
  t.after(()=>{delete proto.showModal;delete proto.close;delete document.hidden})
  const states={csdn:'in',juejin:'out',wechat:'expired',googledev:'out',x:'unknown'}
  const messages=[]
  window.chrome={runtime:{sendMessage(id,msg,reply){
    messages.push(msg)
    if(msg.type==='capabilities')return reply({accountPlatforms:Object.keys(states)})
    reply({status:states[msg.platform]})
  }}}
  const scope=['wechat','csdn','juejin','x']
  const picker=h(PlatformPicker,{key:'picker',targets:['wechat'],update:()=>assert.fail('never change selections')})
  const row=id=>document.querySelector('.platform img[data-icon*="/'+id+'."]').parentElement
  const hint=id=>row(id).querySelector('.platform-login')?.textContent
  root.render(picker)
  await t.waitFor(()=>assert.equal(hint('wechat'),'未登录'),{timeout:3000})
  assert.equal(hint('juejin'),'未登录')
  assert.equal(hint('googledev'),'未登录')
  for(const id of ['csdn','x','obsidian'])assert.equal(hint(id),undefined)
  assert.equal(messages.filter(m=>m.type==='accountStatus').length,5)
  states.juejin='in'
  states.csdn='out'
  states.wechat='unknown'
  root.render([picker,h(AccountDialog,{key:'accounts',scope,close:()=>{}})])
  await t.waitFor(()=>assert.match(document.querySelector('.account-foot')?.textContent??'',/已登录 1 个/))
  assert.equal(hint('wechat'),undefined)
  assert.equal(hint('juejin'),undefined)
  assert.equal(hint('csdn'),'未登录')
  assert.equal(hint('googledev'),'未登录')
  assert.equal(row('wechat').querySelector('input').checked,true)
  states.juejin='out'
  document.querySelector('.account-foot .action-btn').click()
  await t.waitFor(()=>assert.match(document.querySelector('.account-foot').textContent,/已登录 0 个/))
  Array.from(document.querySelectorAll('.account-filters button')).find(btn=>btn.textContent.startsWith('已登录')).click()
  await t.waitFor(()=>assert.match(document.querySelector('.account-list').textContent,/没有已登录/))
  root.render(picker)
  states.juejin='in'
  await t.waitFor(()=>assert.ok(!document.querySelector('.account-dialog')))
  for(const value of [true,false]){
    Object.defineProperty(document,'hidden',{configurable:true,value})
    document.dispatchEvent(new window.Event('visibilitychange'))
  }
  await t.waitFor(()=>assert.equal(hint('juejin'),undefined),{timeout:2500})
  assert.equal(hint('csdn'),'未登录')
  assert.ok(messages.every(m=>['capabilities','accountStatus'].includes(m.type)))
  const checks=messages.length
  root.render(h(PlatformPicker,{key:'next-draft',targets:['csdn'],update:()=>assert.fail('never change selections')}))
  await t.waitFor(()=>assert.ok(row('csdn').querySelector('input').checked))
  await new Promise(resolve=>setTimeout(resolve,350))
  assert.equal(messages.length,checks)
  assert.equal(hint('csdn'),'未登录')
  let late
  window.chrome.runtime.sendMessage=(_,msg,reply)=>{late=reply}
  const dialog=h(AccountDialog,{key:'accounts',scope,close:()=>{}})
  root.render([picker,dialog])
  await t.waitFor(()=>assert.ok(late))
  root.render(picker)
  await t.waitFor(()=>assert.ok(!document.querySelector('.account-dialog')))
  late({accountPlatforms:[]})
  assert.equal(hint('csdn'),'未登录')
  window.chrome.runtime.sendMessage=(_,msg,reply)=>reply(undefined)
  root.render([picker,dialog])
  await t.waitFor(()=>assert.ok(document.querySelector('.account-error')))
  assert.equal(hint('csdn'),undefined)
  assert.equal(hint('googledev'),'未登录')
})

for(const scenario of ['slow peer','late logout','shared watcher'])test('picker returns during account scan / '+scenario,async t=>{
  const {root}=await setup(t,'unused')
  const {createElement:h}=studio('react')
  const {PlatformPicker}=await import('../../studio/src/PlatformPicker.tsx')
  const {online,updateLoginHint}=await import('../../studio/src/platformAccounts.ts')
  const reset=()=>{for(const {id} of online)updateLoginHint(id)}
  reset()
  Object.defineProperty(document,'hidden',{configurable:true,writable:true,value:false})
  t.after(()=>{delete document.hidden;reset()})
  const calls=[]
  let finish,returned=false
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:['csdn','juejin','x']})
    calls.push(msg.platform)
    const status=msg.platform==='csdn'&&!returned?'expired':'in'
    if(!returned&&msg.platform===(scenario==='slow peer'?'x':'csdn'))finish=()=>reply({status})
    else reply({status})
  }}}
  const picker=key=>h(PlatformPicker,{key,targets:['csdn'],update:()=>assert.fail('selection must not change')})
  const main=picker('main')
  root.render(scenario==='shared watcher'?[main,picker('other')]:main)
  const rows=()=>document.querySelectorAll('.platform img[data-icon*="/csdn."]')
  const hint=()=>rows()[0]?.parentElement.querySelector('.platform-login')?.textContent
  await t.waitFor(()=>assert.equal(calls.length,3),{timeout:2500})
  if(scenario==='shared watcher'){
    root.render([main])
    await t.waitFor(()=>assert.equal(rows().length,1))
    finish()
    await t.waitFor(()=>assert.equal(hint(),'未登录'))
  }else{
    if(scenario==='slow peer')await t.waitFor(()=>assert.equal(hint(),'未登录'))
    returned=true
    for(const value of [true,false]){
      document.hidden=value
      document.dispatchEvent(new window.Event('visibilitychange'))
    }
    window.dispatchEvent(new window.Event('focus'))
    await new Promise(resolve=>setTimeout(resolve,340))
    finish()
    await t.waitFor(()=>assert.equal(calls.filter(id=>id==='csdn').length,2),{timeout:1800})
    await t.waitFor(()=>assert.equal(hint(),undefined))
  }
  await new Promise(resolve=>setTimeout(resolve,320))
  assert.equal(calls.length,scenario==='shared watcher'?3:4)
  assert.equal(rows()[0].parentElement.querySelector('input').checked,true)
})

for(const open of ['updated','disconnected','challenge'])test('dialog return refreshes unresolved tabs alongside deferred checks / '+open,async t=>{
  const {root}=await setup(t,'unused')
  const {createElement:h}=studio('react')
  const {AccountDialog}=await import('../../studio/src/AccountDialog.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  Object.defineProperty(document,'hidden',{configurable:true,writable:true,value:false})
  t.after(()=>{delete proto.showModal;delete proto.close;delete document.hidden})
  const scope=['csdn','wechat','x','douyin']
  const calls=[]
  let slow
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:scope,reviewPlatforms:scope})
    calls.push(msg)
    if(msg.type==='openAccountStates')return reply(open==='disconnected'?undefined:
      {states:{x:'in',wechat:'out',csdn:open==='challenge'?'in':'out'}})
    if(msg.type==='accountStatus'&&msg.platform==='douyin'){slow=reply;return}
    if(msg.type==='reviewAccount'&&msg.platform==='douyin')return reply({status:'in'})
    reply({status:'unknown',reason:msg.platform==='csdn'?'verification':'unrecognized'})
  }}}
  root.render(h(AccountDialog,{scope,close:()=>{}}))
  const list=()=>document.querySelector('.account-list')?.textContent
  const leave=value=>{
    document.hidden=value
    document.dispatchEvent(new window.Event('visibilitychange'))
  }
  await t.waitFor(()=>assert.match(list(),/X未识别账号/))
  leave(true)
  slow({status:'unknown'})
  await t.waitFor(()=>assert.match(list(),/抖音返回后复查/))
  leave(false)
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.match(list(),/抖音已登录/),{timeout:2500})
  await t.waitFor(()=>assert.match(list(),open==='disconnected'?/X未识别账号/:/X已登录/))
  assert.match(list(),/CSDN需安全验证/)
  assert.match(list(),/微信公众号未识别账号/)
  assert.equal(calls.filter(m=>m.type==='accountStatus').length,scope.length+Number(open==='challenge'))
  assert.deepEqual(calls.filter(m=>m.type==='reviewAccount').map(m=>m.platform).sort(),['douyin','wechat','x'])
  assert.equal(calls.filter(m=>m.type==='openAccountStates').length,1)
})

test('only the account dialog follows up app shells, without asking a signed-in author to log in',async t=>{
  const {root}=await setup(t,'unused')
  const {createElement:h}=studio('react')
  const {AccountDialog}=await import('../../studio/src/AccountDialog.tsx')
  const {scanAccounts}=await import('../../studio/src/accountChecks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  Object.defineProperty(document,'hidden',{configurable:true,value:false})
  t.after(()=>{delete proto.showModal;delete proto.close;delete document.hidden})
  const scope=['csdn','infoq','x','wechat']
  const checks=[]
  let expired=false
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:scope,reviewPlatforms:scope})
    if(msg.type==='reviewAccount'){
      checks.push(msg.platform)
      return reply({status:'in'})
    }
    assert.equal(msg.type,'accountStatus')
    if(expired&&msg.platform==='csdn')return reply({status:'expired'})
    reply({status:'unknown',reason:msg.platform==='x'?'blocked':msg.platform==='wechat'?undefined:'dynamic'})
  }}}
  await scanAccounts(scope,new AbortController().signal,()=>{})
  assert.deepEqual(checks,[])
  root.render(h(AccountDialog,{scope,close:()=>{}}))
  await t.waitFor(()=>assert.match(document.querySelector('.account-foot')?.textContent??'',/已登录 3 个/))
  assert.deepEqual(checks.splice(0).sort(),['csdn','infoq','wechat'])
  assert.equal(document.querySelector('a[aria-label="登录CSDN"]'),null)
  assert.match(document.querySelector('.account-list').textContent,/CSDN已登录/)
  assert.match(document.querySelector('.account-list').textContent,/X平台拦截/)
  expired=true
  document.querySelector('.account-foot .action-btn').click()
  await t.waitFor(()=>assert.equal(document.querySelector('a[aria-label="登录CSDN"]')?.href,'https://passport.csdn.net/login'))
  assert.deepEqual(checks.sort(),['infoq','wechat'])
})

test('plain unknown Douyin and X sessions get an automatic live check only in a visible account dialog',async t=>{
  await setup(t,'unused')
  const {scanAccounts}=await import('../../studio/src/accountChecks.ts')
  Object.defineProperty(document,'hidden',{configurable:true,value:false,writable:true})
  t.after(()=>{delete document.hidden})
  const scope=['douyin','x','sohu','yuque','netease','weibo','51cto','tencent','huawei','csdn','juejin']
  const quick={yuque:{status:'unknown',reason:'timeout'},weibo:{status:'unknown',reason:'blocked'},
    '51cto':{status:'unknown',reason:'blocked'},tencent:{status:'in'},huawei:{status:'out'},
    csdn:{status:'unknown',reason:'verification'},juejin:{status:'expired'}}
  const checks=[],done={}
  let live=0,peak=0
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:scope,reviewPlatforms:scope})
    if(msg.type==='accountStatus')return reply(quick[msg.platform]??{status:'unknown'})
    assert.equal(msg.type,'reviewAccount')
    checks.push(msg.platform)
    peak=Math.max(peak,++live)
    setTimeout(()=>{live--;reply({status:'in'})},10)
  }}}
  const scan=mode=>scanAccounts(scope,new AbortController().signal,(id,r)=>{done[id]=r},mode)
  await scan('quick')
  document.hidden=true
  await scan('dialog')
  assert.deepEqual(checks,[])
  document.hidden=false
  await scan('dialog')
  assert.equal(peak,2)
  assert.deepEqual(checks.sort(),['douyin','netease','sohu','x','yuque'])
  for(const id of checks)assert.equal(done[id].status,'in')
  assert.equal(done.weibo.detail,'平台拦截')
  assert.equal(done.csdn.verification,true)
  assert.equal(done.juejin.status,'expired')
  assert.equal(done.huawei.status,'out')
})

test('a reopened account dialog waits for a worker slot and never retries completed or abandoned checks',async t=>{
  await setup(t,'unused')
  const {scanAccounts}=await import('../../studio/src/accountChecks.ts')
  Object.defineProperty(document,'hidden',{configurable:true,value:false,writable:true})
  t.after(()=>{delete document.hidden})
  for(const mode of ['ready','closing','hidden','blocked','unknown']){
    const control=new AbortController(),scope=['csdn'],done=[]
    document.hidden=false
    let reads=0
    window.chrome={runtime:{sendMessage(_,msg,reply){
      if(msg.type==='capabilities')return reply({accountPlatforms:scope,reviewPlatforms:scope})
      assert.equal(msg.type,'reviewAccount')
      if(++reads>1)return reply({status:'in'})
      if(mode==='closing')setTimeout(()=>control.abort(),40)
      if(mode==='hidden')setTimeout(()=>{document.hidden=true},40)
      reply({status:'unknown',reason:mode==='blocked'?'blocked':mode==='unknown'?undefined:'busy'})
    }}}
    await scanAccounts(scope,control.signal,(_,entry)=>done.push(entry),'resume')
    assert.equal(reads,mode==='ready'?2:1,mode)
    assert.equal(done.length,mode==='closing'?0:1,mode)
    if(mode==='ready')assert.equal(done[0].status,'in')
    if(mode==='hidden')assert.equal(done[0].deferred,true)
    if(mode==='blocked')assert.equal(done[0].reviewable,false)
  }
})

test('only a visible account dialog rechecks provisional Douyin, X, CSDN and WeChat guests on their dashboards',async t=>{
  await setup(t,'unused')
  const {scanAccounts}=await import('../../studio/src/accountChecks.ts')
  Object.defineProperty(document,'hidden',{configurable:true,value:false,writable:true})
  t.after(()=>{delete document.hidden})
  const scope=['douyin','x','wechat','csdn','sohu']
  const calls=[],done=[]
  let initial={status:'out'}
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:scope,reviewPlatforms:scope})
    if(msg.type==='accountStatus')return reply(initial)
    assert.equal(msg.type,'reviewAccount')
    calls.push(msg.platform)
    reply({status:['douyin','csdn','wechat'].includes(msg.platform)?'in':'out'})
  }}}
  const scan=mode=>scanAccounts(scope,new AbortController().signal,(id,r)=>done.push([id,r.status]),mode)
  await scan('quick')
  document.hidden=true
  await scan('dialog')
  assert.deepEqual(calls,[])
  document.hidden=false
  done.length=0
  await scan('dialog')
  assert.deepEqual(calls.splice(0).sort(),['csdn','douyin','wechat','x'])
  assert.deepEqual(done.sort(),[['csdn','in'],['douyin','in'],['sohu','out'],['wechat','in'],['x','out']])
  for(initial of [{status:'in'},{status:'expired'},{status:'unknown',reason:'blocked'}])await scan('dialog')
  assert.deepEqual(calls,[])
})

test('live checks start before slow peers finish and cancellation stops queued tabs',async t=>{
  await setup(t,'unused')
  const {scanAccounts}=await import('../../studio/src/accountChecks.ts')
  Object.defineProperty(document,'hidden',{configurable:true,value:false})
  t.after(()=>{delete document.hidden})
  const scope=['csdn','wechat','infoq','x']
  const reviews=[],done=[]
  let slow
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:scope,reviewPlatforms:scope})
    if(msg.type==='reviewAccount')return reviews.push([msg.platform,reply])
    if(msg.platform==='wechat'){slow=reply;return}
    reply({status:'unknown',reason:'dynamic'})
  }}}
  const ctrl=new AbortController()
  const pending=scanAccounts(scope,ctrl.signal,(id,r)=>done.push([id,r.status]),'dialog')
  await t.waitFor(()=>assert.equal(reviews.length,2))
  assert.deepEqual(reviews.map(([id])=>id),['csdn','infoq'])
  ctrl.abort()
  await pending
  slow({status:'in'})
  for(const [,reply] of reviews)reply({status:'in'})
  assert.equal(reviews.length,2)
  assert.deepEqual(done,[])
})

test('a CSDN challenge links to the official home and stays separate from login, even after checking again',async t=>{
  const {root}=await setup(t,'unused')
  const {createElement}=studio('react')
  const {AccountDialog}=await import('../../studio/src/AccountDialog.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  Object.defineProperty(document,'hidden',{configurable:true,value:false})
  t.after(()=>{delete document.hidden})
  let reviewed=0
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:['csdn'],reviewPlatforms:['csdn']})
    if(msg.type==='reviewAccount')reviewed++
    reply({status:'unknown',reason:reviewed>=2?'verification':undefined})
  }}}
  t.mock.method(globalThis,'fetch',async()=>Response.json({status:'in'}))
  root.render(createElement(AccountDialog,{close:()=>{}}))
  const find=sel=>document.querySelector(sel)
  await t.waitFor(()=>assert.ok(find('.account-review')))
  find('.account-review').click()
  function verify(){
    assert.equal(find('a[aria-label="验证CSDN"]')?.href,'https://www.csdn.net/')
    assert.equal(find('a[aria-label="登录CSDN"]'),null)
    assert.equal(find('.account-review'),null)
    assert.match(find('.account-list').textContent,/CSDN需安全验证去验证/)
  }
  await t.waitFor(verify)
  find('.account-foot .action-btn').click()
  await t.waitFor(verify)
})

test('Markdown dialog previews a ZIP before writing and allows a new selection after invalid input',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {zipSync,strToU8}=studio('fflate')
  const {MarkdownImportDialog}=await import('../../studio/src/MarkdownImportDialog.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  const saved=[]
  const workspace={async importDraft(draft){saved.push(draft);return draft}}
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  root.render(createElement(MarkdownImportDialog,{workspace,onClose:()=>{},onSaved:()=>{}}))
  try{
    const picker=()=>document.querySelector('.markdown-import input[accept*=".zip"]')
    const choose=file=>{
      Object.defineProperty(picker(),'files',{configurable:true,value:[file]})
      picker().dispatchEvent(new window.Event('change',{bubbles:true}))
    }
    await t.waitFor(()=>assert.ok(picker()))
    choose(new File(['bad'],'损坏.zip'))
    await t.waitFor(()=>assert.ok(document.querySelector('.markdown-import [role=alert]')))
    assert.equal(saved.length,0)
    const slow=new File([zipSync({'原文.md':strToU8('旧正文'),'assets/file-1.mp4':new Uint8Array(2*1024*1024+5)},{level:0})],'大备份.zip')
    const gate=Promise.withResolvers()
    slow.slice=(...args)=>{
      const part=Blob.prototype.slice.call(slow,...args)
      if(part.size===5)part.arrayBuffer=async()=>{await gate.promise;return new ArrayBuffer(5)}
      return part
    }
    choose(slow)
    const status=()=>document.querySelector('.markdown-import [role=status]')
    await t.waitFor(()=>assert.match(status()?.textContent??'',/校验 ZIP 99%/))
    status().querySelector('button').click()
    await t.waitFor(()=>assert.ok(!status()))
    assert.equal(saved.length,0)
    const collection=zipSync({'甲/日志.md':strToU8('![原图](./图片/示例.png)'),'乙/日志.md':strToU8('![缺图](图片/示例.png)'),
      '甲/图片/示例.png':strToU8('only in first article')})
    choose(new File([collection],'文章集.zip'))
    const select=async name=>{
      const menu='.markdown-import [aria-haspopup=listbox]'
      await t.waitFor(()=>assert.ok(mount.querySelector(menu)))
      mount.querySelector(menu).click()
      await t.waitFor(()=>assert.equal(mount.querySelectorAll('[role=option]').length,2))
      Array.from(mount.querySelectorAll('[role=option]')).find(item=>item.textContent===name).click()
    }
    await select('文章集/乙/日志.md')
    await t.waitFor(()=>assert.match(mount.querySelector('[role=alert]')?.textContent??'',/乙\/图片\/示例.png/))
    assert.equal(mount.querySelector('.primary'),null)
    await select('文章集/甲/日志.md')
    await t.waitFor(()=>assert.match(mount.querySelector('.import-summary')?.textContent??'',/1 处配图 · 1 张本地图片/))
    assert.equal(saved.length,0)
    const mixed=zipSync({'案例/index.html':strToU8('<title>网页案例</title><h2>示意</h2><p><img src="img/x.jpg"></p>'),
      '案例/img/x.jpg':strToU8('jpg'),'说明.md':strToU8('# 说明文档\n\n示例'),'~$备份.docx':strToU8('lock')})
    choose(new File([mixed],'导出.zip'))
    await t.waitFor(()=>assert.ok(!mount.querySelector('[role=status]')&&mount.querySelector('[aria-haspopup=listbox]')?.textContent))
    await select('导出/案例/index.html')
    await t.waitFor(()=>assert.match(mount.querySelector('.import-summary')?.textContent??'',/网页案例.*1 处配图 · 1 张本地图片/))
    await select('导出/说明.md')
    await t.waitFor(()=>assert.match(mount.querySelector('.import-summary')?.textContent??'',/说明文档.*0 处配图/))
    assert.equal(saved.length,0)
    const zip=zipSync({'本地稿.md':strToU8('# 复测文章\n\n正文')},{level:0})
    choose(new File([zip],'备份.zip'))
    await t.waitFor(()=>assert.equal(document.querySelector('.import-summary strong')?.textContent,'复测文章',document.querySelector('.markdown-import')?.textContent))
    gate.resolve()
    await new Promise(resolve=>setTimeout(resolve,20))
    assert.equal(document.querySelector('.import-summary strong')?.textContent,'复测文章')
    assert.ok(!document.querySelector('.markdown-import [role=alert]'))
    assert.equal(saved.length,0)
    document.querySelector('.markdown-import .primary').click()
    await t.waitFor(()=>assert.equal(saved.length,1))
    assert.equal(saved[0].markdown,'正文')
    assert.deepEqual(saved[0].targets,[])
  }finally{root.unmount();mount.remove()}
})

test('version dialog cannot pin an old stored copy while the visible draft is unsaved',async t=>{
  const {root}=await setup(t,'unused')
  const {createElement}=studio('react')
  const {VersionDialog}=await import('../../studio/src/VersionDialog.tsx')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const original={id:'first',title:'原题',body:'原正文',targets:[]}
  const workspace=await openWorkspace(()=>({active:original.id,drafts:[original]}),s=>s)
  t.after(()=>workspace.close())
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const draft={...original,title:'改后标题',markdown:'新正文',excerpt:'改后简介',cover:'/_linkgo/files/image/abc',modified:10}
  let copy
  root.render(createElement(VersionDialog,{workspace,draft,restore:value=>{copy=value},close(){}}))
  const button=()=>document.querySelector('.versions .text-action:enabled')
  await t.waitFor(()=>assert.ok(button()))
  button().click()
  await t.waitFor(()=>assert.match(document.querySelector('.versions [role=alert]')?.textContent??'',/尚未保存/))
  assert.equal(document.querySelector('.versions [role=status]'),null)
  assert.equal(document.querySelector('.version-row'),null)
  await workspace.autosave([draft],draft.id)
  button().click()
  await t.waitFor(()=>assert.match(document.querySelector('.versions [role=status]')?.textContent??'',/已保留当前版本/))
  assert.equal(document.querySelector('.versions [role=alert]'),null)
  document.querySelector('.version-row').click()
  await t.waitFor(()=>assert.match(document.querySelector('.version-preview')?.textContent??'',/新正文/))
  const cover=document.querySelector('.versions img[alt="稿件封面"]')
  assert.equal(cover?.getAttribute('src'),draft.cover)
  cover.dispatchEvent(new window.Event('error'))
  await t.waitFor(()=>assert.match(document.querySelector('.versions').textContent,/封面暂时无法显示/))
  document.querySelector('.versions .action-btn').click()
  assert.equal(copy.cover,draft.cover)
  assert.equal(copy.excerpt,draft.excerpt)
  assert.equal(copy.title,draft.title)
})

async function mountImportPicker(t,workspace={importDraft:()=>assert.fail()}){
  const {root}=await setup(t,'unused')
  const {createElement}=studio('react')
  const {MarkdownImportDialog}=await import('../../studio/src/MarkdownImportDialog.tsx')
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  root.render(createElement(MarkdownImportDialog,{workspace,onClose(){},onSaved(){}}))
  const dialog=()=>document.querySelector('.markdown-import')
  const choose=(selector,file)=>{
    const input=dialog().querySelector(selector)
    Object.defineProperty(input,'files',{configurable:true,value:Array.isArray(file)?file:[file]})
    input.dispatchEvent(new window.Event('change',{bubbles:true}))
  }
  const replace=(index,file)=>{
    dialog().querySelectorAll('.import-summary li button')[index].click()
    choose('input[type=file]:not([multiple])',file)
  }
  await t.waitFor(()=>assert.ok(dialog()))
  return {dialog,choose,replace}
}

test('supplementing a loose manuscript keeps the inspected text and original pictures, even with a matching filename',async t=>{
  const saved=[],decoded=[]
  const {dialog,choose,replace}=await mountImportPicker(t,{async importDraft(draft){saved.push(draft);return draft}})
  globalThis.createImageBitmap=async file=>{decoded.push(await file.text());return {close(){}}}
  globalThis.caches={open:async()=>({match:async()=>undefined,put:async()=>{}})}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{delete globalThis.createImageBitmap;delete globalThis.caches;delete navigator.serviceWorker})
  const doc=new File(['![原图](旧.png)\n\n![插图](补.png)\n\n![尾图](尾.png)'],'原文.md')
  const picker='input[accept*=".zip"]'
  choose(picker,[doc,new File(['original'],'旧.png')])
  await t.waitFor(()=>assert.equal(dialog().querySelectorAll('.import-summary li').length,2))
  doc.arrayBuffer=async()=>{throw Error('预览后源文件已变化')}
  choose(picker,[new File(['wrong'],'旧.png'),new File(['added'],'补.png')])
  await t.waitFor(()=>assert.equal(dialog().querySelectorAll('.import-summary li').length,1,dialog().textContent))
  replace(0,new File(['last'],'手选.png'))
  await t.waitFor(()=>assert.ok(dialog().querySelector('button.primary')))
  dialog().querySelector('button.primary').click()
  await t.waitFor(()=>assert.equal(saved.length,1))
  assert.deepEqual(decoded,['original','added','last'])
  assert.equal(saved[0].title,'原文')
})

test('quota failure during image import can retry the same plan without rewriting an already saved image',async t=>{
  const saved=[],cached=new Map(),writes=[]
  const {dialog,choose}=await mountImportPicker(t,{async importDraft(draft){saved.push(draft);return draft}})
  const cache={match:async key=>cached.get(key)?.clone(),put:async(key,response)=>{
    writes.push(key)
    if(writes.length===2)throw new DOMException('Quota exceeded','QuotaExceededError')
    cached.set(key,response)
  }}
  globalThis.createImageBitmap=async()=>({close(){}})
  globalThis.caches={open:async()=>cache}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{delete globalThis.createImageBitmap;delete globalThis.caches;delete navigator.serviceWorker})
  choose('input[accept*=".zip"]',[new File(['![甲](a.png)\n\n![乙](b.png)\n\n最后一段'],'正文.md'),
    new File(['first'],'a.png'),new File(['last'],'b.png')])
  const submit=()=>dialog().querySelector('button.primary:enabled')
  await t.waitFor(()=>assert.ok(submit()))
  submit().click()
  await t.waitFor(()=>assert.ok(dialog().querySelector('[role=alert]')))
  assert.match(dialog().querySelector('[role=alert]').textContent,/存储空间不足.*重试/)
  assert.equal(saved.length,0)
  assert.equal(cached.size,1)
  assert.equal(dialog().querySelector('.import-summary strong').textContent,'正文')
  submit().click()
  await t.waitFor(()=>assert.equal(saved.length,1))
  assert.equal(writes.length,3)
  assert.equal(writes[1],writes[2])
  assert.notEqual(writes[0],writes[2])
  assert.ok(saved[0].markdown.endsWith('最后一段'))
  for(const key of cached.keys())assert.ok(saved[0].markdown.includes(key))
})

test('multi-backup ZIP picker excludes numbered attachments and permits switching after preview',async t=>{
  const {dialog,choose}=await mountImportPicker(t)
  const {zipSync,strToU8}=studio('fflate')
  const entries={}
  for(const name of ['甲','乙']){
    entries[name+'/正文.md']=strToU8('# '+name+'\n\n[记录](assets/file-1.md)')
    entries[name+'/assets/file-1.md']=strToU8('附件'+name)
    entries[name+'/cover.png']=strToU8('封面'+name)
  }
  choose('input[accept*=".zip"]',new File([zipSync(entries)],'汇总.zip'))
  for(const name of ['乙','甲']){
    const choice=()=>dialog().querySelector('[aria-label="选择要导入的文章"]')
    await t.waitFor(()=>assert.ok(choice()))
    choice().click()
    const options=()=>[...dialog().querySelectorAll('[role=option]')]
    await t.waitFor(()=>assert.ok(options().length))
    assert.deepEqual(options().map(el=>el.textContent),['汇总/甲/正文.md','汇总/乙/正文.md'])
    options().find(el=>el.textContent.includes('/'+name+'/')).click()
    await t.waitFor(()=>assert.equal(dialog().querySelector('.import-summary strong')?.textContent,name))
    assert.match(dialog().textContent,/含独立封面 · 1 个附件/)
  }
})

test('an explicit picture folder repairs missing ZIP note assets without switching to a neighbouring document',async t=>{
  const {dialog,choose}=await mountImportPicker(t)
  const {zipSync,strToU8}=studio('fflate')
  const source='---\ntitle: "原稿"\ndescription: "保留简介"\ncover: "assets/demo/cover.png"\n---\n\n'+
    '![配图](assets/demo/file-1.png)\n\n![复用](assets/demo/cover.png)\n\n[资料](assets/demo/file-2.pdf)'
  choose('input[accept*=".zip"]',new File([zipSync({'LinkGo/记录.md':strToU8(source),
    'LinkGo/assets/demo/file-2.pdf':strToU8('pdf')})],'笔记.zip'))
  await t.waitFor(()=>assert.equal(dialog().querySelectorAll('.import-summary li').length,2))
  const entry=(path,data)=>{
    const file=new File([data],path.split('/').at(-1))
    Object.defineProperty(file,'webkitRelativePath',{value:path})
    return file
  }
  const supplemental=files=>{
    const button=[...dialog().querySelectorAll('button')].find(b=>b.textContent==='按目录补选')
    assert.ok(button)
    button.click()
    choose('input[webkitdirectory]',files)
  }
  const doc=entry('assets/其他.md','不应被读取')
  doc.arrayBuffer=async()=>{throw Error('读取了其他文档')}
  const photo=entry('assets/demo/file-1.png','photo'),cover=entry('assets/demo/cover.png','cover')
  supplemental([doc,photo,entry('assets/demo/file-1.png','duplicate'),cover])
  await t.waitFor(()=>assert.match(dialog().textContent,/存在同名图片/))
  assert.equal(dialog().querySelectorAll('.import-summary li').length,2)
  supplemental([doc,photo,entry('assets/other/cover.png','wrong')])
  await t.waitFor(()=>assert.equal(dialog().querySelectorAll('.import-summary li').length,1))
  assert.match(dialog().querySelector('.import-summary li').textContent,/demo\/cover.png/)
  supplemental([doc,cover])
  await t.waitFor(()=>assert.ok(dialog().querySelector('button.primary')))
  assert.match(dialog().textContent,/已识别封面 · cover.png/)
  assert.match(dialog().textContent,/含文章简介 · 2 处配图 · 2 张本地图片/)
  assert.match(dialog().textContent,/1 个附件/)
  assert.equal(dialog().querySelector('.import-summary strong').textContent,'原稿')
})

test('a bad replacement leaves the other supplements and the current manuscript ready for correction',async t=>{
  const {dialog,choose,replace}=await mountImportPicker(t)
  choose('input[accept*=".zip"]',new File(['![左](甲.png)\n\n![右](乙.png)'],'原文.md'))
  await t.waitFor(()=>assert.equal(dialog().querySelectorAll('.import-summary li').length,2))
  replace(0,new File(['ok'],'第一张.png'))
  await t.waitFor(()=>assert.equal(dialog().querySelectorAll('.import-summary li').length,1))
  replace(0,new File([],'空.png'))
  await t.waitFor(()=>assert.match(dialog().textContent,/图片为空/))
  assert.equal(dialog().querySelector('.import-summary strong')?.textContent,'原文')
  assert.equal(dialog().querySelectorAll('.import-summary li').length,1)
  assert.match(dialog().querySelector('.import-summary li').textContent,/乙.png/)
  replace(0,new File(['second'],'第二张.jpg'))
  await t.waitFor(()=>assert.ok(dialog().querySelector('button.primary')))
  assert.equal(dialog().querySelector('[role=alert]'),null)
  assert.match(dialog().textContent,/2 张本地图片/)
})

test('failed ZIP picture decoding allows one replacement for the cover, repeated pictures and their download link',async t=>{
  const {zipSync,strToU8}=studio('fflate')
  const saved=[],stored=[]
  const {dialog,choose,replace}=await mountImportPicker(t,{async importDraft(draft){saved.push(draft);return draft}})
  globalThis.createImageBitmap=async file=>{
    if(await file.text()!=='fixed')throw Error('decode')
    return {close(){}}
  }
  globalThis.caches={open:async()=>({match:async()=>undefined,put:async path=>stored.push(path)})}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{delete globalThis.createImageBitmap;delete globalThis.caches;delete navigator.serviceWorker})
  const zip=zipSync({'封面测试.md':strToU8('![左](cover.png)\n\n![右][图]\n\n[原图](cover.png)\n\n[图]: cover.png'),
    'cover.png':strToU8('corrupt')})
  choose('input[accept*=".zip"]',new File([zip],'备份.zip'))
  await t.waitFor(()=>assert.ok(dialog().querySelector('button.primary')))
  dialog().querySelector('button.primary').click()
  await t.waitFor(()=>assert.match(dialog().textContent,/无法解码图片/))
  assert.deepEqual(saved,[])
  assert.ok(dialog().querySelector('.import-summary li button'))
  assert.equal(dialog().querySelector('button.primary'),null)
  replace(0,new File(['fixed'],'替换.jpg'))
  await t.waitFor(()=>assert.ok(dialog().querySelector('button.primary')))
  dialog().querySelector('button.primary').click()
  await t.waitFor(()=>assert.equal(saved.length,1))
  assert.equal(stored.length,1)
  assert.equal(saved[0].cover,stored[0])
  assert.equal(saved[0].markdown.split(stored[0]).length,4)
  assert.doesNotMatch(saved[0].markdown,/cover.png|替换.jpg/)
})

test('adding a separate assets folder to an incomplete ZIP keeps its cover and attachment',async t=>{
  const {dialog,choose}=await mountImportPicker(t)
  const {zipSync,strToU8}=studio('fflate')
  const zip=zipSync({'主稿.md':strToU8('![缺图](assets/file-2.png)\n\n[材料](assets/file-1.pdf)'),
    'cover.png':strToU8('cover'),'assets/file-1.pdf':strToU8('pdf')})
  choose('input[accept*=".zip"]',new File([zip],'完整稿.zip'))
  await t.waitFor(()=>assert.match(dialog().textContent,/含独立封面 · 1 个附件/))
  assert.match(dialog().textContent,/assets\/file-2.png/)
  choose('input[accept*=".zip"]',new File(['wrong directory'],'file-2.png'))
  await t.waitFor(()=>assert.match(dialog().textContent,/没有匹配的图片/))
  assert.equal(dialog().querySelector('button.primary'),null)
  const image=new File(['new'],'file-2.png')
  Object.defineProperty(image,'webkitRelativePath',{value:'assets/file-2.png'})
  choose('input[webkitdirectory]',image)
  await t.waitFor(()=>assert.ok(dialog().querySelector('button.primary')))
  assert.match(dialog().textContent,/含独立封面 · 1 个附件/)
  assert.match(dialog().textContent,/1 张本地图片/)
})

test('one folder picker switches between Obsidian and regular articles without reading unselected documents',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {MarkdownImportDialog}=await import('../../studio/src/MarkdownImportDialog.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  t.after(()=>{root.unmount();mount.remove()})
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  root.render(createElement(MarkdownImportDialog,{workspace:{importDraft:()=>assert.fail()},onClose(){},onSaved:()=>assert.fail()}))
  await t.waitFor(()=>assert.ok(mount.querySelector('input[webkitdirectory]')))
  assert.deepEqual([...mount.querySelectorAll('.import-pickers button')].map(el=>el.textContent),['选择文件','选择文件夹'])
  assert.equal(mount.querySelectorAll('input[webkitdirectory]').length,1)
  const folder=mount.querySelector('input[webkitdirectory]')
  const entry=(name,data)=>{
    const file=new File([data],name.split('/').at(-1))
    Object.defineProperty(file,'webkitRelativePath',{value:'文库/'+name})
    return file
  }
  const word=entry('文章.docx','unused')
  word.arrayBuffer=()=>assert.fail('unselected document')
  const files=[word,entry('文章.html','<h1>网页</h1><p>普通正文</p>'),entry('说明.md','# 说明\n\n普通正文'),
    entry('子目录/札记.md','正文 [[笔记|链接]]\n\n![[图.png]]'),entry('素材/图.png','image'),entry('.trash/旧稿.md','隐藏'),
    entry('LinkGo/记录.md','---\ntitle: "本地任务"\n---\n\n[文件.md](assets/demo/file-1.md)'),
    entry('LinkGo/assets/demo/file-1.md','不应单列的附件')]
  Object.defineProperty(folder,'files',{value:files})
  folder.dispatchEvent(new window.Event('change',{bubbles:true}))
  const choose=async name=>{
    const choice=()=>mount.querySelector('[aria-label="选择要导入的文章"]')
    await t.waitFor(()=>assert.ok(choice()))
    choice().click()
    const options=()=>Array.from(mount.querySelectorAll('[role=option]'))
    await t.waitFor(()=>assert.equal(options().length,5))
    assert.ok(!options().some(option=>option.textContent.includes('file-1.md')))
    options().find(option=>option.textContent==='文库/'+name).click()
  }
  await choose('LinkGo/记录.md')
  await t.waitFor(()=>assert.match(mount.textContent,/1 个附件/))
  assert.equal(mount.querySelector('.import-summary strong').textContent,'本地任务')
  await choose('子目录/札记.md')
  await t.waitFor(()=>assert.match(mount.textContent,/1 处笔记链接已转为显示文字/))
  assert.match(mount.textContent,/1 处配图 · 1 张本地图片/)
  await choose('说明.md')
  await t.waitFor(()=>assert.equal(mount.querySelector('.import-summary strong')?.textContent,'说明'))
  assert.doesNotMatch(mount.textContent,/笔记链接/)
  assert.match(mount.textContent,/0 处配图/)
})

test('extracted article preview distinguishes the main article from Markdown attachments before saving',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {MarkdownImportDialog}=await import('../../studio/src/MarkdownImportDialog.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  t.after(()=>{root.unmount();mount.remove()})
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  root.render(createElement(MarkdownImportDialog,{workspace:{importDraft:()=>assert.fail()},onClose(){},onSaved:()=>assert.fail()}))
  const folder=()=>mount.querySelector('input[webkitdirectory]')
  await t.waitFor(()=>assert.ok(folder()))
  const entry=(name,data)=>{
    const file=new File([data],name.split('/').at(-1))
    Object.defineProperty(file,'webkitRelativePath',{value:'备份/'+name})
    return file
  }
  const files=[entry('assets/file-1.md','附件'),entry('cover.png','图片'),entry('assets/Thumbs.db','缓存'),
    entry('文章.md','# 主文档\n\n[笔记](assets/file-1.md)')]
  Object.defineProperty(folder(),'files',{value:files})
  folder().dispatchEvent(new window.Event('change',{bubbles:true}))
  await t.waitFor(()=>assert.match(mount.textContent,/含独立封面 · 1 个附件/))
  assert.equal(mount.querySelector('.import-summary strong').textContent,'主文档')
  assert.equal(mount.querySelector('[aria-label="选择要导入的文章"]'),null)
  assert.equal(mount.querySelector('button.primary').disabled,false)
})

test('lazy page reuses its preload and retries a failed chunk without resetting adjacent controls',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {deferredView}=await import('../../studio/src/deferredView.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount,{onCaughtError(){}})
  const first=Promise.withResolvers()
  let calls=0
  const View=deferredView('导入窗口',async()=>{
    if(++calls===1)return first.promise
    return ({label})=>createElement('p',{id:'ready'},label)
  })
  try{
    View.preload()
    View.preload()
    root.render(createElement('section',null,createElement('input',{id:'draft'}),createElement(View,{label:'稿件'})))
    await t.waitFor(()=>assert.ok(mount.querySelector('[role=status]')))
    mount.querySelector('#draft').value='正在编辑'
    first.reject(new Error('load failed'))
    await t.waitFor(()=>assert.ok(mount.querySelector('[role=alert]')))
    assert.equal(calls,1)
    mount.querySelector('button').click()
    await t.waitFor(()=>assert.equal(mount.querySelector('#ready')?.textContent,'稿件'))
    assert.equal(calls,2)
    assert.equal(mount.querySelector('#draft').value,'正在编辑')
  }finally{root.unmount();mount.remove()}
})

test('formula loading recovers on reconnect, uses the latest text and never retries a closed view',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {useFormulaPreview}=await import('../../studio/src/ArticleBody.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  let calls=0
  const load=async()=>{
    if(++calls!==2)throw new Error('offline')
    return {createFormulaRenderer:()=>body=>'已渲染 '+body}
  }
  function Preview({body}){return createElement('p',null,useFormulaPreview(body,load))}
  try{
    root.render(createElement(Preview,{body:'$x$'}))
    await t.waitFor(()=>assert.equal(calls,1))
    root.render(createElement(Preview,{body:'$x$ 更新'}))
    await t.waitFor(()=>assert.equal(mount.textContent,'$x$ 更新'))
    window.dispatchEvent(new window.Event('online'))
    await t.waitFor(()=>assert.equal(mount.textContent,'已渲染 $x$ 更新'))
    root.render(createElement(Preview,{key:'separate',body:'$y$'}))
    await t.waitFor(()=>assert.equal(calls,3))
  }finally{root.unmount();mount.remove()}
  window.dispatchEvent(new window.Event('online'))
  assert.equal(calls,3)
})

test('preview keeps edits through multiple supplemental font downloads',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {useFormulaPreview}=await import('../../studio/src/ArticleBody.tsx')
  const {GlyphsRequired}=await import('../../studio/src/formulaGlyphs.ts')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  const response=Promise.withResolvers()
  const second=Promise.withResolvers()
  let requested=0,available=false
  let styles=0,ready=false
  const fetchPaths=async()=>{requested++;await response.promise;available=true}
  const fetchStyles=async()=>{styles++;await second.promise;ready=true}
  const load=async()=>({createFormulaRenderer:()=>body=>{
    if(body.includes('rare')&&!available)throw new GlyphsRequired(fetchPaths)
    if(body.includes('style')&&!ready)throw new GlyphsRequired(fetchStyles)
    return '预览 '+body
  }})
  function Preview({body}){return createElement('p',null,useFormulaPreview(body,load))}
  try{
    root.render(createElement(Preview,{body:'$rare$'}))
    await t.waitFor(()=>assert.equal(requested,1))
    assert.equal(mount.textContent,'$rare$')
    root.render(createElement(Preview,{body:'改稿 $rare+style$'}))
    await t.waitFor(()=>assert.equal(mount.textContent,'改稿 $rare+style$'))
    response.resolve()
    await t.waitFor(()=>assert.equal(styles,1))
    assert.equal(mount.textContent,'改稿 $rare+style$')
    root.render(createElement(Preview,{body:'新稿 $rare+style$'}))
    await t.waitFor(()=>assert.equal(mount.textContent,'新稿 $rare+style$'))
    second.resolve()
    await t.waitFor(()=>assert.equal(mount.textContent,'预览 新稿 $rare+style$'))
    assert.equal(requested,1)
    assert.equal(styles,1)
  }finally{root.unmount();mount.remove()}
})

test('platform picker loads visible icons only and keeps selections while filtering',async t=>{
  await setup(t,'unused')
  const {createElement,useState}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {PlatformPicker}=await import('../../studio/src/PlatformPicker.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  const observed=new Set()
  let enter
  window.IntersectionObserver=class{
    constructor(fn,options){
      assert.equal(options.root,mount.querySelector('.platforms'))
      enter=target=>fn([{target,isIntersecting:true}])
    }
    observe(el){observed.add(el)}
    unobserve(el){observed.delete(el)}
    disconnect(){observed.clear()}
  }
  function Picker(){
    const [targets,set]=useState([])
    return createElement(PlatformPicker,{targets,update:change=>set(change.targets)})
  }
  const search=value=>{
    const field=mount.querySelector('input[type=search]')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(field,value)
    field.dispatchEvent(new window.Event('input',{bubbles:true}))
  }
  try{
    root.render(createElement(Picker))
    await t.waitFor(()=>assert.ok(observed.size>1))
    const first=mount.querySelector('img')
    assert.equal(first.hasAttribute('src'),false)
    enter(first)
    assert.equal(first.getAttribute('src'),'/assets/platforms/wechat.svg')
    assert.equal(mount.querySelectorAll('img[src]').length,1)
    search('B站')
    await t.waitFor(()=>assert.equal(observed.size,1))
    const icon=mount.querySelector('img')
    enter(icon)
    assert.equal(icon.getAttribute('src'),'/assets/platforms/bilibili.svg')
    mount.querySelector('[type=checkbox]').click()
    search('无匹配xxx')
    await t.waitFor(()=>assert.match(mount.textContent,/未找到匹配的平台/))
    search('')
    await t.waitFor(()=>assert.match(mount.querySelector('input:checked').parentElement.textContent,/哔哩哔哩/))
    search('头条文章')
    await t.waitFor(()=>assert.equal(mount.querySelector('.platforms').textContent,'微博'))
    delete window.IntersectionObserver
    search('')
    await t.waitFor(()=>assert.equal(mount.querySelectorAll('img:not([src])').length,0))
    assert.equal(observed.size,0)
  }finally{root.unmount();mount.remove();delete window.IntersectionObserver}
})

test('task details offer the right reopen action and display the saved Reddit community after recovery',async t=>{
  const id='posts-and-drives'
  const {saveTask,show}=await setup(t,id)
  const targets=['reddit','stackoverflow','dingtalk','tencentdocs']
  await saveTask({id,created:1,article:{id,title:'目标复查',targets,body:'<p>正文</p>',
    destinations:{reddit:{id:'previous',account:'',label:'r/previous'}}},
    reddit:{state:'created',url:'https://www.reddit.com/r/example/submit/?draft=49b7200d-f11c-493a-8153-d121ffcdbfbf#linkgo-'+'a'.repeat(64)},
    stackoverflow:{state:'created',url:'https://stackoverflow.com/questions/ask#linkgo-'+'b'.repeat(64)},
    dingtalk:{state:'created',url:'https://alidocs.dingtalk.com/i/nodes/Example1abc'},
    tencentdocs:{state:'created',url:'https://docs.qq.com/doc/Example2abc'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,4))
  assert.deepEqual([...document.querySelectorAll('.delivery-row .action-btn')].map(el=>el.textContent),
    ['打开帖子草稿','打开提问草稿','打开文档','打开文档'])
  const reddit=document.querySelector('.delivery-row').textContent
  assert.match(reddit,/r\/example/)
  assert.doesNotMatch(reddit,/previous|#linkgo-/)
})

test('Reddit requires an explicit destination, normalizes a community page and permits an explicit profile choice',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const article={title:'New question',body:'Draft only',targets:['reddit']}
  let submission
  root.render(createElement(DocumentDestinations,{article,confirm:value=>{submission=value},close(){}}))
  await t.waitFor(()=>assert.ok(document.querySelector('.doc-place .board-url')))
  const confirm=document.querySelector('.doc-locations .primary')
  const input=document.querySelector('.doc-place input')
  assert.equal(input.value,'')
  assert.ok(confirm.disabled)
  function set(value){
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,value)
    input.dispatchEvent(new window.Event('input',{bubbles:true}))
  }
  set('https://www.reddit.com/r/example/comments/a')
  await t.waitFor(()=>assert.ok(document.querySelector('[role=alert]')))
  assert.ok(confirm.disabled)
  set('https://www.reddit.com/r/Example_2/')
  await t.waitFor(()=>assert.equal(confirm.disabled,false))
  confirm.click()
  assert.deepEqual(submission.destinations.reddit,{id:'example_2',account:'',label:'r/example_2'})
  const profile=document.querySelector('.doc-folders button')
  profile.click()
  await t.waitFor(()=>assert.equal(profile.getAttribute('aria-pressed'),'true'))
  assert.equal(input.value,'')
  confirm.click()
  assert.deepEqual(submission.destinations.reddit,{id:'@me',account:'',label:'我的个人资料'})
  assert.equal(article.destinations,undefined)
})

test('a duplicate personal document blocks only its own target and checks the platform title',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const requests=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    requests.push([message.platform,message.title])
    assert.equal(message.type,'documentFolders')
    assert.equal(message.lookup,undefined)
    const ding=message.platform==='dingtalk'
    reply({account:'current',folders:[{id:'personal-drive',name:ding?'我的文档':'个人云盘'}],duplicate:!ding})
  }}}
  const article={title:'课题记录',variants:{tencentdocs:{title:'新标题'}},body:'模拟正文',targets:['dingtalk','tencentdocs']}
  let submission
  root.render(createElement(DocumentDestinations,{article,confirm:value=>{submission=value},close(){}}))
  await t.waitFor(()=>assert.match(document.querySelector('.doc-place [role=alert]')?.textContent??'',/同名文档/))
  assert.deepEqual(requests,[['dingtalk','课题记录'],['tencentdocs','新标题']])
  assert.ok(document.querySelector('.doc-locations .primary').disabled)
  const remaining=document.querySelector('.doc-locations .text-action')
  assert.match(remaining.textContent,/仅分发到钉钉文档/)
  remaining.click()
  assert.deepEqual(submission.targets,['dingtalk'])
  assert.deepEqual(submission.destinations,{dingtalk:{id:'personal-drive',account:'current',label:'我的文档'}})
})

test('read-only personal document lookup rejects a shared URL, even when the editor title matches',async t=>{
  await setup(t)
  const {listFolders}=await import('../../studio/src/documentAccess.ts')
  let link='https://docs.qq.com/doc/Abcd12345678?invite=1'
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.lookup,true)
    assert.equal(message.title,'模拟文档')
    reply({account:'current',folders:[{id:'personal-drive',name:'个人云盘'}],duplicate:true,existingUrl:link})
  }}}
  const lookup=()=>listFolders('tencentdocs',undefined,undefined,{title:'模拟文档',lookup:true})
  await assert.rejects(lookup(),/地址无效/)
  link='https://docs.qq.com/doc/Abcd12345678'
  assert.equal((await lookup()).existingUrl,link)
})

test('SO question and drive file rules apply to the target variant without blocking other targets',async t=>{
  await setup(t)
  const {inspectArticle}=await import('../../studio/src/preflight.ts')
  const article={title:'A title for a question',variants:{stackoverflow:{title:'A short title'},dingtalk:{title:'a / b.'}},body:'<p>Short text with one image.</p><img alt="demo" src="https://static.example.org/img.jpg">',targets:['stackoverflow','reddit','dingtalk']}
  const report=inspectArticle(article,article.targets)
  assert.ok(report.blocked.some(item=>item.platform==='stackoverflow'&&item.message.includes('15')))
  const validTitle=inspectArticle({...article,variants:{}},article.targets)
  assert.ok(validTitle.changes.some(item=>item.platform==='stackoverflow'&&item.message.includes('220')))
  const length=n=>inspectArticle({...article,variants:{},body:'<p>'+('x'.repeat(n))+'</p>'},article.targets)
  for(const n of [219,30001]){
    assert.deepEqual(length(n).allowed,['reddit','dingtalk'])
    assert.ok(length(n).blocked.some(item=>item.platform==='stackoverflow'&&item.message.includes('220')))
  }
  for(const n of [220,30000])assert.deepEqual(length(n).allowed,article.targets)
  assert.deepEqual(length(40001).allowed,['dingtalk'])
  const formula=inspectArticle({...article,variants:{},body:'<p>'+'x'.repeat(220)+' $v=d/t$</p>'},article.targets)
  assert.deepEqual(formula.changes.filter(item=>item.message.includes('LaTeX')).map(item=>item.platform),['stackoverflow','reddit'])
  assert.ok(report.changes.some(item=>item.platform==='dingtalk'&&item.message.includes('a _ b')))
  assert.ok(report.changes.some(item=>item.platform==='reddit'&&item.message.includes('HTTPS')))
  assert.ok(report.allowed.includes('reddit'))
  assert.ok(report.allowed.includes('dingtalk'))
})

test('a saved Reddit task with code shows its normal platform action without a second checklist',async t=>{
  const id='reddit-receipt-only'
  const {show,saveTask}=await setup(t,id)
  t.mock.method(globalThis,'fetch',()=>assert.fail('viewing a receipt must not fetch anything'))
  await saveTask({id,created:1,article:{id,title:'代码示例',targets:['reddit'],
    body:'<p>'+'文'.repeat(356)+'</p><pre><code>answer=42</code></pre>'},
    reddit:{state:'created',url:'https://www.reddit.com/r/example/submit/?draft=49b7200d-f11c-493a-8153-d121ffcdbfbf#linkgo-'+'a'.repeat(64)}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,1))
  assert.equal(document.querySelector('.delivery-status').textContent,'已存帖子草稿')
  assert.deepEqual([...document.querySelectorAll('.delivery-row button')].map(b=>b.textContent),['打开帖子草稿'])
  assert.equal(document.querySelector('.task-integrity,.integrity-report,.task-toggle,.delivery-diagnostics'),null)
  assert.doesNotMatch(document.body.textContent,/分发后完整性报告|复制完整报告|仅有保存回执|未逐项读回|非空白字符|待核对/)
})

test('only the post missing a picture offers a download and filtering never requests the source',async t=>{
  const id='picture-recovery-inline'
  const {show,saveTask}=await setup(t,id)
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    reply({platforms:['tencentdocs','reddit','csdn'],deliveryJobs:true,quietDelivery:true})
  }}}
  t.mock.method(globalThis,'fetch',()=>assert.fail('viewing the task may not fetch images'))
  const article={id:'original',title:'标题secret',body:'<p>原稿内容 $x$</p><img src="https://cdn.example.org/abc.png?token=secret">',
    targets:['tencentdocs','reddit','csdn'],excerpt:'私密简介'}
  await saveTask({id,created:1,article,
    tencentdocs:{state:'created',url:'https://docs.qq.com/doc/DTESTabcde012',integrity:{version:1,platform:'tencentdocs',title:'match'}},
    reddit:{state:'created',url:'https://www.reddit.com/r/example/submit/?draft=49b7200d-f11c-493a-8153-d121ffcdbfbf#linkgo-'+'c'.repeat(64),
      integrity:{version:1,platform:'reddit',body:'text',title:'match',images:'links',picturePlan:'p'}},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=12345',
      integrity:{version:1,platform:'csdn',title:'match',body:'markdown',images:'references',formulas:'source',excerpt:'match'}}})
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const saved=await readTasks(id)
  show('task')
  const rows=()=>[...document.querySelectorAll('.delivery-row')]
  await t.waitFor(()=>assert.equal(rows().length,3))
  assert.equal(document.querySelector('.task-integrity,.integrity-report'),null)
  assert.doesNotMatch(document.body.textContent,/分发后完整性报告|复制完整报告|仅有保存回执/)
  assert.deepEqual(rows().map(row=>row.textContent.includes('下载待补配图')),[false,true,false])
  assert.match(rows()[1].textContent,/配图待补.*待补配图 1/)
  assert.doesNotMatch(rows()[1].textContent,/原稿内容|私密简介|token=|cdn.example/)
  document.querySelector('.task-toggle').click()
  await t.waitFor(()=>assert.equal(rows().length,1))
  assert.match(rows()[0].textContent,/Reddit.*下载待补配图/)
  document.querySelector('.task-toggle').click()
  await t.waitFor(()=>assert.equal(rows().length,3))
  assert.ok(calls.every(type=>type==='capabilities'))
  assert.deepEqual(await readTasks(id),saved)
})

test('the platform list follows a late receipt and rejects stale evidence edits',async t=>{
  const id='report-refresh'
  const {show,saveTask}=await setup(t,id)
  const {saveTaskResult,readTasks}=await import('../../studio/src/tasks.ts')
  const {saveDetachedResult}=await import('../../studio/src/deliveryReceipts.ts')
  const article={id:'a',title:'标题',body:'<p>测试文字</p>',targets:['csdn','juejin']}
  const pending={state:'error',reason:'draftId',message:'草稿待确认'}
  const saved={state:'created',url:'https://juejin.cn/editor/drafts/22222',
    integrity:{version:1,platform:'juejin',title:'match',body:'markdown'}}
  await saveTask({id,created:1,article,csdn:pending,juejin:saved})
  const [task]=await readTasks(id)
  show('task')
  await t.waitFor(()=>assert.ok(document.querySelector('.task-toggle')))
  document.querySelector('.task-toggle').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,1))
  assert.match(document.querySelector('.delivery-row').textContent,/CSDN/)
  const receipt={url:'https://editor.csdn.net/md/?articleId=12345',integrity:{version:1,platform:'csdn',title:'match',body:'markdown'}}
  const result=await saveDetachedResult(task,'csdn',task.csdn,receipt)
  assert.equal(result.integrity.body,'markdown')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  assert.equal(document.querySelector('.task-toggle,.task-integrity'),null)
  assert.deepEqual([...document.querySelectorAll('.delivery-status')].map(s=>s.textContent),['已建稿','已建稿'])
  const downgraded={state:'created',url:result.url}
  assert.equal(await saveTaskResult({...task,csdn:{...downgraded,editorError:'stale'}},'csdn',downgraded),false)
  assert.equal((await readTasks(id))[0].csdn.integrity.body,'markdown')
})

test('content review and undo are local, scoped to a saved draft and never re-submit the task',async t=>{
  const id='manual-integrity'
  const {show,saveTask}=await setup(t,id)
  const {readTasks,saveTaskResult}=await import('../../studio/src/tasks.ts')
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    reply({platforms:['tencentdocs','csdn'],deliveryJobs:true,quietDelivery:true})
  }}}
  const article={id:'local',title:'格子比对',targets:['tencentdocs','csdn'],body:'<table><tr><td>A</td><td>B</td></tr></table>'}
  const proof={version:1,platform:'tencentdocs',title:'match',body:'text',tables:'changed',changedTable:1}
  const tencentdocs={state:'created',url:'https://docs.qq.com/doc/DTESTabcde012',integrity:proof}
  await saveTask({id,created:1,article,tencentdocs,csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=12345'}})
  const [initial]=await readTasks(id)
  show('task')
  const row=()=>document.querySelector('.delivery-row')
  const action=pattern=>[...row().querySelectorAll('button')].find(el=>pattern.test(el.textContent))
  await t.waitFor(()=>assert.ok(row()))
  assert.match(document.querySelector('.task-toggle')?.textContent||'',/只看需处理.*1/)
  assert.match(document.querySelector('.delivery-list .delivery-status').textContent,/表格待核对/)
  assert.doesNotMatch(document.querySelector('.delivery-list').textContent,/重试|再试一次/)
  await t.waitFor(()=>assert.ok(action(/标记已处理/)),{timeout:4000})
  assert.match(row().textContent,/第 1 张表格/)
  action(/标记已处理/).click()
  await t.waitFor(()=>assert.ok(action(/撤销处理标记/)))
  assert.equal(document.querySelector('.task-toggle'),null)
  assert.equal(row().querySelector('.delivery-status').textContent,'已保存')
  assert.doesNotMatch(row().textContent,/第 1 张表格/)
  const [reviewed]=await readTasks(id)
  assert.equal(reviewed.tencentdocs.contentReviewed,true)
  assert.deepEqual(reviewed.tencentdocs.integrity,proof)
  assert.deepEqual(reviewed.csdn,initial.csdn)
  assert.deepEqual(reviewed.article,initial.article)
  action(/撤销处理标记/).click()
  await t.waitFor(()=>assert.ok(action(/标记已处理/)))
  const [reset]=await readTasks(id)
  assert.deepEqual(reset.tencentdocs,tencentdocs)
  assert.ok(calls.every(type=>type==='capabilities'))
  // A late receipt for the same editor may contain a different discrepancy.
  // An action from the old window cannot resolve it on the author's behalf.
  const later={...tencentdocs,integrity:{...proof,tables:'cells',code:'changed',changedCode:1}}
  assert.equal(await saveTaskResult({...initial,tencentdocs:later},'tencentdocs',tencentdocs),true)
  assert.equal(await saveTaskResult({...initial,tencentdocs:reviewed.tencentdocs},'tencentdocs',tencentdocs),false)
  assert.deepEqual((await readTasks(id))[0].tencentdocs,later)
})

test('a document picture that changed position never asks the author to supply a missing picture',async t=>{
  const id='picture-offset-review'
  const {show,saveTask}=await setup(t,id)
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.type,'capabilities')
    reply({platforms:['tencentdocs','dingtalk','reddit'],deliveryJobs:true,quietDelivery:true})
  }}}
  const article={id:'private',title:'不应泄露',targets:['tencentdocs','dingtalk','reddit'],
    body:'<p>图文位置<img src="https://secret.example.org/file"><a href="https://secret.example.org/page">私密</a></p>'}
  const created=(platform,evidence)=>({state:'created',url:'https://docs.qq.com/doc/DTESTabcde012',
    integrity:{version:1,platform,title:'match',body:'text',...evidence}})
  await saveTask({id,created:1,article,
    tencentdocs:created('tencentdocs',{images:'loaded',imagePositions:'changed',changedImage:1}),
    dingtalk:{...created('dingtalk',{links:'changed',changedLink:1}),url:'https://alidocs.dingtalk.com/i/nodes/DTESTabcde012'},
    reddit:created('reddit',{images:'links',picturePlan:'p'})})
  show('task')
  await t.waitFor(()=>assert.ok(document.querySelector('.delivery-row')))
  assert.equal(document.querySelector('.delivery-list .delivery-status').textContent,'配图待核对')
  assert.equal(document.querySelector('.task-integrity'),null)
  assert.match(document.querySelector('.delivery-row').textContent,/第 1 处图片的位置/)
  assert.doesNotMatch(document.querySelector('.delivery-row').textContent,/下载待补配图/)
  const diagnostics=document.querySelector('.delivery-diagnostics pre').textContent
  assert.match(diagnostics,/腾讯文档 · 配图位置有变化/)
  assert.match(diagnostics,/钉钉文档 · 链接有差异/)
  assert.match(diagnostics,/Reddit · 配图待补/)
  assert.doesNotMatch(diagnostics,/腾讯文档 · 配图待补|secret|私密|不应泄露|https:/)
})

test('Notion can open a saved document to fix a content difference without declaring it finished or exposing the editor URL',async t=>{
  const id=crypto.randomUUID()
  const {show,saveTask}=await setup(t,id)
  const {notionRelay}=await import('../../studio/src/notionRelay.ts')
  const {readTasks,saveTaskResult}=await import('../../studio/src/tasks.ts')
  const relay=notionRelay(crypto.randomUUID()),updates=[]
  relay.taskId=id
  relay.update=value=>updates.push(value)
  t.after(()=>relay.close())
  await saveTask({id,created:1,article:{id:'a',title:'内部标题',targets:['tencentdocs','csdn'],body:'<pre>内部代码</pre>'},
    tencentdocs:{state:'created',url:'https://docs.qq.com/doc/DTESTabcde012',integrity:{version:1,platform:'tencentdocs',code:'changed'}},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=123'}})
  const [task]=await readTasks(id)
  show('task')
  await t.waitFor(()=>assert.ok(updates.length))
  const latest=()=>updates.at(-1)
  assert.match(latest().message,/已完成 1 \/ 2/)
  assert.deepEqual(latest().rows[0],{id:'tencentdocs',label:'待核对',open:true})
  const original=task.tencentdocs
  const reviewed={...original,contentReviewed:true}
  await saveTaskResult({...task,tencentdocs:reviewed},'tencentdocs',original)
  await t.waitFor(()=>assert.match(latest().message,/已保存 2 份草稿/))
  assert.deepEqual(latest().rows[0],{id:'tencentdocs',label:'已建稿',open:true})
  await saveTaskResult({...task,tencentdocs:{...original,editorError:'无法打开'}},'tencentdocs',reviewed)
  await t.waitFor(()=>assert.equal(latest().rows[0].open,false))
  assert.doesNotMatch(JSON.stringify(updates),/内部|https:|DTESTabcde012|代码|articleId/)
})

test('cover picker stores the actual image container and rejects login pages without replacing the current cover',async t=>{
  const {root}=await setup(t,'cover-format')
  const {CoverUpload}=await import('../../studio/src/CoverUpload.tsx')
  const {createElement}=studio('react')
  const writes=[],changed=[],previewed=[],closed=[]
  const cache={match:async()=>undefined,put:async(path,res)=>writes.push([path,res.headers.get('content-type')])}
  for(const [obj,key,value] of [
    [navigator,'serviceWorker',{controller:{scriptURL:location.origin+'/article-files.js'}}],
    [globalThis,'caches',{open:async()=>cache}],
    [globalThis,'Image',class{decode(){return Promise.resolve()}}]
  ]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  t.mock.method(URL,'createObjectURL',file=>{previewed.push(file.type);return 'blob:preview-'+previewed.length})
  t.mock.method(URL,'revokeObjectURL',url=>closed.push(url))
  const choose=async file=>{
    const input=document.querySelector('.cover-upload input')
    Object.defineProperty(input,'files',{value:[file],configurable:true})
    input.dispatchEvent(new window.Event('change',{bubbles:true}))
    await t.waitFor(()=>assert.equal(busy,false))
  }
  let busy
  root.render(createElement(CoverUpload,{cover:'/original.png',onChange:url=>changed.push(url),onBusy:value=>{busy=value}}))
  await t.waitFor(()=>assert.ok(document.querySelector('.cover-upload input')))
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
  await choose(new File([gif],'封面.png',{type:'image/png'}))
  assert.equal(changed.length,1)
  assert.equal(writes[0][1],'image/gif')
  await choose(new File([gif],'封面.gif',{type:''}))
  assert.equal(changed[1],changed[0])
  await choose(new File(['<html>sign-in</html>'],'拒绝.png',{type:'image/png'}))
  await t.waitFor(()=>assert.match(document.querySelector('.cover-upload [role=alert]')?.textContent??'',/图片/))
  assert.deepEqual(previewed,['image/gif','image/gif'])
  assert.deepEqual(closed,['blob:preview-1','blob:preview-2'])
  assert.equal(changed.length,2)
  assert.equal(writes.length,2)
})

test('grid dialog keeps pasted Markdown alignment, quoted multiline fields and undo before saving',async t=>{
  const {root}=await setup(t,'mixed-grid-tool')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock,blockChange}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const initial=openBlock('table','',{from:0,to:0})
  let value
  root.render(createElement(BlockDialog,{initial,close(){},save:b=>{value=blockChange('',b).changes.insert}}))
  const cell=where=>document.querySelector('[data-cell="'+where+'"]')
  const action=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  await t.waitFor(()=>assert.ok(cell('0-0')))
  function paste(where,text){
    const event=new w.Event('paste',{bubbles:true,cancelable:true})
    event.clipboardData={getData:()=>text}
    cell(where).dispatchEvent(event)
    assert.equal(event.defaultPrevented,true)
  }
  paste('0-0','| 时间 | 备注 |\n|:---|---:|\n| 早上 | 结果 |')
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'结果'))
  assert.equal(document.querySelectorAll('[data-cell]').length,4)
  paste('1-0','上午\t"第一行\r\n第二行"\r\n')
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'第一行<br>第二行'))
  document.querySelector('[aria-label="撤销表格操作"]').click()
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'结果'))
  paste('1-0','早上\t"甲\n乙"\n')
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'甲<br>乙'))
  action('预览').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.block-preview td[align=right] br')))
  assert.equal(document.querySelector('.block-preview td[align=left]').textContent,'早上')
  action('插入').click()
  assert.equal(value,'| 时间 | 备注 |\n| :--- | ---: |\n| 早上 | 甲<br>乙 |\n\n')
})

test('editing a probability in a table accepts a vertical bar and returns only escaped cell content',async t=>{
  const {root}=await setup(t,'math-grid-tool')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock,blockChange}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const original='| 概率 | 说明 |\n| --- | --- |\n| $P(A\\|B)$ | 备注 |'
  const pos=original.indexOf('P(A')
  const initial=openBlock('formula',original,{from:pos,to:pos})
  let saved
  root.render(createElement(BlockDialog,{initial,close(){},save:b=>{saved=blockChange(original,b).changes}}))
  await t.waitFor(()=>assert.equal(document.querySelector('textarea[aria-label="公式源码"]')?.value,'P(A|B)'))
  const area=document.querySelector('textarea[aria-label="公式源码"]')
  area.select()
  const event=new w.Event('paste',{bubbles:true,cancelable:true})
  event.clipboardData={getData:()=>'$$P(C|D)$$'}
  area.dispatchEvent(event)
  await t.waitFor(()=>assert.equal(area.value,'P(C|D)'))
  const action=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  assert.equal(action('独立公式').disabled,true)
  assert.equal(action('应用修改').disabled,false)
  action('应用修改').click()
  assert.equal(original.slice(0,saved.from)+saved.insert+original.slice(saved.to),original.replace('A\\|B','C\\|D'))
})

async function mountedTable(t){
  const {root}=await setup(t,'grid-history')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const initial=openBlock('table','',{from:0,to:0})
  const saved=[]
  root.render(createElement(BlockDialog,{initial,close(){},save:b=>saved.push(b)}))
  const cell=where=>document.querySelector('[data-cell="'+where+'"]')
  const tool=name=>document.querySelector('[aria-label="'+name+'"]')
  await t.waitFor(()=>assert.ok(cell('0-0')))
  function paste(where,text,html=''){
    cell(where).focus()
    const event=new w.Event('paste',{bubbles:true,cancelable:true})
    event.clipboardData={getData:type=>({'text/plain':text,'text/html':html})[type]||''}
    cell(where).dispatchEvent(event)
    assert.ok(event.defaultPrevented)
  }
  function type(where,text){
    const input=cell(where)
    input.focus()
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(input,text)
    input.dispatchEvent(new w.Event('input',{bubbles:true}))
  }
  function key(key,opts={}){
    const event=new w.KeyboardEvent('keydown',{key,...opts,bubbles:true,cancelable:true})
    document.activeElement.dispatchEvent(event)
    return event.defaultPrevented
  }
  return {cell,tool,paste,type,key,saved}
}

test('the table dialog undoes a run of typing before undoing a paste and restores focus on redo',async t=>{
  const {cell,tool,paste,type,key,saved}=await mountedTable(t)
  paste('0-0','项目\t数据\n甲\t1')
  await t.waitFor(()=>assert.equal(cell('1-1').value,'1'))
  type('1-1','12')
  await new Promise(r=>setImmediate(r))
  type('1-1','123')
  await new Promise(r=>setImmediate(r))
  tool('撤销表格操作').click()
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'1'))
  assert.equal(document.activeElement?.dataset.cell,'1-1')
  assert.equal(key('z',{ctrlKey:true}),true)
  await t.waitFor(()=>assert.equal(cell('0-0')?.value,''))
  assert.ok(cell('2-2'))
  assert.equal(key('Z',{metaKey:true,shiftKey:true}),true)
  await t.waitFor(()=>assert.equal(cell('0-0')?.value,'项目'))
  assert.ok(!cell('2-2'))
  tool('重做表格操作').click()
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'123'))
  assert.equal(document.activeElement?.dataset.cell,'1-1')
  assert.equal(key('z',{metaKey:true}),true)
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'1'))
  type('1-0','乙')
  await t.waitFor(()=>assert.ok(tool('重做表格操作').disabled))
  assert.equal(key('Enter',{ctrlKey:true}),true)
  assert.deepEqual(saved[0].grid.cells,[['项目','数据'],['乙','1']])
  assert.deepEqual(Object.keys(saved[0].grid).sort(),['align','cells'])
})

test('table cell navigation, alignment and row deletion keep a single reversible edit history',async t=>{
  const {cell,tool,type,key,saved}=await mountedTable(t)
  cell('1-1').focus()
  assert.equal(key('ArrowDown',{isComposing:true}),false)
  assert.equal(document.activeElement?.dataset.cell,'1-1')
  assert.equal(key('ArrowDown'),true)
  assert.equal(document.activeElement?.dataset.cell,'2-1')
  assert.equal(key('Enter',{shiftKey:true}),true)
  assert.equal(document.activeElement?.dataset.cell,'1-1')
  type('1-1','中间值')
  await new Promise(r=>setImmediate(r))
  assert.equal(key('Enter'),true)
  assert.equal(document.activeElement?.dataset.cell,'2-1')
  type('2-1','末尾值')
  await new Promise(r=>setImmediate(r))
  tool('右对齐').click()
  await t.waitFor(()=>assert.equal(cell('2-1').style.textAlign,'right'))
  tool('删除当前行').click()
  await t.waitFor(()=>assert.ok(!cell('2-1')))
  assert.equal(document.activeElement?.dataset.cell,'1-1')
  assert.equal(key('z',{ctrlKey:true,isComposing:true}),false)
  assert.equal(key('z',{ctrlKey:true}),true)
  await t.waitFor(()=>assert.equal(cell('2-1')?.value,'末尾值'))
  assert.equal(document.activeElement?.dataset.cell,'2-1')
  assert.equal(key('y',{ctrlKey:true}),true)
  await t.waitFor(()=>assert.ok(!cell('2-1')))
  assert.equal(key('Enter',{metaKey:true}),true)
  assert.equal(saved[0].grid.align[1],'right')
  assert.equal(saved[0].grid.cells[1][1],'中间值')
})

test('the code dialog indents selected lines without editing the next line or losing a backward selection',async t=>{
  const {root}=await setup(t,'code-indent')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock,blockChange}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const original='> 1. ~~~py\n>    if ok:\n>    run(42)\n>    log("通过")\n>    end()\n>    ~~~'
  const from=original.indexOf('log')
  const initial=openBlock('code',original,{from,to:from})
  let saved
  root.render(createElement(BlockDialog,{initial,close(){},save:block=>{saved=blockChange(original,block).changes}}))
  await t.waitFor(()=>assert.ok(document.querySelector('textarea')))
  const field=document.querySelector('textarea')
  const value=field.value
  const key=(key,opts={})=>{
    const event=new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...opts})
    field.dispatchEvent(event)
    return event.defaultPrevented
  }
  const start=value.indexOf('run'),end=value.indexOf('end')
  field.setSelectionRange(start,end,'backward')
  assert.equal(key('Tab',{isComposing:true}),false)
  assert.equal(key('Tab',{ctrlKey:true}),false)
  assert.equal(field.value,value)
  assert.equal(key('Tab'),true)
  await t.waitFor(()=>assert.equal(field.value,'if ok:\n    run(42)\n    log("通过")\nend()'))
  assert.deepEqual([field.selectionStart,field.selectionEnd,field.selectionDirection],[start,end+8,'backward'])
  assert.equal(key('Tab',{shiftKey:true}),true)
  await t.waitFor(()=>assert.equal(field.value,value))
  assert.deepEqual([field.selectionStart,field.selectionEnd],[start,end])
  field.setSelectionRange(0,0)
  assert.equal(key('Tab',{shiftKey:true}),false)
  field.setSelectionRange(start,start)
  assert.equal(key('Tab'),true)
  await t.waitFor(()=>assert.equal(field.selectionStart,start+4))
  assert.equal(key('Enter',{ctrlKey:true}),true)
  assert.equal(original.slice(0,saved.from)+saved.insert+original.slice(saved.to),original.replace('run','    run'))
})

test('pasting HTML cells in the table dialog preserves the selection and leaves invalid or merged grids untouched',async t=>{
  const {cell,tool,paste,key,saved}=await mountedTable(t)
  paste('0-0','剪贴板省略的纯文本','<table><tr><th>列名</th><th align="right">结果</th></tr>'+
    '<tr><td>甲旧乙</td><td><span data-tex="P(A|B)">公式</span></td></tr></table>')
  await t.waitFor(()=>assert.equal(cell('1-1')?.value,'$P(A|B)$'))
  assert.equal(document.querySelectorAll('[data-cell]').length,4)
  cell('1-0').focus()
  cell('1-0').setSelectionRange(1,2)
  paste('1-0','新','<td><strong>新</strong></td>')
  await t.waitFor(()=>assert.equal(cell('1-0')?.value,'甲**新**乙'))
  assert.equal(cell('1-0').selectionStart,6)
  assert.equal(cell('1-0').selectionEnd,6)
  paste('0-0','误覆盖\t数据\n后文\t尾','<table><tr><td colspan="2">合并</td></tr></table>')
  await t.waitFor(()=>assert.match(document.querySelector('.block-hint').textContent,/请直接粘贴到文章正文/))
  assert.equal(cell('0-0').value,'列名')
  assert.equal(cell('1-1').value,'$P(A|B)$')
  paste('0-0','不该粘贴\t隐藏内容','<table hidden><tr><td>隐私</td></tr></table>')
  await t.waitFor(()=>assert.match(document.querySelector('.block-hint').textContent,/隐藏/))
  assert.equal(cell('0-0').value,'列名')
  assert.equal(key('z',{ctrlKey:true}),true)
  await t.waitFor(()=>assert.equal(cell('1-0').value,'甲旧乙'))
  tool('重做表格操作').click()
  await t.waitFor(()=>assert.equal(cell('1-0').value,'甲**新**乙'))
  const action=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  action('预览').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.block-preview td[align=right] .article-formula')))
  assert.equal(document.querySelector('.block-preview td strong').textContent,'新')
  action('插入').click()
  assert.deepEqual(saved[0].grid.cells,[['列名','结果'],['甲**新**乙','$P(A|B)$']])
})
