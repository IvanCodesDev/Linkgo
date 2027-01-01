import assert from 'node:assert/strict'
import test from 'node:test'
import {browserWriter} from './browserHarness.mjs'

const title='本地资料 #1'
const oldName='本地资料 _1.md'
const newName='本地资料 _1 (2).md'

// Use native Chromium directory handles, streams, locks and IndexedDB in
// the disposable profile. Only replace the OS picker; do not touch a vault.
async function prepare(t,mode){
  const client=await browserWriter(t,{origin:'https://linkgo-vault.invalid',options:{bundled:true},pages:()=>''})
  const {page,pictures}=client
  page.setDefaultTimeout(12000)
  await page.evaluate(async({oldName,mode})=>{
    const storage=await navigator.storage.getDirectory()
    const vault=await storage.getDirectoryHandle('校对 & 存档',{create:true})
    await vault.getDirectoryHandle('.obsidian',{create:true})
    const folder=await vault.getDirectoryHandle('LinkGo',{create:true})
    const old=await folder.getFileHandle(oldName,{create:true})
    const stream=await old.createWritable()
    await stream.write('已有的笔记')
    await stream.close()
    window.showDirectoryPicker=async options=>{
      if(options.mode!=='readwrite')throw Error('unexpected picker permission')
      if(window.cancelPicker)throw new DOMException('test cancel','AbortError')
      return window.alternate?storage.getDirectoryHandle('空目录',{create:true}):vault
    }
    const original=FileSystemFileHandle.prototype.createWritable
    window.output=[]
    FileSystemFileHandle.prototype.createWritable=async function(...args){
      const path=await folder.resolve(this)
      if(!path)return original.apply(this,args)
      window.output.push(path.join('/'))
      if(mode==='quota'&&window.output.length===2)throw new DOMException('test quota','QuotaExceededError')
      const file=await original.apply(this,args)
      if(path.at(-1).endsWith('.md')&&(mode==='external edit'||mode==='remove marker')){
        const write=file.write.bind(file)
        file.write=async data=>{
          await write(data)
          if(mode==='remove marker')return vault.removeEntry('.obsidian')
          // A second application finishes a different version during write().
          const other=await original.call(this)
          await other.write('另一端的修改')
          await other.close()
        }
      }
      const close=file.close.bind(file)
      file.close=async()=>{
        await close()
        if(mode==='deleted'&&window.output.length===2){
          const [assets,task,name]=window.output[0].split('/')
          await (await (await folder.getDirectoryHandle(assets)).getDirectoryHandle(task)).removeEntry(name)
        }
      }
      return file
    }
  },{oldName,mode})
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill(title)
  const body=page.locator('.md-source .cm-content')
  await body.click()
  await page.keyboard.insertText('## 图片核对\n\n保留两张原图。\n\n')
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByLabel('上传图片',{exact:true}).click()])
  await picker.setFiles(pictures.slice(0,2).map(({source},index)=>({
    name:'figure-'+index+'.png',mimeType:'image/png',buffer:Buffer.from(source.split(',')[1],'base64')
  })))
  await body.getByText('figure-1').first().waitFor()
  await body.press('Control+End')
  await page.keyboard.insertText('\n\n~~~js\nconst n = 1\n~~~\n\n结束段落。')
  await page.locator('aside label.platform').getByText('Obsidian',{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog[open]')
  await review.getByRole('button',{name:/^(分发到 1 个平台|确认转换并分发)$/}).click()
  await review.getByRole('button',{name:'选择仓库'}).click()
  await review.getByText('校对 & 存档 / LinkGo',{exact:false}).waitFor()
  return client
}
async function snapshot(page){
  return page.evaluate(async()=>{
    const root=await navigator.storage.getDirectory()
    const vault=await root.getDirectoryHandle('校对 & 存档')
    const folder=await vault.getDirectoryHandle('LinkGo')
    const notes={},images={}
    async function visit(dir,prefix){
      for await(const [name,handle] of dir.entries()){
        if(handle.kind==='directory'){await visit(handle,prefix+name+'/');continue}
        const file=await handle.getFile()
        if(name.endsWith('.md'))notes[prefix+name]=await file.text()
        else images[prefix+name]=new DataView(await file.arrayBuffer()).getUint32(16)
      }
    }
    await visit(folder,'')
    return {notes,images}
  })
}
for(const mode of ['collision','quota','deleted','invalid location','cancel picker','external edit','remove marker']){
  test('obsidian / bundled editor and private browser files: '+mode,async t=>{
    const client=await prepare(t,mode)
    let {page}=client
    const proceed=page.getByRole('button',{name:'确认并继续',exact:true})
    if(mode==='cancel picker'){
      await page.evaluate(()=>{window.cancelPicker=true})
      await page.getByRole('button',{name:'更换仓库'}).click()
      await proceed.waitFor()
    }
    if(mode==='invalid location'){
      await page.evaluate(()=>{window.alternate=true})
      await page.getByRole('button',{name:'更换仓库'}).click()
      await page.getByText(/请选择包含 .obsidian/).waitFor()
      assert.equal(await proceed.isEnabled(),false,'a failed vault change must not automatically select the old location')
      assert.deepEqual((await snapshot(page)).notes,{[oldName]:'已有的笔记'})
      await page.getByRole('button',{name:'使用原仓库'}).click()
    }
    await proceed.click()
    if(mode==='external edit'||mode==='remove marker'){
      await page.getByRole('button',{name:'重试此平台',exact:true}).waitFor()
      await page.getByText(mode==='external edit'?/目标文件已变化/:/请选择包含 .obsidian/).first().waitFor()
      assert.equal(await page.getByRole('link',{name:'打开笔记'}).count(),0)
      const {notes,images}=await snapshot(page)
      assert.deepEqual(notes,{[oldName]:'已有的笔记',...mode==='external edit'?{[newName]:'另一端的修改'}:{}})
      assert.equal(Object.keys(images).length,2)
      client.assertHealthy()
      return
    }
    if(mode==='quota'||mode==='deleted'){
      const retry=page.getByRole('button',{name:'重试此平台',exact:true})
      await retry.waitFor()
      const partial=await snapshot(page)
      assert.deepEqual(partial.notes,{[oldName]:'已有的笔记'})
      assert.equal(Object.keys(partial.images).length,1)
      page=await client.restart()
      page.setDefaultTimeout(12000)
      await page.getByRole('button',{name:'重试此平台',exact:true}).click()
    }
    const link=page.getByRole('link',{name:'打开笔记',exact:true})
    await link.waitFor()
    const href=new URL(await link.getAttribute('href'))
    assert.equal(href.searchParams.get('vault'),'校对 & 存档')
    assert.equal(href.searchParams.get('file'),'LinkGo/'+newName)
    const {notes,images}=await snapshot(page)
    assert.equal(notes[oldName],'已有的笔记')
    assert.equal(Object.keys(notes).length,2)
    assert.match(notes[newName],/图片核对.*const n = 1.*结束段落/s)
    assert.doesNotMatch(notes[newName],/data:image|_linkgo|blob:/)
    const paths=[...notes[newName].matchAll(/\]\((assets\/[^)]+\.png)\)/g)].map(m=>m[1])
    assert.deepEqual(paths.map(path=>images[path]),[128,129])
    assert.deepEqual(Object.keys(images).sort(),paths.slice().sort())
    await page.reload()
    await page.getByRole('link',{name:'打开笔记',exact:true}).waitFor()
    assert.deepEqual(await snapshot(page),{notes,images})
    client.assertHealthy()
  })
}
