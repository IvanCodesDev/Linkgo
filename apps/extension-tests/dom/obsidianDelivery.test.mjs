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
const {chooseVault,vaultLocation,forgetVault,lastVault}=await import('../../studio/src/obsidianVault.ts')
const {saveObsidian}=await import('../../studio/src/obsidianDraft.ts')
const {checkedObsidianLink}=await import('../../studio/src/obsidianLink.ts')
const {inspectFolderMarkdown}=await import('../../studio/src/obsidianImport.ts')
const {saveTask,readTasks}=await import('../../studio/src/tasks.ts')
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
      return {path:file,isSameEntry:async other=>other.path===file,getFile:async()=>new File([await readFile(file)],name),createWritable:async()=>({
        write:async blob=>{
          if(permission.writeFailure)throw Error('磁盘空间不足')
          await writeFile(file,new Uint8Array(await blob.arrayBuffer()))
        },close:async()=>{},abort:async()=>{}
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
test('Obsidian retries after an interrupted write without leaving a blank note',async t=>{
  const {article,dir,permission}=await setup(t)
  permission.writeFailure=true
  await assert.rejects(saveObsidian(article,'retry',()=>{}),/磁盘空间不足/)
  assert.deepEqual(await readdir(dir),[])
  permission.writeFailure=false
  await saveObsidian(article,'retry',()=>{})
  assert.deepEqual(await readdir(dir),['路况 _1.md'])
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
