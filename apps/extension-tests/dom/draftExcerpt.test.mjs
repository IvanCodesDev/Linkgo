import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {articleExcerpt} from '../../studio/src/articleExcerpt.ts'
import {watchExcerpt,prepareExcerpt,onEditorOpen,checkExcerpt} from '../../extension/draftExcerpt.js'
import {openLinkedDraft} from '../../extension/openLinkedDraft.js'
import {primebotEditor} from '../../extension/primebotDraft.js'
import {csdnEditor} from '../../extension/csdn.js'

const url='https://xie.infoq.cn/draft/123'
const title='测试标题'
const excerpt='独立简介 🌿 <示例>'

test('the original excerpt remains intact, including emoji and line breaks',()=>{
  const pasted=' 第一段 \u2028 第二段\u2029\u0085 第三段 '
  assert.equal(articleExcerpt('wechat',pasted).value,'第一段 第二段 第三段')
  assert.equal(articleExcerpt('juejin',pasted).value,'第一段 第二段 第三段')
  assert.equal(articleExcerpt('baijiahao',pasted).value,'')
  const source='  '+('文'.repeat(29))+'🌿\n第二段  '
  assert.equal(articleExcerpt('douyin',source).value,'文'.repeat(29)+'🌿')
  assert.equal(articleExcerpt('huawei',source).value,source.trim().replace('\n',' '))
  assert.equal(articleExcerpt('juejin','🌏'.repeat(51)).value,'🌏'.repeat(50))
  assert.equal(articleExcerpt('juejin','文'.repeat(99)+'🌏').value,'文'.repeat(99))
  assert.equal(articleExcerpt('wechat','🌏'.repeat(121)).value,'🌏'.repeat(120))
  assert.equal(articleExcerpt('wechat','🌏'.repeat(120)).truncated,false)
  for(const site of ['x','baijiahao','feishu','yuque'])assert.equal(articleExcerpt(site,source).value,'')
  assert.equal(articleExcerpt('oschina','  \n ').needsUpdate,false)
})

function page(t,html,fresh=true){
  const dom=new JSDOM('<input placeholder="文章标题">'+html,{url,runScripts:'outside-only'})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  const heading=w.document.querySelector('input')
  if(!fresh)heading.value=title
  const watch=w.eval('('+watchExcerpt.toString()+')')
  watch(url,title,excerpt,fresh)
  function write(){
    heading.value=title
    heading.dispatchEvent(new w.Event('input',{bubbles:true}))
  }
  return {w,doc:w.document,write,wait:()=>new Promise(resolve=>setTimeout(resolve,fresh?20:420))}
}

test('platform limits never leave a partial joined emoji, flag or combining accent',()=>{
  const prefix='测'.repeat(29)
  for(const cluster of ['👩‍💻','🇨🇳','e\u0301','👍🏼']){
    assert.equal(articleExcerpt('douyin',prefix+cluster+'后').value,prefix)
    assert.equal(articleExcerpt('juejin',prefix+cluster+'后').value,prefix+cluster+'后')
  }
})

test('Huawei and Tencent obey the native 200-unit limit while leaving the full source available for other platforms',()=>{
  const prefix='🌿'.repeat(99)+'字'
  assert.equal(prefix.length,199)
  for(const cluster of ['👩‍💻','🇨🇳','e\u0301','👍🏼','🌿']){
    const source=prefix+cluster+'尾段'
    assert.equal(articleExcerpt('huawei',source).value,prefix)
    assert.equal(articleExcerpt('huawei',source).truncated,true)
    assert.equal(articleExcerpt('tencent',source).value,prefix)
    assert.equal(articleExcerpt('tencent',source).truncated,true)
    assert.equal(articleExcerpt('csdn',source).value,source)
    assert.equal(articleExcerpt('aliyun',source).value,source)
  }
  assert.equal(articleExcerpt('huawei',prefix+'行').truncated,false)
  assert.equal(articleExcerpt('huawei','🌿'.repeat(101)).value,'🌿'.repeat(100))
})

test('verification reads only an unambiguous summary, never writes to an empty field or watches future forms',async t=>{
  const dom=new JSDOM('<input placeholder="文章标题"><textarea aria-label="文章简介"></textarea>',
    {url,runScripts:'outside-only'})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  w.setTimeout=fn=>queueMicrotask(fn)
  w.MutationObserver=class{constructor(){assert.fail('a check may not register a writer')}}
  const doc=w.document,field=doc.querySelector('textarea')
  doc.querySelector('input').value=title
  const read=w.eval('('+watchExcerpt.toString()+')')
  const inspect=async()=>(await read(url,title,excerpt,'verify'))?.matches
  assert.equal(await inspect(),false)
  assert.equal(field.value,'')
  field.value=excerpt.replace(' ','\n')
  assert.equal(await inspect(),true)
  field.maxLength=6
  field.value='独立简介'
  assert.equal(await inspect(),true)
  field.value='独立简'
  assert.equal(await inspect(),false)
  field.value=''
  field.maxLength=1
  assert.equal((await read(url,title,'🌿示例','verify')).matches,false)
  field.maxLength=3
  field.value='字'
  const limited=await read(url,title,'字👩‍💻测试','verify')
  assert.equal(limited.matches,true)
  assert.equal(limited.limited,true)
  field.removeAttribute('maxlength')
  assert.equal(await inspect(),false)
  field.value='平台自动生成'
  assert.equal(await inspect(),false)
  assert.equal(field.value,'平台自动生成')
  doc.body.append(field.cloneNode())
  assert.equal(await inspect(),undefined)
  field.remove()
  doc.querySelector('input').value='不匹配的稿件'
  assert.equal(await inspect(),undefined)
  assert.equal(read(url+'4',title,excerpt,'verify'),undefined)
})

test('a background check ignores transient discrepancies, replaced controls and navigation',async t=>{
  const w=new JSDOM('<input placeholder="文章标题"><textarea name="summary"></textarea>',{url,runScripts:'outside-only'}).window
  t.after(()=>w.close())
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  w.document.querySelector('input').value=title
  const read=w.eval('('+watchExcerpt.toString()+')')
  let settle
  w.setTimeout=fn=>{settle=fn}
  for(const action of ['恢复原值','内容变动','未恢复','控件替换','地址变化']){
    const field=w.document.querySelector('textarea')
    field.value=''
    const pending=read(url,title,excerpt,'verify')
    if(action==='恢复原值')field.value=excerpt
    if(action==='内容变动')field.value='暂时内容'
    if(action==='控件替换')field.replaceWith(field.cloneNode())
    if(action==='地址变化')w.history.pushState({},'','/draft/456')
    settle()
    assert.equal((await pending)?.matches,action==='恢复原值'?true:action==='未恢复'?false:undefined)
  }
})

test('a short-lived match cannot hide an automatic prefix restored by the platform',async t=>{
  const w=new JSDOM('<input placeholder="文章标题"><textarea name="summary"></textarea>',{url,runScripts:'outside-only'}).window
  t.after(()=>w.close())
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  const heading=w.document.querySelector('input')
  heading.value=title
  const field=w.document.querySelector('textarea')
  const read=w.eval('('+watchExcerpt.toString()+')')
  const timers=[]
  w.setTimeout=fn=>timers.push(fn)
  for(const action of ['stable','restored','changing','different draft']){
    field.value=excerpt
    const pending=read(url,title,excerpt,'verify')
    field.value='正文第一段自动生成的摘要'
    timers.shift()()
    if(action==='restored')field.value=excerpt
    if(action==='changing')field.value='还在更新'
    if(action==='different draft')heading.value='另一篇文章'
    timers.shift()()
    assert.equal((await pending)?.matches,action==='stable'?false:action==='restored'?true:undefined)
    if(action==='stable')assert.equal(field.value,'正文第一段自动生成的摘要')
    assert.deepEqual(timers,[])
  }
})

test('read-only verification samples late metadata once and never follows another draft',async t=>{
  const w=new JSDOM('<input placeholder="文章标题">',{url,runScripts:'outside-only'}).window
  t.after(()=>w.close())
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  w.MutationObserver=class{constructor(){assert.fail('readback cannot arm a writer')}}
  const timers=[]
  w.setTimeout=fn=>timers.push(fn)
  const heading=w.document.querySelector('input')
  const read=w.eval('('+watchExcerpt.toString()+')')
  const inspect=()=>read(url,title,excerpt,'verify')
  const flush=()=>{while(timers.length)timers.shift()()}
  for(const value of [excerpt,'其他简介','']){
    const result=inspect()
    heading.value=title
    const field=w.document.createElement('textarea')
    field.name='summary'
    field.value=value
    w.document.body.append(field)
    flush()
    assert.equal((await result)?.matches,value===excerpt)
    assert.equal(field.value,value)
    field.remove()
  }
  const missing=inspect()
  assert.equal(timers.length,1)
  timers.shift()()
  assert.equal(timers.length,0)
  assert.equal(await missing,undefined)
  const changed=inspect()
  w.history.pushState({},'','/draft/999')
  w.document.body.insertAdjacentHTML('beforeend','<textarea name="summary">别的稿件</textarea>')
  flush()
  assert.equal(await changed,undefined)
})

test('rendered line breaks in an editable excerpt count as whitespace, not missing words',async t=>{
  const w=new JSDOM('<input placeholder="文章标题"><div contenteditable="true" aria-label="文章简介">第一行<div>第二行</div></div>',
    {url,runScripts:'outside-only'}).window
  t.after(()=>w.close())
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  w.document.querySelector('input').value=title
  const field=w.document.querySelector('div')
  field.innerText='第一行\n第二行'
  const read=w.eval('('+watchExcerpt.toString()+')')
  assert.equal((await read(url,title,'第一行 第二行','verify')).matches,true)
})

test('a stable automatic excerpt match survives the check without carrying the text itself',async t=>{
  let result
  globalThis.chrome={tabs:{get:async()=>({url})},scripting:{executeScript:async()=>[{result}]}}
  t.after(()=>{delete globalThis.chrome})
  const read=()=>checkExcerpt({id:7},url,title,excerpt)
  assert.deepEqual(await read(),{})
  result={matches:false}
  assert.deepEqual(await read(),{excerptMismatch:true})
  result={matches:true,detail:excerpt}
  assert.deepEqual(await read(),{excerptVerified:'match'})
  result={matches:true,limited:true}
  assert.deepEqual(await read(),{excerptVerified:'field'})
})

test('a frozen background metadata check cannot block a confirmed article',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const started=Promise.withResolvers()
  globalThis.chrome={tabs:{get:async()=>({url})},scripting:{executeScript:()=>{started.resolve();return new Promise(()=>{})}}}
  t.after(()=>{delete globalThis.chrome})
  const check=checkExcerpt({id:7},url,title,excerpt)
  await started.promise
  t.mock.timers.tick(2500)
  assert.deepEqual(await check,{})
})

test('a fresh writer gets the summary only after accepting this title, with framework events',async t=>{
  const {doc,write,wait}=page(t,'<textarea placeholder="正文"></textarea><label>文章简介<textarea></textarea></label><input placeholder="作者简介">')
  const input=doc.querySelector('label textarea')
  const events=[]
  for(const name of ['input','change'])input.addEventListener(name,()=>events.push(name))
  await wait()
  assert.equal(input.value,'')
  write()
  await wait()
  assert.equal(input.value,excerpt)
  assert.deepEqual(events,['input','change'])
  assert.equal(doc.querySelector('textarea').value,'')
  assert.equal(doc.querySelector('[placeholder="作者简介"]').value,'')
  input.value='手工编辑'
  write()
  await wait()
  assert.equal(input.value,'手工编辑')
})

test('only a newly generated body prefix in a blank writer is replaced, never restored summaries',async t=>{
  const prefix='正文开头的这句话足够长，平台把它自动提取为文章简介。'
  const html='<div class="ProseMirror" contenteditable="true"></div><div class="form-item"><span class="label">编辑摘要</span><div><textarea></textarea></div></div>'
  for(const kind of ['generated','previous','author','edited','focused','reopened','bodyChanged','different']){
    const initial=kind==='previous'?html.replace('<textarea></textarea>','<textarea>'+prefix+'</textarea>'):html
    const {doc,write,wait}=page(t,initial,kind!=='reopened')
    const field=doc.querySelector('textarea'),body=doc.querySelector('.ProseMirror')
    const summary=kind==='author'?'作者自己写的独立简介':prefix
    body.textContent=kind==='different'?'另一篇的正文':prefix+'下一段'
    field.value=summary
    if(kind==='focused')field.focus()
    if(kind==='edited')field.onbeforeinput=()=>{field.value='手工改写'}
    if(kind==='bodyChanged')field.onbeforeinput=()=>{body.textContent='另一篇正文'}
    if(kind!=='reopened')write()
    await wait()
    assert.equal(field.value,kind==='generated'?excerpt:kind==='edited'?'手工改写':summary,kind)
    assert.ok(!body.textContent.includes(excerpt))
  }
})

test('Tencent fills a late article summary after the settings form opens without clicking a publish button',async t=>{
  const address='https://cloud.tencent.com/developer/article/write-new?draftId=747'
  const dom=new JSDOM('<textarea placeholder="请输入标题"></textarea><button>确认发布</button>',{url:address,runScripts:'outside-only'})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLElement.prototype.getClientRects=()=>[{}]
  const doc=w.document
  doc.querySelector('textarea').value=title
  let clicks=0
  doc.querySelector('button').onclick=()=>clicks++
  const value=articleExcerpt('tencent','文'.repeat(199)+'🌱尾段').value
  w.eval('('+watchExcerpt.toString()+')')(address,title,value,false)
  doc.body.insertAdjacentHTML('beforeend','<div role="dialog" aria-label="发布文章"><textarea placeholder="请输入文章摘要" maxlength="200"></textarea></div>')
  const summary=doc.querySelector('[maxlength]')
  // Existing drafts wait 350 ms for the panel and 550 ms for a second
  // read. Allow the same scheduling margin as the other late-panel test.
  await t.waitFor(()=>assert.equal(summary.value,'文'.repeat(199)),{timeout:2500})
  assert.equal(clicks,0)
})

test('native excerpt controls respect beforeinput, hydration, length changes and post-input remounts',async t=>{
  for(const tag of ['input','textarea'])for(const action of ['cancel','replace','limit','hydrate','navigate','focus','clear']){
    const {w,doc,write,wait}=page(t,'<'+tag+' placeholder="文章摘要"></'+tag+'>')
    const field=doc.querySelector('[placeholder="文章摘要"]')
    let changes=0,inputs=0,before=0
    field.addEventListener('beforeinput',event=>{
      before++
      if(action==='cancel')event.preventDefault()
      if(action==='replace')field.replaceWith(field.cloneNode())
      if(action==='limit')field.maxLength=2
      if(action==='hydrate')field.value='手工简介'
      if(action==='navigate')w.history.pushState({},'','/draft/999')
      if(action==='focus')field.focus()
    })
    field.oninput=()=>{inputs++;if(action==='clear')field.replaceWith(field.cloneNode())}
    field.onchange=()=>changes++
    write()
    await wait()
    assert.equal(before,1)
    assert.equal(inputs,Number(action==='clear'),action)
    assert.equal(changes,0,action)
    if(action!=='clear')assert.equal(field.value,action==='hydrate'?'手工简介':'',action)
  }
})

test('Douyin waits for article metadata and honors the platform and native limits together',async t=>{
  const url='https://creator.douyin.com/creator-micro/content/post/article?type=new'
  for(const [size,count] of [[60,30],[59,29]]){
    const dom=new JSDOM('<input placeholder="请输入文章标题"><input placeholder="副标题"><textarea placeholder="作者简介"></textarea>',{url,runScripts:'outside-only'})
    const w=dom.window,d=w.document
    t.after(()=>w.close())
    w.HTMLElement.prototype.getClientRects=()=>[{}]
    const watch=w.eval('('+watchExcerpt.toString()+')')
    const value='🌏'.repeat(31)
    watch(url,title,value,true)
    const heading=d.querySelector('input')
    heading.value=title
    heading.dispatchEvent(new w.Event('input',{bubbles:true}))
    await new Promise(resolve=>setTimeout(resolve,20))
    const field=d.createElement('textarea')
    field.placeholder=size===60?'作品简介':'添加内容摘要或文章精彩部分吸引用户阅读，最多不超过30个字'
    field.maxLength=size
    d.body.append(field)
    await t.waitFor(()=>assert.equal(field.value,'🌏'.repeat(count)))
    assert.equal(d.querySelector('textarea').value,'')
    assert.equal((await watch(url,title,value,'verify')).matches,true)
  }
})

test('a late publish panel is filled once without splitting a surrogate or clicking publish',async t=>{
  const {doc,wait}=page(t,'<button>发布</button>',false)
  let clicks=0
  doc.querySelector('button').onclick=()=>clicks++
  await wait()
  const field=doc.createElement('textarea')
  field.placeholder='请输入文章摘要'
  field.maxLength=6
  doc.body.append(field)
  await t.waitFor(()=>assert.equal(field.value,'独立简介 '),{timeout:2500})
  assert.equal(clicks,0)
})

test('a labeled editable summary receives literal plain text, no focus changes and no HTML',async t=>{
  const {w,doc,write,wait}=page(t,'<div contenteditable="plaintext-only" role="textbox" data-placeholder="填写文章简介"><br></div>')
  const field=doc.querySelector('div')
  const events=[]
  for(const event of ['beforeinput','input','change'])field.addEventListener(event,e=>events.push([event,e.data]))
  doc.querySelector('input').focus()
  write()
  await wait()
  assert.equal(doc.activeElement,doc.querySelector('input'))
  assert.equal(field.textContent,excerpt)
  assert.equal(field.children.length,0)
  assert.deepEqual(events,[['beforeinput',excerpt],['input',excerpt],['change',undefined]])
  const verify=w.eval('('+watchExcerpt.toString()+')')
  assert.equal((await verify(url,title,excerpt,'verify')).matches,true)
  field.textContent='作者修改'
  assert.equal((await verify(url,title,excerpt,'verify')).matches,false)
  assert.equal(field.textContent,'作者修改')
})

test('editable summaries obey native cancellation, title, length and field replacement',async t=>{
  for(const action of ['limit','cancel','replace','changed','focus','navigate']){
    const {w,doc,write,wait}=page(t,'<div role="dialog" aria-label="文章设置"><p contenteditable="true" aria-placeholder="摘要" data-maxlength="6"></p></div>')
    const field=doc.querySelector('p')
    let inputs=0
    field.oninput=()=>inputs++
    field.addEventListener('beforeinput',e=>{
      if(action==='cancel')e.preventDefault()
      if(action==='replace')field.replaceWith(field.cloneNode())
      if(action==='changed')field.textContent='不覆盖'
      if(action==='focus')field.focus()
      if(action==='navigate')w.history.pushState({},'','/draft/999')
    })
    write()
    await wait()
    assert.equal(doc.querySelector('p').textContent,action==='limit'?'独立简介 ':action==='changed'?'不覆盖':'',action)
    assert.equal(inputs,action==='limit'?1:0)
  }
})

test('editable body nodes, profile fields, ambiguous controls and embedded elements stay untouched',async t=>{
  const field='<div contenteditable="true" aria-label="文章简介"></div>'
  const cases=[
    '<section class="ProseMirror">'+field+'</section>',
    '<div contenteditable="true">'+field+'</div>',
    '<div contenteditable="true" aria-label="作者简介" role="textbox"></div>',
    '<div contenteditable="true" data-placeholder="输入文章正文"></div>',
    '<div contenteditable="true" data-placeholder="撰写正文和文章简介"></div>',
    '<div contenteditable="true" data-placeholder="文章简介"><span>\u200b</span></div>',
    '<div contenteditable="true" data-placeholder="文章简介"><img src="data:,"></div>',
    '<section aria-readonly="true">'+field+'</section>',
    '<textarea name="summary"></textarea>'+field,
    '<section role="dialog" aria-label="个人资料">'+field+'</section>'
  ].map(html=>page(t,html))
  const before=cases.map(p=>p.doc.body.innerHTML)
  for(const p of cases)p.write()
  await cases[0].wait()
  assert.deepEqual(cases.map(p=>p.doc.body.innerHTML),before)
  assert.equal(cases.find(p=>p.doc.querySelector('textarea[name=summary]')).doc.querySelector('textarea[name=summary]').value,'')
})

test('a subtitle or image title does not hide the summary, and cannot become the article title',async t=>{
  const secondary='<input placeholder="副标题"><input placeholder="图片标题">'
  const html='<textarea name="summary"></textarea>'
  const ready=page(t,secondary+html)
  const other=page(t,secondary+html)
  const ambiguous=page(t,'<input placeholder="另一篇文章标题">'+html)
  const body=page(t,'<textarea placeholder="撰写正文和简介"></textarea>')
  ready.write()
  ambiguous.write()
  body.write()
  other.doc.querySelector('input').remove()
  const subtitle=other.doc.querySelector('input')
  subtitle.value=title
  subtitle.dispatchEvent(new other.w.Event('input',{bubbles:true}))
  await ready.wait()
  assert.equal(ready.doc.querySelector('textarea').value,excerpt)
  for(const {doc} of [other,ambiguous,body])assert.equal(doc.querySelector('textarea').value,'')
})

test('labelled article titles support both summary fill and readback without confusing a title hint for a second editor',async t=>{
  for(const marker of ['<label for="headline">文章标题</label>','<span id="heading">作品标题（必填）</span>']){
    const {w,doc,write,wait}=page(t,marker+'<textarea placeholder="请输入文章摘要，请勿重复标题"></textarea>')
    const heading=doc.querySelector('input')
    heading.removeAttribute('placeholder')
    heading.id='headline'
    if(marker.includes('span'))heading.setAttribute('aria-labelledby','heading')
    write()
    await wait()
    const field=doc.querySelector('textarea')
    assert.equal(field.value,excerpt)
    const verify=w.eval('('+watchExcerpt.toString()+')')
    w.setTimeout=fn=>queueMicrotask(fn)
    assert.equal((await verify(url,title,excerpt,'verify'))?.matches,true)
    heading.value='其他稿件'
    assert.equal(await verify(url,title,excerpt,'verify'),undefined)
  }
})

test('a second labelled title, native body field or author form cannot receive the article summary',async t=>{
  const cases=[
    '<label for="other">文章标题</label><input id="other"><textarea name="summary"></textarea>',
    '<label for="other">文章标题</label><input id="other" aria-label="必填"><textarea name="summary"></textarea>',
    '<textarea name="summary" placeholder="请输入文章内容"></textarea>',
    '<div class="ProseMirror"><textarea placeholder="文章摘要"></textarea></div>',
    '<textarea name="summary" aria-labelledby="bio"></textarea><label id="bio">作者简介</label>'
  ].map(html=>page(t,html))
  for(const p of cases)p.write()
  await cases[0].wait()
  for(const {doc} of cases)assert.equal(doc.querySelector('textarea').value,'',doc.body.innerHTML)
})

test('a checkbox labelled 文章标题 is not a second editor',async t=>{
  const {doc,write,wait}=page(t,'<label><input type="checkbox">文章标题</label><textarea name="summary"></textarea>')
  write()
  await wait()
  assert.equal(doc.querySelector('textarea').value,excerpt)
})

test('a summary mounted by changing an existing label text node or field ID is filled once',async t=>{
  const label=page(t,'<label for="brief">准备中</label><textarea id="brief"></textarea>')
  const field=page(t,'<textarea></textarea>')
  for(const p of [label,field])p.write()
  await label.wait()
  label.doc.querySelector('label').firstChild.data='文章简介'
  field.doc.querySelector('textarea').id='summary'
  await label.wait()
  for(const p of [label,field])assert.equal(p.doc.querySelector('textarea').value,excerpt)
})

test('late property-only title hydration fills once, without overwriting a simultaneous user edit',async t=>{
  const late=page(t,'<textarea name="summary"></textarea>',false)
  const edited=page(t,'<textarea name="summary"></textarea>',false)
  const field=p=>p.doc.querySelector('textarea')
  for(const p of [late,edited])p.doc.querySelector('input').value=''
  let writes=0
  field(late).addEventListener('input',()=>writes++)
  await late.wait()
  assert.equal(writes,0)
  field(edited).value='手写简介'
  for(const p of [late,edited])p.doc.querySelector('input').value=title
  await t.waitFor(()=>assert.equal(writes,1),{timeout:2200})
  assert.equal(field(late).value,excerpt)
  assert.equal(field(edited).value,'手写简介')
})

test('a hidden or disabled form is ignored until the summary is editable, and never filled after navigation',async t=>{
  const html='<fieldset disabled><textarea name="summary" style="visibility:hidden"></textarea></fieldset>'
  const ready=page(t,html),gone=page(t,html)
  ready.write()
  gone.write()
  await ready.wait()
  gone.w.history.pushState({},'','/draft/900')
  for(const p of [ready,gone]){
    assert.equal(p.doc.querySelector('textarea').value,'')
    p.doc.querySelector('fieldset').disabled=false
  }
  await ready.wait()
  for(const p of [ready,gone]){
    assert.equal(p.doc.querySelector('textarea').value,'')
    p.doc.querySelector('textarea').style.visibility='visible'
  }
  await t.waitFor(()=>assert.equal(ready.doc.querySelector('textarea').value,excerpt))
  assert.equal(gone.doc.querySelector('textarea').value,'')
})

test('only an identified article dialog can use the still-mounted background title',async t=>{
  const panel=(heading,attr='name="summary"')=>'<section role="dialog" aria-labelledby="panel"><h2 id="panel">'+heading+
    '</h2><textarea placeholder="简介" '+attr+'></textarea></section>'
  const eligible=page(t,panel('发布设置'))
  const others=[
    page(t,panel('合集发布设置')),page(t,panel('编辑个人资料')),page(t,panel('选择封面')),
    page(t,panel('文章信息','id="profileSummary"')),page(t,panel('未知窗口')),page(t,panel('投稿设置')),
    page(t,'<textarea aria-label="文章简介"></textarea>')
  ]
  for(const p of [eligible,...others]){
    p.doc.querySelector('input').setAttribute('inert','')
    p.write()
  }
  others[1].doc.querySelector('input').removeAttribute('inert')
  others[5].doc.querySelector('input').value='另一篇'
  await t.waitFor(()=>assert.equal(eligible.doc.querySelector('textarea').value,excerpt))
  for(const p of others)assert.equal(p.doc.querySelector('textarea').value,'')
})

test('foreground readback waits for stable existing text and never claims an autofill as a save',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const cases=['手动改写','延迟回填','自动填入','变空','有焦点','框被替换','跳转','换行','多个简介']
  const tabs=new Map()
  const addresses=cases.map((_,i)=>'https://juejin.cn/editor/drafts/'+(100+i))
  globalThis.chrome={tabs:{
    create:async({url,active})=>{
      assert.equal(active,true)
      const i=addresses.indexOf(url),tab={id:i+1,url,status:'complete'}
      const w=new JSDOM('<input class="title-input"><textarea name="summary"></textarea>',{url,runScripts:'outside-only'}).window
      // All nine tabs share a simulated clock. Parsing the fixtures under
      // load must not consume the actual editor's 1.8 s evidence window.
      w.setTimeout=globalThis.setTimeout
      w.clearTimeout=globalThis.clearTimeout
      t.after(()=>w.close())
      w.HTMLElement.prototype.getClientRects=()=>[{}]
      w.document.querySelector('input').value=title
      const field=w.document.querySelector('textarea')
      field.value=['延迟回填','自动填入'].includes(cases[i])?'':cases[i]==='换行'?excerpt.replace(' ','\n'):'作者修改'
      if(cases[i]==='有焦点')field.focus()
      if(cases[i]==='多个简介')w.document.body.append(field.cloneNode())
      const item={tab,w,field,writes:0}
      field.oninput=()=>item.writes++
      tabs.set(tab.id,item)
      return tab
    },get:async id=>tabs.get(id).tab
  },scripting:{executeScript:async({target,func,args})=>{
    const {w,field}=tabs.get(target.tabId)
    const read=w.eval('('+func.toString()+')')(...args)
    w.setTimeout(()=>{
      switch(cases[target.tabId-1]){
        case '延迟回填':field.value=excerpt;break
        case '变空':field.value='';break
        case '框被替换':field.replaceWith(field.cloneNode());break
        case '跳转':w.history.pushState({},'','/editor/drafts/999');break
      }
    },450)
    return [{result:await read}]
  }}}
  t.after(()=>{delete globalThis.chrome})
  const opening=Promise.all(addresses.map(link=>openLinkedDraft('juejin',link,1,title,excerpt)))
  await new Promise(resolve=>setImmediate(resolve))
  for(let elapsed=0;elapsed<2500;elapsed+=50){
    t.mock.timers.tick(50)
    await new Promise(resolve=>setImmediate(resolve))
  }
  const results=await opening
  assert.equal(tabs.size,cases.length)
  assert.ok(results.every(r=>r.opened))
  assert.deepEqual(results.map(r=>r.excerptMatches),[false,true,undefined,undefined,undefined,undefined,undefined,true,undefined])
  assert.deepEqual([...tabs.values()].map(t=>t.writes),[0,0,1,0,0,0,0,0,0])
  assert.equal(tabs.get(1).field.value,'作者修改')
  assert.equal(tabs.get(3).field.value,excerpt)
  assert.equal(tabs.get(4).field.value,'')
})

test('a slow foreground editor releases Open and still arms the same tab exactly once',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const tab={id:7,status:'loading',url}
  const listeners=new Set(),calls=[]
  globalThis.chrome={tabs:{get:async()=>tab,onUpdated:{
    addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f)
  }},scripting:{executeScript:async spec=>{calls.push(spec);return [{result:{matches:false}}]}}}
  t.after(()=>{delete globalThis.chrome})
  const opening=onEditorOpen(tab,url,title,excerpt,'infoq')
  t.mock.timers.tick(2500)
  assert.deepEqual(await opening,{opened:true})
  assert.equal(calls.length,0)
  for(const listener of listeners)listener(8,{status:'complete'})
  assert.equal(listeners.size,1)
  for(const listener of listeners)listener(7,{status:'complete'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(listeners.size,0)
  assert.equal(calls.length,1)
  assert.equal(calls[0].target.tabId,7)
})

test('closing a loading editor releases both tab listeners and never inspects a replacement page',async t=>{
  const tab={id:81,status:'loading',url}
  const events=()=>({
    handlers:new Set(),
    addListener(fn){this.handlers.add(fn)},
    removeListener(fn){this.handlers.delete(fn)}
  })
  const onUpdated=events(),onRemoved=events(),calls=[]
  const pending=Promise.withResolvers()
  globalThis.chrome={tabs:{get:()=>pending.promise,onUpdated,onRemoved},scripting:{executeScript:async spec=>calls.push(spec)}}
  t.after(()=>{delete globalThis.chrome})
  const opening=onEditorOpen(tab,url,title,excerpt,'infoq')
  for(const listener of onRemoved.handlers)listener(90)
  assert.equal(onUpdated.handlers.size,1)
  for(const listener of onRemoved.handlers)listener(tab.id)
  assert.deepEqual(await opening,{opened:true})
  assert.equal(onUpdated.handlers.size+onRemoved.handlers.size,0)
  pending.resolve({...tab,status:'complete'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,0)
})

test('existing text, ambiguous fields, a different draft and a different title are never modified',async t=>{
  const cases=[
    page(t,'<textarea name="summary">原稿</textarea>',false),
    page(t,'<textarea name="summary"></textarea><textarea placeholder="简介"></textarea>',false),
    page(t,'<textarea name="abstract"></textarea>',false),
    page(t,'<textarea name="abstract"></textarea>',false)
  ]
  cases[2].w.history.pushState({},'','/draft/124')
  cases[3].doc.querySelector('input').value='另一篇'
  await cases[0].wait()
  assert.equal(cases[0].doc.querySelector('textarea').value,'原稿')
  for(const {doc} of cases.slice(1))for(const el of doc.querySelectorAll('textarea'))assert.equal(el.value,'')
})

test('a missing excerpt, redirect or wrong ID never injects into a foreground editor',async t=>{
  const calls=[]
  let current=url
  globalThis.chrome={tabs:{get:async()=>({url:current})},scripting:{executeScript:async spec=>calls.push(spec)}}
  t.after(()=>{delete globalThis.chrome})
  const tab={id:5}
  await prepareExcerpt(tab,url,title,'',false)
  current=url+'4'
  await prepareExcerpt(tab,url,title,excerpt,false)
  current='https://other.example/draft/123'
  await prepareExcerpt(tab,url,title,excerpt,false)
  assert.equal(calls.length,0)
  current=url
  await prepareExcerpt(tab,url,title,excerpt,false)
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].args,[url,title,excerpt,false])
})

test('a redirected foreground editor must still match the canonical draft and account',async t=>{
  const calls=[]
  let current
  globalThis.chrome={tabs:{get:async()=>({url:current})},scripting:{executeScript:async spec=>calls.push(spec.args)}}
  t.after(()=>{delete globalThis.chrome})
  const tencent='https://cloud.tencent.com/developer/article/write-new?draftId=abc'
  const osc='https://my.oschina.net/u/123/blog/ai-write/draft/45'
  for(const [platform,expected,redirect] of [
    ['tencent',tencent,'https://developer.cloud.tencent.com/article/write-new?draftId=abc'],
    ['oschina',osc,'https://my.oschina.net/u/123/blog/write/draft/45']
  ]){
    const fill=()=>prepareExcerpt({id:5},expected,title,excerpt,false,platform)
    current=redirect+'9'
    await fill()
    current=platform==='tencent'?redirect+'&draftId=other':redirect.replace('/123/','/456/')
    await fill()
    current=redirect.replace('https://','https://somebody@')
    await fill()
    assert.equal(calls.length,0)
    current=redirect
    await fill()
    assert.deepEqual(calls.pop(),[current,title,excerpt,false])
  }
})

test('a review reaches an already open publish panel across worker restarts, only for its origin, platform and task',async t=>{
  const noop={addListener(){}},flags={},tabs=new Map(),pending=[]
  let receive,internal
  const opener={frameId:0,origin:'http://127.0.0.1:5176',tab:{windowId:7}}
  const send=(message,sender=opener)=>new Promise(resolve=>receive(message,sender,resolve))
  globalThis.chrome={
    windows:{onRemoved:noop},
    storage:{session:{get:async key=>key?{[key]:flags[key]}:{...flags},set:async row=>Object.assign(flags,row)}},
    runtime:{id:'linkgo',onConnectExternal:noop,onMessage:{addListener(fn){internal=fn}},onMessageExternal:{addListener(fn){receive=fn}}},
    tabs:{onRemoved:noop,onUpdated:noop,create:async({url})=>{
      const id=tabs.size+1
      const dom=new JSDOM('<input placeholder="文章标题">',{url,runScripts:'outside-only'})
      const w=dom.window
      t.after(()=>w.close())
      w.HTMLElement.prototype.getClientRects=()=>[{}]
      w.document.querySelector('input').value=title
      const tab={id,url,status:'complete'}
      w.chrome={runtime:{sendMessage:m=>new Promise(resolve=>internal(m,{id:'linkgo',frameId:0,tab},resolve))}}
      tabs.set(id,{tab,w})
      return tab
    },get:async id=>tabs.get(id).tab},
    scripting:{executeScript:async({target,func,args})=>{
      const {w}=tabs.get(target.tabId)
      pending.push(w.eval('('+func.toString()+')')(...args))
      return [{}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  await import('../../extension/worker.js?excerptOpen')
  const open={type:'openLinkedDraft',platform:'csdn',url:'https://editor.csdn.net/md/?articleId=12',taskId:'task-a',title,excerpt}
  await send(open)
  await send({...open,platform:'juejin',url:'https://juejin.cn/editor/drafts/34'})
  await send({...open,taskId:'task-b'})
  await send(open,{...opener,origin:'http://localhost:5176'})
  const review={type:'reviewExcerpt',taskId:'task-a',platform:'csdn'}
  assert.equal(receive(review,{...opener,frameId:2},()=>assert.fail('subframe')),undefined)
  assert.equal(receive(review,{...opener,origin:'https://example.org'},()=>assert.fail('wrong origin')),undefined)
  assert.ok((await send({...review,taskId:'../invalid'})).error)
  assert.deepEqual(await send(review),{ok:true})
  assert.deepEqual(Object.values(flags),[true])
  assert.ok(!JSON.stringify(flags).includes(excerpt))
  await import('../../extension/worker.js?excerptReawaken')
  const fields=[...tabs.values()].map(({w})=>{
    const field=w.document.createElement('textarea')
    field.name='summary'
    w.document.body.append(field)
    return field
  })
  await Promise.all(pending)
  assert.deepEqual(fields.map(f=>f.value),['',excerpt,excerpt,excerpt])
})

test('foreground write rechecks the original field after asynchronous approval and fails closed on disconnect',async t=>{
  const checks=[],assertions=[],pending=[]
  for(const action of ['edited','moved','closed','disconnected','replaced']){
    const dom=new JSDOM('<input placeholder="标题"><textarea name="summary"></textarea>',{url,runScripts:'outside-only'})
    const w=dom.window
    t.after(()=>w.close())
    w.HTMLElement.prototype.getClientRects=()=>[{}]
    w.document.querySelector('input').value=title
    const field=w.document.querySelector('textarea')
    w.chrome={runtime:{sendMessage:async()=>{
      checks.push(action)
      if(action==='edited')field.value='我的修改'
      if(action==='moved')w.history.pushState({},'','/draft/999')
      if(action==='closed')w.dispatchEvent(new w.Event('pagehide'))
      if(action==='disconnected')throw Error('disconnected')
      if(action==='replaced')field.replaceWith(field.cloneNode())
      return true
    }}}
    pending.push(w.eval('('+watchExcerpt.toString()+')')(url,title,excerpt,false,'test'))
    assertions.push(()=>{
      assert.equal(field.value,action==='edited'?'我的修改':'')
      if(action==='replaced')assert.equal(w.document.querySelector('textarea').value,'')
    })
  }
  await Promise.all(pending)
  assert.deepEqual(checks.sort(),['closed','disconnected','edited','moved','replaced'])
  for(const check of assertions)check()
})

test('Primebot tolerates summary wrapping, but still detects lost spaces and checks the full article',async t=>{
  const dom=new JSDOM('',{url:'https://dev.primebot.com/submit/article?source=learn',runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const w=dom.window
  const html='<h2>小节</h2><p>测试正文</p>'
  const data={contentId:'abc',title,publishStatus:'draft',body:html,summary:'图文 \n  记录'}
  w.__QIYUAN_USER__={userId:'test'}
  w.__QIYUAN_API__=async(path,options)=>{
    assert.equal(path,'/api/member/learn/contents/abc')
    assert.equal(options.method,undefined)
    return {code:200,data}
  }
  const editor=w.eval('('+primebotEditor.toString()+')')
  const verify=()=>editor('verify',{id:'abc',title,html,excerpt:'图文 记录'})
  assert.deepEqual({...await verify()},{verified:true})
  data.summary='图文记录'
  assert.deepEqual({...await verify()},{verified:true,excerptMismatch:true})
  delete data.summary
  assert.deepEqual({...await verify()},{verified:true,excerptMismatch:true})
  data.body='<h2>小节</h2>'
  assert.match((await verify()).error,/正文文字未完整保存/)
})

test('CSDN fits the native 256 UTF-16 unit field without splitting an emoji',()=>{
  const prefix='文'.repeat(254)
  assert.equal(articleExcerpt('csdn',prefix+'🌏').truncated,false)
  assert.equal(articleExcerpt('csdn',prefix+'🌏尾').value,prefix+'🌏')
  assert.equal(articleExcerpt('csdn',prefix+'字🌏').value,prefix+'字')
  assert.equal(articleExcerpt('csdn',prefix+'👩‍💻').value,prefix)
})

test('CSDN writes Description but reads description, preserving the draft on mismatch',async t=>{
  const payload={title,excerpt,markdown:'## 正文',html:'<h2>正文</h2>'}
  let saved,posted
  const client={request:async({method,body})=>{
    if(method==='POST'){
      posted=body
      saved={article_id:'123',title:body.title,markdowncontent:body.markdowncontent,description:body.Description??'自动提取的正文'}
      return {body:{code:200,data:{id:saved.article_id}}}
    }
    return {body:{code:200,data:saved}}
  }}
  const load=Object.assign(()=>({A:client}),{m:{58230:true}})
  globalThis.location=new URL('https://editor.csdn.net/md/')
  globalThis.window={webpackChunkcsdnEdit:{push:entry=>entry[2](load)}}
  t.after(()=>{delete globalThis.location;delete globalThis.window})
  const receipt=await csdnEditor('save',payload)
  assert.equal(receipt.id,'123')
  assert.equal(posted.Description,excerpt)
  assert.equal('description' in posted,false)
  assert.equal(posted.pubStatus,'draft')
  assert.equal(posted.content,payload.html)
  assert.equal(saved.markdowncontent,payload.markdown)
  assert.deepEqual(await csdnEditor('verify',{...payload,...receipt}),{verified:true})
  saved.description='  '+excerpt.replaceAll(' ','\n  ')+' '
  assert.deepEqual(await csdnEditor('verify',{...payload,...receipt}),{verified:true})
  saved.description=''
  assert.deepEqual(await csdnEditor('verify',{...payload,...receipt}),{verified:true,excerptMismatch:true})
  await csdnEditor('save',{...payload,excerpt:''})
  assert.equal('Description' in posted,false)
  assert.equal('description' in posted,false)
})
