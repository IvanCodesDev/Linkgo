import assert from 'node:assert/strict'
import {test,after} from 'node:test'
import {createRequire,registerHooks} from 'node:module'
import {createHash} from 'node:crypto'
import {JSDOM} from 'jsdom'
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb'

const studio=createRequire(new URL('../../studio/package.json',import.meta.url))
const {zipSync,unzipSync}=studio('fflate')
const dom=new JSDOM('',{url:'http://127.0.0.1:5176'})
for(const name of ['document','window','Node','NodeFilter','Element','location'])globalThis[name]=dom.window[name]
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
after(()=>{hooks.deregister();dom.window.close()})
const {backupLibrary,inspectLibrary,repairFromBackup,restoreLibrary}=await import('../../studio/src/libraryBackup.ts')
const {renderDraftBody}=await import('../../studio/src/markdown.ts')
const signal=new AbortController().signal
const noop=()=>{}
const image='/_linkgo/files/image/'+createHash('sha256').update('photo').digest('hex')
const pdf='/_linkgo/files/file/0123'
const audio='/_linkgo/files/audio/abcd'
const video='/_linkgo/files/video/5678'
const draft={id:'private-id',title:'城市',excerpt:'摘要',body:'<p>正文</p>',targets:['csdn','csdn','obsolete'],modified:20}
function cache(t){
  const files=new Map([[image,['photo','image/png']],[pdf,['pdf','application/octet-stream']],[audio,['music','audio/mpeg']],[video,['clip','video/mp4']]])
  const reads=[]
  globalThis.caches={has:async()=>true,open:async()=>({async match(path){
    reads.push(path)
    if(!files.has(path))return
    const [body,type]=files.get(path)
    const headers={'Content-Type':type}
    if(path===pdf)headers['Content-Disposition']="attachment; filename*=UTF-8''"+encodeURIComponent('附件.pdf')
    return new Response(body,{headers})
  }})}
  t.after(()=>{delete globalThis.caches})
  t.mock.method(globalThis,'fetch',()=>assert.fail('external network access'))
  return {files,reads}
}
function destination(t){
  const stored=new Map(),writes=[]
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  Object.defineProperty(navigator,'storage',{value:{estimate:async()=>({quota:100000,usage:1})},configurable:true})
  t.after(()=>{delete navigator.serviceWorker;delete navigator.storage})
  globalThis.caches.open=async()=>({
    match:async path=>stored.get(path)?.clone(),
    put:async(path,response)=>{writes.push(path);stored.set(path,response)}
  })
  return {stored,writes}
}
test('library restore keeps same-text Obsidian notes distinct on reimport and in subsequent local history',async t=>{
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {readHistoryPage,saveTask}=await import('../../studio/src/tasks.ts')
  for(const [key,value] of [['indexedDB',new IDBFactory()],['IDBKeyRange',IDBKeyRange]]){
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(globalThis,key,old):Reflect.deleteProperty(globalThis,key))
  }
  t.mock.method(globalThis,'fetch',()=>assert.fail('offline restore'))
  const notes=[crypto.randomUUID(),crypto.randomUUID()].map((noteId,i)=>({
    ...draft,id:'source-'+i,markdown:'正文',source:{platform:'obsidian',noteId},targets:['csdn']
  }))
  const {blob}=await backupLibrary(notes,signal,noop)
  const copies=await restoreLibrary(await inspectLibrary(blob,signal,noop),signal,noop)
  const db=await openWorkspace(()=>({drafts:[],active:''}),body=>body)
  t.after(()=>db.close())
  await db.restoreCopies(copies,copies[0].id)
  for(const [i,note] of notes.entries()){
    const again=await db.importDraft({...note,id:'source-'+crypto.randomUUID()},signal)
    assert.equal(again.id,copies[i].id)
    assert.deepEqual(again.source,note.source)
    await saveTask({article:again,id:'new-'+i,created:1+i})
  }
  assert.equal(db.drafts.length,2)
  for(const [i,note] of notes.entries()){
    const page=await readHistoryPage(1,{obsidianNote:note.source.noteId})
    assert.deepEqual(page.rows.map(row=>row.id),['new-'+i])
  }
  const edit=await db.importDraft({...notes[0],excerpt:'新版简介'},signal)
  assert.notEqual(edit.id,copies[0].id)
  assert.equal(db.drafts.length,3)
})

test('the backup includes only a valid Obsidian note identifier and no vault location or access settings',async()=>{
  const valid=crypto.randomUUID()
  const inputs=[valid,undefined,'private-dir/note.md',valid+'\nmore','-'.repeat(36),[valid],null]
  const notes=inputs.map(noteId=>({...draft,markdown:'正文',source:{platform:'obsidian',noteId,path:'private-dir/笔记.md'},
    destinations:{obsidian:{id:'secret-vault',account:'private-profile'}}}))
  const {blob}=await backupLibrary(notes,signal,noop)
  const json=new TextDecoder().decode(unzipSync(new Uint8Array(await blob.arrayBuffer()))['linkgo-library.json'])
  assert.doesNotMatch(json,/private-dir|secret-vault|private-profile|private-id|destinations/)
  const expected=inputs.map((_,i)=>i?{platform:'obsidian'}:{platform:'obsidian',noteId:valid})
  assert.deepEqual(JSON.parse(json).articles.map(row=>row.source),expected)
  const plan=await inspectLibrary(blob,signal,noop)
  assert.deepEqual(plan.articles.map(row=>row.source),expected)
})

test('library backup keeps crop framing and shared originals even when no body references them',async t=>{
  const {files,reads}=cache(t)
  const cropped='/_linkgo/files/image/'+createHash('sha256').update('crop').digest('hex')
  files.set(cropped,['crop','image/png'])
  const coverCrop={original:image,ratio:'1:1',x:.3,y:.5,zoom:1.25}
  const item={...draft,cover:cropped,coverCrop,variants:{csdn:{cover:cropped,coverCrop}}}
  const {blob}=await backupLibrary([item],signal,noop)
  assert.deepEqual(reads.sort(),[image,cropped].sort())
  const plan=await inspectLibrary(blob,signal,noop)
  const {stored}=destination(t)
  const [copy]=await restoreLibrary(plan,signal,noop)
  assert.deepEqual(copy.coverCrop,coverCrop)
  assert.deepEqual(copy.variants.csdn.coverCrop,coverCrop)
  assert.equal(await stored.get(copy.coverCrop.original).text(),'photo')
  assert.equal(await stored.get(copy.cover).text(),'crop')
  await assert.rejects(backupLibrary([{...item,coverCrop:{...coverCrop,zoom:0}}],signal,noop),/备份不完整/)
})

test('library ZIP keeps Markdown, shared cover, audio/video and file names across origins without network access',async t=>{
  const {reads}=cache(t)
  const code=String.fromCharCode(96)+pdf+String.fromCharCode(96)
  const markdown=['# 出行 $x$','![图]('+location.origin+image+')','[记录][pdf]','[音频]('+audio+')','[视频]('+video+')',code,
    '![外链](https://example.org/p.png)','[pdf]: '+pdf].join('\n\n')
  const original={...draft,markdown,cover:image,source:{platform:'csdn',url:'https://blog.csdn.net/walker/article/details/123456?utm_source=reader'}}
  original.body=renderDraftBody(original)
  const legacy={...draft,id:'second',body:'<img src="'+image+'"><a href="'+pdf+'">附件</a>'}
  const {blob,filename}=await backupLibrary([original,legacy],signal,noop)
  assert.match(filename,/^LinkGo-文章库-.*\.zip$/)
  assert.deepEqual(reads.sort(),[image,audio,video,pdf].sort())
  dom.reconfigure({url:'http://localhost:5176'})
  t.after(()=>dom.reconfigure({url:'http://127.0.0.1:5176'}))
  const plan=await inspectLibrary(blob,signal,noop)
  assert.equal(plan.files.size,4)
  assert.equal(plan.files.get(pdf).file.name,'附件.pdf')
  assert.equal(await plan.files.get(image).file.text(),'photo')
  const {writes,stored}=destination(t)
  const [first,second]=await restoreLibrary(plan,signal,noop)
  const attachment=writes.find(p=>p.includes('/file/'))
  assert.equal(decodeURIComponent(stored.get(attachment).headers.get('Content-Disposition')),"attachment; filename*=UTF-8''附件.pdf")
  assert.notEqual(first.id,second.id)
  assert.notEqual(first.id,draft.id)
  assert.equal(first.recovered,true)
  assert.equal(first.cover,image)
  assert.equal(first.modified,20)
  assert.equal(first.source.url,'https://blog.csdn.net/walker/article/details/123456')
  assert.deepEqual(first.targets,['csdn'])
  assert.equal(first.excerpt,'摘要')
  assert.ok(first.markdown.includes(code))
  assert.ok(first.markdown.includes('![外链](https://example.org/p.png)'))
  assert.ok(first.markdown.includes('[pdf]: '+attachment))
  assert.ok(first.markdown.includes('![图]('+image+')'))
  assert.ok(second.body.includes('href="'+attachment+'"'))
  for(const target of writes)assert.ok(renderDraftBody(first).includes(target))
  assert.equal(original.markdown,markdown)
  assert.equal(writes.length,4)
  const [again]=await restoreLibrary(plan,signal,noop)
  assert.equal(again.markdown,first.markdown)
  assert.notEqual(again.id,first.id)
  assert.equal(writes.length,4)
})

test('a cold backup read is retried before any bytes are added to the archive',async t=>{
  const {reads}=cache(t)
  const open=caches.open
  const notes=[{...draft,cover:image,markdown:'[附件]('+pdf+')'}]
  let opens=0
  caches.open=async()=>{
    const reader=await open()
    if(++opens!==1)return reader
    return {match:async path=>{
      const response=await reader.match(path)
      if(reads.length===2)response.blob=async()=>{throw new DOMException('cold','NotReadableError')}
      return response
    }}
  }
  const {blob}=await backupLibrary(notes,signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  assert.equal(opens,2)
  assert.equal(reads.length,3)
  assert.equal(reads[1],reads[2])
  assert.equal(plan.files.size,2)
  assert.equal(await plan.files.get(image).file.text(),'photo')
  assert.equal(await plan.files.get(pdf).file.text(),'pdf')
  caches.has=async()=>false
  await assert.rejects(backupLibrary(notes,signal,noop),/缺少本地文件/)
  assert.equal(opens,2,'inventory must not create a missing cache')
})

test('restore checks the original again after an interrupted lookup before reusing or rejecting it',async t=>{
  cache(t)
  const {blob}=await backupLibrary([{...draft,cover:image}],signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  const {stored,writes}=destination(t)
  const open=caches.open
  let reads=0
  caches.open=async()=>({...await open(),match:async path=>{
    if(++reads%2===1)throw new TypeError('disconnected')
    return stored.get(path)?.clone()
  }})
  stored.set(image,new Response('wrong',{headers:{'Content-Type':'image/png'}}))
  await assert.rejects(restoreLibrary(plan,signal,noop),/未覆盖/)
  assert.equal(await stored.get(image).clone().text(),'wrong')
  stored.set(image,new Response('photo',{headers:{'Content-Type':'image/png'}}))
  assert.equal((await restoreLibrary(plan,signal,noop))[0].cover,image)
  assert.equal(reads,4)
  assert.deepEqual(writes,[])
})

test('repairing a missing local photo does not require an extra cache open before writing',async t=>{
  cache(t)
  const {blob}=await backupLibrary([{...draft,cover:image}],signal,noop)
  const {stored,writes}=destination(t)
  let opens=0
  const open=caches.open
  caches.open=async()=>{
    if(++opens===1)throw new DOMException('starting','AbortError')
    return open()
  }
  assert.deepEqual(await repairFromBackup(blob,[image],signal,noop),[image])
  assert.equal(opens,2)
  assert.deepEqual(writes,[image])
  assert.equal(await stored.get(image).clone().text(),'photo')
})

test('backup refuses missing files, corrupt cached pictures and invalid cover links',async t=>{
  const {files}=cache(t)
  files.delete(pdf)
  await assert.rejects(backupLibrary([{...draft,markdown:'[文件]('+pdf+')'}],signal,noop),/缺少本地文件/)
  files.set(image,['wrong','image/png'])
  await assert.rejects(backupLibrary([{...draft,cover:image}],signal,noop),/图片校验失败/)
  await assert.rejects(backupLibrary([{...draft,cover:'javascript:alert(0)'}],signal,noop),/不完整/)
  files.set(video,['x','text/plain'])
  await assert.rejects(backupLibrary([{...draft,markdown:'[视频]('+video+')'}],signal,noop),/类型不符/)
  globalThis.caches.open=async()=>({match:async()=>({
    ok:true,headers:new Headers({'Content-Length':String(257*1024*1024)}),
    blob:()=>assert.fail('oversize media must not be loaded')
  })})
  await assert.rejects(backupLibrary([{...draft,markdown:'[视频]('+video+')'}],signal,noop),/超过 256 MB/)
})

test('backup and Markdown export refuse partial legacy files even when their cache entry looks successful',async t=>{
  const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
  cache(t)
  const {stored}=destination(t)
  const source='[报告.pdf]('+pdf+')'
  const backup=()=>backupLibrary([{...draft,markdown:source}],signal,noop)
  const markdown=()=>exportMarkdown({title:'模拟文章',source,images:new Map()},signal,noop)
  const type={'Content-Type':'application/octet-stream'}
  for(const init of [{status:206,headers:type},{headers:{...type,'Content-Range':'bytes 0-2/12'}},
    {headers:{...type,'Content-Length':'12'}},{headers:{...type,'Content-Length':'2'}}]){
    stored.set(pdf,new Response('pdf',init))
    await assert.rejects(backup(),/本地文件不完整/)
    await assert.rejects(markdown(),/无法读取/)
  }
  for(const headers of [type,{...type,'Content-Length':'3'}]){
    stored.set(pdf,new Response('pdf',{headers}))
    assert.equal((await inspectLibrary((await backup()).blob,signal,noop)).files.size,1)
    assert.ok((await markdown()).filename.endsWith('.zip'))
  }
})

test('restore rejects conflicting content lengths without overwriting the cached original',async t=>{
  cache(t)
  const {blob}=await backupLibrary([{...draft,cover:image}],signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  const {stored,writes}=destination(t)
  stored.set(image,new Response('photo',{headers:{'Content-Type':'image/png','Content-Length':'4'}}))
  await assert.rejects(restoreLibrary(plan,signal,noop),/未覆盖/)
  assert.deepEqual(writes,[])
  assert.deepEqual(await repairFromBackup(blob,[image],signal,noop),[image])
  assert.equal(stored.get(image).headers.get('Content-Length'),'5')
  assert.equal((await restoreLibrary(plan,signal,noop))[0].cover,image)
  assert.deepEqual(writes,[image])
})

test('library restore keeps distinct PDF page anchors and temporal media offsets on shared files',async t=>{
  cache(t)
  const markdown=['[第一页]('+location.origin+pdf+'#page=1)','[第二页][ref]','[ref]: '+pdf+'#page=2',
    '<details><summary>片段</summary><video src="'+video+'#t=4,9"></video></details>',
    '\x60'+pdf+'#page=3\x60'].join('\n\n')
  const original={...draft,markdown}
  original.body=renderDraftBody(original)
  const {blob}=await backupLibrary([original],signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  assert.equal(plan.files.size,2)
  const {writes}=destination(t)
  const [copy]=await restoreLibrary(plan,signal,noop)
  const file=writes.find(path=>path.includes('/file/'))
  const clip=writes.find(path=>path.includes('/video/'))
  assert.ok(copy.markdown.includes('[第一页]('+file+'#page=1)'),copy.markdown)
  assert.ok(copy.markdown.includes('[ref]: '+file+'#page=2'))
  assert.ok(copy.markdown.includes('\x60'+pdf+'#page=3\x60'))
  for(const body of [copy.body,renderDraftBody(copy)]){
    assert.ok(body.includes(file+'#page=1'))
    assert.ok(body.includes(file+'#page=2'))
    assert.ok(body.includes(clip+'#t=4,9'))
  }
})

test('embedded HTML tables, details and bracketed URLs point to restored files without changing code samples',async t=>{
  cache(t)
  const table='<table><tr><td><a href="'+pdf+'">附件</a></td></tr></table>'
  const details='<details><summary>视频</summary><video src="'+video+'"></video></details>'
  const source=[table,details,'[文档](<'+pdf+'>)','<'+location.origin+pdf+'>','~~~html',table,'~~~'].join('\n\n')
  const original={...draft,markdown:source}
  original.body=renderDraftBody(original)
  const {blob}=await backupLibrary([original],signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  const {writes}=destination(t)
  const [copy]=await restoreLibrary(plan,signal,noop)
  const file=writes.find(url=>url.includes('/file/'))
  const clip=writes.find(url=>url.includes('/video/'))
  assert.ok(copy.markdown.includes('[文档](<'+file+'>)'))
  assert.ok(copy.markdown.includes('['+location.origin+pdf+']('+file+')'),copy.markdown)
  assert.ok(copy.markdown.includes('~~~html\n\n'+table+'\n\n~~~'))
  for(const html of [copy.body,renderDraftBody(copy)]){
    const content=document.createElement('template')
    content.innerHTML=html
    assert.equal(content.content.querySelector('table a')?.getAttribute('href'),file)
    assert.equal(content.content.querySelector('details video')?.getAttribute('src'),clip)
  }
})

test('the two ZIP entry points identify the other backup format and explain where to open it',async()=>{
  const {inspectArchive}=await import('../../studio/src/markdownArchive.ts')
  const {blob}=await backupLibrary([draft],signal,noop)
  await assert.rejects(inspectArchive(new File([blob],'renamed.zip'),signal),/我的文章.*备份与恢复/)
  const single=new Blob([zipSync({'article.md':new TextEncoder().encode('# Example')},{level:0})])
  await assert.rejects(inspectLibrary(single,signal,noop),/单篇 Markdown.*导入/)
})

test('restore rejects tampering, unexpected paths, compressed entries, malformed and oversized backups before writes',async t=>{
  cache(t)
  const {blob}=await backupLibrary([{...draft,cover:image}],signal,noop)
  const data=unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const pack=(patch,level=0)=>new Blob([zipSync({...data,...patch},{level})])
  const invalid=file=>assert.rejects(inspectLibrary(file,signal,noop),/不完整/)
  await invalid(pack({'files/1':new Uint8Array([1,2,3])}))
  await invalid(pack({'linkgo-library.json':new TextEncoder().encode('{}')}))
  await invalid(pack({'../outside':new Uint8Array([0])}))
  await invalid(pack({},6))
  await invalid(blob.slice(0,-5))
  await assert.rejects(inspectLibrary({size:300*1024*1024,arrayBuffer:()=>assert.fail()},signal,noop),/超过/)
})

test('a verified ZIP repairs only the requested media and attachments, including resources from an older backup',async t=>{
  cache(t)
  const original={...draft,cover:image,markdown:'[记录]('+pdf+')\n\n[声音]('+audio+')\n\n[视频]('+video+')'}
  const previous=await backupLibrary([original],signal,noop)
  const {stored,writes}=destination(t)
  const [copy]=await restoreLibrary(await inspectLibrary(previous.blob,signal,noop),signal,noop)
  const modern=await backupLibrary([copy],signal,noop)
  const attachment=writes.find(path=>path.includes('/file/'))
  const sound=writes.find(path=>path.includes('/audio/'))
  const clip=writes.find(path=>path.includes('/video/'))
  assert.ok(attachment&&sound&&clip)
  stored.clear()
  writes.length=0
  assert.deepEqual(await repairFromBackup(previous.blob,[attachment,video],signal,noop),[attachment])
  assert.deepEqual(await repairFromBackup(modern.blob,[clip,clip],signal,noop),[clip])
  assert.deepEqual(writes,[attachment,clip])
  assert.equal(await stored.get(clip).clone().text(),'clip')
  assert.equal(await stored.get(attachment).clone().text(),'pdf')
  const controller=new AbortController()
  await assert.rejects(repairFromBackup(modern.blob,[sound],controller.signal,text=>{
    if(text.includes('补回'))controller.abort()
  }),{name:'AbortError'})
  assert.equal(stored.has(sound),false)
  stored.set(clip,new Response('fake',{headers:{'Content-Type':'video/mp4'}}))
  await assert.rejects(backupLibrary([{...draft,markdown:'[视频]('+clip+')'}],signal,noop),/本地文件校验失败/)
  stored.get(attachment).headers.set('Content-Disposition',"attachment; filename*=UTF-8''different.pdf")
  await assert.rejects(backupLibrary([{...draft,markdown:'[文档]('+attachment+')'}],signal,noop),/本地文件校验失败/)
})

test('large backup and restore both honour cancellation between batches',async t=>{
  cache(t)
  const batch=Array.from({length:66},()=>({...draft,cover:image,markdown:'[文件]('+pdf+')'}))
  const abort=new AbortController()
  await assert.rejects(backupLibrary(batch,abort.signal,()=>abort.abort()),{name:'AbortError'})
  const {blob}=await backupLibrary(batch,signal,noop)
  const cancelled=new AbortController()
  await assert.rejects(inspectLibrary(blob,cancelled.signal,()=>cancelled.abort()),{name:'AbortError'})
  const plan=await inspectLibrary(blob,signal,noop)
  const {writes}=destination(t)
  const stopped=new AbortController()
  await assert.rejects(restoreLibrary(plan,stopped.signal,text=>{
    if(text.startsWith('正在恢复文件 2'))stopped.abort()
  }),{name:'AbortError'})
  assert.equal(writes.length,1)
  const copies=await restoreLibrary(plan,signal,noop)
  assert.equal(copies.length,66)
  assert.equal(writes.length,2)
})

test('restore checks available space for missing bytes only and never overwrites a mismatched cached image',async t=>{
  cache(t)
  const {blob}=await backupLibrary([{...draft,cover:image,markdown:'[音频]('+audio+')'}],signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  const {stored,writes}=destination(t)
  navigator.storage.estimate=async()=>({quota:100,usage:95})
  await assert.rejects(restoreLibrary(plan,signal,noop),/可用空间不足/)
  assert.equal(writes.length,0)
  stored.set(image,new Response('wrong',{headers:{'Content-Type':'image/png'}}))
  await assert.rejects(restoreLibrary(plan,signal,noop),/未覆盖/)
  assert.equal(writes.length,0)
  stored.set(image,new Response('photo',{headers:{'Content-Type':'image/png'}}))
  await restoreLibrary(plan,signal,noop)
  assert.equal(writes.length,1)
  navigator.storage.estimate=async()=>{throw new Error('unavailable')}
  stored.clear()
  await restoreLibrary(plan,signal,noop)
  assert.equal(writes.length,3)
})

test('device transfer includes a platform-only cover and strips private destinations',async t=>{
  const {files}=cache(t)
  const legacyPath='/_linkgo/files/image/abcd'
  files.set(legacyPath,files.get(image))
  const article={...draft,variants:{juejin:{title:'独立',excerpt:'专用',cover:legacyPath},csdn:{cover:''}},destinations:{yuque:{id:'personal'}}}
  const {blob}=await backupLibrary([article],signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  assert.equal(plan.files.size,1)
  const {writes,stored}=destination(t)
  stored.set(legacyPath,new Response('collision',{headers:{'Content-Type':'image/png'}}))
  const [copy]=await restoreLibrary(plan,signal,noop)
  assert.equal(copy.destinations,undefined)
  assert.equal(copy.variants.juejin.title,'独立')
  assert.equal(copy.variants.juejin.excerpt,'专用')
  assert.notEqual(copy.variants.juejin.cover,legacyPath)
  assert.ok(writes.includes(copy.variants.juejin.cover))
  assert.equal(copy.variants.csdn.cover,'')
})

test('backup and restore accept raster data covers shared by a platform variant and reject active data formats',async t=>{
  cache(t)
  const cover='data:image/apng;name=plot.apng;base64,iVBORw0KGgo='
  const imageArticle={...draft,cover,variants:{cnblogs:{cover},aistudio:{cover:'data:image/jpg;base64,/9j/'}}}
  const backup=await backupLibrary([imageArticle],signal,noop)
  const plan=await inspectLibrary(backup.blob,signal,noop)
  assert.equal(plan.articles[0].cover,cover)
  assert.deepEqual(plan.articles[0].variants.cnblogs.cover,cover)
  assert.equal(plan.articles[0].variants.aistudio.cover,imageArticle.variants.aistudio.cover)
  for(const src of ['data:image/svg+xml;base64,PHN2Zy8+','data:text/html;base64,WA==','javascript:bad()']){
    await assert.rejects(backupLibrary([{...draft,cover:src}],signal,noop),/不完整/)
    await assert.rejects(backupLibrary([{...draft,variants:{cnblogs:{cover:src}}}],signal,noop),/不完整/)
  }
})

test('library backup retains escaped image and PDF anchors inside a table after remapping',async t=>{
  cache(t)
  const markdown=['|图片|附录|','|---|---|',
    '|![图]('+image+'#sun\\|rise)|[章节]('+pdf+'#A&amp;copy;)|',
    '|![图]('+image+'#图二)|[页码]('+pdf+'#page=4&amp;view=Fit)|'].join('\n')
  const source={...draft,markdown}
  source.body=renderDraftBody(source)
  const {blob}=await backupLibrary([source],signal,noop)
  const plan=await inspectLibrary(blob,signal,noop)
  assert.equal(plan.files.size,2)
  const {writes}=destination(t)
  const [copy]=await restoreLibrary(plan,signal,noop)
  const pic=writes.find(path=>path.includes('/image/'))
  const file=writes.find(path=>path.includes('/file/'))
  assert.match(copy.markdown,/#sun%7Crise/)
  assert.match(copy.markdown,/#A%26copy;/)
  for(const body of [copy.body,renderDraftBody(copy)]){
    const root=document.createElement('template')
    root.innerHTML=body
    const rows=Array.from(root.content.querySelectorAll('tbody tr'))
    assert.deepEqual(rows.map(row=>row.cells.length),[2,2])
    assert.deepEqual(rows.map(row=>row.querySelector('img').getAttribute('src')),[pic+'#sun%7Crise',pic+'#%E5%9B%BE%E4%BA%8C'])
    assert.deepEqual(rows.map(row=>row.querySelector('a').getAttribute('href')),[file+'#A%26copy;',file+'#page=4&view=Fit'])
  }
})
