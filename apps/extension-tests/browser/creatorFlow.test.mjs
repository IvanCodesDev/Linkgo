import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'

const title='长文图文核对'
const href='https://example.org/guide?part=7'
function composer(x,path,redirect,batch,previous){
  // A local stand-in for each native paste handler. The binary file itself
  // determines the picture ID. Do not use filenames or marker text as proof.
  history.replaceState(null,'',x||previous?path:'/creator-micro/content/post/article?type=new')
  document.body.innerHTML='<main><textarea placeholder="'+(x?'Add a title':'请输入文章标题')+'"></textarea>'+
    '<div class="ProseMirror" contenteditable="true" aria-label="Article body"></div>'+
    (x?'<span role="status">Saved</span>':'<button id="save">暂存离开</button>')+
    '<button id="publish">发布</button></main>'
  const input=document.querySelector('textarea'),editor=document.querySelector('[contenteditable]')
  if(batch)document.body.insertAdjacentHTML('afterbegin',batch)
  if(previous){
    input.value=previous.title
    editor.innerHTML=previous.html
  }
  const post=(path,data)=>fetch(path,{method:'POST',body:data}).then(r=>r.json())
  const save=async()=>{
    await post('/save',JSON.stringify({title:input.value,html:editor.innerHTML}))
    if(!x&&redirect){location.replace('/creator-micro/content/upload?saved=1');return}
    document.querySelector('main').insertAdjacentHTML('beforeend','<span role="alert">暂存成功</span>')
  }
  document.querySelector('#publish').onclick=()=>post('/publish')
  if(!x)document.querySelector('#save').onclick=save
  editor.addEventListener('paste',async event=>{
    event.preventDefault()
    const file=event.clipboardData.files[0]
    if(!file){
      const markup=event.clipboardData.getData('text/html')
      await post('/text',markup)
      if(!x)history.replaceState(null,'',path)
      editor.innerHTML=markup
      return
    }
    const anchor=window.getSelection().getRangeAt(0).startContainer
    const block=(anchor.nodeType===1?anchor:anchor.parentElement).closest('p,h1,h2')
    const {src}=await post('/picture',file)
    const photo=document.createElement('figure')
    photo.setAttribute('contenteditable','false')
    photo.innerHTML='<img alt="图片描述" src="'+src+'">'+
      (x?'<button aria-label="Remove media"></button>':'<span id="dy-editor-image-des-'+src.slice(7,8)+'"></span>')
    if(!block)editor.append(photo)
    else if(x)block.after(photo)
    else block.before(photo)
    if(batch)await post('/partial',JSON.stringify({title:input.value,html:editor.innerHTML}))
    if(x&&editor.querySelectorAll('figure').length===(batch?7:2))await save()
  })
}

function site(platform,log,options){
  const x=platform==='x',list=x?'/compose/articles':'/creator-micro/content/upload'
  const path=x?list+'/edit/1777573524188812098':'/creator-micro/content/post/article?creation_id=local-287'
  const origin=x?'https://x.com':'https://creator.douyin.com'
  const entry=x?path:'/creator-micro/content/post/article?type=new'
  const profile=options.batch?(x?'<header><a data-testid="AppTabBar_Profile_Link" href="/author">Profile</a></header>':
    '<header><a aria-label="个人主页" href="https://www.douyin.com/user/author">个人主页</a></header>'):''
  const render=previous=>'('+composer.toString()+')(...'+JSON.stringify([x,path,!!options.redirect,profile,previous]).replaceAll('<','\\u003c')+')'
  const mount=render()
  return {origin,pages:url=>{
    if(url.pathname===list&&url.searchParams.has('saved'))return '<main>草稿箱</main>'
    if(url.pathname===list)return '<main><button id="start">'+(x?'New article':'我要发文')+'</button></main>'+
      '<aside><button>'+(x?'Log in':'登录后使用丰富的作品体裁')+'</button></aside><script>'+
      'setTimeout(()=>document.querySelector("aside").remove(),750);'+
      'document.querySelector("#start").onclick=async()=>{await fetch("/start",{method:"POST"});'+
      (options.redirect?'location.assign("'+entry+'")':mount)+'}</script>'
    if(options.redirect&&url.pathname+url.search===entry&&!log.saves.length)return '<main></main><script>'+mount+'</script>'
    if(url.pathname+url.search!==path)return
    log.reads++
    const draft=log.saves.at(-1)
    if(!draft&&log.partial)return '<main></main><script>'+render(log.partial)+'</script>'
    if(!draft)return
    return profile+'<main><textarea placeholder="'+(x?'Add a title':'请输入文章标题')+'">'+draft.title+'</textarea>'+
      '<div contenteditable="true" class="ProseMirror">'+draft.html+'</div>'+
      '<span role="status">Saved</span></main><script>'+
      (options.swap?'const [a,b]=document.querySelectorAll("img");const s=a.src;a.src=b.src;b.src=s;':'')+
      '</script>'
  },api:({url,method,body})=>{
    assert.equal(method,'POST')
    if(url.pathname==='/start')log.starts++
    else if(url.pathname==='/picture'){
      const index=body.readUInt32BE(16)-128
      log.uploads.push(index)
      return {json:{src:'/image-'+index+'.png'}}
    }else if(url.pathname==='/text')log.text.push(body.toString())
    else if(url.pathname==='/partial')log.partial=JSON.parse(body)
    else if(url.pathname==='/save')log.saves.push(JSON.parse(body))
    else assert.fail('Unexpected action '+url.pathname)
    return {json:{ok:true}}
  }}
}

// The old editor freezes before the fifth upload is accepted on Douyin and
// after autosave on X. The writer must tell these two states apart on reload.
for(const platform of ['douyin','x'])test(platform+' / frozen fifth native picture resumes the same seven-picture draft',async t=>{
  const log={starts:0,reads:0,text:[],uploads:[],saves:[]}
  const base=site(platform,log,{batch:true})
  let frozen
  const app=await browserWriter(t,{...base,api:async request=>{
    const path=request.url.pathname
    if(!frozen&&(platform==='douyin'?path==='/picture'&&log.uploads.length===4:path==='/partial'&&log.uploads.length===5)){
      if(platform==='x')base.api(request)
      frozen=app.context.pages().find(page=>page.url().startsWith(base.origin+'/'))
      const channel=await app.context.newCDPSession(frozen)
      await channel.send('Page.setWebLifecycleState',{state:'frozen'})
      return {stall:true}
    }
    if(frozen&&path==='/picture')assert.ok(frozen.isClosed())
    return base.api(request)
  }})
  const images=app.pictures.slice(0,7).map((pic,i)=>({...pic,marker:'linkgoasset'+String(i+1).repeat(32)}))
  const html=images.map(({marker},i)=>'<p>段落'+i+'</p><p><img src="'+marker+'"></p>').join('')+'<p>最后一段</p>'
  const result=await app.deliver({title,platform,images,html,markdown:'图文',taskId:'native-recovery'},215000)
  app.assertHealthy()
  assert.equal(result.error,undefined,JSON.stringify({result,visits:app.visits,uploads:log.uploads}))
  assert.equal(result.mediaId,platform+'-native-recovery')
  assert.ok(frozen?.isClosed())
  assert.equal(log.starts,1)
  assert.equal(log.text.length,1)
  assert.deepEqual(log.uploads,[6,5,4,3,2,1,0])
  assert.equal(log.saves.length,1)
  assert.deepEqual([...log.saves[0].html.matchAll(/image-(\d)\.png/g)].map(m=>Number(m[1])),[0,1,2,3,4,5,6])
})

for(const platform of ['douyin','x'])for(const scenario of ['two inline photos and a hydrated account','swapped photos and a cold recheck','full page navigation']){
  test(platform+' / native article readback with '+scenario,async t=>{
    const swap=scenario.startsWith('swapped')
    const options={swap,redirect:scenario==='full page navigation'},log={starts:0,reads:0,text:[],uploads:[],saves:[]}
    const app=await browserWriter(t,site(platform,log,options))
    const images=app.pictures.slice(0,2).map((picture,i)=>({...picture,marker:'linkgoasset'+String(i+1).padStart(32,'0')}))
    const html='<p>开头</p><p><img src="'+images[0].marker+'"></p><p>图一</p>'+
      '<p><a href="'+href+'">参考资料</a></p><p><img src="'+images[1].marker+'"></p><p>图二</p><p>正文结束</p>'
    const taskId='creator-flow-'+platform
    const message={title,platform,taskId,images,html,markdown:'图文'}
    let result=await app.deliver(message)
    const diagnostics=()=>JSON.stringify({result,log,visits:app.visits}).slice(0,1200)
    if(swap){
      assert.match(result.error||'',/配图顺序/,diagnostics())
      assert.equal(log.reads,1)
      await app.restart()
      const check={...message,images:[],verifyOnly:true}
      assert.match((await app.deliver(check)).error||'',/配图顺序/)
      options.swap=false
      result=await app.deliver(check)
    }
    assert.equal(result.mediaId,platform+'-'+taskId,diagnostics())
    assert.equal(log.starts,1)
    assert.equal(log.saves.length,1)
    assert.equal(log.saves[0].title,title)
    assert.match(log.saves[0].html,/开头.*image-0\.png.*图一.*参考资料.*image-1\.png.*图二.*正文结束/s)
    assert.ok(log.saves[0].html.includes(href))
    assert.deepEqual(log.uploads,[1,0])
    assert.equal(log.text.length,1)
    assert.equal(log.reads,swap?3:1)
    app.assertHealthy()
  })
}
