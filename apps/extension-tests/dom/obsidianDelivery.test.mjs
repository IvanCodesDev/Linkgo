import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {JSDOM} from 'jsdom'
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb'
import {mkdtemp,mkdir,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises'
import {join,basename,dirname} from 'node:path'
import {tmpdir} from 'node:os'

const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','CustomEvent','Node','NodeFilter','HTMLElement','Element','DOMParser'])globalThis[key]=dom.window[key]
globalThis.IDBKeyRange=IDBKeyRange
const {chooseVault,vaultLocation,forgetVault,lastVault,vaultRecord}=await import('../../studio/src/obsidianVault.ts')
const {releaseObsidianPlan,saveObsidian}=await import('../../studio/src/obsidianDraft.ts')
const {checkedObsidianLink}=await import('../../studio/src/obsidianLink.ts')
const {inspectFolderMarkdown}=await import('../../studio/src/obsidianImport.ts')
const {saveTask,readTasks,preparingDelivery}=await import('../../studio/src/tasks.ts')
const {deliver,editorReceipt}=await import('../../studio/src/sendDraft.ts')

async function setup(t){
  globalThis.indexedDB=new IDBFactory()
  const directory=await mkdtemp(join(tmpdir(),'linkgo-obsidian-'))
  assert.equal(dirname(directory),tmpdir())
  assert.match(basename(directory),/^linkgo-obsidian-\w+$/)
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const path=join(directory,'本地 & 校对')
  await mkdir(path)
  const permission={value:'granted'}
  // Back a File System Access handle with a real isolated directory. Browser
  // IndexedDB preserves handles; Node's structuredClone drops their methods.
  class Directory{
    constructor(path){this.path=path;this.name=basename(path)}
    async isSameEntry(other){return this.path===other.path}
    async queryPermission(){return permission.value}
    async requestPermission(){return permission.value}
    async getDirectoryHandle(name,{create=false}={}){
      const sub=join(this.path,name)
      if(create)await mkdir(sub,{recursive:true})
      assert.ok((await stat(sub)).isDirectory())
      return new Directory(sub)
    }
    async removeEntry(name){await rm(join(this.path,name))}
    async getFileHandle(name,{create=false}={}){
      const file=join(this.path,name)
      if(create)await writeFile(file,'',{flag:'wx'})
      else if(!await stat(file).catch(()=>false))throw new DOMException('missing','NotFoundError')
      let staged
      return {path:file,isSameEntry:async other=>other.path===file,getFile:async()=>new File([await readFile(file)],name),createWritable:async()=>({
        write:async blob=>{
          if(permission.writeFailure)throw Error('磁盘空间不足')
          staged=new Uint8Array(await blob.arrayBuffer())
          await permission.staged?.(file)
        },close:async()=>{await writeFile(file,staged);await permission.closed?.(file)},abort:async()=>{staged=undefined}
      })}
    }
  }
  const clone=structuredClone
  t.mock.method(globalThis,'structuredClone',(value,...args)=>value?.root instanceof Directory?{...value}:clone(value,...args))
  window.showDirectoryPicker=async()=>new Directory(path)
  window.navigator.locks={request:async(_key,...args)=>args.at(-1)({})}
  await assert.rejects(chooseVault(),/仓库根目录/)
  await mkdir(join(path,'.obsidian'))
  const vault=await chooseVault()
  const article={id:'sample',title:'路况 #1',excerpt:'模拟 "测试"',targets:['obsidian'],destinations:{obsidian:vaultLocation(vault)},
    body:'<p>示例</p>',markdown:'## 路口\n\n行内 $x$\n\n$$x=1$$\n\n~~~js\nprint(1)\n~~~\n\n| 列 |\n|---|\n| 值 |'}
  return {article,dir:join(path,'LinkGo'),permission}
}
test('Obsidian keeps a custom multiline description distinct from the body on reimport',async t=>{
  const {article,dir}=await setup(t)
  article.excerpt='自定摘要 LG23E，先统一样本口径，再对比两组数据。\n通过一个公园客流案例，解释如何处理缺失值、识别重复记录，以及如何验证采样间隔对统计结果的影响。'
  article.markdown='傍晚六点，木桥旁的水面渐渐平静。'
  await saveObsidian(article,crypto.randomUUID(),()=>{})
  const name='路况 _1.md'
  const note=new File([await readFile(join(dir,name))],name,{type:'text/markdown'})
  const marker=new File(['{}'],'app.json')
  Object.defineProperty(marker,'webkitRelativePath',{value:'仓库/.obsidian/app.json'})
  Object.defineProperty(note,'webkitRelativePath',{value:'仓库/LinkGo/'+name})
  const imported=await inspectFolderMarkdown(note,[note,marker])
  assert.equal(imported.excerpt,article.excerpt)
  assert.equal(imported.source.trim(),article.markdown)
})
test('Obsidian local delivery writes and reimports Markdown, inline images, YAML metadata and cover without an extension',async t=>{
  const {article,dir}=await setup(t)
  article.cover='data:image/png;base64,QUJD'
  article.markdown+='\n\n![图片](data:image/png;base64,REVG)'
  const task={id:crypto.randomUUID(),created:1,article}
  await saveTask(task)
  await deliver(task,'obsidian')
  const [saved]=await readTasks(task.id)
  assert.equal(saved.obsidian.state,'created',saved.obsidian.message)
  const url=editorReceipt(saved,'obsidian').url
  assert.equal(new URL(url).searchParams.get('vault'),'本地 & 校对')
  assert.equal(new URL(url).searchParams.get('file'),'LinkGo/路况 _1.md')
  const folder='assets/'+task.id
  async function stored(name,type){
    const file=new File([await readFile(join(dir,name))],basename(name),{type})
    Object.defineProperty(file,'webkitRelativePath',{value:'仓库/LinkGo/'+name})
    return file
  }
  const note=await stored('路况 _1.md','text/markdown')
  const source=await note.text()
  assert.ok(source.includes('$$\nx=1\n$$'))
  assert.ok(source.includes('行内 $x$'))
  assert.ok(source.includes('~~~js\nprint(1)'))
  assert.ok(source.includes('| 值 |'))
  assert.doesNotMatch(source,/data:image|_linkgo/)
  const marker=new File(['{}'],'app.json')
  Object.defineProperty(marker,'webkitRelativePath',{value:'仓库/.obsidian/app.json'})
  const imported=await inspectFolderMarkdown(note,[note,marker,await stored(folder+'/cover.png','image/png'),await stored(folder+'/file-1.png','image/png')])
  assert.equal(imported.title,article.title)
  assert.equal(imported.excerpt,article.excerpt)
  assert.deepEqual(imported.missing,[])
  assert.equal(await imported.obsidian.cover.text(),'ABC')
  assert.equal(await imported.files[0].text(),'DEF')
})
test('Obsidian writes editable pipe tables before localizing pictures, preserving examples and merged cells',async t=>{
  const {article,dir}=await setup(t)
  const grid='<table><tbody><tr><th>字段</th><th>值</th></tr><tr><td><code>a_b</code> | $x_i$</td>'+
    '<td><img src="data:image/png;base64,QUJD" alt="甲"></td></tr></tbody></table>'
  const merged='<table><tr><th>甲</th><th>乙</th></tr><tr><td colspan="2">合计</td></tr></table>'
  const example='~~~html\n<table><tr><th>字段</th></tr><tr><td>原样</td></tr></table>\n~~~'
  article.markdown=[grid,merged,example].join('\n\n')
  await saveObsidian(article,'compact',()=>{})
  const md=await readFile(join(dir,'路况 _1.md'),'utf8')
  assert.ok(md.includes('| 字段 | 值 |\n| --- | --- |'))
  assert.ok(md.includes('| \x60a_b\x60 \\| $x_i$ | ![甲](assets/compact/file-1.png) |'))
  assert.ok(md.includes(merged)&&md.includes(example))
  assert.equal(await readFile(join(dir,'assets/compact/file-1.png'),'utf8'),'ABC')
  assert.ok(article.markdown.startsWith(grid))
})
for(const change of ['note','second image']){
  test('Obsidian checks an existing '+change+' before restoring any missing attachments',async t=>{
    const {article,dir}=await setup(t)
    article.markdown+='\n\n![原图](data:image/png;base64,QUJD)'
    article.cover='data:image/png;base64,REVG'
    const save=()=>saveObsidian(article,'prior-draft',()=>{})
    const link=await save()
    const note=join(dir,'路况 _1.md')
    const folder=join(dir,'assets/prior-draft')
    const media=await readdir(folder)
    assert.equal(media.length,2)
    const first=join(folder,'file-1.png'),other=change==='note'?note:join(folder,'cover.png')
    const original=await readFile(other)
    await rm(first)
    await writeFile(other,'人工编辑')
    await assert.rejects(save(),/目标文件已变化/)
    await assert.rejects(stat(first),{code:'ENOENT'})
    assert.equal(await readFile(other,'utf8'),'人工编辑')
    await writeFile(other,original)
    assert.equal(await save(),link)
    assert.equal(await readFile(first,'utf8'),'ABC')
  })
}

for(const change of ['vault','permission','image tampering','image deletion']){
  test('Obsidian prevents publishing a broken note when detecting '+change+' after attachment write',async t=>{
    const {article,dir,permission}=await setup(t)
    article.markdown+='\n\n![原图](data:image/png;base64,QUJD)'
    article.cover='data:image/png;base64,REVG'
    const save=()=>saveObsidian(article,'midway',()=>{})
    const original=await lastVault()
    let first,n=0
    permission.closed=async file=>{
      if(++n===1){
        first=file
        if(change==='vault')await forgetVault()
        if(change==='permission')permission.value='denied'
      }
      if(n===2&&change==='image tampering')await writeFile(first,'GHI')
      if(n===2&&change==='image deletion')await rm(first)
    }
    await assert.rejects(save(),/已更改|已切换|权限|已变化|附件/)
    assert.deepEqual(await readdir(dir),['assets'])
    if(['vault','permission'].includes(change))assert.equal(n,1)
    if(change==='image tampering'){
      assert.equal(await readFile(first,'utf8'),'GHI')
      await writeFile(first,'ABC')
    }
    permission.closed=undefined
    permission.value='granted'
    await vaultRecord('current',original)
    assert.ok((await save()).startsWith('obsidian://open?'))
    assert.equal(await readFile(first,'utf8'),'ABC')
    assert.equal(await readFile(join(dir,'assets/midway/cover.png'),'utf8'),'DEF')
    assert.equal((await readdir(dir)).filter(file=>file.endsWith('.md')).length,1)
  })
}

for(const at of ['staged','closed']){
  test('Obsidian checks attachment availability when the note is '+at+' and reuses it on retry',async t=>{
    const {article,dir,permission}=await setup(t)
    article.cover='data:image/png;base64,QUJD'
    const save=()=>saveObsidian(article,'moved',()=>{})
    const cover=join(dir,'assets/moved/cover.png')
    let writes=0
    permission[at]=async file=>{
      if(file.endsWith('.md'))await rm(cover)
    }
    await assert.rejects(save(),/附件/)
    const notes=()=>readdir(dir).then(names=>names.filter(n=>n.endsWith('.md')))
    assert.deepEqual(await notes(),at==='closed'?['路况 _1.md']:[])
    permission.staged=undefined
    permission.closed=file=>{if(file.endsWith('.md'))writes++}
    await save()
    assert.equal(writes,at==='closed'?0:1)
    assert.deepEqual(await notes(),['路况 _1.md'])
    assert.equal(await readFile(cover,'utf8'),'ABC')
  })
}

test('Obsidian does not leave a partial attachment set on a new task with a conflicting file',async t=>{
  const {article,dir}=await setup(t)
  article.markdown+='\n\n![原图](data:image/png;base64,QUJD)'
  article.cover='data:image/png;base64,REVG'
  const folder=join(dir,'assets/occupied')
  await mkdir(folder,{recursive:true})
  await writeFile(join(folder,'cover.png'),'原文件')
  await assert.rejects(saveObsidian(article,'occupied',()=>{}),/目标文件已变化/)
  assert.deepEqual(await readdir(folder),['cover.png'])
  assert.equal(await readFile(join(folder,'cover.png'),'utf8'),'原文件')
  assert.deepEqual(await readdir(dir),['assets'])
})

test('a second task cannot occupy the name reserved by an interrupted Obsidian write',async t=>{
  const {article,dir,permission}=await setup(t)
  permission.writeFailure=true
  await assert.rejects(saveObsidian(article,'earlier',()=>{}),/磁盘空间不足/)
  permission.writeFailure=false
  await saveObsidian({...article,markdown:'第二篇'},'later',()=>{})
  assert.deepEqual(await readdir(dir),['路况 _1 (2).md'])
  await saveObsidian(article,'earlier',()=>{})
  assert.match(await readFile(join(dir,'路况 _1.md'),'utf8'),/路口/)
  assert.match(await readFile(join(dir,'路况 _1 (2).md'),'utf8'),/第二篇/)
})

test('Obsidian reservations follow normalized filenames and stay scoped to one vault',async t=>{
  const {article,dir}=await setup(t)
  article.title='CAFÉ'
  const account=article.destinations.obsidian.account
  await vaultRecord('note:'+account+':pending',{name:'cafe\u0301.md'})
  await vaultRecord('note:other:pending',{name:'CAFÉ (2).md'})
  await saveObsidian(article,'active',()=>{})
  assert.deepEqual(await readdir(dir),['CAFÉ (2).md'])
  await releaseObsidianPlan(article,'pending')
  await saveObsidian(article,'next',()=>{})
  assert.match(await readFile(join(dir,'CAFÉ.md'),'utf8'),/路口/)
})

for(const during of ['note','attachment','permission']){
  test('Obsidian rechecks the '+during+' before committing the staged bytes',async t=>{
    const {article,dir,permission}=await setup(t)
    if(during==='attachment')article.cover='data:image/png;base64,QUJD'
    const path=join(dir,during==='attachment'?'assets/edit/cover.png':'路况 _1.md')
    permission.staged=async file=>{
      assert.equal(file,path)
      if(during==='permission')permission.value='denied'
      else await writeFile(file,'仓库内新修改')
    }
    await assert.rejects(saveObsidian(article,'edit',()=>{}),during==='permission'?/权限/:/目标文件已变化/)
    if(during==='permission')assert.deepEqual(await readdir(dir),[])
    else assert.equal(await readFile(path,'utf8'),'仓库内新修改')
    if(during==='attachment')assert.deepEqual(await readdir(dir),['assets'])
  })
}

test('Obsidian retries after an interrupted write without leaving a blank note',async t=>{
  const {article,dir,permission}=await setup(t)
  permission.writeFailure=true
  await assert.rejects(saveObsidian(article,'retry',()=>{}),/磁盘空间不足/)
  assert.deepEqual(await readdir(dir),[])
  permission.writeFailure=false
  await saveObsidian(article,'retry',()=>{})
  assert.deepEqual(await readdir(dir),['路况 _1.md'])
})

test('Obsidian resumes legacy attachment paths but new reservations retain PDF names and offsets',async t=>{
  const {article,dir,permission}=await setup(t)
  const {digest,storeFile}=await import('../../studio/src/articleFiles.ts')
  const entries=new Map()
  const cache={match:async path=>entries.get(path)?.clone(),put:async(path,r)=>entries.set(path,r)}
  for(const [obj,key,value] of [[navigator,'serviceWorker',{controller:{scriptURL:location.origin+'/article-files.js'}}],
    [globalThis,'caches',{open:async()=>cache}]]){
    const old=Object.getOwnPropertyDescriptor(obj,key)
    Object.defineProperty(obj,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(obj,key,old):Reflect.deleteProperty(obj,key))
  }
  const file=await storeFile(new File(['pdf'],'报告.pdf',{type:'application/pdf'}))
  article.title='附件'
  article.excerpt=''
  article.markdown='[阅读]('+file+'#page=8)'
  const legacy='---\ntitle: "附件"\n---\n\n[阅读](assets/legacy/file-1.bin)'
  const key='note:'+article.destinations.obsidian.account+':legacy'
  await vaultRecord(key,{hash:await digest(new Blob([legacy])),name:'旧版.md',pipeTables:true})
  await saveObsidian(article,'legacy',()=>{})
  assert.equal(await readFile(join(dir,'旧版.md'),'utf8'),legacy)
  assert.equal(await readFile(join(dir,'assets/legacy/file-1.bin'),'utf8'),'pdf')
  permission.writeFailure=true
  await assert.rejects(saveObsidian(article,'fresh',()=>{}),/磁盘空间不足/)
  permission.writeFailure=false
  await saveObsidian(article,'fresh',()=>{})
  assert.equal(await readFile(join(dir,'附件.md'),'utf8'),legacy.replace('legacy/file-1.bin','fresh/file-1.pdf#page=8'))
  assert.equal(await readFile(join(dir,'assets/fresh/file-1.pdf'),'utf8'),'pdf')
  const stored=async path=>{
    const part=new File([await readFile(join(dir,path))],basename(path))
    Object.defineProperty(part,'webkitRelativePath',{value:'LinkGo/'+path})
    return part
  }
  const folder=await Promise.all(['旧版.md','附件.md','assets/legacy/file-1.bin','assets/fresh/file-1.pdf'].map(stored))
  const {importMarkdown}=await import('../../studio/src/markdownImport.ts')
  for(const [index,suffix] of ['.bin','.pdf'].entries()){
    const plan=await inspectFolderMarkdown(folder[index],folder)
    assert.equal(plan.archive.attachments[0].name,'file-1'+suffix)
    const restored=await importMarkdown(plan,new AbortController().signal,()=>{},async()=>assert.fail(),async data=>{
      assert.equal(await data.text(),'pdf')
      return file
    })
    assert.equal(restored.markdown,'[阅读]('+file+(index?'#page=8':'')+')')
  }
})

test('Obsidian retries reject changed asset bytes even when the note paths are identical',async t=>{
  const {article,dir,permission}=await setup(t)
  article.markdown+='\n\n![原图](data:image/png;base64,QUJD)'
  article.cover='data:image/png;base64,REVG'
  permission.writeFailure=true
  await assert.rejects(saveObsidian(article,'asset-retry',()=>{}),/磁盘空间不足/)
  permission.writeFailure=false
  const changed=[
    {...article,cover:'data:image/png;base64,R0hJ'},
    {...article,markdown:article.markdown.replace('QUJD','SktM')}
  ]
  for(const edited of changed){
    await assert.rejects(saveObsidian(edited,'asset-retry',()=>{}),/附件.*变化|文件已变化/)
    assert.deepEqual(await readdir(join(dir,'assets/asset-retry')),[])
    assert.deepEqual(await readdir(dir),['assets'])
  }
  await saveObsidian(article,'asset-retry',()=>{})
  assert.equal(await readFile(join(dir,'assets/asset-retry/cover.png'),'utf8'),'DEF')
  assert.equal(await readFile(join(dir,'assets/asset-retry/file-1.png'),'utf8'),'ABC')
})

test('two windows resuming the same Obsidian handoff cannot write two notes when nonblocking locks fail',{timeout:6000},async t=>{
  const {article,dir}=await setup(t)
  const task={id:crypto.randomUUID(),created:1,article,obsidian:preparingDelivery()}
  await saveTask(task)
  const started=Promise.withResolvers(),second=Promise.withResolvers(),finished=Promise.withResolvers()
  let writes=0,sessionRequests=0
  window.navigator.locks.request=async(name,...args)=>{
    if(args[0]?.ifAvailable)throw new TypeError('nonblocking lock unavailable')
    if(name==='linkgo-obsidian-write'){
      if(++writes===1){started.resolve();await second.promise}
      else{second.resolve();await finished.promise}
    }else if(++sessionRequests===2){
      second.resolve()
      await finished.promise
    }
    return args.at(-1)({name})
  }
  const first=deliver({...task},'obsidian')
  await started.promise
  const [interrupted]=await readTasks(task.id)
  assert.equal(interrupted.obsidian.notSubmitted,false)
  const resumed=deliver(interrupted,'obsidian')
  try{await first}finally{finished.resolve()}
  await resumed
  assert.deepEqual(await readdir(dir),['路况 _1.md'])
  assert.equal(writes,1)
  assert.equal((await readTasks(task.id))[0].obsidian.state,'created')
})

test('lost lock permission leaves Obsidian work pending without claiming or writing',async t=>{
  const {article,dir}=await setup(t)
  const task={id:crypto.randomUUID(),created:1,article,obsidian:preparingDelivery()}
  await saveTask(task)
  for(const locks of [{request:async()=>{throw new DOMException('disabled','SecurityError')}},undefined]){
    window.navigator.locks=locks
    await assert.rejects(deliver({...task},'obsidian'),/无法锁定/)
    assert.deepEqual((await readTasks(task.id))[0].obsidian,task.obsidian)
    await assert.rejects(stat(dir),{code:'ENOENT'})
  }
})

test('an earlier Obsidian reservation without asset hashes still reuses the existing exact note and checks files',async t=>{
  const {article,dir}=await setup(t)
  article.cover='data:image/png;base64,QUJD'
  const id='old-plan'
  const url=await saveObsidian(article,id,()=>{})
  const key='note:'+article.destinations.obsidian.account+':'+id
  const {name,hash}=await vaultRecord(key)
  await vaultRecord(key,{name,hash})
  assert.equal(await saveObsidian(article,id,()=>{}),url)
  const cover=join(dir,'assets',id,'cover.png')
  await writeFile(cover,'other')
  await assert.rejects(saveObsidian(article,id,()=>{}),/目标文件已变化/)
  assert.equal(await readFile(cover,'utf8'),'other')
})

test('Obsidian preserves name collisions, resumes the recorded file and refuses changed content or stale permissions',async t=>{
  const {dir,article,permission}=await setup(t)
  await mkdir(dir)
  await writeFile(join(dir,'路况 _1.md'),'原笔记')
  const save=()=>saveObsidian(article,'retry',()=>{})
  const link=await save()
  assert.equal(new URL(link).searchParams.get('file'),'LinkGo/路况 _1 (2).md')
  assert.equal(await save(),link)
  assert.equal((await readdir(dir)).length,2)
  assert.equal(await readFile(join(dir,'路况 _1.md'),'utf8'),'原笔记')
  await writeFile(join(dir,'路况 _1 (2).md'),'已修改')
  await assert.rejects(save(),/目标文件已变化/)
  assert.equal(await readFile(join(dir,'路况 _1 (2).md'),'utf8'),'已修改')
  permission.value='denied'
  await assert.rejects(save(),/权限/)
  await forgetVault()
  assert.equal(await lastVault(),undefined)
  await assert.rejects(save(),/保存位置已更改/)
  assert.throws(()=>checkedObsidianLink(link.replace('open','new')))
  assert.throws(()=>checkedObsidianLink(link+'&append=true'))
  assert.throws(()=>checkedObsidianLink('obsidian://open?vault=x&file=LinkGo%2F..%2Fx.md'))
})

test('Obsidian chooses the true picture suffix on new notes and can still resume a version 2 reservation',async t=>{
  const {article,dir}=await setup(t)
  const {digest}=await import('../../studio/src/articleFiles.ts')
  const encoded='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  article.title='格式'
  article.excerpt=''
  article.markdown='![图](data:image/png;base64,'+encoded+')'
  const old='---\ntitle: "格式"\n---\n\n![图](assets/previous/file-1.png)'
  const key='note:'+article.destinations.obsidian.account+':previous'
  await vaultRecord(key,{hash:await digest(new Blob([old])),name:'旧格式.md',pipeTables:true,assetPaths:2})
  await saveObsidian(article,'previous',()=>{})
  assert.equal(await readFile(join(dir,'旧格式.md'),'utf8'),old)
  await saveObsidian(article,'next',()=>{})
  await saveObsidian(article,'next',()=>{})
  assert.equal(await readFile(join(dir,'格式.md'),'utf8'),old.replace('previous/file-1.png','next/file-1.gif'))
  assert.equal((await readFile(join(dir,'assets/next/file-1.gif'))).toString('base64'),encoded)
})
