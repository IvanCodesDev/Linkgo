import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {JSDOM} from 'jsdom'
import {hooks,studio} from './studioHooks.mjs'
import {articlePicturePlan} from '../../extension/imageData.js'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser','HTMLImageElement','HTMLAnchorElement'])globalThis[key]=dom.window[key]
const {zipSync,strToU8}=studio('fflate')
const {openArticleZip}=await import('../../studio/src/markdownArchive.ts')
const {inspectMarkdown,importMarkdown,supplyImportPictures}=await import('../../studio/src/markdownImport.ts')
const {openMarkdown}=await import('../../studio/src/markdown.ts')
const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
const signal=new AbortController().signal
function file(path,data){
  const f=new File([data],path.split('/').at(-1))
  Object.defineProperty(f,'webkitRelativePath',{value:path})
  return f
}
const root='/_linkgo/files/image/'
test('the workbench can distribute tutorials about asset markers without changing their examples',async()=>{
  const {renderDraftBody}=await import('../../studio/src/markdown.ts')
  const {prepareContent}=await import('../../studio/src/deliveryContent.ts')
  const key='linkgoasset'+'f'.repeat(32)
  const example='![图文]('+key+')'
  const tag='<img src="'+key+'">'
  const sample='![photo](https://example.org/example.png)'
  for(const prefix of ['~~~md\n'+example+'\n~~~','    '+example,'\\'+example,
    '> ~~~html\n> '+tag+'\n> ~~~','\x60'+example+'\x60','\x60\x60跨行\n'+tag+'\x60\x60']){
    const markdown=prefix+'\n\n'+sample
    const article={id:'demo',title:'示例',markdown,body:'',targets:['csdn']}
    const prepared=prepareContent(article,'csdn',renderDraftBody(article))
    const images=Array.from(prepared.markers.values(),marker=>({marker}))
    assert.equal(images.length,1,prefix)
    const render=articlePicturePlan('CSDN',{html:prepared.fragment.innerHTML,markdown:prepared.markdown,images})
    assert.deepEqual(render.order,[images[0].marker])
    const result=render(new Map([[images[0].marker,'https://example.org/uploaded.png']]))
    assert.equal(result.markdown,markdown.replace('example.png','uploaded.png'))
    assert.equal(article.markdown,markdown)
  }
})
async function restore(plan){
  const files=[]
  const draft=await importMarkdown(plan,signal,()=>{},async image=>{
    files.push(image)
    return root+files.length
  })
  const content=document.createElement('template')
  content.innerHTML=draft.body
  const src=Array.from(content.content.querySelectorAll('img'),img=>img.getAttribute('src'))
  const alt=Array.from(content.content.querySelectorAll('img'),img=>img.alt)
  return {draft,files,src,alt,body:content.content}
}

test('ZIP import, Markdown export and reimport preserve HTML image wrappers, caption, code and links in the same order',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('inspecting local files cannot load external content'))
  const code='```html\n<img src="not-an-image.png">\n![example](图 1.png)\n```'
  const example='`<img src="ignore.png">`'
  const content=[
    '# 文件与配图',
    '先看 <img src="files/图 1.png" alt="插图 A" onerror="bad()"> 再看 '+example+'。',
    '<figure><a href="files/图 1.png"><img src="files/图 1.png" alt="原图"></a><figcaption>图注 <strong>甲</strong></figcaption></figure>',
    '<p align="center"><img alt="图[二] (a|b)" width="245" src="./files/chart (2).png"></p>',
    code,
    '![三](files/图 1.png "本地说明")',
    '<picture><source srcset="files/chart%20(2).png 2x"><img src="https://unavailable.example.org/thumbnail"></picture>',
    '收尾'
  ].join('\n\n')
  const zip=new File([zipSync({
    'test/book.md':strToU8(content),'test/files/图 1.png':strToU8('A'),
    'test/files/chart (2).png':strToU8('B'),'other/图 1.png':strToU8('C')
  })],'稿件.zip')
  const {plan}=await openArticleZip(zip,signal)
  assert.deepEqual(plan.missing,[])
  assert.equal(plan.title,'文件与配图')
  const {body,draft,files,src,alt}=await restore(plan)
  assert.deepEqual(await Promise.all(files.map(f=>f.text())),['A','B'])
  assert.deepEqual(src,[1,1,2,1,2].map(n=>root+n))
  assert.deepEqual(alt,['插图 A','原图','图[二] (a|b)','三',''])
  assert.equal(body.querySelector('a')?.getAttribute('href'),root+'1')
  assert.equal(body.querySelector('strong')?.textContent,'甲')
  assert.ok(draft.markdown.includes(code)&&draft.markdown.includes(example))
  assert.doesNotMatch(draft.markdown,/bad\(\)|unavailable|linkgoasset|<figure>/)
  assert.match(body.textContent,/收尾/)
  const exported=await exportMarkdown({...openMarkdown(draft),title:draft.title},signal,()=>{},async url=>files[Number(url.split('/').at(-1))-1])
  const second=await openArticleZip(new File([exported.blob],exported.filename),signal)
  const round=await restore(second.plan)
  assert.deepEqual(round.src,src)
  assert.deepEqual(round.alt,alt)
  assert.equal(round.body.querySelector('a')?.getAttribute('href'),root+'1')
})

test('folder paths with spaces resolve exactly, including nested image links, escaped parentheses, and Windows paths',async()=>{
  const image=file('book/图/样本 (1).jpg','right')
  const sibling=file('book/wrong/样本 (1).jpg','wrong')
  const doc=file('book/chapter/book.md','[![预览](../图/样本 (1).jpg)](../图/样本 (1).jpg)\n\n![截图](..\\图\\样本 \\(1\\).jpg)\n\n![尾](../图/样本%20(1).jpg)')
  const plan=await inspectMarkdown(doc,[doc,sibling,image])
  assert.equal(plan.files[0],image)
  const {src,body}=await restore(plan)
  assert.deepEqual(src,[root+'1',root+'1',root+'1'])
  assert.equal(body.querySelector('a').getAttribute('href'),root+'1')
  await assert.rejects(inspectMarkdown(doc,[doc,sibling]),/空格/)
})

test('a missing HTML source is repairable, relative escapes and invalid addresses remain rejected',async()=>{
  const text='<img src="images/新 图.png" alt="样例">\n紧跟的 **正文**\n\n![图](images/新%20图.png)'
  const doc=file('book/文章.md',text)
  const plan=await inspectMarkdown(doc,[doc])
  const image=file('新 图.png','repair')
  assert.deepEqual(plan.missing,['book/images/新 图.png'])
  const repaired=supplyImportPictures(plan,new Map([[plan.missing[0],image]]))
  const {body,src}=await restore(repaired)
  assert.deepEqual(src,[root+'1',root+'1'])
  assert.equal(body.querySelector('strong')?.textContent,'正文')
  for(const url of ['../outside.png','%2e%2e/outside.png','/etc/1.png','//evil.test/1.png','file:///C:/any.png','javascript:alert(1)','https://u:p@evil.test/1.png']){
    const doc=file('book/文章.md','<img src="'+url+'">')
    await assert.rejects(inspectMarkdown(doc,[doc]),/相对图片路径|账号/)
  }
})

test('links, captions, escaped HTML and raw table images are not double converted',async()=>{
  const source=['<img src="https://cdn.example.org/photo?a=7&amp;b=8" alt="A &amp; B">','&lt;img src="literal.png"&gt;','<table><tr><td><img alt="表图" src="img/B.png"></td></tr></table>','<img src="img/B.png" alt="结束">'].join('\n\n')
  const plan=await inspectMarkdown(file('a.md',source),[file('img/B.png','image')])
  const {src,alt,body}=await restore(plan)
  assert.deepEqual(src,['https://cdn.example.org/photo?a=7&b=8',root+'1',root+'1'])
  assert.deepEqual(alt,['A & B','表图','结束'])
  assert.match(body.textContent,/literal.png/)
  assert.equal(body.querySelectorAll('td img').length,1)
})

test('Windows and ZIP imports resolve unique full paths, never a similarly named photo in a sibling directory',async()=>{
  const source=[
    '![题图](./images/page%201.png#crop)',
    '[原图](./IMAGES/Page%201.PNG#zoom)',
    '![另一张](images/图 2.png)',
    '![旧文件](images/图%20片.png)',
    '![百分号](images/结果%图%201.png)',
    '![井号](images/样本#3.png)',
    '[原始素材](images/样本#3.png)',
    '![远程](https://example.org/path#3.png)',
    '![片段](images/page%201.png#chart.png)'
  ].join('\n\n')
  const zip=new File([zipSync(Object.fromEntries(Object.entries({
    '书/页.md':source,'书/Images/Page 1.PNG':'same','书/Images/图 2.PNG':'second',
    '书/Images/图%20片.PNG':'third','书/Images/结果%图 1.png':'fourth','书/Images/样本#3.png':'fifth',
    '另一本/images/page 1.png':'wrong','另一本/图 2.png':'wrong'
  }).map(([key,val])=>[key,strToU8(val)])))],'备份.zip')
  const {plan}=await openArticleZip(zip,signal)
  assert.deepEqual(plan.missing,[])
  const {src,files,body}=await restore(plan)
  assert.deepEqual(await Promise.all(files.map(f=>f.text())),['same','second','third','fourth','fifth'])
  assert.deepEqual(src,[root+'1#crop',root+'2',root+'3',root+'4',root+'5','https://example.org/path#3.png',root+'1#chart.png'])
  assert.deepEqual(Array.from(body.querySelectorAll('a'),a=>a.getAttribute('href')),[root+'1#zoom',root+'5'])
})

test('exact spelling wins and ambiguous case or encoded aliases remain missing until an explicit selection',async()=>{
  const image=file('a/Img/图 1.JPG','right')
  const other=file('a/Img/图 1.jpg','different')
  const literal=file('a/Img/图%201.JPG','literal')
  const duplicate=file('a/nested/img/photo.jpg','wrong')
  const note=file('a/n.md','![one](Img/图%201.JPG) ![two](Img/图%25201.JPG) ![three](IMG/图%201.JpG) ![four](img/photo.jpg)')
  const plan=await inspectMarkdown(note,[image,other,literal,duplicate])
  assert.deepEqual(plan.files,[image,literal])
  assert.deepEqual(plan.missing,['a/IMG/图 1.JpG','a/img/photo.jpg'])
  const chose=supplyImportPictures(plan,new Map([[plan.missing[0],other],[plan.missing[1],image]]))
  const {src}=await restore(chose)
  assert.deepEqual(src,[root+'1',root+'2',root+'3',root+'1'])
})

test('a case mismatch cannot import another private vault or decode traversal through a malformed percent',async()=>{
  const {inspectFolderMarkdown}=await import('../../studio/src/obsidianImport.ts')
  const note=file('root/normal.md','![image](private/A.png)')
  const secret=file('root/Private/a.PNG','priv')
  const marker=file('root/Private/.obsidian/app.json','{}')
  await assert.rejects(inspectFolderMarkdown(note,[note,secret,marker],new Map(),signal),/笔记库/)
  await assert.rejects(inspectMarkdown(file('book/n.md','![img](%2E%2E/abc%raw.png)'),[]),/相对图片路径/)
})

test('supplementing a nested ZIP manuscript can use a sibling image directory, never unrelated paths or ambiguous roots',async()=>{
  const {matchImportPictures}=await import('../../studio/src/markdownImport.ts')
  const note=file('bundle/posts/one.md','![1](../media/photo.png) [原图](../media/photo.png)\n![2](figures/cat.jpg)')
  const plan=await inspectMarkdown(note,[note])
  const images=[file('Media/PHOTO.PNG','photo'),file('other/photo.png','wrong'),file('Figures/Cat.jpg','cat')]
  const repaired=matchImportPictures(plan,note,images)
  assert.deepEqual(repaired.missing,[])
  const {files,body}=await restore(repaired)
  assert.deepEqual(await Promise.all(files.map(item=>item.text())),['photo','cat'])
  assert.equal(body.querySelector('a')?.getAttribute('href'),root+'1')
  assert.throws(()=>matchImportPictures(plan,note,[file('photo.png','only name'),file('copy/media/photo.png','wrong')]),/没有匹配/)
  assert.deepEqual(plan.missing,['bundle/media/photo.png','bundle/posts/figures/cat.jpg'])
  const ambiguous=file('bundle/posts/two.md','![one](../media/photo.png) ![two](media/photo.png)')
  const both=await inspectMarkdown(ambiguous,[ambiguous])
  assert.throws(()=>matchImportPictures(both,ambiguous,[file('media/photo.png','same path')]),/同名/)
  assert.throws(()=>matchImportPictures(plan,note,[file('Media/photo.png','one'),file('media/PHOTO.png','two')]),/同名/)
  assert.throws(()=>matchImportPictures(plan,note,[file('Media/.obsidian/config','{}'),file('Media/photo.png','secret')]),/没有匹配/)
  assert.equal(matchImportPictures(both,ambiguous,[file('bundle/media/photo.png','one')]).missing.length,1)
})

test('a zipped HTML document resolves its own nested pictures, title, summary and captions',async()=>{
  const html='<html><head><title>案例页</title><meta name="description" content="简介"></head>'+
    '<body><article><h2>观察</h2><figure><img alt="第一幅" src="../图/观察%201.png"><figcaption>一号图</figcaption></figure>'+
    '<p><code>case.zip</code></p><img alt="末图" src="图/尾.jpg"></article></body></html>'
  const data=zipSync({'目录/笔记/正文.htm':strToU8(html),'目录/图/观察 1.png':strToU8('first'),
    '目录/笔记/图/尾.jpg':strToU8('last'),'__MACOSX/隐藏.htm':strToU8('hidden')})
  const {selected,plan}=await openArticleZip(new File([data],'从网页导出.zip'),signal)
  assert.equal(selected.name,'正文.htm')
  assert.deepEqual(plan.missing,[])
  const {draft,files,alt,body}=await restore(plan)
  assert.equal(draft.title,'案例页')
  assert.equal(draft.excerpt,'简介')
  assert.deepEqual(alt,['第一幅','末图'])
  assert.deepEqual(await Promise.all(files.map(file=>file.text())),['first','last'])
  assert.equal(body.querySelector('h2').textContent,'观察')
  assert.match(body.textContent,/一号图/)
  assert.equal(body.querySelector('code').textContent,'case.zip')
})
test('Word inside a folder ZIP resolves media from its own package and keeps its equation',async()=>{
  const document='<w:document xmlns:w="doc" xmlns:a="draw" xmlns:r="rel" xmlns:m="math"><w:body>'+
    '<w:p><w:r><w:t>公式</w:t></w:r><m:oMath><m:r><m:t>α</m:t></m:r></m:oMath></w:p>'+
    '<w:p><w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r></w:p></w:body></w:document>'
  const word=zipSync({'word/document.xml':strToU8(document),
    'word/_rels/document.xml.rels':strToU8('<Relationships><Relationship Id="rId1" Target="media/原图.png"/></Relationships>'),
    'word/media/原图.png':strToU8('embedded')})
  const data=zipSync({'稿件/内部.DOCX':word,'稿件/原图.png':strToU8('other')})
  const {selected,plan}=await openArticleZip(new File([data],'文档.zip'),signal)
  assert.equal(selected.name,'内部.DOCX')
  const {body,files}=await restore(plan)
  assert.equal(body.querySelector('.article-formula').textContent,'$\\alpha{}$')
  assert.deepEqual(await Promise.all(files.map(file=>file.text())),['embedded'])
})
test('mixed ZIPs wait for a choice, skip lock files and never treat exported attachments as articles',async()=>{
  const {articleCandidates,isArticleDocument}=await import('../../studio/src/markdownImport.ts')
  const entries={'资料/a.md':strToU8('选项一'),'资料/稿件.docx':strToU8('not read until chosen'),
    '资料/~$稿件.docx':strToU8('lock'),'网页/index.html':strToU8('<p>示例</p>'),'.obsidian/other.md':strToU8('private')}
  const open=entries=>openArticleZip(new File([zipSync(entries)],'资料.zip'),signal)
  const {files,plan,selected}=await open(entries)
  assert.equal(selected,undefined)
  assert.equal(plan,undefined)
  assert.deepEqual(articleCandidates(files).filter(isArticleDocument).map(f=>f.name).sort(),['a.md','index.html','稿件.docx'])
  const one=await open({'原稿.md':strToU8('正文\n\n[附件.docx](assets/file-1.docx)'),'assets/file-1.docx':entries['资料/稿件.docx']})
  assert.equal(one.selected.name,'原稿.md')
  assert.equal(one.plan.archive.attachments[0].name,'附件.docx')
})

test('UTF-16 notes keep surrogate pairs and paths, invalid BOM input remains an error',async()=>{
  const encode=(text,be)=>{
    const bytes=Buffer.from('\ufeff'+text,'utf16le')
    return be?bytes.swap16():bytes
  }
  for(const be of [false,true]){
    const md=encode('# 音频🎧\r\n\r\n ![示意图](图.png)\r\n\r\n后文',be)
    const data=zipSync({'笔记.md':md,'图.png':strToU8('A')})
    const {plan}=await openArticleZip(new File([data],'正文.zip'),signal)
    assert.deepEqual(plan.missing,[])
    const {draft,alt,body}=await restore(plan)
    assert.equal(draft.title,'音频🎧')
    assert.deepEqual(alt,['示意图'])
    assert.equal(body.lastElementChild.textContent,'后文')
  }
  for(const bytes of [[255,254,252],[254,255,0xd8,0],[0xef,0xbb,0xbf,0xd6,0xd0]]){
    await assert.rejects(inspectMarkdown(new File([Uint8Array.from(bytes)],'a.md'),[]),/UTF-8/)
  }
})
test('GBK web archives with an explicit character set keep Chinese titles, picture paths and descriptions',async()=>{
  const chinese=Uint8Array.of(0xd6,0xd0,0xce,0xc4)
  for(const meta of ['<meta charset="GBK">','<meta http-equiv="Content-Type" content="text/html; charset=gb2312">']){
    const html=await new Blob([meta,'<title>',chinese,'</title><p>',chinese,'<img alt="ok" src="',chinese,'.jpg"></p>']).arrayBuffer()
    const data=zipSync({'index.html':new Uint8Array(html),'中文.jpg':strToU8('photo')})
    const {plan}=await openArticleZip(new File([data],'网页.zip'),signal)
    const {draft,alt,body}=await restore(plan)
    assert.equal(draft.title,'中文')
    assert.deepEqual(alt,['ok'])
    assert.equal(body.textContent.trim(),'中文')
  }
})

test('local image links in table cells, rich headings and details follow referenced pictures through a ZIP round trip',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('must not follow image links'))
  const content=[
    '# 图册',
    '<h2>案例 <a href="img/甲&amp;乙.png#detail">原图</a></h2>',
    '<table><tr><td><a class="preview" href="img/甲&amp;乙.png"><img alt="甲" src="img/甲&amp;乙.png"></a></td>'+
    '<td><a href="https://outside.example.org/view?key=a&amp;c=1">外链</a></td></tr>'+
    '<tr><td><a href=img/B.png>看图</a></td><td><a href="img/unused.png">其他文件</a></td></tr></table>',
    '<details><summary>附图</summary><a href="./img/B.png"><img src="img/B.png" alt="乙"></a></details>',
    '~~~html\n<a href="img/B.png"><img src="img/B.png"></a>\n~~~'
  ].join('\n\n')
  const zip=new File([zipSync({
    'book/稿件.md':strToU8(content),'book/img/甲&乙.png':strToU8('A'),
    'book/img/B.png':strToU8('B'),'book/img/unused.png':strToU8('private')
  })],'图册.zip')
  const {plan}=await openArticleZip(zip,signal)
  const verify=async plan=>{
    const {body,draft,files,src}=await restore(plan)
    assert.deepEqual(await Promise.all(files.map(f=>f.text())),['A','B'])
    assert.deepEqual(src,[root+'1',root+'2'])
    assert.deepEqual(Array.from(body.querySelectorAll('a'),a=>a.getAttribute('href')),
      [root+'1#detail',root+'1','https://outside.example.org/view?key=a&c=1',root+'2','img/unused.png',root+'2'])
    assert.ok(body.querySelector('pre').textContent.includes('<a href="img/B.png">'))
    return {draft,files}
  }
  const {draft,files}=await verify(plan)
  const output=await exportMarkdown({...openMarkdown(draft),title:draft.title},signal,()=>{},async url=>files[Number(url.split('/').at(-1))-1])
  const second=await openArticleZip(new File([output.blob],output.filename),signal)
  assert.doesNotMatch(second.plan.source,/_linkgo/)
  await verify(second.plan)
})

test('file manager treats each local self-link as one editable image, with non-overlapping replace and remove ranges',async()=>{
  const {articleResources,renameResource,replaceResource}=await import('../../studio/src/editorResources.ts')
  const {renderMarkdown}=await import('../../studio/src/markdown.ts')
  const path=root+'file1',other=root+'file2'
  const content=[
    '[![封面]('+path+' "配图详情")]('+path+' "打开原图")',
    '[![例图][file]][file]',
    '<table><tr><td><a title="详情" href="'+path+'"> <img src="'+path+'" alt="数据"> </a></td></tr></table>',
    '[file]: '+path,
    '[![尾图]('+path+')](https://example.org/page)',
    '~~~md\n[![示例]('+path+')]('+path+')\n~~~'
  ].join('\n\n')
  const items=articleResources(content)
  assert.deepEqual(items.map(x=>x.label),['封面','例图','数据','尾图'])
  assert.ok(items.every((item,i)=>content.slice(item.from,item.to)===item.markup&&(!i||items[i-1].to<=item.from)))
  function editAll(fn){
    return items.reduceRight((source,item)=>source.slice(0,item.from)+fn(item)+source.slice(item.to),content)
  }
  const all=source=>{
    const t=document.createElement('template')
    t.innerHTML=renderMarkdown(source,new Map())
    return Array.from(t.content.querySelectorAll('a img'),img=>[img.getAttribute('src'),img.closest('a').getAttribute('href'),img.alt])
  }
  const replacement=editAll(item=>replaceResource(item,other))
  assert.deepEqual(all(replacement),[['封面',other],['例图',other],['数据',other],['尾图','https://example.org/page']].map(([label,link])=>[other,link,label]))
  assert.match(replacement,/配图详情.*打开原图/)
  assert.match(replacement,/title="详情"/)
  assert.equal(articleResources(replacement).length,4)
  const renamed=editAll(item=>renameResource(item,'新 '+item.label))
  assert.deepEqual(all(renamed),all(content).map(([src,href,label])=>[src,href,'新 '+label]))
  const single=items[1]
  const once=content.slice(0,single.from)+replaceResource(single,other)+content.slice(single.to)
  assert.deepEqual(all(once).map(([src,href])=>[src,href]),[[path,path],[other,other],[path,path],[path,'https://example.org/page']])
  const removed=editAll(()=> '').split('~~~md')[0]
  assert.doesNotMatch(removed,/\[\]\(\/_linkgo|<a\b/)
})

test('HTML ZIP keeps nested Chinese emphasis and literal image captions next to local links with spaces',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('must not fetch local assets'))
  const html='<p>可见内容<strong><em>强调</em></strong>，<em>接续</em>。看<strong>下图：</strong>对照</p>'+
    '<p><a href="文件/对照 (1).png"><img alt="甲[1] &amp; 乙" src="文件/对照 (1).png"></a></p>'+
    '<p><a href="文件/对照%20(1).png">另看原图</a></p>'
  const zip=new File([zipSync({'稿件.html':strToU8(html),'文件/对照 (1).png':strToU8('first')})],'图文.zip')
  const {plan}=await openArticleZip(zip,signal)
  assert.deepEqual(plan.missing,[])
  const {body,alt,src,files,draft}=await restore(plan)
  assert.deepEqual(alt,['甲[1] & 乙'])
  assert.equal(files.length,1)
  assert.equal(body.firstElementChild.textContent,'可见内容强调，接续。看下图：对照',draft.markdown)
  assert.deepEqual([...body.querySelectorAll('strong')].map(n=>n.textContent),['强调','下图：'])
  assert.deepEqual([...body.querySelectorAll('em')].map(n=>n.textContent),['强调','接续'])
  assert.deepEqual([...body.querySelectorAll('a')].map(n=>n.getAttribute('href')),[src[0],src[0]])
})

const gif1=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
const png1=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
function imageCache(t){
  const entries=new Map(),decoded=[]
  const cache={match:async key=>entries.get(key)?.clone(),put:async(key,res)=>entries.set(key,res)}
  for(const [object,key,value] of [[navigator,'serviceWorker',{controller:{scriptURL:window.location.origin+'/article-files.js'}}],
    [globalThis,'caches',{open:async()=>cache}],[globalThis,'createImageBitmap',async blob=>{
      decoded.push(blob.type)
      return {close(){}}
    }]]){
    const old=Object.getOwnPropertyDescriptor(object,key)
    Object.defineProperty(object,key,{value,configurable:true})
    t.after(()=>old?Object.defineProperty(object,key,old):Reflect.deleteProperty(object,key))
  }
  return {entries,decoded}
}

test('ZIP import and export keep the true format and exact bytes of mislabeled covers and repeated pictures',async t=>{
  const {entries,decoded}=imageCache(t)
  const archive=new File([zipSync({
    '笔记.md':strToU8('# 格式验证\n\n![动图](cover.png)\n\n![第二次](cover.png)\n\n![静态](assets/file-1.gif)\n\n文末'),
    'cover.png':gif1,'assets/file-1.gif':png1
  })],'备份.zip')
  const {plan}=await openArticleZip(archive,signal)
  const draft=await importMarkdown(plan,signal,()=>{})
  assert.equal(entries.size,2)
  assert.equal(entries.get(draft.cover).headers.get('content-type'),'image/gif')
  assert.deepEqual(decoded.sort(),['image/gif','image/png'])
  const {blob,filename}=await exportMarkdown({...openMarkdown(draft),title:draft.title,cover:draft.cover},signal,()=>{})
  const restored=(await openArticleZip(new File([blob],filename),signal)).plan
  assert.equal(restored.archive.cover.name,'cover.gif')
  assert.match(restored.source,/动图\]\(cover.gif\).*第二次\]\(cover.gif\).*静态\]\(assets\/file-\d+\.png\).*文末/s)
  assert.deepEqual(Buffer.from(await restored.archive.cover.arrayBuffer()),gif1)
  assert.deepEqual(Buffer.from(await restored.files.find(f=>f.name.endsWith('.png')).arrayBuffer()),png1)
})

test('an older cached PNG containing GIF bytes is named correctly on export without changing its original record',async()=>{
  const src=root+'9'
  const original=new Blob([gif1],{type:'image/png'})
  const {blob,filename}=await exportMarkdown({source:'![配图]('+src+')',title:'备份',images:new Map()},signal,()=>{},async()=>original)
  const {plan}=await openArticleZip(new File([blob],filename),signal)
  assert.equal(plan.files[0].name,'file-1.gif')
  assert.equal(original.type,'image/png')
  assert.deepEqual(Buffer.from(await plan.files[0].arrayBuffer()),gif1)
})

test('HTML archive accepts a parameterized inline raster with a JPEG alias while keeping executable images out',async()=>{
  const make=src=>new File([zipSync({'图文.html':strToU8('<html><body><h1>格式</h1><p>前<img src="'+src+'" alt="中">后</p></body></html>')})],'图文.zip')
  const {plan}=await openArticleZip(make('data:image/jpg;name=chart.jpg;charset=utf-8;base64,'+gif1.toString('base64')),signal)
  assert.deepEqual(plan.missing,[])
  assert.equal(plan.files.length,1)
  assert.deepEqual(Buffer.from(await plan.files[0].arrayBuffer()),gif1)
  await assert.rejects(openArticleZip(make('data:image/svg+xml;name=x.png;base64,PHN2Zy8+'),signal))
})

test('folder, ZIP and Obsidian references resolve APNG and JFIF aliases without relying on filename case',async()=>{
  for(const wiki of [false,true]){
    const manuscript=wiki?'![[示意 A.APNG]]\n\n![[图像.jfif]]':'![动图](示意 A.apng)\n\n![相片](图像.jfif)'
    const zip=new File([zipSync({'文章.md':strToU8(manuscript),'示意 A.APNG':png1,'图像.jfif':gif1})],'文章.zip')
    const {plan}=await openArticleZip(zip,signal)
    assert.deepEqual(plan.missing,[])
    assert.deepEqual(plan.files.map(f=>f.name),['示意 A.APNG','图像.jfif'])
    assert.deepEqual((await restore(plan)).src,[root+'1',root+'2'])
  }
})

test('inline JPG and APNG aliases save their actual type on export and restore without a server',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('no request for an embedded raster'))
  for(const [label,payload,ext] of [['jpg',gif1,'gif'],['apng',png1,'png'],['pjpeg',png1,'png']]){
    const url='data:image/'+label+';name=a.'+label+';base64,'+payload.toString('base64')
    const {blob,filename}=await exportMarkdown({source:'![图]('+url+')',title:'内嵌图片',images:new Map()},signal,()=>{})
    const {plan}=await openArticleZip(new File([blob],filename),signal)
    assert.equal(plan.files[0].name,'file-1.'+ext)
    assert.deepEqual(Buffer.from(await plan.files[0].arrayBuffer()),payload)
  }
})

test('HTML ZIP selects the matching offline image before signed originals, obsolete previews and srcset thumbnails',async t=>{
  let requests=0
  t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('unexpected network')})
  const remote='https://example.org/expired.png?signature=never-save'
  const source=['<h1>本地图文</h1><p>图示开始</p>',
    '<figure><img src="images/a.PNG" data-original="'+remote+'" alt="本地"><figcaption>首图图注</figcaption></figure>',
    '<p><img alt="懒加载" src="missing.png" data-lazyload="true" data-src="images/b.png"></p>',
    '<picture><source srcset="images/a.png 200w, images/Large%20C.png 1200w"><img src="'+remote+'" alt="清晰图"></picture>',
    '<p><img src="'+remote+'" srcset="images/b.png 1x, images/Large%20C.png 2x" alt="重复"></p>',
    '<p><img alt="占位替换" src="data:image/gif;base64,'+gif1.toString('base64')+'" data-original="images/a.png"></p>',
    '<a href="https://example.org/guide"><img src="images/a.png" alt="说明页" data-src="'+remote+'"></a>',
    '<p>图示结束</p>'].join('\n')
  const zip=new File([zipSync({'docs/content.html':strToU8(source),
    'docs/images/a.png':strToU8('A'),'docs/images/b.png':strToU8('B'),
    'docs/images/Large C.png':strToU8('C'),'other/images/a.png':strToU8('wrong')})],'图文.zip')
  const {plan}=await openArticleZip(zip,signal)
  assert.deepEqual(plan.missing,[])
  const {draft,files,src,alt,body}=await restore(plan)
  assert.equal(requests,0)
  assert.deepEqual(await Promise.all(files.map(f=>f.text())),['A','B','C'])
  assert.deepEqual(src,[1,2,3,3,1,1].map(i=>root+i))
  assert.deepEqual(alt,['本地','懒加载','清晰图','重复','占位替换','说明页'])
  assert.equal(body.querySelector('a').getAttribute('href'),'https://example.org/guide')
  assert.match(body.textContent,/图示开始[\s\S]*首图图注[\s\S]*图示结束/)
  assert.doesNotMatch(draft.markdown,/signature|never-save|missing\.png|data:image|srcset/)
})

test('HTML image backup selection stays scoped to an exact directory and restores its own image link',async()=>{
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const remote='https://example.org/original?signature=private'
  const document=file('项目/记录.html','<p>下图。</p><a href="'+remote+'"><img src="图/示例 #2.png" data-original="'+remote+'" alt="原图"></a>'+
    '<p>末段<img src="丢失.png" data-lazyload="true" alt="缺图"></p>')
  const image=file('项目/图/示例 #2.png','photo')
  const other=file('项目/另一个目录/丢失.png','different')
  const selection=[document,image,other]
  const result=await inspectDocument(document,selection,new Map(),signal)
  assert.deepEqual(result.missing,['项目/丢失.png'])
  assert.equal(result.files[0],image)
  const next=await inspectDocument(document,selection,new Map([['项目/丢失.png',file('选择.png','second')]]),signal)
  assert.deepEqual(next.missing,[])
  const {draft,src,body}=await restore(next)
  assert.deepEqual(src,[root+1,root+2])
  assert.equal(body.querySelector('a').getAttribute('href'),root+'1')
  assert.doesNotMatch(draft.markdown,/signature|private|data-original/)
})

test('embedded HTML images do not fill case-folded missing paths or mask a damaged base64 payload',async()=>{
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const source='<p>文档<img src="data:image/png;base64,YWJj"><img src="./EMBEDDED-0.PNG" alt="外部"></p>'
  const item=file('图文/文档.html',source)
  const result=await inspectDocument(item,[item],new Map(),signal)
  assert.deepEqual(result.missing,['图文/EMBEDDED-0.PNG'])
  assert.equal(result.files.length,1)
  for(const value of ['a','abc===','     ','???']){
    const broken=file('文档.html','<p>前文<img src="data:image/png;base64,'+value+'">后文</p>')
    await assert.rejects(inspectDocument(broken,[broken],new Map(),signal),/内嵌图片/)
  }
})

test('file-backed HTML figures never turn their article link into an image or lose a distinct label',async()=>{
  const remote='https://example.org/study'
  const source=['<p>图示</p>',
    '<a href="'+remote+'"><img data-url="'+remote+'" src="图.png" alt="报告"></a>',
    '<a href="'+remote+'"><img src="图.png" data-original="'+remote+'">完整说明</a>',
    '<p><img data-url="说明.html" src="图.png" alt="局部图"></p>',
    '<p>末段</p>'].join('\n')
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const item=file('目录/说明.html',source)
  const img=file('目录/图.png','picture')
  const plan=await inspectDocument(item,[item,img],new Map(),signal)
  const {body,files,src}=await restore(plan)
  assert.deepEqual(files,[img])
  assert.deepEqual(src,Array(3).fill(root+1))
  assert.deepEqual([...body.querySelectorAll('a')].map(a=>a.getAttribute('href')),[remote,remote])
  assert.match(body.textContent,/完整说明/)
})

test('a local Markdown figure keeps its clickable original without retaining the expired signed URL',async()=>{
  const remote='https://expired.example/original.png?signature=discard'
  const src='<figure><a href="'+remote+'"><img data-original="'+remote+'" src="assets/示意图 A.png" alt="图"></a>'+
    '<figcaption>查看原图</figcaption></figure>'
  const item=file('记录.md',src),photo=file('assets/示意图 A.png','picture')
  const {body,draft}=await restore(await inspectMarkdown(item,[item,photo]))
  assert.equal(body.querySelector('img').getAttribute('src'),root+'1')
  assert.equal(body.querySelector('a').getAttribute('href'),root+'1')
  assert.doesNotMatch(draft.markdown,/expired|signature/)
  assert.match(body.textContent,/查看原图/)
})

test('a linked embedded picture preserves its original file and its cell size through import',async()=>{
  const src='data:image/png;base64,'+png1.toString('base64')
  const html='<table><tr><th colspan="2">图示</th></tr><tr><td><a href="'+src+'">'+
    '<img alt="示例" src="'+src+'" width="96" height="58"></a></td><td>说明</td></tr></table>'
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const item=file('记录.html',html)
  const {files,body,draft}=await restore(await inspectDocument(item,[item],new Map(),signal))
  assert.equal(files.length,1)
  assert.equal(body.querySelector('td a').getAttribute('href'),root+'1')
  assert.equal(body.querySelector('img').getAttribute('width'),'96')
  assert.equal(body.querySelector('img').getAttribute('height'),'58')
  assert.doesNotMatch(draft.markdown,/data:image|base64/)
})

test('adjacent Markdown figure groups keep separate paragraphs, inline anchors stay inline and code samples are inert',async()=>{
  const tick=String.fromCharCode(96),example='<img src="example.png">'
  const md=['# 配图说明',
    '<figure><a href="https://article.test/detail"><img src="a.png" alt="甲"></a><figcaption>图一 <strong>数据</strong></figcaption></figure>'+
    '<figure><img src="b.png" alt="乙"><figcaption>示例 '+tick+example+tick+'</figcaption></figure>'+
    '<p><img src="a.png" alt="丙"></p><center><img src="b.png" alt="丁"></center>',
    '段中<a href="https://article.test/detail"><img src="a.png" alt="行内"></a>保留',
    '~~~html\n<figure>'+example+'<figcaption>不下载</figcaption></figure>\n~~~'
  ].join('\r\n\r\n')
  const note=file('note.md',md)
  const plan=await inspectMarkdown(note,[note,file('a.png','A'),file('b.png','B')])
  assert.deepEqual(plan.missing,[])
  const {body,draft,alt,files}=await restore(plan)
  assert.deepEqual(alt,['甲','乙','丙','丁','行内'])
  const lines=Array.from(body.querySelectorAll('p'),line=>line.textContent.trim()||line.querySelector('img')?.alt)
  assert.deepEqual(lines,['甲','图一 数据','乙','示例 '+example,'丙','丁','段中保留'])
  assert.equal(body.querySelector('strong')?.textContent,'数据')
  assert.equal(body.querySelector('p code')?.textContent,example)
  assert.equal(body.querySelectorAll('a[href="https://article.test/detail"] img').length,2)
  assert.equal(body.querySelector('pre code').textContent,'<figure>'+example+'<figcaption>不下载</figcaption></figure>')
  assert.equal(files.length,2)
  assert.equal(draft.markdown.split('<figure>').length,2)
})

test('a Markdown figure caption stays in its list item, quote or table cell',async()=>{
  const figure='<figure><img src="pic.png" alt="示例"><figcaption>图注 <em>保留</em></figcaption></figure>'
  const md=['# 文档','1. 第一步\n2. '+figure+'\n3. 第三步','> '+figure,'| 图 | 列 |\n| --- | --- |\n| '+figure+' | 右侧 |','尾段'].join('\n\n')
  const note=file('note.md',md)
  const plan=await inspectMarkdown(note,[note,file('pic.png','A')])
  assert.deepEqual(plan.missing,[])
  const {body,files,alt}=await restore(plan)
  assert.deepEqual(alt,['示例','示例','示例'])
  assert.equal(files.length,1)
  assert.equal(body.querySelectorAll('ol').length,1)
  assert.equal(body.querySelectorAll('ol > li').length,3)
  for(const selector of ['li:nth-child(2)','blockquote','td']){
    const block=body.querySelector(selector)
    assert.ok(block?.querySelector('img'),selector)
    assert.equal(block.querySelector('em')?.textContent,'保留',selector)
  }
  assert.equal(body.querySelector('td + td')?.textContent.trim(),'右侧')
  assert.equal(body.lastElementChild.textContent,'尾段')
})

test('Windows blank lines separate a saved HTML gallery, table and Markdown references through editing, distribution and ZIP',async()=>{
  const {renderMarkdown,distributionMarkdown,sourcePictures}=await import('../../studio/src/markdown.ts')
  const {articleResources}=await import('../../studio/src/editorResources.ts')
  const figure='<figure><a href="'+root+'1"><img alt="图 > 一" src="'+root+'1"></a><figcaption>第一张图</figcaption></figure>'
  const table='<table><tr><th>序</th><th>图</th></tr><tr><td>2</td><td><img alt="第二张" src="'+root+'2"></td></tr></table>'
  const raw=['前文',figure,table,'~~~html\r\n<figure><img src="skip.png"></figure>\r\n~~~','![第三张][图]','[图]: '+root+'3','末段'].join('\r\n\r\n')
  const list=articleResources(raw)
  assert.deepEqual(list.map(a=>[a.url,a.line]),[[root+'1',3],[root+'2',5],[root+'3',11]])
  assert.deepEqual(list.map(a=>raw.slice(a.from,a.to)),list.map(a=>a.markup))
  assert.equal(sourcePictures(raw).pictures.length,3)
  const marked=distributionMarkdown(raw,renderMarkdown(raw,new Map()).replaceAll(root,'https://img.test/'))
  assert.ok(marked.includes('~~~html\r\n<figure><img src="skip.png"></figure>\r\n~~~'))
  assert.doesNotMatch(marked,/(?<!\r)\n/)
  const {blob,filename}=await exportMarkdown({title:'Windows 校对',source:raw,images:new Map()},signal,()=>{},
    async path=>new Blob([path],{type:'image/png'}))
  const {plan}=await openArticleZip(new File([blob],filename),signal)
  assert.deepEqual(plan.missing,[])
  const {body,files,alt}=await restore(plan)
  assert.deepEqual(alt,['图 > 一','第二张','第三张'])
  assert.deepEqual(await Promise.all(files.map(f=>f.text())),[root+'1',root+'2',root+'3'])
  assert.equal(body.querySelector('a img')?.alt,'图 > 一')
  assert.equal(body.querySelector('table img')?.alt,'第二张')
  assert.match(body.querySelector('code')?.textContent,/skip\.png/)
  assert.equal(body.lastElementChild.textContent,'末段')
})

test('unfinished or illustrative figure fragments stay literal in preview and resource scans',async()=>{
  const {renderMarkdown,sourcePictures}=await import('../../studio/src/markdown.ts')
  const {articleResources}=await import('../../studio/src/editorResources.ts')
  for(const sample of [
    '<figure><img src="a.png">',
    '<figure><code><img src="example.png"></code></figure>',
    '<figure><img data-src="missing.png"></figure>',
    '<figure><img src="a.png"><script>example()</script></figure>',
    '<figure><img src="a.png"></figure>原文<figure><img src="b.png"></figure>',
    '<figure><img src="a.png"></figure>\n~~~html\n<img src="example.png">\n~~~'
  ]){
    const view=document.createElement('template')
    view.innerHTML=renderMarkdown(sample,new Map())
    assert.equal(view.content.querySelectorAll('img').length,0,sample)
    assert.equal(sourcePictures(sample).pictures.length,0,sample)
    assert.equal(articleResources(sample).length,0,sample)
    assert.match(view.content.textContent,/<figure>/)
  }
})

test('HTML files and ZIPs skip invisible content before image lookup and preserve visible captions',async()=>{
  const html='<title>公开文章</title><p>首段</p><p hidden>内部文字<img src="缺图.png"></p>'+
    '<aside style="display:none!important"><img src="data:image/png;base64,????"></aside>'+
    '<figure><img src="可见.png"><figcaption>展开图示</figcaption></figure>'+
    '<p>末段<span style="DISPLAY: NONE">旧版结尾</span></p>'
  const pic=file('目录/可见.png','visible')
  const page=file('目录/sample.html',html)
  const {inspectDocument}=await import('../../studio/src/documentImport.ts')
  const zip=new File([zipSync({'目录/sample.html':strToU8(html),'目录/可见.png':strToU8('visible')})],'图文.zip')
  for(const plan of [await inspectDocument(page,[page,pic],new Map(),signal),(await openArticleZip(zip,signal)).plan]){
    assert.deepEqual(plan.missing,[])
    assert.equal(plan.files.length,1)
    assert.equal(plan.title,'公开文章')
    const draft=await importMarkdown(plan,signal,()=>{},async()=> '/_linkgo/files/image/90')
    assert.match(draft.body,/首段.*image\/90.*展开图示.*末段/s)
    assert.doesNotMatch(draft.markdown,/内部文字|旧版结尾|缺图/)
  }
})

test('Markdown and ZIP extract embedded image references, self links and HTML table pictures into reusable originals',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('no URL should be opened'))
  const data='data:image/jpg;name=figure.jpg;charset=utf-8;base64,'+gif1.toString('base64')
  const png='data:image/png;base64,'+png1.toString('base64')
  const source=[
    '# 内嵌原图',
    '[![封面](<'+data+'> "原名")]('+data+')',
    '| 内容 | 图示 |\n| --- | --- |\n| 看图 | ![插图][编号] |',
    '[看原图][编号]',
    '[编号]: <'+data+'> "表中图片"',
    '<table><tr><td><a href="'+png+'"><img src="'+png+'" alt="表格图"></a></td></tr></table>',
    '<p>再用 <img src="'+png+'" alt="再用图"></p>',
    '![外部](embedded-0.gif)\n\n最后一句'
  ].join('\n\n')
  const doc=file('目录/文章.md',source)
  const sibling=Buffer.from(gif1)
  sibling[13]=128
  const local=file('目录/embedded-0.gif',sibling)
  const zip=new File([zipSync({'目录/文章.md':strToU8(source),'目录/embedded-0.gif':sibling})],'嵌入.zip')
  for(const plan of [await inspectMarkdown(doc,[doc,local]),(await openArticleZip(zip,signal)).plan]){
    assert.equal(plan.files.length,3)
    assert.deepEqual(plan.missing,[])
    const {draft,body,files,src,alt}=await restore(plan)
    assert.deepEqual(src,[1,1,2,2,3].map(n=>root+n))
    assert.deepEqual(alt,['封面','插图','表格图','再用图','外部'])
    assert.deepEqual([...body.querySelectorAll('a')].map(a=>a.getAttribute('href')),[root+1,root+1,root+2])
    // The HTML sanitizer drops tooltips. Keep the title on its
    // original Markdown definition even when a text link shares it.
    assert.ok(draft.markdown.includes('[编号]: '+root+'1 "表中图片"'))
    assert.deepEqual([files[0].type,files[1].type],['image/gif','image/png'])
    assert.deepEqual(Buffer.from(await files[0].arrayBuffer()),gif1)
    assert.deepEqual(Buffer.from(await files[1].arrayBuffer()),png1)
    assert.deepEqual(Buffer.from(await files[2].arrayBuffer()),sibling)
    assert.doesNotMatch(draft.markdown,/data:image|linkgoembedded|base64/)
    assert.match(body.textContent,/最后一句/)
    const exported=await exportMarkdown({...openMarkdown(draft),title:draft.title},signal,()=>{},async url=>files[Number(url.split('/').at(-1))-1])
    const round=await restore((await openArticleZip(new File([exported.blob],exported.filename),signal)).plan)
    assert.deepEqual(round.src,src)
    assert.deepEqual(round.alt,alt)
    assert.deepEqual([...round.body.querySelectorAll('a')].map(a=>a.getAttribute('href')),[root+1,root+1,root+2])
  }
})

test('embedded originals are selected by Markdown syntax, never code, unused definitions or a missing local filename',async()=>{
  const data='data:image/png;base64,'+png1.toString('base64')
  const example=String.fromCharCode(96)
  const code=example.repeat(3)+'md\n![代码]('+data+')\n![错误](data:image/png;base64,%%)\n'+example.repeat(3)
  const doc=file('笔记.md',['![图]('+data+'#xywh=10,0,60,80)','![图二]('+data+')','![缺图](embedded-0.png)',code,
    example+'![示例]('+data+')'+example,'[未使用]: data:image/svg+xml;base64,PHN2Zy8+'].join('\n\n'))
  const plan=await inspectMarkdown(doc,[doc])
  assert.equal(plan.files.length,1)
  assert.deepEqual(plan.missing,['embedded-0.png'])
  const filled=supplyImportPictures(plan,new Map([['embedded-0.png',file('本地图.png','external')]]))
  const {draft,src,files}=await restore(filled)
  assert.deepEqual(src,[root+'1#xywh=10,0,60,80',root+'1',root+'2'])
  assert.ok(draft.markdown.includes(code))
  assert.ok(draft.markdown.includes(example+'![示例]('+data+')'+example))
  assert.equal(await files[1].text(),'external')
})

test('unsupported and corrupt embedded Markdown images fail before storage with bounded errors',async()=>{
  for(const value of ['image/png;base64,Y','image/webp;base64,%%','image/svg+xml;base64,PHN2Zy8+',
    'text/plain;base64,YWJj','image/png;base64,'+Buffer.from('<html>PRIVATE</html>').toString('base64'),
    'image/png;base64,'+'A'.repeat(4000)+'PRIVATE%']){
    const doc=file('文档.md','前文\n\n![插图](data:'+value+')\n\n尾段')
    await assert.rejects(inspectMarkdown(doc,[doc]),e=>/内嵌图片/.test(e.message)&&e.message.length<80&&!e.message.includes('PRIVATE'))
  }
})

test('embedded raster bytes stay identical across Base64 chunk boundaries and short final blocks',async()=>{
  const {embeddedPicture}=await import('../../studio/src/embeddedPicture.ts')
  for(const length of [49151,49152,49153,98306]){
    const original=Buffer.alloc(length)
    for(let i=0;i<length;i++)original[i]=i%251
    png1.copy(original)
    const encoded=original.toString('base64').replace(/=+$/,'').replace(/.{99}/g,'$&%0D%0A')
    const picture=embeddedPicture('data:image/gif;base64,'+encoded+'#xywh=0,0,12,12')
    assert.equal(picture.type,'image/png')
    assert.deepEqual(Buffer.from(picture.bytes),original)
  }
})

test('large inline data shared by many Markdown references stays compact before preview and is saved once',async()=>{
  const raw=Buffer.concat([png1,Buffer.alloc(512*1024)])
  const uri='data:image/x-png;base64,'+raw.toString('base64').replaceAll('=','%3D')
  const rows=Array.from({length:32},(_,i)=>'段落 '+i+' ![图'+i+'][图号]')
  const doc=file('长图.md',rows.join('\n\n')+'\n\n[图号]: <'+uri+'> "原始图片"')
  const plan=await inspectMarkdown(doc,[doc])
  assert.ok(plan.source.length<1500)
  assert.equal(plan.files.length,1)
  assert.deepEqual(Buffer.from(await plan.files[0].arrayBuffer()),raw)
  const {files,src,alt,draft}=await restore(plan)
  assert.equal(files.length,1)
  assert.equal(src.length,32)
  assert.equal(new Set(src).size,1)
  assert.equal(alt.at(-1),'图31')
  assert.doesNotMatch(draft.markdown,/data:image|linkgoembedded|base64/)
})
