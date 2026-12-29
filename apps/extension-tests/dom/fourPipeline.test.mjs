// Exercise Studio, the durable queue, the real serializable adapters and
// simulated site editors together. No browser profile, credentials or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire,registerHooks} from 'node:module'
import {JSDOM} from 'jsdom'
import {IDBFactory} from 'fake-indexeddb'
import {page,browser} from './draftHarness.mjs'
import {drivePage,driveFolders,driveDocument,dingDocumentAddress} from '../../extension/driveDocument.js'
import {communityPost,postPage} from '../../extension/communityPost.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'

const requireStudio=createRequire(new URL('../../studio/package.json',import.meta.url))
const {unzipSync,strFromU8}=requireStudio('fflate')
const title='How can I preserve empty cells in an array of samples?'
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const uuid='49b7200d-f11c-493a-8153-d121ffcdbfbf'
const end='Last sample 16 ∙ END 终点'
const cells=Array.from({length:16},(_,i)=>[
  '#'.repeat(1+i%6)+' Section '+(i+1),
  'For $x_i$ I tried **filtering empty samples**. Is it safe to keep \x60zero\x60? [Data](https://example.org/notes) 复查中文、emoji 🌱。',
  i===3?'[see ![four](https://example.org/4.png) in context](https://example.org/data)':i===7?'![eight](https://example.org/8.png?token=hidden)':
    '!['+(i+1)+'](/_linkgo/files/image/'+(1000+i%13)+')',
  ['~~~python\nfor v in readings:\n    if v is not None:\n        print(v, "a < b")\n~~~',
    '| Name | Value |\n| --- | ---: |\n| 甲 | 12 |\n| 乙 | 0 |',
    '1. Prepare samples\n   - Subset\n2. Keep zeros',
    '> The last row is empty.\n>\n> Compare it to a zero value.'][i%4]
].join('\n\n'))
const markdown=[...cells,'$$\n\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n}x_i\n$$',end].join('\n\n')

function driveFixture(t,platform){
  const ding=platform==='dingtalk'
  const address=ding?'https://alidocs.dingtalk.com/i/nodes/TestFile110':'https://docs.qq.com/doc/TestFile120'
  const state={written:0,reopened:0,address}
  return {state,mount(url){
    if(url===address){
      state.reopened++
      const view=page(t,url,'<main contenteditable="true"></main>')
      view.doc.title=title.replace('?','_')+' · '+(ding?'钉钉文档':'腾讯文档')
      const body=view.doc.querySelector('main')
      if(state.nodes){
        for(const part of state.nodes){
          if(typeof part==='string')body.append(part)
          else if(part?.href){
            const a=view.doc.createElement('a')
            a.setAttribute('href',part.href)
            a.textContent=part.text
            body.append(a)
          }else{
            const image=view.doc.createElement('img')
            Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:320}})
            body.append(image)
          }
        }
      }else body.textContent=state.text
      return view
    }
    const name=title.replace('?','_')
    const menu=ding?'<button>我的文档</button><p>上传至：测试账号 / 我的文档</p><li role="menuitem">导入为在线文档</li>':
      '<a href="/desktop/mydoc">云盘</a><p>保存至：腾讯文档 / 云盘</p>'
    const view=page(t,url,'<header>'+(ding?'钉钉文档\n':'')+'<span class="user-name">测试账号</span>\n'+
      (!ding?'微信登录\n':'')+'<img alt="头像" src="https://example.org/1?t=1"></header><main></main><button>上传</button>'+
      menu+'<button id="choose">选择文件</button><input type="file" accept=".docx">')
    const {doc}=view
    const field=doc.querySelector('input')
    Object.defineProperty(field,'files',{writable:true,value:[]})
    doc.querySelector('#choose').onclick=()=>field.click()
    function render(){
      doc.querySelector('img').src='https://example.org/1?t=2'
      const main=doc.querySelector('main')
      main.innerHTML=ding?'<button><span>'+name+'</span></button>':'<li><a href="'+address+'"><span>'+name+'</span></a><span>我</span></li>'
      if(ding)main.querySelector('button').onclick=()=>view.w.open(address)
    }
    if(state.written)render()
    field.onchange=()=>{
      state.written++
      state.filename=field.files[0].name
      state.size=field.files[0].size
      render()
    }
    return view
  }}
}

function postFixture(t,platform){
  const reddit=platform==='reddit'
  const address=reddit?'https://www.reddit.com/r/sample/submit/?draft='+uuid:'https://stackoverflow.com/questions/ask'
  const state={written:0,reopened:0,published:0,address}
  return {state,mount(url){
    const view=page(t,url,reddit?
      '<input name="title"><div data-lexical-editor contenteditable="true"></div><button id="expand-user-drawer-button">Profile</button>'+
      '<a href="/user/someuser/">View Profile</a><button id="inner-save-draft-button">Save draft</button><button id="drawer">Drafts</button><button id="publish">Post</button>':
      '<input id="post-title-input"><textarea id="wmd-input"></textarea><button id="publish">Post your question</button>')
    const {doc}=view
    const heading=doc.querySelector('input'),body=doc.querySelector('textarea,div')
    doc.querySelector('#publish').onclick=()=>state.published++
    const save=()=>{
      state.written++
      state.title=heading.value
      state.content=reddit?body.innerHTML:body.value
    }
    const reopen=()=>{
      state.reopened++
      heading.value=state.title
      if(reddit){
        view.w.history.replaceState({},'',address)
        body.innerHTML=state.content
      }else body.value=state.content
    }
    if(reddit){
      body.onpaste=e=>{e.preventDefault();body.innerHTML=e.clipboardData.getData('text/html')}
      doc.querySelector('#inner-save-draft-button').onclick=save
      doc.querySelector('#drawer').onclick=()=>{
        if(!state.written)return
        doc.body.insertAdjacentHTML('beforeend','<section role="dialog"><button id="open"><span>'+state.title+'</span></button></section>')
        doc.querySelector('#open').onclick=reopen
      }
    }else{
      if(state.written)reopen()
      body.oninput=save
    }
    return view
  }}
}

test('complex Studio snapshot -> extension -> simulated editors -> receipts after a lost acknowledgement',async t=>{
  const dom=new JSDOM('',{url:'http://127.0.0.1:5176/',pretendToBeVisual:true})
  const hooks=registerHooks({resolve(name,ctx,next){
    if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
    return next(name,ctx)
  }})
  t.after(()=>{dom.window.close();hooks.deregister()})
  for(const key of ['window','document','location','CustomEvent','NodeFilter','Node','HTMLElement','Element','DOMParser'])
    globalThis[key]=dom.window[key]
  globalThis.indexedDB=new IDBFactory()
  globalThis.createImageBitmap=async()=>({width:1,height:1,close(){}})
  const fetchData=globalThis.fetch
  t.mock.method(globalThis,'fetch',(url,...args)=>{
    assert.match(String(url),/^data:image\//)
    return fetchData(url,...args)
  })
  const {renderMarkdown,renderDraftBody}=await import('../../studio/src/markdown.ts')
  const {deliver,taskImages,taskBodies}=await import('../../studio/src/sendDraft.ts')
  const {inspectArticle}=await import('../../studio/src/preflight.ts')
  const {inspectConversions,inspectionFor}=await import('../../studio/src/deliveryCompatibility.ts')
  const {deliveryCorrection}=await import('../../studio/src/correctionHints.ts')
  const {deliverySnapshot}=await import('../../studio/src/deliverySnapshot.ts')
  const {readTasks,saveTask}=await import('../../studio/src/tasks.ts')
  const targets=['tencentdocs','dingtalk','reddit','stackoverflow']
  for(const stage of ['normal','saved','uploaded'])for(const platform of stage==='uploaded'?targets.slice(0,2):targets)
    await t.test(platform+' '+stage,async t=>{
    const interrupted=stage!=='normal',beforeId=stage==='uploaded'
    const drive=platform==='tencentdocs'||platform==='dingtalk'
    const {state,mount}=drive?driveFixture(t,platform):postFixture(t,platform)
    const views=new Map()
    const {tabs,storage}=browser(t,async({action,current,func,input,platform:arg})=>{
      if(views.get(current.id)?.url!==current.url)views.set(current.id,{url:current.url,view:mount(current.url)})
      const {view}=views.get(current.id)
      if(func===dingDocumentAddress)return view.run(func)(arg)
      assert.equal(func,drive?drivePage:postPage)
      if(action==='import'){
        const files=unzipSync(Buffer.from(input.word,'base64'))
        const xml=strFromU8(files['word/document.xml'])
        state.bytes=Buffer.from(input.word,'base64').length
        const source=new DOMParser().parseFromString(xml,'application/xml')
        state.text=source.documentElement.textContent
        // On recovery, rebuild the simulated editor from actual DOCX part
        // order. The comparison must still work without original image URLs.
        state.tables=source.getElementsByTagName('w:tbl').length
        // An XML drawing without a resolvable local relationship is a
        // broken picture. Check each use, including repeats of one file.
        const rels=new DOMParser().parseFromString(strFromU8(files['word/_rels/document.xml.rels']),'application/xml')
        const byId=new Map([...rels.getElementsByTagName('Relationship')].map(node=>[node.getAttribute('Id'),node]))
        if(interrupted)state.nodes=Array.from(source.getElementsByTagName('*'))
          .filter(el=>el.localName==='drawing'||el.localName==='t')
          .map(el=>{
            if(el.localName==='drawing')return null
            let owner=el.parentElement
            while(owner&&owner.localName!=='hyperlink')owner=owner.parentElement
            const href=owner&&byId.get(owner.getAttribute('r:id'))?.getAttribute('Target')
            return href?{href,text:el.textContent}:el.textContent
          })
        const drawings=[...source.getElementsByTagName('w:drawing')]
        state.images=drawings.length
        state.order=drawings.map(node=>{
          const ref=node.getElementsByTagName('a:blip')[0]
          const info=byId.get(ref.getAttribute('r:embed'))
          assert.ok(info)
          assert.match(info.getAttribute('Type'),/\/image$/)
          assert.notEqual(info.getAttribute('TargetMode'),'External')
          const file=info.getAttribute('Target')
          assert.match(file,/^media\/[^/]+\.png$/)
          assert.deepEqual([...files['word/'+file].slice(0,8)],[137,80,78,71,13,10,26,10])
          return node.getElementsByTagName('wp:docPr')[0].getAttribute('descr')
        })
        assert.doesNotMatch(xml,/linkgoasset|_linkgo\/files|token=hidden/)
        const cells=[...source.getElementsByTagName('w:tbl')].map(table=>
          [...table.getElementsByTagName('w:tr')].map(row=>[...row.getElementsByTagName('w:tc')].map(cell=>cell.textContent)))
        for(const rows of cells)assert.deepEqual(rows,[['Name','Value'],['甲','12'],['乙','0']])
        state.headings=[...source.getElementsByTagName('w:pStyle')].filter(n=>/Heading[1-6]/.test(n.getAttribute('w:val'))).length
      }
      const response=await view.call(action,input)
      // The file has been accepted but no directory ID is available.
      // Reconstruct the document from the original DOCX on readback.
      if(beforeId&&action==='import'&&response.sent)throw Error('interrupted after choosing a file')
      return response
    },true)
    const id='pipeline-'+platform+'-'+stage
    const article={id,title,body:renderMarkdown(markdown,new Map()),markdown,targets:[platform],cover:'/_linkgo/files/image/2000'}
    if(drive){
      const picker=await driveFolders(platform,title)
      article.destinations={[platform]:{account:picker.account,id:'personal-drive'}}
    }else if(platform==='reddit')article.destinations={reddit:{id:'sample',account:'',label:'r/sample'}}
    const realAdapter=drive?driveDocument:communityPost
    const adapter=async(message,...args)=>{
      const result=await realAdapter(message,...args)
      if(interrupted&&!message.verifyOnly)throw Object.assign(Error('interrupted after save'),{needsCheck:true})
      return result
    }
    const sent=[]
    window.chrome={runtime:{sendMessage(_,message,reply){
      if(message.type==='capabilities')return reply({platforms:[platform],deliveryJobs:true,quietDelivery:true})
      if(message.type==='deliveryStart'){
        sent.push(message)
        return startDelivery(structuredClone(message),location.origin,adapter,{waitForResult:true})
          .then(()=>reply(),err=>reply({error:err.message}))
      }
      assert.equal(message.type,'deliveryStatus')
      return deliveryStatus(message,location.origin).then(reply)
    }}}
    const prepare=taskBodies(article)
    const before=await inspectConversions(article,inspectArticle(article,[platform]),inspectionFor(article,prepare),new AbortController().signal)
    assert.deepEqual(before.blocked,[])
    assert.equal(sent.length,0)
    assert.equal((await readTasks(id)).length,0)
    const prediction=before.compatibility.platforms[platform]
    const task={id,created:Date.now(),article}
    await saveTask(task)
    await deliver(task,platform,{},taskImages(async()=>png),prepare)
    if(interrupted){
      const [uncertain]=await readTasks(id)
      assert.equal(uncertain[platform]?.state,'error',JSON.stringify(uncertain[platform]))
      assert.doesNotMatch(JSON.stringify(storage),/example\.org|data:image|token=hidden|Last sample|linkgoasset|Name.*Value|甲/)
      if(beforeId){
        assert.equal(state.written,1)
        assert.equal(state.reopened,0)
        const original=state.nodes
        state.nodes=['同名但不同的另一份正文']
        await deliver(uncertain,platform,{mode:'verify'},()=>assert.fail('must not read local images'))
        const [candidate]=await readTasks(id)
        assert.equal(candidate[platform].state,'error')
        assert.match(candidate[platform].message,/同名.*正文/)
        assert.doesNotMatch(JSON.stringify(storage),/receiptId|同名但不同的另一份正文/)
        state.nodes=original
      }
      const [current]=await readTasks(id)
      await deliver(current,platform,{mode:'verify'},()=>assert.fail('must not reload the original files'))
      assert.equal(sent[1]?.verifyOnly,true)
      assert.equal(sent[1]?.word,undefined)
      assert.deepEqual(sent[1]?.images,[])
      assert.doesNotMatch(JSON.stringify(sent[1]),/data:image|token=hidden|\/_linkgo\/files/)
    }
    const [back]=await readTasks(id)
    const result=back[platform]
    assert.equal(result?.state,'created',JSON.stringify(result))
    assert.equal(result.url.split('#')[0],state.address)
    assert.deepEqual(result.integrity,drive?{platform,version:1,title:'match',body:'text',...(interrupted?{images:'loaded',imagePositions:'match',links:'match'}:{})}:platform==='reddit'?
      {platform,version:1,title:'match',body:'text',images:'links',picturePlan:'ppppl'+'p'.repeat(12),tables:'cells',code:'text'}:
      {platform,version:1,title:'match',body:'markdown',images:'links',picturePlan:'ppppl'+'p'.repeat(12),tables:'source',formulas:'source',code:'source'})
    assert.equal(sent.length,beforeId?3:interrupted?2:1)
    assert.equal(state.written,1)
    const snapshot=deliverySnapshot(renderDraftBody(back.article))
    assert.match(snapshot.summary,/16 处配图 · 4 张表格 · 17 处公式 · 4 段代码/)
    assert.equal(snapshot.summary,before.compatibility.summary)
    const correction=deliveryCorrection(back,platform)
    assert.doesNotMatch(JSON.stringify(correction??{}),/https|example|token=|private|sample|END|_linkgo|TestFile|draft=|\bSection\b/)
    if(drive){
      assert.equal(correction,undefined)
      assert.ok(!prediction.some(n=>n.tone==='repair'))
      assert.match(prediction.find(n=>n.label==='配图').value,/16 处随 Word/)
      for(const message of sent){
        assert.equal(message.driveHint.pictures,18)
        assert.ok(message.driveHint.characters>100)
        assert.deepEqual(Object.keys(message.driveHint).sort(),['characters','pictures'])
        if(message.verifyOnly)assert.doesNotMatch(message.html,/example\.org|href=/)
        else assert.ok(message.html.includes('href="https://example.org/notes"'))
        assert.equal(message.html.match(/data-lg-link="[0-9a-f]{64}"/g)?.length,17)
      }
      assert.doesNotMatch(JSON.stringify(result.integrity),/data-lg-link|[0-9a-f]{64}/)
    }else{
      assert.equal(correction.missingPictures,true)
      assert.equal(correction.review.label,'配图')
      const repairs=prediction.filter(n=>n.tone==='repair')
      assert.equal(repairs.length,2)
      for(const note of repairs)assert.ok(correction.hint.includes(note.value),note.value)
      assert.match(correction.hint,/待补配图 2–4、6–17，1 处保留为链接/)
      assert.match(correction.hint,/待补配图 1（封面）/)
    }
    assert.ok(state.reopened>=1)
    assert.equal(tabs.size,1)
    assert.equal(back.article.markdown,markdown)
    assert.doesNotMatch(JSON.stringify(storage),/example\.org|data:image|token=hidden|Last sample|linkgoasset/)
    if(drive){
      assert.equal(state.filename,title.replace('?','_')+'.docx')
      assert.equal(state.bytes,state.size)
      assert.equal(state.tables,4)
      assert.ok(state.images>=18)
      const labels=['文章封面',...Array.from({length:16},(_,i)=>i===3?'four':i===7?'eight':String(i+1))]
      assert.deepEqual(state.order.filter(label=>labels.includes(label)),labels)
      t.diagnostic(platform+' checked '+state.images+' DOCX picture references and '+state.tables+' complete tables')
      assert.equal(state.headings,16)
      assert.ok(state.text.endsWith(end))
      assert.equal(state.text.match(/        print/g)?.length,4)
      assert.equal((await driveFolders(platform,title)).duplicate,true)
      assert.equal((await driveFolders(platform,title,true)).existingUrl,state.address)
    }else{
      assert.equal(state.title,title)
      assert.equal(state.published,0)
      const parsed=platform==='reddit'?new DOMParser().parseFromString(state.content,'text/html'):null
      const text=parsed?parsed.body.textContent:state.content
      assert.ok(text.trim().endsWith(end))
      assert.equal(text.match(/        print/g)?.length,4)
      if(parsed){
        assert.equal(parsed.querySelectorAll('pre').length,4)
        assert.equal(parsed.querySelectorAll('table').length,4)
        assert.equal(parsed.querySelectorAll('h1,h2,h3,h4,h5,h6').length,16)
      }else{
        assert.equal(text.match(/~~~python/g)?.length,4)
        assert.equal(text.match(/^#{1,6} Section /gm)?.length,16)
      }
      assert.equal(state.content.match(/〔待补配图 /g)?.length,16)
      assert.match(state.content,/https:\/\/example.org\/4\.png/)
      assert.match(state.content,/https:\/\/example.org\/data/)
      if(parsed){
        assert.equal(parsed.querySelector('a[href="https://example.org/4.png"]').textContent,'查看配图 5')
        assert.equal(parsed.querySelector('a[href="https://example.org/data"]').textContent,'see 配图 5 in context')
      }else assert.ok(state.content.includes('[see 配图 5 in context](https://example.org/data) [查看配图 5](<https://example.org/4.png>)'))
      assert.doesNotMatch(state.content,/token=hidden|linkgoasset|\/_linkgo\/files|data:image/)
      assert.ok(state.content.includes('\\frac{1}{n}'))
    }
    // Even a stale retry from a second tab cannot write the task again.
    await startDelivery({...sent[0],attempt:'second'},location.origin,adapter,{waitForResult:true})
    assert.equal((await deliveryStatus(sent[0],location.origin)).result.url,result.url)
    assert.equal(state.written,1)
  })
})
