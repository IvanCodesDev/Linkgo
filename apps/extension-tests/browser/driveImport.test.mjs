import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {browserWriter,bundle} from './browserHarness.mjs'
import {technicalPost} from './technicalPost.mjs'

const {unzipSync,strFromU8}=createRequire(new URL('../../studio/package.json',import.meta.url))('fflate')
const title='文档导入核对'
const platforms={
  tencentdocs:['https://docs.qq.com','/desktop/mydoc','/doc/DTESTabcde012'],
  dingtalk:['https://alidocs.dingtalk.com','/i/desktop/my-space','/i/nodes/Abcd0123456789']
}

function directory(ding,id,mode,hasFile){
  const head=ding?'<div>钉钉文档</div><div>本机账号</div><div>我的文档</div>':
    '<div>本机账号</div><div>微信登录</div><a href="/desktop/mydoc">云盘</a>'
  const menu=ding?'<div>上传至：本机账号/我的文档</div><span role="menuitem">导入为在线文档</span>':
    '<div>保存至：腾讯文档/云盘</div>'
  const file='<li><a href="'+id+'">'+title+'</a><span>我</span></li>'
  return '<header>'+head+'</header><button id="upload">上传</button><nav hidden>'+menu+
    '<button id="pick" role="menuitem">'+(ding?'从本地文件':'选择文件')+'</button></nav>'+
    '<input type="file" accept="image/*" id="avatar" hidden><input type="file" accept=".docx" id="word" hidden>'+
    '<main>'+(hasFile?file:'')+'</main><script>'+
    'const field=document.querySelector("#word"),nav=document.querySelector("nav"),root=document.querySelector("main");'+
    'document.querySelector("#upload").onclick=()=>nav.hidden=false;'+
    'document.querySelector("#pick").onclick=()=>{field.click();'+
    (mode==='moved'?'nav.querySelector("div").textContent+=" / 团队文件";':'')+'};'+
    'document.querySelector("#avatar").onchange=()=>fetch("/unexpected",{method:"POST"});'+
    'field.onchange=async()=>{const f=field.files[0];await fetch("/private-import?name="+encodeURIComponent(f.name),{method:"POST",body:f});'+
    'nav.hidden=true;root.innerHTML='+JSON.stringify(mode==='lost'?'<div role="alert">导入失败</div>':file)+'};'+
    (mode==='late'?'setTimeout(()=>root.innerHTML='+JSON.stringify(file)+',2300);':'')+'</script>'
}

for(const [platform,[origin,home,id]] of Object.entries(platforms)){
  for(const mode of ['ok','lost','late','moved']){
    test(platform+' / DOCX import '+mode+' through the original file input',async t=>{
      const uploads=[]
      let view=mode==='lost'?'stale':'correct',opened=0
      const client=await browserWriter(t,{origin,api({url,method,body}){
        assert.equal(method,'POST')
        assert.equal(url.pathname,'/private-import')
        assert.equal(url.searchParams.get('name'),title+'.docx')
        uploads.push(body)
        return {json:{ok:true}}
      },pages(url){
        if(url.pathname===home)return directory(platform==='dingtalk',id,mode,uploads.length>0)
        if(url.pathname!==id)return ''
        opened++
        const img='/image-0.png'
        const link=view==='other'&&mode==='lost'?'https://example.org/another':'https://example.org/check'
        const copy='<div class="ProseMirror" contenteditable="true">'+
          '<p>开始阅读</p><img width="128" height="120" src="'+img+'"><p>核对<a href="'+link+'">参考链接</a></p><p>正文结束</p></div>'
        return '<title>'+title+'</title><header>我的文档 · 已保存</header>'+
          (view==='stale'?'<section '+(platform==='dingtalk'?'style="opacity:0"':'')+'>'+copy+
            '</section><main contenteditable="true">另一份同名稿件的正文</main>':
            '<aside role="comment"><div contenteditable="true">正在写评论</div></aside>'+copy)
      }})
      await client.page.addScriptTag({content:await bundle('wordFixture.js')})
      const {images}=technicalPost(client,platform)
      const html='<p>开始阅读</p><img src="'+images[0].marker+'"><p>核对<a href="https://example.org/check">参考链接</a></p><p>正文结束</p>'
      const {writable,verify}=await client.page.evaluate(([html,image])=>window.wordDraft(html,[image]),[html,images[0]])
      const target=await client.send({type:'documentFolders',platform})
      assert.ok(target.account,JSON.stringify(target))
      const message={taskId:'private-document-'+platform,integrityVersion:1,platform,title,images:[],
        destination:{id:'personal-drive',account:target.account}}
      const result=await client.deliver({...message,...writable})
      client.assertHealthy()
      if(mode==='late'||mode==='moved'){
        assert.match(result.error||'',mode==='late'?/同名/:/上传位置|账号已变化/,JSON.stringify(result))
        assert.equal(uploads.length,0)
        assert.equal(opened,0)
        return
      }
      assert.equal(uploads.length,1,JSON.stringify(result))
      assert.deepEqual(uploads[0],Buffer.from(writable.word,'base64'))
      const entries=unzipSync(uploads[0])
      assert.match(strFromU8(entries['word/document.xml']),/开始阅读.*参考链接.*正文结束/s)
      assert.ok(Object.keys(entries).some(name=>name.startsWith('word/media/')&&name.endsWith('.png')))
      if(mode==='lost'){
        assert.match(result.error||'',/未确认保存/,JSON.stringify(result))
        assert.ok(!result.hasDraftId)
        await client.restart()
        const stale=await client.deliver({...message,...verify,attempt:'2'})
        assert.match(stale.error||'',/正文/,JSON.stringify(stale))
        assert.ok(!stale.url&&!stale.hasDraftId)
        view='other'
        const mismatch=await client.deliver({...message,...verify,attempt:'3'})
        assert.match(mismatch.error||'',/内容已变化/,JSON.stringify(mismatch))
        assert.ok(!mismatch.hasDraftId)
        view='correct'
        const restored=await client.deliver({...message,...verify,attempt:'4'})
        assert.equal(restored.url,origin+id,JSON.stringify(restored))
        assert.equal(restored.integrity.links,'match')
        assert.equal(opened,3)
      }else{
        assert.equal(result.url,origin+id,JSON.stringify(result))
        assert.equal(result.integrity.body,'text')
        assert.equal(result.integrity.images,'loaded')
        assert.equal(result.integrity.links,'match')
        assert.equal(opened,1)
      }
      assert.equal(uploads.length,1)
    })
  }
}

for(const mode of ['ok','two inputs','different profile','conflicting link','lost','frozen']){
  test('feishu / personal DOCX '+mode+' stays in the original account',async t=>{
    const id='FeishuLocal12345'
    const origin='https://my.feishu.cn'
    const files=[]
    let correct=false,suspended
    const row='<div role="row" data-obj-token="'+(mode==='conflicting link'?'NotThisDoc12345':id)+'"><a href="/docx/'+id+'">'+title+'</a></div>'
    const client=await browserWriter(t,{origin,async api({url,body}){
      assert.equal(url.pathname,'/upload')
      files.push(body)
      if(mode==='frozen'&&!suspended){
        suspended=client.context.pages().find(page=>page.url().startsWith(origin+'/drive/home'))
        assert.ok(suspended)
        const session=await client.context.newCDPSession(suspended)
        await session.send('Page.setWebLifecycleState',{state:'frozen'})
      }
      return {json:{}}
    },pages(url){
      if(url.pathname==='/docx/'+id)return '<title>'+title+' - 飞书云文档</title><header>我的文件夹</header>'+
        '<aside role="comment"><div contenteditable="true"><p>这是一篇有插图的文章</p><img src="/image-0.png"><p>结束段落</p></div></aside>'+
        '<div contenteditable="true"><p>'+(mode==='lost'&&!correct?'另一篇同名笔记':'这是一篇有插图的文章')+'</p>'+
        '<img src="/image-0.png"><p>结束段落</p></div>'
      if(!url.pathname.startsWith('/drive/home'))return ''
      return '<div class="avatar"><img height="34" src="/image-0.png"></div><button>上传</button><button>归我所有</button>'+
        '<button>导入为在线文档</button><div>导入到</div><li><span>我的文件夹</span></li><div>我的文件夹</div>'+
        '<button>确定</button><aside role="dialog"><button id="ms">Microsoft Word</button><div>批量导入</div>'+
        '<input type="file" id="field" accept=".docx" hidden><input type="file" id="other" accept=".docx" hidden></aside>'+
        '<main>'+(files.length?row:'')+'</main><script>'+
        'const a=document.getElementById("field"),b=document.getElementById("other");'+
        'document.getElementById("ms").onclick=()=>{a.click();'+
        (mode==='two inputs'?'b.click();':'')+
        (mode==='different profile'?'document.querySelector(".avatar img").src="/image-1.png";':'')+'};'+
        'a.onchange=b.onchange=async e=>{await fetch("/upload",{method:"POST",body:e.target.files[0]});'+
        'document.querySelector("main").innerHTML='+JSON.stringify(mode==='lost'?'<div>导入失败</div>':row+'<div>全部上传成功</div>')+'}</script>'
    }})
    const target=await client.send({type:'documentFolders',platform:'feishu',personal:true})
    assert.ok(target.account,JSON.stringify(target))
    await client.page.addScriptTag({content:await bundle('wordFixture.js')})
    const {images}=technicalPost(client,'feishu')
    const html='<p>这是一篇有插图的文章</p><img src="'+images[0].marker+'"><p>结束段落</p>'
    const {writable,verify}=await client.page.evaluate(([html,image])=>window.wordDraft(html,[image]),[html,images[0]])
    const message={taskId:'private-document-feishu',integrityVersion:1,platform:'feishu',title,images:[],
      destination:{id:'personal-drive',account:target.account}}
    let result=await client.deliver({...message,...writable})
    client.assertHealthy()
    if(mode==='two inputs'||mode==='different profile'){
      assert.equal(files.length,0,JSON.stringify(result))
      assert.match(result.error||'',/选择器|账号/)
      assert.ok(!result.hasDraftId)
      return
    }
    assert.equal(files.length,1,JSON.stringify(result))
    assert.deepEqual(files[0],Buffer.from(writable.word,'base64'))
    if(mode==='conflicting link'){
      assert.match(result.error||'',/文档地址|文档编号/,JSON.stringify(result))
      assert.ok(!result.url)
      return
    }
    if(mode==='lost'){
      assert.match(result.error||'',/未确认保存/,JSON.stringify(result))
      await client.restart()
      const mismatch=await client.deliver({...message,...verify,attempt:'2'})
      assert.ok(!mismatch.url,JSON.stringify(mismatch))
      assert.match(mismatch.error||'',/正文/)
      correct=true
      result=await client.deliver({...message,...verify,attempt:'3'})
    }
    assert.equal(result.url,origin+'/docx/'+id,JSON.stringify(result))
    if(mode==='frozen')assert.ok(suspended?.isClosed())
    assert.equal(result.integrity.body,'text')
    assert.equal(result.integrity.images,'loaded')
    assert.equal(files.length,1)
  })
}
