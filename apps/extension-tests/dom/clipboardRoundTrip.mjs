// No accounts, network or workspace storage. Exercise a full document across
// every supported clipboard shape, including repeated pictures and captions.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {setTimeout as sleep} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {cases} from './clipboardSamples.mjs'

const matrix=process.argv[2]==='--matrix'
const seconds=matrix?0:Number(process.argv[2]??0)
assert.ok(Number.isInteger(seconds)&&seconds>=0&&seconds<=86400)
const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
for(const key of ['window','document','location','Node','NodeFilter','Element','HTMLElement','DOMParser'])globalThis[key]=dom.window[key]
globalThis.fetch=()=>assert.fail('unexpected network access')
const hooks=registerHooks({resolve(name,context,next){
  if(context.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',context)
  return next(name,context)
}})
const {platformPaste}=await import('../../studio/src/platformClipboard.ts')
const {clipboardSelection}=await import('../../studio/src/clipboardSelection.ts')
const {imagePath}=await import('../../studio/src/articleFiles.ts')
const {renderMarkdownElement,openMarkdown,distributionMarkdown,checkConvertedMarkdown}=await import('../../studio/src/markdown.ts')
const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
const {inspectArchive}=await import('../../studio/src/markdownArchive.ts')
const {importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {inspectBody}=await import('../../studio/src/preflight.ts')
const {signal}=new AbortController()
const noop=()=>{}
const sites=Object.keys(cases)
const requiredRounds=matrix?sites.length*2:2
const firstSites=new Set(),lastSites=new Set()
// Real assets exercise the MIME/extension round trip. Keep unique synthetic
// payloads for the remaining positions, so a swap cannot hide behind a name.
const png=readFileSync(new URL('../../extension/icons/linkgo-128.png',import.meta.url))
const webp=readFileSync(new URL('../../studio/public/assets/city-walk.webp',import.meta.url))
const start=performance.now()
let rounds=0
async function exercise(round){
  const files=new Map()
  const sections=[]
  const positions=[]
  // Exercise both directions for each offset, including even-sized matrices.
  const offset=Math.floor(round/2)%sites.length
  const order=sites.slice(offset).concat(sites.slice(0,offset))
  if(round%2)order.reverse()
  firstSites.add(order[0])
  lastSites.add(order.at(-1))
  for(const [i,site] of order.entries()){
    const photo=new File([site==='obsidian'?png:site+'-'+round],'配图.png',{type:'image/png'})
    const path=await imagePath(photo)
    const level=1+(i+round)%6
    const caption='第 '+i+' 张 · [A](B) &copy;'
    const card='https://example.org/card/'+site+'?part='+i+'&mode=full'
    const start=i+round+1
    const block='<h'+level+'>章节 '+site+'</h'+level+'>'+
      '<p>Open <strong>data '+i+'</strong> with <kbd>Ctrl</kbd> + <kbd>K</kbd>，'+
      '<code><a href="https://example.org/docs/'+i+'">arg_'+i+'</a></code> 结束。</p>'+
      cases[site]+'<p>原图说明 '+i+'</p>'+
      '<a href="'+card.replace('&','&amp;')+'"><div><strong>资料入口</strong></div><div>摘要 '+site+'</div></a>'+
      '<ol start="'+start+'"><li>准备<ul><li><a href="https://example.org/a">资料</a></li>'+
      '<li><a href="https://example.org/b">资料</a></li></ul></li><li>继续</li></ol>'+
      '<blockquote><p>引用 '+i+'<br>保留第二行</p></blockquote>'+
      '<table><tr><th>样本</th><th>原图</th></tr><tr><td>计数 '+i+'</td>'+
      '<td><img alt="'+caption.replaceAll('&','&amp;')+'" src="cid:photo@editor"></td></tr></table>'+
      '<pre data-language="js"><code>if (n &lt; '+(i+1)+') {\n\n  read('+i+')\n}</code></pre>'+
      // Each incoming page deliberately reuses the same fragment names.
      '<p>本节结束 '+site+'<sup id="ref"><a href="#note">[1]</a></sup></p>'+
      '<p id="note">来源 '+site+' <a href="#ref">↩</a></p>'
    const html='排除前文<!--StartFragment-->'+block+'<!--EndFragment-->排除后文'
    const detail=i===order.length-1?new Blob([webp],{type:'image/webp'})
      :i%2?new Blob([site+'-'+round+'-detail'],{type:'image/png'}):photo
    const extra=new File([detail],'photo',{type:detail.type})
    const supplied=site==='obsidian'?[extra,photo]:[extra]
    const work=platformPaste(clipboardSelection(html),'',supplied,'https://discuss.google.dev/t/a')
    const imported=await work(signal,noop,async file=>{
      const key=await imagePath(file)
      files.set(key,file)
      return key
    },async()=>photo)
    assert.equal(imported.missing+imported.linked,0,site)
    const section=renderMarkdownElement(imported.source,new Map())
    assert.equal(section.querySelector('h'+level)?.textContent,'章节 '+site,site)
    assert.equal(section.querySelector('p')?.textContent,'Open data '+i+' with Ctrl + K，arg_'+i+' 结束。',site)
    assert.equal(section.querySelector('td img')?.alt,caption,site)
    assert.deepEqual([...section.querySelectorAll('a[href*="/card/"]')].map(a=>[a.getAttribute('href'),a.textContent]),
      [[card,'资料入口'],[card,'摘要 '+site]],site)
    assert.equal(section.querySelector('ol')?.start,start,site)
    assert.deepEqual([...section.querySelectorAll('ol ul li a')].map(a=>a.getAttribute('href')),
      ['https://example.org/a','https://example.org/b'],site)
    assert.equal(section.querySelector('pre')?.textContent,'if (n < '+(i+1)+') {\n\n  read('+i+')\n}',site)
    assert.doesNotMatch(section.textContent,/排除前文|排除后文/)
    sections.push(imported.source)
    positions.push(path,await imagePath(extra))
  }
  const source=sections.join('\n\n')
  const view=renderMarkdownElement(source,new Map())
  const body=view.innerHTML
  const targets=[...view.querySelectorAll('span[data-lg-anchor]')].map(el=>el.dataset.lgAnchor)
  assert.equal(new Set(targets).size,order.length*2)
  assert.deepEqual([...view.querySelectorAll('a[href^="#"]')].map(a=>a.getAttribute('href')),
    order.flatMap((_,i)=>['#'+targets[i*2+1],'#'+targets[i*2]]))
  const info=inspectBody(body)
  assert.deepEqual(info.pictures,positions)
  assert.equal(info.missingClipboard+info.missingNotion,0)
  const title=round%2?'':'资料 https://example.org/matrix · 示例'
  const excerpt='测试 '+round+' 🌿\n第二行 <独立简介>'
  const cover=round%2?await imagePath(new Blob([png])):positions.at(-1)
  const exported=await exportMarkdown({title,excerpt,cover,source,images:new Map()},signal,noop,async path=>files.get(path))
  const plan=await inspectArchive(new File([exported.blob],exported.filename),signal)
  assert.equal(plan.files.length,new Set(positions).size)
  const readBack=new Set()
  const restored=await importMarkdown(plan,signal,noop,async file=>{
    const path=await imagePath(file)
    const original=files.get(path)
    assert.ok(original,'unrecognized image data after extraction')
    assert.equal(file.type,original.type,file.name)
    assert.deepEqual(await file.bytes(),await original.bytes(),file.name)
    readBack.add(path)
    return path
  })
  assert.deepEqual(readBack,new Set(positions))
  assert.equal(restored.title,title)
  assert.equal(restored.excerpt,excerpt)
  assert.equal(restored.cover,cover)
  assert.ok(restored.markdown===source,'Markdown changed after ZIP restore')
  assert.ok(restored.body===body,'rendered article changed after ZIP restore')
  const reopened=openMarkdown(restored)
  const preview=renderMarkdownElement(reopened.source,reopened.images)
  const expected=positions.map((_,i)=>'https://cdn.example.org/'+i+'.png')
  Array.from(preview.querySelectorAll('img')).forEach((img,i)=>img.src=expected[i])
  const outgoing=distributionMarkdown(reopened.source,preview.innerHTML)
  const expectedBody=document.createElement('template')
  expectedBody.innerHTML=preview.innerHTML
  checkConvertedMarkdown(expectedBody.content,outgoing)
  const after=renderMarkdownElement(outgoing,new Map())
  assert.deepEqual(inspectBody(after.innerHTML).pictures,expected)
  assert.ok(preview.isEqualNode(after),'text or formatting changed while replacing image URLs')
}
try{
  do{
    await exercise(rounds++)
    if(rounds===1||rounds%10===0)console.log({rounds,sources:sites.length,pictures:sites.length*2*rounds})
    if(!seconds&&rounds<requiredRounds)continue
    const left=seconds*1000-(performance.now()-start)
    if(left<=0)break
    await sleep(Math.min(left,90000))
  }while(true)
  if(rounds>=sites.length*2){
    assert.deepEqual(firstSites,new Set(sites))
    assert.deepEqual(lastSites,new Set(sites))
  }
  console.log('OK',{rounds,sources:sites.length,pictures:sites.length*2*rounds})
}finally{
  hooks.deregister()
  dom.window.close()
}
