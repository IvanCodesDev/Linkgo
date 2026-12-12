import assert from 'node:assert/strict'
import test from 'node:test'
import {IDBFactory,IDBObjectStore} from 'fake-indexeddb'
import {openWorkspace,DraftConflict} from '../../studio/src/workspace.ts'
import {reserveDelivery,saveTask,saveTaskResult,readTasks,cancelTask,readHistoryPage,deleteCancelledTasks,watchTasks} from '../../studio/src/tasks.ts'

const draft={id:'a',title:'测试稿',body:'<p>内容</p>',targets:['x'],cover:'/_linkgo/files/image/test'}
const legacy=()=>({active:'a',drafts:[structuredClone(draft)]})
const clean=body=>body
function reset(t){
  const original=globalThis.indexedDB
  globalThis.indexedDB=new IDBFactory()
  t.after(()=>{globalThis.indexedDB=original})
}

test('workspace migration is atomic, survives fast edits and never restores deleted legacy drafts',async t=>{
  reset(t)
  await assert.rejects(openWorkspace(()=>{throw new Error('invalid')},clean),/invalid/)
  let imported=0
  const open=()=>openWorkspace(()=>{imported++;return legacy()},clean)
  const [first,second]=await Promise.all([open(),open()])
  assert.equal(imported,1)
  assert.deepEqual(first.drafts,[draft])
  const edited={...draft,markdown:'x'.repeat(5300000)}
  await Promise.all([first.commit([{...draft,title:'a'}],'a'),first.commit([edited],'a')])
  await assert.rejects(second.commit([{...draft,title:'stale'}],'a'),DraftConflict)
  await assert.rejects(second.commit([],'','a'),DraftConflict)
  const reopened=await open()
  assert.equal(reopened.drafts[0].markdown.length,5300000)
  await first.commit([],'','a')
  await assert.rejects(reopened.commit([{...draft,title:'stale'}],'a'),DraftConflict)
  const empty=await open()
  assert.equal(imported,1)
  assert.deepEqual(empty.drafts,[])
  for(const session of [first,second,reopened,empty])session.close()
})

test('a burst of edits behind a running write persists only the newest queued snapshot',async t=>{
  reset(t)
  const session=await openWorkspace(legacy,clean)
  const written=[]
  const put=IDBObjectStore.prototype.put
  t.mock.method(IDBObjectStore.prototype,'put',function(value,...args){
    if(this.name==='drafts')written.push(value.draft.title)
    return put.call(this,value,...args)
  })
  const first=session.commit([{...draft,title:'first'}],'a')
  await Promise.resolve()
  const updates=Array.from({length:100},(_,i)=>session.commit([{...draft,title:String(i),markdown:'正文'+i}],'a'))
  await Promise.all([first,...updates])
  assert.deepEqual(written,['first','99'])
  const reopened=await openWorkspace(legacy,clean)
  assert.equal(reopened.drafts[0].markdown,'正文99')
  session.close()
  reopened.close()
})

test('imports observe prior edits and stale queued saves all report conflict',async t=>{
  reset(t)
  const first=await openWorkspace(legacy,clean)
  const stale=await openWorkspace(legacy,clean)
  const source={...draft,source:{platform:'markdown'},markdown:'待导入内容'}
  const before=first.commit([source],'a')
  const imported=first.importDraft({...source,id:'other'},new AbortController().signal)
  const after=first.commit([{...source,markdown:'编辑后'}],'a')
  assert.equal((await imported).id,'a')
  await Promise.all([before,after])
  const saves=[1,2,3].map(i=>stale.commit([{...draft,title:String(i)}],'a'))
  await Promise.all(saves.map(save=>assert.rejects(save,DraftConflict)))
  const reopened=await openWorkspace(legacy,clean)
  assert.equal(reopened.drafts.length,1)
  assert.equal(reopened.drafts[0].markdown,'编辑后')
  for(const tab of [first,stale,reopened])tab.close()
})

test('concurrent windows edit different articles without overwriting the library',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({drafts:[{...draft},{...draft,id:'b'}],active:'a'}),clean)
  const a=await open(),b=await open()
  await Promise.all([
    a.commit([{...draft,title:'left'},a.drafts[1]],'a'),
    b.commit([b.drafts[0],{...draft,id:'b',title:'right'}],'b')
  ])
  const after=await open()
  assert.deepEqual(after.drafts.map(article=>article.title),['left','right'])
  for(const session of [a,b,after])session.close()
})

test('an import in a second tab becomes editable in the first without replacing its active draft',async t=>{
  reset(t)
  const first=await openWorkspace(legacy,clean),second=await openWorkspace(legacy,clean)
  const added={...draft,id:'source-sample',title:'导入文章'}
  await second.commit([added],added.id)
  const read=await first.readAdded(added.id)
  assert.deepEqual(read,added)
  assert.equal(await first.readAdded(added.id),undefined)
  assert.equal(first.active,'a')
  await first.commit([{...read,title:'已编辑'},first.drafts[0]],first.active)
  await assert.rejects(second.commit([{...added,title:'其他窗口的旧稿'}],added.id),DraftConflict)
  const after=await openWorkspace(legacy,clean)
  assert.deepEqual(after.drafts.map(d=>d.title),['测试稿','已编辑'])
  for(const session of [first,second,after])session.close()
})

test('imports from simultaneous tabs share an unchanged draft without overwriting a subsequent edit',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({drafts:[],active:''}),clean)
  const tabs=await Promise.all([open(),open(),open()])
  const signal=new AbortController().signal
  const sample={...draft,source:{platform:'markdown'},markdown:'正文',targets:[]}
  const imported=await Promise.all(tabs.map((tab,i)=>tab.importDraft({...sample,id:'source-'+i},signal)))
  assert.equal(new Set(imported.map(row=>row.id)).size,1)
  const first=imported[0]
  assert.equal((await tabs[0].importDraft({...sample,id:'source-copy'},signal)).id,first.id)
  await tabs[0].commit([{...first,markdown:'已修改',body:'<p>已修改</p>'}],first.id)
  const fresh=await tabs[1].importDraft({...sample,id:'source-restored'},signal)
  assert.notEqual(fresh.id,first.id)
  const csdn={...sample,id:'source-web',source:{platform:'csdn',url:'https://blog.csdn.net/me/article/details/123'}}
  await tabs[1].importDraft(csdn,signal)
  assert.equal((await tabs[2].importDraft({...csdn,id:'source-web-2'},signal)).id,csdn.id)
  await tabs[1].commit([],fresh.id,csdn.id)
  const added=await tabs[2].importDraft({...csdn,id:'source-web-3'},signal)
  assert.equal(added.id,'source-web-3')
  await assert.rejects(tabs[0].importDraft({...sample,id:'source-aborted'},AbortSignal.abort()),{name:'AbortError'})
  const final=await open()
  assert.equal(final.drafts.length,3)
  assert.equal(final.drafts.find(d=>d.id===first.id).markdown,'已修改')
  assert.equal(final.active,added.id)
  for(const tab of [...tabs,final])tab.close()
})

test('simultaneous distribution reserves one task across windows, including reordered and overlapping targets',async t=>{
  reset(t)
  const results=await Promise.all(Array.from({length:8},(_,i)=>reserveDelivery({...draft,modified:i},i%2?['x','juejin']:['juejin','x','x'])))
  const created=results.filter(r=>r.task)
  assert.equal(created.length,1)
  const id=created[0].task.id
  for(const {existing} of results.filter(r=>!r.task)){
    assert.equal(existing.length,2)
    assert.ok(existing.every(e=>e.id===id&&e.state==='sending'))
  }
  const {existing}=await reserveDelivery(draft,['x','douyin'])
  assert.deepEqual(existing,[{platform:'x',id,state:'sending'}])
  assert.ok((await reserveDelivery(draft,['x'],existing)).existing)
  assert.ok((await reserveDelivery(draft,['douyin'])).task)
  assert.equal((await readTasks()).length,2)
  for(const update of [{cover:'new'},{title:'different'},{excerpt:'edited'},{body:'new'},{markdown:'indented'}]){
    assert.ok((await reserveDelivery({...draft,...update},['x'])).task)
  }
})

test('a v1 receipt survives upgrade and another draft needs fresh, single-use confirmation',async t=>{
  reset(t)
  await new Promise((resolve,reject)=>{
    const req=indexedDB.open('linkgo.studio.tasks',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('tasks',{keyPath:'id'})
      .add({id:'v1',created:1,article:draft,x:{state:'created',url:'https://x.com/compose/articles/edit/1'}})
    req.onsuccess=()=>{req.result.close();resolve()}
    req.onerror=()=>reject(req.error)
  })
  const {existing}=await reserveDelivery(draft,['x'])
  assert.equal(existing[0].id,'v1')
  const answers=await Promise.all([reserveDelivery(draft,['x'],existing),reserveDelivery(draft,['x'],existing)])
  assert.equal(answers.filter(result=>result.task).length,1)
  assert.equal((await readTasks()).length,2)
  await saveTask({id:'never-started',created:2,article:draft,csdn:{state:'sending'}})
  await cancelTask('never-started')
  assert.ok((await reserveDelivery(draft,['csdn'])).task)
})

test('two retry buttons claim one attempt and late errors cannot erase a successful receipt',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const initial={id:'test',created:2,article:draft,x:{state:'error',message:'offline'}}
  await saveTask(initial)
  await saveTask({...initial,id:'other'})
  const attempt={...initial,x:{state:'sending'}}
  const results=await Promise.all([saveTaskResult(attempt,'x','error'),saveTaskResult(attempt,'x','error')])
  assert.equal(results.filter(Boolean).length,1)
  const receipt={...initial,x:{state:'created',mediaId:'x-test'}}
  assert.equal(await saveTaskResult(receipt,'x'),true)
  assert.equal(await saveTaskResult(initial,'x'),false)
  assert.equal(await saveTaskResult(attempt,'x','error'),false)
  assert.deepEqual(await readTasks(initial.id),[receipt])
})

async function legacyTasks(rows){
  await new Promise((resolve,reject)=>{
    const open=indexedDB.open('linkgo.studio.tasks',2)
    open.onupgradeneeded=()=>{
      const store=open.result.createObjectStore('tasks',{keyPath:'id'})
      store.createIndex('snapshot','snapshot')
      store.createIndex('article','article.id')
      for(const row of rows)store.add(row)
    }
    open.onsuccess=()=>{open.result.close();resolve()}
    open.onerror=()=>reject(open.error)
  })
}

test('v2 migration keeps complete snapshots and old Baijiahao receipts out of page payloads',async t=>{
  reset(t)
  const article={...draft,markdown:'## 标题\n\n'+('正文'.repeat(120000)),excerpt:'摘要',targets:['baijiahao']}
  const old={id:'v2',created:10,article,snapshot:'digest',baijiahao:{state:'error',message:'百家号未确认保存，请先核对平台草稿箱。草稿编号 123456。待核对'}}
  await legacyTasks([old,{id:'other',created:9,article:draft,cancelledAt:15}])
  const history=await readHistoryPage(1)
  assert.equal(history.total,2)
  assert.deepEqual(history.rows[0].article,{id:'a',title:'测试稿',targets:['baijiahao']})
  assert.equal(history.rows[0].hasCover,true)
  assert.equal(history.rows[0].baijiahao.state,'created')
  assert.equal(history.rows[0].baijiahao.coverPlacement,'firstImage')
  assert.deepEqual((await readTasks('v2'))[0].article,article)
  assert.deepEqual((await readHistoryPage('cleanup')).rows.map(row=>row.id),['other'])
})

test('aborted migration rolls back all v2 records and the next open can retry',async t=>{
  reset(t)
  const rows=[1,2,3].map(i=>({id:'v2-'+i,created:i,article:{...draft,body:'原稿'+i},snapshot:'hash'+i,x:{state:'created',mediaId:String(i)}}))
  await legacyTasks(rows)
  const add=IDBObjectStore.prototype.add
  const fault=t.mock.method(IDBObjectStore.prototype,'add',function(value,key){
    const request=add.call(this,value,key)
    if(this.name==='articles'&&key==='v2-2'){
      request.addEventListener('success',()=>this.transaction.abort())
    }
    return request
  })
  await assert.rejects(readHistoryPage(1),{name:'AbortError'})
  fault.mock.restore()
  const original=await new Promise((resolve,reject)=>{
    const open=indexedDB.open('linkgo.studio.tasks',2)
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const db=open.result
      const request=db.transaction('tasks').objectStore('tasks').getAll()
      request.onsuccess=()=>{db.close();resolve(request.result)}
      request.onerror=()=>reject(request.error)
    }
  })
  assert.deepEqual(original,rows)
  assert.deepEqual(await readTasks(),rows.slice().reverse())
})

test('history reads six summaries, skips snapshots on receipt updates and cleans only cancelled pairs',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const rows=Array.from({length:13},(_,i)=>({
    id:'row'+String(i).padStart(2,'0'),created:Math.floor(i/2),article:{...draft,title:'稿件'+i},
    x:{state:'sending'}
  }))
  for(const task of rows)await saveTask(task)
  const reads=[]
  for(const name of ['get','getAll','put','add','openCursor']){
    const original=IDBObjectStore.prototype[name]
    t.mock.method(IDBObjectStore.prototype,name,function(...args){
      if(this.name==='articles')reads.push(name)
      return original.apply(this,args)
    })
  }
  const pages=await Promise.all([readHistoryPage(1),readHistoryPage(2),readHistoryPage(3)])
  assert.deepEqual(pages.map(p=>p.rows.length),[6,6,1])
  assert.deepEqual(pages.flatMap(p=>p.rows.map(row=>row.id)),rows.map(row=>row.id).reverse())
  assert.equal((await readHistoryPage(999)).page,3)
  assert.deepEqual(reads,[])
  const [opened]=await readTasks('row12')
  assert.deepEqual(reads,['get'])
  const receipt={state:'created',mediaId:'test'}
  await saveTaskResult({...opened,x:receipt},'x','sending')
  const [fresh]=await readTasks('row12',opened)
  assert.equal(fresh.article,opened.article)
  assert.deepEqual(fresh.x,receipt)
  assert.deepEqual((await readHistoryPage(1)).rows[0].x,receipt)
  assert.deepEqual(reads,['get'])
  await cancelTask('row00')
  await deleteCancelledTasks(['row00','row12'])
  const last=await readHistoryPage(3)
  assert.equal(last.total,12)
  assert.equal(last.page,2)
  assert.equal((await readHistoryPage('cleanup')).rows.length,0)
  assert.deepEqual(await readTasks('row00'),[])
  assert.deepEqual((await readTasks('row12'))[0].article,opened.article)
  // Reusing the deleted test key would fail if the original snapshot survived.
  await saveTask(rows[0])
})

test('two live views receive only committed task IDs, including creation and removal',{timeout:5000},async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  const messages=[[],[]]
  const done=messages.map(list=>new Promise(resolve=>{
    const stop=watchTasks(change=>{
      list.push(change)
      if(list.length===4)resolve()
    })
    t.after(stop)
  }))
  t.after(()=>{delete globalThis.window})
  const task={id:'shared',article:draft,created:2}
  await saveTask(task)
  await saveTaskResult({...task,x:{state:'error',message:'check'}},'x')
  await cancelTask(task.id)
  await deleteCancelledTasks([task.id])
  await Promise.all(done)
  for(const list of messages){
    assert.deepEqual(list,[false,true,false,false].map(receiptOnly=>({ids:['shared'],receiptOnly})))
  }
})
