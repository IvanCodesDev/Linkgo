import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {JSDOM} from 'jsdom'
import {hooks,studio} from './studioHooks.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
for(const key of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser','HTMLImageElement','HTMLAnchorElement'])globalThis[key]=dom.window[key]
const {zipSync,unzipSync,strFromU8,strToU8}=studio('fflate')
const {inspectDocument}=await import('../../studio/src/documentImport.ts')
const {importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {renderDraftBody}=await import('../../studio/src/markdown.ts')
const {feishuWord}=await import('../../studio/src/feishuWord.ts')
const {formulaBody}=await import('../../studio/src/formulaBody.ts')
after(()=>{hooks.deregister();dom.window.close()})
const signal=()=>new AbortController().signal
const bytes=n=>new Uint8Array([137,80,78,71,13,10,26,10,n])
function fixture(inner,extras={}){
  const xml='<w:document xmlns:w="urn:w" xmlns:a="urn:a" xmlns:r="urn:r" xmlns:wp="urn:wp" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>'+inner+'</w:body></w:document>'
  const entries={'word/document.xml':strToU8(xml)}
  for(const [name,body] of Object.entries(extras))entries['word/'+name]=typeof body==='string'?strToU8(body):body
  return new File([zipSync(entries)],'样稿.docx')
}
const plan=file=>inspectDocument(file,[file],new Map(),signal())
async function read(file){
  const inspected=await plan(file)
  assert.deepEqual(inspected.missing,[])
  const draft=await importMarkdown(inspected,signal(),()=>{},async img=>'/_linkgo/files/image/'+new Uint8Array(await img.arrayBuffer()).at(-1)+'.png')
  const root=JSDOM.fragment(renderDraftBody(draft))
  return {draft,root}
}
async function roundTrip(html){
  const body=JSDOM.fragment(html)
  const images=Array.from(body.querySelectorAll('img'),(el,index)=>({marker:el.getAttribute('src'),source:String(index+1)}))
  const data=await feishuWord(body,images,async src=>({type:'png',data:bytes(+src),width:100,height:45}))
  const file=new File([Buffer.from(data,'base64')],'样稿.docx')
  const xml=strFromU8(unzipSync(Buffer.from(data,'base64'))['word/document.xml'])
  return {...await read(file),xml}
}
const p=text=>'<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>'
const cell=(text,props='')=>'<w:tc><w:tcPr>'+props+'</w:tcPr>'+p(text)+'</w:tc>'
const row=(...cells)=>'<w:tr>'+cells.join('')+'</w:tr>'
const grid=rows=>fixture('<w:tbl>'+rows+'</w:tbl>')

test('DOCX roundtrip preserves column and row spans, headers, repeated images, captions, alignment and notes',async()=>{
  const {draft,root}=await roundTrip('<h1>带图样稿</h1><p>表一</p><table>'+
    '<thead><tr><th colspan="3">数据</th></tr></thead><tbody>'+
    '<tr><td colspan="2" rowspan="2"><img src="m" alt="图一">甲</td><td align="right">1</td></tr>'+
    '<tr><td align="right">2</td></tr>'+
    '<tr><td>乙</td><td>丙</td><td>3</td></tr></tbody></table>'+
    '<p>附录 <img src="m" alt="图二"></p>')
  assert.equal(draft.title,'带图样稿')
  const rows=root.querySelector('table').rows
  assert.equal(rows[0].cells[0].tagName,'TH')
  assert.equal(rows[0].cells[0].colSpan,3)
  assert.equal(rows[1].cells[0].rowSpan,2)
  assert.equal(rows[1].cells[0].colSpan,2)
  assert.equal(rows[1].cells[1].getAttribute('align'),'right')
  assert.deepEqual(Array.from(rows,r=>Array.from(r.cells,c=>c.textContent.trim())),[['数据'],['甲','1'],['2'],['乙','丙','3']])
  assert.deepEqual([...root.querySelectorAll('img')].map(el=>el.alt),['图一','图二'])
  assert.equal(new Set([...root.querySelectorAll('img')].map(el=>el.getAttribute('src'))).size,1)
})

test('Word continuation cells use the grid coordinate and cannot silently drop text or shift the next column',async()=>{
  const start='<w:vMerge w:val="restart"/>',span='<w:gridSpan w:val="2"/>'
  const {root}=await read(grid(
    row(cell('A'),cell('B',start+span),cell('C',start))+
    row(cell('D'),cell('补注','<w:vMerge/>'+span),cell('','<w:vMerge w:val="continue"/>'))+
    row(cell('E',span),cell('F'),cell('','<w:vMerge/>'))))
  const rows=root.querySelector('table').rows
  assert.equal(rows[0].cells[1].rowSpan,2)
  assert.equal(rows[0].cells[1].colSpan,2)
  assert.equal(rows[0].cells[1].textContent.trim(),'B补注')
  assert.equal(rows[0].cells[2].rowSpan,3)
  assert.equal(rows[1].cells.length,1)
  assert.equal(rows[2].cells.length,2)
  await assert.rejects(plan(grid(row(cell('A',start+span))+row(cell('B','<w:vMerge/>')))),/合并/)
  await assert.rejects(plan(grid(row(cell('A','<w:vMerge/>')))),/合并/)
  for(const k of [0,-1,999999,'bad'])await assert.rejects(plan(grid(row(cell('A','<w:gridSpan w:val="'+k+'"/>')))),/列/)
})

test('Word roundtrip keeps code language, real indentation, blank lines and inline code without turning dollar text into math',async()=>{
  const text='if n < 3:\n    print("$code$")\n\n    return n'
  const {root}=await roundTrip('<pre><code class="language-python">'+text.replace('<','&lt;')+'</code></pre>'+
    '<p>变量 <code>$money$</code>，x<sub>i</sub> 与 10<sup>2</sup>。<a href="https://example.org/n">参考</a></p>')
  assert.ok(root.querySelector('pre code.language-python'))
  assert.equal(root.querySelector('pre code').textContent.replace(/\n$/,''),text)
  assert.equal(root.querySelector('p code').textContent,'$money$')
  assert.equal(root.querySelector('sub').textContent,'i')
  assert.equal(root.querySelector('sup').textContent,'2')
  assert.equal(root.querySelector('a').getAttribute('href'),'https://example.org/n')
  assert.equal(root.querySelector('.article-formula'),null)
})

test('Word draft numbers stay with their text through wrappers and nested lists, including a restart',async()=>{
  const html='<ol start="4"><li><div>样本</div><ul><li>细节</li></ul><p>返回本层</p></li>'+
    '<li><div><p>编号</p></div><ol start="7"><li>下一层</li></ol></li></ol>'+
    '<ol start="10"><li>补充</li></ol><p>4. 字面量</p>'
  const {root,xml}=await roundTrip(html)
  const file=new DOMParser().parseFromString(xml,'application/xml')
  assert.deepEqual([...file.getElementsByTagName('w:p')].map(el=>el.textContent),['4. 样本','细节','返回本层','5. 编号','7. 下一层','10. 补充','4. 字面量'])
  const blocks=Array.from(root.children)
  assert.deepEqual(blocks.map(el=>el.tagName),['OL','OL','P'])
  assert.equal(blocks[0].start,4)
  assert.equal(blocks[0].children.length,2)
  assert.equal(blocks[0].querySelector('li ul li').textContent.trim(),'细节')
  assert.equal(blocks[0].querySelectorAll('li')[0].lastElementChild.textContent.trim(),'返回本层')
  assert.equal(blocks[0].children[1].querySelector('ol').start,7)
  assert.equal(blocks[1].start,10)
  assert.equal(blocks[2].textContent.trim(),'4. 字面量')
})

test('Word numbering reads level IDs and overrides, continues across prose and respects disabled run properties',async()=>{
  const list=(num,level,value)=>'<w:p><w:pPr><w:numPr><w:ilvl w:val="'+level+'"/><w:numId w:val="'+num+'"/></w:numPr></w:pPr><w:r><w:t>'+value+'</w:t></w:r></w:p>'
  const numbering='<w:numbering xmlns:w="urn:w"><w:abstractNum w:abstractNumId="11">'+
    '<w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>'+
    '<w:num w:numId="5"><w:abstractNumId w:val="11"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="6"/></w:lvlOverride></w:num>'+
    '<w:num w:numId="6"><w:abstractNumId w:val="11"/></w:num></w:numbering>'
  const file=fixture(list('5',0,'甲')+list('5',1,'子项')+list('5',0,'乙')+
    '<w:p><w:r><w:rPr><w:b w:val="off"/><w:i w:val="0"/></w:rPr><w:t>说明</w:t></w:r></w:p>'+
    list('5',0,'丙')+list('6',0,'丁'),{'numbering.xml':numbering})
  const {root}=await read(file)
  assert.deepEqual([...root.children].map(el=>el.tagName),['OL','P','OL','OL'])
  assert.deepEqual([...root.querySelectorAll('ol')].map(el=>el.start),[6,8,3])
  assert.equal(root.querySelector('ol ul').textContent.trim(),'子项')
  assert.equal(root.querySelector('strong,em'),null)
})

const relations=rows=>'<Relationships>'+rows.map(([id,url,external])=>'<Relationship Id="'+id+'" Target="'+url+'"'+(external?' TargetMode="External"':'')+'/>').join('')+'</Relationships>'
const drawing=(id,alt='')=>'<w:drawing><wp:docPr descr="'+alt+'"/><a:blip r:embed="'+id+'"/></w:drawing>'
const ns='xmlns:w="urn:w" xmlns:a="urn:a" xmlns:r="urn:r" xmlns:wp="urn:wp" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'

test('Word resolves Unicode and escaped media names once, chooses one bitmap fallback and ignores deleted and hidden text',async()=>{
  const choice=(chosen,fallback)=>'<mc:AlternateContent xmlns:mc="urn:mc"><mc:Choice>'+chosen+'</mc:Choice><mc:Fallback>'+fallback+'</mc:Fallback></mc:AlternateContent>'
  const file=fixture('<w:p><w:del><w:r><w:t>撤回信息</w:t></w:r></w:del><w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏信息</w:t></w:r>'+
    '<w:r><w:t>图前</w:t>'+choice(drawing('pic','数据 A'),drawing('fallback','预览 A'))+
    '<w:t>中段</w:t>'+choice(drawing('unsupported'),drawing('fallback','兼容图'))+'<w:t>图后</w:t>'+drawing('pic','数据 B')+'</w:r></w:p>',{
    '_rels/document.xml.rels':relations([['pic','media/'+encodeURIComponent('第 1 图 #.png')],['fallback','/word/media/副本%202.png'],['unsupported','media/unused.wmf']]),
    'media/第 1 图 #.png':bytes(1),'media/副本 2.png':bytes(2),'media/unused.wmf':'non-raster','media/other.png':bytes(3)
  })
  const {root,draft}=await read(file)
  assert.deepEqual([...root.querySelectorAll('img')].map(el=>[el.alt,el.getAttribute('src')]),[
    ['数据 A','/_linkgo/files/image/1.png'],['兼容图','/_linkgo/files/image/2.png'],['数据 B','/_linkgo/files/image/1.png']])
  assert.equal(root.textContent.trim(),'图前中段图后')
  assert.doesNotMatch(draft.markdown,/隐藏信息|撤回信息|副本|第 1 图|wmf/)
})

test('Word import refuses ambiguous or external image relations without consulting the network',async t=>{
  t.mock.method(globalThis,'fetch',async()=>assert.fail('unexpected network'))
  const sample=rows=>fixture('<w:p><w:r>'+drawing('pic')+'</w:r></w:p>',{
    '_rels/document.xml.rels':relations(rows),'media/image1.png':bytes(1),'media/image2.png':bytes(2)})
  await assert.rejects(plan(sample([['pic','media/image1.png',true]])),/外链图片/)
  await assert.rejects(plan(sample([['pic','media/image1.png'],['pic','media/image2.png']])),/重复/)
  for(const target of ['media/..%2Fimage1.png','media/%2e%2e%5cimage1.png','https://example.org/image1.png'])
    await assert.rejects(plan(sample([['pic',target]])),/外链图片/)
})

test('Word imports referenced notes and bookmarks with scoped internal links and separate media relationships',async()=>{
  const note=(type,id,text)=>'<w:'+type+' w:id="'+id+'"><w:p><w:r><w:'+type+'Ref/><w:t>'+text+'</w:t></w:r></w:p></w:'+type+'>'
  const contents='<w:p><w:bookmarkStart w:id="1" w:name="targetA"/><w:r><w:t>段首</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>'+
    '<w:p><w:r><w:t>正文</w:t>'+drawing('id1','正文图')+'<w:footnoteReference w:id="7"/><w:endnoteReference w:id="1"/></w:r>'+
    '<w:hyperlink w:anchor="targetA"><w:r><w:t>回到段首</w:t></w:r></w:hyperlink></w:p>'
  const extras={
    'footnotes.xml':'<w:footnotes '+ns+'>'+note('footnote',-1,'分隔符')+note('footnote',5,'未引用备注')+
      '<w:footnote w:id="7"><w:p><w:r><w:footnoteRef/><w:t>脚注文字</w:t>'+drawing('id1','注释图')+'</w:r>'+
      '<w:hyperlink r:id="id2"><w:r><w:t>参考资料</w:t></w:r></w:hyperlink></w:p></w:footnote></w:footnotes>',
    'endnotes.xml':'<w:endnotes '+ns+'>'+note('endnote',1,'尾注文字')+'</w:endnotes>',
    'comments.xml':'<w:comments '+ns+'>'+note('comment',1,'私人讨论')+'</w:comments>',
    '_rels/document.xml.rels':relations([['id1','media/a.png']]),
    '_rels/footnotes.xml.rels':relations([['id1','media/b.png'],['id2','https://example.org/notes',true]]),
    'media/a.png':bytes(8),'media/b.png':bytes(9)
  }
  const {root,draft}=await read(fixture(contents,extras))
  assert.match(root.textContent,/段首.*正文.*回到段首.*脚注文字.*参考资料.*尾注文字/s)
  assert.doesNotMatch(draft.markdown,/未引用备注|分隔符|私人讨论|targetA/)
  assert.deepEqual([...root.querySelectorAll('img')].map(el=>el.getAttribute('src')),['/_linkgo/files/image/8.png','/_linkgo/files/image/9.png'])
  assert.equal(root.querySelector('a[href^="https:"]').getAttribute('href'),'https://example.org/notes')
  const links=[...root.querySelectorAll('a[href^="#"]')]
  assert.ok(links.length>=3)
  for(const link of links)assert.ok(root.querySelector('[data-lg-anchor="'+link.getAttribute('href').slice(1)+'"]'))
  await assert.rejects(plan(fixture(contents,{...extras,'footnotes.xml':'<w:footnotes '+ns+'/>'})),/脚注/)
})

const mr=value=>'<m:r><m:t>'+value+'</m:t></m:r>'
const math=value=>'<m:oMath>'+value+'</m:oMath>'
const display=value=>'<m:oMathPara>'+math(value)+'</m:oMathPara>'
const expr=value=>'<m:e>'+value+'</m:e>'
const run=value=>'<w:r><w:t>'+value+'</w:t></w:r>'
function equations(root,count){
  const rendered=JSDOM.fragment(formulaBody([...root.children].map(item=>item.outerHTML).join('')))
  assert.equal(rendered.querySelectorAll('img.math-inline,img.math-display').length,count)
  return rendered
}
test('Word native math becomes editable inline and display TeX next to ordinary prose and inside cells',async()=>{
  const square='<m:sSup>'+expr(mr('𝑥'))+'<m:sup>'+mr('2')+'</m:sup></m:sSup>'
  const fraction='<m:f><m:fPr><m:type m:val="bar"/></m:fPr><m:num>'+mr('a+b')+'</m:num><m:den>'+
    '<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>'+expr(square+mr('+1'))+'</m:rad></m:den></m:f>'
  const ratio=mr('y=')+fraction
  const {root,draft}=await read(fixture('<w:p>'+run('计算')+math(mr('α≤β'))+run('，然后看下式。')+'</w:p>'+
    '<w:p>'+display(ratio)+'</w:p><w:tbl><w:tr><w:tc><w:p>'+math(square)+'</w:p></w:tc><w:tc><w:p>'+run('平方')+
    '</w:p></w:tc></w:tr></w:tbl><w:p>'+run('尾段')+'</w:p>'))
  assert.match(draft.markdown,/计算\$\\alpha(?:\{\}| )?\\leq(?:\{\}| )?\\beta(?:\{\})?\$，然后看下式。/)
  assert.ok(draft.markdown.includes('$$y=\\frac{a+b}{\\sqrt{x^{2}+1}}$$'))
  const rendered=equations(root,3)
  assert.equal(rendered.querySelectorAll('img.math-display').length,1)
  assert.equal(rendered.querySelector('table img.math-inline').alt,'x^{2}')
  assert.equal(rendered.lastChild.textContent,'尾段')
})
test('Word operator limits, visible delimiters and matrices retain both bounds and cell order',async()=>{
  const range='<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/></m:naryPr>'+
    '<m:sub>'+mr('i=1')+'</m:sub><m:sup>'+mr('n')+'</m:sup>'+expr('<m:sSub>'+expr(mr('x'))+'<m:sub>'+mr('i')+'</m:sub></m:sSub>')+'</m:nary>'
  const matrix='<m:m>'+[[1,2],[3,4]].map(row=>'<m:mr>'+row.map(item=>expr(mr(item))).join('')+'</m:mr>').join('')+'</m:m>'
  const brackets='<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>'+expr(matrix)+'</m:d>'
  const {root,draft}=await read(fixture(display(range)+'<w:p>'+run('矩阵')+math(brackets)+run('。')+'</w:p>'))
  assert.match(draft.markdown,/\\sum\\limits_\{i=1\}\^\{n\}\{?x_\{i\}/)
  assert.ok(draft.markdown.includes('\\left[\\begin{matrix}1&2\\\\3&4\\end{matrix}\\right]'))
  const rendered=equations(root,2)
  assert.equal(rendered.querySelectorAll('.math-display').length,1)
})
test('Word literal text inside expressions stays text and hidden/deleted math never leaks',async()=>{
  const literal='<m:r><m:rPr><m:nor/></m:rPr><m:t>折扣 20% &amp; A_B</m:t></m:r>'
  const {root,draft}=await read(fixture('<w:p><w:del>'+math(mr('old'))+'</w:del>'+run('结果')+math(literal)+
    math(mr('∈ℝ'))+run('2 组')+'</w:p>'))
  assert.doesNotMatch(draft.markdown,/old/)
  assert.ok(draft.markdown.includes('\\text{折扣 20\\% \\& A\\_B}'))
  assert.ok(draft.markdown.includes('\\mathbb{R}'))
  assert.equal(equations(root,2).textContent,'结果2 组')
})
test('Word rejects an unsupported or damaged math subtree instead of silently consuming part of it',async()=>{
  const unsupported=['','<m:f><m:num>'+mr('n')+'</m:num></m:f>',mr('a')+'<m:phant>'+expr(mr('secret'))+'</m:phant>',
    '<m:sSup>'+expr(mr('x'))+'<m:sup/></m:sSup>','<m:d>'+expr(mr('a'))+'<m:bad/></m:d>',
    '<m:m><m:mr>'+expr(mr('a'))+'</m:mr><m:mr>'+expr(mr('b'))+expr(mr('c'))+'</m:mr></m:m>',
    '<m:box><m:e>'.repeat(100)+mr('x')+'</m:e></m:box>'.repeat(100)]
  for(const source of unsupported)await assert.rejects(plan(fixture('<w:p>'+run('开头')+math(source)+run('文尾')+'</w:p>')),/公式/)
})

test('Word formulas keep cell separators, following digits and labels across Markdown and Notion conversion',async()=>{
  const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
  const {openMarkdown}=await import('../../studio/src/markdown.ts')
  const {inspectMarkdown}=await import('../../studio/src/markdownImport.ts')
  const {notionBlocks}=await import('../../studio/src/notionPageBlocks.ts')
  const matrix='<m:m><m:mr>'+expr(mr('1'))+expr(mr('2'))+'</m:mr></m:m>'
  const word=fixture('<w:p>'+run('边界')+math(mr('a&lt;b'))+run('2 组')+'</w:p>'+
    '<w:p>'+display('<m:limLow><m:e><m:groupChr>'+expr(mr('x−y'))+'</m:groupChr></m:e><m:lim>'+
      '<m:r><m:rPr><m:nor/></m:rPr><m:t>偏差</m:t></m:r></m:lim></m:limLow>')+'</w:p>'+
    '<w:tbl><w:tr><w:tc><w:p>'+math(matrix)+'</w:p></w:tc><w:tc><w:p>'+math(mr('x|y'))+'</w:p></w:tc></w:tr></w:tbl>')
  const {root,draft}=await read(word)
  const expected=['a<b','\\underset{\\text{偏差}}{\\underbrace{x-y}}','\\begin{matrix}1&2\\end{matrix}','x\\vert{}y']
  const article=root=>[...equations(root,4).querySelectorAll('img')].map(el=>el.alt.trim())
  assert.deepEqual(article(root),expected)
  const out=await exportMarkdown({...openMarkdown(draft),title:draft.title},signal(),()=>{})
  const file=new File([out.blob],out.filename)
  const restored=await importMarkdown(await inspectMarkdown(file,[file],new Map(),signal()),signal(),()=>{})
  const view=JSDOM.fragment(renderDraftBody(restored))
  assert.deepEqual(article(view),expected)
  const [p,formula,table]=notionBlocks(view)
  assert.equal(p.paragraph.rich_text[1].equation.expression,expected[0])
  assert.equal(p.paragraph.rich_text[2].text.content,'2 组')
  assert.equal(formula.equation.expression,expected[1])
  assert.deepEqual(table.table.children[0].table_row.cells.map(c=>c[0].equation.expression),expected.slice(2))
})
test('Word shows one representation of each formula and preserves hidden run boundaries',async()=>{
  const secret='<m:r><m:rPr/><w:rPr><w:vanish/></w:rPr><m:t>机密</m:t></m:r>'
  const f='<m:func><m:fName>'+mr('sin')+'</m:fName>'+expr('<m:d>'+expr(mr('θ'))+'</m:d>')+'</m:func>'
  const xml='<w:p><w:r><w:rPr><w:vanish/></w:rPr>'+math(mr('hidden'))+'</w:r>'+
    math(mr('y=')+secret+f)+run('，')+math(mr('ℎ')+'<m:acc><m:accPr><m:chr m:val="⃗"/></m:accPr>'+expr(mr('a'))+'</m:acc>')+
    '</w:p><w:moveFrom>'+display(mr('inactive'))+'</w:moveFrom><w:moveTo>'+display(mr('a→b'))+'</w:moveTo>'
  const {root,draft}=await read(fixture(xml))
  assert.doesNotMatch(draft.markdown,/hidden|机密|inactive/)
  assert.match(draft.markdown,/\\operatorname\{sin\}/)
  assert.equal(equations(root,3).querySelector('img.math-display').alt,'a\\to{}b')
  await assert.rejects(plan(fixture('<w:unknown>'+math(mr('a'))+'</w:unknown>')),/公式/)
})

test('Word document links preserve external fragment targets, email addresses and telephone numbers',async()=>{
  const links=['https://example.org/guide?item=1&lang=zh#section#part','https://example.org/guide#公式',
    'mailto:sample@example.org?subject=Hello','tel:+12345']
  const {root}=await roundTrip('<p>'+links.map((link,i)=>'<a href="'+link.replace(/&/g,'&amp;')+'">链接'+i+'</a>').join('、')+'</p>')
  assert.deepEqual([...root.querySelectorAll('a')].map(el=>el.href),links.map(link=>new URL(link).href))
  const source=fixture('<w:p><w:hyperlink r:id="external" w:anchor="part1">'+run('完整链接')+'</w:hyperlink>'+
    '<w:hyperlink r:id="other" w:anchor="ignored">'+run('本地路径')+'</w:hyperlink></w:p>',{
    '_rels/document.xml.rels':'<Relationships><Relationship Id="external" Target="https://example.org/#part1" TargetMode="External"/>'+
    '<Relationship Id="other" Target="file:///C:/private" TargetMode="External"/></Relationships>'})
  const {root:imported}=await read(source)
  assert.deepEqual([...imported.querySelectorAll('a')].map(e=>e.href),['https://example.org/#part1'])
  assert.equal(imported.textContent.trim(),'完整链接本地路径')
})
test('Word renders quotations with an actual left border and restores their depth, code and separators',async()=>{
  const {root,xml}=await roundTrip('<p>正文</p><blockquote><p><strong>引言</strong></p>'+
    '<blockquote><p>二级引文</p></blockquote><p>补充</p><pre><code class="language-python">if n:\n    run()</code></pre></blockquote>'+
    '<hr><p>文末</p>')
  assert.match(xml,/<w:left [^>]*w:val="single"/)
  const quote=root.querySelector('blockquote')
  assert.equal(quote.querySelector('strong').textContent,'引言')
  assert.equal(quote.querySelector('blockquote').textContent.trim(),'二级引文')
  assert.equal(quote.querySelector('pre code.language-python').textContent.trimEnd(),'if n:\n    run()')
  assert.equal(root.querySelectorAll('hr').length,1)
  assert.equal(root.lastElementChild.textContent,'文末')
})
test('native Word quote styles do not absorb the next normal paragraph or discard a named separator',async()=>{
  const p=(name,text)=>'<w:p><w:pPr><w:pStyle w:val="'+name+'"/></w:pPr>'+run(text)+'</w:p>'
  const {root}=await read(fixture(p('Quote','第一段')+p('c21','第二段')+p('normal','正文')+p('LinkGoRule','有字的段落'),{
    'styles.xml':'<w:styles xmlns:w="w"><w:style w:styleId="c21"><w:name w:val="明显引用"/></w:style></w:styles>'}))
  const q=root.querySelector('blockquote')
  assert.deepEqual([...q.querySelectorAll('p')].map(el=>el.textContent),['第一段','第二段'])
  assert.equal(q.nextElementSibling.textContent,'正文')
  assert.equal(root.lastElementChild.textContent,'有字的段落')
})

test('Word keeps quoted prose, code, tables and separators inside the original list item',async()=>{
  const {root}=await roundTrip('<p>前言</p><ol start="4"><li><p>题目 A</p><blockquote><p>引用一</p><p>引用二</p></blockquote>'+
    '<pre><code class="language-python">if x:\n    y</code></pre>'+
    '<table><tr><th>列</th></tr><tr><td>值</td></tr></table><hr><p>尾句</p></li>'+
    '<li>题目 B<ul><li>下一层<pre><code>nested()</code></pre>结束</li></ul></li></ol><p>后文</p>')
  assert.equal(root.querySelectorAll('ol').length,1)
  const list=root.querySelector('ol')
  assert.equal(list.start,4)
  assert.equal(list.children.length,2)
  const [a,b]=list.children
  assert.deepEqual([...a.querySelectorAll('blockquote p')].map(p=>p.textContent),['引用一','引用二'])
  assert.equal(a.querySelector('pre code.language-python').textContent.trimEnd(),'if x:\n    y')
  assert.equal(a.querySelector('td').textContent.trim(),'值')
  assert.equal(a.querySelectorAll('hr').length,1)
  assert.ok(a.textContent.trim().endsWith('尾句'))
  assert.equal(b.querySelector('ul li pre').textContent.trim(),'nested()')
  assert.equal(root.lastElementChild.textContent,'后文')
})
test('a quoted list and its nested reference keep separate levels',async()=>{
  const {root}=await roundTrip('<blockquote><h3>说明</h3><ol start="3"><li>片段<blockquote>注释</blockquote>继续</li><li>末句</li></ol></blockquote><p>边界</p>')
  const quote=root.querySelector('blockquote')
  assert.equal(quote.querySelector('h3').textContent,'说明')
  assert.equal(quote.querySelector('ol').children.length,2)
  assert.equal(quote.querySelector('li blockquote').textContent.trim(),'注释')
  assert.equal(quote.querySelector('li').textContent.replace(/\s/g,''),'片段注释继续')
  assert.equal(root.lastElementChild.textContent,'边界')
})

test('Word lists keep numbered headings, continued headings, bullet headings and their children',async()=>{
  const html='<ol start="7"><li><h3>提交</h3><p>继续</p><h5>补充</h5>'+
    '<ul><li><h4>细节</h4></li></ul></li><li>检查</li></ol>'
  const {root,draft,xml}=await roundTrip(html)
  assert.equal(root.firstElementChild.tagName,'OL',draft.markdown)
  assert.equal(root.firstElementChild.start,7)
  assert.equal(root.firstElementChild.children.length,2)
  assert.equal(root.querySelector('ol > li > h3')?.textContent,'提交',draft.markdown)
  assert.equal(root.querySelector('ol > li > h5')?.textContent,'补充',draft.markdown)
  assert.equal(root.querySelector('ol ul li h4')?.textContent,'细节',draft.markdown)
  assert.match(xml,/w:outlineLvl w:val="2"/)
  assert.equal(root.textContent.replace(/\s/g,''),'提交继续补充细节检查')
})

test('Word numbers reversed lists, per-item restarts and cell lists by their actual displayed ordinals',async()=>{
  const html='<ol reversed><li>甲</li><li value="7">乙</li><li>丙</li></ol>'+
    '<table><tr><td><ol start="4"><li>表内</li><li value="9">另起</li></ol></td></tr></table>'
  const {root,xml,draft}=await roundTrip(html)
  assert.deepEqual([...xml.matchAll(/<w:t[^>]*>(\d+)\. <\/w:t>/g)].map(m=>+m[1]),[3,7,6,4,9])
  assert.deepEqual([...root.querySelectorAll('ol')].map(ol=>ol.start),[3,7,6,4,9],draft.markdown)
})

test('Word preserves task state for Markdown and HTML checkboxes but leaves literal symbols alone',async()=>{
  const html='<ul><li><span class="md-check">☑</span> 完成</li>'+
    '<li><input type="checkbox"> 待办</li><li><input type="checkbox" checked> <strong>核对</strong></li>'+
    '<li>文字 ☑ 示例</li></ul>'
  const {root,draft}=await roundTrip(html)
  assert.deepEqual([...root.querySelectorAll('li .md-check')].map(x=>x.textContent),['☑','☐','☑'],draft.markdown)
  assert.equal(root.querySelector('li strong')?.textContent,'核对')
  assert.match(draft.markdown,/文字 ☑ 示例/)
  const {notionBlocks}=await import('../../studio/src/notionPageBlocks.ts')
  assert.deepEqual(notionBlocks(root).map(b=>b.to_do?.checked),[true,false,true,undefined])
})

test('Word native task controls preserve the current state without copying placeholder characters, deleted or hidden runs',async()=>{
  const checkbox=(flag,text,prop='')=>'<w:sdt xmlns:v="http://schemas.microsoft.com/office/word/2010/wordml">'+
    '<w:sdtPr><v:checkbox><v:checked v:val="'+flag+'"/><v:checkedState v:val="2612"/><v:uncheckedState v:val="2610"/></v:checkbox></w:sdtPr>'+
    '<w:sdtContent><w:del><w:r><w:delText>撤回</w:delText></w:r></w:del><w:r>'+prop+'<w:t>'+text+'</w:t></w:r></w:sdtContent></w:sdt>'
  const row=(box,label)=>'<w:p><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr>'+box+'<w:r><w:t> '+label+'</w:t></w:r></w:p>'
  const {root,draft}=await read(fixture(row(checkbox('1','☒'),'完成')+row(checkbox('false','☐'),'未开始')+
    row(checkbox('on','☒','<w:rPr><w:vanish/></w:rPr>'),'隐藏标识')+
    '<w:p><w:r><w:t>正文</w:t></w:r>'+checkbox('1','☒')+'<w:r><w:t>继续</w:t></w:r></w:p>'+
    '<w:p>'+checkbox('0','这段解释不能被吞掉')+'</w:p>',{
    'numbering.xml':'<w:numbering xmlns:w="urn:w"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>'}))
  assert.deepEqual([...root.querySelectorAll('li .md-check')].map(n=>n.textContent),['☑','☐'],draft.markdown)
  assert.match(root.textContent,/正文☑\s*继续/)
  assert.match(root.textContent,/这段解释不能被吞掉/)
  assert.doesNotMatch(root.textContent,/撤回|☒/)
})

test('Word derived paragraph styles keep list numbering, reset overrides and outline levels without copying old tracked formatting',async()=>{
  const para=(id,text,extra='')=>'<w:p><w:pPr><w:pStyle w:val="'+id+'"/>'+extra+'</w:pPr><w:r><w:t>'+text+'</w:t></w:r></w:p>'
  const style=(id,parent='',props='')=>'<w:style w:type="paragraph" w:styleId="'+id+'"><w:name w:val="'+id+'"/>'+
    (parent?'<w:basedOn w:val="'+parent+'"/>':'')+'<w:pPr>'+props+'</w:pPr></w:style>'
  const num=id=>'<w:numPr><w:numId w:val="'+id+'"/></w:numPr>'
  const outline='<w:outlineLvl w:val="2"/>'
  const {root,draft}=await read(fixture(para('Entry','第一步')+para('Entry','第二步')+para('Entry','备注',num('0')+'<w:outlineLvl w:val="9"/>')+
    para('Entry','第三步')+para('Loop','普通文字','<w:pPrChange><w:pPr>'+num('3')+outline+'</w:pPr></w:pPrChange>'),{
    'styles.xml':'<w:styles xmlns:w="urn:w">'+style('List','',num('3'))+style('Sub','List',outline)+style('Entry','Sub')+
      style('Loop','Loop')+'</w:styles>',
    'numbering.xml':'<w:numbering xmlns:w="urn:w"><w:abstractNum w:abstractNumId="5"><w:lvl w:ilvl="0"><w:start w:val="2"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="3"><w:abstractNumId w:val="5"/></w:num></w:numbering>'}))
  assert.deepEqual([...root.children].map(n=>n.tagName),['OL','P','OL','P'],draft.markdown)
  assert.deepEqual([...root.querySelectorAll('ol')].map(n=>n.start),[2,4])
  assert.deepEqual([...root.querySelectorAll('li h3')].map(n=>n.textContent),['第一步','第二步','第三步'])
  assert.equal(root.lastElementChild.textContent,'普通文字')
})

test('Word character styles keep authorship emphasis while hidden inherited runs never import notes or media',async()=>{
  const styles='<w:styles xmlns:w="urn:w">'+
    '<w:style w:styleId="Internal" w:type="character"><w:rPr><w:vanish/></w:rPr></w:style>'+
    '<w:style w:styleId="InternalChild" w:type="character"><w:basedOn w:val="Internal"/></w:style>'+
    '<w:style w:styleId="Secret" w:type="paragraph"><w:rPr><w:webHidden/></w:rPr></w:style>'+
    '<w:style w:styleId="Strong" w:type="character"><w:rPr><w:b/></w:rPr></w:style>'+
    '<w:style w:styleId="Stress" w:type="character"><w:basedOn w:val="Strong"/><w:rPr><w:i/></w:rPr></w:style>'+
    '</w:styles>'
  const run=(style,text,extra='')=>'<w:r><w:rPr><w:rStyle w:val="'+style+'"/>'+extra+'</w:rPr><w:t>'+text+'</w:t></w:r>'
  const file=fixture('<w:p>'+run('InternalChild','内部备注')+run('InternalChild','可见内容','<w:vanish w:val="off"/>')+
    run('Stress','强调')+'<w:r><w:t>，</w:t></w:r>'+run('Stress','接续','<w:b w:val="0"/>')+'</w:p>'+
    '<w:p><w:pPr><w:pStyle w:val="Secret"/></w:pPr><w:r><w:t>隐藏段落</w:t><w:footnoteReference w:id="5"/>'+drawing('private')+'</w:r></w:p>'+
    '<w:p><w:r><w:rPr><w:rPrChange><w:rPr><w:rStyle w:val="Internal"/></w:rPr></w:rPrChange></w:rPr><w:t>末段</w:t></w:r></w:p>',
    {'styles.xml':styles})
  const {root,draft}=await read(file)
  assert.equal(root.textContent.replace(/\s/g,''),'可见内容强调，接续末段',draft.markdown)
  assert.equal(root.querySelector('strong')?.textContent,'强调')
  assert.equal([...root.querySelectorAll('em')].map(n=>n.textContent).join(''),'强调接续')
  assert.doesNotMatch(draft.markdown,/内部备注|隐藏段落|private/)
})

test('Word keeps a list within a quoted part of an outer item, then returns to the quote and the parent in order',async()=>{
  for(const nested of ['<ul><li>要点一</li><li>要点二</li></ul>','<ol start="7"><li>要点一</li><li>要点二</li></ol>']){
    const {root,draft}=await roundTrip('<p>序文</p><ol start="12"><li><p>说明</p><blockquote><p>案例</p>'+nested+
      '<p>补充</p></blockquote><p>尾段</p></li><li>结束</li></ol><p>后文</p>')
    assert.deepEqual([...root.children].map(n=>n.tagName),['P','OL','P'],draft.markdown)
    const list=root.querySelector('ol')
    assert.equal(list.start,12)
    assert.equal(list.children.length,2)
    const first=list.firstElementChild,quote=first.querySelector('blockquote')
    assert.equal(quote?.parentElement,first,draft.markdown)
    assert.equal(quote.textContent.replace(/\s/g,''),'案例要点一要点二补充')
    assert.deepEqual([...quote.querySelectorAll('li')].map(n=>n.textContent.trim()),['要点一','要点二'])
    assert.equal(first.lastElementChild.textContent,'尾段')
    assert.equal(list.lastElementChild.textContent.trim(),'结束')
  }
})

test('a Word excerpt beginning mid-list keeps siblings together and does not invent skipped parent levels',async()=>{
  const item=(level,word)=>'<w:p><w:pPr><w:numPr><w:ilvl w:val="'+level+'"/><w:numId w:val="1"/></w:numPr></w:pPr>'+
    '<w:r><w:t>'+word+'</w:t></w:r></w:p>'
  const file=fixture(item(2,'甲')+item(2,'乙')+item(5,'子甲')+item(5,'子乙')+item(2,'丙')+item(0,'新项'),{
    'numbering.xml':'<w:numbering xmlns:w="urn:w"><w:abstractNum w:abstractNumId="3">'+
      '<w:lvl w:ilvl="2"><w:start w:val="6"/></w:lvl><w:lvl w:ilvl="5"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>'+
      '<w:num w:numId="1"><w:abstractNumId w:val="3"/></w:num></w:numbering>'})
  const {root,draft}=await read(file)
  assert.deepEqual([...root.children].map(n=>[n.tagName,n.start,n.children.length]),[['OL',6,3],['OL',1,1]],draft.markdown)
  const second=root.firstElementChild.children[1]
  assert.deepEqual([...second.querySelectorAll('ul > li')].map(n=>n.textContent.trim()),['子甲','子乙'])
  assert.equal(root.firstElementChild.children[2].textContent.trim(),'丙')
  assert.equal(root.lastElementChild.textContent.trim(),'新项')
})

const fieldRun=value=>'<w:r>'+value+'</w:r>'
const fieldMark=kind=>fieldRun('<w:fldChar w:fldCharType="'+kind+'"/>')
const fieldText=value=>fieldRun('<w:t>'+value+'</w:t>')
const fieldCommand=words=>words.map(part=>fieldRun('<w:instrText xml:space="preserve">'+part+'</w:instrText>')).join('')
const wordField=(words,content)=>fieldMark('begin')+fieldCommand(words)+fieldMark('separate')+content+fieldMark('end')
const simpleField=(cmd,content)=>'<w:fldSimple w:instr="'+cmd+'">'+content+'</w:fldSimple>'

test('Word hyperlink fields preserve formatted display runs, split instructions, fragments and bookmark targets',async()=>{
  const {root,draft}=await read(fixture('<w:p><w:bookmarkStart w:id="1" w:name="partA"/>'+fieldText('章节')+'</w:p>'+
    '<w:p>'+fieldText('请看')+
    wordField([' HYPER','LINK "https://example.org/docs?q=1&amp;item=2"',' \\o "提示文字" \\l "fig1" \\t "_blank" '],
      fieldRun('<w:rPr><w:b/></w:rPr><w:t>图示</w:t>')+fieldText('说明'))+
    fieldText('，或')+simpleField(' HYPERLINK \\l &quot;partA&quot; ',fieldText('回到章节'))+fieldText('。')+'</w:p>'+
    '<w:p>'+simpleField(' hyperlink &quot;mailto:someone@example.org&quot; ',fieldText('邮件'))+
    wordField(['HYPERLINK tel:+12025550123'],fieldText('电话'))+'</w:p>'))
  const links=[...root.querySelectorAll('a')]
  assert.equal(links.length,4)
  assert.equal(links[0].getAttribute('href'),'https://example.org/docs?q=1&item=2#fig1')
  assert.equal(links[0].querySelector('strong').textContent,'图示')
  assert.equal(links[0].textContent,'图示说明')
  assert.equal(links[1].textContent,'回到章节')
  assert.ok(root.querySelector('[data-lg-anchor="'+links[1].getAttribute('href').slice(1)+'"]'))
  assert.equal(links[2].getAttribute('href'),'mailto:someone@example.org')
  assert.equal(links[3].getAttribute('href'),'tel:+12025550123')
  assert.match(root.textContent,/请看图示说明，或回到章节。/)
  assert.doesNotMatch(draft.markdown,/HYPERLINK|提示文字|_blank|instrText/i)
})

test('Word field boundaries cannot swallow adjacent prose, structural links, images or code',async()=>{
  const link='https://example.org/content'
  const nodes='<w:p>'+fieldText('甲')+fieldRun('<w:fldChar w:fldCharType="begin"/><w:instrText>HYPERLINK "'+link+
    '"</w:instrText><w:fldChar w:fldCharType="separate"/><w:t>正文</w:t><w:fldChar w:fldCharType="end"/><w:t>乙</w:t>')+
    wordField(['HYPERLINK '+link+'#image'],fieldRun('<w:drawing><wp:docPr descr="点图"/><a:blip r:embed="img"/></w:drawing>'))+
    wordField(['HYPERLINK '+link+'#outer'],'<w:hyperlink r:id="native">'+fieldText('已有链接')+'</w:hyperlink>')+
    fieldText('末段')+'</w:p><w:p><w:pPr><w:pStyle w:val="LinkGoCode"/></w:pPr>'+
    wordField(['HYPERLINK '+link+'#code'],fieldText('echo code'))+'</w:p>'
  const {root}=await read(fixture(nodes,{
    '_rels/document.xml.rels':'<Relationships><Relationship Id="img" Target="media/a.png"/>'+
      '<Relationship Id="native" Target="https://example.org/native" TargetMode="External"/></Relationships>',
    'media/a.png':bytes(7)
  }))
  const links=[...root.querySelectorAll('a')]
  assert.deepEqual(links.map(a=>a.getAttribute('href')),[link,link+'#image','https://example.org/native'])
  assert.equal(links[0].textContent,'正文')
  assert.equal(links[1].querySelector('img').alt,'点图')
  assert.equal(links[2].textContent,'已有链接')
  assert.match(root.textContent,/甲正文乙[\s\S]*已有链接末段/)
  assert.match(root.querySelector('pre').textContent,/echo code/)
})

test('Word unsupported, malformed, deleted and hidden field instructions remain inert',async t=>{
  let requests=0
  t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('never')})
  const commands=['HYPERLINK "file:///C:/private.docx"','HYPERLINK javascript:bad','HYPERLINK "https://example.org',
    'HYPERLINK \\l "broken"','HYPERLINK "https://u:p@example.org/"','INCLUDETEXT "https://example.org/remote"',
    'HYPERLINK "https://public.example/" \\other "hidden"']
  const links=commands.map((word,i)=>wordField([word],fieldText('保留'+i))).join('')
  const broken=fieldMark('begin')+fieldCommand(['HYPERLINK "https://example.org/"'])+fieldMark('separate')+fieldText('未结束')
  const deleted='<w:del>'+wordField(['HYPERLINK "https://removed.example"'],fieldText('删除'))+'</w:del>'
  const hidden=fieldMark('begin')+fieldRun('<w:rPr><w:vanish/></w:rPr><w:instrText>HYPERLINK https://secret.example/</w:instrText>')+
    fieldMark('separate')+fieldText('显式')+fieldMark('end')
  const {root,draft}=await read(fixture('<w:p>'+links+deleted+hidden+broken+'</w:p><w:p>'+fieldText('后段')+fieldMark('end')+'</w:p>'))
  assert.equal(requests,0)
  assert.equal(root.querySelectorAll('a').length,0)
  assert.doesNotMatch(draft.markdown,/private|example|javascript|HYPERLINK|INCLUDETEXT|删除|hidden|file:|instrText/i)
  assert.equal(root.textContent.replace(/\s/g,''),commands.map((_,i)=>'保留'+i).join('')+'显式未结束后段')
})

test('Word bookmark references only become links when requested and the target is visible',async()=>{
  const raw='<w:p><w:bookmarkStart w:id="7" w:name="_Ref7"/>'+fieldText('可见的目标段')+'</w:p>'+
    '<w:p><w:del><w:bookmarkStart w:id="8" w:name="deleted"/>'+fieldText('删除')+'</w:del>'+
    simpleField('REF _Ref7 \\h \\* MERGEFORMAT',fieldText('见前文'))+
    wordField([' PAGE','REF "_Ref7" \\h '],fieldText('第三页'))+
    wordField([' NOTEREF _Ref7 \\h '],fieldText('注释'))+
    simpleField(' REF _Ref7 \\p',fieldText('普通引用'))+
    wordField([' REF deleted \\h '],fieldText('失效引用'))+
    simpleField(' HYPERLINK \\l &quot;deleted&quot; ',fieldText('失效链接'))+
    simpleField(' HYPERLINK &quot;https://hidden.example.org&quot; ',fieldRun('<w:rPr><w:vanish/></w:rPr><w:t>隐藏</w:t>'))+
    '</w:p>'
  const {root,draft}=await read(fixture(raw))
  const links=[...root.querySelectorAll('a')]
  assert.deepEqual(links.map(a=>a.textContent),['见前文','第三页','注释'])
  const anchor=root.querySelector('[data-lg-anchor]').getAttribute('data-lg-anchor')
  assert.ok(links.every(a=>a.getAttribute('href')==='#'+anchor))
  assert.match(root.textContent,/普通引用失效引用失效链接/)
  assert.doesNotMatch(draft.markdown,/word-bookmark|隐藏|删除|hidden.example|_Ref7/)
})

test('Word nested field labels retain native links without interpreting nested instructions',async()=>{
  const target='https://example.org/guide'
  const cmd=['HYPERLINK "'+target+'"']
  const label=fieldText('图')+wordField([' SEQ 图 \\* ARABIC '],fieldText('12'))
  const {root}=await read(fixture('<w:p>'+wordField(cmd,label)+fieldText('，')+
    wordField(['HYPERLINK "https://example.org/outer"'],wordField(cmd,fieldText('内链')))+
    fieldText('。')+wordField(['HYPERLINK "https://example.org/empty"'],fieldRun('<w:rPr><w:vanish/></w:rPr><w:t>无</w:t>'))+'</w:p>'))
  const links=[...root.querySelectorAll('a')]
  assert.deepEqual(links.map(a=>a.textContent),['图12','内链'])
  assert.deepEqual(links.map(a=>a.getAttribute('href')),[target,target])
  assert.equal(root.textContent.trim(),'图12，内链。')
})

const linkedDrawing=(id,info='',picture='',ref='bitmap')=>'<w:r><w:drawing><wp:inline>'+
  '<wp:docPr id="1" name="图" '+info+'>'+(id?'<a:hlinkClick r:id="'+id+'"/>':'')+'</wp:docPr>'+
  '<a:graphic><a:graphicData><pic:pic xmlns:pic="urn:pic"><pic:nvPicPr>'+picture+'</pic:nvPicPr>'+
  '<pic:blipFill><a:blip r:embed="'+ref+'"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'

test('embedded Word drawings preserve click links, image descriptions and actual image order without requesting any URL',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('external site access during import'))
  const doc=fixture('<w:p>'+fieldText('前文')+linkedDrawing('site','descr="图 1：测量"')+
    fieldText('接下图')+linkedDrawing('','','<pic:cNvPr descr="图 2：对照"><a:hlinkClick r:id="detail" tooltip="悬停"/></pic:cNvPr>')+
    fieldText('末段')+'</w:p>',{
    '_rels/document.xml.rels':relations([['bitmap','media/图.png'],['site','https://example.org/图?x=1&amp;y=2#part1',true],
      ['detail','https://example.org/detail#结果',true]]),'media/图.png':bytes(4)})
  const {draft,root}=await read(doc)
  assert.deepEqual(Array.from(root.querySelectorAll('a img'),i=>[i.alt,i.getAttribute('src'),i.closest('a').href]),[
    ['图 1：测量','/_linkgo/files/image/4.png',new URL('https://example.org/图?x=1&y=2#part1').href],
    ['图 2：对照','/_linkgo/files/image/4.png',new URL('https://example.org/detail#结果').href]])
  assert.equal(root.textContent.trim(),'前文接下图末段')
  assert.doesNotMatch(draft.markdown,/悬停|wp:|hlinkClick/)
})

test('Word image links in table cells and note parts resolve per-document relationships, without nested anchors',async()=>{
  const bitmap=linkedDrawing('jump','title="图"')
  const doc=fixture('<w:tbl><w:tr><w:tc><w:p>'+bitmap+'</w:p></w:tc></w:tr></w:tbl>'+
    '<w:p><w:hyperlink r:id="outside">'+bitmap+'</w:hyperlink><w:r><w:footnoteReference w:id="2"/></w:r></w:p>',{
    '_rels/document.xml.rels':relations([['bitmap','media/main.png'],['jump','https://example.org/main',true],['outside','https://example.org/outer',true]]),
    'footnotes.xml':'<w:footnotes '+ns+'><w:footnote w:id="2"><w:p>'+bitmap+'</w:p></w:footnote></w:footnotes>',
    '_rels/footnotes.xml.rels':relations([['bitmap','media/note.png'],['jump','https://example.org/in-note',true]]),
    'media/main.png':bytes(1),'media/note.png':bytes(2)})
  const {root}=await read(doc)
  assert.deepEqual(Array.from(root.querySelectorAll('img'),i=>i.closest('a')?.href),
    ['https://example.org/main','https://example.org/outer','https://example.org/in-note'])
  assert.equal(root.querySelectorAll('a a').length,0)
  assert.ok(root.querySelector('table a img'))
})

test('unsafe, hover-only and non-link drawing actions stay ordinary images while hidden artwork is ignored',async()=>{
  const doc=fixture('<w:p>'+linkedDrawing('local')+linkedDrawing('credentials')+linkedDrawing('macro')+
    linkedDrawing('','','<pic:cNvPr><a:hlinkHover r:id="hover"/></pic:cNvPr>')+
    linkedDrawing('','','<pic:cNvPr><a:hlinkClick r:id="hover" action="program"/></pic:cNvPr>')+
    linkedDrawing('hover','hidden="1" descr="隐藏配图"','','missing')+
    '<w:hyperlink r:id="credentials">'+fieldText('仍保留文字')+'</w:hyperlink></w:p>',{
    '_rels/document.xml.rels':relations([['bitmap','media/a.png'],['local','file:///private.png',true],
      ['credentials','https://author:secret@example.org/private',true],['macro','javascript:bad()',true],
      ['hover','https://example.org/hover',true]]),'media/a.png':bytes(2)})
  const {root,draft}=await read(doc)
  assert.equal(root.querySelectorAll('img').length,5)
  assert.equal(root.querySelectorAll('a').length,0)
  assert.match(root.textContent,/仍保留文字/)
  assert.doesNotMatch(draft.markdown,/private|secret|hover|javascript|隐藏配图/)
})
