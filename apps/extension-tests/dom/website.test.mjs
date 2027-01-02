import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {readdirSync,readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {targets} from '../../studio/src/deliveryTargets.ts'
import {extensionLabel,olderPackage} from '../../studio/src/extensionRelease.ts'
import {platforms} from '../../studio/src/data.ts'
import {mockReceipts} from './mockReceipts.mjs'

const file=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8')
const site=path=>file('website/'+path)
test('quick start covers preparing and distributing a personal article and both browser install paths',t=>{
  const guide=new JSDOM(site('docs/quick-start/index.html'))
  t.after(()=>guide.window.close())
  assert.deepEqual([...guide.window.document.querySelectorAll('main h2')].map(h=>h.id),['import','distribute'])
  for(const path of ['index.html','docs/index.html','docs/quick-start/index.html']){
    assert.doesNotMatch(site(path),/#example|linkgo-example\.zip/)
  }
  assert.match(site('install/index.html'),/加载未打包的扩展程序/)
  assert.match(site('install/index.html'),/加载解压缩的扩展/)
})
function catalog(t,hash=''){
  return guidePage(t,'platforms/',hash)
}
function guidePage(t,path,hash='',compact,base='https://example.org/'){
  const dom=new JSDOM(site(path+'index.html'),{url:base+path+hash,runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {window}=dom
  if(compact) window.matchMedia=()=>compact
  window.HTMLElement.prototype.scrollIntoView=()=>{}
  // Outside-only evaluation does not set the script URL used for site-relative links.
  Object.defineProperty(window.document,'currentScript',{
    value:window.document.querySelector('script[src$="platforms/catalog.js"]')
  })
  window.eval(site('platforms/catalog.js'))
  return window.document
}
const visible=doc=>[...doc.querySelectorAll('.catalog li:not([hidden])')].map(el=>el.id)

test('GitHub Pages keeps search, chapter navigation, screenshots and downloads under the project path',async t=>{
  const base='https://ivancodesdev.github.io/Linkgo/'
  const doc=guidePage(t,'docs/','',undefined,base)
  const win=doc.defaultView
  const requests=[]
  win.scrollTo=()=>{}
  win.fetch=async url=>{
    requests.push(url.href)
    return new Response(site(url.href.slice(base.length)+'index.html'))
  }
  assert.equal(doc.querySelector('.guide-brand').href,base)
  assert.equal(doc.querySelector('.guide-brand img').src,base+'assets/linkgo-mark.svg')
  const input=doc.querySelector('.docs-search input')
  input.focus()
  input.value='Typora'
  input.dispatchEvent(new win.Event('input'))
  const result=()=>doc.querySelector('#guide-results a[href$="/docs/editor/#export"]')
  await t.waitFor(()=>assert.equal(result()?.href,base+'docs/editor/#export'))
  result().click()
  await t.waitFor(()=>assert.equal(win.location.href,base+'docs/editor/#export'))
  assert.equal(doc.querySelector('img[src$="math-editor.png"]').src,base+'assets/guide/math-editor.png')
  doc.querySelector('#guide-nav a[href$="/install/"]').click()
  await t.waitFor(()=>assert.equal(win.location.href,base+'install/'))
  const {version}=JSON.parse(file('extension/manifest.json'))
  const release='https://github.com/IvanCodesDev/Linkgo/releases/'
  const zip=readFileSync(new URL('../../website/downloads/linkgo-extension.zip',import.meta.url))
  const hash=createHash('sha256').update(zip).digest('hex')
  const query='?v='+version+'-'+hash.slice(0,12)
  assert.equal(doc.querySelector('a[download]').href,base+'downloads/linkgo-extension.zip'+query)
  assert.equal(doc.querySelector('a[download="linkgo-extension.sha256"]').href,base+'downloads/linkgo-extension.sha256'+query)
  assert.equal(site('downloads/linkgo-extension.sha256').trim(),hash+'  linkgo-extension.zip')
  assert.equal(doc.querySelector('a[download]').download,'linkgo-extension.zip')
  assert.equal(doc.querySelector('main a[href*="/Linkgo/releases/tag/"]').href,release+'tag/v'+version)
  assert.equal(doc.querySelector('main a[href$=".sha256"]').href,release+'download/v'+version+'/linkgo-extension.sha256')
  assert.ok(requests.length && requests.every(url=>url.startsWith(base)))
})

test('distribution illustrations stay in the right chapters and open at full size under GitHub Pages',async t=>{
  const base='https://ivancodesdev.github.io/Linkgo/'
  const compact=Object.assign(new EventTarget(),{matches:true})
  const doc=guidePage(t,'docs/','',compact,base)
  const win=doc.defaultView
  win.scrollTo=()=>{}
  win.fetch=async url=>new Response(site(url.href.slice(base.length)+'index.html'))
  assert.equal(doc.querySelector('a[href$="#integrity"]'),null)
  doc.querySelector('main a[href$="distribution/#posts"]').click()
  await t.waitFor(()=>assert.equal(win.location.href,base+'docs/distribution/#posts'))
  assert.doesNotMatch(doc.body.textContent,/分发后完整性报告|复制完整报告/)
  assert.match(doc.querySelector('main').textContent,/下载待补配图/)

  const viewer=doc.querySelector('.guide-viewer')
  viewer.showModal=()=>{viewer.open=true}
  viewer.close=()=>{viewer.open=false}
  const zoom=viewer.querySelector('img')
  function verifyIllustration(path,element){
    const svg=new win.DOMParser().parseFromString(site(path),'image/svg+xml')
    assert.equal(svg.documentElement.localName,'svg',path)
    assert.equal(svg.querySelector('script,foreignObject,[href]'),null)
    assert.ok(svg.querySelector('title')?.textContent)
    if(path.includes('dispatch-preflight')){
      const items=[...svg.querySelectorAll('text')].map(el=>el.textContent)
      assert.deepEqual(items.slice(0,3),['分发前检查','已选 4 / 4','检查已选账号'])
      assert.deepEqual(items.slice(3,-2),['Reddit','需补图','掘金','有调整','CSDN','格式通过','腾讯云开发者社区','格式通过'])
    }
    for(const dim of ['width','height'])assert.equal(svg.documentElement.getAttribute(dim),element.getAttribute(dim))
  }
  const figures={preflight:'preflight',drives:'drives',reddit:'posts',posts:'posts','picture-number':'posts'}
  const content=[...doc.querySelectorAll('main h2,main .guide-shot img')]
  for(const [name,chapter] of Object.entries(figures)){
    const path='assets/guide/dispatch-'+name+'.svg'
    const img=content.find(node=>node.src===base+path)
    assert.ok(img,path)
    assert.equal(content.slice(0,content.indexOf(img)).findLast(el=>el.tagName==='H2')?.id,chapter)
    const link=img.closest('a')
    assert.equal(link.href,img.src)
    assert.equal(link.target,'_blank')
    assert.ok(img.alt.trim())
    assert.match(img.closest('figure').querySelector('figcaption').textContent,/示例/)
    verifyIllustration(path,img)
    let preview=img.src
    if(name==='preflight'){
      const small=link.querySelector('picture source')
      assert.equal(small.media,'(max-width: 560px)')
      const mobile='assets/guide/dispatch-'+name+'-mobile.svg'
      verifyIllustration(mobile,small)
      preview=base+mobile
      // jsdom doesn't select picture sources on its own.
      assert.equal(new URL(small.srcset,doc.baseURI).href,preview)
      Object.defineProperty(img,'currentSrc',{value:preview})
    }
    img.click()
    assert.ok(viewer.open)
    assert.equal(zoom.src,preview)
    assert.equal(zoom.alt,img.alt)
    assert.ok(!zoom.classList.contains('zoomed'))
    zoom.click()
    assert.ok(zoom.classList.contains('zoomed'))
    viewer.querySelector('button').click()
    assert.ok(!viewer.open)
  }
})

test('guide switches keep the shell and restore article controls without duplicates',async t=>{
  const doc=guidePage(t,'docs/')
  const win=doc.defaultView
  const sidebar=doc.querySelector('.guide-sidebar')
  const search=doc.querySelector('.docs-search input')
  win.scrollTo=()=>{}
  win.fetch=async url=>({ok:true,text:async()=>site(url.pathname.slice(1)+'index.html')})
  async function open(path){
    doc.querySelector(`#guide-nav > a[href$="/${path}"]`).click()
    await new Promise(resolve=>win.setTimeout(resolve,0))
    assert.equal(win.location.pathname,'/'+path)
    assert.equal(doc.querySelector('.guide-sidebar'),sidebar)
    assert.equal(doc.querySelector('.docs-search input'),search)
    assert.equal(doc.querySelectorAll('#guide-nav > a[aria-current]').length,1)
    assert.equal(doc.querySelectorAll('#chapter-sheet').length,1)
  }
  await open('install/')
  await open('docs/quick-start/')
  assert.equal(doc.querySelectorAll('.code-sample').length,0)
  await open('install/')
  assert.equal(doc.querySelectorAll('.code-sample button').length,1)
})

test('mobile docs reuse search and chapter links when switching back to desktop',t=>{
  const compact=Object.assign(new EventTarget(),{matches:true})
  const overview=guidePage(t,'docs/','',compact)
  assert.ok(overview.querySelector('main .docs-search'))
  const doc=guidePage(t,'docs/quick-start/','',compact)
  const button=doc.querySelector('.toc-toggle')
  const sheet=doc.getElementById('chapter-sheet')
  sheet.showModal=()=>{sheet.open=true}
  sheet.close=()=>{sheet.open=false}
  const toc=doc.querySelector('#guide-nav .guide-toc')
  assert.equal(button.textContent,'本页目录')
  assert.equal(button.childElementCount,0)
  button.click()
  assert.ok(sheet.open && sheet.contains(toc))
  assert.equal(toc.querySelectorAll('a').length,doc.querySelectorAll('main > h2').length)
  compact.matches=false
  compact.dispatchEvent(new Event('change'))
  assert.equal(sheet.open,false)
  assert.ok(doc.querySelector('#guide-nav').contains(toc))
  for(const page of [overview,doc]){
    assert.equal(page.querySelectorAll('.docs-search').length,1)
    assert.ok(page.querySelector('.guide-tools .docs-search'))
  }
})

test('public platform list, home links and studio match actual extension capabilities',async t=>{
  let receive,capabilities
  const noop={addListener(){}}
  const manifest=JSON.parse(file('extension/manifest.json'))
  globalThis.chrome={tabs:{onRemoved:noop,onUpdated:noop},windows:{onRemoved:noop},runtime:{
    getManifest:()=>manifest,onConnectExternal:noop,onMessage:noop,onMessageExternal:{addListener(fn){receive=fn}}
  }}
  t.after(()=>{delete globalThis.chrome})
  await import('../../extension/worker.js')
  receive({type:'capabilities'},{origin:'http://127.0.0.1:5176',frameId:0},reply=>{capabilities=reply})
  const doc=catalog(t)
  const home=new JSDOM(site('index.html'),{url:'https://example.org/'})
  t.after(()=>home.window.close())
  // The Aliyun and Xiaohongshu writers check the first-party session.
  // No extension-origin guest response should interrupt these deliveries.
  assert.deepEqual(capabilities.loginChecks,['juejin'])
  for(const id of ['aliyun','xiaohongshu','volcengine'])assert.ok(capabilities.reviewPlatforms.includes(id))
  const sender={origin:'http://127.0.0.1:5176',frameId:0}
  assert.equal(capabilities.cachedPictures,undefined)
  for(const type of ['deliveryStart','wechatStart']){
    const result=await new Promise(resolve=>receive({type,images:[{cachedHash:'a'.repeat(64),source:''}]},sender,resolve))
    assert.match(result.error,/内置编辑器/)
  }
  const responses=[new Response(null,{status:401}),new Response(null,{status:403}),Response.json({err_no:503,err_msg:'请重新登录'})]
  const reads=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    reads.push(url)
    assert.equal(options.redirect,'error')
    return responses.shift()
  })
  const check=platform=>new Promise(resolve=>receive({type:'checkLogin',platform},sender,resolve))
  for(const [id,required] of [['juejin',true],['xiaohongshu',false],['aliyun',false],['volcengine',false],['unknown',false],
    ['juejin',false],['juejin',false]]){
    assert.deepEqual(await check(id),{loginRequired:required})
  }
  for(const other of [{...sender,frameId:1},{...sender,origin:'http://127.0.0.1:5173'}]){
    assert.equal(receive({type:'checkLogin',platform:'juejin'},other,()=>assert.fail('wrong origin')),undefined)
  }
  assert.equal(reads.length,3)
  assert.ok(reads.every(url=>url==='https://api.juejin.cn/user_api/v1/user/get'))
  assert.deepEqual(capabilities.accountPlatforms.slice().sort(),Object.keys(targets).filter(id=>id!=='obsidian').sort())
  responses.push(Response.json({data:{user_id:'889988',name:'private'}}))
  const probe={type:'accountStatus',platform:'juejin'}
  assert.deepEqual(await new Promise(resolve=>receive(probe,sender,resolve)),{status:'in'})
  for(const other of [{...sender,frameId:1},{...sender,origin:'http://127.0.0.1:5173'}]){
    assert.equal(receive(probe,other,()=>assert.fail('wrong origin')),undefined)
  }
  assert.equal(reads.length,4)
  const active=[...doc.querySelectorAll('[data-kind=draft],[data-kind=document],[data-kind=local]')].map(el=>el.id).sort()
  assert.deepEqual(active,Object.keys(targets).sort())
  assert.deepEqual(active.filter(id=>id!=='obsidian'),[...capabilities.platforms].sort())
  assert.deepEqual(active.filter(id=>id!=='obsidian'),Object.keys(mockReceipts('coverage')).sort())
  const listed=platforms.map(([id])=>id).sort()
  assert.deepEqual([...doc.querySelectorAll('.catalog li')].map(el=>el.id).sort(),listed)
  assert.deepEqual([...home.window.document.querySelectorAll('.platform-group a')].map(a=>a.hash.slice(1)).sort(),listed)
  assert.deepEqual(listed.filter(id=>!active.includes(id)),[])
  assert.equal(capabilities.version,manifest.version)
  assert.equal(doc.querySelector('[data-extension-version]').textContent,manifest.version_name??manifest.version)
  assert.doesNotMatch(home.window.document.body.textContent,/待填写|即将上线|地址待配置/)
})

test('release version matches the editor, dependency lock, release badge and upgrade prompt',()=>{
  const {version,version_name:display}=JSON.parse(file('extension/manifest.json'))
  const studio=JSON.parse(file('studio/package.json'))
  const lock=JSON.parse(file('studio/package-lock.json'))
  assert.equal(display,version)
  assert.equal(studio.version,version)
  assert.equal(lock.version,studio.version)
  assert.equal(lock.packages[''].version,studio.version)
  assert.equal(JSON.parse(file('obsidian/manifest.json')).version,studio.version)
  const release='https://github.com/IvanCodesDev/Linkgo/releases/download/v'+version+'/linkgo-extension.zip'
  assert.equal(file('../README.md').split(release).length-1,2)
  assert.ok(file('../releases/'+version+'.md').includes(release))
  assert.ok(file('../README.md').includes('badge/LinkGo-'+encodeURIComponent(display)+'-'))
  assert.ok(file('../.github/ISSUE_TEMPLATE/beta.yml').includes('LinkGo '+display))
  assert.equal(extensionLabel(version),display)
  assert.equal(olderPackage(version),false)
  assert.equal(olderPackage('1.1'),true)
  assert.equal(olderPackage('1.0'),true)
  assert.equal(extensionLabel('1.0'),'1.0')
})

test('release pages share the current version and link to archived builds separately',t=>{
  const manifest=JSON.parse(file('extension/manifest.json'))
  const history=guidePage(t,'changelog/')
  const home=new JSDOM(site('index.html'))
  t.after(()=>home.window.close())
  const guides=['docs/','install/','docs/quick-start/','docs/editor/','docs/distribution/','docs/notion/','docs/obsidian/','platforms/','privacy/']
  for(const doc of [history,home.window.document,...guides.map(path=>guidePage(t,path))]){
    assert.deepEqual([...doc.querySelectorAll('[data-extension-version]')].map(el=>el.textContent),[manifest.version_name??manifest.version])
    assert.doesNotMatch(doc.body.textContent,/\bBeta\b|内测/i)
    assert.doesNotMatch(doc.body.textContent,/\b0\.\d+\.\d+\b/)
  }
  assert.ok(history.getElementById('history'))
  for(const path of ['','install/','docs/']){
    const page=path?guidePage(t,path):home.window.document
    assert.ok(page.querySelector('a[href$="changelog/#history"]'),path)
  }
  const versions=[...history.querySelectorAll('main > .release-entry')]
  const archived=readdirSync(new URL('../../../releases/',import.meta.url))
    .filter(name=>/^\d+\.\d+(?:\.\d+)?(?:-beta)?\.md$/.test(name))
    .map(name=>name.slice(0,-'.md'.length))
    .filter(tag=>olderPackage(tag.replace(/-beta$/,'')))
    .sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))
  assert.deepEqual(versions.map(h=>h.id),archived.map(tag=>'v'+tag))
  for(const heading of versions){
    const version=heading.id.slice(1).replace(/-beta$/,'')
    assert.equal(heading.textContent,version)
    const [notes,zip]=heading.nextElementSibling.querySelectorAll('a')
    assert.ok(history.querySelector('.guide-toc a[href="#'+heading.id+'"]'))
    const base='https://github.com/IvanCodesDev/Linkgo/'
    if(version==='1.1'){
      assert.match(notes.pathname,/\/commit\/[a-f0-9]{40}$/)
      assert.equal(zip.href,base+'raw/'+notes.pathname.split('/').at(-1)+'/apps/website/downloads/linkgo-extension.zip')
    }else{
      assert.equal(notes.href,base+'releases/tag/'+heading.id)
      assert.equal(zip.href,base+'releases/download/'+heading.id+'/linkgo-extension.zip')
    }
  }
})

test('release feature navigation covers the six topics and separates import sources from destinations',t=>{
  const history=guidePage(t,'changelog/')
  const topics=['import','editor','settings','destinations','delivery','library']
  assert.deepEqual([...history.querySelectorAll('.guide-toc .subchapter')].map(a=>a.hash).filter(hash=>!hash.startsWith('#v')),topics.map(id=>'#'+id))
  for(const id of topics)assert.equal(history.getElementById(id)?.tagName,'H3')
  const platforms=catalog(t)
  const list=history.querySelector('#destinations + ul').textContent
  const targets=platforms.querySelectorAll('[data-kind=draft],[data-kind=document],[data-kind=local]')
  assert.ok(history.getElementById('current').nextElementSibling.nextElementSibling.textContent.includes(targets.length+' 个分发目标'))
  for(const item of targets){
    const name=item.querySelector('strong').textContent
    assert.ok(list.includes(name),name)
  }
  assert.match(list,/Obsidian/)
})

test('Notion and Obsidian delivery guides are separate from import and reachable from the index, directory and chapters',t=>{
  const index=guidePage(t,'docs/')
  const platforms=guidePage(t,'platforms/')
  for(const id of ['notion','obsidian']){
    const guide=guidePage(t,'docs/'+id+'/')
    const hash='#'+id+'-delivery'
    const heading=guide.querySelector('main h2'+hash)
    assert.ok(heading)
    assert.ok(heading.nextElementSibling.nextElementSibling.querySelectorAll('li').length>=4)
    assert.equal(guide.querySelector('.guide-toc a[href="'+hash+'"]').textContent,heading.textContent)
    const url=new URL('/docs/'+id+'/'+hash,guide.defaultView.location).href
    assert.equal(index.querySelector('.guide-links a[href="'+id+'/"]').href,guide.defaultView.location.href)
    assert.equal(platforms.querySelector('#'+id+' a[href$="'+hash+'"]').href,url)
  }
})

test('release guide search links to startup, export and release notes by section',async t=>{
  const doc=guidePage(t,'docs/')
  const win=doc.defaultView
  win.fetch=async url=>new Response(site(url.pathname.slice(1)+'index.html'))
  const input=doc.querySelector('.docs-search input')
  input.focus()
  for(const [query,path,hash] of [
    ['start.cmd','install/','studio'],
    ['Typora','docs/editor/','export'],
    ['父页面链接','docs/notion/','notion-delivery'],
    ['仓库根目录','docs/obsidian/','obsidian-delivery'],
    ['FIGCAPTION','docs/distribution/','zhihu'],
    ['分发、核对与重试','changelog/','delivery'],
    ['稿件管理','changelog/','v1.0-beta'],
    ['1.1.1','changelog/','v1.1.1-beta']
  ]){
    input.value=query
    input.dispatchEvent(new win.Event('input'))
    const target=guidePage(t,path).getElementById(hash)
    assert.ok(target?.matches('h2,h3'))
    const href=new URL('/'+path+'#'+hash,win.location).href
    await t.waitFor(()=>assert.ok([...doc.querySelectorAll('#guide-results a')].some(a=>a.href===href),query))
  }
})

test('Zhihu draft recovery is linked from the manual, install guide, platform entry and release notes',t=>{
  const guide=guidePage(t,'docs/distribution/')
  const destination=guide.defaultView.location.href+'#zhihu'
  assert.equal(guide.querySelector('.guide-toc a[href="#zhihu"]').textContent,guide.getElementById('zhihu').textContent)
  for(const section of ['docs/','install/','platforms/','changelog/']){
    const doc=guidePage(t,section)
    assert.ok([...doc.querySelectorAll('main a')].some(a=>a.href===destination),section)
  }
  const steps=guide.querySelector('#zhihu + p + ol')
  assert.match(steps.textContent,/核对分发结果/)
  assert.match(steps.textContent,/不会再次粘贴正文或新建草稿/)
  assert.match(steps.nextElementSibling.textContent,/没有记录草稿地址/)
})

test('platform directory filters, searches aliases, handles empty results and resets pagination',t=>{
  const doc=catalog(t)
  assert.equal(visible(doc).length,20)
  doc.querySelector('#next').click()
  assert.ok(visible(doc).includes('yuque'))
  assert.equal(doc.activeElement.id,visible(doc)[0])
  doc.querySelector('[data-filter=source]').click()
  assert.deepEqual(visible(doc),['wechat','csdn','notion'])
  assert.equal(doc.querySelector('.pager').hidden,true)
  doc.querySelector('[data-filter=local]').click()
  assert.deepEqual(visible(doc),['obsidian'])
  doc.querySelector('[data-filter=document]').click()
  assert.deepEqual(visible(doc),['feishu','yuque','notion','dingtalk','tencentdocs'])
  const search=doc.querySelector('#filters input')
  search.value='b站'
  search.dispatchEvent(new doc.defaultView.Event('input'))
  assert.equal(visible(doc).length,0)
  assert.match(doc.querySelector('[role=status]').textContent,/没有匹配/)
  doc.querySelector('[data-filter=all]').click()
  assert.deepEqual(visible(doc),['bilibili'])
})
test('cloud drives stay searchable by paste import and legacy document anchors',t=>{
  const doc=catalog(t,'#tencent-docs')
  assert.ok(visible(doc).includes('tencentdocs'))
  doc.querySelector('[data-filter=paste]').click()
  assert.deepEqual(visible(doc),['dingtalk','tencentdocs'])
  const search=doc.querySelector('#filters input')
  for(const [id,name] of [['dingtalk','钉钉文档'],['tencentdocs','腾讯文档']]){
    search.value=name
    search.dispatchEvent(new doc.defaultView.Event('input'))
    assert.deepEqual(visible(doc),[id])
    const item=doc.getElementById(id)
    assert.equal(item.querySelector('small').textContent,'云文档 · 粘贴导入')
    assert.match(item.querySelector('span').textContent,/保存到个人.*粘贴到 LinkGo 文章编辑器/)
    assert.equal(item.dataset.kind,'document')
    assert.ok(platforms.some(([key])=>key===id))
  }
})
test('direct platform links reveal targets beyond the first page',t=>{
  const doc=catalog(t,'#yuque')
  assert.ok(visible(doc).includes('yuque'))
  doc.querySelector('#prev').click()
  assert.ok(visible(doc).includes('wechat'))
})

test('home reserves the title size and defers offscreen images without depending on scripts',t=>{
  const dom=new JSDOM(site('index.html'))
  t.after(()=>dom.window.close())
  const doc=dom.window.document
  const lead=doc.querySelector('h1 img')
  assert.equal(lead.getAttribute('fetchpriority'),'high')
  assert.notEqual(lead.getAttribute('loading'),'lazy')
  for(const img of doc.images){
    assert.ok(img.getAttribute('src'))
    if(img!==lead)assert.equal(img.getAttribute('loading'),'lazy',img.src)
    if(img.alt)assert.ok(img.width>0&&img.height>0,img.src)
  }
  assert.equal(doc.querySelectorAll('.creator-art img[loading=lazy]').length,3)
})

test('mobile navigation supports touch dismissal, keyboard focus and leaving the menu',t=>{
  const dom=new JSDOM(site('index.html'),{runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {window}=dom,doc=window.document
  window.matchMedia=()=>new window.EventTarget()
  window.ResizeObserver=class{observe(){}}
  window.eval(site('home.js'))
  const toggle=doc.querySelector('.menu-toggle')
  const menu=doc.getElementById(toggle.getAttribute('aria-controls'))
  const first=menu.querySelector('a')
  const open=()=>toggle.getAttribute('aria-expanded')==='true'
  toggle.dispatchEvent(new window.MouseEvent('click',{bubbles:true,detail:1}))
  assert.ok(open())
  assert.notEqual(doc.activeElement,first)
  menu.click()
  assert.ok(open())
  doc.body.click()
  assert.ok(!open())
  toggle.click()
  assert.equal(doc.activeElement,first)
  doc.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape'}))
  assert.ok(!open())
  assert.equal(doc.activeElement,toggle)
  toggle.click()
  doc.querySelector('header .repo').focus()
  assert.ok(!open())
})

test('mobile platform groups expose counts, toggle independently and restore the desktop tree',t=>{
  const dom=new JSDOM(site('index.html'),{runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {window}=dom,doc=window.document
  const mobile=new window.EventTarget()
  mobile.matches=true
  window.matchMedia=query=>query.includes('max-width')?mobile:new window.EventTarget()
  window.ResizeObserver=class{observe(){}}
  const groups=[...doc.querySelectorAll('.platform-group')]
  const expanded=()=>groups.map(group=>!group.querySelector('ul').hidden)
  assert.ok(expanded().every(Boolean))
  window.eval(site('home.js'))
  assert.deepEqual(expanded(),[true,false,false,false])
  for(const group of groups){
    const button=group.querySelector('h3 button')
    const list=group.querySelector('ul')
    assert.equal(button.getAttribute('aria-controls'),list.id)
    assert.equal(button.textContent,String(list.children.length))
    assert.equal(button.getAttribute('aria-expanded'),String(!list.hidden))
  }
  groups[2].querySelector('button').click()
  assert.deepEqual(expanded(),[true,false,true,false])
  groups[0].querySelector('button').click()
  assert.deepEqual(expanded(),[false,false,true,false])
  mobile.matches=false
  mobile.dispatchEvent(new window.Event('change'))
  assert.ok(expanded().every(Boolean))
  assert.equal(doc.querySelectorAll('.platform-group button').length,0)
  mobile.matches=true
  mobile.dispatchEvent(new window.Event('change'))
  assert.deepEqual(expanded(),[false,false,true,false])
})

test('scrolling into the footer keeps the last section active',t=>{
  const dom=new JSDOM(site('index.html'),{runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {window}=dom,doc=window.document
  window.matchMedia=()=>new window.EventTarget()
  window.ResizeObserver=class{observe(){}}
  Object.defineProperty(doc.documentElement,'scrollHeight',{value:6000})
  doc.querySelectorAll('main section').forEach((section,i)=>{
    section.getBoundingClientRect=()=>({top:900*i-window.scrollY})
  })
  window.eval(site('home.js'))
  window.scrollY=4500
  window.dispatchEvent(new window.Event('scroll'))
  assert.equal(doc.querySelector('nav [aria-current]').hash,'#how-to')
})

test('home pauses offscreen animations and coalesces pointer updates, including leave before paint',t=>{
  const dom=new JSDOM(site('index.html'),{runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {window}=dom,doc=window.document
  let notify,frame
  const observed=[]
  window.IntersectionObserver=class{
    constructor(callback){notify=callback}
    observe(el){observed.push(el)}
  }
  window.ResizeObserver=class{observe(){}}
  window.matchMedia=()=>({matches:false,addEventListener(){}})
  window.requestAnimationFrame=fn=>{assert.equal(frame,undefined);frame=fn;return 0}
  window.cancelAnimationFrame=id=>{assert.equal(id,0);frame=undefined}
  window.eval(site('home.js'))
  const scene=doc.querySelector('.illustration')
  const pupils=scene.querySelector('.pupils')
  assert.deepEqual(observed,[scene,...doc.querySelectorAll('.scene-demo')])
  for(const isIntersecting of [false,true]){
    notify([{target:scene,isIntersecting}])
    assert.equal(scene.classList.contains('offscreen'),!isIntersecting)
  }
  scene.getBoundingClientRect=()=>({left:0,top:0,width:100,height:100})
  const move=clientX=>scene.dispatchEvent(new window.MouseEvent('pointermove',{clientX,clientY:20}))
  move(10)
  move(90)
  frame()
  frame=undefined
  assert.equal(pupils.style.transform,'translate(2px,0px)')
  move(50)
  scene.dispatchEvent(new window.Event('pointerleave'))
  assert.equal(frame,undefined)
  assert.equal(pupils.style.transform,'')
})


test('standalone editor uses internal messages, isolates host frames and links to the online guide',async t=>{
  const {version}=JSON.parse(file('extension/manifest.json'))
  const id='egkcbefkcbmbenjgccnggaadcpfejplj'
  const origin='chrome-extension://'+id
  const editor={id,origin,frameId:0,tab:{id:7},url:origin+'/index.html#editor'}
  const noop={addListener(){}}
  let receive,external,connect,tab
  const session={}
  globalThis.chrome={tabs:{onRemoved:noop,onUpdated:noop,create:async()=>editor.tab,update:async(_,args)=>{tab=args}},
    storage:{session:{get:async()=>session,set:async data=>Object.assign(session,data),remove:async()=>{}}},
    windows:{onRemoved:noop},runtime:{
      id,getURL:path=>origin+'/'+path,getManifest:()=>({options_page:'index.html',version}),
      onConnectExternal:noop,onConnect:{addListener(fn){connect=fn}},
      onMessage:{addListener(fn){receive=fn}},onMessageExternal:{addListener(fn){external=fn}}
    }}
  t.after(()=>{delete globalThis.chrome})
  await import('../../extension/worker.js?standalone')
  const {openImport,lastStudio}=await import('../../extension/sourceTransfer.js')
  assert.equal(await lastStudio(),origin)
  const ticket=await openImport({title:'本机导入'})
  assert.equal(tab.url,origin+'/index.html#import/'+ticket)
  const result=await new Promise(resolve=>receive({type:'readArticle',ticket},editor,resolve))
  assert.equal(result.article.title,'本机导入')
  const probe={type:'capabilities'}
  receive(probe,editor,reply=>{
    assert.equal(reply.version,version)
    assert.ok(reply.platforms.includes('csdn'))
  })
  external(probe,editor,()=>assert.fail('internal origin passed external gate'))
  for(const patch of [{id:'other'},{frameId:1},{tab:null},{url:origin+'/popup.html'},{origin:'https://www.notion.so'}]){
    const sender={...editor,...patch}
    receive(probe,sender,()=>assert.fail('non-editor received capabilities'))
    let closed=false
    connect({sender,name:'linkgo-delivery',disconnect(){closed=true}})
    assert.ok(closed)
  }
  const popup=new JSDOM(file('extension/popup.html'))
  t.after(()=>popup.window.close())
  assert.deepEqual([...popup.window.document.querySelectorAll('nav a')].map(a=>a.getAttribute('href')),
    ['index.html','https://ivancodesdev.github.io/Linkgo/docs/','https://ivancodesdev.github.io/Linkgo/'])
})

test('cover tutorial shows the platform menu and both crop formats, with zoomable annotated images',t=>{
  const doc=guidePage(t,'docs/distribution/')
  assert.ok(doc.querySelector('.guide-toc a[href="#cover-crop"]'))
  const screenshots=[]
  for(let el=doc.getElementById('cover-crop').nextElementSibling;el&&el.tagName!=='H2';el=el.nextElementSibling){
    if(!el.matches('figure.guide-shot'))continue
    const link=el.querySelector('a')
    const img=link.querySelector('img')
    assert.equal(link.href,img.src)
    assert.ok(img.alt&&link.querySelector('svg.shot-notes'))
    screenshots.push(img.src.split('/').pop())
  }
  assert.deepEqual(screenshots,['menu','crop','portrait'].map(id=>'dispatch-cover-'+id+'.png'))
  for(const path of ['docs/','docs/editor/','docs/quick-start/','changelog/']){
    assert.ok(guidePage(t,path).querySelector('a[href$="distribution/#cover-crop"]'))
  }
})
