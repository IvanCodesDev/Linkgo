import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {browserWriter} from './browserHarness.mjs'

const title='How can a second render preserve an existing document?'
const lead='A long editor can hydrate in several stages. The update may restore the draft while the author is already typing. '+
  'How can the second render preserve the code indentation, the image links and the original table without a second save?'
const id='c587fa50-2ad6-444b-95a4-5e742d11276d'
const pictures=['public.png','restricted.png','public.png']
const source='https://media.example.org/picture.png'
const markdown=lead+'\n\n~~~js\nif (ok) {\n    save()\n}\n~~~\n\n'+pictures.map(path=>'![截图]('+path+')').join(' · ')+'\n\n最后一行'
const html='<p>'+lead+'</p><pre><code>if (ok) {\n    save()\n}</code></pre><p>'+
  pictures.map(path=>'<img src="'+path+'">').join(' · ')+'</p><p>最后一行</p>'
const postPictures=Array.from(markdown.matchAll(/!\[截图\]\([^)]+\)/g),m=>({from:m.index,to:m.index+m[0].length}))

// All of these pages run on the isolated HTTPS server. The only allowed
// mutation is one local save. A publish, repeat input or wrong page is a bug.
function form({reddit,mode,article,id}){
  const event=type=>console.log('writer:'+JSON.stringify({type}))
  const root=reddit?document.querySelector('main').attachShadow({mode:'open'}):document.querySelector('main')
  root.innerHTML=reddit?
    '<input name="title"><div contenteditable="true" data-lexical-editor="true"></div>'+
    '<button id="expand-user-drawer-button">Profile</button><button id="inner-save-draft-button">Save draft</button>'+
    '<button id="drawer">Drafts</button>':
    '<input id="post-title-input"><textarea id="wmd-input"></textarea>'
  const subject=root.querySelector('input')
  const body=root.querySelector('[contenteditable],textarea')
  const author=document.querySelector('header a')
  const save=()=>{
    event('save')
    fetch('/autosave',{method:'POST',body:JSON.stringify({title:subject.value,body:reddit?body.innerHTML:body.value,path:location.pathname})})
  }
  subject.oninput=()=>{
    event('title')
    if(mode==='focus lock')body.onfocus=()=>body.setAttribute('aria-readonly','true')
    if(mode==='stale form')setTimeout(()=>{
      const newRoot=reddit?document.querySelector('aside').attachShadow({mode:'open'}):document.querySelector('aside')
      newRoot.innerHTML=reddit?'<textarea name="body"></textarea>':'<textarea name="post-text"></textarea>'
    },130)
    if(mode==='signed out')setTimeout(()=>author.outerHTML='<button>Log In</button>',100)
    if(mode==='profile changed')setTimeout(()=>author.href='/user/somebody/',150)
  }
  function restore(){
    event('read')
    if(reddit)history.replaceState(null,'',article.path+'?draft='+id)
    subject.value=article.title
    const update=s=>{if(reddit)body.innerHTML=s;else body.value=s}
    const changed=article.body.replace('    save()',' save()')
    if(mode==='slow restore'){
      update('Initial incomplete copy')
      setTimeout(()=>update(article.body),1200)
    }else update(mode==='wrong code'?changed:article.body)
    if(mode==='wrong owner')author.href='/user/somebody/'
  }
  if(!reddit){
    body.oninput=save
    if(article)restore()
    return
  }
  root.querySelector('#inner-save-draft-button').onclick=save
  root.querySelector('#expand-user-drawer-button').onclick=()=>event('profile')
  body.onpaste=e=>{
    e.preventDefault()
    event('paste')
    body.innerHTML=e.clipboardData.getData('text/html')
  }
  root.querySelector('#drawer').onclick=()=>{
    event('drawer')
    if(!article)return
    const dialog=document.createElement('section')
    dialog.setAttribute('role','dialog')
    dialog.innerHTML='<button><span></span></button><button type="button">Delete draft</button>'
    dialog.querySelector('span').textContent=article.title
    dialog.firstChild.onclick=()=>{dialog.remove();restore()}
    dialog.lastChild.onclick=()=>event('delete')
    root.append(dialog)
  }
}

for(const platform of ['reddit','stackoverflow']){
  const reddit=platform==='reddit'
  const origin=reddit?'https://www.reddit.com':'https://stackoverflow.com'
  const variants=['slow restore','focus lock','stale form','signed out','wrong code']
  if(reddit)variants.push('profile changed','wrong owner','personal')
  for(const variant of variants)test(platform+' / verified post and isolated editor: '+variant,async t=>{
    let article,mode=variant
    const saves=[]
    const client=await browserWriter(t,{origin,pages(url){
      if(!['/submit/','/user/author/submit/','/r/example/submit/','/questions/ask'].includes(url.pathname))return ''
      return '<header><a href="/user/author/">View Profile</a></header><main></main><aside></aside>'+
        '<button type="submit" onclick="fetch(\'/publish\',{method:\'POST\'})">Post</button>'+
        '<script>('+form.toString()+')('+JSON.stringify({reddit,mode,article,id})+')</script>'
    },api({url,method,body}){
      assert.equal(url.pathname,'/autosave')
      assert.equal(method,'POST')
      article=JSON.parse(body)
      saves.push(article)
      return {json:{ok:true}}
    }})
    const message={taskId:randomUUID(),platform,title,markdown,html,postPictures,integrityVersion:1,
      images:[{marker:pictures[0],source},{marker:pictures[1],source:source+'?signature=local-only'}],
      ...(reddit?{destination:{id:mode==='personal'?'@me':'example'}}:{})}
    let result=await client.deliver(message)
    const count=type=>client.events.filter(e=>e.type===type).length
    client.assertHealthy()
    assert.equal(count('title'),1,JSON.stringify(result))
    if(['focus lock','stale form','signed out','profile changed'].includes(mode)){
      assert.match(result.error||'',/变化|账号/,JSON.stringify(result))
      assert.equal(saves.length,0)
      assert.equal(count('paste'),0)
      return
    }
    assert.equal(saves.length,1,JSON.stringify(result))
    assert.equal(article.title,title)
    assert.equal(article.path,reddit?mode==='personal'?'/user/author/submit/':'/r/example/submit/':'/questions/ask')
    assert.doesNotMatch(article.body,/signature=|local-only|restricted\.png/)
    assert.equal(article.body.split(source).length-1,2)
    assert.match(article.body,/待补配图 2/)
    assert.match(article.body,/    save\(\)/)
    assert.match(article.body,/最后一行/)
    if(mode==='wrong code'||mode==='wrong owner'){
      assert.ok(result.error,JSON.stringify(result))
      assert.equal(result.hasDraftId,true,JSON.stringify(result))
      assert.equal(result.url,undefined)
      mode='restored'
      await client.restart()
      result=await client.deliver({...message,html:'',images:[],verifyOnly:true,requireDraftId:true,attempt:'2'})
    }
    assert.ok(result.url?.startsWith(origin+'/'),JSON.stringify(result))
    if(reddit&&variant!=='personal')assert.ok(result.url.includes('?draft='+id+'#linkgo-'),result.url)
    assert.equal(saves.length,1)
    assert.equal(count('title'),1)
    assert.equal(count('paste'),reddit?1:0)
    assert.equal(count('delete'),0)
    assert.ok(count('read')>=1)
    client.assertHealthy()
  })
}
