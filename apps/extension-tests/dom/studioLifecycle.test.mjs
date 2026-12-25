import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {IDBFactory,IDBKeyRange,IDBObjectStore} from 'fake-indexeddb'
import {hooks,studio} from './studioHooks.mjs'

test('editing the empty library again after deleting its last draft survives reopening',async t=>{
  const dom=new JSDOM('<div id="root"></div>',{url:'http://127.0.0.1:5176/',pretendToBeVisual:true})
  t.after(()=>{hooks.deregister();dom.window.close()})
  for(const key of ['window','document','location','history','sessionStorage','localStorage','Node','NodeFilter',
    'Window','HTMLElement','Element','DOMParser','CustomEvent','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame'])
    globalThis[key]=dom.window[key]
  Object.assign(globalThis,{indexedDB:new IDBFactory(),IDBKeyRange,BroadcastChannel:undefined})
  window.scrollTo=()=>{}
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  window.HTMLDialogElement.prototype.close=function(){this.open=false}
  window.Range.prototype.getClientRects=()=>[]
  localStorage.setItem('linkgo.studio.drafts.v1',JSON.stringify({drafts:[],active:''}))
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const read=async()=>{
    const tab=await openWorkspace(()=>assert.fail('unexpected migration'),s=>s)
    try{return tab.drafts}finally{tab.close()}
  }
  await import('../../studio/src/main.tsx')
  const click=selector=>document.querySelector(selector).click()
  const ready=async()=>t.waitFor(()=>assert.ok(document.querySelector('input.title')),{timeout:5000})
  async function write(title,expected=[title]){
    await ready()
    const input=document.querySelector('input.title')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,title)
    input.dispatchEvent(new window.Event('input',{bubbles:true}))
    await t.waitFor(async()=>assert.deepEqual((await read()).map(d=>d.title).sort(),expected.slice().sort()))
  }
  async function removeLast(){
    click('[aria-label="我的文章"]')
    await t.waitFor(()=>assert.ok(document.querySelector('.delete-article')),{timeout:5000})
    click('.delete-article')
    await t.waitFor(()=>assert.ok(document.querySelector('dialog[open]')))
    Array.from(document.querySelectorAll('dialog[open] button')).find(b=>b.textContent==='确认删除').click()
    await t.waitFor(()=>assert.ok(document.querySelector('.library-card .empty')))
    assert.deepEqual(await read(),[])
    click('[aria-label="编辑文章"]')
    await ready()
  }
  await write('第一篇')
  const [first]=await read()
  await removeLast()
  await write('清空后重新写的文章')
  await t.waitFor(()=>assert.ok(document.querySelector('.cm-content')),{timeout:5000})
  const editor=studio('@codemirror/view').EditorView.findFromDOM(document.querySelector('.cm-content'))
  editor.dispatch({changes:{from:0,insert:'新稿的 **正文**'}})
  await t.waitFor(async()=>assert.equal((await read())[0].markdown,'新稿的 **正文**'))
  const [second]=await read()
  assert.match(second.body,/<strong>正文<\/strong>/)
  assert.notEqual(second.id,first.id)
  await removeLast()

  // The first keystroke after a background import must not edit that import.
  const other=await openWorkspace(()=>assert.fail(),s=>s)
  const inbound={id:crypto.randomUUID(),title:'另一个窗口',body:'保留原文',targets:['csdn']}
  await other.restoreCopies([inbound],inbound.id)
  other.close()
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.match(document.querySelector('.toast')?.textContent??'',/已放入文章库/))
  assert.ok(document.querySelector('[aria-label="版本历史"]:disabled'))
  assert.equal(document.querySelector('input.title').value,'')
  const reopened=await openWorkspace(()=>assert.fail(),s=>s)
  assert.equal(reopened.active,inbound.id)
  reopened.close()
  await write('当前窗口',['另一个窗口','当前窗口'])
  assert.deepEqual((await read()).find(d=>d.id===inbound.id),inbound)

  await t.test('pinning and restoring through the editor creates one independent editable copy',async sub=>{
    const original=(await read()).find(d=>d.id!==inbound.id)
    const show=async()=>{
      click('[aria-label="版本历史"]')
      await sub.waitFor(()=>assert.ok(document.querySelector('.versions .text-action:enabled')),{timeout:5000})
    }
    await show()
    click('.versions .text-action')
    await sub.waitFor(()=>assert.match(document.querySelector('.versions [role=status]')?.textContent??'',/已保留当前版本/))
    click('.versions [aria-label="关闭"]')
    await write('修改后的原稿',['另一个窗口','修改后的原稿'])
    await show()
    assert.equal(document.querySelectorAll('.version-row').length,1)
    click('.version-row')
    await sub.waitFor(()=>assert.equal(document.querySelector('.versions h3')?.textContent,'当前窗口'))
    click('.versions .action-btn')
    await sub.waitFor(async()=>assert.equal((await read()).length,3))
    const copy=(await read()).find(d=>d.recovered)
    assert.notEqual(copy.id,original.id)
    assert.equal(copy.title,original.title)
    await write('独立副本',['另一个窗口','修改后的原稿','独立副本'])
    const records=await read()
    assert.equal(records.find(d=>d.id===copy.id).title,'独立副本')
    assert.equal(records.find(d=>d.id===original.id).title,'修改后的原稿')
    assert.deepEqual(records.find(d=>d.id===inbound.id),inbound)
  })

  await t.test('content confirmation keeps the focused excerpt and sends a late cover only to the recovered copy',async sub=>{
    const original=(await read()).find(d=>d.title==='独立副本')
    const remote=await openWorkspace(()=>assert.fail(),s=>s)
    sub.after(()=>remote.close())
    const decoding=Promise.withResolvers(),written=[]
    for(const [obj,key,value] of [[globalThis,'Image',class {decode(){return decoding.promise}}],
      [globalThis,'caches',{open:async()=>({match:async()=>undefined,put:async url=>written.push(url)})}],
      [navigator,'serviceWorker',{controller:{scriptURL:location.origin+'/article-files.js'}}]]){
      const old=Object.getOwnPropertyDescriptor(obj,key)
      Object.defineProperty(obj,key,{value,configurable:true})
      sub.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
    }
    location.hash='content/'+original.id
    await sub.waitFor(()=>assert.ok(document.querySelector('.article-options summary')),{timeout:5000})
    click('.article-options summary')
    const picker=document.querySelector('.article-options input[type=file]')
    Object.defineProperty(picker,'files',{value:[new File(['本机封面'],'封面.png',{type:'image/png'})]})
    picker.dispatchEvent(new window.Event('change',{bubbles:true}))
    await sub.waitFor(()=>assert.match(document.querySelector('.cover-upload').textContent,/正在保存封面/))
    await remote.commit([{...original,title:'其他窗口的稿件',excerpt:'另一份简介'}],original.id)
    const field=document.querySelector('#article-excerpt')
    field.focus()
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(field,'本窗口未完成的简介')
    field.setSelectionRange(2,4)
    field.dispatchEvent(new window.Event('input',{bubbles:true}))
    await sub.waitFor(()=>assert.notEqual(location.hash,'#content/'+original.id))
    const recovered=location.hash.slice('#content/'.length)
    assert.equal(document.querySelector('.article-options').open,true)
    assert.ok(document.activeElement===field)
    assert.deepEqual([field.selectionStart,field.selectionEnd],[2,4])
    decoding.resolve()
    await sub.waitFor(async()=>{
      assert.equal(written.length,1)
      assert.equal((await read()).find(d=>d.id===recovered)?.cover,written[0])
    })
    const saved=await read()
    assert.equal(saved.length,4)
    assert.equal(saved.find(d=>d.id===recovered).excerpt,'本窗口未完成的简介')
    assert.equal(saved.find(d=>d.id===original.id).cover,undefined)
    assert.equal(saved.find(d=>d.id===original.id).excerpt,'另一份简介')
    location.hash='content/'+original.id
    await sub.waitFor(()=>assert.equal(document.querySelector('#article-excerpt')?.value,'另一份简介'))
    assert.equal(document.querySelector('.article-options').open,false)
    assert.equal(document.querySelector('.cover-upload img'),null)
  })

  for(const page of ['targets','editor'])await t.test('a stale '+page+' page cannot dispatch a superseded article',async sub=>{
    const {readTasks}=await import('../../studio/src/tasks.ts')
    const remote=await openWorkspace(()=>assert.fail(),s=>s)
    sub.after(()=>remote.close())
    const latest={...inbound,excerpt:'新简介 '+page}
    await remote.commit([latest],inbound.id)
    window.chrome={runtime:{sendMessage(id,message,reply){reply({error:'仅本地测试'})}}}
    location.hash=page+'/'+inbound.id
    const selector=page==='editor'?'aside .primary:enabled':'.target-footer .action-btn:enabled'
    await sub.waitFor(()=>assert.ok(document.querySelector(selector)),{timeout:5000})
    click(selector)
    await sub.waitFor(()=>assert.ok(document.querySelector('[role=alert]')||location.hash.startsWith('#task/')))
    assert.equal(location.hash,'#'+page+'/'+inbound.id)
    assert.match(document.querySelector('[role=alert]').textContent,/其他窗口修改或删除.*未分发/)
    assert.deepEqual(await readTasks(),[])
    assert.deepEqual((await read()).find(d=>d.id===inbound.id),latest)
  })
  await t.test('editing the stale copy allows dispatch of the recovered revision only',async sub=>{
    const {readTasks}=await import('../../studio/src/tasks.ts')
    const input=document.querySelector('input.title')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,'本地校对稿')
    input.dispatchEvent(new window.Event('input',{bubbles:true}))
    await sub.waitFor(()=>assert.match(document.querySelector('.toast')?.textContent??'',/另存为副本/))
    click('aside .primary:enabled')
    await sub.waitFor(()=>assert.match(location.hash,/^#task\//))
    const tasks=await readTasks()
    assert.equal(tasks.length,1)
    assert.equal(tasks[0].article.title,'本地校对稿')
    assert.notEqual(tasks[0].article.id,inbound.id)
    assert.equal((await read()).find(d=>d.id===inbound.id).excerpt,'新简介 editor')
  })
  await t.test('closing after commit keeps the new manuscript in the mounted library without taking over the editor',async sub=>{
    const current=(await read()).find(d=>d.title==='本地校对稿')
    location.hash='editor/'+current.id
    await ready()
    click('[aria-label="导入文章"]')
    await sub.waitFor(()=>assert.ok(document.querySelector('.markdown-import input[multiple]')))
    const picker=document.querySelector('.markdown-import input[multiple]')
    Object.defineProperty(picker,'files',{value:[new File(['# 已提交的文章\n\n正文'],'稿件.md')]})
    picker.dispatchEvent(new window.Event('change',{bubbles:true}))
    await sub.waitFor(()=>assert.ok(document.querySelector('.markdown-import button.primary')))
    const add=IDBObjectStore.prototype.add
    let closed=0
    sub.mock.method(IDBObjectStore.prototype,'add',function(row,...args){
      if(this.name==='drafts'&&row.draft?.title==='已提交的文章'){
        const tx=this.transaction,complete=tx.oncomplete
        tx.oncomplete=function(event){
          closed++
          click('.markdown-import [aria-label="关闭"]')
          return complete.call(tx,event)
        }
      }
      return add.call(this,row,...args)
    })
    click('.markdown-import button.primary')
    await sub.waitFor(()=>assert.equal(closed,1))
    assert.equal((await read()).filter(d=>d.title==='已提交的文章').length,1)
    assert.equal(location.hash,'#editor/'+current.id)
    assert.equal(document.querySelector('input.title').value,current.title)
    click('[aria-label="我的文章"]')
    await sub.waitFor(()=>assert.ok(document.querySelector('.library-card')))
    assert.equal(document.querySelectorAll('[aria-label="删除文章：已提交的文章"]').length,1)
    const reopened=await openWorkspace(()=>assert.fail(),s=>s)
    assert.equal(reopened.active,current.id)
    reopened.close()
  })
  await t.test('a pending deletion cannot be dismissed or navigated back into a retired editor',async sub=>{
    const article=(await read()).find(d=>d.title==='已提交的文章')
    const remove=IDBObjectStore.prototype.delete
    const receipt=Promise.withResolvers(),release=Promise.withResolvers()
    sub.mock.method(IDBObjectStore.prototype,'delete',function(id){
      if(this.name==='drafts'&&id===article.id){
        const tx=this.transaction,complete=tx.oncomplete
        tx.oncomplete=event=>{
          receipt.resolve()
          release.promise.then(()=>complete.call(tx,event))
        }
      }
      return remove.call(this,id)
    })
    click('[aria-label="删除文章：已提交的文章"]')
    await sub.waitFor(()=>assert.ok(document.querySelector('.library-card dialog[open]')))
    const dialog=document.querySelector('.library-card dialog[open]')
    Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent==='确认删除').click()
    await receipt.promise
    try{
      const cancel=new window.Event('cancel',{cancelable:true})
      dialog.dispatchEvent(cancel)
      assert.ok(cancel.defaultPrevented)
      const unload=new window.Event('beforeunload',{cancelable:true})
      window.dispatchEvent(unload)
      assert.ok(unload.defaultPrevented)
      location.hash='editor/'+article.id
      await sub.waitFor(()=>assert.equal(location.hash,'#library'))
      assert.ok(dialog.open)
      assert.ok(!document.querySelector('input.title'))
    }finally{release.resolve()}
    await sub.waitFor(()=>assert.ok(!document.querySelector('[aria-label="删除文章：已提交的文章"]')))
    assert.ok(!(await read()).some(d=>d.id===article.id))
    click('[aria-label="编辑文章"]')
    await ready()
    assert.equal(document.querySelector('input.title').value,'本地校对稿')
  })
  await t.test('a failed batch restore can retry once and navigation waits for the successful commit',async sub=>{
    const {backupLibrary}=await import('../../studio/src/libraryBackup.ts')
    const originals=await read()
    const saved=['样本甲','样本乙'].map(title=>({title,body:'<p>末段</p>',excerpt:title+'简介',targets:['csdn']}))
    const {blob,filename}=await backupLibrary(saved,new AbortController().signal,()=>{})
    click('[aria-label="我的文章"]')
    await sub.waitFor(()=>assert.ok(document.querySelector('.library-backup')))
    const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent===text)
    button('备份与恢复').click()
    const picker=document.querySelector('.library-backup input')
    Object.defineProperty(picker,'files',{value:[new File([blob],filename)]})
    picker.dispatchEvent(new window.Event('change',{bubbles:true}))
    await sub.waitFor(()=>assert.ok(button('恢复为副本')))
    const put=IDBObjectStore.prototype.put
    const receipt=Promise.withResolvers(),release=Promise.withResolvers()
    let attempts=0
    sub.mock.method(IDBObjectStore.prototype,'put',function(row,...args){
      const result=put.call(this,row,...args)
      if(this.name==='drafts'&&row.draft?.title==='样本乙'){
        const tx=this.transaction,complete=tx.oncomplete
        if(++attempts===1)tx.abort()
        else tx.oncomplete=event=>{
          receipt.resolve()
          release.promise.then(()=>complete.call(tx,event))
        }
      }
      return result
    })
    button('恢复为副本').click()
    await sub.waitFor(()=>assert.match(document.querySelector('.library-backup').textContent,/未能写入/))
    assert.deepEqual(await read(),originals)
    const retry=button('恢复为副本')
    retry.click()
    retry.click()
    await receipt.promise
    try{
      location.hash='history'
      await sub.waitFor(()=>assert.equal(location.hash,'#library'))
      assert.ok(document.querySelector('.library-backup[open]'))
      assert.equal(attempts,2)
    }finally{release.resolve()}
    await sub.waitFor(()=>assert.match(document.querySelector('.library-backup').textContent,/已恢复 2 篇/))
    const restored=await read()
    assert.equal(restored.length,originals.length+2)
    for(const copy of saved){
      const [row]=restored.filter(d=>d.title===copy.title)
      assert.equal(row.excerpt,copy.excerpt)
      assert.equal(row.body,copy.body)
      assert.ok(row.recovered)
    }
    const unload=new window.Event('beforeunload',{cancelable:true})
    window.dispatchEvent(unload)
    assert.equal(unload.defaultPrevented,false)
  })
})
