import test from 'node:test'
import assert from 'node:assert/strict'
import {runInContext} from 'node:vm'
import {JSDOM} from 'jsdom'
import {prepareToutiaoHtml} from '../../extension/toutiaoHeadings.js'
import {editRich} from '../../extension/socialDraft.js'
import {saveLongArticle} from '../../extension/saveLongArticle.js'

const title='街角流量观测'
const url='https://xie.infoq.cn/draft/123'
const red='https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
const original=[
  '<h1>标题</h1><h2>摘要</h2><h3>样本</h3><h4>统计</h4><h5>步骤</h5><h6>边界</h6>',
  '<pre><code>def mean(xs):\n    return sum(xs) / len(xs)\n</code></pre>',
  ...Array.from({length:10},(_,i)=>'<h2>路段 '+i+'</h2><p>模拟数据</p><h3>重复标题</h3>'),
  '<h2>对照</h2><h6>末段核对</h6><p>留在文末</p>'
].join('')

function fixture(t,site){
  const dom=new JSDOM('<input placeholder="标题"><div class="ProseMirror" contenteditable="true"></div><button>暂存离开</button>',
    {url:site,runScripts:'outside-only'})
  const {window:w}=dom
  t.after(()=>w.close())
  let time=0
  w.Date.now=()=>time
  w.setTimeout=(fn,ms)=>{time+=ms;queueMicrotask(fn)}
  w.HTMLElement.prototype.getClientRects=function(){return this.isConnected?[{}]:[]}
  w.document.querySelector('input').value=title
  const editor=w.document.querySelector('.ProseMirror')
  const call=(func,...args)=>runInContext('('+func.toString()+')',dom.getInternalVMContext())(...args)
  return {w,editor,call}
}

test('InfoQ 26/28: a lost H6 is detected and both replacement headings survive code editor decorations',async t=>{
  const {editor,call}=fixture(t,url)
  const expected=call(prepareToutiaoHtml,original,'infoq')
  const verify=()=>call(editRich,'infoq','verify',title,expected,'')
  editor.innerHTML=original.replaceAll('h6>','p>')
  assert.match((await verify()).error,/26\/28/)
  editor.innerHTML=expected
  assert.equal(editor.querySelectorAll('h1,h2,h3,h4,h5').length,28)
  assert.equal(editor.querySelector('h1').textContent,'标题')
  assert.match(editor.querySelectorAll('h5')[1].textContent,/^1\.1\.1\.1\.1\.1 边界$/)
  editor.querySelector('pre').outerHTML='<div class="code-block"><button>Plain Text</button><div class="CodeMirror"><pre>1</pre><pre>2</pre></div></div>'
  const cm=editor.querySelector('.CodeMirror')
  cm.CodeMirror={getValue:()=> 'def mean(xs):\n    return sum(xs) / len(xs)'}
  assert.equal((await verify()).ok,true)
  cm.CodeMirror={getValue:()=> 'def mean(xs):\nreturn sum(xs) / len(xs)'}
  assert.ok((await verify()).error,'lost code indentation')
  editor.innerHTML=expected.replace('<h4>统计</h4>','<h3>统计</h3>')
  assert.ok((await verify()).error,'changed heading depth')
  editor.innerHTML=expected.replace('留在文末','')
  assert.ok((await verify()).error,'lost ending')
})

test('InfoQ repair only patches the two exact paragraph positions, and refuses a modified draft',async t=>{
  const {editor,call}=fixture(t,url)
  const expected=call(prepareToutiaoHtml,original,'infoq')
  const repair=()=>call(editRich,'infoq','repair',title,expected,{url,original})
  const old=original.replaceAll('h6>','p>')
  editor.innerHTML=old.replace('留在文末','用户已编辑')
  assert.ok((await repair()).error)
  editor.innerHTML=old
  const edits=[]
  const children=[...editor.children]
  const tr={setNodeMarkup(pos,type,attrs){edits.push([pos,attrs.level])},insertText(text,pos){assert.equal(pos,edits.at(-1)[0]+1);edits.at(-1).push(text)}}
  editor.editor={view:{dom:editor,state:{schema:{nodes:{heading:{}}},tr,doc:{descendants(visit){
    children.forEach((n,i)=>{
      visit({type:{name:n.tagName==='P'?'paragraph':'other'},textContent:n.textContent},i)
      visit({type:{name:'text'},isText:true,text:n.textContent},i)
    })
  }}},dispatch(){
    for(const [ix,level,text] of edits){
      const tag='h'+level
      children[ix].outerHTML='<'+tag+'>'+text+children[ix].textContent+'</'+tag+'>'
    }
  }}}
  const result=await repair()
  assert.equal(result.ok,true,result.error)
  assert.equal(edits.length,2)
  assert.equal(editor.innerHTML,expected)
})

function xhs(t){
  const {w,editor,call}=fixture(t,red)
  const urls=Array.from({length:13},(_,i)=>'data:image/png;base64,'+btoa('image'+i))
  const source=urls.map((src,i)=>'<p>路段'+i+'</p><img src="'+src+'">').join('')
  editor.innerHTML=source.replace(/data:image[^"]+/g,'blob:preview')
  const nodes=[...editor.querySelectorAll('img')].map((img,i)=>({
    type:{name:'image'},isAtom:true,attrs:{src:'blob:preview',id:i,originUrl:i?'':'https://cdn.example/cover.png'}
  }))
  const seen=[]
  const tr={docChanged:false,setNodeMarkup(pos,_,attrs){this.docChanged=true;seen.push([pos,attrs])}}
  const stats={saves:0,transactions:0}
  editor.editor={view:{dom:editor,state:{doc:{descendants(visit){
    nodes.forEach((node,i)=>{
      visit({isText:true,text:'路段'+i,type:{name:'text'}},i)
      visit(node,i)
    })
  }},tr},dispatch(){
    stats.transactions++
    for(const [i,attrs] of seen){
      const img=editor.querySelectorAll('img')[i]
      img.src=attrs.src
      Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    }
  }}}
  w.document.querySelector('button').onclick=()=>{
    stats.saves++
    editor.remove()
    w.document.querySelector('button').setAttribute('aria-label',title+' 编辑')
  }
  return {stats,seen,urls,editor,nodes,save:()=>call(saveLongArticle,title,source,true)}
}

test('XHS 0/13: persistent sources replace only temporary URLs, in one document transaction',async t=>{
  const {save,seen,urls,stats}=xhs(t)
  const result=await save()
  assert.equal(result.staged,true,result.error)
  assert.deepEqual(stats,{saves:1,transactions:1})
  assert.equal(seen.length,13)
  for(const [pos,attrs] of seen){
    assert.equal(attrs.id,pos)
    assert.equal(attrs.src,pos?urls[pos]:'https://cdn.example/cover.png')
  }
})

test('XHS repair rejects changed content, missing images and shifted image slots without dispatching',async t=>{
  const {save,stats,editor,nodes}=xhs(t)
  editor.querySelector('p').textContent='用户新内容'
  assert.match((await save()).error,/正文已变化/)
  editor.querySelector('p').textContent='路段0'
  const first=nodes.shift()
  assert.match((await save()).error,/数量不符/)
  nodes.unshift(first)
  editor.editor.view.state.doc.descendants=visit=>nodes.forEach((node,i)=>visit(node,i))
  assert.match((await save()).error,/位置不符/)
  assert.deepEqual(stats,{saves:0,transactions:0})
})

test('XHS fresh tab waits for lazy images and rejects 0/13, 12/13, or mismatched title/body',async t=>{
  const {w,editor,call}=fixture(t,red)
  w.fetch=async()=>Response.json({data:{userId:'u'}})
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  const card=w.document.querySelector('button')
  card.setAttribute('aria-label',title+' 编辑')
  const source='<h2>正文</h2>'+'<img src="https://example.org/image">'.repeat(13)
  editor.innerHTML=source
  let survivors=0
  for(const [i,img] of editor.querySelectorAll('img').entries()){
    img.loading='lazy'
    Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:800},naturalHeight:{value:400}})
    img.decode=async()=>{if(i>=survivors||img.loading!=='eager')throw new Error('EncodingError')}
  }
  const check=receipt=>call(editRich,'xiaohongshu','recover',title,source,receipt)
  assert.match((await check()).error,/解码失败.*0\/13/)
  survivors=12
  assert.match((await check()).error,/12\/13/)
  survivors=13
  const receipt=await check()
  assert.equal(receipt.opened,true,receipt.error)
  assert.equal(receipt.imageCount,13)
  assert.match((await check({...receipt,uid:'other'})).error,/账号不同/)
  editor.querySelector('h2').textContent='修改过的内容'
  assert.match((await check(receipt)).error,/正文与本次稿件不一致/)
  card.setAttribute('aria-label','别的草稿 编辑')
  assert.match((await check(receipt)).error,/未找到本次/)
})
