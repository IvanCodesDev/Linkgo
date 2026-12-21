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

test('Notion import keeps literal HTML and repeated labels with separate link destinations',async()=>{
  const article=capture('<p>示例 &lt;table&gt;保留&lt;/table&gt;，<a href="/a">原文</a>、<a href="/b">原文</a></p>')
  const draft=await prepareNotion(article,'literal',new Map(),()=>{},new AbortController().signal)
  const doc=ui.window.document.createElement('template')
  doc.innerHTML=draft.body
  assert.equal(doc.content.textContent.trim(),'示例 <table>保留</table>，原文、原文')
  assert.deepEqual([...doc.content.querySelectorAll('a')].map(a=>a.href),[origin+'/a',origin+'/b'])
  assert.equal(doc.content.querySelector('table'),null)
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

function virtualPage(t){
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
      root.innerHTML=lines.slice(start,start+3).map((line,i)=>'<div data-block-id="'+(start+i)+'">'+line+'</div>').join('')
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
  globalThis.FileReader=ui.window.FileReader
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const media='https://img.notionusercontent.com/file'
  let destination=media
  const opts=[]
  t.mock.method(globalThis,'fetch',async(address,init)=>{
    opts.push([init.credentials,init.redirect])
    return {ok:true,redirected:address.href!==destination,url:destination,
      blob:async()=>new ui.window.Blob(['abc'],{type:'image/png'})}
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
