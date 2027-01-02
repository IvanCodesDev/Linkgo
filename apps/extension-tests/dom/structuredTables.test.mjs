import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {JSDOM} from 'jsdom'
import {hooks,studio} from './studioHooks.mjs'
import {articlePicturePlan} from '../../extension/imageData.js'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser','HTMLImageElement','HTMLAnchorElement'])globalThis[key]=dom.window[key]
const {zipSync,unzipSync,strFromU8,strToU8}=studio('fflate')
const {inspectArchive}=await import('../../studio/src/markdownArchive.ts')
const {importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {renderDraftBody,renderMarkdown,sourcePictures,replacePictures}=await import('../../studio/src/markdown.ts')
const {articleResources}=await import('../../studio/src/editorResources.ts')
const {prepareContent}=await import('../../studio/src/deliveryContent.ts')
const {notionBlocks}=await import('../../studio/src/notionPageBlocks.ts')
const {feishuWord}=await import('../../studio/src/feishuWord.ts')
const {inspectArticle}=await import('../../studio/src/preflight.ts')
const {inspectConversions,inspectionFor}=await import('../../studio/src/deliveryCompatibility.ts')
const {taskBodies}=await import('../../studio/src/sendDraft.ts')
const picture=n=>'<img src="assets/'+n+'.png" alt="图 '+n+'">'
const ordered='<table><caption>表一 <strong>流量</strong>'+picture(1)+'</caption>'+
  '<tfoot><tr><td colspan="2">总计'+picture(4)+'</td></tr></tfoot>'+
  '<tbody><tr><td rowspan="0">高峰</td><td>5'+picture(3)+'</td></tr><tr><td>8</td></tr></tbody>'+
  '<thead><tr><th>时段'+picture(2)+'</th><th>数量</th></tr></thead>'+
  '<tbody><tr><td>平峰</td><td>4</td></tr></tbody></table>'
function parse(html){
  const template=document.createElement('template')
  template.innerHTML=html
  return template.content
}
const text=root=>root.textContent.replace(/\s/g,'')
const photos=root=>[...root.querySelectorAll('img')].map(el=>el.getAttribute('src'))
const image=n=>'/_linkgo/files/image/'+n+'.png'
const signal=()=>new AbortController().signal
async function restored(){
  const source='Lead paragraph. '.repeat(16)+'\n\n'+ordered+'\n\n最后一节\n'
  const files={'readme.md':strToU8(source)}
  for(const n of [1,2,3,4])files['assets/'+n+'.png']=new Uint8Array([137,80,78,71,n])
  const file=new File([zipSync(files)],'表格文章.zip',{type:'application/zip'})
  const plan=await inspectArchive(file,signal())
  const draft=await importMarkdown(plan,signal(),()=>{},async file=>image(file.name[0]))
  draft.title='What happens to merged table rows?'
  return draft
}
async function word(root,markers){
  const media=Array.from(markers,([source,marker])=>({source,marker}))
  const word=await feishuWord(root,media,async src=>({type:'png',data:new Uint8Array([137,80,78,71,Number(src.at(-5))]),width:50,height:20}))
  const xml=strFromU8(unzipSync(Buffer.from(word,'base64'))['word/document.xml'])
  const file=new DOMParser().parseFromString(xml,'application/xml')
  assert.equal(file.querySelector('parsererror'),null)
  return {file,xml}
}

test('ZIP import restores table captions, visual row groups and each matching photo without rewriting source offsets',async()=>{
  const draft=await restored()
  const html=renderDraftBody(draft)
  const root=parse(html)
  assert.match(text(root),/表一流量时段数量高峰58平峰4总计最后一节$/)
  assert.equal(root.querySelector('table').previousElementSibling.querySelector('strong').textContent,'流量')
  assert.equal(root.querySelector('td[rowspan]').rowSpan,2)
  assert.deepEqual(photos(root),[1,2,3,4].map(image))
  assert.deepEqual([...root.querySelectorAll('img')].map(el=>el.alt),[1,2,3,4].map(n=>'图 '+n))
  assert.deepEqual(articleResources(draft.markdown).map(o=>o.url),[1,4,3,2].map(image))
  assert.deepEqual(sourcePictures(draft.markdown).pictures.map(p=>p.url),[1,2,3,4].map(image))
  for(const {address,url} of sourcePictures(draft.markdown).pictures)
    assert.equal(draft.markdown.slice(address.from,address.to),url)
  assert.doesNotMatch(html,/<(?:caption|tfoot)|rowspan="0"/)
  assert.equal(draft.body,html)
})

test('table pictures survive real Markdown replacement, 51CTO conversion and both forum preflights',async()=>{
  const draft=await restored()
  const original=structuredClone(draft)
  const body=renderDraftBody(draft)
  for(const id of ['csdn','juejin','51cto','reddit','stackoverflow']){
    const {markdown,markers}=prepareContent(draft,id,body)
    const rendered=parse(renderMarkdown(markdown,new Map()))
    assert.match(text(rendered),/表一流量时段数量高峰58平峰4总计最后一节$/,id)
    assert.deepEqual(photos(rendered),[1,2,3,4].map(n=>markers.get(image(n))),id)
    if(id==='51cto')assert.doesNotMatch(markdown,/<table|<caption|<tfoot|<img/i)
  }
  const plan=inspectArticle(draft,['reddit','stackoverflow'],undefined,body)
  const result=await inspectConversions(draft,plan,inspectionFor(draft,taskBodies(draft)),signal())
  assert.deepEqual(result.blocked,[])
  for(const id of ['reddit','stackoverflow']){
    assert.match(result.compatibility.platforms[id].find(n=>n.label==='配图').value,/待补配图 1–4/)
  }
  assert.deepEqual(draft,original)
})

function verifySlots(draft,id){
  const {fragment,markers,markdown}=prepareContent(draft,id,renderDraftBody(draft))
  const images=Array.from(markers.values(),marker=>({marker}))
  const plan=articlePicturePlan(id,{html:fragment.innerHTML,markdown,images})
  assert.deepEqual(plan.order,photos(fragment.content))
  const urls=new Map(images.map(({marker},i)=>[marker,'https://static.example.org/'+(i+1)+'.png']))
  const result=plan(urls)
  const rendered=parse(renderMarkdown(result.markdown,new Map()))
  assert.deepEqual(photos(rendered),photos(parse(result.html)))
  return {rendered,markdown:result.markdown}
}
for(const id of ['csdn','juejin','51cto','huawei','oschina','volcengine','aliyun','yuque','feishu']){
  test(id+' binds ZIP table images in reading order on the first delivery',async()=>{
    const draft=await restored()
    const saved=structuredClone(draft)
    const {rendered}=verifySlots(draft,id)
    assert.deepEqual(photos(rendered),[1,2,3,4].map(n=>'https://static.example.org/'+n+'.png'))
    assert.deepEqual(Array.from(rendered.querySelectorAll('img'),el=>el.alt),['图 1','图 2','图 3','图 4'])
    assert.match(text(rendered),/表一流量时段数量高峰58平峰4总计最后一节$/)
    assert.deepEqual(draft,saved)
  })
}
for(const [name,wrap] of [
  ['top level',s=>s],['details',s=>'<details><summary>数据</summary>'+s+'</details>'],
  ['nested',s=>'<table><tbody><tr><td>'+s+'</td></tr></tbody></table>'],
  ['adjacent',s=>s+s],['trailing heading',s=>s+'<h2>表后内容</h2>']
]){
  test('only reorder real table sections for delivery with repeated pictures and '+name,()=>{
    const prefix='  # 题目\r\n\r\n~~~html\r\n'+ordered+'\r\n~~~\r\n\r\n'
    const suffix='\r\n\r\n末段  \r\n保留换行'
    const content='<table><tfoot><tr><td>合计'+picture(3)+'</td></tr></tfoot>\r\n'+
      '<tbody><tr><td><a href="https://example.org/page">正文'+picture(2)+'</a></td></tr></tbody>\r\n'+
      '<caption>标题'+picture(1)+'</caption><thead><tr><th>表头'+picture(2)+'</th></tr></thead></table>'
    const markdown=prefix+wrap(content)+suffix
    const draft={id:'table',body:'',title:'表格',targets:['csdn'],markdown}
    const result=verifySlots(draft,'csdn')
    assert.ok(result.markdown.startsWith(prefix))
    assert.ok(result.markdown.endsWith(suffix))
    assert.equal(draft.markdown,markdown)
    const links=Array.from(result.rendered.querySelectorAll('td a'))
    assert.equal(links.length,name==='adjacent'?2:1)
    assert.ok(links.every(a=>a.getAttribute('href')==='https://example.org/page'&&a.querySelector('img').alt==='图 2'))
    assert.equal(result.rendered.querySelectorAll('img').length,4*links.length)
    assert.match(text(result.rendered),/标题表头正文合计/)
  })
}

for(const [name,rows] of [
  ['bare rows','<tr><td rowspan="0">甲'+picture(1)+'</td></tr><tfoot><tr><td>末'+picture(3)+'</td></tr></tfoot><tr><td>乙'+picture(2)+'</td></tr>'],
  ['omitted colgroup end','<colgroup><col><tfoot><tr><td>末'+picture(3)+'</td></tr></tfoot><tbody><tr><td>甲'+picture(1)+'</td></tr></tbody>'],
  ['optional footer tags','<tfoot><tr><td>末'+picture(3)+'<tbody><tr><td>甲'+picture(1)+'</td></tr></tbody>']
]){
  test('delivery preserves implicit table groups with '+name,()=>{
    const markdown='<table>'+rows+'</table>'
    const {rendered}=verifySlots({id:'implicit',title:'表格',markdown,body:'',targets:['csdn']},'csdn')
    assert.equal(rendered.querySelector('td').rowSpan,1)
    assert.equal(text(rendered),name==='bare rows'?'甲乙末':'甲末')
  })
}

test('Word and Notion keep a zero rowspan within its own group and preserve picture and text order',async()=>{
  const draft=await restored()
  const {fragment,markers}=prepareContent(draft,'tencentdocs',renderDraftBody(draft))
  const {file,xml}=await word(fragment.content,markers)
  assert.equal((xml.match(/<w:vMerge w:val="continue"/g)||[]).length,1)
  assert.match(text(file.documentElement),/表一流量时段数量高峰58平峰4总计最后一节$/)
  assert.deepEqual([...file.getElementsByTagName('wp:docPr')].map(el=>el.getAttribute('descr')),['图 1','图 2','图 3','图 4'])
  const blocks=notionBlocks(fragment.content)
  const table=blocks.find(item=>item.type==='table').table
  assert.equal(table.table_width,2)
  assert.equal(table.children[2].table_row.cells[0].length,0)
  assert.equal(table.children[3].table_row.cells[0][0].text.content,'平峰')
  assert.deepEqual(blocks.filter(b=>b.type==='image').map(b=>b.image.marker),[1,2,3,4].map(n=>markers.get(image(n))))
})

test('forum measurements accept visual table order only for individual image edits with matching markers',async()=>{
  const {postPage}=await import('../../extension/communityPage.mjs')
  const draft=await restored()
  const {fragment,markers,markdown,postPictures}=prepareContent(draft,'reddit',renderDraftBody(draft))
  const images=Array.from(markers.values(),marker=>({marker,source:''}))
  const measure=(ranges,source=markdown,html=fragment.innerHTML)=>postPage('reddit','measure',{html,markdown:source,postPictures:ranges,images,recordPlan:true})
  assert.equal((await measure(postPictures)).picturePlan,'pppp')
  // Older workbenches pass the original HTML order with the same offsets
  // mapped into reading order. They must still work after an update.
  const legacy=replacePictures(draft.markdown,sourcePictures(draft.markdown),[...fragment.content.querySelectorAll('img')])
  const oldRanges=sourcePictures(legacy).pictures
  assert.ok(oldRanges[2].from>oldRanges[3].from)
  assert.equal((await measure(oldRanges,legacy)).picturePlan,'pppp')
  assert.match((await measure(oldRanges.map(p=>({...p,html:false})),legacy)).error,/配图位置/)
  const [a,b,c,d]=postPictures
  for(const ranges of [[d,c,b,a],[a,b,c,{...d,to:d.to+7}],[a,b,c,{...d,from:-1}],[a,b,{...c,html:false},d]]){
    assert.match((await measure(ranges)).error,/配图位置/)
  }
  const duplicate=fragment.innerHTML.replaceAll(images[3].marker,images[1].marker)
  assert.match((await measure([a,b,c,b],markdown,duplicate)).error,/配图位置/)
})

test('unsupported span overlaps are isolated to the affected DOCX or grid writer before fetching pictures',async()=>{
  const html='<table><tr><td>A</td><td rowspan="2">B</td></tr><tr><td colspan="2">C</td></tr></table>'
  const draft={id:'overlap',title:'表格重叠',body:html,markdown:html,targets:['wechat','dingtalk','tencentdocs','netease','notion','51cto','modelscope']}
  const report=await inspectConversions(draft,inspectArticle(draft,draft.targets,undefined,html),inspectionFor(draft,taskBodies(draft)),signal())
  assert.deepEqual(report.allowed,['wechat'])
  assert.deepEqual(report.blocked.map(row=>row.platform),draft.targets.slice(1))
  for(const row of report.blocked)assert.match(row.message,/合并区域重叠/)
  assert.throws(()=>notionBlocks(parse(html)),/合并区域重叠/)
  let fetched=false
  await assert.rejects(feishuWord(parse(html),[{marker:'unused',source:'private'}],async()=>{fetched=true;throw Error('unexpected')}),/合并区域重叠/)
  assert.equal(fetched,false)
  const wide='<table><tr><td colspan="101">过宽</td></tr></table>'
  assert.throws(()=>notionBlocks(parse(wide)),/100 列/)
  const many='<table><tr><td colspan="1000">长表</td></tr>'+'<tr><td>值</td></tr>'.repeat(100)+'</table>'
  await assert.rejects(word(parse(many),new Map()),/展开后过大/)
})

test('Notion keeps table-cell paragraphs, code line breaks, links, header direction and visible list labels',()=>{
  const html='<pre><code class="language-js">first<br>  $x$</code>\nend</pre>'+
    '<table><tr><th>步骤</th><td><p><b>甲</b></p><div><em>乙</em><br>丙</div>'+
    '<ol start="3"><li><p>先处理</p></li><li>再 <a href="https://example.org/a">打开</a></li></ol>'+
    '<pre>let x = 1;<br>  $x$</pre><p>关于 $y$</p></td></tr>'+
    '<tr><th>备注</th><td><p>A</p> \n <p>B</p></td></tr></table>'
  const [code,{table}]=notionBlocks(parse(html))
  const value=runs=>runs.map(r=>r.text?.content??'<' + r.equation.expression + '>').join('')
  assert.equal(value(code.code.rich_text),'first\n  $x$\nend')
  assert.equal(code.code.language,'javascript')
  assert.equal(table.has_column_header,false)
  assert.equal(table.has_row_header,true)
  const cell=table.children[0].table_row.cells[1]
  assert.equal(value(cell),'甲\n乙\n丙\n3. 先处理\n4. 再 打开\nlet x = 1;\n  $x$\n关于 <y>')
  assert.ok(cell.find(r=>r.text?.content==='甲').annotations.bold)
  assert.ok(cell.find(r=>r.text?.content.includes('$x$')).annotations.code)
  assert.equal(cell.find(r=>r.text?.link).text.link.url,'https://example.org/a')
  assert.equal(value(table.children[1].table_row.cells[1]),'A\nB')
  assert.throws(()=>notionBlocks(parse('<table><tr><td>'+html+'</td></tr></table>')),/嵌套表格/)
})
