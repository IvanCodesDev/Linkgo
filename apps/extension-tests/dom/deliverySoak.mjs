// Workbench -> mock extension. Exercise all excerpt cases by default,
// or repeat for a duration with npm run test:delivery -- 3600.
import assert from 'node:assert/strict'
import {registerHooks,createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {IDBFactory} from 'fake-indexeddb'
import {JSDOM} from 'jsdom'
import {mockReceipts} from './mockReceipts.mjs'
import {postPage} from '../../extension/communityPost.js'
import {notionPictureOrder} from '../../extension/notionDraft.js'
import {cases} from './clipboardSamples.mjs'

const seconds=Number(process.argv[2]??0)
assert.ok(Number.isInteger(seconds)&&seconds>=0&&seconds<=86400)
const dom=new JSDOM('',{url:'http://127.0.0.1:5176',pretendToBeVisual:true})
for(const key of ['window','document','location','CustomEvent','NodeFilter','Node','HTMLElement','Element','DOMParser'])globalThis[key]=dom.window[key]
globalThis.indexedDB=new IDBFactory()
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const originalFetch=fetch
globalThis.fetch=(url,...args)=>{
  assert.match(String(url),/^data:image\//)
  return originalFetch(url,...args)
}
globalThis.createImageBitmap=async()=>({width:1,height:1,close(){}})
const {renderMarkdown,clipboardTemplate,renderMarkdownElement}=await import('../../studio/src/markdown.ts')
const {platformPaste}=await import('../../studio/src/platformClipboard.ts')
const {clipboardSelection}=await import('../../studio/src/clipboardSelection.ts')
const {unzipSync,strFromU8}=createRequire(new URL('../../studio/package.json',import.meta.url))('fflate')
const {taskBodies,taskImages,deliver,unsentTargets}=await import('../../studio/src/sendDraft.ts')
const {saveTask,readTasks}=await import('../../studio/src/tasks.ts')
const photo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
// Ask the actual local worker only for its feature flags. The mock browser
// exposes no tab creation, network or editor methods.
let receive,capabilities
const noop={addListener(){}}
const manifest=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url),'utf8'))
globalThis.chrome={tabs:{onRemoved:noop,onUpdated:noop},windows:{onRemoved:noop},runtime:{
  getManifest:()=>manifest,onConnectExternal:noop,onMessage:noop,onMessageExternal:{addListener(fn){receive=fn}}
}}
await import('../../extension/worker.js')
receive({type:'capabilities'},{origin:location.origin,frameId:0},reply=>{capabilities=reply})
assert.deepEqual([...capabilities.platforms].sort(),Object.keys(mockReceipts('check')).sort())
const start=performance.now()
let rounds=0,posted=0,dropped=0
const origins=Object.keys(cases)
// Put a different clipboard representation in each section of one article.
// Test the real transforms and Word packages with a local media reader,
// stopping at the browser message boundary.
async function pastedArticle(){
  const sections=[]
  for(const [i,name] of origins.entries()){
    const level=i%6+1
    const image=i===0?'<div role="table"><div role="row"><div role="columnheader" aria-colspan="2">测量记录</div></div>'+
      '<div role="row"><div role="cell" aria-rowspan="0">观测值</div><div role="cell">'+cases[name]+'</div></div>'+
      '<div role="row"><div role="cell"><pre><code>sample()\n\n    record()</code></pre></div></div>'+
      '<div role="row"><div role="cell" style="text-align:right">乙<br>复测</div></div></div>':
      i===1?'<details><summary>附图</summary>'+cases[name]+'</details>':cases[name]
    const samples=i===0?'<p>按 <kbd>Ctrl</kbd> + <kbd>K</kbd> 查看 <code><a href="https://example.org/api">api_v2</a></code>，'+
      '<span style="font-family:Consolas">run</span><span style="font-family:monospace">()</span>，面积 m<span style="vertical-align:super">2</span></p>':''
    const snippet='<h'+level+'>来源 '+name+'</h'+level+'><p>起点 '+i+'</p>'+samples+image+'<p>终点 '+i+'</p>'
    const files=name==='obsidian'?[new File(['image'],'配图.png',{type:'image/png'})]:[]
    const work=platformPaste(clipboardTemplate(snippet),'',files,'https://discuss.google.dev/t/a')
    const result=await work(new AbortController().signal,()=>{},async()=> '/_linkgo/files/image/'+(3000+i),
      async()=>new File(['image'],'photo.png',{type:'image/png'}))
    assert.equal(result.missing+result.linked,0,name)
    sections.push(result.source)
  }
  const mixed=platformPaste(clipboardTemplate(''),
    '图前\n\n<figure><a href="https://example.org/chart"><picture><source srcset="https://img.test/plot.png?token=expired 2x">'+
    '<img src="loading.gif" alt="原图"></picture></a>正文中间<img src="cid:opaque@editor">'+
    '<figcaption>图组说明 · <a href="https://example.org/notes">采样条件</a></figcaption></figure>'+
    '\n\n再看![复用](https://img.test/plot.png?token=expired)图后',
    [new File(['4001'],'image.png',{type:'image/png'}),new File(['4000'],'plot.png',{type:'image/png'})])
  const files=[]
  const localized=await mixed(new AbortController().signal,()=>{},async file=>{
    const path='/_linkgo/files/image/'+await file.text()
    files.push(path)
    return path
  },async()=>{throw Error('expired')})
  assert.equal(localized.missing+localized.linked,0)
  assert.deepEqual(files.sort(),['/_linkgo/files/image/4000','/_linkgo/files/image/4001'])
  assert.doesNotMatch(localized.source,/expired|loading\.gif|cid:|linkgoasset/)
  sections.push(localized.source)
  sections.push(platformPaste(clipboardSelection('<p>选区外文字</p><!--StartFragment--><p>测试 <strong>文字：</strong>这段<b>写法</b> 和 <code>gap_jac</code></p>'+
    '<p>取<span data-tex="x_i"></span>2及<span data-tex="y_i"></span>3</p>'+
    '<p>字面量<code>  $x$  +  y  </code>保持原样</p>'+
    '<p>文中引用<sup id="ref"><a href="#note">[1]</a></sup>继续。</p>'+
    '<p id="note">补充出处 <a href="#ref">返回引用</a></p>'+
    '<math display="block"><mfrac><mi>a</mi><msqrt><mn>2</mn></msqrt></mfrac></math>'+
    '<pre data-language="js">if (a &lt; b) {\n  f()\n}</pre>'+
    '<div class="cm-editor"><div class="cm-gutters">123</div><div class="cm-content">'+
    '<div class="cm-line">if ready:</div><div class="cm-line"><br></div><div class="cm-line">    finish()</div></div></div>'+
    '<ol start="4"><li>读取数据</li><li>处理样本<ul><li><a href="/guide?a=1&amp;b=2">校对指南</a></li></ul></li></ol>'+
    '<ol><li>独立编号</li><li value="9">补充说明</li></ol>'+
    '<div role="blockquote"><ul data-type="taskList"><li data-checked="true"><label><input type="checkbox" checked></label>'+
    '<div><p>核对完毕</p><ol start="6"><li>样例甲</li><li>样例乙</li></ol><p>返回上层</p></div></li>'+
    '<li data-checked="false">等待复核</li></ul></div>'+
    '<ol reversed start="3"><li>倒数第三</li><li>倒数第二</li></ol><!--EndFragment--><img src="https://img.test/outside">'),'正文的纯文本副本',[],'https://example.org/posts/a'))
  return sections.join('\n\n')
}
function verifyClipboardJob(m){
  const p=m.platform
  const doc=clipboardTemplate(m.html).content
  assert.deepEqual(Array.from(doc.querySelectorAll('strong,b'),el=>el.textContent),['文字：','写法'],p)
  function checkStructure(root){
    assert.doesNotMatch(root.textContent,/选区外文字|正文的纯文本副本/)
    assert.deepEqual([...root.querySelectorAll('p code')].map(node=>node.textContent),['Ctrl','K','api_v2','run()','gap_jac','  $x$  +  y  '],p)
    assert.equal(root.querySelector('a[href="https://example.org/api"] code')?.textContent,'api_v2',p)
    assert.ok([...root.querySelectorAll('sup')].some(node=>node.textContent==='2'),p)
    assert.deepEqual([...root.querySelectorAll('pre')].map(node=>node.textContent),['sample()\n\n    record()','if (a < b) {\n  f()\n}','if ready:\n\n    finish()'],p)
    const table=root.querySelector('table')
    assert.ok(table.rows[1].cells[1].querySelector('img'),p)
    if(p==='51cto'&&root!==doc){
      assert.doesNotMatch(m.markdown,/<table\b/i)
      assert.deepEqual([...table.rows].map(row=>[...row.cells].map(cell=>cell.textContent)),[
        ['测量记录',''],['观测值',''],['','表内代码 1'],['','乙 / 复测']
      ])
      assert.equal(table.rows[3].cells[1].getAttribute('align'),'right')
      assert.equal(table.nextElementSibling.textContent,'表内代码 1')
      assert.equal(table.nextElementSibling.nextElementSibling.tagName,'PRE')
    }else{
      assert.equal(table.rows[0].cells[0].colSpan,2,p)
      assert.equal(table.rows[1].cells[0].rowSpan,3,p)
      assert.ok(table.rows[3].cells[0].querySelector('br'),p)
      assert.equal(table.rows[3].cells[0].getAttribute('align'),'right',p)
    }
    assert.deepEqual([...root.querySelectorAll('ol')].map(list=>[list.start,list.children.length]),[[4,2],[1,1],[9,1],[6,2],[3,1],[2,1]],p)
    assert.deepEqual([...root.querySelectorAll('blockquote li .md-check')].map(el=>el.textContent),['☑','☐'],p)
    assert.equal(root.querySelector('blockquote ul li ol + p')?.textContent,'返回上层',p)
    assert.equal(root.querySelector('ol ul li a')?.getAttribute('href'),'https://example.org/guide?a=1&b=2',p)
    assert.equal(root.querySelector('a[href="https://example.org/chart"] img')?.alt,'原图',p)
    assert.equal(root.querySelector('a[href="https://example.org/notes"]')?.textContent,'采样条件',p)
    const references=[...root.querySelectorAll('a[href^="#lg-ref-"]')]
    assert.equal(references.length,2,p)
    for(const a of references){
      const id=a.getAttribute('href').slice(1)
      assert.ok(root.querySelector(root===doc?'span[id="'+id+'"]':'span[data-lg-anchor="'+id+'"]'),p)
    }
  }
  checkStructure(doc)
  assert.ok(doc.querySelector('table img')&&doc.querySelector('details img'),p)
  const markers=Array.from(doc.querySelectorAll('img'),el=>el.getAttribute('src'))
  const mathImage=['dingtalk','tencentdocs','netease','sohu','googledev','microsoft','huaweidev','oschina','modelscope','feishu','weibo','bilibili','primebot','toutiao','baijiahao','infoq','xiaohongshu','douyin','x','wechat'].includes(p)
  assert.equal(markers.length,origins.length+3+Number(mathImage)+(p==='wechat'?2:0),p)
  assert.equal(markers[origins.length],markers[origins.length+2],p)
  assert.notEqual(markers[origins.length],markers[origins.length+1],p)
  if(!mathImage)assert.ok(doc.textContent.includes('$$\\frac{a}{\\sqrt{2}}$$'),p)
  let text=doc.textContent
  if(m.word){
    const files=unzipSync(Buffer.from(m.word,'base64'))
    const xml=strFromU8(files['word/document.xml'])
    for(const bookmark of ['LinkGo_1','LinkGo_2']){
      assert.ok(xml.includes('w:name="'+bookmark+'"'),p)
      assert.ok(xml.includes('w:anchor="'+bookmark+'"'),p)
    }
    assert.match(strFromU8(files['word/_rels/document.xml.rels']),/https:\/\/example.org\/guide\?a=1&amp;b=2/)
    assert.equal(xml.match(/<w:drawing>/g)?.length,markers.length,p)
    assert.match(xml,/<w:gridSpan w:val="2"/,p)
    assert.match(xml,/<w:vMerge w:val="restart"/,p)
    assert.equal(xml.match(/<w:vMerge w:val="continue"/g)?.length,2,p)
    assert.match(xml,/<w:jc w:val="center"\/>[^]*?<w:b\/>[^]*?测量记录/,p)
    assert.match(xml,/<w:jc w:val="right"\/>[^]*?乙[^]*?<w:br\/>[^]*?复测/,p)
    assert.match(xml,/sample\(\).*?<w:br\/>.*?<w:br\/>.*?    record\(\)/s,p)
    text=xml.replace(/<[^>]+>/g,'')
    assert.match(text,/gap_jac/)
    assert.match(text,/  \$x\$  \+  y  /)
    assert.match(text,/if ready:\s+finish\(\)/)
    assert.match(text,/4\. 读取数据.*5\. 处理样本.*校对指南.*1\. 独立编号.*9\. 补充说明/s)
    assert.match(text,/☑\s*核对完毕.*6\. 样例甲.*7\. 样例乙.*返回上层.*☐\s*等待复核.*3\. 倒数第三.*2\. 倒数第二/s)
  }else{
    assert.deepEqual([...new Set(markers)],m.images.map(img=>img.marker),p)
    assert.equal(m.images.filter(img=>!img.formula).length,origins.length+2,p)
  }
  assert.match(text,/图前.*正文中间.*图组说明.*采样条件.*再看.*图后/s,p)
  if(m.markdown){
    const md=renderMarkdownElement(m.markdown,new Map())
    assert.deepEqual(Array.from(md.querySelectorAll('img'),el=>el.getAttribute('src')),markers,p)
    assert.deepEqual(Array.from(md.querySelectorAll('strong,b'),el=>el.textContent),['文字：','写法'],p)
    checkStructure(md)
    assert.equal(md.querySelectorAll('h1,h2,h3,h4,h5,h6').length,origins.length,p)
    assert.doesNotMatch(m.markdown,/\/_linkgo\/files|data:image|blob:/)
  }
  let cursor=-1
  for(const [i,origin] of origins.entries()){
    for(const phrase of ['来源 '+origin,'起点 '+i,'终点 '+i]){
      cursor=text.indexOf(phrase,cursor+1)
      assert.ok(cursor>=0,p+' '+phrase)
    }
  }
}
// Exercise the production serialized composer too. In particular, a valid
// workbench payload can still contain images in HTML cells or disclosures
// that the final Markdown conversion must not leave as opaque asset IDs.
async function checkPostComposer(m){
  const reddit=m.platform==='reddit'
  const surface=new JSDOM(reddit?'<input name="title"><div contenteditable="true" data-lexical-editor></div>':
    '<input id="post-title-input"><textarea id="wmd-input"></textarea>',{
    url:reddit?'https://www.reddit.com/r/example/submit/':'https://stackoverflow.com/questions/ask',
    runScripts:'outside-only',pretendToBeVisual:true
  })
  try{
    const w=surface.window
    w.setTimeout=fn=>queueMicrotask(fn)
    w.Element.prototype.getClientRects=()=>[{}]
    w.DataTransfer=class{
      data=new Map()
      setData(key,value){this.data.set(key,value)}
      getData(key){return this.data.get(key)}
    }
    w.ClipboardEvent=class extends w.Event{
      constructor(type,options){super(type,options);this.clipboardData=options.clipboardData}
    }
    let fallback
    const body=w.document.querySelector('div,textarea')
    if(reddit)body.addEventListener('paste',event=>{
      event.preventDefault()
      body.innerHTML=event.clipboardData.getData('text/html')
      fallback=event.clipboardData.getData('text/plain')
    })
    const invoke=w.eval('('+postPage.toString()+')')
    const result=await invoke(m.platform,'fill',{...m,community:'example'})
    assert.ok(result.filled,m.platform+' '+result.error)
    const output=reddit?body.innerHTML:body.value
    assert.doesNotMatch(output+(fallback||''),/linkgoasset|\/_linkgo\/files|blob:|data:image/)
    if(m.html.includes('https://example.org/chart'))assert.ok(output.includes('https://example.org/chart'))
    const positions=Array.from(output.matchAll(/配图 (\d+)/g),m=>Number(m[1]))
    assert.deepEqual(positions,Array.from({length:m.html.match(/<img\b/g)?.length||0},(_,i)=>i+1))
  }finally{surface.window.close()}
}

async function run(){
  const id='batch-'+(++rounds),receipts=mockReceipts(id)
  const targets=Object.keys(receipts)
  if(rounds%2===0)targets.reverse()
  const code='~~~python\n# $t$ 样本\nprint("a < b & c")\n~~~'
  const chapters=Array.from({length:12},(_,i)=>[
    '#'.repeat(1+i%6)+' 站点 '+(i+1),
    '第 $i$ 站，变化量 $\\Delta x$。**峰值**与[样本](https://example.org/data?q=3&n=2)对比。',
    '!['+i+'](/_linkgo/files/image/'+(1000+i%11)+')',
    [code,'> 雨后采样\n> 第二行','| 时段 | 计数 |\n| --- | ---: |\n| 上午 | 12 |','1. 第一项\n   - 嵌套项\n2. 第二项'][i%4]
  ].join('\n\n'))
  const clipboard=rounds%4===0
  const fragile=rounds%4===2
  const equation=fragile?'$$\\mathbb{E}_{D,\\epsilon}\\!\\left[y^2\\mid x\\right]\n=\n\\underbrace{a^2}_{\\text{偏差平方}}\n+\n\\underbrace{\\sigma^2}_{\\text{噪声}}$$':'$$\n\\bar{x}=\\frac{1}{n}\\sum_{i=1}^n x_i\n$$'
  const markdown=[...(clipboard?[await pastedArticle()]:[...chapters,equation]),'核对结束 '+id].join('\n\n')
  const prefix='🌿'.repeat(99)+'字'
  const long=prefix+'👩‍💻'+'末'.repeat(180)
  const variant=(rounds-1)%3
  const excerpt=['  骑行数据简介\n🌲 & <采样>  ','  '+long+'  ',' \r\n '][variant]
  const expected={modelscope:prefix,douyin:'🌿'.repeat(30),huawei:prefix,huaweidev:prefix,tencent:prefix,juejin:'🌿'.repeat(50),
    wechat:prefix+'👩‍💻'+'末'.repeat(17),csdn:prefix+'👩‍💻'+'末'.repeat(52)}
  const article={id,excerpt,title:'模拟骑行观测 '+id,targets,markdown,body:renderMarkdown(markdown,new Map()),
    cover:'/_linkgo/files/image/2000',destinations:{reddit:{account:'',id:'example',label:'r/example'},dingtalk:{id:'personal-drive',account:'local'},tencentdocs:{id:'personal-drive',account:'local'},notion:{account:'local',id:'private',label:'私人页面'},microsoft:{id:'https://techcommunity.microsoft.com/category/azure/discussions/azure',account:'',label:'Azure'},feishu:{id:'personal-drive',account:'local'},yuque:{id:'1',account:'local'}}}
  if(clipboard)delete article.cover
  const custom=rounds%5===3
  if(custom)article.variants={
    juejin:{title:'掘金专用 '+id,excerpt:'单独摘要'.repeat(25)+'🌿',cover:''},
    tencent:{excerpt:'  单独摘要\n腾讯云  ',cover:''},
    wechat:{excerpt:''},baijiahao:{title:'百家专用 '+id,excerpt:'不应发送',cover:'/_linkgo/files/image/2001'}
  }
  await saveTask({id,created:Date.now(),article})
  const [task]=await readTasks(id)
  assert.equal(task.article.markdown,markdown)
  const jobs=[],reads=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='capabilities')return reply(structuredClone(capabilities))
    if(message.type==='checkLogin'){
      assert.ok(capabilities.loginChecks.includes(message.platform))
      assert.deepEqual(Object.keys(message).sort(),['platform','type'])
      return reply({loginRequired:false})
    }
    if(['deliveryStatus','wechatStatus'].includes(message.type)){
      const platform=message.platform??'wechat'
      reads.push(platform)
      return reply({result:receipts[platform],attempt:message.attempt})
    }
    jobs.push(structuredClone(message))
    // Lose each platform's start acknowledgement once every three rounds.
    // Only a status read may recover the result, never a duplicate handoff.
    if((rounds+capabilities.platforms.indexOf(message.platform))%3===0){
      dropped++
      return reply()
    }
    reply({accepted:true})
  }}}
  const image=taskImages(async()=>photo),body=taskBodies(task.article)
  await Promise.all(targets.map(p=>deliver(task,p,{},image,body)))
  const [stored]=await readTasks(id)
  assert.ok(stored)
  for(const p of targets)assert.equal(stored[p]?.state,'created',p+' '+JSON.stringify(stored[p]))
  assert.deepEqual(unsentTargets(stored),[])
  assert.equal(stored.article.excerpt,excerpt)
  assert.deepEqual(stored.article.variants,article.variants)
  assert.equal(stored.article.markdown,markdown)
  assert.equal(jobs.length,targets.length)
  assert.deepEqual(reads.sort(),[...targets].sort())
  for(const p of targets){
    const m=jobs.find(j=>j.platform===p)
    assert.equal(m?.taskId,id,p)
    assert.equal(m.type,p==='wechat'?'wechatStart':'deliveryStart')
    const omitted=['aistudio','dingtalk','tencentdocs','reddit','stackoverflow','x','baijiahao','yuque','feishu','notion','googledev','microsoft'].includes(p)||variant===2
    assert.equal(m.title,article.variants?.[p]?.title??article.title,p)
    const override=custom&&article.variants[p]
    const overridden={juejin:'单独摘要'.repeat(25),tencent:'单独摘要 腾讯云'}
    assert.equal(m.excerpt,override?overridden[p]:omitted?undefined:variant===0?'骑行数据简介 🌲 & <采样>':expected[p]??long,p)
    assert.doesNotMatch(m.html+m.markdown,/骑行数据简介|🌿|单独摘要|不应发送/)
    assert.ok(m.html.includes('核对结束 '+id))
    assert.doesNotMatch(m.html,/\/_linkgo\/files|data:image/)
    if(p==='reddit')assert.equal(m.destination.id,'example')
    if(p==='dingtalk'||p==='tencentdocs')assert.equal(m.destination.id,'personal-drive')
    if(p==='notion'){
      assert.equal(m.destination.id,'private')
      assert.equal(m.markdown,'')
      assert.equal(notionPictureOrder(m).length,m.html.match(/<img\b/g)?.length)
      assert.equal(m.blocks.filter(b=>b.type==='image').length,m.html.match(/<img\b/g)?.length)
      assert.equal(m.blocks.at(-1).paragraph.rich_text.at(-1).text.content.trim(),'核对结束 '+id)
      if(!clipboard){
        assert.equal(m.blocks.filter(b=>b.type==='equation').length,1)
        assert.equal(m.blocks.filter(b=>b.type==='code').length,3)
        assert.equal(m.blocks.filter(b=>b.type==='table').length,3)
      }
    }
    if(p==='reddit'||p==='stackoverflow')await checkPostComposer(m)
    if(clipboard){verifyClipboardJob(m);continue}
    assert.equal(m.html.match(/<pre\b/g)?.length,3)
    assert.equal(m.html.match(/<table\b/g)?.length,3)
    assert.equal(m.html.match(/站点 /g)?.length,12)
    const hasCover=p!=='baijiahao'&&override?.cover!==''
    assert.equal(!!m.cover,hasCover,p)
    const post=p==='reddit'||p==='stackoverflow'
    const first=['cnblogs','dingtalk','tencentdocs','reddit','stackoverflow','netease','sohu','googledev','microsoft','csdn','tencent','51cto','infoq','zhihu','aliyun','volcengine','oschina','xiaohongshu','bilibili','yuque','feishu'].includes(p)
    assert.equal(stored[p].coverPlacement,!hasCover?undefined:first?'firstImage':'native',p)
    const formulas=p==='wechat'?25:Number(fragile&&!post&&p!=='notion'||['dingtalk','tencentdocs','netease','sohu','googledev','microsoft','huaweidev','oschina','modelscope','feishu','weibo','bilibili','primebot','toutiao','baijiahao','infoq','xiaohongshu','douyin','x'].includes(p))
    if(fragile){
      if(post)assert.match(m.markdown,/\\underbrace/)
      else if(p==='notion')assert.equal(m.blocks.find(b=>b.type==='equation').equation.expression,equation.slice(2,-2))
      else{
        const sent=document.createElement('template')
        sent.innerHTML=m.html
        assert.doesNotMatch(m.markdown+sent.content.textContent,/\\underbrace|\\mathbb/,p)
        assert.equal((m.html.match(/class="math-display"/g)||[]).length,1,p)
        if(['cnblogs','aistudio','csdn','juejin','tencent','51cto','volcengine','aliyun','huawei','zhihu','yuque','oschina','huaweidev','googledev'].includes(p)){
          assert.match(m.markdown,/!\[数学公式\]\(linkgoasset/,p)
          if(!['oschina','huaweidev','googledev'].includes(p))assert.ok(m.markdown.includes('$\\Delta x$'),p)
        }
      }
    }
    assert.equal(m.html.match(/<img\b/g)?.length,12+Number(first&&hasCover)+formulas,p)
    if(p==='feishu'||p==='netease'||p==='dingtalk'||p==='tencentdocs'){
      assert.equal(m.images.length,0)
      assert.ok(Buffer.from(m.word,'base64').subarray(0,2).equals(Buffer.from('PK')))
    }else{
      assert.equal(new Set(m.images.map(i=>i.marker)).size,m.images.length)
      assert.equal(m.images.filter(i=>!i.formula).length,hasCover?12:11,p)
      for(const i of m.images)assert.ok(m.html.includes(i.marker)||i.marker===m.cover)
    }
    if(p==='oschina'||p==='huaweidev'||p==='googledev'){
      assert.match(m.markdown,/变化量 Δx/)
      assert.doesNotMatch(m.markdown,/\\frac/)
      assert.ok(m.markdown.includes(code))
    }
  }
  posted+=jobs.length
  if(rounds===1||rounds%10===0)console.log({rounds,posted,seconds:Math.round((performance.now()-start)/1000)})
}
try{
  do{
    await run()
    if(!seconds&&rounds<4)continue
    const left=seconds*1000-(performance.now()-start)
    if(left<=0)break
    await sleep(Math.min(left,30000))
  }while(true)
  console.log('OK',{rounds,posted,dropped,seconds:Math.round((performance.now()-start)/1000)})
}finally{
  hooks.deregister()
  dom.window.close()
}
