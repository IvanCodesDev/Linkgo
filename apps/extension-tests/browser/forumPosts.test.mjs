import assert from 'node:assert/strict'
import test from 'node:test'
import {browserWriter} from './browserHarness.mjs'
import {technicalPost,uploadNumber,title,order} from './technicalPost.mjs'

const discourse='https://discuss.google.dev'
const board='https://techcommunity.microsoft.com/category/azure/discussions/azure'

function forum(mode){
  return '<meta name="csrf-token" content="local-only">'+
    '<button onclick="fetch(\'/unexpected\',{method:\'POST\'})">Publish</button><main></main><script>'+
    'const user={id:42,can_create_topic:true};'+
    'const composer={open({draft,draftKey}){this.model={...JSON.parse(draft),draftKey};document.querySelector("main").textContent=this.model.title;}};'+
    'function attach(){window.moduleBroker={lookup(){return {withPluginApi(_,run){run({getCurrentUser(){return user},container:{lookup:key=>key==="service:composer"?composer:{max_draft_length:50000}}})}}}}}'+
    (mode==='slow'?'setTimeout(attach,1450);':'attach();')+'</script>'
}

for(const mode of ['slow','partial profile','paused receipt','duplicate','upload 206','old snapshot','lost reply','wrong key','author change','stale profile','denied']){
  test('googledev / numbered topic draft: '+mode,async t=>{
    const uploads=[]
    let checks=0,profiles=0,writes=0,readbacks=0,record,key,restored=false
    const client=await browserWriter(t,{origin:discourse,pages:()=>forum(mode),api(req){
      const {url,method,body}=req
      if(url.pathname==='/session/current.json'){
        assert.equal(method,'GET')
        if(++profiles===1&&mode==='slow')return {status:503}
        if(profiles===1&&mode==='partial profile')return {partial:true}
        const id=mode==='stale profile'||mode==='author change'&&checks===2&&!restored?13:42
        return {json:{current_user:{id,can_create_topic:mode!=='denied'}}}
      }
      if(url.pathname==='/uploads.json'){
        assert.equal(method,'POST')
        assert.equal(req.headers['x-csrf-token'],'local-only')
        const n=uploadNumber(req)
        uploads.push(n)
        const id=mode==='duplicate'&&!restored?0:n
        return {status:mode==='upload 206'&&n===1?206:200,json:{short_url:'upload://photo'+id+'.png'}}
      }
      if(method==='POST'){
        assert.equal(url.pathname,'/drafts.json')
        assert.equal(req.headers['x-csrf-token'],'local-only')
        const fields=new URLSearchParams(body.toString())
        assert.equal(fields.get('draft_key'),key)
        assert.equal(fields.get('sequence'),'0')
        assert.equal(fields.has('force_save'),false)
        writes++
        record=fields.get('data')
        const {action,title:subject,reply}=JSON.parse(record)
        assert.equal(action,'createTopic')
        assert.equal(subject,title)
        assert.deepEqual([...reply.matchAll(/upload:\/\/photo(\d+)\.png/g)].map(m=>Number(m[1])),order)
        assert.match(reply,/if saved:\n    check\(\).*结束段落/s)
        if(mode==='partial profile')assert.ok(reply.endsWith(example))
        return mode==='lost reply'?{partial:true}:{json:{success:'OK'}}
      }
      assert.match(url.pathname,/^\/drafts\/new_topic_[1-9]\d{23}\.json$/)
      const id=url.pathname.slice(8,-5)
      if(key)assert.equal(id,key)
      key=id
      if(!record){
        checks++
        return {json:{draft:null,draft_sequence:0,draft_key:key,user_id:42}}
      }
      readbacks++
      if(mode==='paused receipt'&&!restored)return {status:503,headers:{'Retry-After':'120'}}
      const draft=mode==='old snapshot'&&readbacks===1?record.replace('结束段落','旧段落'):record
      return {json:{draft,draft_sequence:1,draft_key:mode==='wrong key'&&!restored?'new_topic_111111111111111111111111':key,user_id:42}}
    }})
    const message=technicalPost(client,'googledev')
    const example='\n\n~~~md\n![示例]('+message.images[0].marker+')\n~~~'
    if(mode==='partial profile')message.markdown+=example
    let result=await client.deliver(message)
    client.assertHealthy()
    if(mode==='stale profile'||mode==='denied'){
      assert.match(result.error||'',/权限|账号/,JSON.stringify(result))
      assert.deepEqual([uploads.length,writes],[0,0])
      return
    }
    if(mode==='author change'||mode==='upload 206'){
      assert.match(result.error||'',mode==='upload 206'?/206/:/账号|核对/,JSON.stringify(result))
      assert.equal(writes,0)
      assert.deepEqual(uploads,mode==='author change'?[0,1,2]:[0,1])
      return
    }
    if(mode==='duplicate'){
      assert.match(result.error||'',/重复/)
      assert.deepEqual(uploads,[0,1])
      assert.equal(writes,0)
      restored=true
      result=await client.deliver({...message,attempt:'2'})
    }
    if(mode==='wrong key'||mode==='paused receipt'){
      assert.equal(result.hasDraftId,true,JSON.stringify(result))
      assert.equal(readbacks,1)
      await client.restart()
      restored=true
      result=await client.deliver({taskId:message.taskId,platform:'googledev',title,verifyOnly:true,requireDraftId:true,attempt:'2'})
    }
    assert.equal(result.url,discourse+'/my/activity/drafts#'+key,JSON.stringify(result))
    assert.equal(writes,1)
    assert.equal(checks,2)
    assert.equal(readbacks,['wrong key','paused receipt','old snapshot'].includes(mode)?2:1)
    assert.deepEqual(uploads,mode==='duplicate'?[0,1,1,2]:[0,1,2])
    client.assertHealthy()
  })
}

// Executed only in an isolated loopback page. Save and data entry are
// deliberately distinct, so a repeated paste is observable independently.
function boardFixture({mode,article,restored}){
  const title=document.querySelector('input')
  const editor=document.querySelector('main')
  const event=(type,fields={})=>console.log('writer:'+JSON.stringify({type,...fields}))
  if(mode==='owner changed'||mode==='owner before restore'){
    const header=document.createElement('header')
    header.innerHTML='<button data-testid="user-menu-button" data-user-id="14951">Profile</button>'
    document.body.prepend(header)
    if(mode==='owner changed')title.oninput=()=>{header.firstChild.dataset.userId='14953'}
    else if(article)header.firstChild.dataset.userId='14953'
  }
  const save=()=>{
    fetch('/autosave',{method:'POST',body:JSON.stringify({title:title.value,body:editor.innerHTML})})
      .then(()=>{document.querySelector('output').textContent='Autosaved 12:20'})
  }
  if(mode==='duplicate editor')editor.insertAdjacentHTML('afterend','<div contenteditable="true">另一个编辑区</div>')
  if(mode==='occupied'&&!article){title.value='旧稿';editor.innerHTML='<p>已有内容</p>'}
  if(mode==='restored late')title.oninput=()=>setTimeout(()=>{
    editor.innerHTML='<p>刚恢复的旧稿</p>'
    event('restored')
  },50)
  if(mode.startsWith('source')){
    const launch=document.createElement('button')
    launch.textContent='Source code'
    launch.onclick=()=>{
      const form=document.createElement('form')
      form.innerHTML='<textarea id="EditorSourceCodeForm-code"></textarea><button type="button">Save</button><button type="button">Cancel</button>'
      const field=form.querySelector('textarea')
      const copy=document.createElement('template')
      copy.innerHTML=editor.innerHTML
      for(const img of copy.content.querySelectorAll('img')){
        const tag=document.createElement('li-image')
        tag.id='file_'+img.src.match(/image-(\d+)/)[1]
        tag.setAttribute('src','blob:preview')
        img.replaceWith(tag)
      }
      field.value=copy.innerHTML
      const [apply,cancel]=form.querySelectorAll('button')
      apply.onclick=()=>{
        event('apply')
        editor.innerHTML=field.value
        form.remove()
        save()
      }
      cancel.onclick=()=>form.remove()
      if(mode==='source changed')field.oninput=()=>{
        editor.innerHTML='<p>恢复了另一份草稿</p>'
        event('late restore')
      }
      if(mode==='source ambiguous'){
        const second=apply.cloneNode(true)
        second.onclick=()=>event('unexpected')
        apply.before(second)
      }
      document.body.append(form)
    }
    document.body.append(launch)
  }
  editor.onpaste=e=>{
    e.preventDefault()
    const html=e.clipboardData.getData('text/html')
    editor.innerHTML=html
    const images=[...editor.querySelectorAll('img')]
    const indexes=images.map(img=>window.options.pictures.indexOf(img.getAttribute('src')))
    event('paste',{indexes})
    for(const [i,img] of images.entries())img.src='/image-'+(mode==='duplicate file'?0:indexes[i])+'.png'
    save()
  }
  if(!article)return
  const load=()=>{
    title.value=article.title
    editor.innerHTML=article.body
    if(mode==='partial then full'){
      editor.innerHTML='<p>旧的正文</p>'
      setTimeout(()=>editor.innerHTML=article.body,1300)
    }else if(mode==='wrong photos'&&!restored){
      const images=editor.querySelectorAll('img')
      const url=images[0].src
      images[0].src=images[1].src
      images[1].src=url
    }
  }
  if(mode!=='load dialog'&&mode!=='owner before restore'){load();return}
  const modal=document.createElement('div')
  modal.setAttribute('role','alert')
  modal.innerHTML='<button>Load Draft</button><button>Discard</button>'
  const [button,discard]=modal.querySelectorAll('button')
  button.onclick=()=>{
    event('resume')
    setTimeout(()=>{modal.remove();load()},1150)
  }
  discard.onclick=()=>event('discard')
  document.body.append(modal)
}

for(const mode of ['standard','occupied','duplicate editor','restored late','load dialog','partial then full','wrong photos','duplicate file','source','source changed','source ambiguous','owner changed','owner before restore']){
  test('microsoft / board autosave and native paste: '+mode,async t=>{
    let article,restored=false
    const saves=[],options={}
    const client=await browserWriter(t,{origin:new URL(board).origin,options,api(req){
      assert.equal(req.url.pathname,'/autosave')
      assert.equal(req.method,'POST')
      article=JSON.parse(req.body)
      saves.push(article)
      return {json:{ok:true}}
    },pages(url){
      if(url.href!==board+'/create')return ''
      return '<input name="subject"><main contenteditable="true"></main><output></output>'+
        '<button onclick="fetch(\'/unexpected\',{method:\'POST\'})">Publish</button>'+
        '<script>('+boardFixture.toString()+')('+JSON.stringify({mode,article,restored})+')</script>'
    }})
    const message={...technicalPost(client,'microsoft'),destination:{id:board}}
    options.pictures=message.images.map(i=>i.source)
    let result=await client.deliver(message)
    const events=type=>client.events.filter(e=>e.type===type)
    client.assertHealthy()
    assert.equal(events('discard').length,0)
    if(['duplicate editor','occupied','restored late','owner changed'].includes(mode)){
      assert.ok(result.error,JSON.stringify(result))
      assert.equal(saves.length,0)
      assert.equal(events('paste').length,0)
      if(mode==='restored late')assert.equal(events('restored').length,1)
      return
    }
    assert.deepEqual(events('paste').map(e=>e.indexes),[order],JSON.stringify(result))
    assert.equal(article.title,title)
    if(mode==='owner before restore'){
      assert.match(result.error||'',/账号/,JSON.stringify(result))
      assert.equal(events('resume').length,0)
      assert.equal(saves.length,1)
      return
    }
    if(mode==='source changed'||mode==='source ambiguous'){
      assert.ok(result.error,JSON.stringify(result))
      assert.equal(events('apply').length+events('unexpected').length,0)
      assert.equal(events('late restore').length,mode==='source changed'?1:0)
      assert.equal(saves.length,1)
      return
    }
    if(mode==='duplicate file'){
      assert.match(result.error||'',/重复/,JSON.stringify(result))
      assert.equal(saves.length,1)
      return
    }
    if(mode==='wrong photos'){
      assert.equal(result.hasDraftId,true,JSON.stringify(result))
      assert.match(result.error,/已变化/)
      restored=true
      await client.restart()
      result=await client.deliver({...message,html:'',images:[],verifyOnly:true,requireDraftId:true,attempt:'2'})
    }
    assert.ok(result.url?.startsWith(board+'#linkgo-'),JSON.stringify(result))
    assert.equal(saves.length,mode==='source'?2:1)
    assert.equal(events('paste').length,1)
    assert.equal(events('resume').length,mode==='load dialog'?1:0)
    assert.equal(events('apply').length,mode==='source'?1:0)
    if(mode==='source')assert.match(article.body,/<li-code[^>]*>if saved:\n    check\(\)<\/li-code>/)
    assert.match(article.body,/参考资料.*结束段落/s)
    client.assertHealthy()
  })
}
