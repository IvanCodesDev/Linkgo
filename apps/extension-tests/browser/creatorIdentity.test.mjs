import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'

function mount(x,path,changeAtTitle,other){
  document.querySelector('#start').onclick=async()=>{
    await fetch('/start',{method:'POST'})
    history.replaceState(null,'',x?path:'/creator-micro/content/post/article?type=new')
    document.querySelector('main').innerHTML='<textarea placeholder="'+(x?'Add a title':'请输入文章标题')+'"></textarea>'+
      '<div class="ProseMirror" contenteditable="true" aria-label="Article body"></div>'+
      (x?'<span role="status">Saved</span>':'<button id="save">暂存离开</button>')
    const input=document.querySelector('textarea'),editor=document.querySelector('.ProseMirror')
    const save=async()=>{
      await fetch('/local-draft',{method:'POST',body:JSON.stringify({title:input.value,html:editor.innerHTML})})
      document.querySelector('main').insertAdjacentHTML('beforeend','<span role="alert">暂存成功</span>')
    }
    if(!x)document.querySelector('#save').onclick=save
    input.addEventListener('input',()=>{
      if(changeAtTitle&&input.value)document.querySelector('header a').href=other
    })
    editor.addEventListener('paste',async event=>{
      event.preventDefault()
      console.log('writer:'+JSON.stringify({paste:true}))
      if(!x)history.replaceState(null,'',path)
      editor.innerHTML=event.clipboardData.getData('text/html')
      if(x)await save()
    })
  }
}

for(const platform of ['x','douyin'])for(const changeAtTitle of [true,false]){
  const stage=changeAtTitle?'after the title':'when reopening identical content'
  test(platform+' / stop on a profile change '+stage,async t=>{
    const x=platform==='x',origin=x?'https://x.com':'https://creator.douyin.com'
    const list=x?'/compose/articles':'/creator-micro/content/upload'
    const path=x?list+'/edit/1777573524188812098':'/creator-micro/content/post/article?creation_id=local-287'
    const who=id=>x?'/writer_'+id:'https://www.douyin.com/user/test_writer_'+id
    const profile=id=>'<header><a href="'+who(id)+'" '+(x?'data-testid="AppTabBar_Profile_Link"':'')+'>我的主页</a></header>'
    let reads=0,starts=0,author='two'
    const drafts=[]
    const app=await browserWriter(t,{origin,pages:url=>{
      if(url.pathname===list)return profile('one')+'<main><button id="start">'+(x?'New article':'我要发文')+'</button></main>'+
        '<script>('+mount.toString()+')('+[x,path,changeAtTitle,who('two')].map(v=>JSON.stringify(v)).join(',')+')</script>'
      if(url.pathname+url.search!==path)return
      reads++
      const draft=drafts.at(-1)
      if(!draft)return
      return profile(author)+'<main><textarea placeholder="'+(x?'Add a title':'请输入文章标题')+'">'+draft.title+'</textarea>'+
        '<div contenteditable="true" class="ProseMirror">'+draft.html+'</div><span role="status">Saved</span></main>'
    },api:({url,method,body})=>{
      assert.equal(method,'POST')
      if(url.pathname==='/start')starts++
      else if(url.pathname==='/local-draft')drafts.push(JSON.parse(body))
      else assert.fail('Unexpected action '+url.pathname)
      return {json:{ok:true}}
    }})
    const taskId='identity-'+platform
    const message={title:'原账号的长文',platform,taskId,images:[],html:'<p>第一段</p><p>第二段</p>',markdown:'第一段\n\n第二段'}
    const result=await app.deliver(message)
    assert.match(result.error||'',/账号已切换/,JSON.stringify({result,reads,starts,drafts}))
    assert.equal(result.mediaId,undefined)
    if(!changeAtTitle){
      await app.restart()
      const check={...message,verifyOnly:true}
      assert.match((await app.deliver(check)).error||'',/账号已切换/)
      author='one'
      const verified=await app.deliver(check)
      assert.equal(verified.mediaId,platform+'-'+taskId,JSON.stringify(verified))
    }
    assert.equal(starts,1)
    assert.equal(reads,changeAtTitle?0:3)
    assert.equal(drafts.length,changeAtTitle?0:1)
    assert.equal(app.events.filter(e=>e.paste).length,changeAtTitle?0:1)
    app.assertHealthy()
  })
}
