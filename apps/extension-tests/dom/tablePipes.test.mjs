import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {hooks} from './studioHooks.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
for(const name of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser'])globalThis[name]=dom.window[name]
const {createEditorRenderer,distributionMarkdown,renderMarkdown,renderMarkdownElement}=await import('../../studio/src/markdown.ts')
const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
const {inspectArchive}=await import('../../studio/src/markdownArchive.ts')
const {inspectMarkdown,importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {platformPaste}=await import('../../studio/src/platformClipboard.ts')
const {openBlock,blockChange,pasteGrid,gridMarkdown}=await import('../../studio/src/editorBlocks.ts')
const {renameResource,replaceResource,articleResources}=await import('../../studio/src/editorResources.ts')
test.after(()=>{hooks.deregister();dom.window.close()})
const {signal}=new AbortController()
const noop=()=>{}
const images=new Map()
const render=src=>renderMarkdownElement(src,images)
const rowData=root=>Array.from(root.querySelectorAll('tr'),row=>Array.from(row.cells,cell=>cell.textContent))

const examples=[
  ['$P(A|B)$','$P(A|B)$','span.article-formula'],
  ['$|a|+|b|$','$|a|+|b|$','span.article-formula'],
  ['\\(a|b\\)','\\(a|b\\)','span.article-formula'],
  ['$$||v||$$','$$||v||$$','span.article-formula'],
  ['\x60npm list | grep abc\x60','npm list | grep abc','code'],
  ['**\x60a||b\x60**','a||b','strong code'],
  ['[选项 A|B](https://example.org/docs?q=x|y)','选项 A|B','a']
]
test('GFM table preview, live rendering, paste and delivery keep inline pipes in their own cell',async()=>{
  const rows=examples.map(([input],i)=>'| '+input+' | 第 '+(i+1)+' 列值 |')
  const raw=['| 表达式 | 结论 |','|:---|---:|',...rows].join('\n')
  const view=render(raw)
  assert.deepEqual(rowData(view),[['表达式','结论'],...examples.map(([,text],i)=>[text,'第 '+(i+1)+' 列值'])])
  for(const [i,[,text,selector]] of examples.entries()){
    const cell=view.querySelectorAll('tbody tr')[i].cells[0]
    assert.equal(cell.querySelector(selector)?.textContent,text)
  }
  const expected=raw.split('\n').map((line,i)=>i<2?line:line.replace(examples[i-2][0],()=>examples[i-2][0].replaceAll('|','\\|'))).join('\n')
  assert.equal(view.querySelector('a').getAttribute('href'),'https://example.org/docs?q=x%7Cy')
  const send=distributionMarkdown(raw,view.innerHTML)
  assert.equal(send,expected)
  assert.equal(distributionMarkdown(send,view.innerHTML),expected)
  assert.equal(createEditorRenderer()(raw,images),view.innerHTML)
  assert.equal(renderMarkdown(expected,images),view.innerHTML)
  const pasted=platformPaste(document.createElement('template'),raw,[])
  assert.equal(pasted,expected)
})

test('a pipe in an image label or a linked destination cannot drop the picture, caption or next column during two ZIP cycles',async()=>{
  const path='/_linkgo/files/image/figure'
  const raw='图 | 说明\n---|---\n[![早|晚]('+path+'#a|b)](https://example.org/h?q=a|b) | 校对完成'
  let source=raw
  for(let cycle=0;cycle<2;cycle++){
    let reads=0
    const doc=await exportMarkdown({title:'图片表格',source,images},signal,noop,async asset=>{
      assert.equal(asset,path)
      reads++
      return new Blob(['image'],{type:'image/png'})
    })
    assert.equal(reads,1)
    const plan=await inspectArchive(new File([doc.blob],doc.filename),signal)
    assert.equal(plan.missing.length,0)
    const restored=await importMarkdown(plan,signal,noop,async()=>path)
    const view=render(restored.markdown)
    assert.equal(view.querySelector('td a img')?.alt,'早|晚')
    assert.equal(view.querySelector('td a')?.getAttribute('href'),'https://example.org/h?q=a%7Cb')
    assert.equal(view.querySelector('td + td')?.textContent,'校对完成')
    assert.equal(view.querySelector('td img')?.getAttribute('src'),path+'#a%7Cb')
    if(cycle)assert.equal(restored.markdown,source)
    source=restored.markdown
  }
})

test('Markdown import can recover a header with nested code, quote and list prefixes',async()=>{
  for(const prefix of ['','> ','1. ','> - ']){
    const continuation=prefix.replace(/(?:\d+\.|-)/,mark=>' '.repeat(mark.length))
    const raw=prefix+'| \x60a|b\x60 | 名称 |\n'+continuation+'| --- | --- |\n'+continuation+'| $a|b$ | 末列 |'
    const plan=await inspectMarkdown(new File([raw],'demo.md'),[])
    const draft=await importMarkdown(plan,signal,noop)
    const view=render(draft.markdown)
    assert.deepEqual(rowData(view),[['a|b','名称'],['$a|b$','末列']],prefix)
    assert.equal(!!view.querySelector('blockquote'),prefix.includes('>'))
    assert.equal(!!view.querySelector('li'),/[1-]/.test(prefix))
  }
})

test('GFM normalization leaves valid separators, escaped text, ambiguous input and table examples alone',()=>{
  const table='| A | B |\n| --- | --- |\n| $a|b$ | z |'
  for(const example of [
    '~~~md\n'+table+'\n~~~',table.split('\n').map(line=>'    '+line).join('\n'),
    '<pre>\n'+table+'\n</pre>','<table>\n'+table+'\n</table>',
    '| A | B |\n| --- | --- |\n| $a\\|b$ | x\\|y |',
    '| A | B | C |\n| --- | --- | --- |\n| $2|3$ | 尾部 |',
    '| A | B |\n| --- | --- |\n| $a|b$ | x | y |',
    '| A | B |\n| --- | --- |\n| $a | b | c |',
    '无表格 $a|b$ 和 \x60a|b\x60'
  ])assert.equal(distributionMarkdown(example,render(example).innerHTML),example)
})

const apply=(text,edit)=>text.slice(0,edit.from)+edit.insert+text.slice(edit.to)
const at=(kind,text,needle)=>openBlock(kind,text,{from:text.indexOf(needle),to:text.indexOf(needle)})

test('editing an authored table or its formula uses the exact original offsets and preserves surrounding text',()=>{
  const grid='| \x60A|B\x60 | 说明 |\n| --- | --- |\n| $P(A|B)$ | 原文 |'
  const raw='前段\n\n'+grid+'\n\n后段 $a$'
  const table=at('table',raw,'原文')
  assert.equal(raw.slice(table.from,table.to),grid)
  assert.equal(table.editing,true)
  assert.deepEqual(table.grid.cells,[['\x60A|B\x60','说明'],['$P(A|B)$','原文']])
  table.grid.cells[1][1]='修改'
  const changed=apply(raw,blockChange(raw,table).changes)
  assert.deepEqual(rowData(render(changed)),[['A|B','说明'],['$P(A|B)$','修改']])
  for(const text of [raw,changed]){
    const block=at('formula',text,'P(A')
    assert.equal(block.inCell,true)
    assert.equal(block.value,'P(A|B)')
    block.value='P(C|D)+\\|x\\|'
    const next=apply(text,blockChange(text,block).changes)
    assert.equal(next.startsWith('前段\n\n'),true)
    assert.ok(next.endsWith('\n\n后段 $a$'))
    assert.equal(render(next).querySelector('td .article-formula')?.textContent,'$P(C|D)+\\Vert x\\Vert$')
    assert.equal(render(next).querySelector('td + td').textContent,text===raw?'原文':'修改')
    assert.equal(at('formula',next,'P(C').value,'P(C|D)+\\Vert x\\Vert')
    const tail=at('formula',text,'$a$')
    assert.equal(text.slice(tail.from,tail.to),'$a$')
    assert.equal(tail.inCell,false)
  }
})

for(const heading of ['$a|b$','A'])test('resource replacement addresses the exact original range under header '+heading,()=>{
  const src='/_linkgo/files/image/local'
  const snippet='[![早|晚]('+src+')]('+src+')'
  const raw='| '+heading+' | 名称 |\n|---|---|\n| '+snippet+' | 核对完成 |\n\n![下张](https://example.org/next.png)'
  const items=articleResources(raw)
  assert.equal(items.length,2)
  const [pic,next]=items
  assert.equal(raw.slice(pic.from,pic.to),snippet)
  assert.equal(pic.label,'早|晚')
  assert.equal(pic.line,3)
  assert.equal(raw.slice(next.from,next.to),'![下张](https://example.org/next.png)')
  assert.equal(next.line,5)
  const renamed=apply(raw,{...pic,insert:renameResource(pic,'替换')})
  assert.equal(renamed,raw.replace('早|晚','替换'))
  const updated=apply(raw,{...pic,insert:replaceResource(pic,'https://example.org/new.png')})
  assert.equal(updated,raw.replaceAll(src,'https://example.org/new.png'))
  assert.equal(render(updated).querySelector('td + td').textContent,'核对完成')
})

const blankGrid=()=>({cells:[],align:[]})

test('a pasted spreadsheet preserves quoted newlines, embedded tabs, escaped quotes and blank cells in their original columns',()=>{
  const raw='项目\t公式\t校对\r\n"楼层 ""甲""\r\n二楼"\t$P(A|B)$\t"左\t右"\r\n甲\t\t末段\r\n'
  const grid=pasteGrid(blankGrid(),0,0,raw)
  assert.deepEqual(grid.cells,[['项目','公式','校对'],['楼层 "甲"<br>二楼','$P(A|B)$','左\t右'],['甲','','末段']])
  const markdown=gridMarkdown(grid)
  const table=render(markdown)
  assert.equal(table.querySelectorAll('td br').length,1,table.innerHTML)
  assert.equal(table.querySelector('td .article-formula')?.textContent,'$P(A|B)$')
  assert.equal(table.querySelector('tr:last-child td:last-child')?.textContent,'末段')
  assert.deepEqual(at('table',markdown,'二楼').grid,grid)
  assert.equal(render('\x60<br>\x60').querySelector('code')?.textContent,'<br>')
  assert.equal(render('| A |\n| --- |\n| <br onload="x()"> |').querySelector('br'),null)
})

test('a whole Markdown table pasted into the grid keeps alignment, rows and escaped separators',()=>{
  const src='A | B | C\n:--- | :---: | ---:\n\x60a|b\x60 | 甲\\|乙 | 末列\n'
  const grid=pasteGrid(blankGrid(),0,0,src)
  assert.deepEqual(grid,{cells:[['A','B','C'],['\x60a|b\x60','甲|乙','末列']],align:['left','center','right']})
  const existing={cells:[['前','后'],['一','二']],align:['left','right']}
  const pasted=pasteGrid(existing,1,1,src)
  assert.deepEqual(existing,{cells:[['前','后'],['一','二']],align:['left','right']})
  assert.deepEqual(pasted.cells,[['前','后','',''],['一','A','B','C'],['','\x60a|b\x60','甲|乙','末列']])
  assert.deepEqual(pasted.align,['left','right','center','right'])
  assert.throws(()=>pasteGrid(blankGrid(),0,0,'A\tB\n'.repeat(2501)),/5000/)
  assert.deepEqual(pasteGrid(blankGrid(),0,0,'标题\n---\n一条内容').cells,[['标题'],['---'],['一条内容']])
  assert.deepEqual(pasteGrid(blankGrid(),0,0,'第一行\t"左""右"\n尾行\t"半个引号').cells,[['第一行','左"右'],['尾行','"半个引号']])
})

test('51CTO converts only table breaks to readable separators while HTML-capable editors retain line breaks',async()=>{
  const {prepareContent}=await import('../../studio/src/deliveryContent.ts')
  const src='前文<br>文字\n\n| 记录 | 代码 |\n|---|---|\n| 早<br>**晚** | \x60a<br>b\x60 |\n| 甲<BR />乙 | 末列 |\n\n末段'
  const body=renderMarkdown(src,images)
  const article={title:'表格',body,markdown:src,targets:['51cto','csdn']}
  const cto=prepareContent(article,'51cto',body)
  assert.equal(cto.markdown,src.replace('早<br>','早 / ').replace('<BR />',' / '))
  assert.equal(prepareContent(article,'csdn',body).markdown,src)
  assert.equal(article.body,body)
  assert.equal(article.markdown,src)
  const sent=render(cto.markdown)
  assert.equal(sent.querySelectorAll('td br').length,0)
  assert.equal(sent.querySelector('td code').textContent,'a<br>b')
  assert.equal(sent.querySelector('td strong').textContent,'晚')
  assert.equal(sent.querySelector('tr:last-child td:last-child').textContent,'末列')
})

test('a trailing backslash never eats the next table cell and a norm remains a double bar',()=>{
  const grid={align:['',''],cells:[['样本','备注'],['C:\\|D','保留'],['$\\|x\\|$','范数'],['$P(A|B)$','概率']]}
  const text=gridMarkdown(grid)
  assert.deepEqual(rowData(render(text)),[['样本','备注'],['C:\\|D','保留'],['$\\Vert x\\Vert$','范数'],['$P(A|B)$','概率']])
  assert.equal(gridMarkdown(at('table',text,'保留').grid),text)
  assert.deepEqual(at('table','|路径|值|\n|---|---|\n|C:\\\\|尾列|','尾列').grid.cells[1],['C:\\\\','尾列'])
})

test('editing tables in quotes and lists keeps every row in the same container, without touching the next item',()=>{
  const sample='| \x60A|B\x60 | 说明 |\n| :--- | ---: |\n| $P(A|B)$ | 旧值 |'
  for(const [prefix,indent,selector] of [
    ['> ','> ','blockquote > table'],['> 6. ','>    ','blockquote ol li table'],
    ['8. > ','   > ','ol li blockquote table'],['- > 3. ','  >    ','ul li blockquote ol li table'],
    ['- 前一段\n\n  ','  ','ul li table'],['- ','  ','ul li table'],['>>','>>','blockquote blockquote table']
  ]){
    const text='上文\n\n'+prefix+sample.replaceAll('\n','\n'+indent)+'\n\n下文 $x$'
    const table=at('table',text,'旧值')
    assert.equal(table.editing,true)
    assert.deepEqual(table.grid,{align:['left','right'],cells:[['\x60A|B\x60','说明'],['$P(A|B)$','旧值']]})
    table.grid.cells[1][1]='新值'
    table.grid.cells.push(['末行','15'])
    const next=apply(text,blockChange(text,table).changes)
    assert.ok(next.startsWith('上文\n\n'+prefix))
    assert.ok(next.endsWith('\n\n下文 $x$'))
    assert.equal(render(next).querySelectorAll(selector).length,1,next)
    assert.deepEqual(rowData(render(next)),[['A|B','说明'],['$P(A|B)$','新值'],['末行','15']])
    assert.deepEqual(at('table',next,'末行').grid,table.grid)
    assert.equal(at('formula',next,'P(A').value,'P(A|B)')
  }
  const text='7. | 项目 | 数量 |\n   | --- | --- |\n   | 中文 | 23 |\n8. 下项'
  const table=at('table',text,'23')
  table.grid.cells[1][1]='25'
  const result=apply(text,blockChange(text,table).changes)
  assert.equal(result,text.replace('23','25'))
  assert.equal(render(result).querySelector('ol[start="7"] > li:nth-child(2)')?.textContent.trim(),'下项')
})

test('editing fenced snippets in Markdown containers separates code indent and quote characters from list markers',()=>{
  const body='def run():\n    print(42)\n\n> 文本\n  末行'
  const value=body+'\n~~~\n  结束'
  for(const [prefix,indent,selector] of [
    ['> ','> ','blockquote pre code'],['> 1. ','>    ','blockquote ol li pre code'],
    ['1. > ','   > ','ol li blockquote pre code'],['- > 3. ','  >    ','ul li blockquote ol li pre code'],
    ['- 前一段\n\n  ','  ','ul li pre code'],['  ','  ','pre code'],['>  ','>  ','blockquote pre code']
  ]){
    const raw='前文\n\n'+prefix+('~~~py\n'+body+'\n~~~').replaceAll('\n','\n'+indent)+'\n\n后文'
    const block=at('code',raw,'print')
    assert.equal(block.value,body,raw)
    assert.equal(block.language,'py')
    const next=apply(raw,blockChange(raw,{...block,value}).changes)
    assert.ok(next.startsWith('前文\n\n'+prefix+'~~~~py\n'),next)
    assert.ok(next.endsWith('\n\n后文'))
    assert.equal(render(next).querySelector(selector)?.textContent.trimEnd(),value,next)
    assert.equal(at('code',next,'print').value,value,next)
  }
  const compact='>~~~js\n>test()\n>\n>   hello\n>~~~'
  const snippet=at('code',compact,'test()')
  assert.equal(snippet.value,'test()\n\n  hello')
  const next=apply(compact,blockChange(compact,{...snippet,value:'    one\n    two'}).changes)
  assert.equal(render(next).querySelector('blockquote pre code')?.textContent.trimEnd(),'    one\n    two')
  assert.throws(()=>at('code','> ~~~python\n> print(1)','print'),/结束标记/)
})

test('new tables and fenced snippets can start on a blank quote or list line without escaping the container',()=>{
  for(const [marker,selector] of [['> ','blockquote'],['1. ','ol li'],['> - ','blockquote ul li'],['- > ','ul li blockquote']]){
    const raw='首段\n\n'+marker+'\n\n尾段'
    const from=raw.indexOf(marker)+marker.length
    for(const kind of ['table','code']){
      const block=openBlock(kind,raw,{from,to:from})
      if(kind==='table')block.grid={cells:[['示例','值'],['窗口','42']],align:['','right']}
      else block.value='if b:\n    run()'
      const text=apply(raw,blockChange(raw,block).changes)
      const root=render(text)
      assert.ok(root.querySelector(selector+(kind==='table'?' table':' pre code')),text)
      assert.equal(root.firstElementChild?.textContent,'首段')
      assert.equal(root.lastElementChild?.textContent,'尾段')
      assert.equal(at(kind,text,kind==='table'?'42':'run').editing,true)
    }
  }
})

test('quote markers are not columns and Windows line endings are stable on block edits',()=>{
  for(const kind of ['code','table']){
    const source=kind==='table'?'> 甲 | 乙\n>--- | ---\n> 01 | 原值':'> ~~~py\n> if x:\n>     原值\n> ~~~'
    const raw=('前文\n\n'+source+'\n\n后文').replaceAll('\n','\r\n')
    const block=at(kind,raw,'原值')
    if(kind==='table')block.grid.cells[1][1]='改值'
    else block.value=block.value.replace('原值','改值')
    const change=blockChange(raw,block)
    const next=apply(raw,change.changes)
    assert.equal(next.replaceAll('\r\n','').includes('\n'),false)
    assert.equal(next.replaceAll('\r\n','').includes('\r'),false)
    assert.ok(next.endsWith('\r\n\r\n后文'))
    assert.equal(next.slice(change.selection.anchor),'\r\n\r\n后文')
    const root=render(next)
    if(kind==='table')assert.deepEqual(rowData(root),[['甲','乙'],['01','改值']])
    else assert.equal(root.querySelector('blockquote code')?.textContent.trimEnd(),'if x:\n    改值')
  }
})

const referenceTable=[
  '| [表|头][说明] | 核对 |','|:---|---:|',
  '| ![样|本][主图] | 末列一 |',
  '| [![复|用][主图]][说明] | 末列二 |',
  '| ![早|晚][] | 末列三 |',
  '| ![早|晚] | 末列四 |',
  '| ![注释][早|晚] | 末列五 |',
  '| [早|晚] | 末列六 |','',
  '[说明]: https://example.org/docs',
  '[主图]: 图一.png',
  '[早|晚]: 图二.png "图注"'
].join('\n')

test('GFM preserves reference links, repeated image labels, nested pictures and adjacent cells with literal pipes',()=>{
  const article=render(referenceTable)
  assert.deepEqual(rowData(article).map(row=>row.at(-1)),['核对','末列一','末列二','末列三','末列四','末列五','末列六'])
  assert.equal(article.querySelector('th a')?.textContent,'表|头')
  assert.deepEqual(Array.from(article.querySelectorAll('img'),img=>img.alt),['样|本','复|用','早|晚','早|晚','注释'])
  assert.equal(article.querySelector('td a img')?.parentElement.getAttribute('href'),'https://example.org/docs')
  assert.deepEqual(articleResources(referenceTable).map(item=>item.url),['图一.png','图一.png','图二.png','图二.png','图二.png'])
  for(const image of articleResources(referenceTable))assert.equal(referenceTable.slice(image.from,image.to),image.markup)
  const html=article.innerHTML.replaceAll('%E5%9B%BE%E4%B8%80.png','first.png').replaceAll('%E5%9B%BE%E4%BA%8C.png','last.png')
  const shipped=distributionMarkdown(referenceTable,html)
  assert.match(shipped,/\[表\\\|头\]\[说明\]/)
  assert.ok(shipped.includes('末列六'))
  assert.equal(render(shipped).querySelectorAll('img').length,5)
})

test('image references inside GFM with pipe labels survive Markdown import, export, restore and a second export',async()=>{
  const path='/_linkgo/files/image/'
  const one=new File(['one'],'图一.png',{type:'image/png'})
  const two=new File(['two'],'图二.png',{type:'image/png'})
  const doc=new File([referenceTable],'图表.md')
  let plan=await inspectMarkdown(doc,[doc,one,two])
  const restored=[]
  for(let i=0;i<2;i++){
    assert.equal(plan.files.length,2)
    const draft=await importMarkdown(plan,signal,noop,async file=>path+await file.text())
    const view=render(draft.markdown)
    restored.push(draft.markdown)
    assert.deepEqual(Array.from(view.querySelectorAll('img'),img=>img.getAttribute('src')),
      ['one','one','two','two','two'].map(key=>path+key))
    assert.equal(view.querySelector('tr:last-child td a')?.getAttribute('href'),path+'two')
    assert.equal(view.querySelector('tr:last-child td:last-child')?.textContent,'末列六')
    const zip=await exportMarkdown({title:'图表',source:draft.markdown,images},signal,noop,
      async url=>url===path+'one'?one:two)
    plan=await inspectArchive(new File([zip.blob],zip.filename),signal)
  }
  assert.equal(restored[0],restored[1])
})

test('literal brackets, missing and fenced definitions do not change ambiguous table separators',async()=>{
  const {protectTableCells}=await import('../../studio/src/markdown.ts')
  const table='| 说明 | 核对 |\n| --- | --- |\n| [A|B] | C |'
  for(const suffix of ['','\n\n~~~\n[A|B]: /link\n~~~','\n\n[无关]: /link']){
    assert.equal(protectTableCells(table+suffix),table+suffix)
  }
  const yes=table+'\n\n[a|b]: https://example.org'
  assert.equal(protectTableCells(yes),yes.replace('[A|B]','[A\\|B]'))
  assert.equal(protectTableCells(protectTableCells(yes)),protectTableCells(yes))
})

test('delivery removes only local picture wrappers with escaped table labels, retaining the final column',async()=>{
  const {prepareContent}=await import('../../studio/src/deliveryContent.ts')
  const path='/_linkgo/files/image/sunset'
  for(const raw of ['| [![图示][早|晚]][早|晚] | 末列 |','| [![图示][早\\|晚]][早\\|晚] | 末列 |']){
    const source='| 图示 | 说明 |\n|---|---|\n'+raw+'\n\n[早|晚]: '+path
    const article={title:'演示',markdown:source,body:renderMarkdown(source,images),targets:[]}
    for(const target of ['csdn','51cto','cnblogs','modelscope','aistudio']){
      const result=prepareContent(article,target,article.body)
      assert.equal(result.markers.size,1,target)
      assert.doesNotMatch(result.markdown,/_linkgo\/|早\\?\|晚/)
      if(result.markdown){
        const view=render(result.markdown)
        assert.equal(view.querySelector('td img')?.alt,'图示')
        assert.equal(view.querySelector('td + td')?.textContent,'末列')
      }
    }
  }
})

test('web table paste keeps the selected grid, aligned columns, linked captions, code pipes and readable formula sources',async()=>{
  const {clipboardTable}=await import('../../studio/src/gridClipboard.ts')
  const data='Version:1.0\r\nSourceURL:https://papers.test/articles/one\r\n'+
    '<p>剪贴板外围</p><!--StartFragment--><table><thead><tr><th>区间</th><th style="text-align:center">参考</th><th>数值</th><th>备注</th></tr></thead>'+
    '<tbody><tr hidden><td colspan="4">旧结果</td></tr>'+
    '<tr><td>0035</td><td><a href="../notes?a=1&amp;b=2">前|后</a><br>新行</td><td align="right"><span data-tex="P(A|B)">旧渲染</span></td>'+
    '<td><code>red|blue</code></td></tr>'+
    '<tr><td><div class="notion-table-cell"><div class="notion-table-cell-text"><em>04</em></div></div></td>'+
    '<td><p>第一段</p><p>第二段</p></td><td><strong>500</strong></td><td style="white-space:pre-wrap">六\n七</td></tr></tbody></table>'+
    '<!--EndFragment--><p>复制范围外</p>'
  const grid=clipboardTable(data)
  assert.deepEqual(grid.align,['','center','right',''])
  const md=gridMarkdown(grid)
  const body=render(md)
  assert.equal(body.querySelectorAll('tr').length,3)
  assert.equal(body.querySelectorAll('td').length,8)
  assert.equal(body.querySelector('a').getAttribute('href'),'https://papers.test/notes?a=1&b=2')
  assert.equal(body.querySelector('a').textContent,'前|后')
  assert.equal(body.querySelector('td[align="center"] a').textContent,'前|后')
  assert.equal(body.querySelector('td[align="right"] .article-formula').textContent,'$P(A|B)$')
  assert.equal(body.querySelector('code').textContent,'red|blue')
  assert.equal(body.querySelector('em').textContent,'04')
  assert.equal(body.querySelector('strong').textContent,'500')
  assert.equal(body.querySelectorAll('br').length,3)
  assert.equal(body.querySelector('td').textContent,'0035')
  assert.doesNotMatch(md,/旧结果|旧渲染|复制范围外|剪贴板外围|notion-table/)
  assert.deepEqual(openBlock('table',md,{from:8,to:8}).grid,grid)
})

test('a browser row selection and accessible grid expand at the active cell with no accidental column shift',async()=>{
  const {clipboardTable}=await import('../../studio/src/gridClipboard.ts')
  for(const html of [
    '<tr><td>甲</td><td>乙</td></tr><tr><td>丙</td><td>丁</td></tr>',
    '<div role=grid><div role=row><span role=columnheader>甲</span><span role=columnheader>乙</span></div>'+
      '<div role=row><span role=gridcell>丙</span><span role=gridcell>丁</span></div></div>',
    '<table><tr><td>甲</td><td>乙</td></tr><tr><td><a href="javascript:alert(1)">丙</a></td><td>丁<script>危险</script></td></tr></table>'
  ]){
    const initial={cells:[['列名','保留'],['行名','替换']],align:['right','left']}
    const after=pasteGrid(initial,1,1,clipboardTable(html))
    assert.deepEqual(after.cells,[['列名','保留',''],['行名','甲','乙'],['','丙','丁']])
    assert.deepEqual(after.align,['right','left',''])
    assert.equal(initial.cells[1][1],'替换')
  }
  assert.equal(clipboardTable('<p>普通文字</p>'),undefined)
})

test('web grid paste keeps equations once and declines lossy partial tables without requesting any media',async t=>{
  const {clipboardTable}=await import('../../studio/src/gridClipboard.ts')
  t.mock.method(globalThis,'fetch',()=>assert.fail('grid conversion must not fetch remote bytes'))
  const one='<tr><td><img src="https://image.test/math" data-tex="x^2"></td>'+
    '<td><script type="math/tex">y_3</script></td><td><math><msup><mi>x</mi><mn>2</mn></msup></math></td></tr>'
  const math=render(gridMarkdown(clipboardTable(one)))
  assert.equal(math.querySelectorAll('.article-formula').length,3)
  assert.equal(math.querySelectorAll('img').length,0)
  assert.match(math.textContent,/y_3/)
  for(const table of [
    '<tr><td colspan="2">合并</td></tr>','<tr><td><img alt="原图" src="https://image.test/p.png"></td></tr>',
    '<tr><td rowspan=0>跨行</td><td>首行</td></tr><tr><td>次行</td></tr>', '<table><tr><td>一个</td></tr></table><p>正文</p>',
    '<table><tr><td>甲</td></tr></table><table><tr><td>乙</td></tr></table>',
    '<tr><td>甲</td><td>乙</td></tr><tr><td>丙</td></tr>'
  ])assert.throws(()=>clipboardTable(table),/正文/,table)
})

test('spreadsheet formatting on cells and inner runs keeps literal markup separate from real emphasis',async()=>{
  const {clipboardTable}=await import('../../studio/src/gridClipboard.ts')
  const rows=clipboardTable('<tr><td style="font-weight:bold">路线</td><td>编号</td><td>计算</td></tr>'+
    '<tr><td><span style="font-style:italic">甲|乙</span></td><td><span style="color:red">0009</span></td>'+
    '<td><span>**文字**</span></td></tr>')
  const result=render(gridMarkdown(rows))
  assert.equal(result.querySelector('th strong')?.textContent,'路线')
  assert.equal(result.querySelector('td em')?.textContent,'甲|乙')
  assert.deepEqual(rowData(result)[1],['甲|乙','0009','**文字**'])
  assert.equal(result.querySelectorAll('strong').length,1)
})

test('table paste preserves TeX attached to cells and spreadsheet results without consuming the cell itself',async()=>{
  const {clipboardTable}=await import('../../studio/src/gridClipboard.ts')
  const {pastedMarkdown}=await import('../../studio/src/markdown.ts')
  const normal='<table><tr><th>指标</th><th>样本</th></tr>'+
    '<tr><td data-tex="P(A|B)"><img src="file:///preview.png"></td><td data-formula="=B3/A9">86</td></tr>'+
    '<tr><td data-latex="x_1">预览</td><td data-formula="SUM(B2:B3)">137</td></tr></table>'
  const grid=clipboardTable(normal)
  assert.deepEqual(grid.cells,[['指标','样本'],['$P(A|B)$','86'],['$x_1$','137']])
  for(const markdown of [gridMarkdown(grid),pastedMarkdown(normal)]){
    const doc=render(markdown)
    assert.equal(doc.querySelectorAll('tr').length,3)
    assert.equal(doc.querySelectorAll('td').length,4)
    const {formulaBody}=await import('../../studio/src/formulaBody.ts')
    for(const target of [undefined,'wechat']){
      const result=document.createElement('div')
      result.innerHTML=formulaBody(doc.innerHTML,target)
      assert.deepEqual(Array.from(result.querySelectorAll('td img.math-inline'),img=>img.alt),['P(A|B)','x_1'])
      assert.equal(result.querySelector('td:last-child')?.textContent,'86')
    }
    assert.doesNotMatch(markdown,/预览|file:|B3|SUM/)
  }
  assert.deepEqual(clipboardTable('<tr><td><img display="block" data-tex="x^2" src="about:blank"></td></tr>').cells,[['$$x^2$$']])
})

test('clipboard trims Markdown selection margins without collapsing blank spreadsheet cells or rows',()=>{
  const base='| 时段 | 比例 |\n| :--- | ---: |\n| 上午 | $P(A|B)$ |'
  const expected={cells:[['时段','比例'],['上午','$P(A|B)$']],align:['left','right']}
  for(const source of [base,'\n\n'+base+'\n \n','\ufeff\r\n'+base.replaceAll('\n','\r\n')+'\r\n\r\n']){
    assert.deepEqual(pasteGrid(blankGrid(),0,0,source),expected)
  }
  const rows=pasteGrid(blankGrid(),0,0,'\ufeff\t标题\t\r\n\t\t\r\n\t末行\t\r\n')
  assert.deepEqual(rows.cells,[['','标题',''],['','',''],['','末行','']])
  assert.deepEqual(pasteGrid(blankGrid(),0,0,'\n甲\n\n').cells,[[''],['甲'],['']])
  assert.throws(()=>pasteGrid(blankGrid(),0,0,'| A |\n| --- |\n'+'| 甲 |\n'.repeat(5000)),/5000/)
})
