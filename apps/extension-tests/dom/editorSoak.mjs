// Opt-in, real-clock long-article editing and backup exercise. No browser accounts or network access.
// Run from the repo root with node apps/extension-tests/dom/editorSoak.mjs [seconds].
import assert from 'node:assert/strict'
import {createRequire,registerHooks} from 'node:module'
import {setTimeout as sleep} from 'node:timers/promises'
import {IDBFactory} from 'fake-indexeddb'
import {JSDOM} from 'jsdom'

const seconds=Number(process.argv[2]??300)
assert.ok(Number.isInteger(seconds)&&seconds>=30&&seconds<=86400)
const dom=new JSDOM('',{url:'http://127.0.0.1:5176',pretendToBeVisual:true})
for(const key of ['window','document','location','CustomEvent','HTMLElement','Element'])globalThis[key]=dom.window[key]
globalThis.indexedDB=new IDBFactory()
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const {openWorkspace,DraftConflict}=await import('../../studio/src/workspace.ts')
const {cleanBody}=await import('../../studio/src/data.ts')
const {createEditorRenderer,distributionMarkdown}=await import('../../studio/src/markdown.ts')
const {importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {inspectArchive,inspectBackupFolder}=await import('../../studio/src/markdownArchive.ts')
const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
const {unzipSync}=createRequire(new URL('../../studio/package.json',import.meta.url))('fflate')
const local=n=>'/_linkgo/files/image/'+n.toString(16).padStart(64,'0')
const photo=new Blob([Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))],{type:'image/png'})
const source=Array.from({length:24},(_,i)=>[
  '#'.repeat(i%6+1)+' 第 '+(i+1)+' 节',
  ('采样位置 '+i+'，取值范围 $x_i$，其中 **异常值** 需重新测量。').repeat(14),
  '![配图 '+i+']('+local(i%12)+' "图示")',
  '|位置|数值|\n|---|---|\n|'+i+'|123|',
  '~~~js\nconst sample = '+i+'\n~~~'
].join('\n\n')).join('\n\n')
const initial={id:'a',title:'本地长文 [记录]',body:'<p>正文</p>',targets:[]}
// Synthetic files only. Each image appears twice in the long article.
const localFiles=Array.from({length:12},(_,i)=>new Request(new URL(local(i),location.origin)))
globalThis.caches={
  has:async name=>name==='linkgo-article-files-v1',
  open:async()=>({
    keys:async()=>localFiles,
    match:async()=>({headers:new Headers({'Content-Length':String(photo.size)})})
  })
}
const open=()=>openWorkspace(()=>({active:'a',drafts:[initial]}),cleanBody)
const editor=await open()
const render=createEditorRenderer()
const now=Date.now()
// Report cold startup separately. These timings cover conversion and cleanup,
// not browser layout, file access or IndexedDB commits.
const renderTimes=[]
function renderStats(){
  const [first,...warm]=renderTimes
  warm.sort((a,b)=>a-b)
  const percentile=p=>Number(warm[Math.ceil(warm.length*p)-1].toFixed(2))
  return {samples:renderTimes.length,first:Number(first.toFixed(2)),p50:percentile(.5),p95:percentile(.95)}
}
let rounds=0,conflicts=0,cancelled=0
const elapsed=()=>Math.floor((Date.now()-now)/1000)
async function exercise(){
  const other=await open()
  try{
    const change=order=>{
      const markdown=source+'\n\n校对 '+rounds+'-'+order
      const start=performance.now()
      const body=render(markdown,new Map())
      renderTimes.push(performance.now()-start)
      return {...initial,markdown,body,cover:local(3)}
    }
    const drafts=[change(1),change(2),change(3)]
    const latest=drafts.at(-1)
    await Promise.all(drafts.map(d=>editor.commit([d],d.id)))
    await assert.rejects(other.commit([{...initial,title:'迟到的修改'}],'a'),DraftConflict)
    conflicts++
    const reopened=await open()
    const saved=reopened.drafts[0]
    reopened.close()
    assert.equal(saved.markdown,latest.markdown)
    assert.equal(saved.body,latest.body)
    assert.equal(distributionMarkdown(saved.markdown,saved.body),saved.markdown)
    const snap={title:saved.title,source:saved.markdown,images:new Map(),cover:saved.cover}
    if(rounds%4===0){
      const c=new AbortController()
      await assert.rejects(exportMarkdown(snap,c.signal,()=>{},async()=>{c.abort();return photo}),{name:'AbortError'})
      cancelled++
    }
    const {signal}=new AbortController()
    // The other tab has never loaded this revision. A full backup must
    // include it, but a selection of stale records must not be substituted.
    const [snapshot]=await other.backupSnapshot(other.drafts,true,signal)
    assert.equal(snapshot.markdown,latest.markdown)
    assert.equal(snapshot.body===latest.body,true,'Backup has stale HTML')
    assert.equal(snapshot.cover,latest.cover)
    await assert.rejects(other.backupSnapshot(other.drafts,false,signal),/重新选择/)
    const usage=await inspectStorage(signal)
    assert.deepEqual(usage.current,{count:12,bytes:12*photo.size,unknown:0})
    assert.equal(usage.unused.count,0)
    assert.deepEqual(usage.problems,[])
    const {blob}=await exportMarkdown(snap,signal,()=>{},async()=>photo)
    const zip=unzipSync(new Uint8Array(await blob.arrayBuffer()))
    assert.equal(Object.keys(zip).length,13)
    const files=Object.entries(zip).map(([path,bytes])=>{
      const file=new File([bytes],path.split('/').pop())
      Object.defineProperty(file,'webkitRelativePath',{value:'备份/'+path})
      return file
    })
    const plan=rounds%2===0
      ?await inspectArchive(new File([blob],'本地长文.zip'),signal)
      :await inspectBackupFolder(files,signal)
    assert.ok(plan.archive)
    assert.deepEqual(plan.missing,[])
    assert.equal(plan.pictures.length,24)
    assert.equal(plan.files.length,12)
    let seq=0
    const restored=await importMarkdown(plan,signal,()=>{},async()=>local(seq++))
    assert.equal(restored.markdown,saved.markdown)
    assert.equal(restored.body===saved.body,true,'Restored HTML changed')
    assert.equal(restored.cover,saved.cover)
    assert.equal(seq,12)
    assert.equal(restored.title,saved.title)
  }finally{other.close()}
}
try{
  while(elapsed()<seconds){
    await exercise()
    rounds++
    if(rounds%12===1)console.log({elapsed:elapsed(),rounds,conflicts,cancelled,characters:source.length})
    await sleep(Math.min(20000,Math.max(0,seconds*1000-(Date.now()-now))))
  }
  console.log({elapsed:elapsed(),rounds,conflicts,cancelled,images:24*rounds,crossTabBackups:rounds,
    directZip:Math.ceil(rounds/2),extracted:Math.floor(rounds/2),renderMs:renderStats()})
}finally{
  editor.close()
  hooks.deregister()
  dom.window.close()
}
