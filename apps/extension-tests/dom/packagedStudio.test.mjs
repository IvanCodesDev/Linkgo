import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire,registerHooks} from 'node:module'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb'
const {zipSync,strToU8,unzipSync,strFromU8}=createRequire(new URL('../../studio/package.json',import.meta.url))('fflate')

// Import the modules from the download itself. A source-level DOM test
// cannot catch a missing lazy chunk, an outdated archive or a stale import.
test('the shipped editor opens compact preflight, inspects archives and reopens a Word equation entirely from the ZIP',async t=>{
  const archive=new URL('../../website/downloads/linkgo-extension.zip',import.meta.url)
  const bundle=unzipSync(new Uint8Array(readFileSync(archive)))
  const manifest=JSON.parse(strFromU8(bundle['manifest.json']))
  const source=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url),'utf8'))
  assert.equal(manifest.version,source.version)
  assert.equal(manifest.version_name,source.version_name)
  assert.equal(manifest.key,source.key)
  const origin='https://studio.invalid/'
  const loaded=new Set()
  function resource(path){
    assert.ok(Object.hasOwn(bundle,path),'Missing package entry '+path)
    loaded.add(path)
    return strFromU8(bundle[path])
  }
  const dom=new JSDOM(resource('index.html'),{url:origin+'#targets/preflight',pretendToBeVisual:true})
  const w=dom.window
  t.after(()=>w.close())
  // Node isolates this test in its own process. All stores, pictures and
  // browser events here are simulated. Nothing may contact an account.
  for(const key of ['document','window','location','history','localStorage','sessionStorage','HTMLElement',
    'HTMLImageElement','HTMLAnchorElement','HTMLTextAreaElement','Range','Window','Text','Node','NodeFilter','Element','CustomEvent','Event','DOMParser',
    'MutationObserver','requestAnimationFrame','cancelAnimationFrame','getComputedStyle','navigator'])
    Object.defineProperty(globalThis,key,{configurable:true,value:w[key]})
  globalThis.indexedDB=w.indexedDB=new IDBFactory()
  globalThis.IDBKeyRange=w.IDBKeyRange=IDBKeyRange
  globalThis.BroadcastChannel=undefined
  globalThis.matchMedia=w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}})
  w.scrollTo=()=>{}
  globalThis.ResizeObserver=w.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}}
  w.Range.prototype.getClientRects=()=>[]
  w.Range.prototype.getBoundingClientRect=()=>new w.DOMRect(0,0,0,0)
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  w.HTMLDialogElement.prototype.close=function(){this.open=false}
  const requests=[]
  let originalReads=0
  globalThis.createImageBitmap=async()=>({close(){}})
  globalThis.fetch=w.fetch=async (url,options)=>{
    if(String(url)==='https://example.org/photo?token=HIDDEN'&&options.credentials==='omit'&&options.referrerPolicy==='no-referrer'){
      originalReads++
      return new Response('fixture',{headers:{'Content-Type':'image/png'}})
    }
    requests.push(String(url));throw Error('Unexpected network request')
  }
  globalThis.Image=w.Image=class{
    naturalWidth=800
    naturalHeight=600
    set src(value){queueMicrotask(()=>this.onload?.())}
    removeAttribute(){}
  }
  // jsdom does not load external CSS. Resolve Vite's stylesheet promises
  // only when the requested file is present in this exact download.
  const observer=new MutationObserver(mutations=>{
    for(const m of mutations)for(const el of m.addedNodes)if(el.matches?.('link[rel="stylesheet"]')){
      if(el.href.startsWith(origin)&&Object.hasOwn(bundle,el.href.slice(origin.length))){
        resource(el.href.slice(origin.length))
        el.dispatchEvent(new w.Event('load'))
      }else el.dispatchEvent(new w.Event('error'))
    }
  })
  observer.observe(document.head,{childList:true})
  t.after(()=>observer.disconnect())
  const hooks=registerHooks({
    resolve(specifier,context,next){
      if(specifier.startsWith(origin)||context.parentURL?.startsWith(origin)){
        const url=new URL(specifier,context.parentURL)
        assert.ok(url.href.startsWith(origin))
        return {url:url.href,shortCircuit:true}
      }
      return next(specifier,context)
    },
    load(url,context,next){
      if(!url.startsWith(origin))return next(url,context)
      return {format:'module',source:resource(url.slice(origin.length)),shortCircuit:true}
    }
  })
  t.after(()=>hooks.deregister())
  const draft={id:'preflight',title:'打包测试',targets:['csdn','reddit','wechat','juejin','volcengine','obsidian'],
    excerpt:'摘要'.repeat(58),variants:{volcengine:{title:'长'.repeat(51)}},
    body:'<p>开始</p><p><img src="https://example.org/photo?token=HIDDEN"></p><p>末段 $x$</p>'}
  localStorage.setItem('linkgo.studio.drafts.v1',JSON.stringify({active:draft.id,drafts:[draft]}))
  for(const css of document.querySelectorAll('link[rel="stylesheet"]'))resource(css.href.slice(origin.length))
  await import(document.querySelector('script[type=module]').src)
  const button=()=>document.querySelector('.target-footer .text-action:enabled')
  await t.waitFor(()=>assert.equal(button()?.textContent,'分发前检查'),{timeout:8000})
  button().click()
  const dialog=()=>document.querySelector('dialog.review[open]')
  await t.waitFor(()=>assert.ok(dialog()),{timeout:8000})
  const view=dialog()
  const header=()=>view.querySelector('.review-note span').textContent
  assert.equal(header(),'已选 5 / 6')
  assert.doesNotMatch(view.textContent,/HIDDEN|linkgoasset|非空白字符/)
  const row=id=>view.querySelector('[data-platform="'+id+'"]')
  const summary=id=>row(id).querySelector('summary')
  assert.equal(view.querySelectorAll('.review-row summary').length,6)
  assert.equal(view.querySelectorAll('details[open],.review-filters,.review-compatibility,summary .review-message').length,0)
  assert.match(row('juejin').textContent,/简介将保留前 100 个字/)
  assert.match(row('wechat').textContent,/1 处转为图片/)
  assert.match(summary('csdn').textContent,/格式通过/)
  assert.match(summary('obsidian').textContent,/格式通过/)
  assert.match(summary('volcengine').textContent,/需处理/)
  assert.match(row('volcengine').textContent,/当前 51 个字符/)
  assert.match(summary('reddit').textContent,/需补图/)
  assert.doesNotMatch(summary('reddit').textContent,/待补配图|保留|个人资料/)
  summary('reddit').click()
  assert.match(view.querySelector('details[open]').textContent,/待补配图 1/)
  assert.equal(view.querySelector('.primary').textContent,'仅分发到其余 5 个平台')
  summary('reddit').click()
  row('reddit').querySelector('input').click()
  await t.waitFor(()=>assert.equal(header(),'已选 4 / 6'))
  assert.equal(view.querySelector('.primary').textContent,'仅分发到其余 4 个平台')
  assert.ok([...loaded].some(name=>name.endsWith('.css')&&resource(name).includes('.review-target')))
  view.querySelector('[aria-label="关闭"]').click()
  await t.waitFor(()=>assert.ok(!dialog()))
  assert.equal(location.hash,'#targets/preflight')
  assert.equal(originalReads,1)
  delete globalThis.createImageBitmap
  assert.deepEqual(requests,[])

  // Follow the normal transition from preflight to the article editor.
  // Use bytes from an actual archive so imports exercise the lazy modules
  // shipped in the extension, not a direct TypeScript import from Studio.
  document.querySelector('[aria-label="编辑文章"]').click()
  const clickImport=()=>document.querySelector('button[aria-label="导入文章"]')
  await t.waitFor(()=>assert.ok(clickImport()),{timeout:8000})
  clickImport().click()
  const picker=()=>document.querySelector('.markdown-import input[accept*=".zip"]')
  await t.waitFor(()=>assert.ok(picker()),{timeout:8000})
  const choose=async(entries,title,pattern)=>{
    const file=new File([zipSync(entries)],'测试导入.zip')
    Object.defineProperty(picker(),'files',{configurable:true,value:[file]})
    picker().dispatchEvent(new w.Event('change',{bubbles:true}))
    await t.waitFor(()=>assert.equal(document.querySelector('.import-summary strong')?.textContent,title,
      document.querySelector('.markdown-import')?.textContent),{timeout:5000})
    assert.match(document.querySelector('.import-summary').textContent,pattern)
    assert.ok(document.querySelector('.markdown-import .primary:enabled'))
    assert.equal(document.querySelector('.markdown-import [role=alert]'),null)
  }
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  await choose({'子目录/测试.md':strToU8('# 图文示例\n\n![图](<图片/样本 1.png>)\n\n末段'),'子目录/图片/样本 1.png':png},
    '图文示例',/1 处配图 · 1 张本地图片/)
  const embedded='data:image/png;base64,'+Buffer.from(png).toString('base64')
  await choose({'图表.md':strToU8('# 内嵌图表\n\n| 图 | 校对 |\n|---|---|\n| ![早|晚][图|号] | 末列 |\n\n'+
    '![重复][图|号]\n\n[图|号]: <'+embedded+'> "样本"')},'内嵌图表',/2 处配图 · 1 张本地图片/)
  await choose({'文章.html':strToU8('<title>带简介的图文</title><meta name="description" content="摘要"><p>文字<strong><em>强调</em></strong><img alt="图" src="图.png"></p>'),
    '图.png':png},'带简介的图文',/含文章简介 · 1 处配图 · 1 张本地图片/)
  const docx=zipSync({'word/document.xml':strToU8('<w:document xmlns:w="urn:word" xmlns:m="urn:math"><w:body>'+
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>公式笔记</w:t></w:r></w:p>'+
    '<w:p><w:r><w:t>正文</w:t></w:r><m:oMath><m:r><m:t>α</m:t></m:r></m:oMath></w:p>'+
    '<w:p><w:r><w:t>末段</w:t></w:r></w:p></w:body></w:document>')})
  await choose({'独立目录/笔记.docx':docx},'公式笔记',/0 处配图 · 0 张本地图片/)
  document.querySelector('.markdown-import .primary').click()
  const edit=()=>document.querySelector('footer a[href^="#editor/"]')
  await t.waitFor(()=>assert.ok(edit(),document.body.textContent.slice(-220)),{timeout:5000})
  assert.match(location.hash,/^#content\//)
  // The content footer mounts before the formula renderer and its glyphs
  // finish loading. Wait for the actual ZIP-backed preview, not the link.
  await t.waitFor(()=>{
    const preview=document.querySelector('.article-body')
    assert.match(preview?.textContent||'',/正文.*末段/s)
    const formula=preview.querySelector('.article-formula img.math-inline')
    assert.equal(formula?.alt,'\\alpha{}')
    assert.match(formula.src,/^data:image\/svg\+xml/)
  },{timeout:5000})
  edit().click()
  await t.waitFor(()=>assert.equal(document.querySelector('input.title')?.value,'公式笔记'),{timeout:5000})
  await t.waitFor(()=>assert.match(document.querySelector('.cm-content')?.textContent||'',/正文.*\\alpha.*末段/s),{timeout:5000})
  // Follow the real lazy dialog and CodeMirror transaction in the shipped
  // extension. Preserve the other fields of the Word draft while editing.
  await t.waitFor(()=>assert.ok(document.querySelector('aside .primary:enabled')),{timeout:5000})
  document.querySelector('button[aria-label="插入表格"]').click()
  const field=where=>document.querySelector('.block-dialog[open] [data-cell="'+where+'"]')
  const action=name=>Array.from(document.querySelectorAll('.block-dialog[open] button')).find(b=>b.textContent===name)
  await t.waitFor(()=>assert.ok(field('0-0')),{timeout:5000})
  const paste=(at,text,html='')=>{
    const event=new w.Event('paste',{bubbles:true,cancelable:true})
    event.clipboardData={getData:type=>({'text/plain':text,'text/html':html})[type]||''}
    field(at).dispatchEvent(event)
    assert.ok(event.defaultPrevented)
  }
  paste('0-0','\ufeff\r\n\r\n| 脚本 | 校对 |\n| :--- | ---: |\n| \x60build | test\x60 | 保留末列 |\r\n \r\n')
  await t.waitFor(()=>assert.equal(field('1-1')?.value,'保留末列'))
  assert.equal(field('0-0').value,'脚本')
  assert.equal(field('2-0'),null)
  paste('1-0','不可用的纯文字','<tr><td><code>build | test</code></td><td><a href="https://example.org/source">参考资料</a></td></tr>')
  await t.waitFor(()=>assert.equal(field('1-1')?.value,'[参考资料](https://example.org/source)'))
  assert.equal(field('1-0').value,'\x60build | test\x60')
  document.querySelector('[aria-label="撤销表格操作"]').click()
  await t.waitFor(()=>assert.equal(field('1-1')?.value,'保留末列'))
  paste('1-1','"保留末列\n第二行"\r\n')
  await t.waitFor(()=>assert.equal(field('1-1')?.value,'保留末列<br>第二行'))
  const editCell=field('1-1')
  editCell.focus()
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(editCell,'手输内容')
  editCell.dispatchEvent(new w.Event('input',{bubbles:true}))
  await t.waitFor(()=>assert.ok(!document.querySelector('[aria-label="撤销表格操作"]').disabled))
  const undo=new w.KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true})
  editCell.dispatchEvent(undo)
  assert.ok(undo.defaultPrevented)
  await t.waitFor(()=>assert.equal(field('1-1')?.value,'保留末列<br>第二行'))
  assert.equal(document.activeElement?.dataset.cell,'1-1')
  // Merged tables cannot be represented by the grid. Reject the entire
  // selection and keep the existing row and its undo/redo history.
  paste('1-0','不应写入','<tr><td colspan="2">不可拆分</td></tr>')
  await t.waitFor(()=>assert.match(document.querySelector('.block-dialog[open] .block-hint').textContent,/合并单元格/))
  assert.equal(field('1-0').value,'\x60build | test\x60')
  assert.equal(field('1-1').value,'保留末列<br>第二行')
  document.querySelector('[aria-label="重做表格操作"]').click()
  await t.waitFor(()=>assert.equal(field('1-1')?.value,'手输内容'))
  document.querySelector('[aria-label="撤销表格操作"]').click()
  await t.waitFor(()=>assert.equal(field('1-1')?.value,'保留末列<br>第二行'))
  field('1-1').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
  await t.waitFor(()=>assert.ok(field('2-0')))
  paste('2-0','旧图\t零','<tr><td data-tex="P(A|B)"><img src="file:///private-preview.png"></td><td data-formula="=B1-B1">0</td></tr>')
  await t.waitFor(()=>assert.equal(field('2-0')?.value,'$P(A|B)$'))
  assert.equal(field('2-1').value,'0')
  action('预览').click()
  await t.waitFor(()=>assert.ok(document.querySelector('.block-preview td[align="right"] br')))
  action('插入').click()
  await t.waitFor(()=>assert.match(document.querySelector('.cm-content')?.textContent??'',/保留末列/))
  const editor=()=>document.querySelector('.cm-content')
  function pasteNote(text,html='',files=[]){
    const event=new w.Event('paste',{bubbles:true,cancelable:true})
    const data={'text/plain':text,'text/html':html}
    event.clipboardData={getData:type=>data[type]||'',types:Object.keys(data),files}
    editor().dispatchEvent(event)
    assert.ok(event.defaultPrevented)
  }
  pasteNote('\n\n说明 [[私人路径/记录#章节|资料来源]]。 %%内部批注%%\n\n')
  await t.waitFor(()=>assert.match(editor().textContent,/说明 资料来源/))
  assert.doesNotMatch(editor().textContent,/私人路径|内部批注/)
  const before=editor().textContent
  pasteNote('%%保密 ![[隐藏.png]]%%')
  pasteNote('隐藏图','<span hidden><img src="blob:hidden"></span>',[new File([png],'隐藏.png',{type:'image/png'})])
  await t.waitFor(()=>assert.match(document.body.textContent,/选中内容已隐藏/))
  assert.equal(editor().textContent,before)
  // Exercise an OS clipboard with no MIME type. The underlying worker
  // and Cache API are isolated, with only the real archive code loaded.
  const cache=new Map()
  globalThis.caches={open:async()=>cacheService,has:async()=>!!cache.size}
  const cacheService={match:async key=>cache.get(key)?.clone(),put:async (key,res)=>cache.set(key,res)}
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:origin+'article-files.js'}},configurable:true})
  pasteNote('','<p>图例<img src="blob:unknown" alt="实物图">收尾</p>',[new File([png],'实物图.jfif')])
  await t.waitFor(()=>assert.match(editor().textContent,/实物图.*\/_linkgo\/files\/image\//),{timeout:5000})
  assert.equal(cache.size,1)
  assert.equal([...cache.values()][0].headers.get('content-type'),'image/png')
  assert.deepEqual(new Uint8Array(await [...cache.values()][0].clone().arrayBuffer()),png)
  document.querySelector('button[aria-label="预览"]').click()
  const edited=()=>document.querySelector('.md-preview')
  await t.waitFor(()=>assert.equal(edited()?.querySelector('td code')?.textContent,'build | test'),{timeout:5000})
  const lastCell=edited().querySelector('td[align="right"]')
  assert.equal(lastCell.querySelectorAll('br').length,1)
  assert.equal(lastCell.textContent,'保留末列第二行')
  await t.waitFor(()=>assert.equal(edited()?.querySelector('tr:last-child td .math-inline')?.getAttribute('alt'),'P(A|B)'),{timeout:5000})
  assert.equal(edited().querySelector('tr:last-child td:last-child').textContent,'0')
  assert.doesNotMatch(edited().innerHTML,/private-preview|原图地址|B1-B1|不可拆分/)
  assert.match(edited().textContent,/正文.*末段/s)
  assert.equal(edited().querySelector('img[alt="实物图"]')?.getAttribute('src'),[...cache.keys()][0])
  assert.equal(document.querySelector('input.title').value,'公式笔记')
  assert.deepEqual(requests,[])
})
