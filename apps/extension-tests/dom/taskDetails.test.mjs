import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {existsSync,readFileSync} from 'node:fs'
import {createRequire,registerHooks} from 'node:module'
import {JSDOM} from 'jsdom'
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb'

// Render the real task and history views without service workers or accounts.
const studio=createRequire(new URL('../../studio/package.json',import.meta.url))
const {transformSync}=studio('rolldown/utils')
const hooks=registerHooks({
  resolve(name,ctx,next){
    if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name)){
      return next(name+(existsSync(new URL(name+'.tsx',ctx.parentURL))?'.tsx':'.ts'),ctx)
    }
    return next(name,ctx)
  },
  load(url,ctx,next){
    if(url.endsWith('.css'))return {shortCircuit:true,format:'module',source:''}
    if(!url.endsWith('.tsx'))return next(url,ctx)
    const {code:outputText}=transformSync(url,readFileSync(new URL(url),'utf8'),{lang:'tsx',jsx:{runtime:'automatic'}})
    return {shortCircuit:true,format:'module',source:outputText}
  }
})

// DOMPurify binds to its document on first import. Reset the mounted view
// and tab state between tests but keep that document until the suite ends.
const dom=new JSDOM('<div id="app"></div>',{url:'http://127.0.0.1:5176'})
after(()=>{hooks.deregister();dom.window.close()})

async function setup(t,id){
  dom.reconfigure({url:'http://127.0.0.1:5176'})
  dom.window.sessionStorage.clear()
  delete dom.window.chrome
  for(const key of ['window','document','location','sessionStorage','Node','NodeFilter','HTMLElement','Element','CustomEvent'])globalThis[key]=dom.window[key]
  globalThis.indexedDB=new IDBFactory()
  globalThis.IDBKeyRange=IDBKeyRange
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const root=createRoot(document.getElementById('app'))
  t.after(()=>root.unmount())
  const {Workflow}=await import('../../studio/src/Workflow.tsx')
  const {Library}=await import('../../studio/src/Library.tsx')
  const {History}=await import('../../studio/src/History.tsx')
  const {saveTask,preparingDelivery}=await import('../../studio/src/tasks.ts')
  const {reportProgress}=await import('../../studio/src/deliveryProgress.ts')
  const show=(page,props={})=>root.render(page==='history'||page==='cleanup'
    ?createElement(History,{cleanup:page==='cleanup'})
    :createElement(page==='library'?Library:Workflow,{drafts:[],view:{page,id},...props}))
  return {saveTask,preparingDelivery,reportProgress,show,root}
}

test('a saved browser error is translated without changing submission certainty',async t=>{
  const id='legacy-page-error'
  const {show,saveTask}=await setup(t,id)
  const pageError={state:'error',message:'Frame with ID 0 is showing error page'}
  await saveTask({id,created:1,article:{id:'a',title:'原任务',body:'正文',targets:['netease','sohu']},
    netease:pageError,sohu:{...pageError,notSubmitted:true}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/平台网页加载失败，请先核对草稿箱/))
  assert.match(document.body.textContent,/平台网页加载失败，尚未提交/)
  assert.doesNotMatch(document.body.textContent,/Frame with ID/)
})

test('Obsidian task shows the vault and a direct note link without contacting an extension',async t=>{
  const id='local-note'
  const {show,saveTask}=await setup(t,id)
  const article={id:'n',title:'样稿',body:'<p>正文</p>',targets:['obsidian'],cover:'cover.png',
    destinations:{obsidian:{account:'current',id:'私人笔记',label:'私人笔记 / LinkGo'}}}
  const {obsidianLink}=await import('../../studio/src/obsidianLink.ts')
  const url=obsidianLink('私人笔记','LinkGo/样稿 (2).md')
  await saveTask({id,created:1,article,obsidian:{state:'created',url,coverPlacement:'native'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-actions a')?.getAttribute('href'),url))
  assert.equal(document.querySelector('.delivery-actions a').textContent,'打开笔记')
  assert.match(document.body.textContent,/私人笔记 \/ LinkGo/)
  assert.match(document.body.textContent,/封面路径已写入笔记属性/)
  assert.doesNotMatch(document.body.textContent,/登录|连接扩展|核对并打开/)
})

test('navigation protects targets and parses headings outside code',async t=>{
  await setup(t,'index')
  const {navigationIndex,findPositions}=await import('../../studio/src/editorSearch.ts')
  const source='## **示例** [A](https://demo.test)\n\n~~~md\n# demo\n~~~\n\n章节\n===\n\nDEMO demo ![图](https://demo.test/image.png) [链接][demo]\n\n[demo]: https://demo.test\n\n<https://demo.test>'
  const index=navigationIndex(studio('@codemirror/state').Text.of(source.split('\n')))
  assert.deepEqual(index.sections.map(s=>[s.level,s.title]),[[2,'示例 A'],[1,'章节']])
  assert.deepEqual(findPositions(index,'demo',false),[source.indexOf('# demo')+2,source.indexOf('DEMO'),source.indexOf('demo !')])
  assert.equal(findPositions(index,'demo',true).length,2)
  assert.equal(findPositions(index,'demo.test',false).length,0)
  assert.equal(findPositions(index,'**',true).length,2)
  const refs='[demo] ![demo][] [demo][demo] [demo](https://demo.test) [demo-note]\n\n[demo]: /demo'
  const links=navigationIndex(studio('@codemirror/state').Text.of(refs.split('\n')))
  assert.deepEqual(findPositions(links,'demo',true),['[demo][demo]','[demo](','[demo-note]'].map(label=>refs.indexOf(label)+1))
})

test('editor search replaces a single match or all and outline jumps to source',async t=>{
  const {root}=await setup(t,'navigation')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame})
  const source='## 晨间路线\n\nFoo foo [foo](https://foo.test)\n\n### 速度校对\n\n~~~~\n# 示例\n~~~~'
  let draft={id:'nav',title:'样稿',markdown:source,body:'<h2>晨间路线</h2><h3>速度校对</h3>',targets:[]}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,update:change=>{draft={...draft,...change};edit()},onBusy(){},notify(){},coverBusy:false}))
  const find=label=>document.querySelector('[aria-label="'+label+'"]')
  function input(label,value){
    const field=find(label)
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(field,value)
    field.dispatchEvent(new w.Event('input',{bubbles:true}))
  }
  const replace=label=>[...document.querySelectorAll('.md-replace button')].find(node=>node.textContent===label).click()
  const count=expected=>t.waitFor(()=>assert.equal(document.querySelector('.md-find [role=status]')?.textContent,expected))
  edit()
  await t.waitFor(()=>assert.ok(find('查找与替换')))
  find('查找与替换').click()
  await t.waitFor(()=>assert.ok(find('查找内容')))
  input('查找内容','foo')
  await count('1 / 3')
  assert.equal(document.querySelector('.md-find-current')?.textContent,'Foo')
  find('区分大小写').click()
  await count('1 / 2')
  find('下一个匹配').click()
  await count('2 / 2')
  find('展开替换').click()
  await t.waitFor(()=>assert.ok(find('替换为')))
  input('替换为','记录')
  await t.waitFor(()=>assert.equal(find('替换为').value,'记录'))
  replace('替换')
  await t.waitFor(()=>assert.equal(draft.markdown,source.replace('[foo]','[记录]')))
  find('区分大小写').click()
  await count('2 / 2')
  replace('全部替换')
  await t.waitFor(()=>assert.match(draft.markdown,/记录 记录 \[记录\]\(https:\/\/foo.test\)/))
  await count('无匹配')
  find('撤销').click()
  await t.waitFor(()=>assert.equal(draft.markdown,source.replace('[foo]','[记录]')))
  find('关闭查找').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('.md-find-result')))
  find('文章大纲').click()
  const rows=()=>[...document.querySelectorAll('.md-outline-items button')]
  await t.waitFor(()=>assert.deepEqual(rows().map(b=>b.textContent),['晨间路线','速度校对']))
  let scroll
  document.querySelector('.cm-scroller').scrollTo=options=>{scroll=options}
  rows()[1].click()
  await t.waitFor(()=>assert.equal(rows()[1].getAttribute('aria-current'),'location'))
  assert.equal(scroll.behavior,'smooth')
})

test('preview outline follows rendered HTML headings and filters long lists',async t=>{
  const {root}=await setup(t,'html-nav')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame})
  const body=Array.from({length:9},(_,i)=>'<h2>章节 '+(i+1)+'</h2>').join('\n')
  const draft={id:'html-nav',title:'样稿',markdown:body,body,targets:[]}
  const find=label=>document.querySelector('[aria-label="'+label+'"]')
  root.render(createElement(MarkdownEditor,{draft,update(){},onBusy(){},notify(){},coverBusy:false}))
  await t.waitFor(()=>assert.ok(find('预览')))
  find('预览').click()
  await t.waitFor(()=>assert.ok(find('文章预览')))
  find('文章大纲').click()
  const rows=()=>[...document.querySelectorAll('.md-outline-items button')]
  await t.waitFor(()=>assert.equal(rows().length,9))
  const field=find('筛选标题')
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(field,'9')
  field.dispatchEvent(new w.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.deepEqual(rows().map(b=>b.textContent),['章节 9']))
  const preview=find('文章预览')
  let scroll
  preview.scrollTo=options=>{scroll=options}
  preview.lastElementChild.getBoundingClientRect=()=>({top:720})
  rows()[0].click()
  assert.deepEqual(scroll,{behavior:'smooth',top:712})
})

test('resource check is opt-in, deduplicates images and preserves line numbers after filtering',async t=>{
  const {root}=await setup(t,'pictures')
  const {Resources}=await import('../../studio/src/Resources.tsx')
  const {createElement}=studio('react')
  const previous=globalThis.Image,seen=[]
  globalThis.Image=class{
    set src(url){seen.push(url);this.naturalWidth=url.includes('bad')?0:16;queueMicrotask(()=>this.onload?.())}
    removeAttribute(){}
  }
  dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{globalThis.Image=previous;delete dom.window.HTMLDialogElement.prototype.showModal})
  const source='![好](https://sample.test/ok.png)\n![失](https://sample.test/bad.png)\n![失2](https://sample.test/bad.png)\n〔图片未导入：x〕\n![内嵌](linkgo-image/abc)'
  const images=new Map([['linkgo-image/abc','data:image/png;base64,AAAA']])
  let located,replaced
  root.render(createElement(Resources,{source,images,locate:item=>{located=item},replace:item=>{replaced=item}}))
  const button=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  const status=()=>document.querySelector('.resource-check [role=status]')?.textContent
  await t.waitFor(()=>assert.equal(status(),'1 处需处理'))
  assert.deepEqual(seen,[])
  button('检查正文图片').click()
  await t.waitFor(()=>assert.equal(status(),'3 处需处理'))
  assert.deepEqual(seen.sort(),[...images.values(),'https://sample.test/bad.png','https://sample.test/ok.png'])
  button('只看需处理').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.resource-row').length,3))
  button('定位').click()
  assert.equal(located.line,2)
  button('补选原图').click()
  assert.equal(replaced.line,4)
  button('显示全部文件').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.resource-row').length,5))
})

test('editor opens the original formula, previews TeX, commits once and can undo',async t=>{
  const {root}=await setup(t,'formula')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame;delete w.HTMLDialogElement.prototype.showModal})
  let draft={id:'math',title:'标题',markdown:'$x$ 是变量',body:'<p>$x$ 是变量</p>',targets:[]}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,update:change=>{draft={...draft,...change};edit()},onBusy(){},notify(){},coverBusy:false}))
  const find=label=>document.querySelector('[aria-label="'+label+'"]')
  const action=label=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===label)
  edit()
  await t.waitFor(()=>assert.ok(find('数学公式')))
  find('数学公式').click()
  await t.waitFor(()=>assert.equal(find('公式源码')?.value,'x'))
  find('公式源码').select()
  action('分数').click()
  await t.waitFor(()=>assert.equal(find('公式源码').value,'\\frac{x}{b}'))
  await t.waitFor(()=>assert.ok(document.querySelector('.formula-result img.math-inline')))
  action('应用修改').click()
  await t.waitFor(()=>assert.equal(draft.markdown,'$\\frac{x}{b}$ 是变量'))
  find('撤销').click()
  await t.waitFor(()=>assert.equal(draft.markdown,'$x$ 是变量'))
  find('数学公式').click()
  await t.waitFor(()=>assert.ok(action('取消')))
  action('独立公式').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.formula-result img.math-display')))
  action('取消').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  assert.equal(draft.markdown,'$x$ 是变量')
})

test('Markdown block tools preserve escaped cells, alignment, adjacent text and literal examples',async t=>{
  await setup(t,'blocks')
  const {openBlock,blockChange,blockMarkdown,pasteGrid}=await import('../../studio/src/editorBlocks.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const at=(text,pos,kind)=>openBlock(kind,text,{from:pos,to:pos})
  const source='上文\n\n项目 | 数值\n:--- | ---:\nA\\|B | **12**\n\n下文'
  const grid=at(source,source.indexOf('12'),'table')
  assert.equal(grid.editing,true)
  assert.deepEqual(grid.grid,{cells:[['项目','数值'],['A|B','**12**']],align:['left','right']})
  grid.grid=pasteGrid(grid.grid,1,1,'10\t$y$\r\n20\t30\r\n')
  assert.deepEqual(grid.grid.cells,[['项目','数值',''],['A|B','10','$y$'],['','20','30']])
  const {changes}=blockChange(source,grid)
  const text=source.slice(0,changes.from)+changes.insert+source.slice(changes.to)
  assert.deepEqual(at(text,text.indexOf('30'),'table').grid,grid.grid)
  const html=renderMarkdown(text,new Map())
  assert.match(html,/<td align="left">A\|B<\/td>/)
  assert.match(html,/<th align="right">数值<\/th>/)
  assert.match(html,/article-formula/)
  assert.match(html,/<p>下文<\/p>/)
  const example='~~~python\nprint("$x$")\n~~~\n\n\\[y^2\\]'
  assert.throws(()=>at(example,example.indexOf('x'),'formula'),/代码/)
  const code=at(example,example.indexOf('print'),'code')
  assert.equal(code.language,'python')
  assert.equal(code.value,'print("$x$")')
  assert.match(blockMarkdown({...code,value:'~~~\nhi'}),/^~~~~python\n/)
  assert.equal(at(example,example.indexOf('y^2'),'formula').value,'y^2')
  const inline=blockChange('得2',{kind:'formula',editing:false,value:'x',from:1,to:1,display:false})
  assert.equal(inline.changes.insert,'\\(x\\)')
})

test('grid dialog pastes spreadsheets and applies alignment, sizing and undo without changing surrounding text',async t=>{
  const {root}=await setup(t,'table-tool')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock,blockChange}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const original='甲乙'
  const initial=openBlock('table',original,{from:1,to:1})
  let saved
  root.render(createElement(BlockDialog,{initial,close(){},save:b=>{saved=blockChange(original,b)}}))
  const byLabel=name=>document.querySelector('[aria-label="'+name+'"]')
  const action=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  await t.waitFor(()=>assert.ok(document.querySelector('[data-cell="0-0"]')))
  const event=new w.Event('paste',{bubbles:true,cancelable:true})
  event.clipboardData={getData:()=> '项目\t人数\r\n测试\t10\r\n'}
  document.querySelector('[data-cell="0-0"]').dispatchEvent(event)
  await t.waitFor(()=>assert.equal(document.querySelectorAll('[data-cell]').length,4))
  document.querySelector('[data-cell="1-1"]').focus()
  await t.waitFor(()=>assert.equal(byLabel('删除当前行').disabled,false))
  byLabel('右对齐').click()
  await t.waitFor(()=>assert.equal(byLabel('右对齐').getAttribute('aria-pressed'),'true'))
  byLabel('在右侧插入列').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('[data-cell]').length,6))
  byLabel('撤销表格操作').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('[data-cell]').length,4))
  action('预览').click()
  await t.waitFor(()=>assert.equal(document.querySelector('.block-preview td[align=right]')?.textContent,'10'))
  action('插入').click()
  assert.deepEqual(saved.changes,{from:1,to:1,insert:'\n\n| 项目 | 人数 |\n| --- | ---: |\n| 测试 | 10 |\n\n'})
})

test('code dialog applies syntax and preserves indentation',async t=>{
  const {root}=await setup(t,'code-tool')
  const {createElement}=studio('react')
  const {BlockDialog}=await import('../../studio/src/BlockDialog.tsx')
  const {openBlock,blockMarkdown}=await import('../../studio/src/editorBlocks.ts')
  const w=dom.window
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  t.after(()=>{delete w.HTMLDialogElement.prototype.showModal})
  const code='def f():\n    return 42'
  const initial=openBlock('code',code,{from:0,to:code.length})
  let saved
  root.render(createElement(BlockDialog,{initial,close(){},save:b=>{saved=blockMarkdown(b)}}))
  await t.waitFor(()=>assert.ok(document.querySelector('[aria-label="代码语言"]')))
  document.querySelector('[aria-label="代码语言"]').click()
  await t.waitFor(()=>assert.ok(document.querySelector('[role=option]')))
  ;[...document.querySelectorAll('[role=option]')].find(b=>b.textContent==='Python').click()
  await t.waitFor(()=>assert.equal(document.querySelector('code.language-python .hljs-keyword')?.textContent,'def'))
  document.querySelector('dialog .action-btn').click()
  assert.equal(saved,'~~~python\n'+code+'\n~~~')
})

test('the workbench excerpt edits metadata without changing Markdown and stays in sync with the preview',async t=>{
  const {root}=await setup(t,'intro')
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const {ArticleOptions}=await import('../../studio/src/ArticleOptions.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  t.after(()=>{delete globalThis.MutationObserver;delete w.requestAnimationFrame;delete w.cancelAnimationFrame})
  let draft={id:'one',title:'标题',markdown:'测试内容',body:'<p>测试内容</p>',targets:['wechat']}
  const update=change=>{draft={...draft,...change};edit()}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,update,onBusy:()=>{},notify:()=>{},coverBusy:false}))
  edit()
  await t.waitFor(()=>assert.ok(document.querySelector('#article-excerpt')))
  const input=document.querySelector('#article-excerpt')
  assert.equal(input.labels[0].textContent,'文章简介')
  const counter=()=>document.querySelector('.md-excerpt span').textContent
  assert.equal(counter(),'正文 4 字')
  const view=studio('@codemirror/view').EditorView.findFromDOM(document.querySelector('.cm-editor'))
  const replaceBody=insert=>view.dispatch({changes:{from:0,to:view.state.doc.length,insert}})
  replaceBody('**中文** 🌿 [AB](https://example.org)\n\n![配图](https://example.org/a.jpg)')
  await t.waitFor(()=>assert.equal(counter(),'正文 5 字'))
  replaceBody('')
  await t.waitFor(()=>assert.equal(counter(),'正文 0 字'))
  replaceBody('测试内容')
  await t.waitFor(()=>assert.equal(counter(),'正文 4 字'))
  document.querySelector('button[aria-label="媒体与附件"]').click()
  const exportActions=()=>Array.from(document.querySelectorAll('.group-palette button'),b=>b.textContent).filter(s=>s.includes('导出'))
  await t.waitFor(()=>assert.deepEqual(exportActions(),['导出 Markdown']))
  const setter=Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,'value').set
  setter.call(input,'样本🌿')
  input.dispatchEvent(new w.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(counter(),'正文 4 字 · 简介 3 字'))
  assert.deepEqual(exportActions(),['导出 Markdown','连同简介导出'])
  assert.equal(draft.excerpt,'样本🌿')
  assert.equal(draft.markdown,'测试内容')
  assert.equal(draft.body.trim(),'<p>测试内容</p>')
  root.render(createElement(ArticleOptions,{article:draft,images:[],previewVersion:1,update,onBusy:()=>{}}))
  await t.waitFor(()=>assert.equal(document.querySelector('.article-options textarea')?.value,'样本🌿'))
  const preview=document.querySelector('.article-options textarea')
  setter.call(preview,'改后简介')
  preview.dispatchEvent(new w.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(document.querySelector('#article-excerpt')?.value,'改后简介'))
})

test('the inline introduction hint follows selected destinations and does not trim the original',async t=>{
  const {root}=await setup(t,'limits')
  const {createElement}=studio('react')
  const {ExcerptField}=await import('../../studio/src/ExcerptField.tsx')
  const excerpt='测'.repeat(201)
  const show=targets=>root.render(createElement(ExcerptField,{article:{targets,excerpt},editorBody:'',update:()=>assert.fail('should not edit the article')}))
  show(['huawei','douyin','juejin','x'])
  await t.waitFor(()=>assert.ok(document.querySelector('#excerpt-note')))
  assert.equal(document.querySelector('#excerpt-note').textContent,'华为云开发者社区将保留前 200 字 · 抖音将保留前 30 字 · 掘金将保留前 100 字')
  assert.equal(document.querySelector('#article-excerpt').value,excerpt)
  show(['csdn','baijiahao'])
  await t.waitFor(()=>assert.ok(!document.querySelector('#excerpt-note')))
  assert.equal(document.querySelector('#article-excerpt').value,excerpt)
})

test('legacy tab and layout errors distinguish a safe retry from readback only',async t=>{
  const id='old-receipts'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['tencent','infoq']}
  await saveTask({id,created:1,article,
    tencent:{state:'error',message:'Tabs cannot be edited right now (user may be dragging a tab).'},
    infoq:{state:'error',message:'平台已接收部分内容，标题和图片同时缺失（标题 0/14，图片 0/21），请检查原稿排版，请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  const [cloud,infoq]=document.querySelectorAll('.delivery-row')
  assert.match(cloud.textContent,/标签页/)
  assert.doesNotMatch(cloud.textContent,/Tabs cannot/)
  assert.equal(cloud.querySelector('button').textContent,'重试此平台')
  assert.match(infoq.textContent,/读到标题 0\/14，图片 0\/21/)
  assert.deepEqual([...infoq.querySelectorAll('button')].map(b=>b.textContent),['核对分发结果'])
})

test('confirmed content conflicts only offer a readback instead of repeating an unsafe write',async t=>{
  const id='conflicting-content'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['infoq','douyin','x']}
  await saveTask({id,created:1,article,
    infoq:{state:'error',message:'重开草稿后标题和图片同时缺失（标题 1/18，图片 0/13），请检查原稿排版，请核对草稿箱'},
    douyin:{state:'error',message:'抖音 未确认保存，请核对草稿箱。原稿内容或图片位置有变化，已停止填写'},
    x:{state:'error',message:'X 标题层级、换行、缩进或链接不符，请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,3))
  for(const row of document.querySelectorAll('.delivery-row')){
    assert.deepEqual([...row.querySelectorAll('button')].map(b=>b.textContent),['核对分发结果'])
  }
})

test('InfoQ partial image uploads never offer the all-missing repair',async t=>{
  const id='infoq-some-images'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['infoq']}
  await saveTask({id,created:1,article,infoq:{state:'error',message:'重开草稿后图片数量不符（2/13），请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/核对分发结果/))
  assert.doesNotMatch(document.body.textContent,/补齐原稿配图/)
})

test('Notion task details open only the page identified by the successful receipt on explicit click',async t=>{
  const id='notion-saved'
  const {show,saveTask}=await setup(t,id)
  const article={id:'n',title:'样稿',body:'<p>正文</p>',targets:['notion'],excerpt:'本地简介',
    destinations:{notion:{account:'current',id:'private',label:'个人 / 私人页面'}}}
  const url='https://www.notion.so/'+'a'.repeat(32)
  const actions=[]
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({platforms:['notion'],deliveryJobs:true,quietDelivery:true})
    actions.push(msg)
    reply({opened:true})
  }}}
  await saveTask({id,created:1,article,notion:{state:'created',url}})
  show('task')
  const action=()=>[...document.querySelectorAll('.delivery-actions button')].find(el=>el.textContent==='打开文档')
  await t.waitFor(()=>assert.ok(action()))
  assert.match(document.body.textContent,/个人 \/ 私人页面/)
  assert.deepEqual(actions,[])
  action().click()
  await t.waitFor(()=>assert.deepEqual(actions,[{type:'openLinkedDraft',platform:'notion',url}]))
})

test('a Yuque-only task resumes an interrupted upload only on explicit click with the stored ID constraint',async t=>{
  const id='yuque-interrupted'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'样稿',body:'<p>正文</p>',targets:['yuque'],destinations:{yuque:{id:'11',account:'account',label:'个人'}}}
  const writes=[]
  window.chrome={runtime:{sendMessage(_,m,reply){
    if(m.type==='capabilities')return reply({platforms:['yuque'],yuqueResume:true,deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url:'https://www.yuque.com/go/doc/123/edit',cataloged:true}})
    if(m.type==='deliveryStart')writes.push(m)
    reply({accepted:true})
  }}}
  t.after(()=>{delete window.chrome})
  await saveTask({id,created:1,article,yuque:{state:'error',reason:'draftId',canResumeYuque:true,message:'语雀未确认保存，请核对知识库'}})
  show('task')
  const action=text=>[...document.querySelectorAll('.delivery-actions button')].find(b=>b.textContent===text)
  await t.waitFor(()=>assert.ok(action('续传到原文档')))
  assert.ok(action('核对原稿'))
  assert.equal(writes.length,0)
  action('续传到原文档').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/打开文档/))
  assert.equal(writes.length,1)
  assert.equal(writes[0].repair,true)
  assert.equal(writes[0].verifyOnly,false)
  assert.equal(writes[0].requireDraftId,true)
  assert.equal(writes[0].receiptId,undefined)
  assert.equal(writes[0].destination.id,'11')
})

test('task diagnostics copy only the preview, omit raw data and fall back to manual selection',async t=>{
  const id='private-task'
  const {show,saveTask}=await setup(t,id)
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    reply({platforms:['notion','tencent','csdn'],deliveryJobs:true,quietDelivery:true,version:'1.0'})
  }}}
  const article={id:'a',title:'私密标题',body:'<p>私密原文</p>',targets:['notion','tencent','csdn'],
    destinations:{notion:{account:'user-secret',id:'remote-id',label:'私人目录'}}}
  await saveTask({id,created:1,article,
    notion:{state:'error',reason:'draftId',message:'Notion 未确认保存，请核对页面。第 4 个内容块文字不符 https://private.invalid/path?token=hidden'},
    tencent:{state:'error',message:'腾讯云第 4/11 张图片上传失败：HTTP 504 user-secret',stalled:{percent:38,label:'hidden-storage-path'}},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=12345678'}})
  show('task')
  const panel=()=>document.querySelector('.delivery-diagnostics')
  await t.waitFor(()=>assert.match(panel()?.textContent||'',/扩展 1\.0/))
  assert.equal(panel().open,false)
  panel().querySelector('summary').click()
  const preview=panel().querySelector('pre').textContent
  assert.match(preview,/Notion · 内容校验 · 已记录草稿编号 · 待核对/)
  assert.match(preview,/HTTP 504 · 图片 4\/11 · 中断于 38%/)
  assert.doesNotMatch(preview,/hidden|secret|private|私密|私人|https|12345678|CSDN|remote-id/)
  const copies=[]
  const original=Object.getOwnPropertyDescriptor(globalThis.navigator,'clipboard')
  Object.defineProperty(globalThis.navigator,'clipboard',{configurable:true,value:{writeText:async value=>{
    if(copies.length)throw Error('blocked')
    copies.push(value)
  }}})
  t.after(()=>{if(original)Object.defineProperty(globalThis.navigator,'clipboard',original);else delete globalThis.navigator.clipboard})
  panel().querySelector('button').click()
  await t.waitFor(()=>assert.match(panel().textContent,/已复制/))
  assert.deepEqual(copies,[preview])
  panel().querySelector('button').click()
  await t.waitFor(()=>assert.match(panel().textContent,/手动选中/))
  assert.ok(calls.every(type=>type==='capabilities'))
})

test('a failed writer identifies an old installed extension without blocking readback or replaying a submission',async t=>{
  const id='old-writer'
  const {show,saveTask}=await setup(t,id)
  const {version:current,version_name:display}=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url),'utf8'))
  let version='0.6.9'
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    reply({platforms:['infoq'],deliveryJobs:true,quietDelivery:true,version})
  }}}
  await saveTask({id,created:1,article:{id:'a',title:'验收',body:'<p>文字</p>',targets:['infoq']},
    infoq:{state:'error',message:'InfoQ 未确认保存，请核对草稿箱'}})
  show('task')
  const hint=()=>document.querySelector('.extension-help')
  await t.waitFor(()=>assert.ok(hint()?.textContent.includes('0.6.9')))
  assert.ok(hint().textContent.includes(display??current))
  assert.equal(hint().querySelector('a').getAttribute('href'),'/downloads/linkgo-extension.zip')
  assert.ok([...document.querySelectorAll('button')].some(el=>el.textContent==='核对分发结果'&&!el.disabled))
  for(const next of [current,'0.6.9','99.0','0.6.9','unknown']){
    const count=calls.length
    version=next
    window.dispatchEvent(new window.Event('focus'))
    await t.waitFor(()=>{assert.ok(calls.length>count);assert.equal(!!hint(),version==='0.6.9')})
  }
  assert.ok(calls.every(type=>type==='capabilities'))
})

test('returning from extension reload ignores late replies and keeps the new probe shared',async t=>{
  const id='extension-reload'
  const {show,saveTask}=await setup(t,id)
  const {checkExtension}=await import('../../studio/src/sendDraft.ts')
  const requests=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.type,'capabilities')
    requests.push(reply)
  }}}
  await saveTask({id,created:1,article:{id:'a',title:'验收',body:'<p>文字</p>',targets:['infoq']},
    infoq:{state:'error',message:'InfoQ 未确认保存，请核对草稿箱'}})
  show('task')
  await t.waitFor(()=>assert.equal(requests.length,1))
  const pending=checkExtension()
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.equal(requests.length,2))
  const next=checkExtension()
  assert.notEqual(pending,next)
  const status=version=>({platforms:['infoq'],quietDelivery:true,version})
  requests[0](status('0.6.9'))
  await pending
  assert.equal(checkExtension(),next)
  requests[1](status('0.6.33'))
  await t.waitFor(()=>assert.ok(document.querySelector('.extension-help')?.textContent.includes('0.6.33')))
  assert.equal(requests.length,2)
})

test('missing excerpt support is an update issue only for affected destinations and clears after reload',async t=>{
  const id='intro-capability'
  const {show,saveTask}=await setup(t,id)
  const targets=['csdn','juejin','aliyun']
  let supported=false
  window.chrome={runtime:{sendMessage(_,m,reply){
    assert.equal(m.type,'capabilities')
    reply({platforms:targets,articleExcerpt:supported,quietDelivery:true,version:supported?'99.0':'0.6.33'})
  }}}
  const error={state:'error',reason:'extension',notSubmitted:true,message:'未连接扩展'}
  await saveTask({id,created:1,article:{id:'a',title:'样稿',excerpt:'介绍',body:'<p>正文</p>',targets},
    csdn:error,juejin:error,aliyun:error})
  show('task')
  const states=()=>[...document.querySelectorAll('.delivery-status')].map(el=>el.textContent)
  await t.waitFor(()=>assert.deepEqual(states(),['需更新扩展','需更新扩展','待继续分发']))
  assert.match(document.querySelector('.extension-help').textContent,/更新扩展后继续同步文章简介/)
  assert.match(document.querySelector('.extension-help').textContent,/当前扩展 0\.6\.33/)
  assert.equal(document.querySelectorAll('.extension-help a').length,1)
  const buttons=()=>[...document.querySelectorAll('.delivery-actions button')].filter(el=>el.textContent==='重试此平台')
  assert.deepEqual(buttons().map(el=>el.disabled),[true,true,false])
  assert.doesNotMatch(document.body.textContent,/继续分发到剩余/)
  supported=true
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.deepEqual(states(),targets.map(()=>'待继续分发')))
  assert.equal(document.querySelector('.extension-help'),null)
  assert.match(document.body.textContent,/继续分发到剩余 3 个平台/)
})

test('task snapshot groups equivalent handoffs and copies the exact grapheme-safe introduction',async t=>{
  const id='snapshot-excerpts'
  const {show,saveTask}=await setup(t,id)
  const excerpt='图'.repeat(99)+'🌱完整简介'
  const article={id:'a',title:'样稿',excerpt,body:'<p>正文</p>',targets:['csdn','juejin','baijiahao','huawei','tencent'],variants:{csdn:{excerpt:''}}}
  const results=Object.fromEntries(article.targets.map(key=>[key,{state:'cancelled'}]))
  await saveTask({id,created:1,article,...results})
  const copied=[]
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>copied.push(value)}})
  t.after(()=>{delete navigator.clipboard})
  show('task')
  await t.waitFor(()=>assert.ok(document.querySelector('details.article-options')))
  document.querySelector('details.article-options').open=true
  await t.waitFor(()=>assert.ok(document.querySelector('.snapshot-intros')))
  const panel=document.querySelector('.snapshot-intros')
  panel.open=true
  assert.match(panel.textContent,/CSDN · 本次不发送简介/)
  assert.match(panel.textContent,/百家号 · 不单独发送简介/)
  assert.match(panel.textContent,/掘金（已截短）/)
  assert.deepEqual(Array.from(panel.querySelectorAll('.excerpt-value'),p=>p.textContent),['图'.repeat(99),excerpt])
  panel.querySelector('button').click()
  await t.waitFor(()=>assert.deepEqual(copied,['图'.repeat(99)]))
})

test('excerpt discrepancies appear in attention filters and can be acknowledged without resubmitting',async t=>{
  const id='intro-mismatch'
  const {show,saveTask}=await setup(t,id)
  const {readTasks,readHistoryPage}=await import('../../studio/src/tasks.ts')
  const url='https://editor.csdn.net/md/?articleId=12345'
  const csdn={state:'created',url,excerptMismatch:true,coverPlacement:'firstImage'}
  const article={id:'a',title:'样稿',excerpt:' 原始简介\n'+'图'.repeat(260),body:'<p>正文</p>',targets:['csdn','juejin']}
  await saveTask({id,created:1,article,csdn,juejin:{state:'created',url:'https://juejin.cn/editor/drafts/123'}})
  show('history')
  await t.waitFor(()=>assert.match(document.querySelector('.history-row')?.textContent||'',/简介待核对/))
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'简介待核对'))
  assert.equal((await readHistoryPage(1,{status:'created'})).total,0)
  assert.equal((await readHistoryPage(1,{status:'attention'})).total,1)
  document.querySelector('.task-toggle').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,1))
  assert.match(document.querySelector('.delivery-actions').textContent,/打开草稿编辑页/)
  const copy=[...document.querySelectorAll('button')].find(el=>el.textContent==='复制本次简介')
  const expected='原始简介 '+'图'.repeat(251)
  const copied=[]
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('denied')}}})
  t.after(()=>{delete navigator.clipboard})
  copy.click()
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-error p')?.textContent,expected))
  navigator.clipboard.writeText=async value=>copied.push(value)
  copy.click()
  await t.waitFor(()=>assert.match(document.querySelector('.delivery-error').textContent,/已复制/))
  assert.deepEqual(copied,[expected])
  assert.equal(document.querySelector('.delivery-error p'),null)
  assert.equal((await readHistoryPage(1,{status:'attention'})).total,1)
  const reviewed=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='reviewExcerpt')reviewed.push(message)
    reply({ok:true})
  }}}
  const acknowledge=[...document.querySelectorAll('button')].find(el=>el.textContent==='已核对简介')
  acknowledge.click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  assert.equal((await readHistoryPage(1,{status:'created'})).total,1)
  const [saved]=await readTasks(id)
  assert.deepEqual(saved.csdn,{state:'created',url,coverPlacement:'firstImage',excerptMismatch:false})
  assert.deepEqual(reviewed,[{type:'reviewExcerpt',taskId:id,platform:'csdn'}])
  const sent=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='capabilities')return reply({platforms:['csdn'],quietDelivery:true,articleExcerpt:true})
    sent.push(message)
    reply({opened:true})
  }}}
  document.querySelector('.delivery-actions .action-btn').click()
  await t.waitFor(()=>assert.equal(sent.length,1))
  assert.deepEqual(sent[0],{type:'openLinkedDraft',platform:'csdn',url})
  assert.equal(saved.article.excerpt,article.excerpt)
})

test('offline excerpt acknowledgement remains local and warns about previously opened editors',async t=>{
  const id='offline-excerpt'
  const {show,saveTask}=await setup(t,id)
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const article={id:'a',title:'标题',body:'正文',excerpt:'已核对',targets:['juejin']}
  const juejin={state:'created',url:'https://juejin.cn/editor/drafts/123',excerptMismatch:true}
  await saveTask({id,created:1,article,juejin})
  show('task')
  const acknowledge=()=>Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='已核对简介')
  await t.waitFor(()=>assert.ok(acknowledge()))
  acknowledge().click()
  await t.waitFor(()=>assert.match(document.querySelector('.delivery-row').textContent,/未能通知扩展/))
  assert.equal(acknowledge(),undefined)
  assert.deepEqual((await readTasks(id))[0].juejin,{...juejin,excerptMismatch:false})
})

test('single-target X failures also probe the extension for blank article support',async t=>{
  const id='x-blank'
  const {show,saveTask}=await setup(t,id)
  window.chrome={runtime:{sendMessage(_,m,reply){
    if(m.type==='capabilities')return reply({platforms:['x'],xBlankDraft:true,deliveryJobs:true,quietDelivery:true})
    assert.fail(m.type)
  }}}
  t.after(()=>{delete window.chrome})
  await saveTask({id,created:1,article:{id:'a',title:'样稿',body:'<p>正文</p>',targets:['x']},x:{state:'error',message:'X 未进入长文编辑器'}})
  show('task')
  await t.waitFor(()=>assert.match(document.body.textContent,/指定空白稿/))
})

test('InfoQ all-missing picture repair is separate from read-only checks',async t=>{
  const id='infoq-no-images'
  const {show,saveTask}=await setup(t,id)
  const article={id:'a',title:'模拟',body:'<p>正文</p>',targets:['infoq']}
  const calls=[]
  window.chrome={runtime:{sendMessage(_,m,reply){
    calls.push(m)
    if(m.type==='capabilities')return reply({platforms:['infoq'],infoqImageRepair:true,socialRepair:true,deliveryJobs:true,quietDelivery:true})
    if(m.type==='deliveryStatus')return reply({result:{url:'https://xie.infoq.cn/draft/123'}})
    reply({accepted:true})
  }}}
  t.after(()=>{delete window.chrome})
  await saveTask({id,created:1,article,infoq:{state:'error',message:'重开草稿后图片数量不符（0/13），请核对草稿箱'}})
  show('task')
  const button=text=>[...document.querySelectorAll('.delivery-actions button')].find(b=>b.textContent===text)
  await t.waitFor(()=>assert.ok(button('补齐原稿配图')))
  assert.ok(button('核对分发结果'))
  assert.equal(button('已确认无草稿，再试一次'),undefined)
  assert.equal(calls.filter(m=>m.type==='deliveryStart').length,0)
  button('补齐原稿配图').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/打开草稿编辑页/))
  const writes=calls.filter(m=>m.type==='deliveryStart')
  assert.equal(writes.length,1)
  assert.equal(writes[0].imagesOnly,true)
  assert.equal(writes[0].repair,true)
  assert.equal(writes[0].verifyOnly,false)
})

test('an unconfirmed Baijiahao hint offers a canonical read-only editor link and no retry',async t=>{
  const id='candidate-link'
  const {show,saveTask}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'示例',body:'正文',targets:['baijiahao']},
    baijiahao:{state:'error',candidateId:'9876543210987654321',message:'百家号未确认保存。指定草稿未通过核对。尚未找到这篇草稿的标题栏'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'保存待确认'))
  const link=document.querySelector('.delivery-actions a')
  assert.equal(link.textContent,'打开并核对')
  assert.equal(link.href,'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=9876543210987654321')
  assert.equal(link.rel,'noreferrer')
  assert.equal(link.target,'_blank')
  assert.doesNotMatch(document.querySelector('.delivery-row').textContent,/再试一次|已建稿|重试此平台/)
})

test('a numbered Baijiahao format warning is actionable without offering a resend',async t=>{
  const id='bjh-code'
  const {show,saveTask}=await setup(t,id)
  const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=456'
  const verificationWarning='第 1、4 个代码块的换行或缩进与原稿不符'
  await saveTask({id,created:1,article:{id:'a',title:'测试',body:'正文',targets:['baijiahao']},
    baijiahao:{state:'created',url,verificationWarning}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'内容待核对'))
  assert.equal(document.querySelector('.delivery-error')?.textContent,verificationWarning)
  assert.equal(document.querySelector('.delivery-actions a').href,url)
  assert.doesNotMatch(document.querySelector('.delivery-row').textContent,/再试一次|重试此平台|已建稿/)
})

test('a recorded ID offers only the original draft check, including after login',async t=>{
  const id='recorded-id'
  const {show,saveTask}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'示例',body:'<p>正文</p>',targets:['primebot','weibo']},
    primebot:{state:'error',reason:'draftId',message:'请核对平台草稿箱'},
    weibo:{state:'error',reason:'draftId',message:'请登录微博'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.delivery-row').length,2))
  const [draft,login]=document.querySelectorAll('.delivery-row')
  assert.equal(draft.querySelector('.delivery-status').textContent,'内容待核对')
  assert.equal(login.querySelector('.delivery-status').textContent,'需登录')
  assert.match(login.querySelector('a').textContent,/登录微博/)
  assert.deepEqual(Array.from(document.querySelectorAll('.delivery-actions button'),b=>b.textContent),['核对原稿','登录后核对'])
})

test('old numbered login failures show the login action and never offer a new submission',async t=>{
  const id='legacy-toutiao'
  const {show,saveTask}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'示例',body:'正文',targets:['toutiao']},
    toutiao:{state:'error',message:'头条号未确认保存，请先核对平台草稿箱。草稿编号 LOCAL1234567890123。请登录头条号后继续分发'}})
  show('task')
  await t.waitFor(()=>assert.equal(document.querySelector('.delivery-status')?.textContent,'需登录'))
  assert.match(document.querySelector('.delivery-actions a').textContent,/登录头条号/)
  assert.equal(document.querySelector('.delivery-actions button').textContent,'登录后核对')
  assert.doesNotMatch(document.querySelector('.delivery-row').textContent,/草稿编号|再试一次/)
})

test('personal Feishu packs six headings, repeated embedded images, nested lists, code and tables',async t=>{
  await setup(t)
  const {feishuWord}=await import('../../studio/src/feishuWord.ts')
  const {unzipSync,strFromU8}=studio('fflate')
  const template=document.createElement('template')
  template.innerHTML=[1,2,3,4,5,6].map(n=>'<h'+n+'>路线'+n+'</h'+n+'>').join('')+
    '<p><b>公园</b><img src="asset"></p><ul><li>步行<ul><li>休息</li></ul></li></ul>'+
    '<table><tr><td>起点</td><td><img src="asset"></td></tr></table><pre>print(1)\nprint(2)</pre>'
  const media=[{source:'https://example.com/private.png',marker:'asset'}]
  const data=await feishuWord(template.content,media,async()=>({type:'png',data:new Uint8Array([137,80,78,71]),width:50,height:50}))
  const files=unzipSync(new Uint8Array(Buffer.from(data,'base64')))
  const xml=strFromU8(files['word/document.xml'])
  for(let n=1;n<=6;n++)assert.ok(xml.includes('Heading'+n))
  assert.equal(xml.split('<w:drawing>').length-1,2)
  assert.equal(Object.keys(files).filter(k=>k.endsWith('.png')).length,1)
  assert.match(xml,/公园.*步行.*休息.*<w:tbl>.*起点.*print\(1\).*print\(2\)/s)
  assert.doesNotMatch(strFromU8(files['word/_rels/document.xml.rels']),/example.com/)
  await assert.rejects(feishuWord(template.content,[]),/配图位置丢失/)
})

test('Feishu Word retains syntax, blank lines and nested list order from the real Markdown renderer',async t=>{
  await setup(t)
  const {feishuWord}=await import('../../studio/src/feishuWord.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const {unzipSync,strFromU8}=studio('fflate')
  const template=document.createElement('template')
  const source=['- 父条目','','  - 子条目','','  ```python','  if True:',"      print('路线')",'','  # 终点','  ```','','  最后一句'].join('\n')
  template.innerHTML=renderMarkdown(source,new Map())
  const data=await feishuWord(template.content,[])
  const xml=strFromU8(unzipSync(new Uint8Array(Buffer.from(data,'base64')))['word/document.xml'])
  const doc=new dom.window.DOMParser().parseFromString(xml,'application/xml')
  const texts=Array.from(doc.getElementsByTagName('w:p'),p=>p.textContent)
  assert.deepEqual(texts,['父条目','子条目',"if True:    print('路线')# 终点",'最后一句'])
  assert.equal(doc.getElementsByTagName('w:br').length,3)
  for(const color of ['724788','266454','637584','F5F7FA'])assert.ok(xml.includes(color),color)
})

test('Notion only confirms a verified location after returning from the extension, without passing a token to Studio',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const calls=[]
  let connected=false,submission
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message.type)
    if(message.type==='connectNotion'){
      assert.deepEqual(message,{type:'connectNotion'})
      connected=true
      return reply({opened:true})
    }
    assert.equal(message.type,'documentFolders')
    assert.equal(message.platform,'notion')
    reply(connected?{account:'current',folders:[{id:'private',name:'个人 / 私人页面'}]}:{error:'请连接 Notion 后继续'})
  }}}
  const article={title:'校对',body:'模拟正文',targets:['notion']}
  root.render(createElement(DocumentDestinations,{article,confirm:value=>{submission=value},close(){}}))
  const confirm=()=>document.querySelector('.doc-locations .primary')
  await t.waitFor(()=>assert.ok(document.querySelector('.doc-place [role=alert]')))
  assert.ok(confirm().disabled)
  const button=document.querySelector('.doc-place button')
  assert.equal(button.textContent,'连接 Notion')
  button.click()
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.equal(confirm().disabled,false))
  assert.match(document.querySelector('.doc-place').textContent,/个人 \/ 私人页面/)
  confirm().click()
  assert.deepEqual(submission.destinations,{notion:{account:'current',id:'private',label:'个人 / 私人页面'}})
  assert.deepEqual(calls,['documentFolders','connectNotion','documentFolders'])
})

test('unready personal Feishu offers the drive and refreshes only on return, without submitting',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  t.mock.method(globalThis,'fetch',async()=>Response.json({},{status:503}))
  let reads=0
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.type,'documentFolders')
    assert.equal(message.personal,true)
    if(++reads===1)return reply({error:'飞书个人云盘未就绪，未识别到个人账号头像'})
    reply({account:'test',folders:[{id:'personal-drive',name:'个人云盘'}]})
  }}}
  const article={title:'校对',body:'模拟正文',targets:['feishu']}
  root.render(createElement(DocumentDestinations,{article,confirm:()=>assert.fail('unexpected send'),close(){}}))
  await t.waitFor(()=>assert.ok(document.querySelector('[role=alert] a')))
  const link=document.querySelector('[role=alert] a')
  assert.equal(link.href,'https://my.feishu.cn/drive/home/')
  link.addEventListener('click',event=>event.preventDefault())
  link.click()
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.ok(document.querySelector('.doc-row button')))
  window.dispatchEvent(new window.Event('focus'))
  assert.equal(reads,2)
  assert.equal(document.querySelector('.doc-locations .primary').disabled,true)
})

test('a disconnected Feishu account does not block sending only to the selected Yuque book',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {DocumentDestinations}=await import('../../studio/src/DocumentDestinations.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  t.mock.method(globalThis,'fetch',async()=>Response.json({error:'请登录飞书'},{status:401}))
  window.chrome={runtime:{sendMessage(_,message,reply){
    assert.equal(message.type,'documentFolders')
    assert.equal(message.platform,'yuque')
    reply({account:'sample',folders:[{id:'11',name:'私密笔记'}]})
  }}}
  const article={title:'校对',body:'模拟正文',targets:['feishu','yuque']}
  let submission
  root.render(createElement(DocumentDestinations,{article,confirm:value=>{submission=value},close(){}}))
  await t.waitFor(()=>assert.ok(document.querySelector('.doc-row button')))
  assert.equal(document.querySelector('.doc-locations .primary').disabled,true)
  assert.match(document.querySelector('a').href,/feishu\/start$/)
  document.querySelector('.doc-row button').click()
  await t.waitFor(()=>assert.match(document.querySelector('.doc-locations .text-action')?.textContent??'',/仅分发到语雀/))
  document.querySelector('.doc-locations .text-action').click()
  assert.deepEqual(submission.targets,['yuque'])
  assert.deepEqual(submission.destinations,{yuque:{account:'sample',id:'11',label:'私密笔记'}})
  assert.equal(article.destinations,undefined)
})

test('repair matches escaped image URLs to rendered failures without a second probe',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {Resources}=await import('../../studio/src/Resources.tsx')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const {inspectBody,pictureResults}=await import('../../studio/src/preflight.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const source='![通过](https://pic.test/ok.png)\n![失效](https://pic.test/中文.png?x=1&amp;y=2)\n![内嵌](linkgo-image/123)'
  const images=new Map([['linkgo-image/123','data:image/png;base64,AAAA']])
  const {pictures}=inspectBody(renderMarkdown(source,images))
  assert.equal(pictures.length,3)
  const repair={checks:pictureResults(pictures,pictures.slice(1)),resume:()=>assert.fail('unexpected submission')}
  root.render(createElement(Resources,{source,images,repair}))
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.resource-problem').length,2))
  assert.deepEqual([...document.querySelectorAll('.resource-row input')].map(i=>i.value),['失效','内嵌'])
  assert.ok(!document.querySelector('.resume-send'))
})

test('local autosave flushes a pending retry on pagehide and ignores stale completions',async t=>{
  await setup(t,'autosave')
  const {startAutosave}=await import('../../studio/src/autosave.ts')
  const errors=[],saved=[]
  let attempts=0,complete
  const cancel=startAutosave(async()=>{
    if(++attempts===1)throw new DOMException('temporary','AbortError')
    return new Promise(resolve=>{complete=resolve})
  },value=>saved.push(value),message=>errors.push(message),[60000])
  t.after(cancel)
  await t.waitFor(()=>assert.equal(errors.length,1))
  assert.match(errors[0],/自动重试/)
  window.dispatchEvent(new window.Event('pagehide'))
  window.dispatchEvent(new window.Event('pagehide'))
  assert.equal(attempts,2)
  cancel()
  complete('old')
  const finish=startAutosave(async()=>'latest',value=>saved.push(value),assert.fail)
  t.after(finish)
  await t.waitFor(()=>assert.deepEqual(saved,['latest']))
})

test('autosave retries transient failures within a bound and never loops on a full disk',async t=>{
  await setup(t,'autosave-backoff')
  const {startAutosave}=await import('../../studio/src/autosave.ts')
  for(const [name,success,expected] of [['UnknownError',true,3],['AbortError',false,3],['QuotaExceededError',false,1]]){
    const notices=[],saved=[]
    let attempts=0
    const cancel=startAutosave(async()=>{
      if(++attempts===3&&success)return 'ok'
      throw new DOMException('write failure',name)
    },value=>saved.push(value),message=>notices.push(message),[0,0])
    t.after(cancel)
    await t.waitFor(()=>assert.equal(notices.length+saved.length,expected))
    assert.equal(attempts,expected)
    if(success)assert.deepEqual(saved,['ok'])
    else assert.match(notices.at(-1),name==='QuotaExceededError'?/空间不足/:/保存失败/)
    window.dispatchEvent(new window.Event('pagehide'))
    assert.equal(attempts,expected)
    cancel()
  }
})

test('inspection is read-only and lets users recheck a custom title and actual outgoing introduction before sending',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const draft={id:'review',title:'标题'.repeat(20),body:'<p>真实正文</p>',targets:['douyin','juejin','baijiahao'],
    excerpt:'摘'.repeat(99)+'🌱后续',variants:{douyin:{excerpt:'自定义'}}}
  let state
  function View(){state=useDistribution(draft);return state.dialog}
  root.render(createElement(View))
  await t.waitFor(()=>assert.ok(state))
  await state.inspect(draft)
  const field=name=>document.querySelector('[aria-label="'+name+'"]')
  const change=(el,value)=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
    el.dispatchEvent(new window.Event('input',{bubbles:true}))
  }
  await t.waitFor(()=>assert.ok(field('抖音本次标题')))
  assert.equal(document.querySelector('.review-preview').textContent,'将发送的简介'+'摘'.repeat(99))
  assert.equal(field('抖音本次简介').value,'自定义')
  assert.equal(field('百家号本次简介'),null)
  const accounts=[]
  window.chrome={runtime:{sendMessage(id,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:['douyin','juejin','baijiahao','csdn']})
    accounts.push(msg)
    reply({status:'in'})
  }}}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  field('本次分发到百家号').click()
  await t.waitFor(()=>assert.equal(field('本次分发到百家号').checked,false))
  document.querySelector('.review-note button').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.account-row').length,2))
  await t.waitFor(()=>assert.equal(accounts.length,2))
  assert.ok(accounts.every(msg=>msg.type==='accountStatus'))
  assert.deepEqual(accounts.map(msg=>msg.platform).sort(),['douyin','juejin'])
  field('关闭账号状态').click()
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.account-row').length,0))
  assert.match(document.body.textContent,/1 \/ 3 个平台已选且格式通过/)
  change(field('抖音本次标题'),'本次使用的短标题')
  change(field('掘金本次简介'),'专门为掘金准备的摘要')
  await t.waitFor(()=>assert.equal(document.querySelector('.review .primary').textContent,'重新检查'))
  document.querySelector('.review .primary').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/2 \/ 3 个平台已选且格式通过/))
  assert.equal(field('本次分发到百家号').checked,false)
  field('本次分发到百家号').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/3 \/ 3 个平台已选且格式通过/))
  assert.equal(field('抖音本次标题').value,'本次使用的短标题')
  assert.equal(field('掘金本次简介').value,'专门为掘金准备的摘要')
  assert.equal(field('抖音本次简介').value,'自定义')
  assert.equal(document.querySelector('.review-preview'),null)
  field('恢复掘金原设置').click()
  await t.waitFor(()=>assert.equal(field('掘金本次简介').value,draft.excerpt))
  assert.equal(field('抖音本次标题').value,'本次使用的短标题')
  assert.equal(document.querySelector('.review .primary').textContent,'重新检查')
  assert.equal(draft.title,'标题'.repeat(20))
  assert.deepEqual(draft.variants,{douyin:{excerpt:'自定义'}})
  assert.deepEqual(await readTasks(),[])
  field('关闭').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  await state.inspect({...draft,title:'短标题',excerpt:'自定义'})
  await t.waitFor(()=>assert.ok(document.querySelector('dialog')))
  assert.deepEqual(await readTasks(),[])
})

test('only explicit confirmation sends the reviewed introduction once and the next identical confirmation finds that receipt',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const issued=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='capabilities')return reply({platforms:['juejin','csdn'],deliveryJobs:true,quietDelivery:true,articleExcerpt:true,loginChecks:[]})
    if(message.type==='checkLogin')return reply({loginRequired:false})
    if(message.type==='deliveryStatus')return reply({attempt:message.attempt,result:{state:'created',url:'https://juejin.cn/editor/drafts/4321'}})
    issued.push(message)
    reply({accepted:true})
  }}}
  const draft={id:'mixed-review',title:'稿件标题',body:'<p>正文开头不会代替简介</p>',targets:['juejin','csdn'],excerpt:'通用简介'}
  let state
  function View(){state=useDistribution(draft);return state.dialog}
  root.render(createElement(View))
  await t.waitFor(()=>assert.ok(state))
  await state.inspect(draft)
  const field=name=>document.querySelector('[aria-label="'+name+'"]')
  await t.waitFor(()=>assert.ok(field('掘金本次简介')))
  field('本次分发到CSDN').click()
  const value='独立摘要'.repeat(26)
  const el=field('掘金本次简介')
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
  el.dispatchEvent(new window.Event('input',{bubbles:true}))
  const primary=()=>document.querySelector('.review .primary')
  await t.waitFor(()=>assert.equal(primary().textContent,'重新检查'))
  primary().click()
  await t.waitFor(()=>assert.equal(primary()?.textContent,'仅分发到 掘金'))
  assert.equal(issued.length,0)
  primary().click()
  await t.waitFor(async()=>assert.ok(['error','created'].includes((await readTasks())[0]?.juejin?.state)),{timeout:5000})
  const [task]=await readTasks()
  assert.equal(task.juejin.state,'created',JSON.stringify([task.juejin,issued.map(m=>m.type)]))
  assert.deepEqual(task.article.targets,['juejin'])
  assert.equal(task.article.variants.juejin.excerpt,value)
  assert.equal(draft.variants,undefined)
  assert.deepEqual(issued.map(m=>[m.type,m.platform,m.excerpt]),[['deliveryStart','juejin','独立摘要'.repeat(25)]])
  assert.doesNotMatch(issued[0].html,/独立摘要|通用简介/)
  await state.inspect(task.article)
  await t.waitFor(()=>assert.equal(primary()?.textContent,'确认转换并分发'))
  primary().click()
  await t.waitFor(()=>assert.ok(document.querySelector('#duplicate-heading')))
  assert.equal((await readTasks()).length,1)
  assert.equal(issued.length,1)
})

test('slow preflight shows unique picture progress, cancels queued loads and never dispatches',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const oldImage=globalThis.Image
  const pending=[]
  let cancelled=0
  globalThis.Image=class {
    set src(url){this.naturalWidth=100;pending.push(this)}
    removeAttribute(){cancelled++}
  }
  t.after(()=>{delete proto.showModal;globalThis.Image=oldImage})
  const body='<p>图文</p>'+[1,2,3,4,5,5,6,7,8].map(n=>'<img src="https://example.org/'+n+'.jpg">').join('')
  const draft={id:'slow',title:'慢速图片',targets:['juejin'],body}
  let state
  function Probe(){state=useDistribution(draft);return state.dialog??null}
  root.render(createElement(Probe))
  await t.waitFor(()=>assert.ok(state))
  const run=state.start(draft)
  await t.waitFor(()=>assert.equal(document.querySelector('.picture-scan progress')?.max,8))
  assert.equal(pending.length,4)
  pending[2].onload()
  await t.waitFor(()=>assert.equal(document.querySelector('.picture-scan progress').value,1))
  document.querySelector('.picture-scan button').click()
  await run
  await t.waitFor(()=>assert.ok(!state.busy&&!state.error&&!document.querySelector('dialog')))
  assert.equal(cancelled,4)
  assert.equal(pending.length,5)
  assert.deepEqual(await readTasks(),[])
  await state.inspect({...draft,body:'<p>图文</p>'})
  await t.waitFor(()=>assert.ok(document.querySelector('dialog.review')))
  assert.deepEqual(await readTasks(),[])
})

test('preflight routes only body failures to repair, excluding standalone covers',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const oldImage=globalThis.Image
  globalThis.Image=class {
    set src(url){this.naturalWidth=url.endsWith('ok.png')?50:0;queueMicrotask(()=>this.onload?.())}
    removeAttribute(){}
  }
  t.after(()=>{delete proto.showModal;globalThis.Image=oldImage})
  const original={id:'a',title:'示例',targets:['csdn'],body:'<p>正文</p>'}
  let state,checks
  function Probe(){
    state=useDistribution(original,undefined,false,{onRepair:results=>{checks=results}})
    return state.dialog??null
  }
  const repair=()=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent==='处理正文图片')
  root.render(createElement(Probe))
  await t.waitFor(()=>assert.ok(state))
  await state.start({...original,body:'<p>〔Notion 图片未导入：示例〕</p>'})
  await t.waitFor(()=>assert.ok(repair()))
  repair().click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  assert.equal(checks.size,0)
  const good='https://pic.test/ok.png',bad='https://pic.test/bad.png',cover='https://pic.test/cover.png'
  await state.start({...original,body:'<p>正文<img src="'+good+'"><img src="'+bad+'"></p>',cover})
  await t.waitFor(()=>assert.ok(repair()))
  repair().click()
  await t.waitFor(()=>assert.ok(!document.querySelector('dialog')))
  assert.deepEqual([...checks],[[good,true],[bad,false]])
  await state.start({...original,cover})
  await t.waitFor(()=>assert.match(document.body.textContent,/封面图片无法读取/))
  assert.ok(!repair())
  document.querySelector('.review-cover input').click()
  await t.waitFor(()=>assert.equal(document.querySelector('.review .primary').textContent,'重新检查'))
  document.querySelector('.review .primary').click()
  await t.waitFor(()=>assert.match(document.body.textContent,/1 \/ 1 个平台已选且格式通过/))
  assert.doesNotMatch(document.body.textContent,/封面图片无法读取/)
})

test('content and target checks expose missing imports before allowing delivery',async t=>{
  const {show}=await setup(t,'repair-content')
  const article={id:'repair-content',title:'样稿',targets:['csdn'],body:'<p>〔图片未导入：配图〕</p><pre>〔图片未导入：代码〕</pre>'}
  let received
  const props={drafts:[article],cover:{busy:false,setBusy(){}},repairPictures:(draft,checks)=>{received={draft,checks}}}
  show('content',props)
  await t.waitFor(()=>assert.match(document.body.textContent,/有 1 处图片未导入/))
  assert.doesNotMatch(document.body.textContent,/图片检查通过/)
  assert.ok(!document.querySelector('a[href^="#targets/"]'))
  document.querySelector('.image-report button').click()
  assert.equal(received.draft,article)
  assert.equal(received.checks.size,0)
  show('targets',props)
  await t.waitFor(()=>assert.ok(document.querySelector('.workflow footer button')?.disabled))
  assert.equal(document.querySelector('.image-report button').textContent,'处理正文图片')
})

test('a Notion handoff keeps the progress window separate from an actionable review',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {NotionSend}=await import('../../studio/src/ImportArticle.tsx')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const oldImage=globalThis.Image
  let last
  globalThis.Image=class {
    set src(value){last=this}
    removeAttribute(){}
  }
  t.after(()=>{delete proto.showModal;globalThis.Image=oldImage})
  const article={id:'notion-slow',title:'样稿',targets:['csdn'],source:{platform:'notion'},body:'<p>稿件<img src="https://example.org/slow.jpg"></p>'}
  const updates=[]
  const relay={taskId:'',update:value=>updates.push(value)}
  root.render(createElement(NotionSend,{article,relay}))
  await t.waitFor(()=>assert.ok(document.querySelector('.picture-scan button')))
  assert.ok(updates.length&&updates.every(item=>!item.review))
  document.querySelector('.picture-scan button').click()
  await t.waitFor(()=>assert.ok(updates.at(-1).review))
  assert.match(updates.at(-1).message,/暂停/)
  document.querySelector('.action-btn').click()
  await t.waitFor(()=>assert.ok(!updates.at(-1).review&&last?.onerror))
  last.onerror()
  await t.waitFor(()=>assert.ok(document.querySelector('.review')&&updates.at(-1).review))
  assert.match(updates.at(-1).message,/确认/)
  assert.deepEqual(await readTasks(),[])
})

test('imported targets offer a review even when all selected platforms require the broken cover',async t=>{
  const {show}=await setup(t,'imported-cover')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  const oldImage=globalThis.Image
  globalThis.Image=class {
    set src(value){queueMicrotask(()=>this.onerror?.())}
    removeAttribute(){}
  }
  t.after(()=>{delete proto.showModal;globalThis.Image=oldImage})
  const article={id:'imported-cover',title:'样稿',targets:['csdn'],cover:'https://example.org/missing.png',body:'<p>文章正文</p>'}
  show('targets',{drafts:[article],cover:{busy:false,setBusy(){}}})
  await t.waitFor(()=>assert.match(document.body.textContent,/封面图片无法读取/))
  const review=document.querySelector('.workflow footer .text-action')
  assert.equal(review.disabled,false)
  assert.equal(document.querySelector('.workflow footer .action-btn').disabled,true)
  review.click()
  await t.waitFor(()=>assert.ok(document.querySelector('.review-cover input')))
  document.querySelector('.review-cover input').click()
  await t.waitFor(()=>assert.equal(document.querySelector('.review .primary').textContent,'重新检查'))
  document.querySelector('.review .primary').click()
  await t.waitFor(()=>assert.match(document.querySelector('.review')?.textContent||'',/格式通过/))
  assert.equal(article.cover,'https://example.org/missing.png')
  assert.deepEqual(await readTasks(),[])
})

test('editor repairs repeated broken pictures in one undo step and resumes only on click',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {MarkdownEditor}=await import('../../studio/src/MarkdownEditor.tsx')
  const w=dom.window
  globalThis.MutationObserver=w.MutationObserver
  w.requestAnimationFrame=()=>1
  w.cancelAnimationFrame=()=>{}
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const stored=[]
  globalThis.caches={open:async()=>({match:async()=>undefined,put:async path=>stored.push(path)})}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{
    delete globalThis.caches
    delete navigator.serviceWorker
    delete globalThis.MutationObserver
    delete w.requestAnimationFrame
    delete w.cancelAnimationFrame
    delete w.HTMLDialogElement.prototype.showModal
  })
  const bad='https://pic.test/bad.png',good='https://pic.test/ok.png'
  const source='[![甲]('+bad+' "标题")](https://outer.test)\n\n![乙][ref]\n\n[ref]: '+bad+'\n\n![丙]('+good+')\n\n~~~\n![代码]('+bad+')\n~~~'
  let draft={id:'repair',title:'样稿',targets:['csdn','juejin'],body:'<p>正文</p>',markdown:source}
  let resumed
  let repair={checks:new Map([[bad,false],[good,true]]),resume:()=>{resumed=draft},close:()=>{repair=undefined;edit()}}
  const edit=()=>root.render(createElement(MarkdownEditor,{draft,repair,update:change=>{draft={...draft,...change};edit()},onBusy(){},notify(){},coverBusy:false}))
  const button=name=>[...document.querySelectorAll('dialog button')].find(b=>b.textContent===name)
  edit()
  await t.waitFor(()=>assert.ok(button('替换同图 2 处')))
  assert.equal(document.querySelectorAll('.resource-row').length,2)
  assert.ok(!button('重新检查并分发'))
  button('替换同图 2 处').click()
  const picker=document.querySelector('.md-editor input[type=file]')
  Object.defineProperty(picker,'files',{value:[new File(['picture'],'new.png',{type:'image/png'})],configurable:true})
  picker.dispatchEvent(new w.Event('change',{bubbles:true}))
  await t.waitFor(()=>assert.ok(draft.markdown.includes('/_linkgo/files/image/')))
  assert.equal(stored.length,1)
  assert.equal(draft.markdown,source.replace(bad,stored[0]).replace('![乙][ref]','![乙]('+stored[0]+')'))
  assert.ok(!resumed)
  await t.waitFor(()=>assert.ok(button('重新检查并分发')))
  button('重新检查并分发').click()
  assert.equal(resumed,draft)
  assert.deepEqual(resumed.targets,['csdn','juejin'])
  document.querySelector('.resources [aria-label="关闭"]').click()
  await t.waitFor(()=>assert.ok(!document.querySelector('.resources')))
  document.querySelector('[aria-label="撤销"]').click()
  await t.waitFor(()=>assert.equal(draft.markdown,source))
})

test('leaving during lazy distribution startup discards stale checks and permits a fresh attempt',async t=>{
  const {root}=await setup(t)
  const {createElement}=studio('react')
  const {useDistribution}=await import('../../studio/src/useDistribution.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  t.after(()=>{delete proto.showModal})
  const draft={id:'a',title:'稿'.repeat(81),targets:['primebot'],body:'<p>正文</p>'}
  let state
  function Probe(){
    state=useDistribution(draft)
    return state.dialog??null
  }
  location.hash='editor/a'
  root.render(createElement(Probe))
  await t.waitFor(()=>assert.ok(state))
  const first=state.start(draft)
  location.hash='library'
  await first
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(document.querySelector('dialog'),null)
  assert.equal(state.error,'')
  location.hash='editor/a'
  await state.start(draft)
  await t.waitFor(()=>assert.match(document.querySelector('dialog[open]')?.textContent??'',/标题需为 1 至 80/))
  assert.equal(state.busy,false)
  assert.equal(location.hash,'#editor/a')
})

test('library rows read bodies only for visible drafts without a custom excerpt',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.close})
  const reads=[]
  const drafts=Array.from({length:8},(_,i)=>({
    id:String(i),title:'记录'+i,targets:[],modified:i,excerpt:i===7?'已保存的摘要':'',
    get body(){reads.push(i);return '<p>正文 '+i+'</p><script>意外内容</script>'}
  }))
  show('library',{drafts})
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.article-row').length,6))
  assert.deepEqual(reads,[6,5,4,3,2])
  assert.equal(document.querySelector('.article-row p').textContent,'已保存的摘要')
  assert.doesNotMatch(document.querySelector('.library-card').textContent,/意外内容/)
  show('library',{drafts:[...drafts]})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(reads,[6,5,4,3,2])
})

test('library search finds user excerpts across pages without scanning bodies or dropping the target filter',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.close})
  // Keep React's development prop-diff logger from enumerating the lazy getter.
  const drafts=Array.from({length:10},(_,i)=>Object.defineProperty({
    id:String(i),title:'稿件'+i,targets:[i===1?'juejin':'wechat'],modified:i,
    excerpt:i<2?'全角 ＬＧ123':'其他文字'
  },'body',{get(){assert.fail('excerpt search must not read draft bodies')}}))
  sessionStorage.setItem('linkgo.list.library',JSON.stringify({query:'',target:'wechat',status:'all',page:1}))
  show('library',{drafts})
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.article-row').length,6))
  const field=document.querySelector('[aria-label="搜索标题或简介"]')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(field,'lg123')
  field.dispatchEvent(new window.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.equal(document.querySelectorAll('.article-row').length,1))
  assert.equal(document.querySelector('.article-row strong').textContent,'稿件0')
})

test('library can export all filtered pages and rejects a stale page before download',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {inspectLibrary}=await import('../../studio/src/libraryBackup.ts')
  const drafts=Array.from({length:10},(_,i)=>({id:'a'+i,title:(i===9?'其他':'路线')+i,targets:i?['wechat']:[],body:'<p>'+i+'</p>',modified:i}))
  const tab=await openWorkspace(()=>({drafts,active:'a1'}),s=>s)
  const other=await openWorkspace(()=>assert.fail(),s=>s)
  t.after(()=>{tab.close();other.close()})
  sessionStorage.setItem('linkgo.list.library',JSON.stringify({query:'路线',target:'wechat',status:'all',page:2}))
  const downloads=[]
  t.mock.method(URL,'createObjectURL',blob=>{downloads.push(blob);return 'blob:sample'})
  t.mock.method(window.HTMLAnchorElement.prototype,'click',function(){assert.match(this.download,/\.zip$/)})
  const schedule=setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>ms===30000?undefined:schedule(fn,ms,...args))
  show('library',{drafts:tab.drafts,snapshot:tab.backupSnapshot})
  const button=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label)
  await t.waitFor(()=>assert.ok(button('备份与恢复')))
  button('备份与恢复').click()
  assert.ok(button('仅备份本页（2 篇）'))
  button('备份筛选结果（8 篇）').click()
  await t.waitFor(()=>assert.equal(downloads.length,1))
  const inspect=blob=>inspectLibrary(blob,new AbortController().signal,()=>{})
  assert.deepEqual((await inspect(downloads[0])).articles.map(a=>a.title),[8,7,6,5,4,3,2,1].map(i=>'路线'+i))
  await other.commit([],'a2','a1')
  await t.waitFor(()=>assert.ok(button('仅备份本页（2 篇）')))
  button('仅备份本页（2 篇）').click()
  await t.waitFor(()=>assert.match(document.querySelector('.library-backup').textContent,/重新选择/))
  assert.equal(downloads.length,1)
  button('备份全部（10 篇）').click()
  await t.waitFor(()=>assert.equal(downloads.length,2))
  assert.equal((await inspect(downloads[1])).articles.length,9)
  await t.waitFor(()=>assert.match(document.querySelector('.library-backup').textContent,/已生成 9 篇/))
})

test('library restore previews before writing, can be dismissed, and commits copies without touching the original',async t=>{
  const {show}=await setup(t)
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {backupLibrary}=await import('../../studio/src/libraryBackup.ts')
  const drafts=Array.from({length:7},(_,i)=>({id:'a'+i,title:'同名',targets:[],body:'<p>正文 '+i+'</p>',modified:i}))
  const initial=await openWorkspace(()=>({drafts,active:'a0'}),s=>s)
  t.after(()=>initial.close())
  let writes=0
  show('library',{drafts,restore:async copies=>{
    writes++
    await initial.restoreCopies(copies,'a0')
  }})
  const button=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label)
  await t.waitFor(()=>assert.ok(button('备份与恢复')))
  const dialog=document.querySelector('.library-backup')
  assert.ok(button('备份全部（7 篇）'))
  assert.ok(button('仅备份本页（6 篇）'))
  const input=dialog.querySelector('input')
  const {blob}=await backupLibrary([drafts[0]],new AbortController().signal,()=>{})
  const select=async file=>{
    if(!dialog.open)button('备份与恢复').click()
    Object.defineProperty(input,'files',{value:[file],configurable:true})
    input.dispatchEvent(new window.Event('change',{bubbles:true}))
  }
  await select(new Blob(['not an archive']))
  await t.waitFor(()=>assert.match(dialog.textContent,/备份不完整/))
  assert.ok(!button('恢复为副本'))
  await select(blob)
  await t.waitFor(()=>assert.match(dialog.textContent,/有 1 篇文章和 0 个本地文件/))
  button('取消').click()
  await t.waitFor(()=>assert.ok(!button('恢复为副本')))
  assert.equal(writes,0)
  await select(blob)
  await t.waitFor(()=>assert.ok(button('恢复为副本')))
  button('恢复为副本').click()
  await t.waitFor(()=>assert.match(dialog.textContent,/已恢复 1 篇/))
  assert.equal(writes,1)
  const reopened=await openWorkspace(()=>assert.fail(),s=>s)
  t.after(()=>reopened.close())
  assert.equal(reopened.drafts.length,8)
  assert.equal(reopened.active,'a0')
  assert.deepEqual(reopened.drafts.find(d=>d.id==='a0'),drafts[0])
  const copy=reopened.drafts.find(d=>d.recovered)
  assert.equal(copy.body,drafts[0].body)
  assert.notEqual(copy.id,'a0')
})

test('local file inventory stays collapsed and lists missing originals without fetching or deleting anything',async t=>{
  const {show,saveTask}=await setup(t,'inventory')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const path='/_linkgo/files/image/'
  const shared=path+'a'.repeat(64),missing=path+'b'.repeat(64)
  const files=new Map([[shared,'1024'],['/_linkgo/files/file/manuscript','256'],['/_linkgo/files/video/unused',null]])
  let reads=0
  globalThis.caches={
    has:async key=>{reads++;assert.equal(key,'linkgo-article-files-v1');return true},
    open:async()=>({
      keys:async()=>Array.from(files.keys(),url=>new Request(location.origin+url)),
      match:async request=>{
        const length=files.get(new URL(request.url).pathname)
        return {headers:new Headers(length?{'Content-Length':length}:{}),blob(){assert.fail('read media body')}}
      }
    })
  }
  t.after(()=>{delete globalThis.caches})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  const draft={id:'article',title:'原文',targets:[],cover:shared,
    body:'<p><img src="'+shared+'"><img src="'+missing+'"><img src="'+missing+'"></p>'+
      '<p><img src="https://other.example'+missing+'"><code>/_linkgo/files/video/unused</code></p>'}
  const workspace=await openWorkspace(()=>({drafts:[draft],active:draft.id}),html=>html)
  workspace.close()
  await saveTask({id:'history',created:1,article:{...draft,title:'历史快照',
    body:'<img src="'+location.origin+shared+'"><a download href="/_linkgo/files/file/manuscript">稿件</a><img src="'+missing+'">'}})
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  assert.equal(reads,0)
  document.querySelector('.local-files summary').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files dl')))
  const panel=document.querySelector('.local-files')
  assert.match(panel.textContent,/缺少 1 个本地文件/)
  assert.match(panel.textContent,/未记录大小/)
  assert.match(panel.textContent,/补回原图（1 张）/)
  assert.deepEqual(Array.from(panel.querySelectorAll('li a'),el=>el.hash),['#content/article','#task/history'])
  const rows=Array.from(panel.querySelectorAll('dl div'),row=>row.textContent)
  assert.deepEqual(rows,['全部缓存文件3 个≥ 1.3 KiB','文章库引用1 个1 KiB','仅历史任务引用1 个256 B','未发现引用1 个大小未知'])
  files.set(missing,'123')
  panel.querySelector('.repair-actions button:last-child').click()
  await t.waitFor(()=>assert.match(panel.textContent,/全部缓存文件4 个/))
  assert.doesNotMatch(panel.textContent,/缺少|补回原图/)
  assert.equal(reads,2)
})

test('the file scan spans cursor batches, includes snapshots and aborts before opening another store',async t=>{
  const {saveTask}=await setup(t,'many')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const drafts=Array.from({length:65},(_,i)=>({id:'a'+i,title:'文章'+i,targets:[],body:'<audio src="/_linkgo/files/audio/'+i+'"></audio>'}))
  const workspace=await openWorkspace(()=>({drafts,active:'a0'}),html=>html)
  workspace.close()
  await Promise.all(drafts.slice(0,33).map((article,i)=>saveTask({id:'t'+i,created:i,article})))
  globalThis.caches={has:async()=>false,open:async()=>assert.fail('no empty cache creation')}
  t.after(()=>{delete globalThis.caches})
  const data=await inspectStorage(new AbortController().signal)
  assert.equal(data.total.count,0)
  assert.equal(data.missing.length,65)
  assert.equal(new Set(data.problems.map(p=>p.href)).size,98)
  const abort=new AbortController()
  globalThis.caches.has=async()=>{abort.abort();return false}
  t.mock.method(indexedDB,'open',()=>assert.fail('cancelled scan opened a database'))
  await assert.rejects(inspectStorage(abort.signal),{name:'AbortError'})
})

test('file inventory includes late Markdown edits but ignores paths in code, failed responses and remote URLs',async t=>{
  await setup(t,'late')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const media='/_linkgo/files/video/1234'
  const body='<p>尚未渲染</p>'
  const markdown=['[视频][录制]','[录制]: '+media,'![例子](https://example.org/_linkgo/files/image/456)','~~~','[示例](/_linkgo/files/file/1234)','~~~'].join('\n\n')
  const workspace=await openWorkspace(()=>({drafts:[{id:'late',body,markdown,title:'测试',targets:[]}],active:'late'}),html=>html)
  workspace.close()
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>[new Request(location.origin+media)],match:async()=>new Response('missing',{status:404})
  })}
  t.after(()=>{delete globalThis.caches})
  const report=await inspectStorage(new AbortController().signal)
  assert.deepEqual(report.missing,[media])
  assert.equal(report.problems[0].href,'#content/late')
  assert.equal(report.total.count,0)
})

test('empty inventory has a single hint and still offers a fresh check',async t=>{
  const {show}=await setup(t)
  globalThis.caches={has:async()=>false}
  t.after(()=>{delete globalThis.caches})
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  const panel=document.querySelector('.local-files')
  panel.querySelector('summary').click()
  await t.waitFor(()=>assert.match(panel.textContent,/没有缓存的本地图片或附件/))
  assert.ok(!panel.querySelector('dl'))
  assert.equal(panel.querySelector('button').textContent,'重新检查')
})

test('file verification isolates unreadable responses, handles regular ZIPs as attachments and repairs mixed library and task references',async t=>{
  const {show,saveTask}=await setup(t,'media')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {storeFile}=await import('../../studio/src/articleFiles.ts')
  const {backupLibrary}=await import('../../studio/src/libraryBackup.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const files=new Map(),writes=[]
  let broken
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>Array.from(files.keys(),url=>new Request(location.origin+url)),
    match:async item=>{
      const path=typeof item==='string'?item:new URL(item.url).pathname
      if(path===broken)throw new Error('unavailable')
      return files.get(path)?.clone()
    },
    put:async(path,response)=>{writes.push(path);files.set(path,response)}
  })}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{delete globalThis.caches;delete navigator.serviceWorker})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  const attachment=new File(['archive'],'数据.zip',{type:'application/zip'})
  const zip=await storeFile(attachment)
  const clip=await storeFile(new File(['clip'],'视频.mp4',{type:'video/mp4'}))
  const sound=await storeFile(new File(['audio'],'录音.mp3',{type:'audio/mpeg'}))
  const draft={id:'mixed',title:'音频和附件',body:'<audio src="'+sound+'"></audio><a href="'+zip+'">附件</a>',targets:[]}
  const snapshot={...draft,title:'仅历史引用',body:'<video src="'+clip+'"></video>'}
  const workspace=await openWorkspace(()=>({drafts:[draft],active:'mixed'}),html=>html)
  workspace.close()
  await saveTask({id:'media',created:1,article:snapshot})
  const before=await readTasks('media')
  const {blob,filename}=await backupLibrary([draft,snapshot],new AbortController().signal,()=>{})
  files.delete(zip)
  files.set(clip,new Response('fake',{headers:{'Content-Type':'video/mp4','Content-Length':'4'}}))
  broken=sound
  writes.length=0
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  const panel=document.querySelector('.local-files')
  panel.querySelector('summary').click()
  await t.waitFor(()=>assert.match(panel.textContent,/校验文件内容（2 个）/))
  assert.match(panel.textContent,/1 个文件暂时无法读取/)
  assert.match(panel.textContent,/1 个文件未记录大小/)
  panel.querySelector('button').click()
  await t.waitFor(()=>assert.match(panel.textContent,/1 个与原文件不符/))
  assert.match(panel.textContent,/1 个文件暂时无法读取/)
  assert.equal(panel.querySelectorAll('li').length,2)
  broken=undefined
  const choose=(selector,file)=>{
    const picker=panel.querySelector(selector)
    Object.defineProperty(picker,'files',{value:[file],configurable:true})
    picker.dispatchEvent(new window.Event('change',{bubbles:true}))
  }
  choose('input:not([accept])',attachment)
  await t.waitFor(()=>assert.match(panel.textContent,/补回原文件（1 个）/))
  assert.deepEqual(writes,[zip])
  choose('input[accept=".zip"]',new File([blob],filename))
  await t.waitFor(()=>assert.match(panel.textContent,/已校验 3 个文件，均与原文件一致/))
  assert.deepEqual(writes,[zip,clip])
  assert.equal(panel.querySelectorAll('li').length,0)
  assert.deepEqual(await readTasks('media'),before)
})

test('opt-in verification reads only referenced images and a library ZIP repairs one damaged image without importing articles',async t=>{
  const {show,saveTask}=await setup(t,'snapshot')
  const {openWorkspace}=await import('../../studio/src/workspace.ts')
  const {imagePath}=await import('../../studio/src/articleFiles.ts')
  const {backupLibrary}=await import('../../studio/src/libraryBackup.ts')
  const {readTasks}=await import('../../studio/src/tasks.ts')
  const {inspectStorage}=await import('../../studio/src/storageUsage.ts')
  const original=new Blob(['picture'],{type:'image/png'})
  const shared=await imagePath(original)
  const other=new Blob(['other'],{type:'image/png'})
  const unused=await imagePath(other)
  const files=new Map([[shared,original],[unused,other],['/_linkgo/files/video/aaaa',new Blob(['clip'],{type:'video/mp4'})]])
  const checks=[],writes=[]
  globalThis.caches={has:async()=>true,open:async()=>({
    keys:async()=>Array.from(files.keys(),url=>new Request(location.origin+url)),
    match:async item=>{
      const path=typeof item==='string'?item:new URL(item.url).pathname
      const value=files.get(path)
      return {ok:true,headers:new Headers({'Content-Length':String(value.size)}),blob:async()=>{checks.push(path);return value}}
    },
    put:async(path,response)=>{writes.push(path);files.set(path,await response.blob())}
  })}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}},configurable:true})
  t.after(()=>{delete globalThis.caches;delete navigator.serviceWorker})
  t.mock.method(globalThis,'fetch',()=>assert.fail('no network'))
  const draft={id:'only',title:'原稿',body:'<p>正文</p>',cover:shared,targets:['csdn']}
  const workspace=await openWorkspace(()=>({drafts:[draft],active:'only'}),html=>html)
  workspace.close()
  await saveTask({id:'snapshot',created:1,article:{...draft,title:'分发快照'}})
  const before=await readTasks('snapshot')
  const {blob,filename}=await backupLibrary([draft,{...draft,id:'other',cover:unused}],new AbortController().signal,()=>{})
  files.set(shared,new Blob(['corrupt'],{type:'image/png'}))
  checks.length=0
  const cancel=new AbortController()
  await assert.rejects(inspectStorage(cancel.signal,()=>cancel.abort()),{name:'AbortError'})
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.querySelector('.local-files')))
  document.querySelector('.local-files summary').click()
  const panel=document.querySelector('.local-files')
  await t.waitFor(()=>assert.match(panel.textContent,/校验图片内容（1 张）/))
  assert.deepEqual(checks,[])
  panel.querySelector('button').click()
  await t.waitFor(()=>assert.match(panel.textContent,/1 张与原图不符/))
  assert.deepEqual(checks,[shared])
  assert.equal(panel.querySelectorAll('li').length,2)
  const picker=panel.querySelector('input[type=file]')
  assert.match(picker.accept,/\.zip/)
  Object.defineProperty(picker,'files',{value:[new File([blob],filename)]})
  picker.dispatchEvent(new window.Event('change',{bubbles:true}))
  await t.waitFor(()=>assert.match(panel.textContent,/均与原图一致/))
  assert.deepEqual(writes,[shared])
  assert.deepEqual(checks,[shared,shared])
  assert.equal(await files.get(shared).text(),'picture')
  assert.equal(panel.querySelectorAll('li').length,0)
  assert.deepEqual(await readTasks('snapshot'),before)
  const reopened=await openWorkspace(()=>assert.fail(),html=>html)
  t.after(()=>reopened.close())
  assert.deepEqual(reopened.drafts,[draft])
})

test('task details cancel one pending platform while retaining the saved editor and history',async t=>{
  const id='partial'
  const {saveTask,preparingDelivery,reportProgress,show}=await setup(t,id)
  await saveTask({id,created:1,article:{id:'a',title:'多平台图文',body:'<p>测试</p>',targets:['csdn','juejin','infoq','tencent']},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=31'},juejin:preparingDelivery(),infoq:preparingDelivery(),tencent:preparingDelivery()})
  reportProgress(id,'tencent',{percent:15,label:'正在准备配图'})
  show('task')
  const rows=()=>Array.from(document.querySelectorAll('.delivery-row'))
  await t.waitFor(()=>assert.ok(rows().length===4))
  assert.match(document.querySelector('footer').textContent,/继续分发到剩余 2 个平台/)
  assert.equal(rows()[0].querySelector('button').disabled,false)
  rows()[1].querySelector('.cancel-target').click()
  await t.waitFor(()=>assert.ok(rows()[1].textContent.includes('已取消')))
  assert.equal(rows()[1].querySelector('button'),null)
  assert.doesNotMatch(document.querySelector('footer').textContent,/继续分发到剩余/)
  assert.match(rows()[0].textContent,/打开草稿编辑页/)
  assert.equal(rows()[0].querySelector('button').disabled,false)
  assert.match(rows()[3].textContent,/正在准备配图/)
  assert.equal(document.querySelector('progress').value,38)
  reportProgress(id,'tencent')
  sessionStorage.setItem('linkgo.list.history',JSON.stringify({query:'',status:'cancelled',target:'juejin',page:1}))
  show('history')
  await t.waitFor(()=>assert.ok(document.querySelector('.history-row')))
  assert.match(document.querySelector('.history-row').textContent,/已取消/)
  show('cleanup')
  await t.waitFor(()=>assert.ok(document.body.textContent.includes('暂无可清理的记录')))
  assert.equal(document.querySelector('.cleanup-list'),null)
})

test('old draft addresses require one explicit check and cannot turn into a navigation to the wrong page',async t=>{
  const id='legacy-editor'
  const {saveTask,show}=await setup(t,id)
  const calls=[]
  const url='https://cloud.tencent.com/developer/article/write-new?draftId=42'
  const targets=['baijiahao','tencent']
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message)
    if(message.type==='capabilities')return reply({platforms:targets,deliveryJobs:true,quietDelivery:true})
    if(message.type==='deliveryStatus')return reply({result:{url}})
    if(message.type==='openLinkedDraft')return reply({opened:true})
    assert.fail('unexpected write')
  }}}
  await saveTask({id,created:5,article:{id:'legacy',title:'原稿',excerpt:'任务中的简介',body:'<p>正文</p>',targets},
    baijiahao:{state:'created',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'},
    tencent:{state:'created',url:'https://cloud.tencent.com/developer/article/23'}})
  show('task')
  const rows=()=>Array.from(document.querySelectorAll('.delivery-row'))
  await t.waitFor(()=>assert.equal(rows().length,2))
  assert.equal(rows()[0].querySelector('a'),null)
  assert.equal(document.querySelector('progress'),null)
  assert.match(rows()[1].textContent,/地址待核对/)
  const open=rows()[1].querySelector('button')
  assert.equal(open.textContent,'核对并打开')
  assert.deepEqual(calls,[])
  open.click()
  open.click()
  await t.waitFor(()=>assert.match(rows()[1].textContent,/打开草稿编辑页/))
  assert.deepEqual(calls.map(m=>m.type),['capabilities','deliveryStatus','openLinkedDraft'])
  assert.equal(calls[2].url,url)
  assert.equal(calls[2].title,'原稿')
  assert.equal(calls[2].excerpt,'任务中的简介')
  assert.equal(calls[2].taskId,id)
  assert.match(rows()[0].textContent,/地址待核对/)
})

test('history restores all missed rows together after suspension without polling finished drafts',async t=>{
  const {saveTask,show}=await setup(t,'sleep')
  const {saveTaskResult}=await import('../../studio/src/tasks.ts')
  const {IDBObjectStore}=await import('fake-indexeddb')
  let hidden=false
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'})
  t.after(()=>{delete document.visibilityState})
  const requests=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    requests.push(message.type)
    reply({unknown:true})
  }}}
  const tasks=Array.from({length:6},(_,i)=>({
    id:'sleep'+i,created:i,article:{id:'a',title:'稿件 '+i,body:'正文',targets:['juejin','tencent']},
    juejin:{state:'error',message:'请登录掘金'},tencent:{state:'error',message:'请登录腾讯云'}
  }))
  for(const task of tasks)await saveTask(task)
  show('history')
  const labels=()=>Array.from(document.querySelectorAll('.history-row .muted'),row=>row.textContent)
  await t.waitFor(()=>assert.deepEqual(labels(),Array(6).fill('需登录')))
  const reads=t.mock.method(IDBObjectStore.prototype,'getAll')
  const scans=t.mock.method(IDBObjectStore.prototype,'index')
  hidden=true
  document.dispatchEvent(new window.Event('visibilitychange'))
  for(const task of tasks){
    for(const platform of task.article.targets){
      const url=platform==='juejin'?'https://juejin.cn/editor/drafts/1':'https://cloud.tencent.com/developer/article/write-new?draftId=2'
      await saveTaskResult({...task,[platform]:{state:'created',url}},platform,task[platform])
    }
  }
  await new Promise(resolve=>setTimeout(resolve,80))
  assert.equal(scans.mock.callCount(),0)
  assert.deepEqual(labels(),Array(6).fill('需登录'))
  hidden=false
  document.dispatchEvent(new window.Event('visibilitychange'))
  window.dispatchEvent(new window.PageTransitionEvent('pageshow',{persisted:true}))
  await t.waitFor(()=>assert.deepEqual(labels(),Array(6).fill('2 个平台已建稿')))
  assert.equal(scans.mock.callCount(),1)
  assert.equal(reads.mock.callCount(),0)
  assert.deepEqual(requests,[])
})

test('stopping one 51CTO wait is single-flight and leaves the other editor available',async t=>{
  const id='stop-wait'
  const {saveTask,show}=await setup(t,id)
  const waiting={state:'waitingEditor',lookupOnly:true,attempt:'active',message:'等待'}
  await saveTask({id,created:2,article:{id:'a',title:'核对任务',body:'正文',targets:['51cto','juejin']},
    '51cto':waiting,juejin:{state:'created',url:'https://juejin.cn/editor/drafts/123'}})
  let stopped=false
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='ctoCancelWait'){calls.push({message,reply});return}
    assert.equal(message.type,'deliveryStatus')
    reply({attempt:'active',result:stopped?{error:'请核对草稿箱'}:{waitForEditor:true,lookupOnly:true,error:'等待'}})
  }}}
  show('task')
  const button=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label)
  await t.waitFor(()=>assert.ok(button('停止等待')))
  button('停止等待').click()
  button('停止等待').click()
  await t.waitFor(()=>assert.ok(button('停止等待').disabled))
  assert.equal(calls.length,1)
  assert.equal(calls[0].message.lookupOnly,true)
  assert.equal(calls[0].message.attempt,'active')
  assert.equal(button('打开草稿编辑页').disabled,false)
  stopped=true
  calls[0].reply({cancelled:true})
  await t.waitFor(()=>assert.ok(!button('停止等待')))
  assert.equal(button('打开草稿编辑页').disabled,false)
})

test('history reads only pending receipts and stops polling once a late editor link arrives',async t=>{
  const {saveTask,show}=await setup(t,'pending-history')
  const calls=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    calls.push(message)
    reply({result:{url:'https://juejin.cn/editor/drafts/888'}})
  }}}
  await saveTask({id:'pending-history',created:2,
    article:{id:'b',title:'恢复草稿',body:'<p>正文</p>',targets:['juejin','csdn']},
    juejin:{state:'error',reason:'receipt',message:'等待回执'},
    csdn:{state:'created',url:'https://editor.csdn.net/md/?articleId=123'}})
  show('history')
  const status=()=>document.querySelector('.history-row .muted')?.textContent??''
  await t.waitFor(()=>assert.match(status(),/待核对|保存待确认/))
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.equal(status(),'2 个平台已建稿'))
  window.dispatchEvent(new window.Event('focus'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls.map(m=>[m.type,m.platform]),[['deliveryStatus','juejin']])
})

test('a late link replaces only its platform notice after independent checks, without submitting content',async t=>{
  const id='late-link'
  const {saveTask,show}=await setup(t,id)
  const calls=[]
  const targets=['juejin','csdn']
  let checking=false
  let saved=false
  window.chrome={runtime:{sendMessage(_,m,reply){
    calls.push(m)
    if(m.type==='capabilities'){
      checking=true
      return reply({platforms:targets,deliveryJobs:true,quietDelivery:true})
    }
    if(m.platform==='csdn')return reply({error:'连接暂时中断'})
    if(saved)return reply({result:{url:'https://juejin.cn/editor/drafts/888'}})
    if(checking){checking=false;return reply({progress:{percent:91,label:'保存中'}})}
    reply({unknown:true})
  }}}
  const error={state:'error',reason:'receipt',message:'未收到任务回执，请先核对平台草稿箱'}
  await saveTask({id,created:2,article:{id:'b',title:'恢复草稿',body:'<p>正文</p>',targets},juejin:error,csdn:error})
  show('task')
  const rows=()=>Array.from(document.querySelectorAll('.delivery-row'))
  await t.waitFor(()=>assert.equal(rows().length,2))
  document.querySelector('footer button').click()
  await t.waitFor(()=>assert.match(rows()[0].textContent,/文章编辑器会继续核对结果/))
  assert.match(rows()[1].textContent,/连接暂时中断/)
  assert.doesNotMatch(rows()[0].textContent,/未收到任务回执/)
  saved=true
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.match(rows()[0].textContent,/打开草稿编辑页/))
  assert.doesNotMatch(rows()[0].textContent,/继续核对|保存待确认/)
  assert.equal(rows()[0].querySelector('button').disabled,false)
  assert.match(rows()[1].textContent,/连接暂时中断/)
  assert.ok(calls.every(m=>['capabilities','deliveryStatus'].includes(m.type)&&!m.html&&!m.images))
})

test('cleanup selects across pages, reviews only those records and commits after explicit confirmation',async t=>{
  const {saveTask,show}=await setup(t,'unused')
  const {readHistoryPage}=await import('../../studio/src/tasks.ts')
  const article={id:'a',body:'<p>正文</p>',targets:['csdn']}
  for(let n=1;n<=8;n++)await saveTask({id:'c'+n,created:n,article:{...article,title:'已取消 '+n},cancelledAt:n+10})
  await saveTask({id:'active',created:9,article:{...article,title:'保留'},csdn:{state:'created',url:'saved'}})
  show('cleanup')
  const boxes=()=>Array.from(document.querySelectorAll('.cleanup-list input'))
  const click=text=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===text).click()
  await t.waitFor(()=>assert.equal(boxes().length,6))
  boxes()[1].click()
  click('下一页')
  await t.waitFor(()=>assert.equal(boxes().length,2))
  click('全选本页')
  await t.waitFor(()=>assert.ok(boxes().every(b=>b.checked)))
  click('清理所选记录')
  const review=()=>Array.from(document.querySelectorAll('.cleanup-review li span'),e=>e.textContent)
  await t.waitFor(()=>assert.deepEqual(review(),['已取消 7','已取消 2','已取消 1']))
  assert.equal((await readHistoryPage('cleanup')).total,9)
  click('返回选择')
  await t.waitFor(()=>assert.equal(boxes().length,2))
  click('取消本页选择')
  await t.waitFor(()=>assert.ok(boxes().every(b=>!b.checked)))
  click('清理所选记录')
  await t.waitFor(()=>assert.deepEqual(review(),['已取消 7']))
  click('确认删除')
  await t.waitFor(()=>assert.equal(location.hash,'#history'))
  const history=await readHistoryPage(1)
  assert.equal(history.total,8)
  assert.equal(history.rows[0].id,'active')
  assert.equal((await readHistoryPage(1,{query:'已取消 7'})).total,0)
})

test('history choice narrows an action to its actual destination',async t=>{
  const {saveTask,show}=await setup(t,'unused')
  const article={id:'a',body:'<p>正文</p>',targets:['csdn','tencent']}
  const login={state:'error',message:'请先登录'}
  const created={state:'created',url:'saved'}
  await saveTask({id:'a1',created:1,article:{...article,title:'甲'},csdn:login,tencent:created})
  await saveTask({id:'a2',created:2,article:{...article,title:'乙'},csdn:created,tencent:login})
  show('history')
  const rows=()=>Array.from(document.querySelectorAll('.history-row'))
  await t.waitFor(()=>assert.equal(rows().length,2))
  for(const [label,value] of [['按分发状态筛选','需登录'],['按目标平台筛选','CSDN']]){
    document.querySelector('button[aria-label="'+label+'"]').click()
    await t.waitFor(()=>assert.ok(document.querySelector('[role=option]')))
    Array.from(document.querySelectorAll('[role=option]')).find(b=>b.textContent===value).click()
    await t.waitFor(()=>assert.ok(!document.querySelector('[role=option]')))
    if(value==='需登录'){
      await t.waitFor(()=>assert.deepEqual(rows().map(row=>row.querySelectorAll('img').length),[1,1]))
      assert.deepEqual(rows().map(row=>row.querySelector('img').alt),['腾讯云开发者社区','CSDN'])
    }
  }
  await t.waitFor(()=>assert.equal(rows().length,1))
  assert.match(rows()[0].textContent,/甲.*需登录/)
})

test('personal drive retries a missing menu only once on explicit review, respecting cancellation and challenges',async t=>{
  await setup(t,'unused')
  const {scanAccounts}=await import('../../studio/src/accountChecks.ts')
  const missing={status:'unknown',reason:'unrecognized'}
  const replies=[],calls=[]
  window.chrome={runtime:{sendMessage(id,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:['feishu','x'],reviewPlatforms:['feishu','x']})
    calls.push(msg)
    reply(replies.shift())
  }}}
  for(const [platform,expected,...sequence] of [
    ['feishu','in',missing,{status:'in'}],
    ['feishu','unknown',missing,missing],
    ['feishu','unknown',{status:'unknown',reason:'blocked'}],
    ['feishu','unknown',{status:'unknown',reason:'verification'}],
    ['feishu','expired',{status:'expired'}],
    ['feishu','out',{status:'out'}],
    ['x','unknown',missing]
  ]){
    replies.push(...sequence)
    const updates=[]
    await scanAccounts([platform],new AbortController().signal,(id,r)=>updates.push([id,r.status]),'review')
    assert.deepEqual(updates,[[platform,expected]])
    assert.deepEqual(calls.splice(0),sequence.map(()=>({type:'reviewAccount',platform})))
    assert.equal(replies.length,0)
  }
  const controller=new AbortController()
  replies.push(missing)
  const updates=[]
  const pending=scanAccounts(['feishu'],controller.signal,(id,r)=>updates.push(r),'review')
  await t.waitFor(()=>assert.equal(calls.length,1))
  controller.abort()
  await pending
  assert.equal(calls.length,1)
  assert.deepEqual(updates,[])
})

test('account dialog checks all targets, filters, rechecks only the opened site and never distributes',async t=>{
  const {root}=await setup(t,'unused')
  const {createElement}=studio('react')
  const {AccountDialog}=await import('../../studio/src/AccountDialog.tsx')
  const ids=Object.keys((await import('../../studio/src/deliveryTargets.ts')).targets)
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  Object.defineProperty(document,'hidden',{configurable:true,value:false})
  t.after(()=>{delete document.hidden})
  const calls=[]
  let active=0,peak=0,old=false
  const status={juejin:'out',wechat:'expired',x:'unknown'}
  const csdnReturn=[]
  window.chrome={runtime:{sendMessage(id,msg,reply){
    if(msg.type==='capabilities')return reply(old?{version:'0.6.62'}:{accountPlatforms:ids,reviewPlatforms:['x','wechat','feishu','huawei']})
    calls.push(msg)
    if(msg.type==='reviewAccount')return reply({status:'unknown',reason:'blocked'})
    if(msg.type==='openAccountStates')return reply({states:{wechat:'in',x:'in'}})
    peak=Math.max(peak,++active)
    const state=msg.platform==='csdn'&&csdnReturn.length?csdnReturn.shift():status[msg.platform]||'in'
    setTimeout(()=>{active--;reply({status:state})},1)
  }}}
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'/_linkgo/feishu/status')
    return Response.json({status:'in'})
  })
  root.render(createElement(AccountDialog,{close:()=>{}}))
  const find=sel=>document.querySelector(sel)
  const names=()=>Array.from(document.querySelectorAll('.account-row'),el=>el.textContent)
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,/已登录 24 个/))
  assert.equal(names().length,27)
  assert.equal(calls.length,26)
  assert.ok(calls.every(m=>m.type==='accountStatus'))
  assert.ok(peak<=4)
  find('.account-filters button:nth-child(2)').click()
  await t.waitFor(()=>assert.equal(names().length,2))
  assert.match(names()[0],/微信公众号登录已过期/)
  const link=find('a[aria-label="登录稀土掘金"]')
  assert.equal(link.href,'https://juejin.cn/login')
  link.addEventListener('click',event=>event.preventDefault())
  link.click()
  status.juejin='in'
  window.dispatchEvent(new window.Event('focus'))
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,/已登录 25 个/))
  assert.equal(calls.length,27)
  assert.equal(calls.at(-1).platform,'juejin')
  assert.equal(names().length,1)
  status.csdn='unknown'
  find('.account-filters button:first-child').click()
  find('.account-foot .action-btn').click()
  await t.waitFor(()=>assert.ok(find('a[aria-label="登录CSDN"]')))
  const csdn=find('a[aria-label="登录CSDN"]')
  assert.equal(csdn.href,'https://passport.csdn.net/login')
  csdn.addEventListener('click',event=>event.preventDefault())
  // The first post-login probe must be inconclusive even if the test
  // runner polls calls before the simulated extension timer fires.
  csdnReturn.push('unknown','in')
  csdn.click()
  window.dispatchEvent(new window.Event('focus'))
  document.dispatchEvent(new window.Event('visibilitychange'))
  // Focus debounce (250 ms) plus first retry (850 ms) exceed the 1 s default.
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,/已登录 25 个/),{timeout:3500})
  assert.deepEqual(calls.slice(53).map(m=>m.platform),['csdn','csdn'])
  assert.match(find('.account-review').textContent,/1/)
  find('.account-review').click()
  await t.waitFor(()=>assert.ok(names().some(text=>text.includes('X平台拦截'))))
  assert.equal(find('.account-review'),null)
  assert.deepEqual(calls.slice(55),[{type:'reviewAccount',platform:'x'}])
  assert.equal(names().length,27)
  status.wechat='in'
  for(const value of [true,false]){
    Object.defineProperty(document,'hidden',{configurable:true,value})
    document.dispatchEvent(new window.Event('visibilitychange'))
  }
  await t.waitFor(()=>assert.match(find('.account-foot').textContent,/已登录 27 个/))
  assert.deepEqual(calls.slice(56),[{type:'openAccountStates',platforms:['wechat','x']},{type:'accountStatus',platform:'wechat'}])
  old=true
  find('.account-foot button').click()
  await t.waitFor(()=>assert.match(find('.account-error').textContent,/重新加载/))
  assert.equal(calls.length,58)
})

test('a CSDN challenge links to the official home and stays separate from login, even after checking again',async t=>{
  const {root}=await setup(t,'unused')
  const {createElement}=studio('react')
  const {AccountDialog}=await import('../../studio/src/AccountDialog.tsx')
  const proto=window.HTMLDialogElement.prototype
  proto.showModal=function(){this.open=true}
  proto.close=function(){this.open=false}
  t.after(()=>{delete proto.showModal;delete proto.close})
  let reviewed=false
  window.chrome={runtime:{sendMessage(_,msg,reply){
    if(msg.type==='capabilities')return reply({accountPlatforms:['csdn'],reviewPlatforms:['csdn']})
    if(msg.type==='reviewAccount')reviewed=true
    reply({status:'unknown',reason:reviewed?'verification':undefined})
  }}}
  t.mock.method(globalThis,'fetch',async()=>Response.json({status:'in'}))
  root.render(createElement(AccountDialog,{close:()=>{}}))
  const find=sel=>document.querySelector(sel)
  await t.waitFor(()=>assert.ok(find('.account-review')))
  find('.account-review').click()
  function verify(){
    assert.equal(find('a[aria-label="验证CSDN"]')?.href,'https://www.csdn.net/')
    assert.equal(find('a[aria-label="登录CSDN"]'),null)
    assert.equal(find('.account-review'),null)
    assert.match(find('.account-list').textContent,/CSDN需安全验证去验证/)
  }
  await t.waitFor(verify)
  find('.account-foot .action-btn').click()
  await t.waitFor(verify)
})

test('Markdown dialog previews a ZIP before writing and allows a new selection after invalid input',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {zipSync,strToU8}=studio('fflate')
  const {MarkdownImportDialog}=await import('../../studio/src/MarkdownImportDialog.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  const saved=[]
  const workspace={async importDraft(draft){saved.push(draft);return draft}}
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  root.render(createElement(MarkdownImportDialog,{workspace,onClose:()=>{},onSaved:()=>{}}))
  try{
    const picker=()=>document.querySelector('.markdown-import input[accept*=".zip"]')
    const choose=file=>{
      Object.defineProperty(picker(),'files',{configurable:true,value:[file]})
      picker().dispatchEvent(new window.Event('change',{bubbles:true}))
    }
    await t.waitFor(()=>assert.ok(picker()))
    choose(new File(['bad'],'损坏.zip'))
    await t.waitFor(()=>assert.ok(document.querySelector('.markdown-import [role=alert]')))
    assert.equal(saved.length,0)
    const slow=new File([zipSync({'原文.md':strToU8('旧正文'),'assets/file-1.mp4':new Uint8Array(2*1024*1024+5)},{level:0})],'大备份.zip')
    const gate=Promise.withResolvers()
    slow.slice=(...args)=>{
      const part=Blob.prototype.slice.call(slow,...args)
      if(part.size===5)part.arrayBuffer=async()=>{await gate.promise;return new ArrayBuffer(5)}
      return part
    }
    choose(slow)
    const status=()=>document.querySelector('.markdown-import [role=status]')
    await t.waitFor(()=>assert.match(status()?.textContent??'',/校验 ZIP 99%/))
    status().querySelector('button').click()
    await t.waitFor(()=>assert.ok(!status()))
    assert.equal(saved.length,0)
    const collection=zipSync({'甲/日志.md':strToU8('![原图](./图片/示例.png)'),'乙/日志.md':strToU8('![缺图](图片/示例.png)'),
      '甲/图片/示例.png':strToU8('only in first article')})
    choose(new File([collection],'文章集.zip'))
    const select=async name=>{
      const menu='.markdown-import [aria-haspopup=listbox]'
      await t.waitFor(()=>assert.ok(mount.querySelector(menu)))
      mount.querySelector(menu).click()
      await t.waitFor(()=>assert.equal(mount.querySelectorAll('[role=option]').length,2))
      Array.from(mount.querySelectorAll('[role=option]')).find(item=>item.textContent===name).click()
    }
    await select('文章集/乙/日志.md')
    await t.waitFor(()=>assert.match(mount.querySelector('[role=alert]')?.textContent??'',/乙\/图片\/示例.png/))
    assert.equal(mount.querySelector('.primary'),null)
    await select('文章集/甲/日志.md')
    await t.waitFor(()=>assert.match(mount.querySelector('.import-summary')?.textContent??'',/1 处配图 · 1 张本地图片/))
    assert.equal(saved.length,0)
    const zip=zipSync({'本地稿.md':strToU8('# 复测文章\n\n正文')},{level:0})
    choose(new File([zip],'备份.zip'))
    await t.waitFor(()=>assert.equal(document.querySelector('.import-summary strong')?.textContent,'复测文章',document.querySelector('.markdown-import')?.textContent))
    gate.resolve()
    await new Promise(resolve=>setTimeout(resolve,20))
    assert.equal(document.querySelector('.import-summary strong')?.textContent,'复测文章')
    assert.ok(!document.querySelector('.markdown-import [role=alert]'))
    assert.equal(saved.length,0)
    document.querySelector('.markdown-import .primary').click()
    await t.waitFor(()=>assert.equal(saved.length,1))
    assert.equal(saved[0].markdown,'正文')
    assert.deepEqual(saved[0].targets,[])
  }finally{root.unmount();mount.remove()}
})

test('one folder picker switches between Obsidian and regular articles without reading unselected documents',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {MarkdownImportDialog}=await import('../../studio/src/MarkdownImportDialog.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  t.after(()=>{root.unmount();mount.remove()})
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  root.render(createElement(MarkdownImportDialog,{workspace:{importDraft:()=>assert.fail()},onClose(){},onSaved:()=>assert.fail()}))
  await t.waitFor(()=>assert.ok(mount.querySelector('input[webkitdirectory]')))
  assert.deepEqual([...mount.querySelectorAll('.import-pickers button')].map(el=>el.textContent),['选择文件','选择文件夹'])
  assert.equal(mount.querySelectorAll('input[webkitdirectory]').length,1)
  const folder=mount.querySelector('input[webkitdirectory]')
  const entry=(name,data)=>{
    const file=new File([data],name.split('/').at(-1))
    Object.defineProperty(file,'webkitRelativePath',{value:'文库/'+name})
    return file
  }
  const word=entry('文章.docx','unused')
  word.arrayBuffer=()=>assert.fail('unselected document')
  const files=[word,entry('文章.html','<h1>网页</h1><p>普通正文</p>'),entry('说明.md','# 说明\n\n普通正文'),
    entry('子目录/札记.md','正文 [[笔记|链接]]\n\n![[图.png]]'),entry('素材/图.png','image'),entry('.trash/旧稿.md','隐藏')]
  Object.defineProperty(folder,'files',{value:files})
  folder.dispatchEvent(new window.Event('change',{bubbles:true}))
  const choose=async name=>{
    const choice=()=>mount.querySelector('[aria-label="选择要导入的文章"]')
    await t.waitFor(()=>assert.ok(choice()))
    choice().click()
    const options=()=>Array.from(mount.querySelectorAll('[role=option]'))
    await t.waitFor(()=>assert.equal(options().length,4))
    options().find(option=>option.textContent==='文库/'+name).click()
  }
  await choose('子目录/札记.md')
  await t.waitFor(()=>assert.match(mount.textContent,/1 处笔记链接已转为显示文字/))
  assert.match(mount.textContent,/1 处配图 · 1 张本地图片/)
  await choose('说明.md')
  await t.waitFor(()=>assert.equal(mount.querySelector('.import-summary strong')?.textContent,'说明'))
  assert.doesNotMatch(mount.textContent,/笔记链接/)
  assert.match(mount.textContent,/0 处配图/)
})

test('extracted article preview distinguishes the main article from Markdown attachments before saving',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {MarkdownImportDialog}=await import('../../studio/src/MarkdownImportDialog.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  t.after(()=>{root.unmount();mount.remove()})
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  root.render(createElement(MarkdownImportDialog,{workspace:{importDraft:()=>assert.fail()},onClose(){},onSaved:()=>assert.fail()}))
  const folder=()=>mount.querySelector('input[webkitdirectory]')
  await t.waitFor(()=>assert.ok(folder()))
  const entry=(name,data)=>{
    const file=new File([data],name.split('/').at(-1))
    Object.defineProperty(file,'webkitRelativePath',{value:'备份/'+name})
    return file
  }
  const files=[entry('assets/file-1.md','附件'),entry('cover.png','图片'),entry('assets/Thumbs.db','缓存'),
    entry('文章.md','# 主文档\n\n[笔记](assets/file-1.md)')]
  Object.defineProperty(folder(),'files',{value:files})
  folder().dispatchEvent(new window.Event('change',{bubbles:true}))
  await t.waitFor(()=>assert.match(mount.textContent,/含独立封面 · 1 个附件/))
  assert.equal(mount.querySelector('.import-summary strong').textContent,'主文档')
  assert.equal(mount.querySelector('[aria-label="选择要导入的文章"]'),null)
  assert.equal(mount.querySelector('button.primary').disabled,false)
})

test('lazy page reuses its preload and retries a failed chunk without resetting adjacent controls',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {deferredView}=await import('../../studio/src/deferredView.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount,{onCaughtError(){}})
  const first=Promise.withResolvers()
  let calls=0
  const View=deferredView('导入窗口',async()=>{
    if(++calls===1)return first.promise
    return ({label})=>createElement('p',{id:'ready'},label)
  })
  try{
    View.preload()
    View.preload()
    root.render(createElement('section',null,createElement('input',{id:'draft'}),createElement(View,{label:'稿件'})))
    await t.waitFor(()=>assert.ok(mount.querySelector('[role=status]')))
    mount.querySelector('#draft').value='正在编辑'
    first.reject(new Error('load failed'))
    await t.waitFor(()=>assert.ok(mount.querySelector('[role=alert]')))
    assert.equal(calls,1)
    mount.querySelector('button').click()
    await t.waitFor(()=>assert.equal(mount.querySelector('#ready')?.textContent,'稿件'))
    assert.equal(calls,2)
    assert.equal(mount.querySelector('#draft').value,'正在编辑')
  }finally{root.unmount();mount.remove()}
})

test('formula loading recovers on reconnect, uses the latest text and never retries a closed view',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {useFormulaPreview}=await import('../../studio/src/ArticleBody.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  let calls=0
  const load=async()=>{
    if(++calls!==2)throw new Error('offline')
    return {createFormulaRenderer:()=>body=>'已渲染 '+body}
  }
  function Preview({body}){return createElement('p',null,useFormulaPreview(body,load))}
  try{
    root.render(createElement(Preview,{body:'$x$'}))
    await t.waitFor(()=>assert.equal(calls,1))
    root.render(createElement(Preview,{body:'$x$ 更新'}))
    await t.waitFor(()=>assert.equal(mount.textContent,'$x$ 更新'))
    window.dispatchEvent(new window.Event('online'))
    await t.waitFor(()=>assert.equal(mount.textContent,'已渲染 $x$ 更新'))
    root.render(createElement(Preview,{key:'separate',body:'$y$'}))
    await t.waitFor(()=>assert.equal(calls,3))
  }finally{root.unmount();mount.remove()}
  window.dispatchEvent(new window.Event('online'))
  assert.equal(calls,3)
})

test('preview keeps edits through multiple supplemental font downloads',async t=>{
  await setup(t,'unused')
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {useFormulaPreview}=await import('../../studio/src/ArticleBody.tsx')
  const {GlyphsRequired}=await import('../../studio/src/formulaGlyphs.ts')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  const response=Promise.withResolvers()
  const second=Promise.withResolvers()
  let requested=0,available=false
  let styles=0,ready=false
  const fetchPaths=async()=>{requested++;await response.promise;available=true}
  const fetchStyles=async()=>{styles++;await second.promise;ready=true}
  const load=async()=>({createFormulaRenderer:()=>body=>{
    if(body.includes('rare')&&!available)throw new GlyphsRequired(fetchPaths)
    if(body.includes('style')&&!ready)throw new GlyphsRequired(fetchStyles)
    return '预览 '+body
  }})
  function Preview({body}){return createElement('p',null,useFormulaPreview(body,load))}
  try{
    root.render(createElement(Preview,{body:'$rare$'}))
    await t.waitFor(()=>assert.equal(requested,1))
    assert.equal(mount.textContent,'$rare$')
    root.render(createElement(Preview,{body:'改稿 $rare+style$'}))
    await t.waitFor(()=>assert.equal(mount.textContent,'改稿 $rare+style$'))
    response.resolve()
    await t.waitFor(()=>assert.equal(styles,1))
    assert.equal(mount.textContent,'改稿 $rare+style$')
    root.render(createElement(Preview,{body:'新稿 $rare+style$'}))
    await t.waitFor(()=>assert.equal(mount.textContent,'新稿 $rare+style$'))
    second.resolve()
    await t.waitFor(()=>assert.equal(mount.textContent,'预览 新稿 $rare+style$'))
    assert.equal(requested,1)
    assert.equal(styles,1)
  }finally{root.unmount();mount.remove()}
})

test('platform picker loads visible icons only and keeps selections while filtering',async t=>{
  await setup(t,'unused')
  const {createElement,useState}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {PlatformPicker}=await import('../../studio/src/PlatformPicker.tsx')
  const mount=document.body.appendChild(document.createElement('div'))
  const root=createRoot(mount)
  const observed=new Set()
  let enter
  window.IntersectionObserver=class{
    constructor(fn,options){
      assert.equal(options.root,mount.querySelector('.platforms'))
      enter=target=>fn([{target,isIntersecting:true}])
    }
    observe(el){observed.add(el)}
    unobserve(el){observed.delete(el)}
    disconnect(){observed.clear()}
  }
  function Picker(){
    const [targets,set]=useState([])
    return createElement(PlatformPicker,{targets,update:change=>set(change.targets)})
  }
  const search=value=>{
    const field=mount.querySelector('input[type=search]')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(field,value)
    field.dispatchEvent(new window.Event('input',{bubbles:true}))
  }
  try{
    root.render(createElement(Picker))
    await t.waitFor(()=>assert.ok(observed.size>1))
    const first=mount.querySelector('img')
    assert.equal(first.hasAttribute('src'),false)
    enter(first)
    assert.equal(first.getAttribute('src'),'/assets/platforms/wechat.svg')
    assert.equal(mount.querySelectorAll('img[src]').length,1)
    search('B站')
    await t.waitFor(()=>assert.equal(observed.size,1))
    const icon=mount.querySelector('img')
    enter(icon)
    assert.equal(icon.getAttribute('src'),'/assets/platforms/bilibili.svg')
    mount.querySelector('[type=checkbox]').click()
    search('无匹配xxx')
    await t.waitFor(()=>assert.match(mount.textContent,/未找到匹配的平台/))
    search('')
    await t.waitFor(()=>assert.match(mount.querySelector('input:checked').parentElement.textContent,/哔哩哔哩/))
    search('头条文章')
    await t.waitFor(()=>assert.equal(mount.querySelector('.platforms').textContent,'微博'))
    delete window.IntersectionObserver
    search('')
    await t.waitFor(()=>assert.equal(mount.querySelectorAll('img:not([src])').length,0))
    assert.equal(observed.size,0)
  }finally{root.unmount();mount.remove();delete window.IntersectionObserver}
})
