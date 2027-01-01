import assert from 'node:assert/strict'
import test from 'node:test'
import {IDBFactory,IDBIndex,IDBObjectStore,IDBKeyRange} from 'fake-indexeddb'
import {applyRecoveries,openWorkspace,openWorkspaceDatabase,DraftConflict} from '../../studio/src/workspace.ts'
import {canCancelTask,canVerifyResult,preparingDelivery,reserveDelivery,saveTask,saveTaskResult,readTasks,cancelTask,readHistoryPage,deleteCancelledTasks,watchTasks} from '../../studio/src/tasks.ts'

const draft={id:'a',title:'测试稿',body:'<p>内容</p>',targets:['x'],cover:'/_linkgo/files/image/test'}
const legacy=()=>({active:'a',drafts:[structuredClone(draft)]})
const clean=body=>body

test('Juejin legacy HTTP 403 receipts requesting verification are not treated as a fresh send',()=>{
  assert.equal(canVerifyResult('juejin',{state:'error',message:'掘金保存请求失败（HTTP 403），请核对草稿箱'}),true)
  assert.equal(canVerifyResult('juejin',{state:'error',message:'掘金拒绝保存草稿：没有创作权限'}),false)
})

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

test('large workspaces clean only accessed bodies, cache sanitized results and release deleted rows',async t=>{
  reset(t)
  const drafts=Array.from({length:300},(_,i)=>({...draft,id:'d'+i,body:'unsafe'+i,title:'文章'+i}))
  let calls=0
  const workspace=await openWorkspace(()=>({drafts,active:'d0'}),body=>{calls++;return body.replace('unsafe','safe')})
  t.after(()=>workspace.close())
  const snapshot=workspace.drafts
  assert.equal(snapshot.filter(d=>d.title.includes('文章')).length,300)
  await workspace.autosave(snapshot,'d0')
  assert.equal(calls,0)
  assert.equal(snapshot[0].body,'safe0')
  assert.equal(JSON.parse(JSON.stringify(snapshot[0])).body,'safe0')
  assert.equal({...snapshot[1]}.body,'safe1')
  assert.equal(structuredClone(snapshot[2]).body,'safe2')
  assert.equal(calls,3)
  await workspace.commit([{...snapshot[0],body:'edited'}],'d0')
  assert.equal(workspace.drafts[0].body,'edited')
  await workspace.commit([],'d0','d299')
  assert.equal(workspace.drafts.length,299)
  assert.equal(calls,3)
})

test('full backups include remote changes without acknowledging them in the stale editor',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({active:'a',drafts:[draft,{...draft,id:'b'}]}),s=>s.replace('unsafe','safe'))
  const first=await open(),second=await open()
  t.after(()=>{first.close();second.close()})
  const rows=first.drafts
  const signal=new AbortController().signal
  const edit={...draft,body:'<p>unsafe</p>',title:'其他窗口的新内容'}
  await second.commit([edit,{...draft,id:'c'}],'c','b')
  const all=await first.backupSnapshot(rows,true,signal)
  assert.deepEqual(all.map(item=>item.id),['a','c'])
  assert.equal(all[0].title,edit.title)
  assert.equal(all[0].body,'<p>safe</p>')
  assert.equal(first.drafts[0],rows[0])
  await assert.rejects(first.backupSnapshot([rows[0]],false,signal),/重新选择/)
  await assert.rejects(first.backupSnapshot([rows[1]],false,signal),/重新选择/)
  const [recovery]=await first.autosave([{...rows[0],title:'旧页继续编辑'}],'a')
  assert.equal(recovery.original.title,edit.title)
  assert.equal(recovery.copy.title,'旧页继续编辑')
})

test('selected backups wait for pending saves, retain ordering and read only the requested records',async t=>{
  reset(t)
  const tab=await openWorkspace(legacy,clean)
  t.after(()=>tab.close())
  const signal=new AbortController().signal
  const added={...draft,id:'new'}
  const edited={...tab.drafts[0],title:'刚刚修改'}
  const save=tab.autosave([edited,added,{...draft,id:'skip'}],'a')
  const first=tab.backupSnapshot([added,edited],false,signal)
  await save
  assert.deepEqual(await first,[added,edited])
  const reads=[]
  const get=IDBObjectStore.prototype.get
  t.mock.method(IDBObjectStore.prototype,'get',function(id){
    reads.push(id)
    return get.call(this,id)
  })
  assert.deepEqual(await tab.backupSnapshot([added],false,signal),[added])
  assert.deepEqual(reads,['new'])
  await assert.rejects(tab.backupSnapshot([{...edited,title:'写入失败'}],true,signal),/尚未保存/)
  const job=new AbortController()
  const cursor=IDBObjectStore.prototype.openCursor
  t.mock.method(IDBObjectStore.prototype,'openCursor',function(...args){
    const result=cursor.apply(this,args)
    queueMicrotask(()=>job.abort())
    return result
  })
  await assert.rejects(tab.backupSnapshot(tab.drafts,true,job.signal),{name:'AbortError'})
  assert.deepEqual(await tab.backupSnapshot([added,edited],false,signal),[added,edited])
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

test('Markdown imports across windows distinguish excerpt-only versions without duplicating identical files',async t=>{
  reset(t)
  const init=()=>({active:'a',drafts:[{...draft,source:{platform:'markdown'},markdown:'正文'}]})
  const first=await openWorkspace(init,clean),second=await openWorkspace(init,clean)
  const {signal}=new AbortController()
  const version={...first.drafts[0],id:'b',excerpt:'来自文件'}
  const [one,two]=await Promise.all([first.importDraft(version,signal),second.importDraft({...version,id:'c'},signal)])
  assert.notEqual(one.id,'a')
  assert.equal(one.id,two.id)
  const changed=await first.importDraft({...version,id:'d',excerpt:'不同的简介'},signal)
  assert.equal(changed.id,'d')
  assert.equal((await second.importDraft({...version,id:'e',excerpt:''},signal)).id,'a')
  const reopened=await openWorkspace(init,clean)
  assert.deepEqual(reopened.drafts.map(row=>row.excerpt||'').sort(),['','不同的简介','来自文件'])
  for(const tab of [first,second,reopened])tab.close()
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

async function activeKey(){
  const db=await openWorkspaceDatabase()
  try{
    return await new Promise((resolve,reject)=>{
      const read=db.transaction('meta').objectStore('meta').get('active')
      read.onsuccess=()=>resolve(read.result)
      read.onerror=()=>reject(read.error)
    })
  }finally{db.close()}
}

test('deleting a background draft also moves the shared pointer when another tab had selected it',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({drafts:['a','b','c'].map(id=>({...draft,id})),active:'b'}),clean)
  const library=await open(),editor=await open()
  await editor.autosave(editor.drafts,'c')
  assert.equal(await activeKey(),'c')
  await library.commit([],'b','c')
  assert.equal(await activeKey(),'b')
  // Visiting the stale tab must not reselect the deleted row or delete
  // its in-memory text. A later real edit still gets a conflict copy.
  await editor.autosave(editor.drafts,'a')
  await editor.autosave(editor.drafts,'c')
  assert.equal(await activeKey(),'a')
  const [change]=await editor.autosave([{...editor.drafts[2],title:'保留未保存的输入'}],'c')
  assert.equal(await activeKey(),change.copy.id)
  const fresh=await open()
  assert.equal(fresh.drafts.find(row=>row.id===fresh.active).title,'保留未保存的输入')
  assert.ok(!fresh.drafts.some(row=>row.id==='c'))
  for(const tab of [library,editor,fresh])tab.close()
})

test('removing the last visible draft in a suspended tab retains a newer import as active',async t=>{
  reset(t)
  const first=await openWorkspace(legacy,clean),second=await openWorkspace(legacy,clean)
  const added={...draft,id:'source-new',source:{platform:'markdown'},markdown:'新文章'}
  await second.importDraft(added,new AbortController().signal)
  await first.commit([],'','a')
  assert.equal(await activeKey(),added.id)
  const after=await openWorkspace(legacy,clean)
  assert.equal(after.active,added.id)
  assert.deepEqual(after.drafts,[added])
  for(const tab of [first,second,after])tab.close()
})

test('restoring from a stale selection never leaves a deleted ID as the resume target',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({drafts:['a','b','c'].map(id=>({...draft,id})),active:'a'}),clean)
  const library=await open(),editor=await open()
  await editor.commit([],'c','b')
  const copy={...draft,id:crypto.randomUUID(),recovered:true}
  await library.restoreCopies([copy],'b')
  assert.equal(await activeKey(),'c')
  await editor.commit([],'a','c')
  await library.commit([],'c','a')
  assert.equal(await activeKey(),copy.id)
  const after=await open()
  assert.deepEqual(after.drafts,[copy])
  for(const tab of [library,editor,after])tab.close()
})

test('the first restored copy becomes active after a different tab cleared the library',async t=>{
  reset(t)
  const library=await openWorkspace(legacy,clean),editor=await openWorkspace(legacy,clean)
  await editor.commit([],'','a')
  const copies=Array.from({length:2},()=>({...draft,id:crypto.randomUUID(),recovered:true}))
  await library.restoreCopies(copies,'a')
  assert.equal(await activeKey(),copies[0].id)
  const after=await openWorkspace(legacy,clean)
  assert.equal(after.active,copies[0].id)
  for(const tab of [library,editor,after])tab.close()
})

test('startup repairs a retired active key using the latest edit without eagerly cleaning bodies',async t=>{
  reset(t)
  const before=await openWorkspace(()=>({drafts:[{...draft,modified:1},{...draft,id:'b',modified:2}],active:'a'}),clean)
  before.close()
  const db=await openWorkspaceDatabase()
  const tx=db.transaction('meta','readwrite')
  tx.objectStore('meta').put('missing','active')
  await new Promise(resolve=>{tx.oncomplete=resolve})
  db.close()
  const after=await openWorkspace(()=>assert.fail(),()=>assert.fail('eager body access'))
  assert.equal(after.active,'b')
  assert.equal(await activeKey(),'b')
  after.close()
})

test('autosave preserves both versions, saves unrelated edits and resumes the active copy',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({drafts:[{...draft},{...draft,id:'b'}],active:'b'}),clean)
  const first=await open(),second=await open()
  const remote={...first.drafts[0],title:'另一窗口',markdown:'另一版本'}
  await first.commit([remote],'a')
  const local={...second.drafts[0],markdown:'## 本地',excerpt:'本地摘要',source:{platform:'markdown'}}
  const other={...second.drafts[1],title:'同时修改'}
  const changes=await second.autosave([local,other],'a')
  assert.equal(changes.length,1)
  const {copy,original}=changes[0]
  assert.deepEqual(original,remote)
  assert.notEqual(copy.id,'a')
  assert.deepEqual(copy,{...local,id:copy.id,recovered:true})
  const reopened=await open()
  assert.equal(reopened.active,copy.id)
  assert.deepEqual(reopened.drafts.find(d=>d.id==='b'),other)
  assert.deepEqual(reopened.drafts.find(d=>d.id===copy.id),copy)
  const updated=applyRecoveries([{...local,cover:'new-cover'},other],changes)
  assert.deepEqual(updated,[{...copy,cover:'new-cover'},original,other])
  assert.deepEqual(await second.autosave(updated,copy.id),[])
  const after=await open()
  assert.equal(after.drafts.length,3)
  assert.deepEqual(after.drafts.find(d=>d.id==='a'),remote)
  assert.equal(after.drafts.find(d=>d.id===copy.id).cover,'new-cover')
  for(const tab of [first,second,reopened,after])tab.close()
})

test('queued keystrokes after a remote delete produce one copy and never resurrect the original',async t=>{
  reset(t)
  const open=()=>openWorkspace(legacy,clean)
  const first=await open(),second=await open()
  await first.commit([],'','a')
  const start=second.autosave([{...draft,markdown:'手'}],'a')
  await Promise.resolve()
  const latest={...draft,markdown:'手稿'}
  const queued=second.autosave([latest],'a')
  const [result]=await start
  const changes=await queued
  assert.equal(result.original,undefined)
  assert.equal(changes[0].copy.id,result.copy.id)
  assert.equal(changes[0].copy.markdown,'手稿')
  await assert.rejects(second.commit([],'','a'),DraftConflict)
  const next=applyRecoveries([latest],changes)
  await second.autosave(next,result.copy.id)
  assert.deepEqual(second.drafts,next)
  assert.deepEqual(await second.backupSnapshot(second.drafts,true,new AbortController().signal),next)
  const after=await open()
  assert.deepEqual(after.drafts,next)
  assert.equal(after.active,result.copy.id)
  for(const tab of [first,second,after])tab.close()
})

test('a failed copy transaction leaves revisions intact for a storage retry',async t=>{
  reset(t)
  const open=()=>openWorkspace(legacy,clean)
  const first=await open(),second=await open()
  await first.commit([{...draft,title:'新标题'}],'a')
  const add=IDBObjectStore.prototype.add
  const failure=t.mock.method(IDBObjectStore.prototype,'add',function(row,...args){
    if(this.name==='drafts'&&row.draft.recovered)this.transaction.abort()
    else return add.call(this,row,...args)
  })
  const edits=[{...draft,markdown:'本地编辑'},{...draft,id:'b'}]
  await assert.rejects(second.autosave(edits,'b'))
  failure.mock.restore()
  const before=await open()
  assert.equal(before.drafts.length,1)
  assert.equal(before.active,'a')
  const [result]=await second.autosave(edits,'b')
  const after=await open()
  assert.equal(after.active,'b')
  assert.equal(after.drafts.length,3)
  assert.equal(after.drafts.find(d=>d.id===result.copy.id).markdown,'本地编辑')
  assert.equal(after.drafts.find(d=>d.id==='a').title,'新标题')
  for(const tab of [first,second,before,after])tab.close()
})

test('an autosave queued behind a local deletion cannot restore the deleted draft',async t=>{
  reset(t)
  const first=await openWorkspace(legacy,clean)
  const removed=first.commit([],'','a')
  const added={...draft,id:'source-added'}
  const saved=first.autosave([added,...first.drafts],added.id)
  await Promise.all([removed,saved])
  const after=await openWorkspace(legacy,clean)
  assert.deepEqual(after.drafts,[added])
  first.close()
  after.close()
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

test('version and conflict copies appear in other open libraries once without broadcasting edits or blank editors',async t=>{
  reset(t)
  const open=()=>openWorkspace(legacy,clean)
  const [first,second]=await Promise.all([open(),open()])
  const observer=new BroadcastChannel('linkgo-imports')
  const received=[],notices=[]
  observer.onmessage=event=>notices.push(event.data)
  const stop=first.watchAdded(rows=>received.push(...rows),()=>assert.fail('watch failed'))
  t.after(()=>{stop();observer.close();first.close();second.close()})
  const mine={...first.drafts[0],title:'保留我在本页的当前草稿'}
  await first.autosave([mine],mine.id)
  const newDraft={...draft,id:crypto.randomUUID(),title:'从版本历史恢复的稿件',recovered:true}
  const blank={id:crypto.randomUUID(),title:'',body:'',targets:[]}
  const [recovery]=await second.autosave([blank,newDraft,{...draft,title:'并行修改'}],newDraft.id)
  await t.waitFor(()=>assert.equal(received.length,2))
  assert.deepEqual(received.map(row=>row.id).sort(),[newDraft.id,recovery.copy.id].sort())
  assert.equal(first.drafts.find(d=>d.id===mine.id),mine)
  const changed={...newDraft,title:'修改正文后不应覆盖其他窗口本地内容'}
  await second.autosave([changed,recovery.copy,recovery.original],newDraft.id)
  const next={...newDraft,id:crypto.randomUUID(),title:'下一篇'}
  await second.autosave([next,changed,recovery.copy,recovery.original],next.id)
  await t.waitFor(()=>assert.equal(received.length,3))
  assert.equal(notices.length,2)
  assert.deepEqual(notices.flat().sort(),[newDraft.id,recovery.copy.id,next.id].sort())
  assert.equal(first.drafts.find(d=>d.id===newDraft.id).title,newDraft.title)
})

test('restored batches reach a second tab once by ID, retaining the active editor and protecting new revisions',async t=>{
  reset(t)
  const first=await openWorkspace(legacy,clean),second=await openWorkspace(legacy,clean)
  t.after(()=>{first.close();second.close()})
  const received=[]
  const stop=first.watchAdded(rows=>received.push(rows),()=>assert.fail('batch notification failed'))
  t.after(stop)
  const observer=new BroadcastChannel('linkgo-imports')
  const notices=[]
  observer.onmessage=event=>notices.push(event.data)
  t.after(()=>observer.close())
  const copies=Array.from({length:130},(_,i)=>({...draft,id:crypto.randomUUID(),title:'恢复草稿'+i,recovered:true}))
  const editing={...first.drafts[0],body:'只保留此窗口的编辑'}
  await first.autosave([editing],'a')
  await second.restoreCopies(copies,'a')
  await t.waitFor(()=>assert.equal(received.length,1))
  assert.deepEqual(notices,[copies.map(d=>d.id)])
  assert.equal(received[0].length,copies.length)
  assert.equal(first.active,'a')
  assert.equal(first.drafts[0],editing)
  assert.deepEqual(received[0][129],copies[129])
  assert.equal(await first.readAdded(copies[12].id),undefined)
  await first.commit([{...received[0][12],title:'新标题'}],'a')
  await assert.rejects(second.commit([ {...copies[12],title:'旧稿'} ],'a'),DraftConflict)
  await assert.rejects(second.restoreCopies([draft],'a'),DraftConflict)
  const same={...draft,id:crypto.randomUUID()}
  await assert.rejects(second.restoreCopies([same,same],'a'),DraftConflict)
  const final=await openWorkspace(legacy,clean)
  assert.equal(final.drafts.length,131)
  assert.equal(final.drafts.find(d=>d.id===copies[12].id).title,'新标题')
  assert.equal(final.drafts.find(d=>d.id==='a').body,editing.body)
  final.close()
})

test('a suspended library catches missed additions by key without replacing an active edit',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  globalThis.document=new EventTarget()
  document.visibilityState='hidden'
  const original=globalThis.BroadcastChannel
  globalThis.BroadcastChannel=undefined
  const first=await openWorkspace(legacy,clean),second=await openWorkspace(legacy,clean)
  const additions=[]
  const stop=first.watchAdded(rows=>additions.push(...rows),()=>assert.fail('unexpected read error'))
  t.after(()=>{
    stop()
    first.close()
    second.close()
    globalThis.BroadcastChannel=original
    delete globalThis.window
    delete globalThis.document
  })
  const before=first.drafts[0]
  const copies=Array.from({length:135},(_,i)=>({...draft,id:crypto.randomUUID(),title:'新稿 '+i}))
  await second.restoreCopies(copies,'a')
  await second.commit([{...draft,title:'另一窗口修改'}],'a')
  const keys=t.mock.method(IDBObjectStore.prototype,'getAllKeys')
  const reads=t.mock.method(IDBObjectStore.prototype,'get')
  window.dispatchEvent(new Event('focus'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(keys.mock.callCount(),0)
  document.visibilityState='visible'
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}))
  await t.waitFor(()=>assert.equal(additions.length,135))
  assert.equal(keys.mock.callCount(),1)
  assert.equal(reads.mock.callCount(),135)
  assert.equal(first.drafts[0],before)
  assert.equal(first.active,'a')
  const [conflict]=await first.autosave([{...before,title:'本地修改'}],'a')
  assert.equal(conflict.original.title,'另一窗口修改')
  assert.equal(conflict.copy.title,'本地修改')
  stop()
  window.dispatchEvent(new Event('focus'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(keys.mock.callCount(),1)
})

test('a disabled broadcast channel never reports a false restore failure',async t=>{
  reset(t)
  const original=globalThis.BroadcastChannel
  globalThis.BroadcastChannel=class {constructor(){throw new Error('disabled')}}
  t.after(()=>{globalThis.BroadcastChannel=original})
  const tab=await openWorkspace(legacy,clean)
  assert.equal(tab.watchAdded(()=>assert.fail(),()=>assert.fail()),undefined)
  await tab.restoreCopies([{...draft,id:crypto.randomUUID()}],'a')
  tab.close()
  const final=await openWorkspace(legacy,clean)
  assert.equal(final.drafts.length,2)
  final.close()
})

test('matching Obsidian notes in different folders have independent drafts and history',async t=>{
  reset(t)
  const tab=await openWorkspace(()=>({drafts:[],active:''}),clean)
  t.after(()=>tab.close())
  const signal=new AbortController().signal
  const load=(id,noteId)=>tab.importDraft({...draft,id,source:{platform:'obsidian',noteId},markdown:'相同正文'},signal)
  const noteId=crypto.randomUUID(),other=crypto.randomUUID()
  assert.equal((await load('a',noteId)).id,'a')
  assert.equal((await load('b',other)).id,'b')
  assert.equal((await load('c',noteId)).id,'a')
  const {historyMatcher}=await import('../../studio/src/tasks.ts')
  const matches=historyMatcher({obsidianNote:noteId})
  assert.ok(matches({obsidianNote:noteId}))
  assert.equal(matches({obsidianNote:other}),false)
  assert.equal(matches({notionPage:noteId}),false)
})

test('Markdown backups with identical text keep different covers, including a removed cover',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({drafts:[],active:''}),clean)
  const tab=await open()
  t.after(()=>tab.close())
  const signal=new AbortController().signal
  const load=(id,cover)=>tab.importDraft({...draft,id,cover,source:{platform:'markdown'},markdown:'正文'},signal)
  assert.equal((await load('a','cover-a')).id,'a')
  assert.equal((await load('b','cover-b')).id,'b')
  assert.equal((await load('c')).id,'c')
  assert.equal((await load('d','cover-a')).id,'a')
  const other=await open()
  t.after(()=>other.close())
  assert.deepEqual(other.drafts.map(d=>d.cover),['cover-a','cover-b',undefined])
})

test('reimport prefers the original article over an identical version or restored library copy',async t=>{
  reset(t)
  const open=()=>openWorkspace(()=>({drafts:[],active:''}),clean)
  const first=await open()
  t.after(()=>first.close())
  const signal=new AbortController().signal
  const original={...draft,id:'source-1',source:{platform:'obsidian',noteId:crypto.randomUUID()},
    markdown:'正文',excerpt:'一致',targets:['juejin']}
  const copy={...original,id:'000-copy',recovered:true,targets:['wechat'],variants:{wechat:{title:'独立编辑'}}}
  await first.importDraft(original,signal)
  await first.restoreCopies([copy],copy.id)
  const second=await open()
  t.after(()=>second.close())
  const loaded=await second.importDraft({...original,id:'source-2'},signal)
  assert.equal(loaded.id,original.id)
  assert.deepEqual(loaded.targets,['juejin'])
  assert.equal(loaded.variants,undefined)
  assert.equal(second.drafts.length,2)
  // A changed recovery copy should neither poison nor replace a still-current original.
  await first.commit([{...copy,targets:['csdn']}],copy.id)
  assert.equal((await second.importDraft({...original,id:'source-3'},signal)).id,original.id)
  await first.commit([],copy.id,original.id)
  await assert.rejects(second.importDraft({...original,id:'source-4'},signal),DraftConflict)
  const current=await open()
  t.after(()=>current.close())
  assert.equal((await current.importDraft({...original,id:'source-5'},signal)).id,copy.id)
  assert.equal(current.drafts.length,1)
  assert.deepEqual(current.drafts[0].targets,['csdn'])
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

test('an import starting during the duplicate check prevents a stale distribution task',async t=>{
  reset(t)
  const controller=new AbortController()
  const index=IDBObjectStore.prototype.index
  t.mock.method(IDBObjectStore.prototype,'index',function(name){
    if(name==='snapshot')controller.abort()
    return index.call(this,name)
  })
  await assert.rejects(reserveDelivery(draft,['x'],undefined,controller.signal),{name:'AbortError'})
  assert.deepEqual(await readTasks(),[])
  assert.ok((await reserveDelivery({...draft,body:'导入完成'},['x'])).task)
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
  assert.deepEqual((await reserveDelivery({...draft,excerpt:'edited'},['x'])).existing,existing)
  assert.ok((await reserveDelivery({...draft,excerpt:'edited'},['juejin'])).task)
  for(const update of [{cover:'new'},{title:'different'},{body:'new'},{markdown:'indented'}]){
    assert.ok((await reserveDelivery({...draft,...update},['x'])).task)
  }
})

test('only destinations receiving different text need a new delivery, without loading modern snapshots',async t=>{
  reset(t)
  const prefix='🌱'.repeat(30)
  const targets=['juejin','x','douyin','csdn','wechat','baijiahao']
  const original={...draft,excerpt:prefix+'\n第一段'}
  const {task}=await reserveDelivery(original,targets)
  const get=IDBObjectStore.prototype.get
  let reads=0
  t.mock.method(IDBObjectStore.prototype,'get',function(key){
    if(this.name==='articles')reads++
    return get.call(this,key)
  })
  const copy={...draft,id:'copy',excerpt:prefix+' 第二段'}
  const {existing}=await reserveDelivery(copy,targets)
  assert.deepEqual(existing.map(e=>e.platform),['x','douyin','baijiahao'])
  const normalized=await reserveDelivery({...copy,excerpt:prefix+' 第一段  '},targets)
  assert.ok(normalized.existing.every(e=>e.id===task.id))
  assert.equal(normalized.existing.length,targets.length)
  assert.equal(reads,0)
  assert.equal((await readTasks(task.id))[0].article.excerpt,original.excerpt)
  assert.ok((await reserveDelivery(copy,['juejin','csdn','wechat'])).task)
})

test('Obsidian duplicate detection retains YAML line breaks across legacy, custom and mixed destinations',async t=>{
  reset(t)
  const note={...draft,excerpt:'示例\n第二行',destinations:{obsidian:{id:'vault',account:'me'}}}
  const flat={...note,excerpt:'示例 第二行'}
  const {task}=await reserveDelivery(note,['obsidian','aliyun'])
  assert.deepEqual((await reserveDelivery(flat,['obsidian','aliyun'])).existing.map(e=>e.platform),['aliyun'])
  assert.equal((await reserveDelivery({...flat,variants:{obsidian:{excerpt:' 示例\n第二行 '}}},['obsidian'])).existing[0].id,task.id)
  assert.ok((await reserveDelivery(flat,['obsidian'])).task)
  globalThis.indexedDB=new IDBFactory()
  delete task.excerptHashes.description
  await saveTask(task)
  assert.equal((await reserveDelivery(note,['obsidian'])).existing[0].id,task.id)
  assert.ok((await reserveDelivery(flat,['obsidian'])).task)
  assert.doesNotMatch(JSON.stringify((await readHistoryPage(1)).rows),/第二行/)
})

test('document duplicate matching ignores the intro but still requires the same account, folder and parent',async t=>{
  reset(t)
  for(const platform of ['feishu','yuque']){
    const send=(excerpt,location={})=>reserveDelivery({...draft,excerpt,destinations:{
      [platform]:{id:'folder',account:'me',parent:'page',...location}
    }},[platform])
    const {task}=await send('第一版')
    assert.equal((await send('第二版')).existing[0].id,task.id)
    for(const key of ['account','parent','id'])assert.ok((await send('第二版',{[key]:'other'})).task)
  }
})

test('Huawei deduplicates the transmitted prefix and still recognizes a full-length legacy summary',async t=>{
  reset(t)
  const prefix='🌿'.repeat(100)
  const targets=['huawei','aliyun']
  const {task}=await reserveDelivery({...draft,excerpt:prefix+'甲'},targets)
  const next=await reserveDelivery({...draft,excerpt:prefix+'乙'},targets)
  assert.deepEqual(next.existing.map(row=>row.platform),['huawei'])
  assert.equal((await readTasks(task.id))[0].article.excerpt,prefix+'甲')
  assert.ok((await reserveDelivery({...draft,excerpt:'新'+prefix},['huawei'])).task)
  const other={...draft,id:'older',title:'旧任务',excerpt:'较短的简介'}
  const old=(await reserveDelivery(other,['huawei'])).task
  old.excerptHashes={full:old.excerptHashes['utf16-200']}
  // Start from a database containing just the pre-upgrade fixture.
  globalThis.indexedDB=new IDBFactory()
  await saveTask(old)
  const normalized=await reserveDelivery({...other,excerpt:'  较短的简介  '},['huawei'])
  assert.equal(normalized.existing[0].id,old.id)
  assert.ok((await reserveDelivery({...other,excerpt:'新简介'},['huawei'])).task)
})

test('concurrent normalized excerpts reserve only once and keep histories free of raw introductions',async t=>{
  reset(t)
  const runs=await Promise.all(['示例  ','示例',' 示例'].map(excerpt=>reserveDelivery({...draft,excerpt},['juejin'])))
  assert.equal(runs.filter(r=>r.task).length,1)
  const page=await readHistoryPage(1)
  assert.equal(page.total,1)
  assert.doesNotMatch(JSON.stringify(page.rows),/示例/)
})

test('v4 indexed drafts survive the content index upgrade without treating changed full introductions as identical',async t=>{
  reset(t)
  await new Promise((resolve,reject)=>{
    const req=indexedDB.open('linkgo.studio.tasks',4)
    req.onupgradeneeded=()=>{
      const store=req.result.createObjectStore('tasks',{keyPath:'id'})
      for(const key of ['snapshot','created','cancelledAt','baijiahaoSnapshot'])store.createIndex(key,key)
      store.createIndex('article','article.id')
      const article={...draft,excerpt:'旧简介',targets:['x','juejin']}
      req.result.createObjectStore('articles').add(article,'v4')
      store.add({id:'v4',created:1,snapshot:'legacy',article:{id:draft.id,title:draft.title,targets:article.targets},
        x:{state:'created',mediaId:'x-v4'},juejin:{state:'created',url:'saved'}})
    }
    req.onsuccess=()=>{req.result.close();resolve()}
    req.onerror=()=>reject(req.error)
  })
  assert.deepEqual((await reserveDelivery({...draft,excerpt:'新简介'},['x','juejin'])).existing,
    [{id:'v4',platform:'x',state:'created'}])
  assert.equal((await readTasks('v4'))[0].article.excerpt,'旧简介')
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
  await saveTask({id:'never-started',created:2,article:{...draft,targets:['csdn']},csdn:preparingDelivery()})
  await cancelTask('never-started')
  assert.ok((await reserveDelivery(draft,['csdn'])).task)
})

test('an unverified Baijiahao number survives handoff and reload but never becomes a receipt',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const candidateId='9876543210987654321'
  const check=preparingDelivery({mode:'verify',candidateId})
  const initial={id:'test',created:2,article:{...draft,targets:['baijiahao']},baijiahao:check}
  await saveTask(initial)
  const pending={state:'sending',attempt:check.attempt}
  await saveTaskResult({...initial,baijiahao:pending},'baijiahao',check)
  assert.equal((await readTasks(initial.id))[0].baijiahao.candidateId,candidateId)
  const failed={...initial,baijiahao:{state:'error',message:'未确认保存'}}
  await saveTaskResult(failed,'baijiahao',pending)
  const stored=(await readTasks(initial.id))[0].baijiahao
  assert.equal(stored.candidateId,candidateId)
  assert.equal(stored.url,undefined)
  assert.equal(stored.state,'error')
  const resetLookup=preparingDelivery({mode:'verify'})
  await saveTaskResult({...initial,baijiahao:resetLookup},'baijiahao',stored)
  assert.equal((await readTasks(initial.id))[0].baijiahao.candidateId,undefined)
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
  assert.equal(await saveTaskResult({...initial,x:{state:'error',message:'图片上传超时'}},'x'),false)
  assert.equal(await saveTaskResult(attempt,'x','error'),false)
  assert.deepEqual(await readTasks(initial.id),[{...receipt,lastProblem:{x:{stage:'分发'}}}])
  assert.deepEqual(await readTasks('other'),[{...initial,id:'other'}])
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
  assert.equal(history.rows[0].baijiahao.coverPlacement,undefined)
  assert.deepEqual((await readTasks('v2'))[0].article,article)
  assert.deepEqual((await readHistoryPage('cleanup')).rows.map(row=>row.id),['other'])
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const [task]=await readTasks('v2')
  const verified={...task.baijiahao,verificationWarning:undefined}
  assert.equal(await saveTaskResult({...task,baijiahao:verified},'baijiahao',task.baijiahao),true)
  assert.deepEqual((await readTasks('v2'))[0].baijiahao,verified)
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

test('a newer history search can interrupt a summary scan and immediately read the same database',async t=>{
  reset(t)
  for(let i=0;i<9;i++)await saveTask({id:String(i),created:i+1,article:{...draft,title:'旧稿 '+i}})
  const controller=new AbortController()
  const open=IDBIndex.prototype.openCursor
  let reads=0
  t.mock.method(IDBIndex.prototype,'openCursor',function(...args){
    const cursor=open.apply(this,args)
    cursor.addEventListener('success',()=>{
      if(++reads===2)queueMicrotask(()=>controller.abort())
    })
    return cursor
  })
  await assert.rejects(readHistoryPage(1,{query:'旧稿'},controller.signal),{name:'AbortError'})
  assert.equal(reads,2)
  await assert.rejects(readHistoryPage(1,{},controller.signal),{name:'AbortError'})
  assert.equal((await readHistoryPage(1,{query:'旧稿 5'})).rows[0].id,'5')
})

test('batched history matches cursor results across equal timestamps, cleanup and the last page',async t=>{
  reset(t)
  const records=Array.from({length:390},(_,i)=>({
    id:'job'+String(i).padStart(4,'0'),created:Math.floor(i/3),cancelledAt:i<150?1:i+1,
    article:{...draft,title:i%3?'归档':'忽略'}
  }))
  for(const row of records)await saveTask(row)
  const scans=()=>Promise.all([readHistoryPage(1,{query:'归档'}),readHistoryPage(15,{query:'归档'}),
    readHistoryPage(999,{query:'归档'}),readHistoryPage('cleanup',{page:38,query:'归档'})])
  const expected=await scans()
  globalThis.IDBKeyRange=IDBKeyRange
  t.after(()=>{delete globalThis.IDBKeyRange})
  const original=IDBIndex.prototype.getAllRecords
  const batches=t.mock.method(IDBIndex.prototype,'getAllRecords')
  const cursors=t.mock.method(IDBIndex.prototype,'openCursor')
  assert.deepEqual(await scans(),expected)
  assert.equal(expected[0].total,260)
  assert.equal(expected[2].rows.length,2)
  assert.equal(cursors.mock.callCount(),1)
  assert.ok(batches.mock.callCount()<=16&&batches.mock.callCount()>=12)
  const controller=new AbortController()
  batches.mock.mockImplementationOnce(function(options){
    const req=original.call(this,options)
    req.addEventListener('success',()=>queueMicrotask(()=>controller.abort()))
    return req
  })
  await assert.rejects(readHistoryPage(1,{query:'归档'},controller.signal),{name:'AbortError'})
  assert.equal((await readHistoryPage(1,{query:'归档'})).total,260)
})

test('history keeps a content warning in attention until confirmed even across stale window updates',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const saved={state:'created',url:'saved'}
  const editor={...saved,verificationWarning:'正文待核对'}
  const task={id:'local-cover',article:{...draft,targets:['baijiahao','juejin']},created:3,juejin:saved,baijiahao:editor}
  await saveTask(task)
  const count=async(status,target)=>(await readHistoryPage(1,{status,target})).total
  assert.equal(await count('attention'),1)
  assert.equal(await count('unfinished'),1)
  assert.equal(await count('created'),0)
  assert.equal(await count('created','juejin'),1)
  const confirmed={...saved}
  assert.equal(await saveTaskResult({...task,baijiahao:confirmed},'baijiahao',editor),true)
  assert.equal(await saveTaskResult(task,'baijiahao',editor),false)
  assert.equal(await count('created'),1)
  assert.equal(await count('attention'),0)
  assert.equal(await count('unfinished'),0)
})

test('history filters by title and same-platform result before slicing pages without opening snapshots',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const saved={state:'created',url:'saved'}
  const failed={state:'error',message:'未登录'}
  const article={...draft,title:'ＬｉｎｋＧｏ 归档',targets:['tencent','juejin']}
  for(let i=0;i<14;i++)await saveTask({id:'job'+i,created:i,article,tencent:i<12?failed:saved,juejin:i<12?saved:failed})
  await saveTask({id:'different',created:15,article:{...article,title:'新文章'},tencent:failed,juejin:saved})
  await saveTask({id:'cancelled',created:16,article,cancelledAt:16})
  const get=IDBObjectStore.prototype.get
  t.mock.method(IDBObjectStore.prototype,'get',function(...args){
    assert.notEqual(this.name,'articles')
    return get.apply(this,args)
  })
  const filter={query:' LINKgo ',target:'tencent',status:'attention'}
  const [first,end]=await Promise.all([readHistoryPage(1,filter),readHistoryPage(99,filter)])
  assert.equal(first.total,12)
  assert.equal(first.last,2)
  assert.equal(end.page,2)
  assert.deepEqual([...first.rows,...end.rows].map(row=>row.id),Array.from({length:12},(_,i)=>'job'+(11-i)))
  assert.deepEqual((await readHistoryPage(1,{...filter,target:'juejin'})).rows.map(row=>row.id),['job13','job12'])
  assert.equal((await readHistoryPage(1,{...filter,status:'created'})).total,2)
  assert.equal((await readHistoryPage(1,{status:'created'})).total,0)
  assert.equal((await readHistoryPage(1,{status:'unfinished'})).total,15)
  assert.equal((await readHistoryPage(1,{status:'cancelled'})).total,1)
  assert.deepEqual(await readHistoryPage(6,{query:'无匹配'}),{page:1,last:1,rows:[],total:0})
  assert.equal((await readHistoryPage('cleanup',filter)).total,16)
  for(const row of first.rows)await saveTaskResult({...row,tencent:saved},'tencent','error')
  const smaller=await readHistoryPage(2,filter)
  assert.equal(smaller.page,1)
  assert.equal(smaller.total,6)
  assert.deepEqual(smaller.rows,end.rows)
})

test('history reads six summaries, skips snapshots on receipt updates and cleans only cancelled pairs',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const rows=Array.from({length:13},(_,i)=>({
    id:'row'+String(i).padStart(2,'0'),created:Math.floor(i/2),article:{...draft,title:'稿件'+i},
    x:i===0?preparingDelivery():{state:'sending'}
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
  await saveTaskResult({...task,x:{state:'error',message:'check',notSubmitted:true}},'x')
  await cancelTask(task.id)
  await deleteCancelledTasks([task.id])
  await Promise.all(done)
  for(const list of messages){
    assert.deepEqual(list,[false,true,false,false].map(receiptOnly=>({ids:['shared'],receiptOnly})))
  }
})

test('history discards old Baijiahao cover warnings and keeps the draft link',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const saved={state:'created',url:'saved'}
  const task={id:'legacy-cover',article:{...draft,targets:['baijiahao']},created:3,
    baijiahao:{...saved,coverPlacement:'editor',coverWarning:'旧封面提示'}}
  await saveTask(task)
  assert.equal((await readHistoryPage(1,{status:'attention'})).total,0)
  assert.deepEqual((await readHistoryPage(1,{status:'created'})).rows[0].baijiahao,saved)
  assert.deepEqual((await readTasks(task.id))[0].baijiahao,saved)
})

test('Baijiahao deduplicates across covers and article copies without blocking other targets',async t=>{
  reset(t)
  const targets=['baijiahao','csdn']
  const {task}=await reserveDelivery(draft,targets)
  const changed={...draft,id:'copy',cover:'new',excerpt:'编辑后的摘要'}
  const match={id:task.id,platform:'baijiahao',state:'sending'}
  assert.deepEqual((await reserveDelivery(changed,targets)).existing,[match])
  const {task:blog}=await reserveDelivery(changed,['csdn'])
  assert.equal(blog.article.cover,'new')
  assert.deepEqual((await reserveDelivery(changed,targets)).existing,[match,{id:blog.id,platform:'csdn',state:'sending'}])
  assert.ok((await reserveDelivery({...changed,body:'正文已修改'},targets)).task)
  assert.ok((await reserveDelivery({...changed,title:'另一个标题'},targets)).task)
  assert.equal((await readTasks(task.id))[0].article.cover,draft.cover)
})

test('simultaneous Baijiahao cover changes and stale confirmations cannot create duplicate drafts',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const send=(cover,another)=>reserveDelivery({...draft,cover},['baijiahao'],another)
  const batch=await Promise.all([send('one'),send('two'),send(undefined)])
  assert.equal(batch.filter(r=>r.task).length,1)
  const {task}=batch.find(r=>r.task)
  const receipt={state:'created',url:'saved',verificationWarning:'内容待核对'}
  await saveTaskResult({...task,baijiahao:receipt},'baijiahao',task.baijiahao)
  const {existing}=await send('three')
  assert.equal(existing[0].needsCheck,true)
  assert.deepEqual((await send('four',existing)).existing,existing)
  await saveTaskResult({...task,baijiahao:{state:'created',url:'saved'}},'baijiahao',receipt)
  const checked=await send('five',existing)
  assert.equal(checked.existing[0].needsCheck,undefined)
  const next=await Promise.all([send('six',checked.existing),send('seven',checked.existing)])
  assert.equal(next.filter(r=>r.task).length,1)
  assert.equal(next.find(r=>r.existing).existing[0].id,next.find(r=>r.task).task.id)
})

test('v3 indexed records match legacy Baijiahao articles after a cover change without reading unrelated bodies',async t=>{
  reset(t)
  await new Promise((resolve,reject)=>{
    const req=indexedDB.open('linkgo.studio.tasks',3)
    req.onupgradeneeded=()=>{
      const store=req.result.createObjectStore('tasks',{keyPath:'id'})
      for(const key of ['snapshot','created','cancelledAt'])store.createIndex(key,key)
      store.createIndex('article','article.id')
      const articles=req.result.createObjectStore('articles')
      for(const id of ['a','other']){
        const article={...draft,id,targets:['baijiahao','csdn']}
        articles.add(article,id)
        store.add({id,created:1,snapshot:'old',article:{id,title:draft.title,targets:article.targets},
          baijiahao:{state:'created',url:'saved'},csdn:{state:'created',url:'blog'}})
      }
    }
    req.onsuccess=()=>{req.result.close();resolve()}
    req.onerror=()=>reject(req.error)
  })
  const reads=[]
  const get=IDBObjectStore.prototype.get
  t.mock.method(IDBObjectStore.prototype,'get',function(id){
    if(this.name==='articles')reads.push(id)
    return get.call(this,id)
  })
  const {existing}=await reserveDelivery({...draft,cover:'changed'},['csdn','baijiahao'])
  assert.deepEqual(existing,[{id:'a',platform:'baijiahao',state:'created'}])
  assert.deepEqual(reads,['a'])
  assert.equal((await readTasks('a'))[0].article.cover,draft.cover)
})

for(const platform of ['juejin','wechat','yuque'])test(platform+' acknowledgement preserves concurrent editor feedback only on the same draft',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const editor=platform==='wechat'?{mediaId:'101'}:platform==='yuque'?{url:'https://www.yuque.com/author/book/test'}:
    {url:'https://juejin.cn/editor/drafts/101'}
  const original={state:'created',...editor,...(platform==='yuque'?{}:{excerptMismatch:true})}
  const decision=platform==='yuque'?{cataloged:true}:{excerptMismatch:false}
  const task={id:'decision',created:100,article:{...draft,targets:[platform]},[platform]:original}
  await saveTask(task)
  const latest={...original,editorError:'未收到打开确认'}
  const write=(next,expected=original)=>saveTaskResult({...task,[platform]:next},platform,expected)
  assert.equal(await write(latest),true)
  assert.equal(await write({...original,...decision,coverPlacement:'firstImage'}),false)
  assert.equal(await write({...original,...decision}),true)
  const merged={...latest,...decision}
  assert.deepEqual((await readTasks(task.id))[0][platform],merged)
  assert.equal(await write({...original,editorError:'晚到的结果'}),false)
  const changed={...latest,...(editor.mediaId?{mediaId:'202'}:{url:editor.url+'2'})}
  assert.equal(await write(changed,merged),true)
  assert.equal(await write({...original,...decision}),false)
  assert.deepEqual((await readTasks(task.id))[0][platform],changed)
})

test('cancellation is limited to work that has never left the workbench',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const {task}=await reserveDelivery(draft,['csdn','juejin'])
  assert.equal(canCancelTask(task),true)
  for(const csdn of [{state:'created'},{state:'sending'},{state:'waitingEditor'},
    {state:'error',message:'未确认保存'},preparingDelivery({mode:'repair'}),preparingDelivery({mode:'verify'}),
    preparingDelivery({confirmedNoDraft:true}),preparingDelivery({},{state:'error',message:'已交付'}),
    {state:'sending',preparing:{}}]){
    assert.equal(canCancelTask({...task,csdn}),false)
  }
  const handoff={state:'sending',attempt:task.csdn.attempt}
  assert.ok(await saveTaskResult({...task,csdn:handoff},'csdn',task.csdn))
  await assert.rejects(cancelTask(task.id),/已有平台开始处理/)
  assert.ok(await saveTaskResult({...task,csdn:{state:'created',url:'saved'}},'csdn',handoff))
  assert.equal((await readTasks(task.id))[0].csdn.url,'saved')
  assert.equal((await readHistoryPage('cleanup')).rows.length,0)
})

test('cleanup after cancellation cannot revive a delayed handoff or affect a fresh task',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const {task}=await reserveDelivery(draft,['x'])
  await cancelTask(task.id)
  await deleteCancelledTasks([task.id])
  const {task:next}=await reserveDelivery(draft,['x'])
  const delayed={...task,x:{state:'sending',attempt:task.x.attempt}}
  assert.equal(await saveTaskResult(delayed,'x',task.x),false)
  assert.deepEqual(await readTasks(),[next])
})

test('partial cancellation preserves receipts, unfinished work and the full manuscript until late results arrive',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const {task}=await reserveDelivery(draft,['csdn','juejin','baijiahao'])
  const created={state:'created',url:'saved'}
  const sent={state:'sending',attempt:task.juejin.attempt}
  assert.ok(await saveTaskResult({...task,csdn:created},'csdn',task.csdn))
  assert.ok(await saveTaskResult({...task,juejin:sent},'juejin',task.juejin))
  const stopped=await cancelTask(task.id,{platform:'baijiahao',expected:task.baijiahao})
  assert.deepEqual(stopped.csdn,created)
  assert.deepEqual(stopped.juejin,sent)
  assert.deepEqual(stopped.baijiahao,{state:'cancelled'})
  assert.equal(stopped.cancelledAt,undefined)
  assert.equal(await saveTaskResult({...task,baijiahao:created},'baijiahao',task.baijiahao),false)
  assert.equal(await saveTaskResult({...task,baijiahao:created},'baijiahao'),false)
  assert.equal((await readHistoryPage('cleanup')).rows.length,0)
  await deleteCancelledTasks([task.id])
  const count=async(status,target)=>(await readHistoryPage(1,{status,target})).total
  assert.equal(await count('cancelled'),1)
  assert.equal(await count('cancelled','baijiahao'),1)
  assert.equal(await count('unfinished','baijiahao'),0)
  assert.equal(await count('created','csdn'),1)
  assert.equal(await count('cancelled','csdn'),0)
  assert.equal(await count('unfinished'),1)
  assert.ok(await saveTaskResult({...task,juejin:created},'juejin',sent))
  assert.equal(await count('unfinished'),0)
  assert.equal(await count('attention'),0)
  assert.equal(await count('created'),0)
  const [after]=await readTasks(task.id)
  assert.deepEqual(after.article,task.article)
  assert.deepEqual(after.juejin,created)
  assert.deepEqual(after.baijiahao,{state:'cancelled'})
  const {existing}=await reserveDelivery(draft,task.article.targets)
  assert.deepEqual(existing.map(e=>e.platform),['csdn','juejin'])
  assert.ok((await reserveDelivery(draft,['baijiahao'])).task)
})

test('stale per-platform cancellation cannot interrupt a retry, a handoff or a saved draft',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const {task}=await reserveDelivery(draft,['csdn','x'])
  const retry=preparingDelivery()
  const stop=expected=>cancelTask(task.id,{platform:'csdn',expected})
  assert.ok(await saveTaskResult({...task,csdn:retry},'csdn',task.csdn))
  await assert.rejects(stop(task.csdn),/进度已更新/)
  const sent={state:'sending',attempt:retry.attempt}
  assert.ok(await saveTaskResult({...task,csdn:sent},'csdn',retry))
  await assert.rejects(stop(retry),/进度已更新/)
  const saved={state:'created',url:'saved'}
  assert.ok(await saveTaskResult({...task,csdn:saved},'csdn',sent))
  await assert.rejects(stop(retry),/进度已更新/)
  assert.deepEqual((await readTasks(task.id))[0].csdn,saved)
})

test('cancelling all first attempts from different tabs makes only that task eligible for cleanup',async t=>{
  reset(t)
  const {task}=await reserveDelivery(draft,['csdn','x'])
  await Promise.all(task.article.targets.map(platform=>cancelTask(task.id,{platform,expected:task[platform]})))
  const {rows}=await readHistoryPage('cleanup')
  assert.deepEqual(rows.map(row=>row.id),[task.id])
  assert.ok(rows[0].cancelledAt)
  assert.ok((await reserveDelivery(draft,task.article.targets)).task)
  await deleteCancelledTasks([task.id])
  assert.equal((await readTasks()).length,1)
})

test('cleanup paginates by cancellation time, isolates search and clamps deleted pages',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  for(let i=1;i<=15;i++){
    const article={...draft,title:(i<=13?'ＬＧ 行走':'其他')+i}
    await saveTask({id:'c'+i,created:16-i,cancelledAt:100+i,article})
  }
  await saveTask({id:'open',created:21,article:{...draft,title:'LG 行走'}})
  const first=await readHistoryPage('cleanup')
  assert.equal(first.total,16)
  assert.deepEqual(first.cleanup,{eligible:15,matched:15})
  assert.deepEqual(first.rows.map(t=>t.id),['c15','c14','c13','c12','c11','c10'])
  const end=await readHistoryPage('cleanup',{page:90,query:' lg '})
  assert.deepEqual(end.cleanup,{eligible:15,matched:13})
  assert.equal(end.page,3)
  assert.deepEqual(end.rows.map(task=>task.id),['c1'])
  await deleteCancelledTasks(['c1','c12'],new Map([['c1',101],['c12',112]]))
  const after=await readHistoryPage('cleanup',{page:3,query:'行走'})
  assert.equal(after.page,2)
  assert.equal(after.rows.length,5)
  assert.equal(after.cleanup.matched,11)
  assert.equal((await readTasks('open')).length,1)
})

test('a stale cleanup confirmation aborts the whole transaction including snapshot deletion',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  await saveTask({id:'still',created:1,cancelledAt:10,article:draft})
  await saveTask({id:'gone',created:2,cancelledAt:11,article:draft})
  const expected=new Map([['still',10],['gone',11]])
  await deleteCancelledTasks(['gone'])
  await assert.rejects(deleteCancelledTasks([...expected.keys()],expected),/列表已变化/)
  assert.equal((await readTasks('still'))[0].article.body,draft.body)
  await assert.rejects(deleteCancelledTasks(['still'],new Map([['still',99]])),/列表已变化/)
  assert.equal((await readHistoryPage('cleanup')).cleanup.eligible,1)
})

test('history action filters apply to the same target and keep verification out of login and retry batches',async t=>{
  reset(t)
  globalThis.window=new EventTarget()
  t.after(()=>{delete globalThis.window})
  const article={...draft,targets:['tencent','juejin']}
  const login={state:'error',message:'请先登录腾讯云'}
  const receipt={state:'error',reason:'receipt',message:'缺少回执'}
  const retry={...receipt,resume:{mode:'verify'}}
  await saveTask({id:'mixed',article,created:1,tencent:login,juejin:receipt})
  await saveTask({id:'resume',article,created:2,tencent:retry,juejin:preparingDelivery()})
  await saveTask({id:'cancelled',article,created:3,cancelledAt:4,tencent:login,juejin:receipt})
  await saveTask({id:'content',created:4,article:{...article,targets:['baijiahao']},baijiahao:{state:'created',verificationWarning:'未核对'}})
  await saveTask({id:'editor',article,created:5,juejin:{state:'created',editorError:'登录已失效'}})
  await saveTask({id:'denied',article,created:6,tencent:{state:'error',message:'拒绝保存，请检查权限'}})
  await saveTask({id:'old',article,created:7,tencent:{state:'error',message:'未确认保存，请核对草稿箱'}})
  const ids=async(status,target)=>(await readHistoryPage(1,{status,target})).rows.map(task=>task.id)
  assert.deepEqual(await ids('login'),['editor','mixed'])
  assert.deepEqual(await ids('login','tencent'),['mixed'])
  assert.deepEqual(await ids('login','juejin'),['editor'])
  assert.deepEqual(await ids('verify'),['old','content','mixed'])
  assert.deepEqual(await ids('verify','juejin'),['mixed'])
  assert.deepEqual(await ids('verify','tencent'),['old'])
  assert.deepEqual(await ids('resume'),['resume'])
  assert.deepEqual(await ids('resume','juejin'),['resume'])
  assert.deepEqual(await ids('resume','tencent'),['resume'])
})

test('task observers reread local state on restore and detach all fallback listeners on unmount',async t=>{
  const original=globalThis.BroadcastChannel
  globalThis.BroadcastChannel=undefined
  globalThis.window=new EventTarget()
  globalThis.document=new EventTarget()
  t.after(()=>{globalThis.BroadcastChannel=original;delete globalThis.window;delete globalThis.document})
  const calls=[]
  const stop=watchTasks(change=>calls.push(change))
  document.visibilityState='hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('pageshow'))
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new CustomEvent('linkgo-task-receipts',{detail:{ids:['other'],receiptOnly:true}}))
  assert.equal(calls.length,0)
  document.visibilityState='visible'
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}))
  stop()
  window.dispatchEvent(new Event('focus'))
  document.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(calls,Array(3).fill({ids:[],receiptOnly:false}))
})

test('pinning requires the exact editor draft after queued saves, including after a failed write',async t=>{
  reset(t)
  const ws=await openWorkspace(legacy,clean)
  t.after(()=>ws.close())
  const changed={...ws.drafts[0],title:'刚修改的标题',markdown:'新正文',excerpt:'新简介',modified:123}
  const put=IDBObjectStore.prototype.put
  const fail=t.mock.method(IDBObjectStore.prototype,'put',function(row,...args){
    const request=put.call(this,row,...args)
    if(this.name==='drafts')this.transaction.abort()
    return request
  })
  await assert.rejects(ws.autosave([changed],changed.id))
  fail.mock.restore()
  await assert.rejects(ws.versions(changed.id,changed),/尚未保存/)
  assert.deepEqual(await ws.versions(changed.id),[])
  const save=ws.autosave([changed],changed.id)
  const [pinned]=await ws.versions(changed.id,changed)
  await save
  assert.equal(pinned.title,changed.title)
  assert.equal((await ws.readVersion(changed.id,pinned.revision)).excerpt,changed.excerpt)
  const later={...changed,title:'接着修改',modified:124}
  await ws.autosave([later],later.id)
  await assert.rejects(ws.versions(changed.id,changed),/尚未保存/)
  assert.equal((await ws.versions(later.id))[0].title,changed.title)
})

test('an empty current article cannot claim that an old version was just saved',async t=>{
  reset(t)
  const ws=await openWorkspace(legacy,clean)
  t.after(()=>ws.close())
  const [original]=await ws.versions('a',ws.drafts[0])
  const empty={id:'a',title:'',body:'',markdown:'',modified:42,targets:[]}
  await ws.autosave([empty],'a')
  await assert.rejects(ws.versions('a',empty),/先填写文章内容/)
  assert.deepEqual(await ws.versions('a'),[original])
  assert.equal((await ws.readVersion('a',original.revision)).title,draft.title)
})

test('local versions cap history, preserve the live draft and reject stale windows',async t=>{
  reset(t)
  const ws=await openWorkspace(legacy,clean),other=await openWorkspace(legacy,clean)
  t.after(()=>{ws.close();other.close()})
  const [first]=await ws.versions('a',ws.drafts[0])
  assert.equal((await ws.versions('a',ws.drafts[0])).length,1)
  for(let i=1;i<=14;i++){
    await ws.commit([{...draft,title:'标题'+i,modified:i,destinations:{yuque:{id:'private'}}}],'a')
    await ws.versions('a',ws.drafts[0])
  }
  const history=await ws.versions('a')
  assert.equal(history.length,12)
  await assert.rejects(other.versions('a',other.drafts[0]),DraftConflict)
  await assert.rejects(ws.readVersion('a',first.revision),DraftConflict)
  const old=await ws.readVersion('a',history[1].revision)
  assert.equal(old.title,'标题13')
  assert.equal(old.destinations,undefined)
  assert.equal(ws.drafts[0].title,'标题14')
  await ws.commit([],'','a')
  await assert.rejects(ws.readVersion('a',history[1].revision),DraftConflict)
})

test('large article reservations reuse the body across summary overrides and equal title/cover variants',async t=>{
  reset(t)
  const body='<p>'+'示例'.repeat(150000)+'</p>'
  const variants={
    juejin:{excerpt:'掘金简介'},
    csdn:{excerpt:'CSDN 简介'},
    wechat:{title:'另一个标题',cover:'',excerpt:'微信简介'},
    tencent:{title:'另一个标题',cover:'',excerpt:'腾讯简介'},
    huawei:{title:'另一个标题'}
  }
  const article={...draft,body,variants}
  const platforms=Object.keys(variants)
  const original=crypto.subtle.digest.bind(crypto.subtle)
  let largeCalls=0
  t.mock.method(crypto.subtle,'digest',(...args)=>{
    if(args[1].byteLength>500000)largeCalls++
    return original(...args)
  })
  const {task}=await reserveDelivery(article,platforms)
  assert.equal(largeCalls,3)
  assert.equal(task.variantKeys.length,5)
  const match=await reserveDelivery({...draft,body,title:'另一个标题',excerpt:'腾讯简介',cover:undefined},platforms)
  assert.deepEqual(match.existing.map(item=>item.platform),['tencent'])
  const general=await reserveDelivery({...draft,body,excerpt:'掘金简介'},platforms)
  assert.deepEqual(general.existing.map(item=>item.platform),['juejin'])
})

test('duplicate reservations compare effective title, excerpt and cover per target across drafts',async t=>{
  reset(t)
  const article={...draft,excerpt:'原简介',variants:{juejin:{title:'独立标题',excerpt:'独立简介',cover:''}}}
  const first=await reserveDelivery(article,['juejin','tencent'])
  assert.ok(first.task)
  const {existing}=await reserveDelivery({...article,variants:{juejin:{title:'新标题'}}},['juejin','tencent'])
  assert.deepEqual(existing?.map(i=>i.platform),['tencent'])
  const matching={...draft,id:'other',title:'独立标题',excerpt:'独立简介',cover:undefined}
  assert.equal((await reserveDelivery(matching,['juejin'])).existing?.[0].id,first.task.id)
  assert.ok((await reserveDelivery({...matching,excerpt:'不同'},['juejin'])).task)
  assert.ok((await reserveDelivery({...matching,cover:draft.cover},['juejin'])).task)
  const page=await readHistoryPage(1,{query:'独立标题'})
  assert.ok(page.rows.some(r=>r.id===first.task.id))
})

test('platform group transfer contains only platform IDs and never replaces local selections',async t=>{
  const {saveGroups,importGroups,exportGroups}=await import('../../studio/src/platformGroups.ts')
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  let data
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>data,setItem:(_,v)=>data=v}})
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage})
  saveGroups([{name:'作者',ids:['juejin','obsolete','juejin'],secret:'private'},{name:'文档',ids:['yuque']}])
  const json=exportGroups()
  assert.doesNotMatch(json,/private|obsolete/)
  saveGroups([{name:'作者',ids:['csdn']}])
  const result=await importGroups(new File([json],'groups.json'))
  assert.equal(result.count,1)
  assert.deepEqual(result.groups,[{name:'作者',ids:['csdn']},{name:'文档',ids:['yuque']}])
  await assert.rejects(importGroups(new File(['{}'],'invalid.json')))
  assert.deepEqual(JSON.parse(exportGroups()).groups,result.groups)
})
