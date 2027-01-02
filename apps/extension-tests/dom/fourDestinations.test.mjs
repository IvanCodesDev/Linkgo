import assert from 'node:assert/strict'
import test from 'node:test'
import {page,browser} from './draftHarness.mjs'
import {drivePage,driveDocument,driveFilename,driveFolders,dingDocumentAddress,readPersonalFeishu} from '../../extension/driveDocument.js'
import {communityPost,questionSource} from '../../extension/communityPost.js'
import {postImageLink,redditBoard,redditDraftPage,draftLink} from '../../extension/draftLinks.mjs'
import {checkedDocumentLink,documentLink} from '../../extension/documentLinks.mjs'
import {whileVisible} from '../../extension/draftTabs.js'
import {imageDigest,bindDraftAccount} from '../../extension/uploadCache.js'

const tencent='https://docs.qq.com/desktop/mydoc'
const ding='https://alidocs.dingtalk.com/i/desktop/my-space'
const reddit='https://www.reddit.com/r/example/submit/'
const stack='https://stackoverflow.com/questions/ask'
const uuid='49b7200d-f11c-493a-8153-d121ffcdbfbf'
const text='A question about reading data'
const digest='a'.repeat(64)
const docTitle='测量记录 2026'
const tencentId='/doc/DTESTabcde012'
const dingId='/i/nodes/Abcd0123456789'

const driveHtml=(platform,more='')=>'<header>'+(platform==='dingtalk'?'<div>钉钉文档</div>\n':'')+
  '<span class="user-name">个人账号</span>\n'+(platform==='tencentdocs'?'<div>微信登录</div>\n':'')+
  '<img alt="头像" src="https://example.org/account/1?time=1"></header>\n<button>上传</button>'+
  (platform==='tencentdocs'?'<a href="/desktop/mydoc">云盘</a>':'<button>我的文档</button>')+more
const row=(who='我',file=tencentId)=>'<li><a href="'+file+'"><span title="'+docTitle+'">'+docTitle+'</span></a><span>'+who+'</span></li>'

test('drive routes keep only specific HTTPS editors and normalized filenames',()=>{
  assert.equal(driveFilename('  解说 /  日期:1.  '),'解说 _ 日期_1')
  for(const [platform,id] of [['tencentdocs',tencentId],['dingtalk',dingId]]){
    const address=documentLink(platform,id)
    assert.equal(checkedDocumentLink(platform,address),address)
    for(const unsafe of [address+'?share=1',address+'#preview',address.replace('https:','http:'),address.replace('://','://other@'),
      'https://docs.qq.com/desktop/mydoc','https://alidocs.dingtalk.com/i/desktop/my-space',address+'/../different']){
      assert.throws(()=>checkedDocumentLink(platform,unsafe))
    }
    assert.throws(()=>documentLink(platform,'/file/invalid'))
  }
})

test('Tencent drive ignores Recent, progress dialogs, owner names and rotating avatar query strings',async t=>{
  const {call,doc}=page(t,tencent,driveHtml('tencentdocs','<div role="status">'+docTitle+'</div><main><li><span class="nick">Owner</span></li></main>'))
  const {account}=await call('ready')
  assert.match(account,/^[a-f0-9]{64}$/)
  const input={account,name:docTitle}
  doc.querySelector('.nick').textContent='A different owner'
  doc.querySelector('img').src='https://example.org/account/1?new=2'
  assert.equal((await call('ready')).account,account)
  assert.equal((await call('find',input)).mentioned,false)
  doc.querySelector('main').innerHTML=row('同事')
  assert.equal((await call('find',input)).url,undefined)
  doc.querySelector('main').innerHTML=row()
  assert.equal((await call('find',input)).url,'https://docs.qq.com'+tencentId)
  doc.querySelector('main').insertAdjacentHTML('beforeend',row('我','/doc/DTESTabcde013'))
  assert.match((await call('find',input)).error,/多条同名/)
  doc.querySelector('.user-name').textContent='新账号'
  assert.match((await call('find',input)).error,/账号已变化/)
  const recent=page(t,'https://docs.qq.com/desktop/',driveHtml('tencentdocs',row()))
  assert.ok((await recent.call('ready')).waiting)
  assert.ok((await recent.call('import',input)).waiting)
})

test('both drive imports require the exact personal path, signed-in account and an unused filename',async t=>{
  for(const [platform,url] of [['dingtalk',ding],['tencentdocs',tencent]]){
    const {call,doc}=page(t,url,driveHtml(platform))
    const {account}=await call('ready')
    const input={account,name:docTitle,word:'UEsDBA=='}
    let clicks=0
    doc.querySelector('button').onclick=()=>clicks++
    assert.match((await call('import',{...input,account:'wrong'})).error,/账号/)
    assert.match((await call('import',{...input,word:'YmFk'})).error,/文件不完整/)
    doc.body.insertAdjacentHTML('beforeend','<li><span>'+docTitle+'.docx</span></li>')
    assert.match((await call('import',input)).error,/已有同名文档/)
    assert.equal(clicks,0)
    doc.querySelector('li').remove()
    doc.body.insertAdjacentHTML('beforeend','<button>选择文件</button><div>导入为在线文档</div><p>上传至：团队资料库</p>')
    assert.match((await call('import',input)).error,/个人目录/)
    doc.querySelector('p').textContent=platform==='dingtalk'?'上传至：个人账号 / 我的文档 / 团队':'保存至：腾讯文档 / 云盘 > 共享资料'
    assert.match((await call('import',input)).error,/个人目录/)
  }
})

for(const [platform,url] of [['dingtalk',ding],['tencentdocs',tencent]])test(platform+' imports exactly one DOCX via the requested file control',async t=>{
  const menu=platform==='dingtalk'?'<div>上传至：个人账号 / 我的文档</div><li role="menuitem">导入为在线文档</li><button id="local">从本地文件</button>':
    '<p>保存至：腾讯文档 / 云盘</p><button id="local">选择文件</button>'
  const {call,doc,w}=page(t,url,driveHtml(platform,menu+'<input type="file" accept="image/*"><input id="doc" type="file" accept=".docx">'))
  const {account}=await call('ready')
  const field=doc.querySelector('#doc')
  Object.defineProperty(field,'files',{writable:true,value:[]})
  let changes=0
  field.onchange=()=>changes++
  doc.querySelector('#local').onclick=()=>field.click()
  const original=Buffer.alloc(262145,247)
  original.set([80,75,3,4])
  w.Uint8Array.fromBase64=platform==='tencentdocs'?encoded=>new w.Uint8Array(Buffer.from(encoded,'base64')):undefined
  const from=w.Uint8Array.from.bind(w.Uint8Array)
  w.Uint8Array.from=(value,...rest)=>{
    assert.notEqual(typeof value,'string','do not expand the DOCX as an iterable of characters')
    return from(value,...rest)
  }
  const result=await call('import',{account,name:docTitle,word:original.toString('base64')})
  assert.equal(result.sent,true,JSON.stringify(result))
  assert.equal(changes,1)
  assert.equal(doc.querySelector('input').files.length,0)
  assert.equal(field.files.length,1)
  assert.equal(field.files[0].name,docTitle+'.docx')
  assert.match(field.files[0].type,/wordprocessingml/)
  const delivered=await new Promise((resolve,reject)=>{
    const reader=new w.FileReader()
    reader.onload=()=>resolve(Buffer.from(reader.result))
    reader.onerror=()=>reject(reader.error)
    reader.readAsArrayBuffer(field.files[0])
  })
  assert.deepEqual(delivered,original)
})

test('DingTalk captures only one matching document navigation and restores window.open',async t=>{
  const html='<button><span title="'+docTitle+'">'+docTitle+'</span></button>'
  const {run,w,doc}=page(t,ding,html)
  const original=w.open
  let clicks=0
  doc.querySelector('button').onclick=()=>{clicks++;w.open(dingId+'?abc=1')}
  const get=run(dingDocumentAddress)
  assert.equal((await get(docTitle)).url,'https://alidocs.dingtalk.com'+dingId)
  assert.equal(w.open,original)
  doc.body.insertAdjacentHTML('beforeend',html)
  assert.ok((await get(docTitle)).ambiguous)
  assert.equal(clicks,1)
})

test('reopening a cloud document requires both its exact path and a ready editor',async t=>{
  for(const [platform,id] of [['tencentdocs',tencentId],['dingtalk',dingId]]){
    const {doc,call}=page(t,documentLink(platform,id),'<p>这里有足够长的文本，但还没有编辑器。</p>')
    doc.title='\u200b\u202d\u2062'+docTitle+' · '+(platform==='dingtalk'?'钉钉文档':'腾讯文档')
    const input={id,name:docTitle}
    assert.ok((await call('read',input)).waiting)
    doc.body.insertAdjacentHTML('beforeend','<div contenteditable="true"></div>')
    assert.ok((await call('read',{...input,name:'另一篇同名开头'})).waiting)
    assert.ok((await call('read',{...input,id:id+'1'})).waiting)
    assert.ok((await call('read',input)).opened)
    doc.querySelector('p').textContent='无权访问'
    assert.match((await call('read',input)).error,/无法访问/)
  }
})

test('community, draft and image links accept only expected routes and plain HTTPS hosts',()=>{
  for(const name of ['Community_2',' r/Community_2 ','/r/community_2/','https://www.reddit.com/r/Community_2/'])
    assert.equal(redditBoard(name),'community_2')
  for(const input of ['r/no/submit','/user/account','eg/../other','r/社区','r/all','r/u_Other','r/popular','abc?x','https://example.org/r/name/','a'.repeat(22),null])
    assert.equal(redditBoard(input),undefined)
  const draft=reddit+'?draft='+uuid
  assert.equal(redditDraftPage(draft),draft)
  for(const invalid of [draft+'&draft='+uuid,draft+'#x',draft.replace('www.',''),draft.replace('/r/','/user/'),reddit+'?draft=wrong']){
    assert.equal(redditDraftPage(invalid),undefined)
    assert.throws(()=>draftLink('reddit',invalid+'#linkgo-'+digest))
  }
  assert.equal(draftLink('reddit',draft+'#linkgo-'+digest).direct,true)
  for(const [id,composer] of [['reddit','https://www.reddit.com/submit/'],['stackoverflow',stack]]){
    assert.equal(draftLink(id,composer+'#linkgo-'+digest).id,digest)
    assert.throws(()=>draftLink(id,composer))
    assert.throws(()=>draftLink(id,composer+'#linkgo-'+digest+'0'))
    assert.throws(()=>draftLink(id,composer+'?next=x#linkgo-'+digest))
  }
  assert.equal(postImageLink('https://STATIC.example.org/path/x.png'),'https://static.example.org/path/x.png')
  for(const url of ['https://cdn.example.org/a?id=1','https://private@host.example.org/a','https://name.example.org/a>','data:image/png;base64,AAA','http://example.org/image','https://localhost/a','https://host.local/','https://127.0.0.1/','https://0x7f000001/x','https://[::1]/a','/_linkgo/files/image/x','blob:https://example.org/x','https://x.example.org/a#fragment','https://intranet/asset','https://docs.host:1234/image.png'])
    assert.equal(postImageLink(url),'')
})

test('Stack Overflow normalization preserves whitespace, inline code, destinations and fenced code',()=>{
  const code='\x60\x60\x60js\n  f("&#91;");\n\x60\x60\x60'
  const src='Text&#44; \\[x\\] and \x60&#91;\x60 [link](https://example.org/&#44;)\n'+code+'\n    &#91;'
  const canonical='Text, \\[x\\] and \x60&#91;\x60 [link](https://example.org/&#44;)\n'+code+'\n    &#91;'
  assert.equal(questionSource('\n'+src.replace(/\n/g,'\r\n')+'\n'),canonical)
  assert.equal(questionSource('&#91;x&#93;'),questionSource('\\[x\\]'))
  assert.notEqual(questionSource(code),questionSource(code.replace('  f',' f')))
})

test('Reddit shadow DOM uses only save-draft and checks both destination and unchanged content',async t=>{
  const {doc,call,w}=page(t,reddit,'<div id="host"></div>')
  const shadow=doc.querySelector('#host').attachShadow({mode:'open'})
  shadow.innerHTML='<textarea aria-label="标题"></textarea><div data-lexical-editor contenteditable="true"></div><button>发布</button><button id="inner-save-draft-button">保存草稿</button>'
  const body=shadow.querySelector('div')
  let posts=0,saves=0
  shadow.querySelector('button').onclick=()=>posts++
  const save=shadow.querySelector('#inner-save-draft-button')
  save.onclick=()=>saves++
  body.addEventListener('paste',event=>{
    event.preventDefault()
    body.innerHTML=event.clipboardData.getData('text/html')
  })
  const input={community:'example',title:text,html:'<p>正文</p><pre><code>  abc\n  def</code></pre>',markdown:'正文',images:[]}
  assert.equal((await call('ready')).ready,true)
  assert.match((await call('chosen',{...input,handle:'tester',community:'elsewhere'})).error,/位置不符/)
  assert.match((await call('fill',{...input,community:'other'})).error,/位置不符/)
  assert.equal(shadow.querySelector('textarea').value,'')
  const result=await call('fill',input)
  assert.equal(result.filled,true)
  assert.match((await call('ready')).error,/已有内容/)
  const proof={...input,...result}
  assert.ok((await call('save',{...proof,read:true})).error)
  assert.ok((await call('save',{...proof,community:'other'})).error)
  assert.ok((await call('save',proof)).saved)
  body.querySelector('code').textContent='abc\ndef'
  assert.ok((await call('save',proof)).error)
  assert.equal(saves,1)
  assert.equal(posts,0)
  assert.equal(w.location.href,reddit)
})

test('hidden Reddit shadow hosts do not provide editors, stale profile links or a second save action',async t=>{
  const {doc,call}=page(t,reddit,'<div id="old" aria-hidden="true"></div><div id="current"></div>')
  const inactive=doc.querySelector('#old').attachShadow({mode:'open'})
  const current=doc.querySelector('#current').attachShadow({mode:'open'})
  inactive.innerHTML='<input name="title" value="Earlier draft"><textarea name="body"></textarea><button>Save draft</button>'
  current.innerHTML='<input name="title"><textarea name="body"></textarea><button>Save draft</button>'
  let previous=0,correct=0
  inactive.querySelector('button').onclick=()=>previous++
  current.querySelector('button').onclick=()=>correct++
  const input={community:'example',title:text,html:'<p>New draft</p>',markdown:'New draft',images:[]}
  assert.equal((await call('ready')).ready,true)
  const proof=await call('fill',input)
  assert.ok(proof.filled)
  assert.equal((await call('save',{...input,...proof})).saved,true)
  assert.equal(previous,0)
  assert.equal(correct,1)
  assert.equal(inactive.querySelector('input').value,'Earlier draft')
})

test('Reddit will not treat conflicting publish controls or two buttons with the same label as one draft save',async t=>{
  const {doc,call}=page(t,reddit,'<input name="title"><textarea name="body"></textarea><section></section>')
  const input={community:'example',title:text,html:'<p>New draft</p>',markdown:'New draft',images:[]}
  const proof=await call('fill',input)
  assert.ok(proof.filled)
  let clicks=0
  const controls=doc.querySelector('section')
  controls.onclick=event=>{clicks++;event.preventDefault()}
  for(const markup of [
    '<button id="inner-submit-post-button">Save draft</button>',
    '<button aria-label="Save draft">Post</button>',
    '<button data-testid="publish-post">Save draft</button>',
    '<button>Save draft</button><button>Save draft</button>',
    '<form><button>Save draft</button></form>',
    '<a role="button" href="/submit/">Save draft</a>'
  ]){
    controls.innerHTML=markup
    const result=await call('save',{...input,...proof})
    assert.ok(!result.saved,markup)
    assert.equal(clicks,0)
  }
})

test('forum adapters refuse to guess between two visible title or body controls',async t=>{
  for(const url of [stack,reddit]){
    const first=url===stack?'<input id="post-title-input"><textarea id="wmd-input"></textarea>':'<input name="title"><textarea name="body"></textarea>'
    const {doc,call}=page(t,url,first)
    for(const second of url===stack?['<input id="title">','<textarea name="post-text">Old</textarea>']:
      ['<textarea aria-label="Title"></textarea>','<div data-lexical-editor contenteditable="true">Old</div>']){
      doc.body.innerHTML=first+second
      assert.ok(!(await call('ready')).ready)
      const source='A longer question about sample positions in an image. '.repeat(6)
      const filled=await call('fill',{community:'example',title:text,html:source,markdown:source,images:[]})
      assert.ok(!filled.filled)
      assert.equal(doc.querySelector('input').value,'')
      assert.equal(doc.querySelector('textarea').value,'')
    }
  }
})

test('Reddit empty drawer proof requires an explicit count, empty legend and untouched composer',async t=>{
  const {call,doc}=page(t,'https://www.reddit.com/submit/','<input name="title"><textarea name="body"></textarea><section role="dialog"><h2>草稿</h2><span>0/20</span></section>')
  const options={read:true}
  assert.ok((await call('empty',options)).waiting)
  doc.querySelector('section').insertAdjacentHTML('beforeend','<h3>保存草稿，准备就绪后即可发布</h3>')
  assert.ok((await call('empty',options)).empty)
  doc.querySelector('span').textContent='1/20'
  assert.match((await call('empty',options)).error,/停止补存/)
  doc.querySelector('input').value='Other title'
  assert.match((await call('empty',options)).error,/停止补存/)
})

test('Reddit does not select a duplicate, an unrelated link or a delete action',async t=>{
  const {call,doc}=page(t,'https://www.reddit.com/submit/','<input name="title"><textarea name="body"></textarea><section role="dialog"></section>')
  const options={read:true,title:text}
  let clicks=0
  doc.querySelector('section').onclick=event=>{event.preventDefault();clicks++}
  for(const content of ['<a href="https://bad.example/submit">'+text+'</a>','<button aria-label="删除"><span>'+text+'</span></button>','<a href="/r/example/">'+text+'</a>']){
    doc.querySelector('section').innerHTML=content
    assert.ok((await call('select',options)).waiting)
  }
  doc.querySelector('section').innerHTML='<span>'+text+'</span><span>'+text+'</span>'
  assert.match((await call('select',options)).error,/多份同名/)
  assert.equal(clicks,0)
  doc.querySelector('section').innerHTML='<button><span>'+text+'</span></button>'
  assert.ok((await call('select',options)).selected)
  assert.equal(clicks,1)
})

test('Reddit only selects drafts inside the drawer and never matches an unrelated publish control across a shadow root',async t=>{
  const {call,doc}=page(t,'https://www.reddit.com/submit/','<input name="title"><textarea name="body"></textarea><button>Post</button><div id="app"></div>')
  const modal=doc.querySelector('#app').attachShadow({mode:'open'})
  modal.innerHTML='<div role="dialog"><button aria-label="Delete draft"><span id="danger"></span></button><div id="entry"></div></div>'
  const control=modal.querySelector('#danger').attachShadow({mode:'open'})
  control.innerHTML='<span>'+text+'</span>'
  let clicks=0
  doc.body.onclick=()=>clicks++
  assert.ok((await call('select',{read:true,title:'Post'})).waiting)
  assert.ok((await call('select',{read:true,title:text})).waiting)
  control.innerHTML=''
  const entry=modal.querySelector('#entry')
  for(const markup of ['<button type="submit">'+text+'</button>','<button>Post</button>','<a href="/submit/?delete=1">'+text+'</a>']){
    entry.innerHTML=markup
    assert.ok((await call('select',{read:true,title:entry.textContent})).waiting)
  }
  assert.equal(clicks,0)
  entry.innerHTML='<button><span>'+text+'</span></button><span>r/example</span>'
  assert.ok((await call('select',{read:true,title:text})).selected)
  assert.equal(clicks,1)
})

test('Stack Overflow refuses an anonymous question form even if it already exposes both input fields',async t=>{
  const {call,doc}=page(t,stack,'<header><a href="/users/login?returnurl=ask">Log in</a></header><input id="post-title-input"><textarea id="wmd-input"></textarea>')
  assert.ok((await call('ready')).login)
  assert.ok((await call('fill',{title:text})).login)
  assert.equal(doc.querySelector('input').value,'')
})

test('Stack Overflow leaves existing titles, restored questions, tags and drafts alone',async t=>{
  for(const extra of ['<button>Discard draft</button>','<button>Restore draft</button>','<span class="s-tag">tag</span>']){
    const {call,doc}=page(t,stack,'<div id="ask-question-container"><input id="post-title-input"><textarea id="wmd-input"></textarea>'+extra+'</div>')
    assert.match((await call('ready')).error,/已有内容/)
    assert.match((await call('fill',{})).error,/已有内容/)
    assert.equal(doc.querySelector('input').value,'')
  }
  const {call,doc}=page(t,stack,'<input id="post-title-input"><textarea id="wmd-input">earlier answer</textarea>')
  assert.match((await call('ready')).error,/已有内容/)
  assert.equal((await call('inspect',{read:true})).waiting,true)
  assert.equal(doc.querySelector('textarea').value,'earlier answer')
})

test('post image markers keep their original positions without uploading local data',async t=>{
  const {call,doc}=page(t,stack,'<input id="post-title-input"><textarea id="wmd-input"></textarea><button>Post your question</button>')
  const a='linkgoasset'+'a'.repeat(32),b='linkgoasset'+'b'.repeat(32)
  const first='Did the program produce the expected results on this row? '.repeat(5)
  let posts=0
  doc.querySelector('button').onclick=()=>posts++
  const input={title:text,markdown:first+'![test]('+a+') local ![]('+b+') end',html:first+'<img src="'+a+'"> local <img src="'+b+'"> end',images:[{marker:a,source:'https://static.example.org/ok.png'},{marker:b,source:''}]}
  input.postPictures=[...input.markdown.matchAll(/!\[[^\]]*\]\([^)]+\)/g)].map(m=>({from:m.index,to:m.index+m[0].length}))
  assert.match((await call('fill',{...input,postPictures:[]})).error,/配图位置/)
  assert.match((await call('fill',{...input,postPictures:input.postPictures.slice().reverse()})).error,/配图位置/)
  assert.match((await call('fill',{...input,html:'Too short',markdown:'Too short',postPictures:[]})).error,/220/)
  assert.equal(doc.querySelector('input').value,'')
  const proof=await call('fill',{...input,recordPlan:true})
  assert.ok(proof.filled)
  assert.equal(proof.picturePlan,'lp')
  assert.match(proof.source,/\[配图 1\]\(<https:\/\/static.example.org\/ok.png>\) local 〔待补配图 2〕 end/)
  assert.doesNotMatch(proof.source,/linkgoasset/)
  assert.equal((await call('inspect',{read:true,source:true})).source,proof.source)
  assert.equal(posts,0)
})

for(const [name,url,fields] of [
  ['Reddit',reddit,'<input name="title"><textarea name="body"></textarea>'],
  ['Stack Overflow',stack,'<input id="post-title-input"><textarea id="wmd-input"></textarea>']
]){
  test(name+' measures and inserts table picture links without splitting the next cell or decoding entities',async t=>{
    const {doc,call}=page(t,url,fields)
    const marker='linkgoasset'+'a'.repeat(32),source=postImageLink('https://static.example.org/p|q&copy;.png')
    const prefix='How can I keep the original links in a Markdown table? '.repeat(5)
    const token='![图]('+marker+')',markdown=prefix+'\n\n| 图 | 值 |\n| --- | --- |\n| '+token+' | 0 |'
    const html=prefix+'<table><tbody><tr><td><img src="'+marker+'"></td><td>0</td></tr></tbody></table>'
    const from=markdown.indexOf(token)
    const input={community:'example',title:text,markdown,html,recordPlan:true,images:[{marker,source}],postPictures:[{from,to:from+token.length}]}
    for(const [key,valid] of [['old.png','![image](old.png)'],[marker,'![图 [1]](<'+marker+'> "图像")'],[marker,'![图]('+marker+' (说明))']]){
      const prepared={...input,images:[{marker:key,source}],html:html.replace(marker,key),markdown:markdown.replace(token,valid),
        postPictures:[{from,to:from+valid.length}]}
      assert.equal((await call('measure',prepared)).picturePlan,'l')
    }
    for(const fake of ['[文内链接]('+marker+')','!['+marker+'](other)','<img src="'+marker+'">','原文'+token,token+' 后文']){
      const invalid={...input,markdown:markdown.replace(token,fake),postPictures:[{from,to:from+fake.length}]}
      assert.match((await call('measure',invalid)).error,/配图位置/)
      assert.match((await call('fill',invalid)).error,/配图位置/)
      assert.equal(doc.querySelector('textarea').value,'')
    }
    const measured=await call('measure',input)
    const proof=await call('fill',input)
    assert.ok(proof.filled,JSON.stringify(proof))
    const expected=markdown.replace(token,'[配图 1](<https://static.example.org/p%7Cq&amp;copy;.png>)')
    assert.equal(proof.source,expected)
    assert.equal(doc.querySelector('textarea').value,expected)
    assert.equal(measured.markdownSize,expected.length)
    assert.equal(measured.picturePlan,'l')
  })
}

test('a picture in a caption link retains the public outer link but is not counted as a picture link',async t=>{
  const {call}=page(t,stack,'<input id="post-title-input"><textarea id="wmd-input"></textarea>')
  const marker='linkgoasset'+'a'.repeat(32),url='https://example.org/description'
  const image='![]('+marker+')',prefix='Which version of the editor preserves the original picture? '.repeat(5)
  const markdown=prefix+'[see '+image+']('+url+')'
  const from=markdown.indexOf(image)
  const result=await call('fill',{title:text,recordPlan:true,markdown,html:prefix+'<a href="'+url+'">see <img src="'+marker+'"></a>',
    images:[{marker,source:'https://example.org/photo.png'}],publicLinks:[url],postPictures:[{from,to:from+image.length}]})
  assert.equal(result.filled,true)
  assert.equal(result.picturePlan,'t')
  assert.ok(result.source.includes('[see 配图 1]('+url+')'))
  assert.ok(!result.source.includes('photo.png'))
})

test('two images in one caption keep their order and both public addresses outside the original link',async t=>{
  const {call}=page(t,stack,'<input id="post-title-input"><textarea id="wmd-input"></textarea>')
  const a='linkgoasset'+'a'.repeat(32),b='linkgoasset'+'b'.repeat(32)
  const prefix='Can I preserve all picture links in the example? '.repeat(6)
  const url='https://example.org/page'
  const markdown=prefix+'[see ![]('+a+') and ![]('+b+')]('+url+') end'
  const html=prefix+'<a href="'+url+'">see <img src="'+a+'"> and <img src="'+b+'"></a> end'
  const images=[{marker:a,source:'https://example.org/a.png'},{marker:b,source:'https://example.org/b.png'}]
  const linkEnd=markdown.indexOf(' end')
  const postPictures=[...markdown.matchAll(/!\[\]\([^)]+\)/g)].map(m=>({from:m.index,to:m.index+m[0].length,linkEnd}))
  const request={title:text,recordPlan:true,markdown,html,images,publicLinks:[url],postPictures}
  assert.ok((await call('fill',{...request,publicLinks:[]})).error)
  assert.ok((await call('fill',{...request,postPictures:postPictures.map(p=>({...p,linkEnd:p.to-1}))})).error)
  const proof=await call('fill',request)
  assert.equal(proof.picturePlan,'ll')
  assert.equal(proof.source,prefix+'[see 配图 1 and 配图 2]('+url+') [查看配图 1](<https://example.org/a.png>) [查看配图 2](<https://example.org/b.png>) end')
})

test('optional writer activation skips changed tabs, queues and a user switch during a browser drag',async t=>{
  const old=globalThis.chrome
  t.after(()=>{globalThis.chrome=old})
  let active=1,attempts=0,paints=0
  globalThis.chrome={tabs:{
    query:async()=>[{id:active}],
    get:async id=>({id,active:id===active,windowId:1}),
    update:async()=>{
      attempts++
      active=3
      throw Error('Tabs cannot be edited right now')
    }
  }}
  const tab={id:2,windowId:1}
  const paint=()=>{paints++}
  await whileVisible(tab,paint,()=>false)
  assert.equal(attempts,0)
  await whileVisible(tab,paint,prior=>prior.id===1)
  assert.equal(attempts,1)
  await whileVisible(tab,paint,prior=>prior.id===1)
  assert.equal(attempts,1)
  assert.equal(active,3)
  assert.equal(paints,0)
})

for(const change of ['switch','move'])test('restoring the editor after a refused tab change respects a user '+change,async t=>{
  const old=globalThis.chrome
  t.after(()=>{globalThis.chrome=old})
  let active=1,originalWindow=1,paints=0
  const requests=[]
  globalThis.chrome={tabs:{
    query:async()=>[{id:active}],
    get:async id=>({id,active:id===active,windowId:id===1?originalWindow:1}),
    update:async id=>{
      requests.push(id)
      if(id===1&&requests.length===2){
        if(change==='switch')active=3
        else originalWindow=2
        throw Error('Tabs cannot be edited right now')
      }
      active=id
    }
  }}
  await whileVisible({id:2,windowId:1},()=>{paints++},prior=>prior.id===1)
  assert.deepEqual(requests,[2,1])
  assert.equal(paints,1)
  assert.equal(active,change==='switch'?3:2)
})

test('foreground activation restores only the original still-active tab, never replays the writer',async t=>{
  let active=1,runs=0
  const old=globalThis.chrome
  t.after(()=>{globalThis.chrome=old})
  globalThis.chrome={tabs:{
    query:async()=>[{id:active}],update:async id=>{active=id},
    get:async id=>({id,active:id===active,windowId:1})
  }}
  const tab={id:2,windowId:1}
  await assert.rejects(whileVisible(tab,()=>{runs++;assert.equal(active,2);throw Error('stopped')}),/stopped/)
  assert.equal(active,1)
  assert.equal(runs,1)
  await whileVisible(tab,()=>{active=3})
  assert.equal(active,3)
})

test('cloud uploads import once, checkpoint the exact document, then reopen it without rewriting',async t=>{
  let uploaded=false
  const {seen,tabs}=browser(t,({action,input,current})=>{
    if(action==='ready')return {account:'mine'}
    if(action==='find')return uploaded?{url:documentLink('tencentdocs',tencentId)}:{waiting:true}
    if(action==='import'){
      assert.equal(current.url,tencent)
      assert.equal(input.word,'UEsDBA==')
      uploaded=true
      return {sent:true}
    }
    if(action==='read'){
      assert.equal(current.url,documentLink('tencentdocs',tencentId))
      assert.equal(input.id,tencentId)
      return {opened:true}
    }
    assert.fail(action)
  })
  const message={platform:'tencentdocs',destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,word:'UEsDBA=='}
  const records=[]
  const result=await driveDocument(message,()=>{},id=>records.push(id))
  assert.deepEqual(records,[tencentId])
  assert.equal(result.url,documentLink('tencentdocs',tencentId))
  assert.deepEqual(await driveDocument({...message,verifyOnly:true,receiptId:tencentId},()=>{},()=>assert.fail('second checkpoint')),result)
  assert.equal(seen.filter(v=>v==='import').length,1)
  assert.equal(seen.filter(v=>v==='read').length,2)
  assert.equal(tabs.size,1)
})

test('Tencent confirms the same account from the picker through DOCX import, owner row, reopen and later read-only check',async t=>{
  const views=new Map(),receipts=[]
  let uploads=0
  const platform='tencentdocs',editor=documentLink(platform,tencentId)
  const {seen,tabs}=browser(t,async({action,current,input,func})=>{
    assert.equal(func,drivePage)
    if(!views.has(current.id)){
      if(current.url===editor){
        const view=page(t,editor,'<div contenteditable="true">正文中保留了最末一段。</div>')
        view.doc.title=docTitle+' · 腾讯文档'
        views.set(current.id,view)
      }else{
        assert.equal(current.url,tencent)
        // Some versions show the account and login method as the very
        // first lines of the page. File owners can have nickname classes.
        const html=driveHtml(platform,'<main></main><p>保存至：腾讯文档 / 云盘</p><button id="local">选择文件</button><input type="file" accept=".docx">')
          .replace('class="user-name"','').replace('?time=1','?time='+current.id)
        const view=page(t,tencent,html)
        const field=view.doc.querySelector('input')
        Object.defineProperty(field,'files',{writable:true,value:[]})
        view.doc.querySelector('#local').onclick=()=>field.click()
        const render=()=>{
          view.doc.querySelector('main').innerHTML='<li><span class="nick">其他文件的所有者</span></li>'+row()
          view.doc.querySelector('img').src='https://example.org/account/1?changed=1'
        }
        if(uploads)render()
        field.onchange=()=>{uploads++;render()}
        views.set(current.id,view)
      }
    }
    return views.get(current.id).call(action,input)
  })
  const picker=await driveFolders(platform,docTitle)
  assert.equal(picker.duplicate,undefined)
  const message={platform,taskId:uuid,title:docTitle,destination:{id:picker.folders[0].id,account:picker.account},word:'UEsDBA=='}
  const result=await driveDocument(message,()=>{},id=>receipts.push(id))
  assert.equal(result.url,editor)
  assert.deepEqual(receipts,[tencentId])
  const verified=await driveDocument({...message,word:undefined,verifyOnly:true,receiptId:tencentId},()=>{},()=>assert.fail('duplicate checkpoint'))
  assert.deepEqual(verified,result)
  assert.equal((await driveFolders(platform,docTitle)).duplicate,true)
  assert.equal((await driveFolders(platform,docTitle,true)).existingUrl,editor)
  assert.equal(uploads,1)
  assert.equal(seen.filter(action=>action==='read').length,3)
  assert.equal(tabs.size,1)
})

test('a hidden cloud editor can finish rendering in the same tab without replaying the upload',async t=>{
  const address=documentLink('tencentdocs',tencentId)
  let first,background=0,foreground=0
  const {seen,tabs}=browser(t,({action,current,active})=>{
    if(action==='ready')return {account:'mine'}
    if(action==='find')return {mentioned:true,url:address}
    if(action==='read'){
      first??=current.id
      assert.equal(current.id,first)
      if(!active){background++;return {waiting:true,stage:'文档编辑器'}}
      foreground++
      return {opened:true}
    }
    assert.fail('unexpected action '+action)
  })
  const result=await driveFolders('tencentdocs',docTitle,true)
  assert.equal(result.existingUrl,address)
  assert.ok(background>0)
  assert.equal(foreground,1)
  assert.equal(tabs.size,1)
  assert.equal((await chrome.tabs.get(0)).active,true)
  assert.ok(!seen.includes('import'))
})

test('DingTalk waits for a stable visible profile before binding the drive or comparing rows',async t=>{
  let observations=0
  const {seen}=browser(t,({action,active,input})=>{
    if(action==='ready'){
      if(!active)return {account:'placeholder'}
      return {account:++observations<4?'loading':'mine'}
    }
    if(action==='find'){
      assert.equal(input.account,'mine')
      return {mentioned:true}
    }
    assert.fail('unexpected '+action)
  })
  const folders=await driveFolders('dingtalk',docTitle)
  assert.equal(folders.account,'mine')
  assert.ok(folders.duplicate)
  assert.ok(!seen.includes('import'))
})

for(const platform of ['dingtalk','tencentdocs','stackoverflow'])test(platform+' suspends during submission without blocking a second editor in the same window',async t=>{
  const document=platform!=='stackoverflow'
  const entered=Promise.withResolvers()
  const arrived=Promise.withResolvers()
  const {tabs,seen}=browser(t,({action,active})=>{
    if(action==='ready'||action==='mode')return {ready:true,account:'mine'}
    if(action==='find')return {mentioned:false}
    assert.equal(action,document?'import':'fill')
    assert.equal(active,platform!=='tencentdocs')
    entered.resolve()
    return arrived.promise
  })
  t.mock.method(AbortSignal,'timeout',ms=>{
    assert.ok(ms>=2000&&ms<=120000)
    const controller=new AbortController()
    setImmediate(()=>controller.abort())
    return controller.signal
  })
  const target=await chrome.tabs.create({url:reddit})
  let activations=0
  const send=document?driveDocument({platform,destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,word:'UEsDBA=='},()=>{}):
    communityPost({...submission,platform,destination:undefined},()=>{})
  const failure=assert.rejects(send,e=>e.needsCheck&&/未响应/.test(e.message))
  await entered.promise
  const next=whileVisible(target,async()=>{
    assert.ok((await chrome.tabs.get(target.id)).active)
    activations++
  })
  await Promise.all([failure,next])
  assert.equal(activations,1)
  assert.ok((await chrome.tabs.get(0)).active)
  assert.equal(tabs.size,document?2:3)
  arrived.resolve({sent:true,filled:true})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(seen.filter(v=>v===(document?'import':'fill')).length,1)
  assert.ok(!seen.includes('save'))
})

test('two concurrent foreground phases restore the studio even when the first one fails',async t=>{
  browser(t,()=>assert.fail('unexpected script'))
  const first=await chrome.tabs.create({url:ding}),second=await chrome.tabs.create({url:reddit})
  const order=[]
  const one=whileVisible(first,async()=>{
    order.push('begin')
    await Promise.resolve()
    assert.equal((await chrome.tabs.get(first.id)).active,true)
    order.push('end')
    throw Error('early exit')
  })
  const two=whileVisible(second,async()=>{
    order.push('next')
    assert.equal((await chrome.tabs.get(second.id)).active,true)
  })
  await Promise.all([assert.rejects(one,/early exit/),two])
  assert.deepEqual(order,['begin','end','next'])
  assert.equal((await chrome.tabs.get(0)).active,true)
})

test('a slow re-open sends the long article for comparison once, after the visible editor settles',async t=>{
  let probes=0,reads=0,uploaded=false
  const html='<p>'+'一次性核对'.repeat(2000)+'</p>'
  const {seen}=browser(t,({action,input})=>{
    if(action==='ready')return {account:'mine'}
    if(action==='find')return uploaded?{mentioned:true,url:'https://docs.qq.com'+tencentId}:{waiting:true}
    if(action==='import'){uploaded=true;return {sent:true}}
    if(action==='read'){
      if(!input.html){
        if(++probes<3)return {waiting:true}
        return {opened:true,bodyLength:probes===3?0:probes===4?5:10000}
      }
      reads++
      assert.equal(input.html,html)
      return {opened:true,checks:{body:'text'}}
    }
    assert.fail(action)
  })
  const message={platform:'tencentdocs',destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,html,word:'UEsDBA==',integrityVersion:1}
  const receipt=await driveDocument(message,()=>{},()=>{})
  assert.equal(receipt.integrity.body,'text')
  assert.ok(probes>=6)
  assert.equal(reads,1)
  assert.equal(seen.filter(v=>v==='import').length,1)
})

test('a temporarily stable prefix and late pictures cannot end a cloud read early',async t=>{
  const html='<p>完整内容<img src="private"></p>'
  const hints=[{bodyLength:0},{bodyLength:2},{bodyLength:2},{bodyLength:4},{bodyLength:4},{bodyLength:4,loadedImages:1}]
  let reads=0,uploaded=false,probes=0
  const {seen}=browser(t,({action,input})=>{
    if(action==='ready')return {account:'mine'}
    if(action==='find')return uploaded?{mentioned:true,url:'https://docs.qq.com'+tencentId}:{waiting:true}
    if(action==='import'){uploaded=true;return {sent:true}}
    if(action==='read'){
      if(input.probe){
        assert.equal(input.html,undefined)
        return {opened:true,loadedImages:0,...hints[Math.min(probes++,hints.length-1)]}
      }
      reads++
      return {opened:true,checks:probes>=hints.length?{body:'text',images:'loaded'}:undefined}
    }
    assert.fail(action)
  })
  const message={platform:'tencentdocs',destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,html,
    word:'UEsDBA==',integrityVersion:1,driveHint:{characters:4,pictures:1}}
  const receipt=await driveDocument(message,()=>{},()=>{})
  assert.equal(receipt.integrity.images,'loaded')
  assert.equal(reads,1)
  assert.equal(seen.filter(s=>s==='import').length,1)
})

test('a late drive row prevents the import, a changed account cannot take the receipt',async t=>{
  let count=0,owner='mine'
  const {seen}=browser(t,({action})=>{
    if(action==='ready')return {account:owner}
    if(action==='find')return {mentioned:++count>=4}
    assert.fail('unexpected action '+action)
  })
  const message={platform:'dingtalk',destination:{account:owner,id:'personal-drive'},taskId:uuid,title:docTitle,word:'UEsDBA=='}
  assert.equal((await driveFolders('dingtalk',docTitle)).duplicate,true)
  await assert.rejects(driveDocument(message,()=>{}),/同名文档/)
  owner='another account'
  await assert.rejects(driveDocument({...message,verifyOnly:true,receiptId:dingId},()=>{}),/匹配原文档账号/)
  assert.ok(!seen.includes('import'))
  assert.ok(!seen.includes('read'))
})

test('a read-only same-title lookup never writes a receipt or imports anything',async t=>{
  const {seen,storage}=browser(t,({action})=>{
    if(action==='ready')return {account:'mine'}
    if(action==='find')return {mentioned:true,url:'https://docs.qq.com'+tencentId+'?from=desktop'}
    if(action==='read')return {opened:true}
    assert.fail(action)
  })
  const result=await driveFolders('tencentdocs',docTitle,true)
  assert.equal(result.existingUrl,'https://docs.qq.com'+tencentId)
  assert.equal(result.duplicate,true)
  assert.ok(!seen.includes('import'))
  assert.deepEqual(storage,{})
})

test('a Feishu login redirect inside a personal-document read stays an actionable login error',async t=>{
  const {seen}=browser(t,()=>({login:true}))
  await assert.rejects(readPersonalFeishu({integrityVersion:1,title:docTitle,html:'<p>正文</p>'},
    'https://my.feishu.cn/docx/Abcd1234567890',true),/请登录飞书/)
  assert.deepEqual(seen,['read'])
})
test('drive interruptions after file selection are uncertain and only allow readback',async t=>{
  let uploaded=false
  const {seen}=browser(t,({action})=>{
    if(action==='ready')return {account:'mine'}
    if(action==='find')return uploaded?{mentioned:true,url:'https://docs.qq.com'+tencentId}:{waiting:true}
    if(action==='import'){uploaded=true;throw Error('connection dropped')}
    if(action==='read')return {opened:true}
    assert.fail(action)
  })
  const message={platform:'tencentdocs',destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,word:'UEsDBA=='}
  await assert.rejects(driveDocument(message,()=>{}),error=>error.needsCheck&&/connection dropped/.test(error.message))
  await assert.rejects(driveDocument({...message,verifyOnly:true},()=>{},()=>assert.fail('title only')),
    error=>error.needsCheck&&/正文/.test(error.message))
  assert.equal(seen.filter(v=>v==='import').length,1)
})

const submission={platform:'reddit',taskId:uuid,title:text,markdown:'New draft',html:'<p>New draft</p>',images:[],destination:{id:'example'}}
for(const platform of ['reddit','stackoverflow'])for(const type of ['late recovery','brief match']){
  test(platform+' requires a stable restored draft on '+type,async t=>{
    const question=platform==='stackoverflow'
    const expected='New draft'
    const hash=await imageDigest(JSON.stringify([platform,text,expected,[],[]]))
    let inspected=0
    const {seen}=browser(t,({action,input})=>{
      if(action==='ready'||action==='mode')return {ready:true}
      if(action!=='inspect')assert.fail(action)
      let actual=expected
      if(!question||input.source){
        inspected++
        if(type==='late recovery'?inspected<=2:inspected>(question?1:2))actual='An older version'
      }
      return {title:text,text:actual,links:[],code:[],...(question?{source:actual,markdown:true}:{address:reddit+'?draft='+uuid})}
    })
    const verify=()=>communityPost({...submission,platform,bodyDigest:hash,receiptId:hash,verifyOnly:true},()=>{})
    if(type==='late recovery')assert.ok((await verify()).url)
    else await assert.rejects(verify(),/不一致|变化/)
    assert.ok(!seen.includes('fill')&&!seen.includes('save'))
  })
}
test('Reddit avoids drawer selection when the writer has already restored a matching draft',async t=>{
  const hash=await imageDigest(JSON.stringify(['reddit',text,'New draft',[],[]]))
  let hydrated=false
  const {seen}=browser(t,({action})=>{
    if(action==='ready')return {ready:true}
    if(action==='list'){hydrated=true;return {loaded:true}}
    if(action==='inspect')return hydrated?{title:text,text:'New draft',links:[],code:[],address:reddit+'?draft='+uuid}:{waiting:true}
    assert.fail(action)
  })
  const receipt=await communityPost({...submission,bodyDigest:hash,receiptId:hash,verifyOnly:true},()=>{})
  assert.ok(receipt.url)
  assert.ok(!seen.includes('select')&&!seen.includes('save'))
})
test('Reddit checks the signed-in author even for a post addressed to a community',async t=>{
  const hash=await imageDigest(JSON.stringify(['reddit',text,'New draft',[],[]]))
  let owner='other'
  const {seen}=browser(t,({action})=>{
    if(action==='ready')return {ready:true}
    if(action==='inspect')return {title:text,text:'New draft',links:[],code:[],owner,address:reddit+'?draft='+uuid}
    assert.fail(action)
  })
  await bindDraftAccount('reddit',uuid,'tester',false)
  const verify=()=>communityPost({...submission,bodyDigest:hash,receiptId:hash,verifyOnly:true},()=>{})
  await assert.rejects(verify(),/账号/)
  owner='tester'
  assert.ok((await verify()).url)
  assert.ok(!seen.includes('fill')&&!seen.includes('save'))
})
test('Reddit writes only to the selected community and verifies the real draft before offering its link',async t=>{
  const result={title:text,text:'New draft',links:[],code:[]}
  const {seen,tabs}=browser(t,({action,current,active,input})=>{
    if(action==='ready'||action==='chosen')return {ready:true}
    if(action==='choose')return {choosing:true}
    if(action==='ownProfile')return {handle:'tester'}
    if(action==='fill'){
      assert.equal(current.url,reddit)
      assert.equal(input.community,'example')
      assert.ok(active)
      assert.deepEqual(input.images,[{marker:'image1',source:''}])
      return {...result,filled:true}
    }
    if(action==='save'){assert.ok(active);return {saved:true}}
    if(action==='outcome')return {waiting:true}
    if(action==='list')return {listed:true}
    if(action==='select'){current.url=reddit+'?draft='+uuid;return {selected:true}}
    if(action==='inspect')return current.url.includes('?draft=')?{...result,address:current.url}:{waiting:true}
    assert.fail(action)
  })
  await assert.rejects(communityPost({...submission,destination:undefined},()=>{}),/先选择/)
  await assert.rejects(communityPost({...submission,destination:{id:'../../profile'}},()=>{}),/先选择/)
  const checkpoints=[]
  const record=await communityPost({...submission,images:[{marker:'image1',source:'https://cdn.example.org/private?k=secret'}]},()=>{},(...values)=>checkpoints.push(values))
  const link=draftLink('reddit',record.url)
  assert.equal(link.direct,true)
  assert.ok(record.url.startsWith(reddit+'?draft='+uuid+'#linkgo-'))
  assert.deepEqual(checkpoints,[[link.id,undefined,link.id]])
  assert.equal(seen.filter(v=>v==='save').length,1)
  assert.equal(tabs.size,1)
})

test('Reddit never confirms an identical title and body reopened under a different community',async t=>{
  const draft={title:text,text:'New draft',links:[],code:[]}
  let selected=false
  const {seen}=browser(t,({action})=>{
    if(action==='ready'||action==='chosen')return {ready:true}
    if(action==='list')return {listed:true}
    if(action==='select'){selected=true;return {selected:true}}
    if(action==='inspect')return selected?{...draft,address:'https://www.reddit.com/r/other/submit/?draft='+uuid}:{waiting:true}
    if(action==='choose')return {choosing:true}
    if(action==='ownProfile')return {handle:'tester'}
    if(action==='fill')return {...draft,filled:true}
    if(action==='save')return {saved:true}
    if(action==='outcome')return {waiting:true}
    assert.fail(action)
  })
  await assert.rejects(communityPost(submission,()=>{},()=>{}),error=>error.needsCheck&&/社区与本次选择不一致/.test(error.message))
  assert.equal(seen.filter(action=>action==='save').length,1)
})

test('a non-empty Reddit drawer or changed Reddit repair content cannot trigger a save',async t=>{
  let empty=false
  const {seen}=browser(t,({action})=>{
    if(action==='ready'||action==='chosen')return {ready:true}
    if(action==='list')return {listed:true}
    if(action==='empty')return empty?{empty:true}:{waiting:true}
    if(action==='choose')return {choosing:true}
    if(action==='ownProfile')return {handle:'tester'}
    if(action==='fill')return {filled:true,title:text,text:'different draft',links:[],code:[]}
    assert.fail('unexpected '+action)
  })
  const message={...submission,repair:true,resumeReddit:true,receiptId:digest,bodyDigest:digest}
  await assert.rejects(communityPost(message,()=>{}),/草稿箱/)
  assert.ok(!seen.includes('fill'))
  empty=true
  await assert.rejects(communityPost(message,()=>{}),/原送稿内容不一致/)
  assert.ok(!seen.includes('save'))
})

test('Stack Overflow only autosaves, checks Markdown again and rejects a changed code block',async t=>{
  const raw='The result is &#91;1&#93;.\n\x60\x60\x60py\n  print(1)\n\x60\x60\x60'
  const restored=raw.replace('&#91;1&#93;', '\\[1\\]')
  let changed=false
  const sample=source=>({title:text,source,text:source.replace(/\s+/g,' '),links:[],code:[]})
  const {seen}=browser(t,({current,action,input})=>{
    assert.equal(current.url,stack)
    if(action==='ready'||action==='mode')return {ready:true}
    if(action==='fill')return {...sample(raw),filled:true}
    if(action==='inspect'){
      assert.ok(input.read)
      return sample(changed?restored.replace('  print','print'):restored)
    }
    assert.fail('unexpected '+action)
  })
  const message={...submission,platform:'stackoverflow',destination:undefined}
  const result=await communityPost(message,()=>{},()=>{})
  const id=draftLink('stackoverflow',result.url).id
  assert.ok(!seen.includes('save'))
  changed=true
  await assert.rejects(communityPost({...message,verifyOnly:true,bodyDigest:id,receiptId:id},()=>{}),/不一致/)
  assert.equal(seen.filter(v=>v==='fill').length,1)
})

test('a stale Reddit repair cannot replace an extension checkpoint or turn a check into a write',async t=>{
  const {startDelivery,deliveryStatus}=await import('../../extension/deliveryJobs.js')
  browser(t,()=>assert.fail('unexpected tab'))
  const origin='http://127.0.0.1:5176'
  const attempt={platform:'reddit',type:'deliveryStart',taskId:'resume-post',attempt:'1'}
  const run=(options,complete)=>startDelivery({...attempt,...options},origin,complete,{waitForResult:true})
  const hash=await imageDigest('original')
  const blocked=()=>assert.fail('must not save')
  await assert.rejects(run({repair:true,resumeReddit:true,requireDraftId:true,receiptId:hash,bodyDigest:hash},blocked),/尚无可修复/)
  await run({},async(_,report,checkpoint)=>{
    await checkpoint(hash,undefined,hash)
    throw Object.assign(Error('not yet confirmed'),{needsCheck:true})
  })
  assert.equal((await deliveryStatus(attempt,origin)).result.hasDraftId,true)
  await assert.rejects(run({repair:true,resumeReddit:true,verifyOnly:true,requireDraftId:true},blocked),/尚无可修复/)
  await run({resumeReddit:true,repair:true,requireDraftId:true,receiptId:digest,bodyDigest:digest,attempt:'2'},async message=>{
    assert.equal(message.receiptId,hash)
    assert.equal(message.bodyDigest,hash)
    return {url:'https://www.reddit.com/submit/#linkgo-'+hash}
  })
  assert.equal((await deliveryStatus(attempt,origin)).result.url,'https://www.reddit.com/submit/#linkgo-'+hash)
  await assert.rejects(run({repair:true,resumeReddit:true,requireDraftId:true,attempt:'3'},blocked),/尚无可修复/)
})

for(const [p,url] of [['tencentdocs',tencent],['dingtalk',ding]]){
  test(p+' does not import when the upload breadcrumb changes or two upload panels disagree',async t=>{
    const home=p==='tencentdocs'?'保存至：腾讯文档 / 云盘':'上传至：个人账号 / 我的文档'
    const menu=p==='tencentdocs'?'':'<li role="menuitem">导入为在线文档</li>'
    for(const before of [true,false]){
      const {doc,call}=page(t,url,driveHtml(p,menu+'<p>'+home+'</p><button id="local">选择文件</button><input type="file" accept=".docx">'))
      const {account}=await call('ready')
      const field=doc.querySelector('input')
      let uploads=0
      Object.defineProperty(field,'files',{writable:true,value:[]})
      field.onchange=()=>uploads++
      if(before)doc.body.insertAdjacentHTML('beforeend','<p>'+home+' / 团队目录</p>')
      doc.querySelector('#local').onclick=()=>{
        if(!before)doc.querySelector('p').textContent=home+' > 团队目录'
        field.click()
      }
      const result=await call('import',{account,name:docTitle,word:'UEsDBA=='})
      assert.equal(uploads,0,'destination changed '+(before?'before':'after')+' selection')
      assert.match(result.error,/位置|目录/)
    }
  })
  test(p+' requires the exact personal root, including for split breadcrumb labels and lookalike folder names',async t=>{
    const verb=p==='tencentdocs'?'保存至':'上传至'
    const folder=p==='tencentdocs'?'腾讯文档 / 云盘':'个人账号 / 我的文档'
    const menu=p==='dingtalk'?'<li role="menuitem">导入为在线文档</li>':''
    const {doc,call}=page(t,url,driveHtml(p,menu+'<p><span>'+verb+'：</span><span>'+folder+'</span><span>备份</span></p>'+
      '<button id="local">选择文件</button><input type="file" accept=".docx">'))
    const {account}=await call('ready')
    const field=doc.querySelector('input')
    let changes=0
    Object.defineProperty(field,'files',{writable:true,value:[]})
    field.onchange=()=>changes++
    doc.querySelector('#local').onclick=()=>field.click()
    const upload=()=>call('import',{account,name:docTitle,word:'UEsDBA=='})
    assert.match((await upload()).error,/位置|目录/)
    assert.equal(changes,0)
    doc.querySelector('p span:last-child').remove()
    assert.equal((await upload()).sent,true)
    assert.equal(changes,1)
  })

  test(p+' ignores an unrelated picker and stops if two eligible file controls open at the same time',async t=>{
    const home=p==='tencentdocs'?'保存至：腾讯文档 / 云盘':'上传至：个人账号 / 我的文档'
    const menu=p==='dingtalk'?'<li role="menuitem">导入为在线文档</li>':''
    const {doc,call}=page(t,url,driveHtml(p,menu+'<p>'+home+'</p><button id="local">选择文件</button>'+
      '<input type="file" accept="*/*"><input type="file" accept=".docx">'))
    const fields=[...doc.querySelectorAll('input')]
    const {account}=await call('ready')
    const events=[]
    fields.forEach((field,i)=>{
      Object.defineProperty(field,'files',{writable:true,value:[]})
      field.onchange=()=>events.push(i)
    })
    doc.querySelector('button').onclick=()=>fields[0].click()
    const upload=()=>call('import',{account,name:docTitle,word:'UEsDBA=='})
    assert.ok((await upload()).error)
    doc.querySelector('#local').onclick=()=>fields.forEach(el=>el.click())
    assert.ok((await upload()).error)
    assert.deepEqual(events,[])
    doc.querySelector('#local').onclick=()=>fields[1].click()
    assert.equal((await upload()).sent,true)
    assert.deepEqual(events,[1])
  })

  test(p+' an account header rendered with CSS instead of an image has the same identity',async t=>{
    const {doc,call}=page(t,url,driveHtml(p))
    const {account}=await call('ready')
    doc.querySelector('img').outerHTML='<div class="avatar" style="background-image:url(https://example.org/account/1?rev=2)"></div>'
    assert.equal((await call('ready')).account,account)
    doc.querySelector('.avatar').style.backgroundImage='url(https://example.org/account/2)'
    assert.notEqual((await call('ready')).account,account)
  })
}
test('Tencent ignores a file label that happens to have the login method as its name',async t=>{
  const {doc,call}=page(t,tencent,driveHtml('tencentdocs').replace('<div>微信登录</div>','')+'<main>\n另一个作者\n微信登录\n</main>')
  const key=await call('ready')
  doc.querySelector('main').textContent='\n文件夹\n'
  assert.equal(key.account,(await call('ready')).account)
})

for(const platform of ['reddit','stackoverflow']){
  const isReddit=platform==='reddit'
  const fields=isReddit?'<input name="title"><textarea name="body"></textarea>':
    '<input id="post-title-input"><textarea id="wmd-input"></textarea>'
  const source='Can the same form be reloaded safely while a draft is being edited? '.repeat(6)
  const input={title:text,community:isReddit?'example':undefined,handle:isReddit?'tester':undefined,
    markdown:source,html:'<p>'+source+'</p>',images:[]}
  for(const change of ['disabled','readonly','hidden','second field','stale session','disabled on focus']){
    test(platform+' checks the active editor again after the title on '+change,async t=>{
      const {call,doc}=page(t,isReddit?reddit:stack,fields)
      const subject=doc.querySelector('input'),body=doc.querySelector('textarea')
      let writes=0
      body.oninput=()=>writes++
      if(change==='disabled on focus')body.onfocus=()=>{body.readOnly=true}
      subject.oninput=()=>{
        if(change==='hidden')body.setAttribute('aria-hidden','true')
        if(change==='disabled')body.disabled=true
        if(change==='readonly')body.readOnly=true
        if(change==='stale session')doc.body.insertAdjacentHTML('afterbegin','<header><button>Log In</button></header>')
        if(change==='second field')doc.body.insertAdjacentHTML('beforeend',fields)
      }
      const result=await call('fill',input)
      assert.equal(writes,0)
      assert.equal(body.value,'')
      assert.ok(result.error&&result.started)
    })
  }
  test(platform+' never touches a locked subject or body even on a blank form',async t=>{
    const {call,doc}=page(t,isReddit?reddit:stack,fields)
    doc.querySelector('textarea').setAttribute('aria-disabled','true')
    const result=await call('fill',input)
    assert.equal(doc.querySelector('input').value,'')
    assert.equal(doc.querySelector('textarea').value,'')
    assert.ok(result.error)
    assert.ok(!result.started)
  })
  test(platform+' does not issue a proof from a detached textarea after a rerender',async t=>{
    const {call,doc}=page(t,isReddit?reddit:stack,fields)
    const area=doc.querySelector('textarea')
    area.oninput=()=>area.replaceWith(area.cloneNode(false))
    const result=await call('fill',input)
    assert.ok(result.error&&result.started)
    assert.ok(!result.filled)
  })
}

test('Reddit stops before writing or saving with a different visible profile',async t=>{
  const {doc,call}=page(t,reddit,'<header><a href="/user/someone/">View Profile</a></header><input name="title"><textarea name="body"></textarea><button>Save draft</button>')
  const identity={handle:'tester',community:'example'}
  const input={title:text,markdown:'Forum',html:'<p>Forum</p>',images:[],...identity}
  const other=await call('fill',input)
  assert.match(other.error||'',/账号|资料/)
  assert.equal(doc.querySelector('input').value,'')
  const link=doc.querySelector('a')
  link.href='/user/tester/'
  const filled=await call('fill',input)
  assert.ok(filled.filled,filled.error)
  let clicks=0
  doc.querySelector('button').onclick=()=>clicks++
  link.href='/user/another/'
  const result=await call('save',{...filled,...identity})
  assert.match(result.error||'',/账号|资料/)
  assert.equal(clicks,0)
})

test('Reddit allows an automatically restored post to finish loading before opening the drawer',async t=>{
  const {call,doc}=page(t,reddit,'<input name="title"><textarea name="body"></textarea><button>Drafts</button>')
  let clicks=0
  doc.querySelector('button').onclick=()=>clicks++
  doc.querySelector('input').value=text
  assert.equal((await call('list',{title:text,read:true})).waiting,true)
  doc.querySelector('textarea').value='Hydrated'
  assert.equal((await call('list',{title:text,read:true})).loaded,true)
  assert.equal(clicks,0)
})

test('Stack Overflow stops before inserting text if an old tag or an attachment hydrates while setting the title',async t=>{
  for(const extra of ['<span class="s-tag">python</span>','<input id="tagnames" value="python">','<button>Restore draft</button>']){
    const {doc,call}=page(t,stack,'<section id="ask-question-container"><input id="post-title-input"><textarea id="wmd-input"></textarea></section>')
    doc.querySelector('input').oninput=()=>doc.querySelector('section').insertAdjacentHTML('beforeend',extra)
    const raw='How can the following example skip an empty cell in a CSV file? '.repeat(5)
    const result=await call('fill',{title:text,markdown:raw,html:'<p>'+raw+'</p>',images:[]})
    assert.equal(doc.querySelector('textarea').value,'')
    assert.ok(result.started&&result.error)
  }
})

test('a rich post cannot silently lose the code indentation or a hyperlink during the initial paste',async t=>{
  const html='<p>Examine <a href="https://example.org/api">the API</a></p><pre><code>for x in rows:\n    print(x)\n</code></pre>'
  for(const change of [s=>s.replace('    print','print'),s=>s.replace(/<\/?a[^>]*>/g,''),s=>s.replace('/api','/wrong')]){
    const {call,doc}=page(t,reddit,'<input name="title"><div data-lexical-editor contenteditable="true"></div>')
    const body=doc.querySelector('div')
    body.onpaste=event=>{event.preventDefault();body.innerHTML=change(event.clipboardData.getData('text/html'))}
    const result=await call('fill',{title:text,community:'example',html,images:[],markdown:'test'})
    assert.equal(result.filled,undefined)
    assert.match(result.error,/代码|链接/)
    assert.ok(result.started)
  }
})

test('first Markdown paste checks meaningful whitespace before recording a proof',async t=>{
  const markdown='What is the cause of this indentation issue? '.repeat(6)+'\n\n~~~py\nif ok:\n    print(0)\n~~~'
  const {doc,call}=page(t,stack,'<input id="post-title-input"><textarea id="wmd-input"></textarea>')
  const body=doc.querySelector('textarea')
  body.oninput=()=>body.value=body.value.replace('    print','print')
  const result=await call('fill',{title:text,html:'<p>Question</p>',markdown,images:[]})
  assert.equal(result.filled,undefined)
  assert.match(result.error,/正文|代码/)
})

test('a read-only Reddit retry still requires the originally selected board, even if the text is identical',async t=>{
  const draft={title:text,text:'New draft',links:[],code:[]}
  const hash=await imageDigest(JSON.stringify(['reddit',text,draft.text,[],[]]))
  let address='https://www.reddit.com/r/mistake/submit/?draft='+uuid
  const {seen}=browser(t,({action})=>{
    if(action==='ready')return {ready:true}
    if(action==='inspect')return {...draft,address}
    assert.fail(action)
  })
  const repeat=()=>communityPost({...submission,receiptId:hash,bodyDigest:hash,verifyOnly:true},()=>{})
  await assert.rejects(repeat(),/社区与本次选择不一致/)
  address=undefined
  await assert.rejects(repeat(),/社区/)
  address=reddit+'?draft='+uuid
  assert.equal((await repeat()).url,address+'#linkgo-'+hash)
  assert.ok(!seen.includes('fill')&&!seen.includes('save'))
})

test('a read-only personal Reddit post cannot be attributed to a different named profile',async t=>{
  const draft={title:text,text:'New draft',links:[],code:[]}
  const hash=await imageDigest(JSON.stringify(['reddit',text,draft.text,[],[]]))
  let profile='someoneelse'
  const {seen}=browser(t,({action})=>{
    if(action==='ready')return {ready:true}
    if(action==='inspect')return {...draft,profile}
    assert.fail(action)
  })
  await bindDraftAccount('reddit',uuid,'tester',false)
  const repeat=()=>communityPost({...submission,receiptId:hash,bodyDigest:hash,verifyOnly:true,destination:{id:'@me'}},()=>{})
  await assert.rejects(repeat(),/账号|个人资料/)
  profile=undefined
  await assert.rejects(repeat(),/个人资料/)
  profile='tester'
  assert.ok((await repeat()).url)
  assert.ok(!seen.includes('fill')&&!seen.includes('save'))
})

test('a read-only post recovery keeps the indexed picture plan next to the original proof, ignoring stale UI hints',async t=>{
  const {startDelivery,deliveryStatus}=await import('../../extension/deliveryJobs.js')
  browser(t,()=>assert.fail('unexpected navigation'))
  const origin='http://127.0.0.1:5176'
  const task={platform:'stackoverflow',taskId:'interrupted-image-plan',attempt:'1',type:'deliveryStart',integrityVersion:1,picturePlan:'lll'}
  const run=(options,delivery)=>startDelivery({...task,...options},origin,delivery,{waitForResult:true})
  const interrupt=()=>{throw Object.assign(Error('interrupted'),{needsCheck:true})}
  await run({},async(message,report,checkpoint)=>{
    assert.equal(message.picturePlan,undefined)
    await checkpoint(digest,undefined,digest,'plt')
    interrupt()
  })
  for(const attempt of ['2','3']){
    let checked
    await run({verifyOnly:true,attempt,requireDraftId:true},async message=>{checked=message;interrupt()})
    assert.equal(checked.receiptId,digest)
    assert.equal(checked.picturePlan,'plt')
    assert.equal((await deliveryStatus(task,origin)).result.hasDraftId,true)
  }
})

test('on interrupted Reddit repair, the new target is bound to the original proof only at checkpoint',async t=>{
  const {startDelivery,deliveryStatus}=await import('../../extension/deliveryJobs.js')
  browser(t,()=>assert.fail('unexpected navigation'))
  const origin='http://127.0.0.1:5176'
  const task={platform:'reddit',taskId:'interrupted-community',attempt:'1',type:'deliveryStart',destination:{id:'original'}}
  const run=(options,delivery)=>startDelivery({...task,...options},origin,delivery,{waitForResult:true})
  const interrupt=()=>{throw Object.assign(Error('interrupted'),{needsCheck:true})}
  const checkpointThenStop=async(_,report,checkpoint)=>{await checkpoint(digest,undefined,digest);interrupt()}
  await run({},checkpointThenStop)
  const repair={repair:true,resumeReddit:true,requireDraftId:true,destination:{id:'corrected'}}
  await run({...repair,attempt:'2'},interrupt)
  let checked
  const check=attempt=>run({verifyOnly:true,attempt,requireDraftId:true,destination:{id:'stale'}},async message=>{
    checked=message.destination.id;interrupt()
  })
  await check('3')
  assert.equal(checked,'original')
  await run({...repair,attempt:'4'},checkpointThenStop)
  await check('5')
  assert.equal(checked,'corrected')
  assert.equal((await deliveryStatus(task,origin)).result.hasDraftId,true)
})

test('a page title that disagrees with the cloud file cannot pass on a matching body heading',async t=>{
  for(const [platform,id] of [['tencentdocs',tencentId],['dingtalk',dingId]]){
    const site=platform==='dingtalk'?'钉钉文档':'腾讯文档'
    const {doc,call}=page(t,documentLink(platform,id),'<div contenteditable="true"><h1>'+docTitle+'</h1><p>另一篇文档引用了这个标题。</p></div>')
    doc.title='其他稿件 · '+site
    assert.ok(!(await call('read',{id,name:docTitle})).opened)
    doc.title=docTitle+' · '+site
    doc.querySelector('p').textContent='正文里包含“文件不存在”这个错误的处理方法。'
    assert.ok((await call('read',{id,name:docTitle})).opened)
  }
})

for(const [platform,url] of [['tencentdocs','https://docs.qq.com'+tencentId],['dingtalk','https://alidocs.dingtalk.com'+dingId],
  ['feishu','https://my.feishu.cn/docx/Abcd1234567890']]){
  const id=new URL(url).pathname
  const html='<p>核对原稿正文和图片</p>'
  const main='<main contenteditable="true">'+html+'</main>'
  function reader(t){
    const {doc,run}=page(t,url,'<header>文档编辑器，已保存此文档</header><section></section><canvas></canvas>')
    doc.title=docTitle
    const read=run(drivePage)
    return {doc,section:doc.querySelector('section'),probe:()=>read(platform,'read',{id,name:docTitle,probe:true}),
      check:(source=html)=>read(platform,'read',{id,name:docTitle,html:source})}
  }
  test(platform+' a matching comment, transparent mirror or inactive pane is not document evidence',async t=>{
    const {section,probe,check}=reader(t)
    for(const attr of ['role="comment"','role="dialog"','role="toolbar"','class="comment-editor"','inert','aria-hidden="true"',
      'style="opacity:0"','style="display:none"','style="content-visibility:hidden"','class="doc-title"']){
      section.innerHTML='<div '+attr+'>'+main+'</div>'
      assert.equal((await probe()).bodyLength,0,attr)
      assert.equal((await check()).checks,undefined,attr)
      section.insertAdjacentHTML('beforeend',main.replace('核对原稿','另一文档'))
      assert.equal((await check()).checks,undefined,attr)
      section.lastChild.innerHTML=html
      assert.equal((await check()).checks?.body,'text',attr)
    }
  })
  test(platform+' two visible editors or split partial blocks never prove a complete article',async t=>{
    const {section,probe,check}=reader(t)
    for(const extra of [main.replace('核对原稿','另一文档'),main]){
      for(const content of [main+extra,extra+main]){
        section.innerHTML=content
        assert.equal((await probe()).bodyLength,0)
        assert.equal((await check()).checks,undefined)
      }
    }
    section.innerHTML='<div class="doc-title" contenteditable="true">标题</div><aside contenteditable="true">留言</aside>'+
      '<main class="ProseMirror"><div contenteditable="true">'+html+'</div></main>'
    assert.ok((await probe()).bodyLength>0)
    assert.equal((await check()).checks.body,'text')
  })
  test(platform+' hidden inline text and hidden image duplicates cannot impersonate the article',async t=>{
    const {section,probe,check}=reader(t)
    section.innerHTML=main.replace('正文','<span style="opacity:0">正文</span>')
    assert.equal((await check()).checks,undefined)
    section.innerHTML=main.replace('正文','<span inert><img></span>正文')
    const duplicate=section.querySelector('img')
    Object.defineProperties(duplicate,{complete:{value:true},naturalWidth:{value:80}})
    assert.equal((await probe()).loadedImages,0)
    const source=html.replace('正文','<img>正文')
    assert.equal((await check(source)).checks.images,undefined)
    const visible=section.querySelector('p').appendChild(section.ownerDocument.createElement('img'))
    Object.defineProperties(visible,{complete:{value:true},naturalWidth:{value:80}})
    const moved=(await check(source)).checks
    assert.equal(moved.images,'loaded')
    assert.equal(moved.imagePositions,'changed')
    assert.equal(moved.changedImage,1)
    section.innerHTML=main.replace('正文','<span hidden>编辑辅助</span><img>正文')
    // Browsers omit display:none helpers from innerText, unlike this harness.
    Object.defineProperty(section.firstChild,'innerText',{value:'核对原稿正文和图片'})
    assert.equal((await check(source)).checks.imagePositions,'match')
  })
  test(platform+' a stale title or a replaced editor during link comparison cannot establish a readback',async t=>{
    const {doc,section,check}=reader(t)
    const target='https://example.org/sample'
    const source='<a data-lg-link="'+await imageDigest(target)+'">检查链接</a>'
    section.innerHTML='<div role="comment"><h1>'+docTitle+'</h1></div>'+main
    doc.title='其他文档'
    assert.equal((await check()).stage,'文档标题')
    doc.title=docTitle
    for(const change of ['remount','in-place','title','route']){
      section.innerHTML='<main contenteditable="true"><a href="'+target+'">检查链接</a></main>'
      const read=check(source)
      if(change==='remount')section.innerHTML=main
      if(change==='in-place')section.querySelector('a').href=target+'-other'
      if(change==='title')doc.title='其他文档'
      if(change==='route')doc.defaultView.history.replaceState(null,'',id+'2')
      assert.equal((await read).checks,undefined,change)
      doc.title=docTitle
    }
  })
}

for(const [host,id] of [['https://docs.qq.com',tencentId],['https://alidocs.dingtalk.com',dingId]]){
  test(host+' compares text link targets at matching offsets and ignores unrelated automatic links',async t=>{
    const one=await imageDigest('https://docs.example.org/one#start')
    const two=await imageDigest('https://docs.example.org/one#end')
    const html='<ol start="3"><li>自动识别网址之前<a data-lg-link="'+one+'">原文链接</a>及<a data-lg-link="'+two+'">原文链接</a></li></ol>'
    const actual='<p>3. <a href="https://auto.example.org">自动识别</a>网址之前<a href="https://DOCS.example.org:443/one#start">原文</a>'+
      '<a href="https://docs.example.org/one#start"><b>链接</b></a>及<a href="https://docs.example.org/one#end">原文链接</a></p>'
    const {doc,call}=page(t,host+id,'<header>模拟云文档编辑器，按顺序核对文字链接</header><main contenteditable="true">'+actual+'</main>')
    doc.title=docTitle
    const read=async()=>(await call('read',{id,name:docTitle,html})).checks
    assert.equal((await read()).links,'match')
    const last=doc.querySelector('a:last-child')
    last.href='https://docs.example.org/one#start'
    const changed=await read()
    assert.equal(changed.links,'changed')
    assert.equal(changed.changedLink,2)
    assert.doesNotMatch(JSON.stringify(changed),/原文链接|example|https|[0-9a-f]{64}/)
    last.removeAttribute('href')
    assert.equal((await read()).links,undefined)
    last.href='/relative'
    assert.equal((await read()).links,undefined)
    last.href='https://private.example.org/'
    last.hidden=true
    assert.equal(await read(),undefined)
    last.textContent='折叠'
    assert.equal(await read(),undefined)
  })

  test(host+' compares heading levels and text positions only when both outlines are available',async t=>{
    const before='<h1>第一个标题</h1><p>引言</p><h2>同名小节</h2><p>同名小节</p><h6>结语</h6>'
    const {doc,call}=page(t,host+id,'<header>云文档编辑器，用于测试</header><main contenteditable="true">'+before+'</main>')
    doc.title=docTitle
    const read=async()=>(await call('read',{id,name:docTitle,html:before})).checks
    const main=doc.querySelector('main')
    assert.equal((await read()).headings,'match')
    main.querySelector('h2').outerHTML='<div role="heading" aria-level="2"><strong>同名</strong>小节</div>'
    assert.equal((await read()).headings,'match')
    main.querySelector('[role=heading]').setAttribute('aria-level','3')
    const changed=await read()
    assert.equal(changed.body,'text')
    assert.equal(changed.headings,'changed')
    assert.equal(changed.changedHeading,2)
    assert.doesNotMatch(JSON.stringify(changed),/第一个标题|同名小节|结语/)
    main.innerHTML=before.replace('<h2>同名小节</h2><p>同名小节</p>','<p>同名小节</p><h2>同名小节</h2>')
    assert.equal((await read()).changedHeading,2)
    main.querySelector('h6').outerHTML='<p>结语</p>'
    assert.equal((await read()).headings,undefined)
    main.querySelector('h1').textContent='正文不完整'
    assert.equal(await read(),undefined)
  })

  test(host+' compares actual picture positions, even in numbered lists, without exporting text or links',async t=>{
    const before='<p>介绍<img src="private-cover">项目</p><ol start="3"><li>第一组<img src="private-example">结束</li></ol><p>文末</p>'
    const actual='<p>介绍<img src="new-address">项目</p><p>3. 第一组<img src="new-second">结束</p><p>文末</p>'
    const {doc,call}=page(t,host+id,'<header>云文档编辑器，用于测试</header><main contenteditable="true">'+actual+'</main>')
    doc.title=docTitle
    const input={id,name:docTitle,html:before}
    const read=async()=>(await call('read',input)).checks
    assert.equal((await read()).imagePositions,'match')
    const [first,second]=doc.querySelectorAll('main img')
    for(const img of [first,second])Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:300}})
    doc.querySelector('main').append(second)
    const changed=await read()
    assert.equal(changed.images,'loaded')
    assert.equal(changed.imagePositions,'changed')
    assert.equal(changed.changedImage,2)
    assert.doesNotMatch(JSON.stringify(changed),/第一组|项目|private|new-address/)
    second.remove()
    assert.equal((await read()).imagePositions,undefined)
    doc.querySelector('main').append(second)
    doc.querySelector('main p').remove()
    assert.equal(await read(),undefined)
  })
  test(host+' document evidence distinguishes readable content, a viewport and a canvas',async t=>{
    const html='<p>列举完整的正文段落</p><table><tr><td>数据</td><td>34</td></tr></table>'+
      '<pre>for value in data:\n    print(value)</pre><img alt="sample">'
    const {doc,call}=page(t,host+id,'<header>云文档编辑器，用于测试</header><main contenteditable="true">'+html+'</main>')
    doc.title=docTitle
    const input={id,name:docTitle,html}
    const probe=()=>call('read',{id,name:docTitle,probe:true})
    assert.equal((await probe()).loadedImages,0)
    const result=await call('read',input)
    assert.ok(result.opened)
    assert.equal(result.checks.body,'text')
    assert.equal(result.checks.tables,'cells')
    assert.equal(result.checks.images,'count')
    assert.equal(result.checks.code,'text')
    const img=doc.querySelector('img')
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:300}})
    assert.equal((await call('read',input)).checks.images,'loaded')
    const counts=await probe()
    assert.equal(counts.loadedImages,1)
    assert.ok(counts.bodyLength>10)
    assert.deepEqual(Object.keys(counts).sort(),['bodyLength','loadedImages','opened'])
    doc.querySelector('pre').textContent='for value in data:\n print(value)'
    const changed=await call('read',input)
    assert.equal(changed.checks.body,'text')
    assert.equal(changed.checks.code,'changed')
    assert.equal(changed.checks.changedCode,1)
    assert.equal(changed.checks.changedCodeLine,2)
    doc.querySelector('tr').innerHTML='<td>数据34</td>'
    const combined=await call('read',input)
    assert.equal(combined.checks.tables,'changed')
    assert.equal(combined.checks.changedTable,1)
    doc.querySelector('table').outerHTML='数据34'
    // In an imported document, a virtual grid may expose text but no
    // table nodes. Do not treat the missing DOM as affirmative loss.
    assert.equal((await call('read',input)).checks.tables,undefined)
    doc.querySelector('p').remove()
    const partial=await call('read',input)
    assert.ok(partial.opened)
    assert.equal(partial.checks,undefined)
    doc.querySelector('main').outerHTML='<canvas></canvas>'
    assert.equal((await probe()).bodyLength,0)
    const canvas=await call('read',input)
    assert.ok(canvas.opened)
    assert.equal(canvas.checks,undefined)
    assert.doesNotMatch(JSON.stringify(result),/列举完整|print|https:/)
  })
}

test('a reopened rich Reddit post detects a collapsed table even if all the visible text remains',async t=>{
  const tableSource='<table><tr><td>同样的文字</td><td>34</td></tr></table>'
  const {call,doc}=page(t,reddit,'<input name="title" value="This is the title">'+
    '<div data-lexical-editor contenteditable="true">'+tableSource+'</div>')
  const opts={read:true,tableSource}
  const full=await call('inspect',opts)
  assert.equal(full.tables,'cells')
  doc.querySelector('div').textContent='同样的文字34'
  const flat=await call('inspect',opts)
  assert.equal(flat.text,full.text)
  assert.equal(flat.tables,'changed')
  assert.equal(flat.changedTable,1)
  doc.querySelector('div').innerHTML=tableSource+tableSource.replace('</td><td>','')
  const second=await call('inspect',{read:true,tableSource:tableSource+tableSource})
  assert.equal(second.changedTable,2)
})

test('Reddit cannot move a link to a second identical label during paste or just before saving',async t=>{
  const href='https://example.org/link?private=hidden'
  const anchor='<a href="'+href+'"><strong>原文</strong></a>'
  const source='<p>对照 '+anchor+' 与 原文。</p>'
  const shifted='<p>对照 原文 与 '+anchor+'。</p>'
  const input={community:'example',title:text,html:source,markdown:'对照 [原文]('+href+') 与 原文。',images:[]}
  for(const stage of ['paste','save']){
    const {doc,call}=page(t,reddit,'<input name="title"><div data-lexical-editor contenteditable="true"></div><button>Save draft</button>')
    const editor=doc.querySelector('div')
    let clicks=0
    doc.querySelector('button').onclick=()=>clicks++
    editor.onpaste=event=>{
      event.preventDefault()
      editor.innerHTML=stage==='paste'?shifted:source.replace('对照 ','对照\n\n')
    }
    const proof=await call('fill',input)
    if(stage==='paste'){
      assert.match(proof.error||'',/链接位置/)
      assert.doesNotMatch(proof.error,/private|example|原文/)
    }else{
      assert.ok(proof.filled,proof.error)
      editor.innerHTML=shifted
      const result=await call('save',{...proof,community:'example'})
      assert.match(result.error||'',/变化/)
    }
    assert.equal(clicks,0)
  }
})

test('Reddit catches joined words and changed inline code without treating styled spans as separate words',async t=>{
  const html='<p>Try <strong>Link</strong>Go with <code>run  all</code> then run all</p><p>Second line</p>'
  for(const [label,change,reason] of [
    ['words',s=>s.replace('Try ','Try'),/单词|空格/],
    ['letters',s=>s.replace('Go',' Go'),/单词|空格/],
    ['inline',s=>s.replace('run  all','run all'),/行内代码/],
    ['position',s=>s.replace('<code>run  all</code> then run all','run all then <code>run  all</code>'),/行内代码/],
    ['equivalent',s=>s.replace('Try ','Try&nbsp;').replace('<strong>Link</strong>Go','<b>LinkGo</b>').replace('</p><p>','<br>')]
  ]){
    const {doc,call}=page(t,reddit,'<input name="title"><div data-lexical-editor contenteditable="true"></div><button>Save draft</button>')
    const body=doc.querySelector('div')
    body.onpaste=e=>{e.preventDefault();body.innerHTML=change(e.clipboardData.getData('text/html'))}
    const filled=await call('fill',{title:text,html,community:'example',markdown:'example',images:[]})
    if(reason){
      assert.match(filled.error||'',reason,label)
      assert.equal(filled.started,true)
    }else{
      assert.ok(filled.filled,filled.error)
      body.querySelector('code').textContent='run all'
      let saves=0
      doc.querySelector('button').onclick=()=>saves++
      assert.match((await call('save',{...filled,community:'example'})).error,/变化/)
      assert.equal(saves,0)
    }
  }
})

test('Reddit verifies inline code after reopening and remains able to find older posts',async t=>{
  const html='<p>a <code>run  all</code> then run all</p>'
  const {doc,call}=page(t,reddit,'<input name="title" value="'+text+'"><div data-lexical-editor contenteditable="true">'+html+'</div>')
  const before=await call('inspect',{read:true})
  assert.deepEqual(structuredClone(before.inlineCode),[[1,'run  all']])
  const legacy=['reddit',text,before.text,[],[]]
  const previous=await imageDigest(JSON.stringify(legacy))
  const current=await imageDigest(JSON.stringify([...legacy,{inlineCode:before.inlineCode}]))
  const {seen}=browser(t,async({action})=>{
    if(action==='ready')return {ready:true}
    if(action==='inspect')return {...await call('inspect',{read:true}),address:reddit+'?draft='+uuid}
    assert.fail(action)
  })
  const check=hash=>communityPost({...submission,integrityVersion:1,receiptId:hash,bodyDigest:hash,verifyOnly:true},()=>{})
  assert.equal((await check(previous)).integrity?.code,undefined)
  assert.equal((await check(current)).integrity?.code,'text')
  doc.querySelector('div').innerHTML='<p>a run all then <code>run  all</code></p>'
  await assert.rejects(check(current),/不一致/)
  assert.ok(!seen.includes('fill')&&!seen.includes('save'))
})

test('Reddit read-back binds links to their text ranges while recognizing existing beta receipts',async t=>{
  const url='https://example.org/document'
  const html='<p><a href="'+url+'">原文</a> 与 原文。</p>'
  const {doc,call}=page(t,reddit,'<input name="title" value="'+text+'"><div data-lexical-editor contenteditable="true">'+html+'</div>')
  const before=await call('inspect',{read:true})
  const legacy=[ 'reddit',text,before.text,[url],[] ]
  const previous=await imageDigest(JSON.stringify(legacy))
  const current=await imageDigest(JSON.stringify([...legacy,[[0,2]]]))
  const {seen}=browser(t,async({action})=>{
    if(action==='ready')return {ready:true}
    if(action==='inspect')return {...await call('inspect',{read:true}),address:reddit+'?draft='+uuid}
    assert.fail(action)
  })
  const check=hash=>communityPost({...submission,integrityVersion:1,receiptId:hash,bodyDigest:hash,verifyOnly:true},()=>{})
  assert.equal((await check(previous)).url,reddit+'?draft='+uuid+'#linkgo-'+previous)
  assert.equal((await check(current)).integrity?.body,'text')
  doc.querySelector('div').innerHTML='<p>原文 与 <a href="'+url+'">原文</a>。</p>'
  await assert.rejects(check(current),/不一致/)
  assert.ok(!seen.includes('fill')&&!seen.includes('save'))
})

test('a Reddit table cannot silently shift text between cells while the combined text stays the same',async t=>{
  const {doc,call}=page(t,reddit,'<input name="title"><div data-lexical-editor contenteditable="true"></div><button>Save draft</button>')
  const body=doc.querySelector('div')
  body.onpaste=event=>{event.preventDefault();body.innerHTML=event.clipboardData.getData('text/html')}
  let clicked=0
  doc.querySelector('button').onclick=()=>clicked++
  const marker='linkgoasset'+'1'.repeat(32)
  const tag='<img src="'+marker+'" alt="sample">'
  const html='<p>Example with neighbouring table cells</p><table><tr><td>'+tag+'</td><td>12</td><td>34</td></tr></table>'
  const from=html.indexOf(tag)
  const sent=await call('fill',{community:'example',title:text,recordPlan:true,html,markdown:html,postPictures:[{from,to:from+tag.length,html:true}],images:[{marker,source:''}]})
  assert.ok(sent.filled,sent.error)
  assert.equal(sent.picturePlan,'p')
  const inspect=()=>call('inspect',{read:true,tableSource:html,tablePlan:sent.tablePlan})
  const first=await inspect()
  assert.equal(first.tables,'cells')
  assert.match(first.text,/待补配图 1/)
  const [,left,right]=body.querySelectorAll('td')
  left.textContent='1'
  right.textContent='234'
  const shifted=await inspect()
  assert.equal(shifted.text,first.text)
  assert.equal(shifted.tables,'changed')
  assert.equal(shifted.changedTable,1)
  assert.match((await call('save',{...sent,community:'example'})).error,/变化/)
  assert.equal(clicked,0)
  const raw=await call('inspect',{read:true,tableSource:html})
  assert.equal(raw.tables,'grid','without the projection, only the shape of image-bearing cells can be established')
})

test('readable drive docs recognize Word list markers in cells and literal code breaks without losing line boundaries',async t=>{
  for(const [platform,id] of [['tencentdocs',tencentId],['dingtalk',dingId]]){
    const source='<p>带有有序列表、代码和表格的文档</p><table><tr><td><ol start="5"><li>甲</li><li>乙</li></ol></td><td>3</td></tr></table>'+
      '<pre>a<br>\tnext</pre>'
    const imported=source.replace(/<ol.*?<\/ol>/,'<p>5. 甲</p><p>6. 乙</p>').replace('a<br>\tnext','a\n    next')
    const {doc,call}=page(t,documentLink(platform,id),'<main contenteditable="true">'+imported+'</main>')
    doc.title=docTitle
    const read=()=>call('read',{id,name:docTitle,html:source})
    const good=await read()
    assert.equal(good.checks.tables,'cells')
    assert.equal(good.checks.code,'text')
    doc.querySelector('pre').innerHTML='a<br>    next'
    assert.equal((await read()).checks.code,'text')
    doc.querySelector('pre').textContent='a    next'
    assert.equal((await read()).checks.code,'changed')
  }
})

test('interrupted Reddit checks compare table boundaries against the worker checkpoint across retries',async t=>{
  const {startDelivery,deliveryStatus}=await import('../../extension/deliveryJobs.js')
  const id=await imageDigest(JSON.stringify(['reddit',text,'1234',[],[]]))
  const expected=[[[[1,1,'12'],[1,1,'34']]]]
  const actual=[[[[1,1,'1'],[1,1,'234']]]]
  const tableDigest=await imageDigest(JSON.stringify(expected))
  const {storage,seen}=browser(t,({action,input})=>{
    if(action==='ready')return {ready:true}
    if(action==='inspect')return {title:text,text:'1234',links:[],code:[],address:reddit+'?draft='+uuid,
      ...(input.compareTables?{tableSnapshot:actual}:{})}
    assert.fail(action)
  })
  const origin='http://127.0.0.1:5176'
  const task={...submission,type:'deliveryStart',taskId:'table-recovery',integrityVersion:1,
    tablePlan:actual,tableDigest:await imageDigest(JSON.stringify(actual))}
  const attempt=(n,adapter)=>startDelivery({...task,attempt:String(n),verifyOnly:n>1,requireDraftId:n>1},origin,adapter,{waitForResult:true})
  const interrupt=()=>{throw Object.assign(Error('interrupted'),{needsCheck:true})}
  await attempt(1,async(message,report,checkpoint)=>{
    assert.equal(message.tablePlan,undefined)
    assert.equal(message.tableDigest,undefined)
    await checkpoint(id,undefined,id,undefined,tableDigest)
    interrupt()
  })
  await attempt(2,async message=>{
    assert.equal(message.tablePlan,undefined)
    assert.equal(message.tableDigest,tableDigest)
    interrupt()
  })
  assert.doesNotMatch(JSON.stringify(storage),/"12"|"34"|tablePlan/)
  await attempt(3,communityPost)
  const {result}=await deliveryStatus(task,origin)
  assert.equal(result.integrity?.tables,'changed',JSON.stringify(result))
  assert.equal(result.integrity.body,'text')
  assert.doesNotMatch(JSON.stringify(storage),/tableSnapshot|tablePlan|tableDigest/)
  assert.ok(!seen.includes('fill')&&!seen.includes('save'))
})

for(const [host,id] of [['https://docs.qq.com',tencentId],['https://alidocs.dingtalk.com',dingId]]){
  const header='<header>模拟云端文档编辑器，用于核对表格</header>'
  const before='<p>开头</p><table><thead><tr><th colspan="2">题目</th></tr></thead><tbody>'+
    '<tr><td rowspan="2">地区</td><td>11</td></tr><tr><td>23</td></tr></tbody></table><p>结尾</p>'
  const aria='<div role="table" aria-rowcount="3" aria-colcount="2"><div role="rowgroup">'+
    '<div role="row"><div role="columnheader" aria-colspan="2">题目</div></div></div>'+
    '<div role="rowgroup"><div role="row" aria-rowindex="2"><div role="rowheader" aria-rowspan="2">地区</div>'+
    '<div role="cell" aria-colindex="2">11</div></div><div role="row" aria-rowindex="3">'+
    '<div role="gridcell" aria-colindex="2">23</div></div></div></div>'
  test(host+' imported native table spans are bounded by their own row groups',async t=>{
    const {doc,call}=page(t,host+id,header+'<main contenteditable="true">'+before+'</main>')
    doc.title=docTitle
    const read=async()=>(await call('read',{id,name:docTitle,html:before})).checks
    for(const span of [0,2,8]){
      doc.querySelector('td').rowSpan=span
      assert.equal((await read()).tables,'cells')
    }
    doc.querySelector('td').rowSpan=1
    assert.equal((await read()).changedTable,1)
    doc.querySelector('tr').hidden=true
    assert.equal(await read(),undefined)
  })
  test(host+' imported grids preserve merged coordinates and skip incomplete or virtual rows',async t=>{
    const {doc,call}=page(t,host+id,header+'<article><main contenteditable="true"></main></article>')
    doc.title=docTitle
    const html=before+before
    const main=doc.querySelector('main')
    const read=async()=>(await call('read',{id,name:docTitle,html})).checks
    const load=view=>{main.innerHTML=before+'<p>开头</p>'+view+'<p>结尾</p>'}
    for(const role of ['table','grid']){
      const rendered=aria.replace('role="table"','role="'+role+'"')
      load(rendered)
      assert.equal((await read())?.tables,'cells')
      load(rendered.replace('>11<','>1<').replace('>23<','>123<'))
      const result=await read()
      assert.equal(result.tables,'changed')
      assert.equal(result.changedTable,2)
      assert.equal(result.changedTableRow,2)
      assert.equal(result.changedTableColumn,2)
      assert.doesNotMatch(JSON.stringify(result),/题目|地区|123|开头|结尾/)
      for(const partial of [rendered.replace('count="3"','count="4"'),rendered.replace('colcount="2"','colcount="3"'),
        rendered.replace('rowindex="2"','rowindex="9"'),rendered.replace('colindex="2"','colindex="1"'),
        rendered.replace('role="cell"','role="cell" aria-hidden="true"'),rendered.replace('rowcount="3"','rowcount="-1"')]){
        load(partial)
        const proof=await read()
        if(partial.includes('aria-hidden'))assert.equal(proof,undefined)
        else assert.equal(proof.tables,undefined,partial)
      }
    }
  })
  test(host+' imported cells distinguish word joins and photos moving across empty cell boundaries',async t=>{
    const table=cells=>'<table><tr>'+cells.map(value=>'<td>'+value+'</td>').join('')+'</tr></table>'
    const html=table(['Data science','','<img>'])
    const {doc,call}=page(t,host+id,header+'<main contenteditable="true">'+html+'</main>')
    doc.title=docTitle
    const main=doc.querySelector('main')
    const read=async()=>(await call('read',{id,name:docTitle,html})).checks
    for(const words of ['Data  science','Data&nbsp;science','<p>Data</p><p>science</p>','<strong>Data</strong><br>science']){
      main.innerHTML=table([words,'','<img>'])
      assert.equal((await read()).tables,'cells')
    }
    main.innerHTML=table(['Datascience','','<img>'])
    assert.equal((await read()).changedTable,1)
    main.innerHTML=table(['Data science','<img>',''])
    const moved=await read()
    assert.equal(moved.changedTable,1)
    assert.equal(moved.changedTableRow,1)
    assert.equal(moved.changedTableColumn,2)
    assert.equal(moved.imagePositions,'changed')
    assert.equal(moved.changedImage,1)
  })
}

for(const [host,id] of [['https://docs.qq.com',tencentId],['https://alidocs.dingtalk.com',dingId]]){
  test(host+' document word boundaries ignore layout and catch joined words across styled spans',async t=>{
    const html='<h2>模型 Q1</h2><p>Data <em>bench</em>mark</p><p>id_01 24</p><p>α β</p>'+
      '<pre>one two</pre><table><tr><td>three four</td></tr></table>'
    const {doc,call}=page(t,host+id,'<header>测试文档编辑器正文校对</header><main contenteditable="true"></main>')
    doc.title=docTitle
    const read=async content=>{
      doc.querySelector('main').innerHTML=content
      return (await call('read',{id,name:docTitle,html})).checks
    }
    const equivalent='<h2>模型Q1</h2><div>Da<strong>ta</strong>&nbsp; benchmark<br>id_01 \u200b24</div><p>α β</p>'+
      '<pre>one two</pre><table><tr><td>three four</td></tr></table>'
    assert.equal((await read(equivalent)).wordSpacing,undefined)
    for(const changed of [html.replace('Data ','Data'),html.replace('mark',' mark'),equivalent.replace('01 \u200b24','0124'),
      equivalent.replace('α β','αβ'),equivalent.replace('<br>','')]){
      const proof=await read(changed)
      assert.equal(proof.wordSpacing,'changed')
      assert.doesNotMatch(JSON.stringify(proof),/Data|id_01|benchmark/)
    }
    for(const scoped of [html.replace('one two','onetwo'),html.replace('three four','threefour')]){
      const proof=await read(scoped)
      assert.equal(proof.wordSpacing,undefined)
      assert.ok(proof.code==='changed'||proof.tables==='changed')
    }
    assert.equal(await read(html.replace('Data','Da')),undefined)
  })
}

for(const [host,id] of [['https://docs.qq.com',tencentId],['https://alidocs.dingtalk.com',dingId]]){
  test(host+' document ordinals survive DOCX conversion and native restarts cannot change silently',async t=>{
    const html='<ol reversed><li><h4>甲</h4></li><li value="7">乙<ol start="2"><li>嵌套</li></ol></li><li>丙</li></ol>'
    const {doc,call}=page(t,host+id,'<header>测试列表文档编辑器正文校对</header><main contenteditable="true"></main>')
    doc.title=docTitle
    const read=async content=>{
      doc.querySelector('main').innerHTML=content
      return (await call('read',{id,name:docTitle,html})).checks
    }
    const visible=await read('<h4>3. 甲</h4><p>7. 乙</p><p>2. 嵌套</p><p>6. 丙</p>')
    assert.equal(visible?.body,'text')
    assert.equal(visible?.headings,'match')
    assert.equal(visible?.listNumbering,undefined)
    const native='<ol start="3"><li><h4>甲</h4></li><li value="7">乙<ol start="2"><li>嵌套</li></ol></li><li value="6">丙</li></ol>'
    assert.equal((await read(native))?.listNumbering,undefined)
    for(const changed of [native.replace('start="3"',''),native.replace('value="6"',''),native.replace('start="2"','')]){
      const result=await read(changed)
      assert.equal(result?.listNumbering,'changed')
      assert.doesNotMatch(JSON.stringify(result),/乙|丙|嵌套/)
    }
    for(const unavailable of ['<p>甲乙嵌套丙</p>',native.replace('start="3"','aria-setsize="40"'),native.replace('start="3"','').replace('value="6"','aria-posinset="4"')]){
      assert.equal((await read(unavailable))?.listNumbering,undefined)
    }
  })
}

for(const [platform,id] of [['dingtalk',dingId],['tencentdocs',tencentId]]){
  test(platform+' interrupted lookups never pin an unrelated same-title file before the original body is read',async t=>{
    let uploaded=false,matched=false
    const observed=[],saved=[]
    const {seen}=browser(t,({action,input})=>{
      if(action==='ready')return {account:'mine'}
      if(action==='find')return uploaded?{mentioned:true,url:documentLink(platform,id)}:{waiting:true}
      if(action==='import'){uploaded=true;throw Error('missing response')}
      if(action==='read'){
        if(input.probe)return {opened:true,bodyLength:4,loadedImages:0}
        observed.push(saved.length)
        return {opened:true,checks:matched?{body:'text'}:undefined}
      }
      assert.fail(action)
    })
    const message={platform,destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,
      html:'<p>核对原稿</p>',word:'UEsDBA==',integrityVersion:1,driveHint:{characters:4,pictures:0}}
    const run=options=>driveDocument({...message,...options},()=>{},value=>saved.push(value))
    await assert.rejects(run({}),error=>error.needsCheck&&/missing response/.test(error.message))
    await assert.rejects(run({verifyOnly:true,word:undefined}),error=>error.needsCheck&&/同名.*正文/.test(error.message))
    assert.deepEqual(saved,[])
    matched=true
    const found=await run({verifyOnly:true,word:undefined})
    assert.equal(found.url,documentLink(platform,id))
    assert.deepEqual(observed,[0,0])
    assert.deepEqual(saved,[id])
    matched=false
    const pinned=await run({verifyOnly:true,word:undefined,receiptId:id})
    assert.deepEqual(saved,[id])
    assert.equal(pinned.url,found.url)
    assert.equal(pinned.integrity.body,undefined)
    assert.equal(seen.filter(a=>a==='import').length,1)
  })

  for(const mode of ['no hints','image only','different link','unloaded image','wrong image count','unknown positions']){
    test(platform+' recovery cannot pin a title-only or conflicting document: '+mode,async t=>{
      const saved=[]
      const {seen}=browser(t,({action,input})=>{
        if(action==='ready')return {account:'mine'}
        if(action==='find')return {mentioned:true,url:documentLink(platform,id)}
        if(action==='read'){
          if(input.probe)return {opened:true,bodyLength:4,loadedImages:1}
          if(mode==='different link')return {opened:true,checks:{body:'text',images:'loaded',links:'changed',changedLink:1}}
          if(mode==='unloaded image')return {opened:true,checks:{body:'text',images:'count'}}
          if(mode==='unknown positions')return {opened:true,checks:{body:'text',images:'loaded'}}
          if(mode==='wrong image count')return {opened:true,checks:{body:'text'}}
          return {opened:true}
        }
        assert.fail(action)
      })
      const request={platform,destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,verifyOnly:true,
        html:mode==='image only'?'<img>':'<p>核对原稿</p><img>',integrityVersion:1,
        driveHint:mode==='no hints'?undefined:{characters:mode==='image only'?0:4,pictures:1}}
      await assert.rejects(driveDocument(request,()=>{},value=>saved.push(value)),error=>error.needsCheck&&/核对/.test(error.message))
      assert.deepEqual(saved,[])
      assert.ok(!seen.includes('import'))
    })
  }

  test(platform+' a complete readback can confirm a matching candidate even without loading hints',async t=>{
    const saved=[]
    const {seen}=browser(t,({action,input})=>{
      if(action==='ready')return {account:'mine'}
      if(action==='find')return {mentioned:true,url:documentLink(platform,id)}
      if(action==='read'&&input.probe)return {opened:true,bodyLength:4,loadedImages:1}
      if(action==='read'&&input.html)return {opened:true,checks:{body:'text',images:'loaded',imagePositions:'match'}}
      assert.fail(action)
    })
    const request={platform,destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,verifyOnly:true,
      html:'<p>核对原稿</p><img>',integrityVersion:1}
    const result=await driveDocument(request,()=>{},value=>saved.push(value))
    assert.deepEqual(saved,[id])
    assert.equal(result.integrity.images,'loaded')
    assert.ok(!seen.includes('import'))
  })

  test(platform+' a slow cloud document keeps probing while text or pictures advance without repeatedly sending the article',async t=>{
    let probes=0,reads=0
    const {seen}=browser(t,({action,input,active})=>{
      if(action==='ready')return {account:'mine'}
      if(action==='read'){
        assert.equal(active,false)
        if(input.probe){
          probes++
          assert.equal(input.html,undefined)
          return {opened:true,bodyLength:Math.min(12,probes*2),loadedImages:Math.max(0,Math.min(3,probes-8))}
        }
        reads++
        return {opened:true,checks:probes>=11?{body:'text',images:'loaded'}:undefined}
      }
      assert.fail(action)
    })
    const message={platform,verifyOnly:true,receiptId:id,destination:{account:'mine',id:'personal-drive'},taskId:uuid,title:docTitle,
      html:'<p>123456789012</p><img><img><img>',integrityVersion:1,driveHint:{characters:12,pictures:3}}
    const result=await driveDocument(message,()=>{},()=>assert.fail('existing ID'))
    assert.equal(result.integrity.images,'loaded')
    assert.equal(reads,1)
    assert.equal(probes,11)
    assert.ok(!seen.includes('import'))
  })
}

test('an unreadable document or a frozen partial body finishes in a bounded number of background probes',async t=>{
  let probes=0,reads=0,length=0
  const {seen}=browser(t,({action,input,active})=>{
    if(action==='ready')return {account:'mine'}
    if(action==='read'){
      assert.equal(active,false)
      if(input.probe){probes++;return {opened:true,bodyLength:length,loadedImages:0}}
      reads++
      return {opened:true}
    }
    assert.fail(action)
  })
  const message={platform:'tencentdocs',verifyOnly:true,receiptId:tencentId,destination:{account:'mine',id:'personal-drive'},
    taskId:uuid,title:docTitle,html:'<p>123456789012</p>',integrityVersion:1,driveHint:{characters:12,pictures:0}}
  for(length of [0,2]){
    probes=0
    const result=await driveDocument(message,()=>{},()=>assert.fail('existing ID'))
    assert.equal(result.integrity.body,undefined)
    assert.ok(probes>=5&&probes<=7)
  }
  assert.equal(reads,1)
  assert.ok(!seen.includes('import'))
})
