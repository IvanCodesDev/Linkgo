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
for(const key of ['window','document','location','CustomEvent','HTMLElement','Element','Node','NodeFilter','DOMParser'])globalThis[key]=dom.window[key]
globalThis.indexedDB=new IDBFactory()
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const {openWorkspace,DraftConflict}=await import('../../studio/src/workspace.ts')
const {cleanBody}=await import('../../studio/src/data.ts')
const {createEditorRenderer,distributionMarkdown}=await import('../../studio/src/markdown.ts')
const {clipboardImages}=await import('../../studio/src/clipboardImages.ts')
const {platformPaste}=await import('../../studio/src/platformClipboard.ts')
const {prepareEditorPaste}=await import('../../studio/src/pasteReferences.ts')
const {Text}=createRequire(new URL('../../studio/package.json',import.meta.url))('@codemirror/state')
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
    match:async()=>({ok:true,status:200,headers:new Headers({'Content-Length':String(photo.size)})})
  })
}
const open=()=>openWorkspace(()=>({active:'a',drafts:[initial]}),cleanBody)
const editor=await open()
const render=createEditorRenderer()
// Compare the same highlighted document with and without paragraph reuse.
// Changing an unused image binding forces cleanup without changing the HTML.
function measureParagraphEdits(){
  const cached=createEditorRenderer(),full=createEditorRenderer()
  const stable=new Map([['unused','0']])
  const sample=[],baseline=[]
  for(let i=0;i<25;i++){
    const markdown=source.replace('第 13 节','第 13 节\n\n本次记录 '+i+' 的测量结果。')
    let a
    const read=(fn,images,times)=>{
      const start=performance.now()
      const html=fn(markdown,images)
      if(i>0)times.push(performance.now()-start)
      return html
    }
    const changed=new Map([['unused',String(i)]])
    if(i%2===0)a=read(cached,stable,sample)
    const b=read(full,changed,baseline)
    if(i%2===1)a=read(cached,stable,sample)
    assert.ok(a===b&&a.includes('本次记录 '+i+' 的测量结果。'),'paragraph edit must match a complete render')
  }
  function median(values){
    values.sort((a,b)=>a-b)
    const middle=values.length/2
    return Number(((values[middle-1]+values[middle])/2).toFixed(2))
  }
  console.log({paragraphEdits:sample.length,characters:source.length,medianMs:{reuse:median(sample),full:median(baseline)}})
}
measureParagraphEdits()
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
    // Import a mixed desktop clipboard as part of the same round trip.
    // Reuse two existing assets, with files in reverse clipboard order.
    const {signal}=new AbortController()
    const a=rounds%12,b=(rounds+1)%12
    const clipboardFiles=[b,a].map(i=>new File([photo],i+'.png',{type:photo.type}))
    const html='<h3>校对图</h3><blockquote><ul><li><label><input type="checkbox" checked></label><div><p>甲<img src="cid:'+a+'.png">乙<img data-tex="x_i" src="blob:math"></p>'+
      '<ol start="7"><li>核对<img src="file:///private/'+b+'.png">丙</li></ol><p>本项完成</p></div></li>'+
      '<li data-checked="false">等待复核</li></ul></blockquote>'
    const pasted=await clipboardImages(html,clipboardFiles)(signal,()=>{},async file=>local(Number.parseInt(file.name)))
    assert.equal(pasted.missing,0)
    assert.doesNotMatch(pasted.source,/file:|cid:|blob:/)
    assert.ok(pasted.source.indexOf(local(a))>=0&&pasted.source.indexOf(local(a))<pasted.source.indexOf(local(b)))
    assert.ok(pasted.source.includes('$x_i$'))
    assert.match(pasted.source,/\[x\] 甲.*7\. +核对.*本项完成.*\[ \] 等待复核/s)
    const inline='开头\n\n<figure><a href="https://example.org/plot"><picture><source srcset="https://img.test/'+a+'.png?token=expired 2x">'+
      '<img alt="测量 [A]" src="loading.gif"></picture></a><figcaption>中间 \x60<img src="sample.png">\x60</figcaption></figure>'+
      '<figure><img src="file:///private/'+b+'.png" alt="本地">'+
      '<figcaption>校对图组 · <a href="https://example.org/notes">数据说明</a></figcaption></figure>\n\n图注[^数据]与对照[^数据]\n\n'+
      '[^数据]: 数据来源\n    结尾![重复](https://img.test/'+a+'.png?token=expired)'
    const paste=platformPaste(document.createElement('template'),inline,clipboardFiles)
    const stored=[]
    const mixed=await paste(signal,()=>{},async file=>{
      const path=local(Number.parseInt(file.name))
      stored.push(path)
      return path
    },async()=>{throw Error('expired')})
    assert.equal(mixed.missing+mixed.linked,0)
    assert.deepEqual(stored.sort(),[local(a),local(b)].sort())
    assert.doesNotMatch(mixed.source,/linkgoasset|file:|expired|loading\.gif/)
    assert.match(mixed.source,/校对图组 · \[数据说明\]\(https:\/\/example\.org\/notes\)/)
    assert.match(mixed.source,/中间 \x60<img src="sample\.png">\x60\n\n!\[本地\]/)
    const conditional='| 计算 | 命令 | 结尾 |\n| --- | --- | --- |\n| $P(A\\|B)$ | \x60cat a \\| sort\x60 | 保留<br>下一行 |'
    const table=document.createElement('template')
    table.innerHTML='<table><thead><tr><th colspan="3">分组明细</th></tr></thead><tbody>'+
      Array.from({length:100},(_,i)=>'<tr>'+(i?'':'<td rowspan="0">测量组</td>')+
        '<td style="text-align:right">'+i+'</td><td>'+(i===49?'<img src="cid:'+a+'.png">':
          i===99?'<pre><code>last()\n\n    finish()</code></pre>':'样本 '+i)+'</td></tr>').join('')+'</tbody></table>'+
      '<div style="display:table"><div style="display:table-row">'+
      '<span role="cell" aria-colindex="4" style="white-space:pre-line">上限\n下限</span>'+
      '<span role="cell" aria-colindex="6">复核</span></div></div>'
    const tablePaste=platformPaste(table,'',[clipboardFiles[1]])
    const grid=await tablePaste(signal,()=>{},async file=>local(Number.parseInt(file.name)))
    assert.equal(grid.missing+grid.linked,0)
    assert.match(grid.source,/rowspan="100"/)
    assert.ok(grid.source.includes('<td>上限<br>下限</td><td></td><td>复核</td>'))
    assert.match(grid.source,/last\(\)&#10;&#10;    finish\(\)/)
    const original=source+'\n\n'+conditional+'\n\n'+pasted.source+'\n\n'+mixed.source+'\n\n'+grid.source+'\n\n[甲][ref]\n\n[ref]: https://example.org/a'
    const doc=Text.of(original.split('\n'))
    const addition=prepareEditorPaste(doc,{from:doc.length,to:doc.length},'补充[^数据] [乙][ref]\n\n[^数据]: 复核\n\n[ref]: https://example.org/b')
    const change=order=>{
      const markdown=original+addition+'\n\n校对 '+rounds+'-'+order
      const start=performance.now()
      const body=render(markdown,new Map())
      renderTimes.push(performance.now()-start)
      return {...initial,markdown,body,cover:local(3),excerpt:'  图文验收 '+rounds+'-'+order+'\n公式与配图 👩‍💻  '}
    }
    const drafts=[change(1),change(2),change(3)]
    const latest=drafts.at(-1)
    await Promise.all(drafts.map(d=>editor.commit([d],d.id)))
    await assert.rejects(other.commit([{...initial,title:'迟到的修改'}],'a'),DraftConflict)
    conflicts++
    const reopened=await open()
    const saved=reopened.drafts[0]
    reopened.close()
    assert.equal(saved.excerpt,latest.excerpt)
    assert.equal(saved.markdown,latest.markdown)
    assert.equal(saved.body,latest.body)
    assert.ok(saved.body.includes('保留<br>下一行'))
    assert.ok(saved.body.includes('cat a | sort'))
    assert.equal(saved.body.match(/href="#lg-note-1"/g)?.length,2)
    assert.ok(saved.body.includes('href="#lg-note-1-2"'))
    assert.ok(saved.body.includes('href="#lg-note-2"'))
    assert.ok(saved.body.includes('href="https://example.org/a">甲</a>'))
    assert.ok(saved.body.includes('href="https://example.org/b">乙</a>'))
    assert.equal(distributionMarkdown(saved.markdown,saved.body),saved.markdown)
    const snap={title:saved.title,excerpt:saved.excerpt,source:saved.markdown,images:new Map(),cover:saved.cover}
    if(rounds%4===0){
      const c=new AbortController()
      await assert.rejects(exportMarkdown(snap,c.signal,()=>{},async()=>{c.abort();return photo}),{name:'AbortError'})
      cancelled++
    }
    // The other tab has never loaded this revision. A full backup must
    // include it, but a selection of stale records must not be substituted.
    const [snapshot]=await other.backupSnapshot(other.drafts,true,signal)
    assert.equal(snapshot.markdown,latest.markdown)
    assert.equal(snapshot.body===latest.body,true,'Backup has stale HTML')
    assert.equal(snapshot.cover,latest.cover)
    assert.equal(snapshot.excerpt,latest.excerpt)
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
    assert.equal(plan.pictures.length,30)
    assert.equal(plan.files.length,12)
    let seq=0
    const restored=await importMarkdown(plan,signal,()=>{},async()=>local(seq++))
    assert.equal(restored.markdown,saved.markdown)
    assert.equal(restored.body===saved.body,true,'Restored HTML changed')
    assert.equal(restored.cover,saved.cover)
    assert.equal(seq,12)
    assert.equal(restored.title,saved.title)
    assert.equal(restored.excerpt,saved.excerpt)
  }finally{other.close()}
}
try{
  while(elapsed()<seconds){
    await exercise()
    rounds++
    if(rounds%12===1)console.log({elapsed:elapsed(),rounds,conflicts,cancelled,characters:source.length})
    await sleep(Math.min(20000,Math.max(0,seconds*1000-(Date.now()-now))))
  }
  console.log({elapsed:elapsed(),rounds,conflicts,cancelled,images:30*rounds,crossTabBackups:rounds,
    directZip:Math.ceil(rounds/2),extracted:Math.floor(rounds/2),renderMs:renderStats()})
}finally{
  editor.close()
  hooks.deregister()
  dom.window.close()
}
