import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {once} from 'node:events'
import {posix} from 'node:path'
import {createServer,request} from 'node:http'
import {JSDOM} from 'jsdom'
import {obsidianInbox,endpoint} from '../../studio/scripts/obsidian.mjs'

const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','CustomEvent','Node','NodeFilter','HTMLElement','Element','DOMParser'])globalThis[key]=dom.window[key]
const {prepareObsidian}=await import('../../studio/src/obsidianTransfer.ts')
const {importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {targets}=await import('../../studio/src/deliveryTargets.ts')
const signal=new AbortController().signal
const source=readFileSync(new URL('../../obsidian/main.js',import.meta.url),'utf8')

// Run the actual desktop entry point with a thin Obsidian UI facade.
// Only the fixed studio port is replaced with the test server's ephemeral port.
async function launch(t,extra='',cover='[[配图 1.png]]',preferences){
  const inbox=obsidianInbox()
  const server=createServer(inbox)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections()})
  const origin='http://127.0.0.1:'+server.address().port
  const calls=[],reads=[],opened=[]
  const http={request(url,options,cb){
    assert.equal(url,'http://127.0.0.1:5176'+endpoint)
    calls.push(options.headers['X-LinkGo-Obsidian'])
    return request(origin+endpoint,options,cb)
  }}
  function el(tag,{text,cls,attr,type,placeholder}={}){
    const node=document.createElement(tag)
    node.createEl=(tag,options)=>node.appendChild(el(tag,options))
    node.createDiv=opts=>node.createEl('div',opts)
    node.createSpan=opts=>node.createEl('span',opts)
    node.setText=s=>{node.textContent=s}
    node.addClass=c=>node.classList.add(c)
    node.empty=()=>node.replaceChildren()
    if(text)node.setText(text)
    if(type)node.type=type
    if(cls)node.className=cls
    if(placeholder)node.placeholder=placeholder
    for(const [k,v] of Object.entries(attr||{}))node.setAttribute(k,v)
    return node
  }
  const resizes=new Set()
  class ResizeObserver{
    constructor(callback){this.callback=callback}
    observe(){resizes.add(this.callback)}
    disconnect(){resizes.delete(this.callback)}
  }
  class Modal{
    constructor(app){this.app=app;this.containerEl=el('div');this.modalEl=this.containerEl.createDiv();this.titleEl=this.modalEl.createEl('h2');this.contentEl=this.modalEl.createDiv()}
    open(){document.body.replaceChildren(this.containerEl);this.onOpen();this.containerEl.dismiss=()=>this.close()}
    close(){this.onClose();this.containerEl.remove()}
  }
  const hooks=new Map(),cleanup=[]
  class Plugin{
    addRibbonIcon(icon,title,open){this.open=open}
    addCommand(){}
    registerEvent(){}
    register(callback){cleanup.push(callback)}
  }
  class MarkdownView{
    header=el('div')
    addAction(icon,title,callback){
      const action=this.header.createEl('button',{attr:{'aria-label':title}})
      action.onclick=callback
      return action
    }
  }
  const obsidian={Modal,Plugin,MarkdownView,getFrontMatterInfo:value=>value.startsWith(header)?{exists:true,contentStart:header.length}:{exists:false,contentStart:0},
    parseYaml:()=>({title:'验收标题',description:'默认简介',cover})}
  const module={}
  const header='---\nprivate: 不传输私有属性\n---\n'
  const embed='![[配图 1.png|图一]]'
  let text=header+'## 核对\n\n|样本|值|\n|---|---|\n|甲|1|\n\n$v=d/t$ 和 [[私有笔记|标签]]\n\n'+embed+'\n\n'+embed+'\n\n'+extra+'末段'
  const view=Object.assign(new MarkdownView(),{file:{extension:'md',path:'文章/验收.md'},getViewData:()=>text})
  const leaves=[{view}]
  const cache={embeds:[text.indexOf(embed),text.lastIndexOf(embed)].map(offset=>({
    link:'配图 1.png',original:embed,position:{start:{offset},end:{offset:offset+embed.length}}
  }))}
  const local=new Map()
  if(preferences)local.set('linkgo.panel.v1',preferences)
  const app={loadLocalStorage:k=>local.get(k),saveLocalStorage:(k,v)=>local.set(k,structuredClone(v)),workspace:{getActiveViewOfType:()=>view,getLeavesOfType:()=>leaves,on:(name,fn)=>hooks.set(name,fn)},
    metadataCache:{getFileCache:()=>cache,getFirstLinkpathDest(name){
      assert.ok(name==='配图 1.png'||cover==='[['+name+']]')
      return {name,path:'素材/'+name,stat:{size:3}}
    }},
    vault:{on:(name,fn)=>hooks.set(name,fn),getResourcePath:file=>'app://local/'+file.path,
      async readBinary(file){reads.push(file.path);return new Uint8Array([1,2,3])}}}
  const load=new Function('module','require','window','ResizeObserver',source)
  load(module,name=>({obsidian,http,path:{posix}})[name],{open:url=>opened.push(url)},ResizeObserver)
  const plugin=new module.exports()
  plugin.app=app
  plugin.onload()
  plugin.open()
  const take=(key,site=origin)=>fetch(origin+endpoint,{method:'POST',headers:{
    origin:site,'X-LinkGo-Obsidian':'take','X-LinkGo-Ticket':key
  }})
  return {plugin,local,opened,calls,reads,cache,take,origin,view,app,leaves,hooks,cleanup,resizes,change:()=>{text+='变化'}}
}

test('dragging the header stays inside the window and never changes note inputs or selection',async t=>{
  const {resizes,calls,local}=await launch(t)
  const handle=document.querySelector('.lg-drag')
  const panel=document.querySelector('.linkgo-modal')
  const field=panel.querySelector('textarea')
  const checkbox=panel.querySelector('input[type=checkbox]')
  let width=1000,height=800
  const offset=()=>(panel.style.translate||'0px 0px').split(' ').map(parseFloat)
  panel.parentElement.getBoundingClientRect=()=>({left:0,top:0,right:width,bottom:height})
  panel.getBoundingClientRect=()=>{
    const [x,y]=offset()
    return {left:width-450+x,top:84+y,width:440,height:550}
  }
  handle.setPointerCapture=t.mock.fn()
  function pointer(target,type,clientX,clientY,pointerId=7){
    const event=new window.MouseEvent(type,{bubbles:true,clientX,clientY})
    Object.defineProperty(event,'pointerId',{value:pointerId})
    target.dispatchEvent(event)
  }
  field.value='保留输入'
  checkbox.click()
  pointer(field,'pointerdown',590,170)
  pointer(handle,'pointermove',100,100)
  assert.equal(handle.setPointerCapture.mock.callCount(),0)
  pointer(handle,'pointerdown',580,104)
  pointer(handle,'pointermove',150,140,8)
  assert.equal(panel.style.translate||'','')
  pointer(handle,'pointermove',150,140)
  const pos=()=>{const {left,top}=panel.getBoundingClientRect();return [left,top]}
  assert.deepEqual(pos(),[120,120])
  pointer(handle,'pointermove',-10,-50)
  assert.deepEqual(pos(),[0,0])
  pointer(handle,'pointermove',1300,900)
  assert.deepEqual(pos(),[560,250])
  pointer(handle,'pointerup',1300,900)
  pointer(handle,'pointermove',300,200)
  assert.deepEqual(pos(),[560,250])
  width=650;height=640
  resizes.forEach(resize=>resize())
  assert.deepEqual(pos(),[210,90])
  pointer(handle,'pointerdown',260,100)
  pointer(handle,'pointermove',90,60)
  pointer(handle,'lostpointercapture',90,60)
  pointer(handle,'pointermove',150,90)
  assert.deepEqual(pos(),[40,50])
  assert.deepEqual(local.get('linkgo.panel.v1').position,{left:40,top:50})
  assert.equal(checkbox.checked,true)
  assert.equal(field.value,'保留输入')
  assert.deepEqual(calls,[])
})

test('vault remembers selection and per-note overrides through close, rename and delete',async t=>{
  const {view,plugin,local,hooks,calls}=await launch(t)
  const field=()=>document.querySelector('textarea')
  const box=()=>document.querySelector('input[type=checkbox]')
  const close=()=>document.querySelector('.linkgo-overlay').dismiss()
  field().value='自定义\n简介'
  field().oninput()
  box().click()
  close()
  const stored=local.get('linkgo.panel.v1')
  assert.equal(stored.notes.length,1)
  assert.doesNotMatch(JSON.stringify(stored),/私有属性|末段|配图 1/)
  const file=view.file
  view.file={...file,path:'其他/验收.md'}
  plugin.open()
  assert.equal(box().checked,true)
  assert.equal(field().value,'默认简介')
  document.querySelectorAll('.lg-filter')[1].click()
  close()
  view.file=file
  file.path='归档/验收.md'
  hooks.get('rename')(file,'文章/验收.md')
  plugin.open()
  assert.equal(field().value,'自定义\n简介')
  assert.equal(box().checked,false)
  field().value=''
  field().oninput()
  close()
  plugin.open()
  assert.equal(field().value,'')
  close()
  hooks.get('delete')(file)
  plugin.open()
  assert.equal(field().value,'默认简介')
  assert.deepEqual(calls,[])
})

test('a pending summary edit follows a note rename even when the first override was created in this panel',async t=>{
  const {plugin,view,local,hooks}=await launch(t)
  t.mock.timers.enable({apis:['setTimeout']})
  const input=document.querySelector('textarea')
  input.value='初稿'
  input.oninput()
  t.mock.timers.tick(350)
  const id=local.get('linkgo.panel.v1').notes[0].id
  input.value='改名之前的最新简介'
  input.oninput()
  view.file.path='新目录/另一标题.md'
  hooks.get('rename')(view.file,'文章/验收.md')
  document.querySelector('.linkgo-overlay').dismiss()
  const notes=local.get('linkgo.panel.v1').notes
  assert.equal(notes.length,1)
  assert.equal(notes[0].id,id)
  assert.equal(notes[0].path,view.file.path)
  plugin.open()
  assert.equal(document.querySelector('textarea').value,'改名之前的最新简介')
})

test('deleting the note or its folder retires open panels and never attaches a pending summary to a replacement',async t=>{
  const {plugin,view,local,hooks,calls,opened}=await launch(t)
  for(const folder of [false,true]){
    const input=document.querySelector('textarea')
    input.value='被删除笔记的简介'
    input.oninput()
    hooks.get('delete')(folder?{path:'文章'}:view.file)
    await document.querySelector('.lg-actions button').onclick()
    assert.deepEqual(calls,[])
    assert.deepEqual(opened,[])
    assert.match(document.querySelector('.linkgo-modal [role=status]').textContent,/已删除/)
    document.querySelector('.linkgo-overlay').dismiss()
    assert.deepEqual(local.get('linkgo.panel.v1')?.notes??[],[])
    view.file={...view.file}
    plugin.open()
    assert.equal(document.querySelector('textarea').value,'默认简介')
  }
})

test('a note deleted during image reads cannot submit the old packet under the reused path',async t=>{
  const {app,hooks,view,calls,local,opened}=await launch(t)
  const read=app.vault.readBinary
  app.vault.readBinary=async file=>{
    hooks.get('delete')(view.file)
    return read(file)
  }
  await document.querySelector('.lg-actions button').onclick()
  assert.deepEqual(calls,['ping'])
  assert.deepEqual(opened,[])
  assert.deepEqual(local.get('linkgo.panel.v1').notes,[])
  assert.match(document.querySelector('.linkgo-modal [role=status]').textContent,/已删除/)
})

test('invalid or duplicated local note IDs are replaced before handoff without losing the manual excerpt',async t=>{
  const original=crypto.randomUUID()
  for(const id of ['-'.repeat(36),[original],original]){
    const notes=[{path:'归档/另一篇.md',id:original},
      {path:'文章/验收.md',id,original:'默认简介',excerpt:'保留人工简介'}]
    const {local,opened,take}=await launch(t,'',undefined,{notes})
    await document.querySelector('.lg-actions button').onclick()
    const form=await (await take(opened[0].split('obsidian-')[1])).formData()
    const sent=await prepareObsidian(form,signal)
    assert.equal(sent.plan.excerpt,'保留人工简介')
    assert.notEqual(sent.noteId,original)
    const saved=local.get('linkgo.panel.v1').notes
    assert.equal(saved[0].id,original)
    assert.equal(saved[1].id,sent.noteId)
    assert.ok(sent.noteId)
  }
})

test('embedded covers are deduplicated and the note has a scoped, read-only task summary',async t=>{
  const {plugin,opened,take,origin,reads}=await launch(t)
  document.querySelector('.lg-cover button:last-child').click()
  await document.querySelector('.lg-cover button:nth-last-child(2)').onclick()
  const picks=document.querySelectorAll('.lg-gallery button')
  assert.equal(picks.length,1)
  assert.equal(reads.length,0)
  picks[0].click()
  await document.querySelector('.lg-actions button').onclick()
  const form=await (await take(opened[0].split('obsidian-')[1])).formData()
  const {noteId,plan}=await prepareObsidian(form,signal)
  assert.equal(plan.obsidian.cover,plan.files[0])
  assert.deepEqual(reads,['素材/配图 1.png'])
  const id=crypto.randomUUID()
  const status=(action,body,site=origin)=>fetch(origin+endpoint,{method:'POST',body:JSON.stringify(body),
    headers:{origin:site,'X-LinkGo-Obsidian':action,'X-LinkGo-Note':noteId}})
  const data={id,created:123,rows:[{id:'csdn',label:'已建稿',url:'不可回传'}]}
  assert.equal((await status('progress',data,'https://example.org')).status,403)
  assert.equal((await status('progress',{...data,rows:[{id:'csdn',label:'正文内容'}]})).status,400)
  assert.equal((await status('progress',data)).status,204)
  assert.equal((await status('progress',{...data,id:crypto.randomUUID(),created:122})).status,204)
  assert.equal((await status('latest')).status,403)
  plugin.open()
  await document.querySelector('.lg-heading button').onclick()
  const output=document.querySelector('.lg-results')
  assert.match(output.textContent,/CSDN已建稿/)
  assert.doesNotMatch(output.textContent,/不可回传/)
  output.querySelector('button').click()
  output.querySelector('button:last-child').click()
  assert.deepEqual(opened.slice(1),['http://127.0.0.1:5176/#history/obsidian-'+noteId,'http://127.0.0.1:5176/#task/'+id])
})

test('desktop receipts ignore stale status snapshots but accept a new retry of the same task',async t=>{
  const {origin}=await launch(t)
  const note=crypto.randomUUID(),id=crypto.randomUUID()
  const send=async(revision,label,created=5,task=id)=>{
    const body=JSON.stringify({id:task,created,revision,rows:[{id:'csdn',label}]})
    return (await fetch(origin+endpoint,{method:'POST',body,headers:{origin,
      'X-LinkGo-Obsidian':'progress','X-LinkGo-Note':note}})).status
  }
  const latest=()=>new Promise((resolve,reject)=>{
    const req=request(origin+endpoint,{method:'POST',headers:{'X-LinkGo-Obsidian':'latest','X-LinkGo-Note':note}},res=>{
      let json=''
      res.on('data',chunk=>json+=chunk)
      res.on('end',()=>resolve(JSON.parse(json)))
    })
    req.on('error',reject)
    req.end()
  })
  assert.equal(await send(3,'待核对'),204)
  await send(1,'15%')
  await send(undefined,'处理中')
  assert.deepEqual(await latest(),{id,created:5,rows:[{id:'csdn',label:'待核对'}]})
  await send(4,'63%')
  await send(4,'20%')
  await send(4,'处理中')
  assert.equal((await latest()).rows[0].label,'63%')
  await send(5,'已建稿')
  await send(4,'99%')
  await send(999,'已取消',4,crypto.randomUUID())
  assert.equal((await latest()).rows[0].label,'已建稿')
  assert.equal(await send(-1,'已取消'),400)
  assert.equal(await send('9','需登录'),400)
  assert.equal(await send(6,'120%'),400)
  const next=crypto.randomUUID()
  await send(0,'处理中',6,next)
  assert.equal((await latest()).id,next)
})

test('pasted and dropped covers remain temporary and plain text is left to the summary field',async t=>{
  const {plugin,opened,take}=await launch(t)
  const field=document.querySelector('textarea')
  const paste=(type,files)=>{
    const event=new window.Event(type,{bubbles:true,cancelable:true})
    Object.defineProperty(event,type==='paste'?'clipboardData':'dataTransfer',{value:{files,types:files.length?['Files']:['text/plain']}})
    return field.dispatchEvent(event)
  }
  assert.equal(paste('paste',[]),true)
  for(const type of ['paste','drop']){
    assert.equal(paste(type,[new File(['img'],type+'.png',{type:'image/png'})]),false)
    assert.equal(document.querySelector('.lg-cover span').textContent,type+'.png')
  }
  await document.querySelector('.lg-actions button').onclick()
  const form=await (await take(opened[0].split('obsidian-')[1])).formData()
  assert.equal(JSON.parse(form.get('meta')).cover,'drop.png')
  plugin.open()
  assert.equal(document.querySelector('.lg-cover span').textContent,'配图 1.png')
})

test('LinkGo header opens the clicked split pane once and removes stale actions',async t=>{
  const {view,leaves,hooks,cleanup,calls}=await launch(t)
  const split=Object.assign(new view.constructor(),{file:{extension:'md',path:'另一篇.md',basename:'另一篇'},getViewData:()=>'另一篇的正文'})
  leaves.push({view:split},{view:{}})
  hooks.get('layout-change')()
  hooks.get('file-open')()
  assert.equal(view.header.children.length,1)
  assert.equal(split.header.children.length,1)
  const entry=split.header.querySelector('.linkgo-entry')
  assert.equal(entry.textContent,'LinkGo')
  entry.click()
  assert.equal(document.querySelector('.linkgo-overlay h3').textContent,'另一篇')
  const ids=Array.from(document.querySelectorAll('.lg-icon'),el=>el.dataset.platform)
  assert.deepEqual(ids.sort(),Object.keys(targets).filter(id=>id!=='obsidian').sort())
  leaves.splice(1)
  hooks.get('layout-change')()
  assert.equal(split.header.children.length,0)
  cleanup.forEach(fn=>fn())
  assert.equal(view.header.children.length,0)
  assert.deepEqual(calls,[])
})

test('desktop handoff sends one shared image, preserves article data and consumes the ticket once',async t=>{
  const {opened,calls,reads,take,resizes}=await launch(t)
  const field=document.querySelector('textarea')
  assert.match(document.querySelector('.lg-cover img').getAttribute('src'),/^app:\/\/local\//)
  assert.equal(field.value,'默认简介')
  field.value='自定义简介'
  const boxes=document.querySelectorAll('input[type=checkbox]')
  assert.equal(boxes.length,Object.keys(targets).length-1)
  boxes[1].click()
  const send=document.querySelector('.lg-primary')
  const sending=send.onclick()
  assert.equal(send.disabled,true)
  assert.equal(field.disabled,true)
  await send.onclick()
  await sending
  assert.equal(resizes.size,0)
  assert.deepEqual(calls,['ping','put'])
  assert.deepEqual(reads,['素材/配图 1.png'])
  assert.equal(opened.length,1)
  assert.match(opened[0],/^http:\/\/127\.0\.0\.1:5176\/#import\/obsidian-[\da-f-]{36}$/)
  const ticket=opened[0].split('obsidian-')[1]
  assert.equal((await take(ticket,'https://example.org')).status,403)
  const result=await take(ticket)
  assert.equal(result.status,200)
  const form=await result.formData()
  assert.deepEqual([...form.keys()],['note','image0','meta'])
  assert.doesNotMatch(await form.get('note').text(),/私有属性/)
  assert.equal((await take(ticket)).status,410)
  const {plan,targets:chosen}=await prepareObsidian(form,signal)
  assert.deepEqual(chosen,['csdn'])
  assert.equal(plan.files[0],plan.obsidian.cover)
  let saved=0
  const draft=await importMarkdown(plan,signal,()=>{},async()=>{saved++;return '/_linkgo/files/image/demo'})
  assert.equal(saved,1)
  assert.equal(draft.title,'验收标题')
  assert.equal(draft.excerpt,'自定义简介')
  assert.equal(draft.cover,'/_linkgo/files/image/demo')
  assert.equal(draft.body.match(/<img\b/g)?.length,2)
  assert.match(draft.body,/<table/)
  assert.match(draft.markdown,/\$v=d\/t\$ 和 标签/)
  assert.match(draft.markdown,/末段$/)
  const meta=JSON.parse(form.get('meta'))
  form.set('meta',JSON.stringify({...meta,coverIndex:7}))
  await assert.rejects(prepareObsidian(form,signal),/封面引用/)
  form.set('meta',JSON.stringify({...meta,targets:['obsidian']}))
  await assert.rejects(prepareObsidian(form,signal),/目标平台/)
})

test('desktop handoff keeps image fragments and localizes links to embedded images only',async t=>{
  const thumb='![局部](图.png#xywh=2,3,4,5 "裁剪")',full='[原图](图.png#view "原始")'
  const linked='['+thumb+'](图.png)',other='[别的文件](不读取.png)'
  const inset='![局部二](其他.png#xywh=1,2,3,4)'
  const {app,view,cache,reads,opened,take}=await launch(t,[linked,full,other,inset,''].join('\n\n'))
  const entry=(original,link)=>{
    const offset=view.getViewData().indexOf(original)
    return {original,link,position:{start:{offset},end:{offset:offset+original.length}}}
  }
  cache.embeds.push(entry(thumb,'图.png'),entry(inset,'其他.png#xywh=1,2,3,4'))
  cache.links=[entry(linked,'图.png'),entry(full,'图.png#view'),entry(other,'不读取.png')]
  app.metadataCache.getFirstLinkpathDest=name=>({name,path:'素材/'+name,stat:{size:3}})
  await document.querySelector('.lg-actions button').onclick()
  assert.deepEqual(reads,['素材/配图 1.png','素材/图.png','素材/其他.png'])
  const {plan}=await prepareObsidian(await (await take(opened[0].split('obsidian-')[1])).formData(),signal)
  const local='/_linkgo/files/image/'
  const draft=await importMarkdown(plan,signal,()=>{},async file=>local+plan.files.indexOf(file))
  assert.ok(draft.markdown.includes('[![局部]('+local+'1#xywh=2,3,4,5 "裁剪")]('+local+'1)'))
  assert.ok(draft.markdown.includes('[原图]('+local+'1#view "原始")'))
  assert.ok(draft.markdown.includes('![局部二]('+local+'2#xywh=1,2,3,4)'))
  assert.ok(draft.markdown.includes(other))
})

test('an image edited or moved during preparation never leaves a mixed desktop packet',async t=>{
  const {app,opened,calls}=await launch(t)
  const item={path:'素材/配图 1.png',name:'配图 1.png',stat:{size:3,mtime:10}}
  app.metadataCache.getFirstLinkpathDest=()=>item
  app.vault.readBinary=async file=>{file.stat.mtime++;return new Uint8Array([1,2,3])}
  const send=document.querySelector('.lg-actions button')
  await send.onclick()
  assert.deepEqual(calls,['ping'])
  assert.match(document.querySelector('[role=status]').textContent,/配图已变化/)
  app.vault.readBinary=async file=>{file.path='移动/'+file.name;return new Uint8Array([1,2,3])}
  await send.onclick()
  assert.deepEqual(calls,['ping','ping'])
  assert.deepEqual(opened,[])
})

test('desktop preflights standalone cover bytes and rechecks previous images before posting',async t=>{
  const {app,opened,calls,reads}=await launch(t,'','[[封面.png]]')
  const picture={name:'配图 1.png',path:'照片/配图 1.png',stat:{size:3,mtime:1}}
  const cover={name:'封面.png',path:'照片/封面.png',stat:{size:3,mtime:1}}
  app.metadataCache.getFirstLinkpathDest=name=>name===picture.name?picture:cover
  const send=document.querySelector('.lg-actions button')
  cover.stat.size=24*1024*1024+1
  await send.onclick()
  assert.deepEqual(reads,[])
  cover.stat.size=3
  app.vault.readBinary=async item=>new Uint8Array(item===cover?2:3)
  await send.onclick()
  assert.match(document.querySelector('[role=status]').textContent,/配图已变化/)
  app.vault.readBinary=async item=>{
    if(item===cover)picture.stat.mtime++
    return new Uint8Array(3)
  }
  await send.onclick()
  assert.deepEqual(calls,['ping','ping','ping'])
  assert.deepEqual(opened,[])
})

test('closing the panel stops pending desktop image reads before the next image',async t=>{
  const {app,view,cache,reads,opened,calls}=await launch(t,'![尾图](尾.png)\n\n')
  const original='![尾图](尾.png)',offset=view.getViewData().indexOf(original)
  cache.embeds.push({original,link:'尾.png',position:{start:{offset},end:{offset:offset+original.length}}})
  app.metadataCache.getFirstLinkpathDest=name=>({name,path:'素材/'+name,stat:{size:3}})
  app.vault.readBinary=async file=>{
    reads.push(file.path)
    document.body.firstElementChild?.dismiss()
    return new Uint8Array(3)
  }
  await document.querySelector('.lg-actions button').onclick()
  assert.deepEqual(reads,['素材/配图 1.png'])
  assert.deepEqual(calls,['ping'])
  assert.deepEqual(opened,[])
})

test('an otherwise valid partial index waits for a pasted picture at the end without reading code examples',async t=>{
  const original='![[新图.png#xywh=3,2,1,5|新图]]'
  const {app,view,cache,reads,take,opened}=await launch(t,'\x60![[示例.png]]\x60\n\n'+original+'\n\n')
  const offset=view.getViewData().indexOf(original)
  const last={link:'新图.png#xywh=3,2,1,5',original,position:{start:{offset},end:{offset:offset+original.length}}}
  let retries=0
  app.metadataCache.getFileCache=()=>++retries===1?cache:{...cache,embeds:[...cache.embeds,last]}
  app.metadataCache.getFirstLinkpathDest=name=>({name,path:'图片/'+name,stat:{size:3}})
  await document.querySelector('.lg-actions button').onclick()
  assert.deepEqual(reads,['图片/配图 1.png','图片/新图.png'])
  assert.ok(retries>=2)
  const {plan}=await prepareObsidian(await (await take(opened[0].split('obsidian-')[1])).formData(),signal)
  const draft=await importMarkdown(plan,signal,()=>{},async f=>'/_linkgo/files/image/'+plan.files.indexOf(f))
  assert.ok(draft.markdown.includes('![新图](/_linkgo/files/image/1#xywh=3,2,1,5)'))
  assert.ok(draft.markdown.includes('\x60![[示例.png]]\x60'))
})

test('short wikilinks and encoded Markdown links retain distinct namesakes after a delayed index update',async t=>{
  const last='![图二](归档/配图%201.png "保留标题")'
  const {app,view,cache,reads,opened,take}=await launch(t,last+'\n\n')
  const offset=view.getViewData().indexOf(last)
  cache.embeds.unshift({link:'归档/配图%201.png',original:last,
    position:{start:{offset},end:{offset:offset+last.length}}})
  let attempts=0
  app.metadataCache.getFileCache=()=>++attempts===1?null:cache
  app.metadataCache.getFirstLinkpathDest=name=>{
    if(name.includes('%'))return null
    return {name:'配图 1.png',path:name.includes('/')?name:'素材/'+name,stat:{size:3}}
  }
  await document.querySelector('.lg-actions button').onclick()
  assert.equal(attempts,2)
  assert.deepEqual(reads,['素材/配图 1.png','归档/配图 1.png'])
  const response=await take(opened[0].split('obsidian-')[1])
  const {plan}=await prepareObsidian(await response.formData(),signal)
  assert.deepEqual(plan.pictures.map(p=>p.file.webkitRelativePath),
    ['Vault/素材/配图 1.png','Vault/素材/配图 1.png','Vault/归档/配图 1.png'])
  assert.equal(plan.obsidian.cover,plan.pictures[0].file)
  assert.match(plan.source,/!\[图一\]/)
  assert.match(plan.source,/"保留标题"/)
})

test('an edited note or stale metadata cannot send the wrong picture',async t=>{
  const {app,change,cache,calls,reads,opened}=await launch(t)
  const submit=document.querySelector('.lg-actions button')
  cache.embeds[0].position.start.offset++
  await submit.onclick()
  assert.match(document.querySelector('[role=status]').textContent,/索引/)
  assert.deepEqual(reads,[])
  cache.embeds[0].position.start.offset--
  app.vault.readBinary=async()=>{change();return new Uint8Array([1,2,3])}
  await submit.onclick()
  assert.match(document.querySelector('[role=status]').textContent,/笔记已变化/)
  assert.deepEqual(calls,['ping','ping'])
  assert.deepEqual(opened,[])
  assert.equal(submit.disabled,false)
})

test('selected platform review includes hidden choices and clears them even with an active search',async t=>{
  const {calls}=await launch(t)
  const [filter,reset]=document.querySelectorAll('.lg-filter')
  const search=document.querySelector('input[type=search]')
  const send=document.querySelector('.lg-primary')
  const rows=()=>[...document.querySelectorAll('.lg-platforms label')].filter(label=>!label.hidden)
  assert.equal(filter.disabled,true)
  for(const term of ['csdn','B站']){
    search.value=term
    search.oninput()
    assert.equal(rows().length,1)
    rows()[0].querySelector('input').click()
  }
  filter.click()
  assert.deepEqual(rows().map(label=>label.textContent),['CSDN','哔哩哔哩'])
  assert.equal(search.value,'')
  search.value='csdn'
  search.oninput()
  reset.click()
  assert.equal(rows().length,Object.keys(targets).length-1)
  assert.equal(document.querySelectorAll('input:checked').length,0)
  assert.equal(send.disabled,true)
  assert.deepEqual(calls,[])
})

test('editor-only action clears the cover and ignores checked platforms without removing body pictures',async t=>{
  const {opened,take}=await launch(t)
  const root=document.querySelector('.linkgo-modal')
  root.querySelector('.lg-cover button:last-child').click()
  assert.equal(root.querySelector('.lg-cover img').hidden,true)
  root.querySelector('input[type=checkbox]').click()
  root.querySelector('textarea').value=''
  await root.querySelector('.lg-actions button').onclick()
  const key=opened[0].split('obsidian-')[1]
  const {plan,targets}=await prepareObsidian(await (await take(key)).formData(),signal)
  assert.deepEqual(targets,[])
  assert.equal(plan.excerpt,undefined)
  assert.equal(plan.obsidian.cover,undefined)
  assert.equal(plan.pictures.length,2)
})

function desktopForm(body,note='LinkGo/测试.md',images=[]){
  const form=new FormData()
  form.set('note',new File([body],'note.md'))
  form.set('meta',JSON.stringify({note,images,targets:['csdn'],excerpt:'保留简介'}))
  images.forEach((_,i)=>form.set('image'+i,new File(['png'],'image')))
  return form
}

test('desktop notes edited after Markdown export still strip private comments and resolve wiki images',async()=>{
  const header='---\nlinkgo: 1\ndescription: "旧简介 %% ![[忽略.png]]"\n---\n\n'
  const form=desktopForm(header+'# 文章标题\n\n前文%%私人批注 [内部](秘密.pdf)%%后文 ![[../图片/图.png|图注]]','笔记/原稿.md',['图片/图.png'])
  const {plan}=await prepareObsidian(form,signal)
  assert.equal(plan.title,'文章标题')
  assert.equal(plan.excerpt,'保留简介')
  assert.equal(plan.pictures.length,1)
  assert.equal(plan.files[0].name,'图.png')
  assert.equal(plan.source,'前文后文 ![图注](../%E5%9B%BE%E7%89%87/%E5%9B%BE.png)')
  await assert.rejects(prepareObsidian(desktopForm(header+'可见%%隐藏内容'),signal),/未闭合/)
})

test('desktop reimport preserves explicit untitled articles and accepts the selected cover',async()=>{
  const form=desktopForm('---\nlinkgo: 1\ntitle: ""\n---\n\n# 小节\n\n正文')
  form.set('cover',new File(['cover'],'cover'))
  form.set('meta',JSON.stringify({...JSON.parse(form.get('meta')),cover:'配图.png'}))
  const {plan}=await prepareObsidian(form,signal)
  assert.equal(plan.title,'')
  assert.equal(plan.source,'# 小节\n\n正文')
  assert.equal(plan.obsidian.cover.name,'配图.png')
})

test('the desktop inbox stops generated attachments that the plugin could not carry',async()=>{
  for(const body of [
    '[报告](assets/run-1/file-1.pdf#page=4)',
    '[录像][clip]\n\n[clip]: assets/run-1/file-2.mp4#t=2',
    '[旧稿](./assets/old/file-1.bin)',
    '[插图原件](assets/old/file-1.png)',
    '---\nlinkgo: 1\ndescription: "简介"\n---\n\n[数据](assets/task/file-1.csv)'
  ]){
    await assert.rejects(prepareObsidian(desktopForm(body),signal),/附件.*LinkGo.*文件夹.*ZIP/,body)
  }
})

test('local document and media links from ordinary desktop notes require portable replacements',async()=>{
  for(const body of ['[资料](<../附件/报告 1.PDF#page=5>)','[音频](音乐%20A.mp3)','[表格](附件/样例.xlsx)',
    '[自己编号的文件](assets/task/file-1.pdf)']){
    await assert.rejects(prepareObsidian(desktopForm(body,'课件/笔记.md'),signal),/本地附件.*公开网址/,body)
  }
})

test('desktop attachment checks ignore examples and preserve linked pictures and shared definitions',async()=>{
  const path='assets/demo/file-1.png'
  const body=[
    '[查看原图][图] 和 ![插图][图]', '[图]: '+path, '[大图]('+path+'#xywh=1,2,3,4)',
    '[远程](https://example.org/assets/run/file-2.pdf)', '[章节](#报告.pdf)', '[笔记](其他.md)',
    '`[示例](assets/run/file-3.csv)`','[未使用]: assets/run/file-4.mp4',
    '~~~md\n[示例](assets/run/file-5.bin)\n~~~'
  ].join('\n\n')
  const {plan}=await prepareObsidian(desktopForm(body,'LinkGo/笔记.md',['LinkGo/'+path]),signal)
  const draft=await importMarkdown(plan,signal,()=>{},async()=>'/local.png')
  assert.ok(draft.markdown.includes('[图]: /local.png'))
  assert.ok(draft.markdown.includes('[大图](/local.png#xywh=1,2,3,4)'))
  assert.equal(draft.excerpt,'保留简介')
  for(const example of body.split('\n\n').slice(3))assert.ok(draft.markdown.includes(example),example)
})

test('older plugins can still send a separate cover and untrusted filenames are rejected',async()=>{
  const form=new FormData()
  form.set('note',new File(['正文'],'note.md'))
  form.set('cover',new File(['pic'],'cover'))
  const meta={note:'笔记.md',images:[],targets:['notion'],excerpt:'摘要',cover:'独立封面.jpg'}
  form.set('meta',JSON.stringify(meta))
  const {plan}=await prepareObsidian(form,signal)
  assert.equal(plan.obsidian.cover.name,meta.cover)
  assert.deepEqual(plan.files,[])
  for(const note of ['../笔记.md','/笔记.md','.obsidian/笔记.md','C:/笔记.md']){
    form.set('meta',JSON.stringify({...meta,note}))
    await assert.rejects(prepareObsidian(form,signal),/路径无效/)
  }
})

test('desktop transfer excludes commented files after a code sample and preserves the next equation',async()=>{
  const body=['~~~md','$$','~~~','','甲%%仅备注 ![[藏图.png]] [附件](内部.pdf)%%乙','','$$x$$','','![[正文.png]]'].join('\n')
  const {plan}=await prepareObsidian(desktopForm(body,'文章/笔记.md',['文章/藏图.png','文章/正文.png']),signal)
  assert.deepEqual(plan.files.map(f=>f.name),['正文.png'])
  assert.doesNotMatch(plan.source,/仅备注|藏图|内部.pdf/)
  assert.match(plan.source,/甲乙\n\n\$\$x\$\$/)
})

for(const [original,link,alt] of [
  ['![[末图.png\\|预览]]','末图.png','预览'],
  ['![[末图.png\\|180x90]]','末图.png',''],
  ['![图\\]示](<图表 (2).png> "注释")','图表 (2).png','图]示'],
  ['![图 B](图表(2).png)','图表(2).png','图 B']
]){
  test('a delayed Obsidian table embed survives a partial metadata cache '+original,async t=>{
    const row='|示例|结束|\n|---|---|\n|'+original+'|同一行|\n\n'
    const {app,view,cache,reads,take,opened}=await launch(t,row)
    const offset=view.getViewData().indexOf(original)
    const last={link,original,position:{start:{offset},end:{offset:offset+original.length}}}
    let attempts=0
    app.metadataCache.getFileCache=()=>++attempts===1?cache:{...cache,embeds:[...cache.embeds,last]}
    app.metadataCache.getFirstLinkpathDest=name=>({name,path:'图片/'+name,stat:{size:3}})
    await document.querySelector('.lg-actions button').onclick()
    assert.deepEqual(reads,['图片/配图 1.png','图片/'+link])
    assert.equal(attempts,2)
    const {plan}=await prepareObsidian(await (await take(opened[0].split('obsidian-')[1])).formData(),signal)
    assert.deepEqual(plan.missing,[])
    const draft=await importMarkdown(plan,signal,()=>{},async f=>'/_linkgo/files/image/'+plan.files.indexOf(f))
    const body=document.createElement('template')
    body.innerHTML=draft.body
    const table=body.content.querySelectorAll('table')[1]
    assert.equal(table.rows[1].cells.length,2)
    assert.equal(table.querySelector('img')?.alt,alt)
    assert.equal(table.querySelector('img')?.getAttribute('src'),'/_linkgo/files/image/1')
    assert.equal(table.rows[1].cells[1].textContent.trim(),'同一行')
    assert.equal(body.content.lastElementChild.textContent,'末段')
  })
}

test('an incomplete cache entry is retried before a single vault picture is read',async t=>{
  const {app,cache,reads,opened}=await launch(t)
  let attempts=0
  app.metadataCache.getFileCache=()=>++attempts===1?{embeds:[...cache.embeds,{link:'待更新.png'}]}:cache
  const lookups=[]
  app.metadataCache.getFirstLinkpathDest=name=>{
    lookups.push(name)
    return {name,path:'素材/'+name,stat:{size:3}}
  }
  await document.querySelector('.lg-actions button').onclick()
  assert.equal(attempts,2)
  assert.ok(lookups.every(n=>n==='配图 1.png'))
  assert.deepEqual(reads,['素材/配图 1.png'])
  assert.equal(opened.length,1)
})

test('desktop handoff localizes encoded links to an embedded image without opening unreferenced or double-escaped files',async t=>{
  const source='图像/甲%20(2).png'
  const thumb='![预览](<'+source+'> "图题")'
  const linked='['+thumb+'](图像/甲%20%282%29.png#view "放大")'
  const full='[跳转](<图像/甲%20(2).png#section>)'
  const other='[同名](归档/甲%20%282%29.png)'
  const literal='[另一个名字](图像/甲%2520(2).png)'
  const {app,view,cache,reads,take,opened}=await launch(t,[linked,full,other,literal,''].join('\n\n'))
  const entry=(original,link)=>{
    const offset=view.getViewData().indexOf(original)
    return {original,link,position:{start:{offset},end:{offset:offset+original.length}}}
  }
  cache.embeds.push(entry(thumb,'图像/甲 (2).png'))
  cache.links=[entry(linked,'图像/甲 (2).png#view'),entry(full,'图像/甲 (2).png#section'),
    entry(other,'归档/甲 (2).png'),entry(literal,'图像/甲%20(2).png')]
  const lookups=[]
  app.metadataCache.getFirstLinkpathDest=path=>{
    lookups.push(path)
    return {name:path.split('/').at(-1),path:'素材/'+path,stat:{size:3}}
  }
  await document.querySelector('.lg-actions button').onclick()
  assert.deepEqual(reads,['素材/配图 1.png','素材/图像/甲 (2).png'])
  assert.ok(lookups.every(name=>name==='配图 1.png'||name==='图像/甲 (2).png'))
  const form=await (await take(opened[0].split('obsidian-')[1])).formData()
  const content=await form.get('note').text()
  const path='../'+encodeURIComponent('素材')+'/'+encodeURIComponent('图像')+'/'+encodeURIComponent('甲')+'%20%282%29.png'
  assert.ok(content.includes('[![预览]('+path+' "图题")]('+path+'#view "放大")'))
  assert.ok(content.includes('[跳转]('+path+'#section)'))
  assert.ok(content.includes(other))
  assert.ok(content.includes(literal))
})
