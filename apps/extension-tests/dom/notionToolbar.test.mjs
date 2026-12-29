import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {notionPage,notionRequest,connectNotion} from '../../extension/notionBridge.js'
import {importMessage} from '../../extension/sourceTransfer.js'
import {importNotionImage} from '../../extension/notionImage.js'

const id='ab'.repeat(16), origin='https://app.notion.com'
const url=origin+'/p/author/CoRL-'+id
const studio='http://127.0.0.1:5176'
const source={platform:'notion',url:'https://www.notion.so/'+id}
const captureScript=readFileSync(new URL('../../extension/notionCapture.js',import.meta.url),'utf8')
const ui=new JSDOM('',{url:studio})
for(const key of ['window','document','NodeFilter','Node','HTMLElement','Element','DOMParser'])globalThis[key]=ui.window[key]
const hooks=registerHooks({resolve(name,context,next){
  if(context.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',context)
  return next(name,context)
}})
const {prepareNotion}=await import('../../studio/src/notionImport.ts')
const {joinNotionCode,readableNotionDraft}=await import('../../studio/src/notionParagraphs.ts')
const {historyMatcher}=await import('../../studio/src/tasks.ts')
const {platforms}=await import('../../studio/src/data.ts')
const {isTarget}=await import('../../studio/src/deliveryTargets.ts')
after(()=>{ui.window.close();hooks.deregister()})

test('Notion capture handlers cannot redirect toolbar edits to the article',async t=>{
  const extension=file=>readFileSync(new URL('../../extension/'+file,import.meta.url),'utf8')
  const script=JSON.parse(extension('manifest.json')).content_scripts.find(entry=>entry.js.includes('notionToolbar.js'))
  assert.equal(script.run_at,'document_start')
  const roots=[],seen=[],requests=[]
  const page=new JSDOM('<header class="notion-topbar"><button>分享</button></header><main contenteditable="true">原文</main>',{
    url,runScripts:'outside-only',beforeParse(win){
      const attach=win.Element.prototype.attachShadow
      win.Element.prototype.attachShadow=function(opts){
        const root=attach.call(this,opts)
        roots.push(root)
        return root
      }
      win.CSSStyleSheet.prototype.replaceSync??=()=>{}
      win.chrome={runtime:{id:'test',onMessage:{addListener(){}},async sendMessage(msg){
        requests.push(msg)
        return {rows:[['csdn','CSDN',''],['juejin','掘金','']],selected:['csdn'],ticket:'test'}
      }}}
      win.notionDocument={current:()=>({id}),read:async()=>({title:'测试',html:win.document.querySelector('main').innerHTML})}
      win.eval(extension('notionToolbar.js'))
      // Simulate host shortcuts and clipboard handlers registered during page boot.
      for(const type of ['keydown','keyup','copy','cut','paste','beforeinput','compositionstart','compositionend']){
        win.addEventListener(type,event=>{
          seen.push(type)
          event.preventDefault()
          if(type==='paste')win.document.querySelector('main').append('误粘贴')
        },true)
      }
      win.document.addEventListener('input',()=>seen.push('input'))
    }
  })
  const win=page.window
  t.after(()=>win.close())
  await new Promise(resolve=>win.addEventListener('load',resolve,{once:true}))
  const [bar,panel]=roots,body=win.document.querySelector('main')
  const click=node=>node.onclick({isTrusted:true})
  const open=async()=>{
    await click(bar.querySelector('button'))
    await click([...panel.querySelectorAll('button')].find(node=>node.textContent==='一键分发'))
    return panel.querySelector('textarea')
  }
  const dispatch=(node,type,init={})=>{
    const Event=type.startsWith('key')?win.KeyboardEvent:win.Event
    return node.dispatchEvent(new Event(type,{bubbles:true,composed:true,cancelable:true,...init}))
  }
  function paste(field,text){
    assert.ok(dispatch(field,'paste'))
    assert.ok(dispatch(field,'beforeinput'))
    // jsdom does not implement native clipboard insertion.
    field.setRangeText(text,field.selectionStart,field.selectionEnd,'end')
    dispatch(field,'input')
  }
  body.focus()
  const intro=await open()
  await click(panel.querySelector('[aria-expanded]'))
  assert.equal(panel.activeElement,intro)
  assert.ok(dispatch(intro,'keydown',{key:'v',ctrlKey:true}))
  paste(intro,'开头 原简介 末尾')
  dispatch(intro,'keyup',{key:'v',ctrlKey:true})
  intro.setSelectionRange(3,6)
  paste(intro,'新简介\n第二行')
  for(const type of ['copy','cut','compositionstart','compositionend'])assert.ok(dispatch(intro,type))
  const search=panel.querySelector('input[aria-label="搜索平台"]')
  search.focus()
  paste(search,'掘金')
  assert.equal(panel.querySelectorAll('.row').length,1)
  dispatch(search,'keydown',{key:'Escape'})
  const restored=await open()
  assert.equal(restored.value,'开头 新简介\n第二行 末尾')
  await click(panel.querySelector('.primary'))
  const {article}=requests.at(-1)
  assert.equal(article.excerpt,restored.value)
  assert.equal(article.html,'原文')
  assert.deepEqual(seen,[])
  body.focus()
  assert.equal(dispatch(body,'paste'),false)
  assert.deepEqual(seen,['paste'])
})

test('Notion keeps page summaries separate, restores drag position and selects an embedded cover without touching the host',async t=>{
  const roots=[],stored={notionTargets:['csdn','retired']},sent=[]
  const win=new JSDOM('<header class="notion-topbar"><button>分享</button></header><main><div class="notion-image-block"><img src="/image/a"><img src="/image/a"></div></main>',
    {url,runScripts:'outside-only'}).window
  t.after(()=>win.close())
  let page=id
  const main=win.document.querySelector('main'),original=main.innerHTML
  const attach=win.Element.prototype.attachShadow
  win.Element.prototype.attachShadow=function(init){
    const root=attach.call(this,init)
    roots.push(root)
    return root
  }
  win.CSSStyleSheet.prototype.replaceSync??=()=>{}
  win.chrome={storage:{local:{get:async()=>stored,set:async obj=>Object.assign(stored,obj)}},
    runtime:{id:'test',onMessage:{addListener(){}},async sendMessage(message){
      if(message.action==='catalog')return {selected:stored.notionTargets,rows:[['csdn','CSDN',''],['bilibili','哔哩哔哩','']]}
      sent.push(message)
      return {ticket:'one'}
    }}}
  win.notionDocument={current:()=>({id:page,root:main}),read:async()=>({html:main.innerHTML,title:'示例'})}
  win.eval(readFileSync(new URL('../../extension/notionToolbar.js',import.meta.url),'utf8'))
  await new Promise(resolve=>win.addEventListener('load',resolve,{once:true}))
  const [bar,root]=roots
  const press=el=>el.onclick({isTrusted:true})
  async function open(){
    await press(bar.querySelector('button'))
    await press([...root.querySelectorAll('button')].find(el=>el.textContent==='一键分发'))
    return root.querySelector('textarea')
  }
  const intro=await open()
  const sheet=root.querySelector('.sheet')
  sheet.setPointerCapture=()=>{}
  for(const [type,x,y] of [['pointerdown',20,10],['pointermove',174,120],['pointerup',174,120]]){
    const e=new win.MouseEvent(type,{bubbles:true,clientX:x,clientY:y})
    Object.defineProperty(e,'pointerId',{value:1})
    sheet.querySelector('header').dispatchEvent(e)
  }
  assert.equal(stored.notionPanelPosition.left,154)
  intro.value='甲页专属简介'
  intro.oninput()
  assert.equal(root.querySelectorAll('input:checked').length,1)
  const search=root.querySelector('.search input')
  search.value='B站'
  search.oninput()
  assert.equal(root.querySelectorAll('.row').length,1)
  root.querySelector('.row input').click()
  await press(root.querySelector('.tools button'))
  assert.equal(root.querySelectorAll('.row').length,2)
  assert.deepEqual([...stored.notionTargets],['csdn','bilibili'])
  page='d'.repeat(32)
  win.dispatchEvent(new win.Event('popstate'))
  assert.equal((await open()).value,'')
  await press(root.querySelector('.tools button:last-child'))
  assert.equal(root.querySelector('.primary').disabled,true)
  assert.equal(stored.notionTargets.length,0)
  page=id
  win.dispatchEvent(new win.Event('popstate'))
  assert.equal((await open()).value,'甲页专属简介')
  assert.equal(root.host.style.left,'154px')
  await press([...root.querySelectorAll('.cover button')].find(el=>el.textContent==='从正文选'))
  assert.equal(root.querySelectorAll('.gallery img').length,1)
  await press(root.querySelector('.gallery button'))
  root.querySelector('.row input').click()
  await press(root.querySelector('.primary'))
  assert.equal(sent.length,1)
  assert.equal(sent[0].article.cover,origin+'/image/a')
  assert.equal(sent[0].article.excerpt,'甲页专属简介')
  assert.equal(original,main.innerHTML)
})

function capture(body){
  const page=new JSDOM('<aside>不得导入</aside><main><img class="notion-page-cover" src="/image/cover"><div class="notion-page-block" data-block-id="'+id+'"><h1>测试标题</h1></div><div class="notion-page-content">'+body+'</div></main>',{url,runScripts:'outside-only'})
  const win=page.window
  try{
    const el=win.document.querySelector('.notion-page-content')
    el.getClientRects=()=>[{}]
    const original=el.innerHTML
    const doc=win.eval(captureScript+'\nnotionDocument')
    const article=doc.capture(doc.current())
    assert.equal(el.innerHTML,original)
    win.history.pushState({},'','/p/author/'+('e'.repeat(32)))
    assert.equal(doc.current(),undefined)
    return {...article,targets:['csdn','juejin'],source,excerpt:'摘要'}
  }finally{win.close()}
}

test('Notion extracts the current page only and localizes cover and repeated media before converting Markdown',async()=>{
  const img='<div class="notion-image-block"><img src="/image/x?signature=secret"></div>'
  const article=capture('<div class="notion-sub_header-block"><div contenteditable="true">小节</div></div>'+
    '<p>正文<span class="katex"><math><annotation encoding="application/x-tex">x_i</annotation></math><span aria-hidden="true">duplicate</span></span>结束</p>'+
    img+'<div class="notion-code-block" data-language="python"><div contenteditable="true">if True:<br>    run()</div><button>复制</button></div>'+
    '<div class="notion-quote-block">引用</div><a href="/target">超链接</a>'+img)
  // A Notion page banner is not an article cover. Only the selected file travels.
  assert.equal(article.cover,undefined)
  article.cover='data:image/png;base64,YWJj'
  const urls=[]
  const draft=await prepareNotion(article,'a',new Map(),()=>{},new AbortController().signal,
    async url=>{urls.push(url);return new Blob([url],{type:'image/png'})},
    async file=>'/_linkgo/files/image/'+(file.name.includes('封面')?'abc':'def'))
  assert.equal(urls.length,2)
  assert.ok(urls.includes(article.cover))
  assert.ok(!urls.some(url=>url.includes('/image/cover')))
  assert.equal(draft.cover,'/_linkgo/files/image/abc')
  assert.equal(draft.excerpt,'摘要')
  assert.deepEqual(draft.targets,article.targets)
  assert.match(draft.body,/<h2>小节<\/h2>/)
  assert.match(draft.markdown,/正文\$x_i\$结束/)
  assert.match(draft.markdown,/python\nif True:\n    run\(\)/)
  assert.match(draft.markdown,/https:\/\/app.notion.com\/target/)
  assert.match(draft.body,/<blockquote>/)
  assert.doesNotMatch(JSON.stringify(draft),/secret|duplicate|不得导入|复制/)
  assert.equal(draft.body.match(/image\/def/g).length,2)
})

test('Notion web import ignores empty mirrors of the same block, keeping numbered steps, code and images',async()=>{
  const step=(id,label)=>'<div class="notion-numbered_list-block" data-block-id="'+id+'">'+
    '<div><div><div><div contenteditable="false"><span></span></div><div>'+
    '<div><div contenteditable="true"><div><span>'+label+'</span></div></div><div></div></div>'+
    '<div class="notion-numbered_list-block" data-block-id="'+id+'"></div></div></div></div></div></div>'
  const article=capture('<div class="notion-quote-block" data-block-id="intro"><p>导读</p>'+
    '<div data-block-id="intro" class="notion-quote-block"></div></div>'+
    '<h3>三个步骤</h3>'+step('a','安装')+step('b','生成 <code>workflow.py</code>')+step('c','核对结果')+
    '<hr><h2>下一节</h2><div class="notion-image-block"><img src="/image/graph"></div><p><i>图注</i></p>')
  const draft=await prepareNotion(article,'steps',new Map(),()=>{},new AbortController().signal,
    async()=>new Blob(['img'],{type:'image/png'}),async()=>'/_linkgo/files/image/abc')
  const doc=document.createElement('template')
  doc.innerHTML=draft.body
  assert.equal(doc.content.querySelectorAll('blockquote').length,1)
  assert.equal(doc.content.querySelectorAll('ol').length,1)
  assert.deepEqual([...doc.content.querySelectorAll('ol > li')].map(el=>el.textContent.trim()),['安装','生成 workflow.py','核对结果'])
  assert.equal(doc.content.querySelector('li code').textContent,'workflow.py')
  assert.equal(doc.content.querySelector('h2').textContent,'下一节')
  assert.equal(doc.content.querySelector('img').getAttribute('src'),'/_linkgo/files/image/abc')
  assert.equal(doc.content.querySelector('em').textContent,'图注')
})

test('Notion clipboard keeps actual nested lists and nonempty descendants, including repeated block IDs',async()=>{
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const item=(id,body)=>'<div class="notion-bulleted-list-block" data-block-id="'+id+'">'+body+'</div>'
  const html=item('top','正文'+item('child','子项'+item('child','\u200b'))+item('top','另一项'))+item('next','末项')
  const work=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files:[]})
  const result=await work(new AbortController().signal,()=>{})
  const doc=document.createElement('template')
  doc.innerHTML=renderMarkdown(result.source,new Map())
  assert.deepEqual([...doc.content.querySelectorAll('li > ul > li')].map(el=>el.textContent.trim()),['子项','另一项'])
  assert.equal(doc.content.querySelectorAll('li').length,4)
  assert.equal(doc.content.textContent.replace(/\s/g,''),'正文子项另一项末项')
})

test('a different empty list still fails verification and identifies the location without leaking text',async()=>{
  const article=capture('<div class="notion-numbered_list-block" data-block-id="a">私密段落'+
    '<div class="notion-numbered_list-block" data-block-id="b"></div></div>')
  await assert.rejects(prepareNotion(article,'invalid',new Map(),()=>{},new AbortController().signal),error=>{
    assert.match(error.message,/第 2 个有序列表未能完整还原/)
    assert.doesNotMatch(error.message,/私密段落/)
    return true
  })
})

test('Notion import keeps literal HTML and repeated labels with separate link destinations',async()=>{
  const article=capture('<p>示例 &lt;table&gt;保留&lt;/table&gt;，<a href="/a">原文</a>、<a href="/b">原文</a></p>')
  const draft=await prepareNotion(article,'literal',new Map(),()=>{},new AbortController().signal)
  const doc=ui.window.document.createElement('template')
  doc.innerHTML=draft.body
  assert.equal(doc.content.textContent.trim(),'示例 <table>保留</table>，原文、原文')
  assert.deepEqual([...doc.content.querySelectorAll('a')].map(a=>a.href),[origin+'/a',origin+'/b'])
  assert.equal(doc.content.querySelector('table'),null)
})

test('Notion attribute-only equations survive capture and paste with no plain text fallback',async()=>{
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  for(const field of ['data-formula','data-tex','data-latex']){
    const html='<div class="notion-equation-block" '+field+'="x_i^2"></div>'
    const paste=notionPaste({types:['text/html'],getData:type=>type==='text/html'?html:'',files:[]})
    assert.equal(typeof paste,'function')
    assert.equal((await paste(new AbortController().signal,()=>{})).source.trim(),'$$x_i^2$$')
    const draft=await prepareNotion(capture(html),'formula-only',new Map(),()=>{},new AbortController().signal)
    assert.equal(draft.markdown.trim(),'$$x_i^2$$')
  }
})

test('inline Notion equation controls retain their TeX exactly once alongside independent display blocks',async()=>{
  const html='<div class="notion-text-block">前文<div role="button" style="display:inline-block" data-tex="a_i">占位</div>后文</div>'+
    '<div class="notion-equation-block"><span data-formula="z=1"></span></div>'
  const draft=await prepareNotion(capture(html),'formula-controls',new Map(),()=>{},new AbortController().signal)
  assert.equal(draft.markdown.trim(),'前文$a_i$后文\n\n$$z=1$$')
  assert.throws(()=>capture('<p>前文</p><div class="notion-equation-block"><span data-tex="  "></span></div>'),/公式尚未加载/)
})

test('Notion retains presentation MathML, alternate nonempty TeX fields and formula buttons',async()=>{
  const html='<div class="notion-equation-block"><span class="katex"><math><mfrac><mi>a</mi><mi>b</mi></mfrac></math></span></div>'+
    '<p>前<button data-formula="  " data-tex="a_i">显示值</button>后<button>编辑</button></p>'+
    '<div class="notion-equation-block"><math alttext="x_2"></math></div>'
  const expected='$$\\frac{a}{b}$$\n\n前$a_i$后\n\n$$x_2$$'
  const draft=await prepareNotion(capture(html),'formula-primary',new Map(),()=>{},new AbortController().signal)
  assert.equal(draft.markdown.trim(),expected)
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  const work=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files:[]})
  assert.equal((await work(new AbortController().signal,()=>{})).source.trim(),expected)
})

test('Notion keeps a multiline bias variance equation as one display expression through distribution',async()=>{
  const tex=String.raw`\mathbb{E}_{D,\epsilon}\!\left[(y-\hat f_D(x))^2\mid x\right]
=
\underbrace{(m(x)-g(x))^2}_{\text{偏差平方}}
+
\underbrace{\mathbb{E}_D[(\hat f_D(x)-m(x))^2]}_{\text{方差}}
+
\underbrace{\sigma^2(x)}_{\text{不可约噪声}}`
  const article=capture('<p>推导开始</p><div class="notion-equation-block"><span class="katex"><math><annotation encoding="application/x-tex">'+tex+'</annotation></math><span aria-hidden="true">duplicate</span></span></div><p>推导结束</p>')
  const draft=await prepareNotion(article,'disp',new Map(),()=>{},new AbortController().signal)
  const doc=ui.window.document.createElement('template')
  doc.innerHTML=draft.body
  assert.equal(doc.content.querySelector('.article-formula')?.textContent,'$$'+tex+'$$',draft.body)
  assert.equal(doc.content.querySelector('li,h1,em'),null)
  assert.ok(draft.markdown.includes('$$'+tex+'$$'))
  const {taskBodies}=await import('../../studio/src/sendDraft.ts')
  const {renderedMathMarkdown,distributionMarkdown,renderMarkdown}=await import('../../studio/src/markdown.ts')
  // Old imports can retain broken HTML alongside an intact Markdown source.
  const prepare=taskBodies({...draft,body:'<h1>旧缓存</h1>'})
  const raw=await prepare()
  assert.equal(distributionMarkdown(draft.markdown,raw),draft.markdown)
  for(const target of ['wechat','primebot','oschina']){
    const body=await prepare(target)
    doc.innerHTML=body
    assert.equal(doc.content.querySelectorAll('img.math-display').length,1)
    const svg=decodeURIComponent(doc.content.querySelector('img').getAttribute('src').split(',')[1])
    for(const label of ['偏差平方','方差','不可约噪声'])assert.ok(svg.replace(/<[^>]+>/g,'').includes(label),label)
    assert.doesNotMatch(doc.content.textContent,/旧缓存|underbrace|mathbb|\$\$/)
    if(target==='oschina'){
      doc.content.querySelector('img').setAttribute('src','linkgoasset1')
      const md=renderedMathMarkdown(draft.markdown,doc.innerHTML)
      assert.match(md,/!\[数学公式\]\(linkgoasset1\)/)
      assert.doesNotMatch(md,/underbrace|mathbb|\$\$/)
    }
  }
  const mixed=['普通标题','===','','记 $x_i$ 和 $y$。','','$$x_i^2$$','',draft.markdown,'','~~~tex',tex,'~~~'].join('\n')
  const prepared=await taskBodies({...draft,markdown:mixed})('markdown')
  doc.innerHTML=prepared
  assert.equal(doc.content.querySelector('h1').textContent,'普通标题')
  assert.equal(doc.content.querySelectorAll('img.math-display').length,1)
  doc.content.querySelector('img').setAttribute('src','linkgoasset2')
  assert.equal(renderedMathMarkdown(mixed,doc.innerHTML),mixed.replace('$$'+tex+'$$','![数学公式](linkgoasset2)'))
  for(const [left,right] of [['$$','$$'],['\\[','\\]']]){
    const formula=left+'\n'+tex+'\n'+right
    const text=['前段',formula,'后段','','~~~tex',formula,'~~~'].join('\n')
    doc.innerHTML=renderMarkdown(text,new Map())
    assert.equal(doc.content.querySelectorAll('.article-formula').length,1)
    assert.equal(doc.content.querySelector('.article-formula').textContent,formula)
    assert.equal(doc.content.querySelector('pre').textContent.trim(),formula)
    assert.equal(doc.content.querySelector('li,h1,em'),null)
  }
})

test('Notion inline wrappers stay in the sentence and preserve actual code blocks',async()=>{
  const article=capture('<div class="notion-text-block"><div contenteditable="true">拼成 <div style="display:inline"><code>J</code></div> 和 <div style="display:inline-block;font-family:monospace">error</div>。</div></div>'+
    '<div class="notion-code-block"><pre>if x:\n    return 1</pre></div>')
  const draft=await prepareNotion(article,'a',new Map(),()=>{},new AbortController().signal)
  assert.match(draft.body,/<p>拼成 <code>J<\/code> 和 <code>error<\/code>。<\/p>/)
  assert.match(draft.body,/<pre><code>if x:\n    return 1<\/code><\/pre>/)
})

test('previous Notion captures restore fragmented inline identifiers without joining fences, images or complete paragraphs',()=>{
  const raw=['拼成','`J`','和','`error`','。合并到','`lower`','、','`upper`','，','`gap_jac`','与','`distance`','分别表示距离。'].join('\n\n')
  const joined=joinNotionCode(raw)
  assert.equal(joined,'拼成 `J` 和 `error`。合并到 `lower`、`upper`，`gap_jac` 与 `distance` 分别表示距离。')
  assert.equal(joinNotionCode(joined),joined)
  const original={markdown:raw,body:'<p>原文</p>',source:{platform:'notion'}}
  const restored=readableNotionDraft(original)
  assert.equal(restored.markdown,joined)
  assert.match(restored.body,/<p>拼成 <code>J<\/code> 和 <code>error<\/code>。/)
  assert.equal(original.markdown,raw)
  assert.equal(original.body,'<p>原文</p>')
  const other={...original,source:{platform:'markdown'}}
  assert.equal(readableNotionDraft(other),other)
  for(const text of ['~~~py\n'+raw+'\n~~~','段落。\n\n`code`\n\n下一段','## 标题\n\n`code`\n\n下一段','前文\n\n`code`\n\n![](a.png)','第一行  \n`code`\n第二行']){
    assert.equal(joinNotionCode(text),text)
  }
})

test('missing image, unresolved content, bad target and page mismatch stop Notion distribution',async()=>{
  assert.throws(()=>capture('<div class="notion-image-block"></div>'),/配图/)
  assert.throws(()=>capture('<div class="notion-toggle-block"><div aria-expanded="false"></div></div>'),/展开/)
  const article=capture('<p>开始</p><img src="/image/test">')
  const options=['temp',new Map(),()=>{},new AbortController().signal,async()=>{throw Error()}]
  await assert.rejects(prepareNotion({...article,cover:''},...options),/第 1 张图片/)
  await assert.rejects(prepareNotion({...article,targets:['unknown']},...options),/无效/)
  assert.equal(notionPage('https://app.notion.com.invalid/'+id),undefined)
  assert.equal(notionPage(origin+'/library?p='+id),id)
  assert.equal(historyMatcher({notionPage:id})({notionPage:id}),true)
  assert.equal(historyMatcher({notionPage:id})({notionPage:'b'.repeat(32)}),false)
})

function virtualPage(t,render=(line)=>line){
  const {window:win}=new JSDOM('<main style="overflow-y:auto"><h1>长文</h1><div class="notion-page-content"></div></main>',{url,runScripts:'outside-only'})
  t.after(()=>win.close())
  const root=win.document.querySelector('.notion-page-content'),scroll=root.parentElement
  root.getClientRects=()=>[{}]
  win.setTimeout=cb=>queueMicrotask(cb)
  const lines=['<p>开头</p>','<p>同一句</p>','<p>同一句</p>',
    '<div class="notion-image-block"><img src="/image/a"></div>',
    '<div class="notion-code-block"><pre>const n=1</pre></div>',
    '<div data-block-id="inner"><table><tr><td>表格</td></tr></table></div>',
    '<div class="notion-equation-block"><span data-tex="x_i"></span></div>',
    '<h3>结论</h3>','<p>最后一段</p>']
  let top=0
  Object.defineProperties(scroll,{
    clientHeight:{value:300},scrollHeight:{value:1100},
    scrollTop:{get:()=>top,set:value=>{
      top=Math.min(800,value)
      const start=Math.floor(top/125)
      root.innerHTML=lines.slice(start,start+3).map((line,i)=>'<div data-block-id="'+(start+i)+'">'+render(line,start+i,top)+'</div>').join('')
    }}
  })
  scroll.scrollTop=425
  const api=win.eval(captureScript+'\nnotionDocument')
  const controller=new AbortController()
  return {win,scroll,controller,read:report=>api.read(api.current(),controller.signal,report)}
}

test('Notion joins recycled blocks once, preserves repeated text, nested content and scroll position',async t=>{
  const {scroll,read}=virtualPage(t)
  const progress=[]
  const {html,count}=await read(value=>progress.push(value))
  assert.equal(count,1)
  assert.equal(html.match(/同一句/g).length,2)
  assert.match(html,/开头.*同一句.*同一句.*image\/a.*const n=1.*表格.*x_i.*结论.*最后一段/)
  assert.equal(html.match(/表格/g).length,1)
  assert.equal(scroll.scrollTop,425)
  assert.equal(progress.at(-1),99)
})

test('a recycled paragraph keeps inline equations that finish loading after its first appearance',async t=>{
  const {read}=virtualPage(t,(line,index,top)=>index===1?
    '<p>从<span data-tex="a"></span>到'+(top?'<span data-tex="b_i"></span>':'')+'结束</p>':line)
  const {html}=await read(()=>{})
  assert.match(html,/从<span data-tex="a"><\/span>到<span data-tex="b_i"><\/span>结束/)
})

test('Notion stops on cancellation, page switches, and skipped sections',async t=>{
  const first=virtualPage(t)
  await assert.rejects(first.read(()=>first.controller.abort()),{name:'AbortError'})
  assert.equal(first.scroll.scrollTop,425)
  const second=virtualPage(t)
  await assert.rejects(second.read(()=>second.win.history.pushState({},'','/p/'+('e'.repeat(32)))),/切换/)
  assert.notEqual(second.scroll.scrollTop,425)
  const third=virtualPage(t)
  await assert.rejects(third.read(()=>{third.scroll.querySelector('.notion-page-content').replaceChildren()
    third.win.setTimeout=cb=>queueMicrotask(()=>{third.scroll.scrollTop=800;cb()})
  }),/连续/)
  assert.equal(third.scroll.scrollTop,425)
})

test('recycled Notion image blocks can follow the Notion media redirect only',async t=>{
  const worker={tabs:{query:async()=>[]}}
  globalThis.chrome=worker
  globalThis.FileReader=class{
    async readAsDataURL(blob){this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const media='https://img.notionusercontent.com/file'
  let destination=media
  const opts=[]
  t.mock.method(globalThis,'fetch',async(address,init)=>{
    opts.push([init.credentials,init.redirect])
    return Object.defineProperties(new Response('abc',{headers:{'content-type':'image/png'}}),{
      redirected:{value:address.href!==destination},url:{value:destination}
    })
  })
  const link=origin+'/image/file'
  assert.equal((await importNotionImage(link,id)).data,'data:image/png;base64,YWJj')
  assert.equal((await importNotionImage(media,id)).data,'data:image/png;base64,YWJj')
  assert.deepEqual(opts,[['include','follow'],['omit','error']])
  destination=media.replace('.com/','.com.invalid/')
  await assert.rejects(importNotionImage(link,id),/无法读取/)
  await assert.rejects(importNotionImage(destination,id),/无法读取/)
  assert.equal(opts.length,3)
})

test('the packaged selection exactly matches enabled workbench platforms in order',()=>{
  const list=JSON.parse(readFileSync(new URL('../../extension/notionPlatforms.json',import.meta.url),'utf8'))
  assert.deepEqual(list.map(([id,name])=>[id,name]),platforms.filter(([id])=>isTarget(id)).map(([id,name])=>[id,name]))
  for(const [,,logo] of list)assert.match(logo,/^data:image\/[\w+-]+;base64,/)
})

test('Notion SPA handoff uses the live URL, an inactive tab, and a tab-bound one-use ticket',async t=>{
  const data={},events=[]
  const sender={url:origin+'/home',origin,tab:{id:14}}
  const session={get:async key=>key?{[key]:data[key]}:data,set:async row=>Object.assign(data,row),remove:async key=>delete data[key]}
  globalThis.chrome={runtime:{getURL:name=>name},storage:{local:session,session},tabs:{
    get:async()=>({url}),create:async()=>({id:16}),update:async(id,options)=>events.push([id,options]),
    sendMessage:async(id,m)=>events.push([id,m])
  }}
  t.after(()=>{delete globalThis.chrome})
  t.mock.method(globalThis,'fetch',async()=>({json:async()=>[['juejin','稀土掘金']]}))
  const send={action:'import',page:id,article:{title:'不放进地址',html:'<p>模拟</p>',count:0,targets:['juejin']}}
  await assert.rejects(notionRequest({...send,page:'a'.repeat(32)},sender),/切换/)
  const {ticket}=await notionRequest(send,sender)
  assert.deepEqual(events,[[16,{active:false,url:studio+'/#import/'+ticket}]])
  const work={tab:{id:16},frameId:0,origin:studio}
  const read={type:'readArticle',ticket}
  assert.ok((await importMessage(read,{...work,tab:{id:17}})).error)
  assert.deepEqual((await importMessage(read,work)).article.source,source)
  await importMessage({type:'articleImported',ticket},work)
  assert.ok((await importMessage(read,work)).error)
  let notify
  connectNotion({sender:work,name:'linkgo-notion:'+ticket,onMessage:{addListener:fn=>notify=fn},
    onDisconnect:{addListener:()=>{}},postMessage:message=>events.push(message)})
  await notify({percent:50})
  assert.equal(events.at(-1)[0],14)
  assert.equal(events.at(-1)[1].status.percent,50)
  const open={action:'open',page:id,ticket,platform:'juejin'}
  await assert.rejects(notionRequest(open,{...sender,tab:{id:20}}))
  await assert.rejects(notionRequest({...open,platform:'csdn'},sender))
  await notionRequest(open,sender)
  assert.deepEqual(events.at(-1),{platform:'juejin'})
})

function numberedBlock(key,n,label,nested=''){
  return '<div class="notion-numbered_list-block" data-block-id="'+key+'"><div><div contenteditable="false" aria-hidden="true">'+n+'.</div>'+
    '<div><div contenteditable="true">'+label+'</div>'+nested+'</div></div></div>'
}

for(const via of ['toolbar','paste']){
  async function notionSelection(html){
    if(via==='toolbar')return (await prepareNotion(capture(html),'list',new Map(),()=>{},new AbortController().signal)).markdown
    const {notionPaste}=await import('../../studio/src/notionPaste.ts')
    const paste=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files:[]})
    return (await paste(new AbortController().signal,()=>{})).source
  }

  test('Notion '+via+' retains the visible first ordinal of a selection, numbered children and a later restart',async()=>{
    const {renderMarkdown}=await import('../../studio/src/markdown.ts')
    const child=numberedBlock('sub1',7,'子项一')+numberedBlock('sub2',8,'子项二')
    const html=numberedBlock('one',3,'项目三',child)+numberedBlock('two',4,'项目四')+numberedBlock('last',10,'自定义编号')
    const md=await notionSelection(html)
    const doc=document.createElement('template')
    doc.innerHTML=renderMarkdown(md,new Map())
    assert.deepEqual([...doc.content.querySelectorAll('ol')].map(el=>[el.start,el.children.length]),[[3,2],[7,2],[10,1]],md)
    assert.equal(doc.content.querySelector('li > ol')?.start,7)
    assert.equal(doc.content.textContent.replace(/\s/g,''),'项目三子项一子项二项目四自定义编号')
  })

  test('Notion '+via+' keeps accessible checklist controls and never strips a real numbered paragraph',async()=>{
    const task=(id,label,state)=>'<div class="notion-to_do-block" data-block-id="'+id+'"><button role="checkbox" aria-checked="'+state+'"><svg></svg></button><div contenteditable="true">'+label+'</div></div>'
    const html=task('a','已完成','true')+task('b','未完成','false')+
      '<div class="notion-bulleted-list-block" data-block-id="c"><p>2.</p><div><div contenteditable="true">原文</div></div></div>'
    const md=await notionSelection(html)
    assert.match(md,/\[x\]\s+已完成/i)
    assert.match(md,/\[ \]\s+未完成/)
    assert.match(md,/2\\?\./)
    assert.ok(md.includes('原文'))
  })
}

test('structured Notion selections pair each ordinal by block ID and preserve rich runs instead of the HTML label',async()=>{
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const entry=(key,label,nested=[])=>({id:key,type:'numbered_list',properties:{title:[[label,[['b']]]]},content:nested})
  const rows=[entry('first','三',['child']),entry('second','四'),entry('child','下层'),entry('final','另起')]
  const block=Object.fromEntries(rows.map(value=>[value.id,{value}]))
  const blocks=[{blockId:'first',blockSubtree:{block}},{blockId:'second'},{blockId:'final'}]
  const type='web text/_notion-blocks-v3-123'
  for(const html of [
    numberedBlock('first',3,'标题',numberedBlock('child',7,'子标题'))+numberedBlock('second',4,'标题')+numberedBlock('final',10,'标题'),
    '<ol start="3"><li data-block-id="first">标题<ol start="7"><li data-block-id="child">子标题</li></ol></li><li data-block-id="second">标题</li><li data-block-id="final" value="10">标题</li></ol>'
  ]){
    const paste=notionPaste({types:[type,'text/html'],getData:k=>k===type?JSON.stringify({blocks}):k==='text/html'?html:'',files:[]})
    const {source}=await paste(new AbortController().signal,()=>{})
    const doc=document.createElement('template')
    doc.innerHTML=renderMarkdown(source,new Map())
    assert.equal(doc.content.querySelectorAll('strong').length,4,source)
    assert.deepEqual([...doc.content.querySelectorAll('ol')].map(el=>[el.start,el.children.length]),[[3,2],[7,1],[10,1]],source)
    assert.equal(doc.content.textContent.replace(/\s/g,''),'三下层四另起')
  }
})

test('Notion worker never hands the editor partial, oversized or mislabeled sign-in bytes',async t=>{
  const media='https://img.notionusercontent.com/photo'
  const headers={'Content-Type':'image/png'}
  let reads=0
  const bytes=[
    new Response('ab',{status:206,headers}),
    new Response('ab',{headers:{...headers,'Content-Range':'bytes 0-1/50'}}),
    new Response('ab',{headers:{...headers,'Content-Length':'26000000'}}),
    new Response('<html>sign in</html>',{headers})
  ]
  globalThis.chrome={tabs:{query:async()=>[]}}
  globalThis.FileReader=class{
    readAsDataURL(blob){reads++;this.result='data:'+blob.type+';base64,YWI=';this.onload()}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  t.mock.method(globalThis,'fetch',async()=>bytes.shift())
  for(let i=0;i<4;i++)await assert.rejects(importNotionImage(media,id),/无法读取/)
  assert.equal(reads,0)
  assert.equal(bytes.length,0)
})

test('Notion tab image lookup accepts exact URLs without a block, falls back safely and observes cooldown',async t=>{
  const media='https://img.notionusercontent.com/photo'
  const headers={'Content-Type':'image/png'}
  const queue=[
    new Response('bad',{status:206,headers}),new Response('good',{headers}),
    new Response(null,{status:429}),new Response('good',{headers})
  ]
  const calls=[]
  const img=ui.window.document.createElement('img')
  img.src=media
  ui.window.document.body.append(img)
  globalThis.FileReader=class{
    async readAsDataURL(blob){this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}
  }
  globalThis.chrome={tabs:{query:async()=>[{id:33}]},scripting:{executeScript:async({func,args})=>{
    // Serialize it as the browser does. No helpers from the worker scope.
    const run=Function('return ('+String(func)+')')()
    return [{result:await run(...args)}]
  }}}
  t.after(()=>{img.remove();delete globalThis.chrome;delete globalThis.FileReader})
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(String(url),media)
    calls.push(options.credentials)
    return queue.shift()
  })
  assert.equal((await importNotionImage(media)).data,'data:image/png;base64,Z29vZA==')
  await assert.rejects(importNotionImage(media),/稍后/)
  assert.equal((await importNotionImage(media)).data,'data:image/png;base64,Z29vZA==')
  assert.deepEqual(calls,['same-origin','omit','same-origin','same-origin'])
})

test('Notion toolbar keeps article destinations on pictures and drops same-image or private preview links',async()=>{
  const src='https://media.example.org/p.png'
  const urls=['https://example.org/plan?item=5&b=8#detail','/note',src,src+'#zoom','blob:https://app.notion.com/xyz','file:///folder/image.png','https://media.example.org/p?x-oss-signature=PRIVATE','https://user:PRIVATE@media.example.org/p']
  const article=capture(urls.map((link,i)=>'<p><a href="'+link+'"><img alt="图'+i+'" src="'+src+'"></a></p>').join('')+
    '<p><a href="/section">查看说明<img src="'+src+'" alt="说明"></a></p>')
  const draft=await prepareNotion(article,'pic',new Map(),()=>{},new AbortController().signal,
    async()=>new Blob(['bytes'],{type:'image/png'}),async()=>'/_linkgo/files/image/abc')
  const content=document.createElement('template')
  content.innerHTML=draft.body
  assert.deepEqual(Array.from(content.content.querySelectorAll('a'),a=>a.getAttribute('href')),
    [urls[0],origin+'/note',origin+'/section'])
  assert.equal(content.content.querySelectorAll('img').length,9)
  assert.doesNotMatch(draft.markdown,/PRIVATE|media\.example|blob:|file:\/\//)
})

test('Notion toolbar excludes hidden placeholders, preserves math source and reads only visible image blocks',async()=>{
  const article=capture('<div hidden><div class="notion-image-block"><img></div>隐藏原稿</div>'+
    '<div style="display:none"><img src="/hidden">隐藏图</div><span aria-hidden="true"><img src="/icon"></span>'+
    '<p>计算<span class="katex"><span class="katex-mathml" hidden><math><annotation encoding="application/x-tex">x_i</annotation></math></span><span aria-hidden="true">预览</span></span></p>'+
    '<div class="notion-image-block" data-block-id="visible"><a href="/target"><img alt="配图" src="/shown"></a></div>')
  const seen=[]
  const draft=await prepareNotion(article,'pic',new Map(),()=>{},new AbortController().signal,
    async(url,block)=>{seen.push([url,block]);return new Blob(['bytes'],{type:'image/png'})},async()=>'/_linkgo/files/image/abc')
  assert.deepEqual(seen,[[origin+'/shown','visible']])
  assert.match(draft.markdown,/计算\$x_i\$/)
  assert.doesNotMatch(draft.markdown,/隐藏|预览/)
  assert.match(draft.body,/<a href="https:\/\/app\.notion\.com\/target"/)
  await assert.rejects(prepareNotion({...article,count:article.count+1},'pic',new Map(),()=>{},new AbortController().signal),/配图数量/)
})

test('a hidden stale placeholder does not block current content while scrolling through a long Notion page',async t=>{
  const {scroll,read}=virtualPage(t,(line,index)=>index===3?
    '<div style="display:none!important"><div class="notion-selectable-placeholder">重复块</div><img src="/unused"></div>'+line:line)
  const {html,count}=await read()
  assert.equal(count,1)
  assert.doesNotMatch(html,/重复块|unused/)
  assert.match(html,/最后一段/)
  assert.equal(scroll.scrollTop,425)
})
