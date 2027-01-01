import assert from 'node:assert/strict'
import {test,after} from 'node:test'
import {registerHooks,createRequire} from 'node:module'
import {JSDOM} from 'jsdom'
import {cases} from './clipboardSamples.mjs'
import {isClipboardCdn} from '../../studio/scripts/clipboardCdn.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
for(const name of ['window','document','Node','NodeFilter','HTMLElement','Element','DOMParser'])globalThis[name]=dom.window[name]
const hooks=registerHooks({resolve(name,context,next){
  if(context.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',context)
  return next(name,context)
}})
after(()=>{hooks.deregister();dom.window.close()})
const {platforms}=await import('../../studio/src/data.ts')
const {platformPaste}=await import('../../studio/src/platformClipboard.ts')
const {insideCode,prepareEditorPaste}=await import('../../studio/src/pasteReferences.ts')
const {createEditorImports}=await import('../../studio/src/editorImports.ts')
const {EditorState}=createRequire(new URL('../../studio/package.json',import.meta.url))('@codemirror/state')
const {clipboardSelection}=await import('../../studio/src/clipboardSelection.ts')
const {notionClipboardBlocks}=await import('../../studio/src/notionBlocks.ts')
const {desktopImageUrl}=await import('../../extension/notionAttachment.mjs')
const {fetchSourceImage}=await import('../../studio/src/sourceArticle.ts')
const {articleResources,renameResource,replaceResource,saveLinkedPictures}=await import('../../studio/src/editorResources.ts')
const {inspectBody}=await import('../../studio/src/preflight.ts')
const {clipboardTemplate,openMarkdown,renderMarkdownElement,distributionMarkdown,renderedMathMarkdown,pastedMarkdown}=await import('../../studio/src/markdown.ts')

async function paste(html,plain='',files=[],download,uri){
  const work=platformPaste(clipboardSelection(html),plain,files,uri)
  let calls=0
  const result=typeof work==='function'?await work(new AbortController().signal,()=>{},
    async file=>{assert.ok(file.size);return '/_linkgo/files/image/'+(++calls)},
    download??(async url=>new File([url],'sample.png',{type:'image/png'}))):{source:work}
  return {...result,calls,body:renderMarkdownElement(result.source,new Map())}
}

function tencentDoc(body,story,drawings=[]){
  const mainStory=[{operationType:'InsertText',param:{text:story,range:{gcpBegin:0}}}]
  for(const [gcpBegin,embed] of drawings){
    const pic={blipFill:{blip:{embed}}}
    mainStory.push({operationType:'ModifyDrawingProp',param:{range:{gcpBegin,len:1},
      property:{inlineKeyword:{graphic:{graphicData:{pic}}}}}})
  }
  const raw=JSON.stringify({mainStory,subStory:['不要导入']}).replaceAll('&','&amp;').replaceAll('"','&quot;')
  return '<div tdoc-data-src="'+raw+'" data-version="3.0.0" inner_data_type="webData"></div>'+
    '<div class="document"><div class="section">'+body+'</div></div>'
}

test('Tencent Docs complete copy prefers embedded image bytes and retains rich HTML once',async()=>{
  const url='https://docimg5.docs.qq.com/image/abc.png?w=1280&h=380'
  const {source,body,calls,missing}=await paste(tencentDoc(
    '<h2 class="paragraph tco-title-heading 2"><span style="font-weight:bold">旅行</span><span style="font-weight:bold">手记</span></h2>'+
    '<p><span style="font-weight:bold">照片</span><span class="image-wrapper">'+
    '<img src="data:image/png;base64,YQ==" thumb="'+url+'"></span><a href="https://example.org/map">地图</a><span><o:p></o:p></span></p>'+
    '<ul><li>清晨<ol><li>散步</li></ol></li></ul><table><tr><td colspan="2">路线</td></tr><tr><td>东</td><td>西</td></tr></table>',
    '旅行手记\r照片\b\x13HYPERLINK https://example.org/map normalLink \x14地图\x15\r',[[7,url]]),
    '旅行手记',[],async()=>assert.fail('must not replace embedded bytes with a thumbnail'))
  assert.equal(calls,1)
  assert.equal(missing,0)
  assert.ok(source.startsWith('## 旅行手记'))
  assert.equal(body.querySelector('strong').textContent,'照片')
  assert.equal(body.querySelectorAll('img').length,1)
  assert.equal(body.querySelectorAll('a').length,1)
  assert.equal(body.querySelector('ul ol li').textContent.trim(),'散步')
  assert.equal(body.querySelector('td[colspan="2"]').textContent.trim(),'路线')
  assert.doesNotMatch(source,/tdoc-data|docimg|不要导入|HYPERLINK|base64/)
})

test('Tencent Docs quick copy places consecutive, inline and standalone images in UTF-16 order',async()=>{
  const urls=[1,2,3,4].map(i=>'https://docimg'+i+'.docs.qq.com/image/'+i+'.png?w=640&h=300')
  const story='📷前\b\b后\r\b\r左\b右\r'
  const positions=[...story.matchAll(/\x08/g)].map((match,i)=>[match.index,urls[i]])
  const html=tencentDoc('<p><span>📷前后</span></p><p><span><o:p>&nbsp;</o:p></span></p><p>左<span>右</span></p>',story,positions.reverse())
  const seen=[]
  const {body,calls,missing}=await paste(html,'',[],async url=>{seen.push(url);return new File([url],'photo.png',{type:'image/png'})})
  assert.deepEqual(seen,urls)
  assert.equal(calls,4)
  assert.equal(missing,0)
  body.querySelectorAll('img').forEach((img,i)=>img.replaceWith('图'+(i+1)))
  assert.equal(body.textContent.replace(/\s/g,''),'📷前图1图2后图3左图4右')
})

test('Tencent Docs quick copy restores hyperlinks but never prints field codes or unsafe URLs',async()=>{
  const story='查看\x13HYPERLINK "https://example.org/a" normalLink \x14原文\x15和\x13HYPERLINK javascript:bad \x14附件\x15\r'
  const {body,source}=await paste(tencentDoc('<p>查看<span>原</span><span>文</span>和附件</p>',story))
  assert.equal(body.querySelectorAll('a').length,1)
  assert.equal(body.querySelector('a').textContent,'原文')
  assert.equal(body.querySelector('a').getAttribute('href'),'https://example.org/a')
  assert.doesNotMatch(source,/HYPERLINK|javascript|不要导入/)
})

test('Tencent Docs omitted image uses a clipboard file or leaves a repairable slot',async()=>{
  const url='https://docimg10.docs.qq.com/image/test.png?w=340'
  const html=tencentDoc('<p>前后</p>','前\b后\r',[[1,url]])
  const missing=await paste(html,'',[],async()=>undefined)
  assert.equal(missing.missing,1)
  assert.equal(missing.linked,0)
  assert.doesNotMatch(missing.source,/docs\.qq\.com/)
  const local=await paste(html,'',[new File(['image'],'test.png',{type:'image/png'})],async()=>assert.fail())
  assert.equal(local.calls,1)
  assert.equal(local.missing,0)
  const invalid=await paste(tencentDoc('<p>前后</p>','前\b后\r',[[1,'https://docimg1.docs.qq.com.invalid/image/f.png']]))
  assert.equal(invalid.calls,0)
  assert.equal(invalid.missing,1)
})

test('Tencent Docs existing image slots use a valid thumbnail only when bytes are absent',async()=>{
  const url='https://docimg3.docs.qq.com/image/photo.png'
  const html=tencentDoc('<p>甲<img src="blob:old" thumb="'+url+'">乙</p>','甲\b乙\r',[[1,url]])
  const seen=[]
  const {body,calls}=await paste(html,'',[],async src=>{seen.push(src);return new File(['a'],'photo.png',{type:'image/png'})})
  assert.deepEqual(seen,[url])
  assert.equal(calls,1)
  assert.equal(body.querySelectorAll('img').length,1)
})

test('Tencent Docs partially materialized paragraphs recover only the missing pictures and links',async()=>{
  const urls=['first','second','third'].map(name=>'https://docimg10.docs.qq.com/image/'+name+'.png')
  const story='📷甲\b乙\b丙\b丁\x13HYPERLINK "https://example.org/a" normalLink \x14甲站\x15和\x13HYPERLINK "https://example.org/b" normalLink \x14乙站\x15\r'
  const html=tencentDoc('<p>📷甲<img alt="内嵌" src="data:image/png;base64,YQ==">乙<span>丙</span><img src="blob:stale">丁'+
    '<a href="https://example.org/a">甲站</a>和<span>乙</span>站</p>',story,[[3,urls[0]],[5,urls[1]],[7,urls[2]]])
  const seen=[]
  const {body,calls,missing,source}=await paste(html,'',[],async src=>{
    seen.push(src)
    return new File(['image'],'photo.png',{type:'image/png'})
  })
  assert.deepEqual(seen,urls.slice(1))
  assert.equal(calls,3)
  assert.equal(missing,0)
  assert.doesNotMatch(source,/blob:|docimg|HYPERLINK|base64|tdoc-data/)
  assert.deepEqual([...body.querySelectorAll('a')].map(el=>[el.textContent,el.getAttribute('href')]),
    [['甲站','https://example.org/a'],['乙站','https://example.org/b']])
  for(const image of body.querySelectorAll('img'))image.replaceWith('图')
  assert.equal(body.textContent.replace(/\s/g,''),'📷甲图乙图丙图丁甲站和乙站')
})

test('Tencent Docs CRLF and LF, including a multibyte character, keep drawing offsets in the original text',async()=>{
  for(const sep of ['\r\n','\n','\r']){
    const story='前文'+sep+'📷\b后文'+sep
    const html=tencentDoc('<p>前文</p><p>📷后文</p>',story,[[story.indexOf('\b'),'https://docimg1.docs.qq.com/image/photo.png']])
    const {body,calls}=await paste(html)
    assert.equal(calls,1,JSON.stringify(sep))
    body.querySelector('img').replaceWith('图')
    assert.equal(body.textContent.replace(/\s/g,''),'前文📷图后文')
  }
})

test('Tencent Docs never borrows an adjacent drawing or repeats an unmatched rendered image',async()=>{
  const a='https://docimg3.docs.qq.com/image/original.png'
  const b='https://docimg3.docs.qq.com/image/other.png'
  const existing='<img src="data:image/png;base64,YQ==">'
  for(const [markup,story,images] of [
    ['甲'+existing+'乙','甲乙\b\r',[[2,a]]],
    ['甲'+existing+'乙','甲\b\b乙\r',[[1,a],[2,b]]],
    ['甲'+existing+'乙','同\b字\r',[[1,a]]]
  ]){
    const result=await paste(tencentDoc('<p>'+markup+'</p>',story,images),'',[],async()=>assert.fail('no proven image slot'))
    assert.equal(result.calls,1)
    assert.equal(result.body.querySelectorAll('img').length,1)
  }
  const requested=[]
  const conflict=await paste(tencentDoc('<p>甲乙</p>','甲\b乙\r',[[1,a],[1,b]]),'',[],async src=>{requested.push(src)})
  assert.deepEqual(requested,[])
  assert.equal(conflict.calls,0)
  assert.equal(conflict.missing,1)
})

test('Tencent Docs CF_HTML recovers an adjacent stream only for a complete selected document',async()=>{
  const picture='https://docimg2.docs.qq.com/image/doc.png'
  const all=tencentDoc('<p>前后</p>','前\b后\r',[[1,picture]])
  const [start,end]=['<!--StartFragment-->','<!--EndFragment-->']
  const header='Version:1.0\r\nStartHTML:0000000105\r\nSourceURL:https://docs.qq.com/doc/a\r\n'
  const full=header+all.replace('<div class="document">',start+'<div class="document">')+end
  const alternate=full.replace('tdoc-data-src','TDOC-DATA-SRC')
  for(const text of [full,alternate]){
    const read=[]
    const result=await paste(text,'',[],async src=>{read.push(src);return new File(['image'],'a.png',{type:'image/png'})})
    assert.deepEqual(read,[picture])
    assert.equal(result.calls,1)
    assert.equal(result.body.querySelectorAll('img').length,1)
  }
  for(const text of [
    header+all.replace('前后',start+'前后'+end),
    header+start+all.replace('前后','前后'+end),
    header+all.replace('前后',start+'前后')+end,
    header+all.replace('<div class="document">','<p>前文</p>'+start+'<div class="document">')+end
  ]){
    const read=[]
    const result=await paste(text,'',[],async src=>{read.push(src)})
    assert.deepEqual(read,[])
    assert.equal(result.source,'前后')
  }
})

test('Tencent Docs clipboard respects selected text and ignores malformed or mismatched metadata',async()=>{
  const url='https://docimg1.docs.qq.com/image/outside.png'
  const partial=await paste(tencentDoc('<p>前<!--StartFragment-->选中<!--EndFragment-->后</p>','前\b选中后\r',[[1,url]]))
  assert.equal(partial.source,'选中')
  assert.equal(partial.calls,0)
  assert.equal((await paste('<div tdoc-data-src="invalid"></div><p>原文</p>')).source,'原文')
})

test('DingTalk clipboard retains inline styles, tasks, table and nested lists once',async()=>{
  const html='<article class="4ever-article" data-clipboard-cangjie=\'["root",{},["p",{},"备用文本"]]\'>'
    +'<h1><span data-type="text" style="font-weight:bold">出发</span></h1>'
    +'<p><span data-type="text" style="font-weight:bold">行</span><span data-type="text" style="font-weight:bold;color:red">程</span>'
    +'<span data-type="text" style="font-style:italic">规划</span><span data-type="text" style="text-decoration:underline">明天</span>'
    +'<span data-type="text" style="text-decoration:line-through">今天</span></p>'
    +'<ul><li><div><input type="checkbox" checked readonly>订票</div></li></ul>'
    +'<ol><li><div>第一天</div><ol><li><div><a href="/i/nodes/test">地图</a></div></li></ol></li></ol>'
    +'<table><tbody><tr><td colspan="2">目的地</td></tr><tr><td>西湖</td><td>宋城</td></tr></tbody></table></article>'
  const {body,source}=await paste(html,'纯文本')
  assert.ok(source.startsWith('# 出发'))
  assert.equal(body.querySelector('strong').textContent,'行程')
  for(const [tag,word] of [['em','规划'],['u','明天'],['del','今天'],['td[colspan="2"]','目的地']])
    assert.equal(body.querySelector(tag)?.textContent.trim(),word)
  assert.match(source,/\[x\] 订票/)
  assert.equal(body.querySelector('ol ol a').getAttribute('href'),'https://alidocs.dingtalk.com/i/nodes/test')
  assert.doesNotMatch(source,/备用文本|纯文本|cangjie/)
})

test('DingTalk wrapped fragment clips before localizing images and preserves numbering',async()=>{
  const path='/core/api/resources/img/'+'a'.repeat(204)+'?tmpCode=sample'
  const html='<article data-clipboard-cangjie=""><template><ol start="3"><li>忽略</li><li><!--StartFragment-->图文'
    +'<img src="'+path+'">结尾<!--EndFragment--></li></ol><img src="https://example.com/ignore"></template></article>'
  const seen=[]
  const {source,calls,missing}=await paste(html,'',[],async url=>{
    seen.push(url)
    return new File(['bytes'],'photo.png',{type:'image/png'})
  })
  assert.deepEqual(seen,['https://alidocs.dingtalk.com'+path])
  assert.equal(calls,1)
  assert.equal(missing,0)
  assert.match(source,/^4\.\s+图文.*\/_linkgo\/files\/image\/1.*结尾/)
  assert.doesNotMatch(source,/忽略|tmpCode|example.com/)
  const expired=await paste(html,'',[],async()=>undefined)
  assert.equal(expired.missing,1)
  assert.equal(expired.linked,0)
  assert.doesNotMatch(expired.source,/tmpCode|alidocs/)
  const file=await paste(html,'',[new File(['saved'],'image.png',{type:'image/png'})],async()=>{seen.push('unexpected')})
  assert.equal(file.calls,1)
  assert.equal(seen.length,1)
})

test('DingTalk browser list rows restore depth and stop at paragraphs',async()=>{
  const row=(level,symbol,value)=>'<div data-testid="list" data-listid="abc" data-isordered="true" data-level="'+level+'">'
    +'<div data-testid="group-list-container"><span data-testid="list-symbol-wrapper">'+symbol+'</span>'
    +'<div data-type="paragraph"><span data-cangjie-leaf="true">'+value+'</span></div></div></div>'
  const {body,source}=await paste('<article data-cangjie-content="true">'+row(0,'3.','景点')+row(1,'3.1','公园')+
    row(2,'3.1.1','西门')+'<p>休息</p>'+row(0,'1.','回程')+'<img data-type="image" src="blob:sample"></article>')
  assert.equal(body.querySelector('ol').start,3)
  assert.equal(body.querySelector('ol ol ol li').textContent.trim(),'西门')
  assert.equal(body.querySelectorAll('ol').length,4)
  assert.equal(body.querySelectorAll('li').length,4)
  assert.doesNotMatch(source,/3\.1/)
})

test('DingTalk metadata fallback decodes only a bounded content tree and ignores handlers',async()=>{
  const html=tree=>'<article data-clipboard-cangjie=\''+JSON.stringify(tree)+'\'></article>'
  const {body,source}=await paste(html(['root',{},['h2',{},'记录'],['p',{list:{level:0,isTaskList:true,isChecked:true}},
    ['span',{'data-type':'text'},['span',{bold:true,onclick:'ignored'},'完成']]],
    ['p',{},['span',{underline:{value:'single'}},'标题'],['span',{strike:true},'旧版']],
    ['table',{},['tr',{},['tc',{colSpan:2},['p',{},'表格']],['tc',{hidden:true},['p',{},'已合并']]]]]))
  assert.equal(body.querySelector('h2').textContent,'记录')
  assert.equal(body.querySelector('strong').textContent,'完成')
  assert.match(source,/\[x\]/)
  assert.equal(body.querySelector('u').textContent,'标题')
  assert.equal(body.querySelector('del').textContent,'旧版')
  assert.match(body.querySelector('table').textContent,/表格/)
  assert.doesNotMatch(source,/ignored|已合并/)
  const unsafe=clipboardSelection(html(['root',{},['script',{},'bad']]))
  assert.equal(unsafe.content.querySelector('script'),null)
  assert.equal((await paste('<article data-clipboard-cangjie="bad"><p>保留</p></article>')).source,'保留')
  assert.equal((await paste('<p>可见</p><template><p>隐藏</p></template>')).source,'可见')
})

test('DingTalk rich metadata keeps ordered list starts, code language and captions across block wrappers',async()=>{
  const tree=['root',{},['section',{},['h2',{},'操作说明'],
    ['ol',{start:4},['li',{},'下载'],['li',{},'安装']],
    ['pre',{language:'python'},['code',{},'if ok:\n    run()']],
    ['figure',{},['img',{src:'data:image/png;base64,YQ==',alt:'步骤图',onload:'hidden()'}],['figcaption',{},'操作顺序']],
    ['p',{},'末段 ',['sup',{},'2']]]]
  const {source,body,calls}=await paste('<article data-clipboard-cangjie=\''+JSON.stringify(tree)+'\'></article>')
  assert.equal(calls,1,source)
  assert.equal(body.querySelector('ol')?.start,4)
  assert.match(source,/python\nif ok:\n    run\(\)/)
  assert.equal(body.querySelector('img')?.alt,'步骤图')
  assert.equal(body.querySelector('sup')?.textContent,'2')
  assert.match(body.textContent,/操作顺序.*末段/s)
  assert.doesNotMatch(source,/onload|hidden\(|base64|cangjie/)
})

test('DingTalk skips duplicate templates beside the rendered copy but honors explicit fragment selection',async()=>{
  const zero=await paste('<article data-clipboard-cangjie=""><span data-cangjie-zero-width>\u200b</span><template><p>原文</p></template></article>')
  assert.equal(zero.source,'原文')
  const rendered='<p>可见稿件<img src="data:image/png;base64,YQ=="></p>'
  const content='<article data-clipboard-cangjie="">'+rendered+'<template><p>旧的模板<img src="https://example.org/unused"></p></template></article>'
  const result=await paste(content,'',[],async()=>assert.fail('hidden copy'))
  assert.equal(result.calls,1)
  assert.equal(result.body.textContent.trim(),'可见稿件')
  const selected=await paste('<article data-clipboard-cangjie="">'+rendered+'<template><p><!--StartFragment-->仅选中<!--EndFragment--></p></template></article>')
  assert.equal(selected.calls,0)
  assert.equal(selected.source,'仅选中')
})

test('DingTalk clipboard reader only accepts document image and CDN paths',()=>{
  const id='ab'.repeat(102)
  for(const address of ['https://alidocs.dingtalk.com/core/api/resources/img/'+id+'?tmpCode=code',
    'https://alidocs2-zjk-cdn.dingtalk.com/res/abc/img/photo.png'])assert.ok(isClipboardCdn(new URL(address)))
  for(const address of ['https://alidocs.dingtalk.com/i/nodes/test','https://alidocs.dingtalk.com/core/api/resources/img/abc',
    'https://alidocs2-zjk-cdn.dingtalk.com/noAuth.png','https://alidocs.oss-cn-zhangjiakou.aliyuncs.com/noAuth.png',
    'https://alidocs.dingtalk.com.example.com/core/api/resources/img/'+id])assert.ok(!isClipboardCdn(new URL(address)))
})

test('all workbench platforms have a clipboard fixture',()=>assert.deepEqual(Object.keys(cases).sort(),platforms.map(([id])=>id).sort()))
for(const [name,img] of Object.entries(cases)){
  test('clipboard shape · '+name,async()=>{
    const files=name==='obsidian'?[new File(['image'],'配图.png',{type:'image/png'})]:[]
    const text='<article><h2>二级标题</h2><p>起点<strong>强调</strong>和<code>gap_jac</code>。</p>'+img+
      '<p>图注与结尾</p><h6>末节</h6><pre data-language="js"><span class="line">if (a &lt; b)</span><span class="line">  f()</span></pre></article>'
    const {body,missing,calls,linked}=await paste(text,'',files,undefined,'https://discuss.google.dev/t/a')
    assert.equal(missing,0)
    assert.equal(linked,0)
    assert.equal(calls,1)
    assert.equal(body.querySelector('img').getAttribute('src'),'/_linkgo/files/image/1')
    assert.equal(body.querySelector('h2').textContent,'二级标题')
    assert.equal(body.querySelector('h6').textContent,'末节')
    assert.equal(body.querySelector('pre code').textContent,'if (a < b)\n  f()')
    body.querySelector('img').replaceWith('📷')
    assert.equal(body.textContent.replace(/\s+/g,''),'二级标题起点强调和gap_jac。📷图注与结尾末节if(a<b)f()')
  })
}
test('remote images are cached once, ordered, original first with a usable fallback',async()=>{
  const reads=[]
  const download=async url=>{
    reads.push(url)
    if(url.endsWith('/bad'))throw Error('unavailable')
    return new File([url],'good.png',{type:'image/png'})
  }
  const {calls,body}=await paste('<p>甲<img data-original="https://img.test/bad" src="https://img.test/good">乙<img src="https://img.test/good">丙</p>','',[],download)
  assert.deepEqual(reads.sort(),['https://img.test/bad','https://img.test/good'])
  assert.equal(calls,1)
  assert.equal(body.querySelectorAll('img').length,2)
  for(const image of body.querySelectorAll('img'))image.replaceWith('图')
  assert.equal(body.textContent.trim(),'甲图乙图丙')
})
test('responsive paste keeps CDN transformation commas and skips transparent placeholders before real pictures',async()=>{
  const original='https://img.alicdn.com/a.png?x-oss-process=image/resize,w_1600'
  const source=pastedMarkdown('<picture><source srcset="'+original+' 1x, https://img.test/b.png 2x"><img></picture>')
  assert.equal(renderMarkdownElement(source,new Map()).querySelector('img').getAttribute('src'),original)
  const reads=[]
  const download=async url=>{
    reads.push(url)
    if(url.endsWith('/expired'))throw Error('expired')
    return new File([url],'sample.png',{type:'image/png'})
  }
  const html='<p>起点<img srcset="small.png 320w,'+original+' 1600w">中间'+
    '<picture><source srcset="data:image/gif;base64,R0lGODlh 1x, /real.jpg 2x"><img src="about:blank"></picture>'+
    '<img data-srcset="/expired 3x" srcset="/backup 2x">终点</p>'
  const {body,linked,missing}=await paste(html,'',[],download,'https://img.test/page')
  assert.deepEqual(reads.sort(),[original,'https://img.test/real.jpg','https://img.test/expired','https://img.test/backup'].sort())
  assert.equal(linked+missing,0)
  for(const image of body.querySelectorAll('img'))image.replaceWith('图')
  assert.equal(body.textContent.trim(),'起点图中间图图终点')
})

test('clipboard keeps real words, literal tags, formulas, styled runs, emoji, tables and code lines',async()=>{
  const html='<div data-block-type="heading3">标题</div><p>段首<div style="display:inline"><code>J</code></div>尾</p>'+
    '<p><strong>相邻</strong><strong>中文</strong> <img class="emoji" alt="🤖" src="//example.com/emoji/1"> &lt;tag&gt; &amp;lt; ~~原样~~</p>'+
    '<p>设<span class="ql-formula" data-value="x_i"><span>duplicate</span></span>与<img class="ztext-math" alt="y" src="blob:no">。</p>'+
    '<table><tr><td>内容 A</td><td>行二</td></tr></table><pre><table><tr><td class="hljs-ln-numbers">1</td><td class="hljs-ln-code">a</td></tr><tr><td class="hljs-ln-code">  b</td></tr></table></pre>'
  const {body}=await paste(html)
  assert.equal(body.querySelector('h3').textContent,'标题')
  assert.match(body.textContent,/相邻中文 🤖 <tag> &lt; ~~原样~~/)
  assert.match(body.textContent,/设\$x_i\$与\$y\$。/)
  assert.equal(body.querySelector('pre').textContent,'a\n  b')
  assert.equal(body.querySelectorAll('td').length,2)
  assert.equal(body.querySelectorAll('img').length,0)
})
test('a CodeMirror example inside an article cannot switch the entire selection to plain text',async()=>{
  const html='<h2>参数</h2><p>先看<a href="/docs/a(b)?v=1&amp;k=二"><strong>接口</strong></a></p>'+
    '<pre data-language="js"><div class="cm-content"><div class="cm-line">const n = 1</div>'+
    '<div class="cm-line"><br></div><div class="cm-line">  f(n)</div></div></pre>'+
    '<h4>后续步骤</h4><p>保留末段</p>'
  const {body}=await paste(html,'参数\n先看接口\nconst n = 1\n\n  f(n)\n后续步骤\n保留末段',[],undefined,'https://example.org/read/1')
  assert.equal(body.querySelector('h2')?.textContent,'参数')
  assert.equal(body.querySelector('a strong')?.textContent,'接口')
  assert.equal(body.querySelector('a')?.href,'https://example.org/docs/a(b)?v=1&k=%E4%BA%8C')
  assert.equal(body.querySelector('pre code.language-js')?.textContent,'const n = 1\n\n  f(n)')
  assert.equal(body.querySelector('h4')?.nextElementSibling?.textContent,'保留末段')
})

test('clipboard restores nested code rows without losing tokens, indentation or example fences',async()=>{
  const html='<pre class="language-python"><code><span class="wrap"><span class="line">if ok:</span>'+
    '<span class="line">    <b>run</b>()</span><span class="line"></span><span class="line">done()</span></span></code></pre>'+
    '<pre>起点<ol><li>第一行</li><li>第二行</li></ol>末行</pre>'+
    '<pre><code>前</code> + <code>后</code></pre>'+
    '<pre data-lang="markdown"><code>  ```js\n  demo()\n  ```\n# 只是示例</code></pre><h3>下一节</h3>'
  const {body}=await paste(html)
  assert.deepEqual([...body.querySelectorAll('pre code')].map(n=>n.textContent),[
    'if ok:\n    run()\n\ndone()','起点\n第一行\n第二行\n末行','前 + 后','  ```js\n  demo()\n  ```\n# 只是示例'
  ])
  assert.equal(body.querySelector('h1'),null)
  assert.equal(body.querySelector('h3').textContent,'下一节')
})

test('embedded editor examples omit gutters and controls but keep blank lines, language and surrounding text',async()=>{
  const html='<p>开头</p><div class="cm-editor"><div class="cm-gutters">123</div><div class="cm-content">'+
    '<div class="cm-line">a()</div><div class="cm-line"><br></div><div class="cm-line">  b()</div></div></div>'+
    '<p>第二段</p><div class="CodeMirror"><div class="CodeMirror-code"><div><div class="CodeMirror-linenumber">1</div>'+
    '<pre class="CodeMirror-line"><span>print(1)</span></pre></div><pre class="CodeMirror-line">print(2)</pre></div></div>'+
    '<div class="ql-code-block-container"><select><option>JavaScript</option></select>'+
    '<div class="ql-code-block" data-language="js">if (ok)</div><div class="ql-code-block">  run()</div></div><p>末尾</p>'
  const {body}=await paste(html,'开头\n123\na()\n\n  b()\n第二段\n1print(1)\nprint(2)\nJavaScript\nif (ok)\n  run()\n末尾')
  assert.deepEqual([...body.querySelectorAll('pre code')].map(code=>[code.className,code.textContent]),[
    ['','a()\n\n  b()'],['','print(1)\nprint(2)'],['language-js','if (ok)\n  run()']
  ])
  assert.deepEqual([...body.querySelectorAll('p')].map(p=>p.textContent),['开头','第二段','末尾'])
  assert.doesNotMatch(body.textContent,/123|JavaScript|1print/)
})

test('Quill flat lists restore bullets, ordered levels, checked tasks and images in reading order',async()=>{
  const html='<ol><li data-list="bullet"><span class="ql-ui"></span>总览</li>'+
    '<li data-list="ordered" class="ql-indent-1">一</li><li data-list="ordered" class="ql-indent-1">二</li>'+
    '<li data-list="checked" class="ql-indent-2">已核对<img src="https://img.test/1.png"></li>'+
    '<li data-list="unchecked" class="ql-indent-2">待核对</li><li data-list="bullet">结尾</li></ol>'
  const {body}=await paste(html)
  assert.equal(body.firstElementChild.tagName,'UL')
  assert.equal(body.querySelectorAll('ul > li > ol > li').length,2)
  assert.deepEqual([...body.querySelectorAll('ol ul li .md-check')].map(el=>el.textContent),['☑','☐'])
  assert.equal(body.querySelector('ol ul li img')?.getAttribute('src'),'/_linkgo/files/image/1')
  assert.equal(body.textContent.replace(/\s/g,''),'总览一二☑已核对☐待核对结尾')
})

test('nested numbering starts above one and a trailing sentence returns to its parent',async()=>{
  const html='<ol start="9"><li>第一步<ol start="4"><li>第四项</li><li>第五项</li></ol>回到第一步</li>'+
    '<li>第二步<ol start="12"><li>第十二项<ul><li><a href="https://example.org/a">资料</a></li></ul></li></ol></li></ol>'
  const {body,source}=await paste(html)
  assert.deepEqual(Array.from(body.querySelectorAll('ol'),list=>[list.start,list.children.length]),[[9,2],[4,2],[12,1]])
  assert.equal(body.querySelector('ol ol').textContent.replace(/\s/g,''),'第四项第五项')
  assert.equal(body.querySelector('ol ol + p').textContent,'回到第一步')
  assert.equal(body.querySelector('ol ol ul li a').href,'https://example.org/a')
  assert.equal(renderMarkdownElement(source,new Map()).innerHTML,body.innerHTML)
})
test('partial reversed lists retain their original numbers and explicit resets',async()=>{
  const html='<ol reversed><li>选区前</li><li><!--StartFragment-->甲</li><li>乙</li><li value="8">丙</li>'+
    '<li>丁<!--EndFragment--></li><li>选区后</li></ol>'
  const {body}=await paste(html)
  assert.deepEqual(Array.from(body.querySelectorAll('ol'),list=>[list.start,list.textContent.trim()]),[[5,'甲'],[4,'乙'],[8,'丙'],[7,'丁']])
  const negative=await paste('<ol start="-1"><li>负数</li><li>零</li><li>正数</li></ol>')
  assert.equal(negative.body.textContent.replace(/\s/g,''),'-1.负数0.零1.正数')
  const nested=await paste('<ol><li>父级<ol reversed start="5"><li>甲</li><li>乙</li></ol></li><li>同级</li></ol>')
  assert.deepEqual(Array.from(nested.body.querySelectorAll('ol ol'),list=>list.start),[5,4])
  assert.equal(nested.body.querySelector('ol').children.length,2)
})
test('bare selected items, accessible lists and rich quotes retain their individual boundaries',async()=>{
  const html='<li>第一项</li>\n<li>第二项</li><p>间隔</p><li value="6">子选区</li><li>继续</li>'+
    '<div role="blockquote"><div role="list"><div role="listitem">引用第一行<br>第二行</div>'+
    '<div role="listitem">附图<img src="https://img.test/a"></div></div></div><p>末段</p>'
  const {body,calls}=await paste(html)
  assert.deepEqual(Array.from(body.children,el=>el.tagName),['UL','P','OL','BLOCKQUOTE','P'])
  assert.equal(body.querySelector('ol').start,6)
  assert.equal(body.querySelector('blockquote ul').children.length,2)
  assert.equal(body.querySelectorAll('blockquote br').length,1)
  assert.equal(calls,1)
  assert.ok(body.querySelector('blockquote li img'))
  assert.equal(body.textContent.replace(/\s/g,''),'第一项第二项间隔子选区继续引用第一行第二行附图末段')
})
test('flat accessible list levels preserve clipped nesting, while serialized task states override stale inputs',async()=>{
  const html='<div role="list"><div role="listitem" aria-level="3">父项</div>'+
    '<div role="listitem" aria-level="4" data-checked="true"><label><input type="checkbox"></label><div>已完成</div></div>'+
    '<div role="listitem" aria-level="5">孙项</div>'+
    '<div role="listitem" aria-level="4" data-checked="false"><label><input type="checkbox" checked></label><div>待复核</div></div>'+
    '<div role="listitem" aria-level="3">末项</div></div>'
  const {body}=await paste(html)
  assert.deepEqual(Array.from(body.querySelectorAll('ul'),list=>list.children.length),[2,2,1])
  assert.equal(body.querySelector('li li li').textContent.trim(),'孙项')
  assert.deepEqual(Array.from(body.querySelectorAll('.md-check'),mark=>mark.textContent),['☑','☐'])
  assert.equal(body.textContent.replace(/\s/g,''),'父项☑已完成孙项☐待复核末项')
})
test('separate task labels share their paragraph with a single marker and keep subitems, images and code',async()=>{
  const html='<ul data-type="taskList"><li data-type="taskItem" data-checked="true">'+
    '<label><input type="checkbox" checked><span></span></label><div><p><strong>已检查</strong>图文</p>'+
    '<ul><li data-checked="false"><p>待办<a href="/review">复核</a><br>看图<img src="https://img.test/a"></p></li></ul>'+
    '<pre><code>if ready:\n\n    save()</code></pre></div></li>'+
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox"></label><div><p>继续</p></div></li></ul>'
  const {body,source,calls}=await paste(html,'',[],undefined,'https://example.org/article')
  assert.equal(calls,1)
  assert.deepEqual(Array.from(body.querySelectorAll('.md-check'),el=>el.textContent),['☑','☐','☐'])
  assert.equal(body.querySelector('strong').textContent,'已检查')
  assert.equal(body.querySelector('ul ul li a').href,'https://example.org/review')
  assert.ok(body.querySelector('ul ul li br + img'))
  assert.equal(body.querySelector('pre code').textContent,'if ready:\n\n    save()')
  const saved=openMarkdown({body:body.innerHTML,markdown:source})
  const copy=renderMarkdownElement(saved.source,saved.images)
  assert.ok(copy.isEqualNode(body))
  copy.querySelector('img').setAttribute('src','https://cdn.test/a.png')
  const sent=renderMarkdownElement(distributionMarkdown(source,copy.innerHTML),new Map())
  assert.ok(sent.isEqualNode(copy))
})
test('standalone, empty and table checkboxes stay readable without converting code samples',async()=>{
  const html='<p>前<input type="checkbox" checked>后</p><ul><li><input type="checkbox"></li></ul>'+
    '<table><tr><td><input type="checkbox" checked>已读</td></tr></table><pre><code>- [x] 原样</code></pre>'
  const {body}=await paste(html)
  assert.equal(body.textContent.replace(/\s/g,''),'前☑后☐☑已读-[x]原样')
  assert.equal(body.querySelector('pre').textContent,'- [x] 原样')
})
test('adjacent ordered lists keep independent numbering, explicit restarts and nested links',async()=>{
  const html='<ol start="4"><li>准备</li><li>读取<ul><li><a href="https://example.org/a">甲</a></li></ul></li></ol>'+
    '<ol><li>第一节</li><li value="9">附录</li><li>索引</li></ol><ol start="20"><li>补充</li></ol>'
  const {body}=await paste(html)
  assert.deepEqual([...body.querySelectorAll('ol')].map(el=>[el.start,el.children.length]),[[4,2],[1,1],[9,2],[20,1]])
  assert.equal(body.querySelector('ol li ul a')?.href,'https://example.org/a')
  assert.equal(body.textContent.replace(/\s/g,''),'准备读取甲第一节附录索引补充')
})

test('clipboard preserves distinct targets on repeated labels, encoded parameters and image links',async()=>{
  const html='<p>参考 <a href="/a?one=1&amp;copy;=2"><strong>资料</strong></a> 与 '+
    '<a href="/b?a=(x)&amp;v=2#章节">资料</a>。https://example.org/plain</p>'+
    '<p><a href="/图集"><img src="https://img.test/a.png" alt="查看"></a></p>'
  const {body}=await paste(html,'',[],undefined,'https://example.org/start')
  assert.deepEqual([...body.querySelectorAll('a')].map(a=>[a.textContent,a.href]),[
    ['资料','https://example.org/a?one=1&copy;=2'],['资料',new URL('https://example.org/b?a=(x)&v=2#章节').href],
    ['https://example.org/plain','https://example.org/plain'],['',new URL('https://example.org/图集').href]
  ])
  assert.equal(body.querySelector('a img')?.getAttribute('src'),'/_linkgo/files/image/1')
})

test('desktop fragment keeps selected formatting and numbering without reading unselected pictures',async()=>{
  const html='Version:1.0\r\nStartHTML:00000000\r\nEndHTML:00000000\r\nSourceURL:https://example.org/article/notes\r\n'+
    '<html><body><img src="https://img.test/before.png"><ol start="3"><li>未选</li>'+
    '<li>不要<strong>提前<!--StartFragment-->阶段一</strong> <code>gap_jac</code></li>'+
    '<li><a href="../chapter">资料</a><img src="./figure.png">末段<!--EndFragment-->不要</li>'+
    '<li>未选</li></ol><img src="https://img.test/after.png"></body></html>'
  const reads=[]
  const {body}=await paste(html,'阶段一 gap_jac\n资料 末段',[],async url=>{
    reads.push(url)
    return new File(['img'],'figure.png',{type:'image/png'})
  })
  assert.deepEqual(reads,['https://example.org/article/figure.png'])
  assert.equal(body.querySelector('ol')?.start,4)
  assert.equal(body.querySelector('strong')?.textContent,'阶段一')
  assert.equal(body.querySelector('code')?.textContent,'gap_jac')
  assert.equal(body.querySelector('a')?.href,'https://example.org/chapter')
  assert.equal(body.textContent.replace(/\s/g,''),'阶段一gap_jac资料末段')
})

test('adjacent inline formulas, literal code and fallback pictures are kept in place',async()=>{
  const {body,source}=await paste('<p>起点<code>print("$x$")</code>取<span data-tex="x_i"></span><span data-tex="y_i"></span>2'+
    '<img src="https://img.test/a">末尾<code>  a  +  b  </code>。</p>'+
    '<p>另有<span data-latex="\\text{cost } \\$5"></span>和<code>gap_jac</code>。</p>')
  assert.deepEqual([...body.querySelectorAll('code')].map(node=>node.textContent),['print("$x$")','  a  +  b  ','gap_jac'])
  assert.deepEqual([...body.querySelectorAll('.article-formula')].map(node=>node.textContent),['$x_i$','\\(y_i\\)','\\(\\text{cost } \\$5\\)'])
  assert.equal(body.querySelector('img').nextSibling.textContent,'末尾')
  assert.doesNotMatch(source,/LINKGOMATH/)
})

test('presentation MathML without TeX keeps structure and drops the duplicate display copy',async()=>{
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const html='<p>设<mjx-container><span>重复的显示层</span><img src="https://img.test/preview.png">'+
    '<mjx-assistive-mml><math><msubsup><mi>x</mi><mi>i</mi><mn>2</mn></msubsup></math></mjx-assistive-mml>'+
    '</mjx-container>是变量，配图<img src="https://img.test/keep.png"></p>'+
    '<math display="block"><mrow><mi>y</mi><mo>=</mo><mfrac><msqrt><mi>a</mi><mo>+</mo><mi>b</mi></msqrt><mn>2</mn></mfrac></mrow></math>'+
    '<p>比较<math><semantics><mi>a</mi><annotation encoding="application/x-tex">\\alpha</annotation></semantics></math>与代码<code>$x_i$</code></p>'
  const reads=[]
  const {body,source}=await paste(html,'',[],async url=>{reads.push(url);return new File(['png'],'1.png',{type:'image/png'})})
  assert.deepEqual(reads,['https://img.test/keep.png'])
  assert.doesNotMatch(source,/重复的显示层|preview\.png/)
  assert.deepEqual([...body.querySelectorAll('.article-formula')].map(el=>el.textContent),['$x_{i}^{2}$','$$y=\\frac{\\sqrt{a+b}}{2}$$','$\\alpha$'])
  const preview=clipboardTemplate(formulaBody(body.innerHTML)).content
  assert.equal(preview.querySelectorAll('img.math-inline').length,2)
  assert.equal(preview.querySelectorAll('img.math-display').length,1)
  for(const img of preview.querySelectorAll('.article-formula img')){
    assert.match(decodeURIComponent(img.src),/^data:image\/svg\+xml;.*<svg/)
    assert.doesNotMatch(decodeURIComponent(img.src),/merror/)
  }
  assert.equal(preview.querySelector('code').textContent,'$x_i$')
  const sent=clipboardTemplate(formulaBody(body.innerHTML,'wechat')).content
  assert.equal(sent.querySelectorAll('img').length,4)
  assert.equal(sent.querySelector('code').textContent,'$x_i$')
})

test('unrecognized MathML uses the intact fallback figure rather than guessing at a partial expression',async()=>{
  const seen=[]
  const {body}=await paste('<p>图前<math altimg="diagram.png" alttext=""><mfrac><mi>x</mi><menclose notation="box"><mi>y</mi></menclose></mfrac></math>图后</p>'+
    '<p>矩阵<math><mfenced open="[" close="]"><mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr>'+
    '<mtr><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd></mtr></mtable></mfenced></math>结束</p>','',[],async address=>{
    seen.push(address)
    return new File(['img'],'diagram.png',{type:'image/png'})
  },'https://example.org/post/')
  assert.deepEqual(seen,['https://example.org/post/diagram.png'])
  assert.equal(body.querySelector('img')?.previousSibling.textContent,'图前')
  assert.equal(body.querySelector('img')?.nextSibling.textContent,'图后')
  assert.equal(body.querySelectorAll('.article-formula').length,1)
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const preview=clipboardTemplate(formulaBody(body.innerHTML)).content
  const svg=decodeURIComponent(preview.querySelector('img.math-inline').src)
  assert.match(svg,/data-mml-node="mtable"/)
  assert.doesNotMatch(svg,/merror/)
})

test('a script and its preview are one formula, and missing math cannot silently disappear',async()=>{
  const {body}=await paste('<p>起点<mjx-container><math><mi>x</mi></math></mjx-container><script type="math/tex">x_i</script>末段</p>')
  assert.equal(body.textContent.trim(),'起点$x_i$末段')
  await assert.rejects(paste('<p>前<math><menclose notation="box"><mi>b</mi></menclose></math>后</p>'),/数学公式/)
})

test('selection markers stay scoped to real clipboard input and keep formatted boundaries intact',async()=>{
  const html='<base href="https://img.test/folder/"><p>前文<em>忽略<!--StartFragment-->只复制<img src="a.png">这里<!--EndFragment-->忽略</em>后文</p>'
  const seen=[]
  const {body}=await paste(html,'',[],async url=>{seen.push(url);return new File(['img'],'a.png',{type:'image/png'})})
  assert.equal(body.textContent.trim(),'只复制这里')
  assert.equal(body.querySelector('em img')?.getAttribute('src'),'/_linkgo/files/image/1')
  assert.deepEqual(seen,['https://img.test/folder/a.png'])
  assert.equal(clipboardTemplate(html).content.textContent,'前文忽略只复制这里忽略后文')
  const partial=clipboardSelection('<p>全<!--StartFragment-->段</p>')
  assert.equal(partial.content.textContent,'全段')
})

test('Markdown from a source editor keeps code examples, reference images and literals',async()=>{
  const md='# 标题\n\n![一](https://img.test/a)\n\n~~~md\n![例](https://img.test/example)\n~~~\n\n![二][ref]\n\n[ref]: https://img.test/a'
  for(const html of ['','<div class="cm-line">标题</div>']){
    const {body,source,calls}=await paste(html,md)
    assert.equal(calls,1)
    assert.equal(body.querySelectorAll('img').length,2)
    assert.ok(source.includes('~~~md\n![例](https://img.test/example)\n~~~'))
    assert.equal(body.querySelector('h1').textContent,'标题')
  }
})
test('mixed Markdown image tags survive paste, draft reopen and distribution in reading order',async()=>{
  const example='<img src="https://img.test/example.png">'
  const md=['## 开头','前<img alt="图[1] > $x$ &amp; *号" src="loading.gif" data-src="./a.png?token=abc&amp;b=1" onload="bad()">后',
    '[<IMG src="//img.test/b.png" />](https://article.test/page)',
    '<img src="https://img.test/b.png">\n![同图](https://img.test/b.png)\n~~~html\n'+example+'\n~~~',
    '行内 '+String.fromCharCode(96)+example+String.fromCharCode(96)+' 保留','###### 末节'].join('\n\n')
  const reads=[]
  const {body,source,calls,missing}=await paste('<div class="cm-line">源码</div>',md,[],async url=>{
    reads.push(url)
    return new File([url],'img.png',{type:'image/png'})
  },'https://img.test/entry')
  assert.deepEqual(reads.sort(),['https://img.test/a.png?token=abc&b=1','https://img.test/b.png'])
  assert.equal(calls,2)
  assert.equal(missing,0)
  assert.doesNotMatch(source,/loading\.gif|onload|token=|linkgoasset/)
  assert.equal(body.querySelector('p').textContent,'前后')
  assert.equal(body.querySelector('img').alt,'图[1] > $x$ & *号')
  assert.equal(body.querySelector('a').href,'https://article.test/page')
  assert.equal(body.querySelector('h6').textContent,'末节')
  assert.deepEqual(Array.from(body.querySelectorAll('code'),n=>n.textContent),[example,example])
  const draft=openMarkdown({body:body.innerHTML,markdown:source})
  const reopened=renderMarkdownElement(draft.source,draft.images)
  assert.equal(reopened.innerHTML,body.innerHTML)
  const pictures=articleResources(source).map(p=>p.url)
  assert.equal(articleResources(source)[0].label,'图[1] > $x$ & *号')
  assert.equal(pictures.length,4)
  assert.equal(new Set(pictures.slice(1)).size,1)
  reopened.querySelectorAll('img').forEach((img,i)=>img.setAttribute('src','https://cdn.test/'+i))
  const sent=distributionMarkdown(draft.source,reopened.innerHTML)
  assert.deepEqual(articleResources(sent).map(p=>p.url),[0,1,2,3].map(i=>'https://cdn.test/'+i))
  assert.ok(sent.includes('~~~html\n'+example+'\n~~~'))
})
test('centered Markdown illustrations import without turning rich inline code into an image',async()=>{
  const tag='<img alt="图示" src="https://img.test/photo">'
  const md='开头\n\n<p align="center">\n'+tag+'\n</p>\n\n中间\n\n<center>'+tag+'</center>\n\n结尾'
  const {body,calls,source}=await paste('',md)
  assert.equal(calls,1)
  assert.equal(body.querySelectorAll('img').length,2)
  assert.equal(body.textContent.replace(/\s+/g,''),'开头中间结尾')
  assert.doesNotMatch(source,/<img|center|linkgoasset/)
  const example=await paste('<p>示例 <code>&lt;img alt="图示" src="https://img.test/photo"&gt;</code></p>','示例 '+tag)
  assert.equal(example.calls,0)
  assert.equal(example.body.querySelector('code').textContent,tag)
})
test('linked captions, superscript citations and endnotes keep their exact destinations across a round trip',async()=>{
  const html='<base href="https://example.org/article"><p>正文<sup id="r"><a href="#注释">[1]</a></sup>继续'+
    '<sup><a href="https://example.org/other#注释">[2]</a></sup>。</p>'+
    '<figure><img alt="图一" src="https://img.test/a.jpg"><figcaption>图一 · <a href="#chapter">结果</a></figcaption></figure>'+
    '<h3 id="chapter">第三节</h3><ol><li id="注释"><p>来源 <a href="https://example.org/article#r">↩</a></p></li></ol>'
  const {body,source,calls}=await paste(html)
  assert.equal(calls,1)
  const view=openMarkdown({body:body.innerHTML,markdown:source})
  const reopened=renderMarkdownElement(view.source,view.images)
  assert.equal(reopened.innerHTML,body.innerHTML)
  reopened.querySelector('img').src='https://cdn.test/photo.jpg'
  const sent=renderMarkdownElement(distributionMarkdown(source,reopened.innerHTML),new Map())
  assert.equal(sent.querySelector('img').src,'https://cdn.test/photo.jpg')
  const links=sent.querySelectorAll('a')
  const target=link=>sent.querySelector('[data-lg-anchor="'+link.getAttribute('href').slice(1)+'"]')
  assert.equal(links[0].parentElement.localName,'sup')
  assert.equal(target(links[0]).closest('li').textContent.trim(),'来源 ↩')
  assert.equal(links[1].getAttribute('href'),'https://example.org/other#%E6%B3%A8%E9%87%8A')
  assert.equal(target(links[2]).parentElement.textContent,'第三节')
  assert.equal(target(links[3]).nextElementSibling.textContent,'[1]')
  assert.equal(sent.textContent.replace(/\s/g,''),'正文[1]继续[2]。图一·结果第三节来源↩')
})
test('local reference navigation stays in the clicked preview and respects collapsed sections and reduced motion',async()=>{
  const {followArticleLink}=await import('../../studio/src/articleAnchors.ts')
  const {body}=await paste('<p><a href="#n"><strong>查看注释</strong></a></p><details><summary>展开</summary><p id="n">说明</p></details>')
  const other=body.cloneNode(true)
  const calls=[]
  for(const view of [body,other]){
    view.querySelector('[data-lg-anchor]').scrollIntoView=options=>calls.push([view,options.behavior])
  }
  let prevented=0
  const click=target=>followArticleLink({target,currentTarget:body,preventDefault:()=>prevented++})
  const old=window.matchMedia
  try{
    window.matchMedia=()=>({matches:false})
    click(body.querySelector('strong'))
    assert.equal(body.querySelector('details').open,true)
    assert.equal(other.querySelector('details').open,false)
    window.matchMedia=()=>({matches:true})
    click(body.querySelector('a'))
    assert.deepEqual(calls,[[body,'smooth'],[body,'instant']])
    body.innerHTML='<h2>实验 Results</h2><a href="#%E5%AE%9E%E9%AA%8C-results">定位</a>'
    body.querySelector('h2').scrollIntoView=()=>calls.push('heading')
    click(body.querySelector('a'))
    assert.equal(calls.at(-1),'heading')
    body.querySelector('a').href='#history'
    click(body.querySelector('a'))
    body.querySelector('a').href='https://example.org/a#history'
    click(body.querySelector('a'))
    assert.equal(calls.length,3)
    assert.equal(prevented,4)
  }finally{window.matchMedia=old}
})
test('Markdown footnotes preserve adjacent references, continuation images, formatting, math and backlinks',async()=>{
  const md='采样[^数据][^2]，复核[^数据]。\n[^数据]: **说明** $x$ [来源](https://example.org/)\n'+
    '    图前![校对](https://img.test/1.png)图后\n[^2]: ![附图](https://img.test/2.png)\n\n## 下一节'
  const {source,body,calls}=await paste('',md)
  assert.equal(calls,2)
  assert.equal(articleResources(source).length,2)
  assert.deepEqual([...body.querySelectorAll('sup a')].map(a=>a.textContent),['[数据]','[2]','[数据]'])
  assert.equal(body.querySelector('strong').textContent,'说明')
  assert.equal(body.querySelector('.article-formula').textContent,'$x$')
  assert.equal(body.querySelector('a[href="https://example.org/"]').textContent,'来源')
  assert.equal(body.querySelector('h2').textContent,'下一节')
  assert.equal(body.querySelectorAll('a[href^="#lg-note-1-"]').length,2)
  const pictures=[...body.querySelectorAll('img')]
  assert.equal(pictures[0].previousSibling.textContent,'图前')
  assert.ok(pictures[0].nextSibling.textContent.startsWith('图后'))
  pictures.forEach((img,i)=>img.src='https://cdn.test/'+i+'.jpg')
  const sent=distributionMarkdown(source,body.innerHTML)
  assert.equal(sent,md.replace('https://img.test/1.png','https://cdn.test/0.jpg').replace('https://img.test/2.png','https://cdn.test/1.jpg'))
})
test('multi-paragraph footnotes cache actual pictures only and keep linked thumbnails, lists and code on delivery',async()=>{
  const sample='![示例](https://img.test/example.png) $sample$'
  const md=['正文[^a]，再读[^a]。','','[^a]:','    详见[原图][photo]','','    - [![缩略图][photo]](https://example.org/view)',
    '    - $x$','','    ~~~','    '+sample,'    ~~~','','        '+sample,'','    图前![乙](https://img.test/b.png)图后',
    '','## 正文继续','','[photo]: https://img.test/a.png'].join('\n')
  const {body,source,calls}=await paste('',md)
  assert.equal(calls,2)
  assert.deepEqual(articleResources(source).map(item=>item.line),[6,15])
  assert.deepEqual([...body.querySelectorAll('pre')].map(el=>el.textContent),[sample,sample])
  assert.equal(body.querySelector('li a img').alt,'缩略图')
  assert.equal(body.querySelector('li a').getAttribute('href'),'https://example.org/view')
  assert.equal(body.querySelector('.article-formula').textContent,'$x$')
  assert.equal(body.querySelector('a[href="https://img.test/a.png"]').textContent,'原图')
  assert.equal(body.querySelector('h2').previousElementSibling.textContent,'图前图后 ↩1 ↩2')
  const images=body.querySelectorAll('img')
  images.forEach((image,i)=>image.src='https://cdn.test/'+i+'.png')
  body.querySelector('.article-formula').textContent='x'
  const sent=renderedMathMarkdown(source,body.innerHTML)
  assert.equal(sent,md.replace('![缩略图][photo]','![缩略图](https://cdn.test/0.png)').replace('https://img.test/b.png','https://cdn.test/1.png').replace('$x$','x'))
})
test('pasting rendered footnotes twice gives each copy its own destinations and backlinks',async()=>{
  const md='正文[^a]\n\n[^a]: 说明\n\n    末段'
  const html=renderMarkdownElement(md,new Map()).innerHTML
  const first=await paste(html),second=await paste(html)
  const body=renderMarkdownElement([md,first.source,second.source].join('\n\n'),new Map())
  const ids=[...body.querySelectorAll('[data-lg-anchor]')].map(node=>node.dataset.lgAnchor)
  assert.equal(new Set(ids).size,6)
  assert.deepEqual([...body.querySelectorAll('a')].map(a=>a.getAttribute('href')),[1,0,3,2,5,4].map(i=>'#'+ids[i]))
})
function joinMarkdown(left,source,right='',remove=''){
  const {doc}=EditorState.create({doc:left+remove+right})
  return left+prepareEditorPaste(doc,{from:left.length,to:left.length+remove.length},source)+right
}
test('merged Markdown preserves full, collapsed and shortcut references without rerouting earlier pictures',()=>{
  const first='甲 [资料][Photo] ![图][photo]\n\n[Photo]: https://old.test/1\n\n[ref-1]: https://old.test/reserved'
  const second='乙 [资料][PHOTO] [Photo][] [PHOTO] ![photo] [![图][photo]][Photo]\n\n[photo]: https://new.test/2 "乙"'
  for(const merged of [joinMarkdown(first,second),joinMarkdown('',second,first)]){
    assert.ok(merged.includes(first))
    assert.ok(merged.includes('[ref-2]: https://new.test/2 "乙"'))
    const body=renderMarkdownElement(merged,new Map())
    const old=Array.from(body.querySelectorAll('p')).find(p=>p.textContent.startsWith('甲'))
    const current=Array.from(body.querySelectorAll('p')).find(p=>p.textContent.startsWith('乙'))
    assert.equal(old.querySelector('img').src,'https://old.test/1')
    assert.equal(old.querySelector('a').href,'https://old.test/1')
    assert.deepEqual([...current.querySelectorAll('a')].map(a=>a.textContent),['资料','Photo','PHOTO',''])
    assert.deepEqual([...current.querySelectorAll('img')].map(img=>img.alt),['photo','图'])
    // Markdown keeps the title; the studio intentionally omits hover tooltips.
    assert.ok([...current.querySelectorAll('a,img')].every(el=>(el.href||el.src)==='https://new.test/2'&&!el.hasAttribute('title')))
  }
})
test('plain Markdown paste scopes adjacent footnotes but preserves code, math, escapes and link labels',async()=>{
  const original='甲[^1] [^数据]\n\n[^1]: 一\n[^数据]: 原文'
  const literal='[正文[^数据]](https://a.test/) [^1](https://b.test/) \\[^1] \x60[^数据]\x60 $a[^1]$'
  const fence='~~~md\n[^1]: 示例\n[^数据]\n~~~'
  const source='乙[^1][^2] 详见[^数据]\n\n'+literal+'\n\n'+fence+'\n\n[^1]: 新注\n[^2]: 二\n[^数据]: 说明'
  const plain=await paste('',source.replaceAll('\n','\r\n'))
  assert.equal(plain.source,source)
  const joined=joinMarkdown(original,plain.source)
  assert.ok(joined.includes(literal)&&joined.includes(fence))
  assert.ok(joined.includes('乙[^3][^2] 详见[^数据-2]'))
  const view=renderMarkdownElement(joined,new Map())
  assert.deepEqual([...view.querySelectorAll('sup a')].map(el=>el.getAttribute('href')),
    [1,2,3,4,5].map(n=>'#lg-note-'+n))
  assert.equal(joinMarkdown('',source,'',original),source)
  assert.equal(joinMarkdown('前文\n\n',original,'',original),'前文\n\n'+original)
  assert.equal(joinMarkdown(original,'另见[^1]'),original+'另见[^1]')
  assert.equal(joinMarkdown('甲','[ref]: https://a.test/','乙'),'甲\n\n[ref]: https://a.test/\n\n乙')
})
test('queued imports resolve duplicate labels against the live document and survive Markdown delivery',async()=>{
  let state=EditorState.create()
  const errors=[]
  const queue=createEditorImports(()=>{},error=>errors.push(error))
  const range={from:0,to:0}
  const pending=[1,2,3].map(i=>queue.enqueue(range,'导入',async()=>{
    const text='第'+i+'段[^1] [来源][data] ![图][data]\n\n[^1]: 注'+i+'\n\n[data]: https://img.test/'+i+'.png'
    const work=platformPaste(clipboardSelection(''),text,[])
    const result=await work(new AbortController().signal,()=>{},async()=> '/_linkgo/files/image/'+i,
      async()=>new File(['img'],'sample.png',{type:'image/png'}))
    return result.source
  },(slot,source)=>{
    const insert=prepareEditorPaste(state.doc,slot,source)
    const tx=state.update({changes:{...slot,insert}})
    queue.map(tx.changes)
    state=tx.state
  }))
  await Promise.all(pending)
  assert.deepEqual(errors,[])
  const source=state.doc.toString()
  const view=renderMarkdownElement(source,new Map())
  assert.deepEqual([...view.querySelectorAll('img')].map(el=>el.getAttribute('src')),[1,2,3].map(i=>'/_linkgo/files/image/'+i))
  view.querySelectorAll('img').forEach((el,i)=>el.src='https://cdn.test/'+i+'.png')
  const sent=renderMarkdownElement(distributionMarkdown(source,view.innerHTML),new Map())
  assert.deepEqual([...sent.querySelectorAll('sup a')].map(el=>el.getAttribute('href')),[1,2,3].map(i=>'#lg-note-'+i))
  assert.deepEqual([...sent.querySelectorAll('a[href^="https"]')].map(el=>el.href),[1,2,3].map(i=>'https://img.test/'+i+'.png'))
  assert.deepEqual([...sent.querySelectorAll('img')].map(el=>el.src),[0,1,2].map(i=>'https://cdn.test/'+i+'.png'))
})
test('copied Markdown anchor markers and links are isolated without touching code examples',()=>{
  const mark='<span id="lg-ref-0123456789ab-1"></span>'
  const md='[详情](#lg-ref-0123456789ab-1)\n\n'+mark+'正文\n\n~~~\n'+mark+'\n~~~'
  const output=renderMarkdownElement(joinMarkdown(md,md),new Map())
  const ids=[...output.querySelectorAll('[data-lg-anchor]')].map(el=>el.dataset.lgAnchor)
  assert.equal(new Set(ids).size,2)
  assert.deepEqual([...output.querySelectorAll('a')].map(a=>a.hash),ids.map(id=>'#'+id))
  assert.deepEqual([...output.querySelectorAll('pre')].map(pre=>pre.textContent),[mark,mark])
})
test('literal paste applies inside code only, including empty and unfinished fences',async()=>{
  const {markdownParser}=await import('../../studio/src/markdown.ts')
  const check=(left,right,selection='')=>insideCode(markdownParser.parse(left+selection+right),
    {from:left.length,to:left.length+selection.length})
  assert.ok(check('~~~md\n','\n~~~'))
  assert.ok(check('~~~md\n',''))
  assert.ok(check('正文 \x60','\x60 尾段','示例'))
  assert.ok(check('    代码',''))
  assert.equal(check('~~~md\n正文\n~~~',''),false)
  assert.equal(check('甲','乙','~~~\n代码\n~~~'),false)
  assert.equal(check('甲\x60代码\x60','乙'),false)
})
test('footnotes keep duplicate definitions visible and do not leak to other documents, code or ordinary references',()=>{
  const md='正文[^1] [资料][ref] '+String.fromCharCode(96)+'[^1]'+String.fromCharCode(96)+'\n\n'+
    '[^1]: 甲\n[^1]: 乙\n\n[ref]: https://example.org/\n\n~~~\n[^1]: 原样\n~~~'
  const body=renderMarkdownElement(md,new Map())
  assert.equal(body.querySelectorAll('sup a').length,1)
  assert.equal(body.querySelector('a[href="https://example.org/"]').textContent,'资料')
  assert.match(body.textContent,/甲[\s\S]*乙/)
  assert.equal(body.querySelector('code').textContent,'[^1]')
  assert.equal(body.querySelector('pre code').textContent,'[^1]: 原样')
  assert.equal(renderMarkdownElement('另一篇[^1]',new Map()).textContent.trim(),'另一篇[^1]')
})
test('escaped brackets in citations do not consume the actual formula following the link',()=>{
  const md='取[\\[1\\]](https://example.org/n)和[\\(v\\)](https://example.org/v)。\n\n\\[x+y\\]'
  const view=renderMarkdownElement(md,new Map())
  const formulas=[...view.querySelectorAll('.article-formula')]
  assert.equal(formulas.length,2)
  formulas[0].textContent='ν'
  formulas[1].innerHTML='<img src="https://img.test/formula.png">'
  const sent=renderedMathMarkdown(md,view.innerHTML)
  assert.equal(sent,'取[\\[1\\]](https://example.org/n)和[ν](https://example.org/v)。\n\n![数学公式](https://img.test/formula.png)')
})
test('Markdown figures keep linked originals, responsive variants, captions and the next section',async()=>{
  const group='<figure class="wide">\n<a href="../read?q=1&amp;b=2"><picture>'+
    '<source srcset="small.webp 320w, large.webp 1600w"><img src="loading.gif" alt="图 [A]"></picture></a>'+
    '<img src="b.jpg" alt="图 B">\n<figcaption>图 1 · <strong>比较</strong> <code>gap_jac</code> 和 <a href="/notes">注释</a></figcaption>\n</figure>'
  const reads=[]
  const md='## 图文\n\n'+group+'\n### 结论\n最后一行\n\n~~~html\n'+group+'\n~~~'
  const {body,calls,missing,source}=await paste('',md,[],async url=>{
    reads.push(url)
    return new File([url],'content.png',{type:'image/png'})
  },'https://img.test/files/page')
  assert.equal(missing,0)
  assert.equal(calls,2)
  assert.deepEqual(reads.sort(),['https://img.test/files/b.jpg','https://img.test/files/large.webp'])
  assert.deepEqual(Array.from(body.querySelectorAll('img'),img=>img.alt),['图 [A]','图 B'])
  assert.equal(body.querySelector('a img').alt,'图 [A]')
  assert.deepEqual(Array.from(body.querySelectorAll('a'),a=>a.href),['https://img.test/read?q=1&b=2','https://img.test/notes'])
  assert.equal(body.querySelector('strong').textContent,'比较')
  assert.equal(body.querySelector('p code').textContent,'gap_jac')
  assert.equal(body.querySelector('h3').textContent,'结论')
  assert.equal(body.querySelector('pre').textContent,group)
  assert.doesNotMatch(source.split('~~~')[0],/linkgoasset|<figure|<source|<img|loading\.gif/)
  assert.ok(source.includes('### 结论\n最后一行'))
  assert.equal(articleResources(source).length,2)
  assert.equal(distributionMarkdown(source,body.innerHTML),source)
})
test('literal examples in Markdown wrappers and HTML code remain untouched next to a real figure',async()=>{
  const sample='<img src="https://img.test/example.png">'
  const md='<div>示例 \x60'+sample+'\x60</div>\n\n说明 <code>'+sample+'</code> 完成\n\n'+
    '<figure><img src="https://img.test/actual.png"><figcaption>实际结果</figcaption></figure>'
  const reads=[]
  const {source,body}=await paste('',md,[],async url=>{
    reads.push(url)
    return new File(['image'],'ok.png',{type:'image/png'})
  })
  assert.deepEqual(reads,['https://img.test/actual.png'])
  assert.equal(body.querySelectorAll('img').length,1)
  assert.equal(source.split(sample).length,3)
  assert.ok(body.textContent.includes('实际结果'))
})
test('an inline link around a picture with only sources survives the first failed candidate',async()=>{
  const reads=[]
  const md='甲<a href="/chapter"><picture><source srcset="a.png 1x, b.png 2x"></picture></a>乙'
  const {body,source,calls}=await paste('',md,[],async url=>{
    reads.push(url)
    if(url.endsWith('b.png'))throw Error('expired')
    return new File(['a'],'a.png',{type:'image/png'})
  },'https://img.test/post')
  assert.deepEqual(reads,['https://img.test/b.png','https://img.test/a.png'])
  assert.equal(body.textContent.trim(),'甲乙')
  assert.equal(body.querySelector('a').href,'https://img.test/chapter')
  assert.equal(body.querySelector('a img').getAttribute('src'),'/_linkgo/files/image/1')
  assert.equal(calls,1)
  assert.doesNotMatch(source,/linkgoasset|<picture|srcset|<a /)
})
test('an image-only original can rescue a placeholder without fetching editorial links or retaining signed URLs',async()=>{
  const html='<figure><a href="../original.jpg?token=abc"><img src="loading.gif"></a>'+
    '<figcaption><a href="/chapter">第 1 章</a></figcaption></figure>'
  for(const [rich,plain] of [[html,''],['',html]]){
    const reads=[]
    const {body,source,missing}=await paste(rich,plain,[],async url=>{
      reads.push(url)
      return new File(['photo'],'a.jpg',{type:'image/jpeg'})
    },'https://img.test/path/doc')
    assert.equal(missing,0)
    assert.deepEqual(reads,['https://img.test/original.jpg?token=abc'])
    assert.doesNotMatch(source,/token=|loading\.gif/)
    assert.equal(body.querySelector('img').getAttribute('src'),'/_linkgo/files/image/1')
    assert.deepEqual(Array.from(body.querySelectorAll('a'),a=>a.href),['https://img.test/chapter'])
  }
})
test('large responsive sets still try the fallback file when all high resolution alternatives fail',async()=>{
  const sources=Array.from({length:8},(_,i)=>'variant'+i+'.webp '+(i+1)+'x').join(', ')
  const html='<picture><source srcset="'+sources+'"><img src="fallback.jpg"></picture>'
  const reads=[]
  const {missing,linked}=await paste('',html,[],async url=>{
    reads.push(url)
    if(url.endsWith('webp'))throw Error('format not available')
    return new File(['image'],'file.jpg',{type:'image/jpeg'})
  },'https://img.test/page')
  assert.equal(missing+linked,0)
  assert.equal(reads.length,4)
  assert.equal(reads[0],'https://img.test/variant7.webp')
  assert.equal(reads.at(-1),'https://img.test/fallback.jpg')
})
test('a failed image keeps a usable label and blocks delivery until repaired in its original position',async()=>{
  const html='<figure><img src="https://img.test/a.png?token=dead" alt="图 [1] gap_jac">'+
    '<figcaption>采样说明</figcaption></figure>'
  for(const [rich,plain] of [[html,''],['',html],['','![图 \\[1\\] gap_jac](https://img.test/a.png?token=dead)\n\n采样说明']]){
    const {missing,source,body}=await paste(rich,plain,[],async()=>{throw Error('expired')})
    assert.equal(missing,1)
    assert.doesNotMatch(source,/token=|img\.test|linkgoasset/)
    assert.equal(inspectBody(body.innerHTML).missingClipboard,1)
    const [gap]=articleResources(source)
    assert.equal(gap.label,'图 [1] gap_jac')
    const fixed=source.slice(0,gap.from)+replaceResource(gap,'/_linkgo/files/image/123')+source.slice(gap.to)
    const rendered=renderMarkdownElement(fixed,new Map())
    assert.equal(rendered.querySelector('img').alt,gap.label)
    assert.equal(rendered.textContent.trim(),'采样说明')
    assert.equal(inspectBody(rendered.innerHTML).missingClipboard,0)
  }
  const hidden=await paste('<img alt="file:///private/a.png" src="cid:gone">')
  assert.equal(hidden.source,'〔图片未导入〕')
  assert.equal(inspectBody('<code>〔图片未导入：示例〕</code>').missingClipboard,0)
})
test('local and unavailable Markdown tags never leak placeholders or desktop paths',async()=>{
  const local='<img src="/_linkgo/files/image/123" alt="本地">'
  const {source,calls}=await paste('<span>&lt;img&gt;</span>',local)
  assert.equal(source,'![本地](/_linkgo/files/image/123)')
  assert.equal(calls,0)
  const failed=await paste('','甲<img src="file:///private/hidden.png">乙\n\n'+local)
  assert.equal(failed.source,'甲〔图片未导入〕乙\n\n![本地](/_linkgo/files/image/123)')
  assert.equal(failed.missing,1)
})
test('partial file sets reserve matching remote originals before pairing repeated desktop slots',async()=>{
  const html='<p>前<img src="https://img.test/%E5%9B%BE.png?token=abc">中<img src="cid:opaque@editor">'+
    '后<img src="https://img.test/%E5%9B%BE.png?token=abc"><img src="data:image/png;base64,QQ==">'+
    '<img src="cid:opaque@editor">末</p>'
  const file=(name,bytes)=>new File([bytes],name,{type:'image/png'})
  const transfer=platformPaste(clipboardSelection(html),'',[file('image.png','2'),file('图.png','1')])
  const writes=[]
  const {source,missing}=await transfer(new AbortController().signal,()=>{},async f=>{
    const id=await f.text()
    writes.push(id)
    return '/_linkgo/files/image/'+id
  },async()=>assert.fail('named image already on clipboard'))
  assert.equal(missing,0)
  assert.deepEqual(writes.sort(),['1','2','A'])
  assert.deepEqual(articleResources(source).map(p=>p.url.split('/').at(-1)),['1','2','1','A','2'])
  assert.doesNotMatch(source,/token|cid:|data:image/)
  const partial=await paste('<img src="cid:absent"><img src="https://img.test/a.png?token=test">','',[file('a.png','1')],async()=>{throw Error('expired')})
  assert.equal(partial.missing,1)
  assert.match(partial.source,/^〔图片未导入〕.*!\[/s)
})
test('local names take precedence over unrelated lazy thumbnail names and can still fall back to the CDN',async()=>{
  const html='<p>甲<img src="file:///D:/A.png" data-src="https://cdn.test/preview1.jpg">'+
    '乙<img src="cid:B.png@editor" data-src="https://cdn.test/preview2.jpg"></p>'
  const files=['B.png','A.png'].map(name=>new File([name],name,{type:'image/png'}))
  for(const supplied of [files,files.slice(0,1),[]]){
    const calls=[]
    const work=platformPaste(clipboardSelection(html),'',supplied)
    const result=await work(new AbortController().signal,()=>{},
      async f=>'/_linkgo/files/image/'+(f.name==='A.png'?'1':'2'),
      async url=>{calls.push(url);return files[url.includes('preview1')?1:0]})
    assert.equal(result.missing+result.linked,0)
    assert.deepEqual(articleResources(result.source).map(r=>r.url.split('/').at(-1)),['1','2'])
    assert.doesNotMatch(result.source,/file:|cid:|preview/)
    assert.deepEqual(calls.sort(),['https://cdn.test/preview1.jpg','https://cdn.test/preview2.jpg'].slice(0,2-supplied.length))
  }
})

test('embedded originals survive mirrored files and other files match by normalized name before position',async()=>{
  const file=(name,id)=>new File([id],name,{type:'image/png'})
  const html='<p>开头<img src="data:image/png;base64,QQ==">后'+
    '<img src="file:///D:/Caf%C3%A9.PNG"><img src="cid:chart.png@editor">'+
    '<img src="cid:CHART.png@editor">末</p>'
  const files=[file('CHART.png','3'),file('chart.png','2'),file('Cafe\u0301.png','1')]
  for(const input of [files,[file('image.png','4'),...files]]){
    const work=platformPaste(clipboardSelection(html),'',input)
    const result=await work(new AbortController().signal,()=>{},async f=>'/_linkgo/files/image/'+await f.text())
    assert.equal(result.missing,0)
    assert.deepEqual(articleResources(result.source).map(r=>r.url.split('/').at(-1)),['A','1','2','3'])
  }
})
test('repeated same-name files are mapped once per original across both rich and Markdown pastes',async()=>{
  const originals=['file:///a/image.png','file:///b/image.png','file:///a/image.png','file:///c/end.png','file:///b/image.png']
  const file=(name,id)=>new File([id],name,{type:'image/png'})
  const files=[file('end.png','3'),file('image.png','1'),file('image.png','2')]
  for(const rich of [true,false]){
    const html=rich?originals.map(url=>'<figure><img alt="样本" src="'+url+'"><figcaption>同名图</figcaption></figure>').join(''):''
    const md=rich?'':originals.map(url=>'![样本]('+url+')\n\n同名图').join('\n\n')
    const work=platformPaste(clipboardSelection(html),md,files)
    const writes=[]
    const result=await work(new AbortController().signal,()=>{},async file=>{
      const id=await file.text()
      writes.push(id)
      return '/_linkgo/files/image/'+id
    },async()=>assert.fail('all originals are available'))
    assert.equal(result.missing+result.linked,0)
    assert.deepEqual(writes.sort(),['1','2','3'])
    assert.deepEqual(articleResources(result.source).map(r=>r.url.split('/').at(-1)),['1','2','1','3','2'])
    assert.equal(result.source.match(/同名图/g).length,5)
    assert.doesNotMatch(result.source,/file:|cid:/)
  }
})
test('image labels preserve literal nested links, references, entities and punctuation through editing and delivery',async()=>{
  const labels=['含[代码](a)的图','![嵌套](#abc)','[原图][目标]','~~草稿~~','注释[^数据]','A &copy; &#91; <b> $x$','a|b \\ *x*']
  const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;')
  const html=labels.map(label=>'<p>开头<img alt="'+escape(label)+'" src="https://img.test/chart.png">结尾</p>').join('')
  const {body,source,calls}=await paste(html)
  assert.equal(calls,1)
  assert.deepEqual([...body.querySelectorAll('img')].map(img=>img.alt),labels)
  const items=articleResources(source)
  assert.deepEqual(items.map(item=>item.label),labels)
  const name='核对[数据](表) &copy; ~~甲~~'
  const renamed=renameResource(items[0],name)
  assert.equal(articleResources(renamed)[0].label,name)
  assert.equal(renderMarkdownElement(renamed,new Map()).querySelector('img').alt,name)
  const draft=openMarkdown({markdown:source,body:body.innerHTML})
  const view=renderMarkdownElement(draft.source,draft.images)
  for(const image of view.querySelectorAll('img'))image.src='https://cdn.test/result.png'
  const sent=renderMarkdownElement(distributionMarkdown(source,view.innerHTML),new Map())
  assert.deepEqual([...sent.querySelectorAll('img')].map(img=>img.alt),labels)
  assert.equal(sent.querySelectorAll('img[src="https://cdn.test/result.png"]').length,labels.length)
})
test('standalone code copied without a pre keeps line boundaries, blank lines, indentation and internal fences',async()=>{
  const lines=Array.from({length:420},(_,i)=>i===217?'  \x60\x60\x60':i%8?'\tvalue_'+i+' = '+i:'')
  lines.push('return result')
  const code='<code class="language-python">'+lines.map(line=>'<span class="line">'+(line||'<br>')+'</span>').join('')+'</code>'
  for(const html of ['<p>相同段落</p>\n<!--复制-->\n'+code+'<p>相同段落</p>','<p>相同段落</p><p>'+code+'</p><p>相同段落</p>']){
    const {source,body}=await paste(html)
    const draft=openMarkdown({body:body.innerHTML,markdown:source})
    const view=renderMarkdownElement(draft.source,draft.images)
    assert.equal(view.querySelector('pre code.language-python').textContent,lines.join('\n'))
    assert.deepEqual([...view.querySelectorAll('p')].map(p=>p.textContent),['相同段落','相同段落'])
    assert.equal(view.querySelectorAll('pre').length,1)
  }
})
test('styled code, linked commands, shortcut groups and adjacent tokens render without literal markdown delimiters',async()=>{
  const html='<p>运行 <span style="font-family:monospace;font-weight:700">npm test</span> 后'+
    '<span style="font-family:Consolas">foo</span><span style="font-family:Menlo">()</span></p>'+
    '<p>先按 <kbd><kbd>Ctrl</kbd> + <kbd>K</kbd></kbd> 读取 <samp>x_y</samp> 与 <var>n</var></p>'+
    '<p>访问 <span style="font-family:ui-monospace"><a href="https://example.org/docs">docs</a></span></p>'+
    '<p><span style="font-family:monospace;white-space:pre-wrap">first\nsecond</span> 结尾</p>'
  const {body}=await paste(html)
  assert.equal(body.querySelector('strong code').textContent,'npm test')
  assert.equal(body.querySelector('a code').textContent,'docs')
  assert.equal(body.querySelector('em').textContent,'n')
  assert.deepEqual([...body.querySelectorAll('code')].map(el=>el.textContent),['npm test','foo()','Ctrl','K','x_y','docs','first','second'])
  assert.equal(body.querySelector('br + code').textContent,'second')
})
test('inline code only containing whitespace and explicit breaks retain their position within prose',async()=>{
  const {body}=await paste('<p>制表<code>\t</code>，空格<code>  </code>，示例<code>甲<br>  乙</code>。结束</p><pre><code>  </code></pre>')
  assert.deepEqual([...body.querySelectorAll('p code')].map(code=>code.textContent),['\t','  ','甲','  乙'])
  assert.equal(body.querySelector('p br').nextElementSibling.textContent,'  乙')
  assert.equal(body.querySelector('pre code').textContent,'  ')
  assert.ok(body.querySelector('p').textContent.endsWith('。结束'))
})
test('ambiguous clipboard filenames cannot overwrite another remote or missing desktop image',async()=>{
  const html='<img src="https://img.test/one/plot.png"><img src="cid:unknown"><img src="https://img.test/two/plot.png">'
  const reads=[]
  const {calls,source,missing}=await paste(html,'',[new File(['wrong'],'plot.png',{type:'image/png'})],async url=>{
    reads.push(url)
    return new File([url],'remote.png',{type:'image/png'})
  })
  assert.equal(calls,2)
  assert.equal(missing,1)
  assert.deepEqual(reads.sort(),['https://img.test/one/plot.png','https://img.test/two/plot.png'])
  assert.deepEqual(articleResources(source).map(p=>!!p.missing),[false,true,false])
})
test('desktop Markdown matches reversed file and reference names after preview URL sanitization',async()=>{
  const md='前[![甲](<file:///private/a one.png>)](file:///private/a.png)中![乙][file]后\n\n[file]: file:///private/b.png'
  const files=['b.png','a one.png'].map((name,i)=>new File([String(2-i)],name,{type:'image/png'}))
  const work=platformPaste(clipboardTemplate(''),md,files)
  const {source,missing}=await work(new AbortController().signal,()=>{},async f=>'/_linkgo/files/image/'+await f.text())
  assert.equal(missing,0)
  assert.equal(source.trim(),'前![甲](/_linkgo/files/image/1)中![乙](/_linkgo/files/image/2)后')
})
test('Markdown retains editorial links and removes only expiring wrappers of their own images',async()=>{
  const url='https://img.test/a.png?token=secret&size=2'
  const md='[![A]('+url+')]('+url+') [<img src="'+url+'">]('+url+') [![B](https://img.test/b)](https://img.test/b) [阅读![C](https://img.test/c)](https://article.test/read)'
  const {source,body}=await paste('',md)
  assert.doesNotMatch(source,/secret|linkgoasset/)
  assert.equal(body.querySelectorAll('img').length,4)
  assert.deepEqual(Array.from(body.querySelectorAll('a'),a=>a.href),['https://img.test/b','https://article.test/read'])
})
test('relative signed self-links disappear after import but article links survive',async()=>{
  const html='<a href="./a?token=secret#photo"><img src="/img/a?token=secret"></a>'+
    '<a href="//img.test/b?token=abc"><img src="https://img.test/b?token=abc"></a>'+
    '<a href="../article"><img src="./c"></a>'
  const {source,body}=await paste(html,'',[],undefined,'https://img.test/img/index')
  assert.doesNotMatch(source,/token=|secret/)
  assert.deepEqual(Array.from(body.querySelectorAll('a'),a=>a.href),['https://img.test/article'])
  assert.equal(body.querySelectorAll('img').length,3)
})
test('a local copy removes image-only signed definitions but keeps definitions shared with a text link',async()=>{
  const source=['![甲][Ref]，![乙][ref] 和 ![丙][公共] [查看原文][公共]','','[ref]: https://img.test/a?token=secret',
    '[公共]: https://img.test/b','','~~~','[ref]: 代码中的原字面值','~~~'].join('\n')
  const result=await paste('',source)
  assert.equal(result.calls,2)
  assert.doesNotMatch(result.source,/secret|img\.test\/a/)
  assert.match(result.source,/\[ref\]: 代码中的原字面值/)
  assert.equal(result.body.querySelector('a').href,'https://img.test/b')
  const failed=await paste('',source,[],async()=>{throw Error('expired')})
  assert.equal(failed.missing,2)
  assert.doesNotMatch(failed.source,/secret/)
  assert.equal(failed.body.querySelectorAll('img').length,1)
})

test('rich and plain mixed Markdown preserve embedded, linked and repeated pictures without touching code',async()=>{
  const table='<table><tr><td>甲</td><td><img alt="3 &gt; 2" src="https://img.test/a?q=1&amp;n=2"></td></tr></table>'
  const details='<details><summary>折叠</summary><img src="https://img.test/b"></details>'
  const md=['![前](https://img.test/b)',table,details,'~~~html\n'+table+'\n~~~','![末](https://img.test/c)'].join('\n\n')
  const {source,body,calls}=await paste('',md)
  assert.equal(calls,3)
  const pictures=articleResources(source)
  assert.deepEqual(pictures.map(p=>p.line),[1,3,5,11])
  assert.equal(pictures[1].label,'3 > 2')
  assert.equal(pictures[0].url,pictures[2].url)
  assert.equal(body.querySelector('pre').textContent,table)
  assert.deepEqual(Array.from(body.querySelectorAll('img'),img=>img.getAttribute('src')),pictures.map(x=>x.url))
  for(const [i,img] of [...body.querySelectorAll('img')].entries())img.src='marker'+i
  const shipped=distributionMarkdown(source,body.innerHTML)
  assert.doesNotMatch(shipped,/\/_linkgo\/files/)
  assert.ok(shipped.includes('~~~html\n'+table+'\n~~~'))
  assert.deepEqual(articleResources(shipped).map(p=>p.url),['marker0','marker1','marker2','marker3'])
  const html=await paste(table+details)
  assert.equal(html.calls,2)
  assert.equal(articleResources(html.source).length,2)
})

test('file manager changes one embedded picture or gap without interpreting labels as markup',async()=>{
  const src='<table><tr><td><img src="https://img.test/1?x=a&amp;y=b"></td><td>乙〔图片未导入〕丙</td></tr></table>'
  const [picture,gap]=articleResources(src)
  assert.equal(picture.url,'https://img.test/1?x=a&y=b')
  const name='abc"><img src="https://img.test/other'
  const local='/_linkgo/files/image/42'
  const next=src.slice(0,picture.from)+renameResource(picture,name)+src.slice(picture.to,gap.from)+replaceResource(gap,local)+src.slice(gap.to)
  const body=renderMarkdownElement(next,new Map())
  assert.equal(body.querySelectorAll('img').length,2)
  assert.equal(body.querySelector('img').alt,name)
  assert.equal(body.querySelector('td+td img').getAttribute('src'),local)
  assert.equal(body.textContent,'乙丙')
})

test('emphasis stays on the intended Chinese words and strike survives the clipboard',async()=>{
  const {body}=await paste('<p>测试 <strong>文字：</strong>这段<b>写法</b> 和 <s>旧值</s>。</p>')
  assert.deepEqual(Array.from(body.querySelectorAll('strong'),el=>el.textContent),['文字：','写法'])
  assert.equal(body.querySelector('del').textContent,'旧值')
})

test('TeX inside emphasis keeps the next word plain and image descriptions never contain rendered markup',async()=>{
  const {body}=await paste('<p>这一行有<strong>粗<span data-tex="x_i"></span></strong>和<strong>末端</strong></p>'+
    '<img alt="代数 $x_i$" src="https://img.test/1">')
  assert.deepEqual(Array.from(body.querySelectorAll('strong'),el=>el.textContent),['粗$x_i$','末端'])
  assert.equal(body.querySelector('img').alt,'代数 $x_i$')
  const ref=await paste('','![代数 $x_i$][a]\n\n[a]: https://img.test/1')
  assert.equal(ref.body.querySelector('img').alt,'代数 $x_i$')
  assert.doesNotMatch(ref.source,/article-formula/)
})

test('math inside raw tables, headings and disclosures does not rewrite neighbouring Markdown',async()=>{
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const table='<table><tr><td rowspan="2">$x_i$</td><td><img src="https://img.test/a.png" alt="原图"></td></tr>'+
    '<tr><td>$\\frac{a}{b}$</td></tr></table>'
  const prefix=['[说明][guide]','[guide]: https://example.org/doc "链接标题"',
    '* [x] 已完成\n* [ ] 待复查','| 列一 | 列二 |\n| :--- | ---: |\n| abc | 5 |',
    '~~~html\n'+table+'\n~~~','    if x:\n\n        print("$x_i$")'].join('\n\n')
  const details='<details><summary>展开 $y_i$</summary><pre><code>a&#10;&#10;  b</code></pre>'+table+'</details>'
  const source=[prefix,table,'<h4>步骤 $z_i$</h4>',details,table,'结尾 $k_i$'].join('\n\n')
  const original=renderMarkdownElement(source,new Map())
  const html=clipboardTemplate(formulaBody(original.innerHTML,'oschina'))
  const ids=[]
  for(const img of html.content.querySelectorAll('img')){
    const id=(img.alt==='原图'?'chart':'formula')+ids.length
    img.setAttribute('src',id)
    ids.push(id)
  }
  assert.deepEqual(ids,['chart0','formula1','chart2','formula3','chart4','formula5'])
  const outgoing=renderedMathMarkdown(source,html.innerHTML)
  assert.equal(outgoing.slice(0,prefix.length),prefix)
  assert.ok(outgoing.endsWith('结尾 kᵢ'))
  const doc=renderMarkdownElement(outgoing,new Map())
  assert.deepEqual([...doc.querySelectorAll('img')].map(img=>img.getAttribute('src')),ids)
  assert.deepEqual([...doc.querySelectorAll('td[rowspan]')].map(el=>el.textContent),['xᵢ','xᵢ','xᵢ'])
  assert.equal(doc.querySelector('h4').textContent,'步骤 zᵢ')
  assert.equal(doc.querySelector('summary').textContent,'展开 yᵢ')
  assert.deepEqual([...doc.querySelectorAll('pre')].map(el=>el.textContent),[...original.querySelectorAll('pre')].map(el=>el.textContent))
})

test('escaped currency stays literal in prose and inside TeX while neighbouring formulas still render',async()=>{
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const source='单价 \\$unit\\$，$\\text{cost \\$5}$ 和 $x_i$。\n\n~~~js\nconst cost = "$5"\n~~~'
  const html=renderMarkdownElement(source,new Map()).innerHTML
  const preview=clipboardTemplate(formulaBody(html)).content
  assert.equal(preview.querySelector('p').textContent,'单价 $unit$， 和 。')
  assert.deepEqual([...preview.querySelectorAll('img')].map(el=>el.alt),['\\text{cost \\$5}','x_i'])
  assert.equal(preview.querySelector('code').textContent,'const cost = "$5"')
  const pasted=pastedMarkdown(html,undefined,undefined,true)
  assert.equal(pasted.split('\n')[0],source.split('\n')[0])
  const outgoing=renderedMathMarkdown(source,formulaBody(html,'oschina'))
  assert.ok(outgoing.endsWith('~~~js\nconst cost = "$5"\n~~~'))
  assert.equal(renderMarkdownElement(outgoing,new Map()).querySelector('p').textContent,'单价 $unit$，cost $5 和 xᵢ。')
})

test('numbers beside formulas and inequalities inside retained HTML survive preview and math delivery',async()=>{
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const {body,source}=await paste('<p>设<span data-tex="x_i"></span>2和<span data-tex="y_i"></span>0</p>'+
    '<table><tr><td>范围<span data-tex="a&lt;b"></span>0</td><td><span data-tex="\\frac{a}{b}"></span>结束</td></tr></table>')
  assert.deepEqual(Array.from(body.querySelectorAll('.article-formula'),el=>el.textContent),['\\(x_i\\)','\\(y_i\\)'])
  assert.equal(body.querySelector('td').textContent,'范围\\(a<b\\)0')
  const html=clipboardTemplate(formulaBody(body.innerHTML,'oschina'))
  const image=html.content.querySelector('td img')
  assert.ok(image)
  image.src='marker'
  const shipped=renderMarkdownElement(renderedMathMarkdown(source,html.innerHTML),new Map())
  assert.equal(shipped.querySelector('td img').getAttribute('src'),'marker')
  assert.equal(shipped.textContent.replace(/\s/g,''),'设xᵢ2和yᵢ0范围a<b0结束')
})
test('unavailable sources stay visible and signed links and desktop paths do not leak',async()=>{
  const {source,linked,missing}=await paste('<p>甲<img src="https://img.test/a">乙<img src="https://img.test/private?token=aaa">丙<img src="file:///User/private">丁</p>','',[],async()=>{throw Error('expired')})
  assert.equal(linked,1)
  assert.equal(missing,2)
  assert.match(source,/甲.*https:\/\/img.test\/a.*乙〔图片未导入〕丙〔图片未导入〕丁/)
  assert.doesNotMatch(source,/private|token/)
})
test('public image reader stays restricted to the exact HTTPS CDN hosts',()=>{
  for(const address of ['https://pbs.twimg.com/a','https://picx.zhimg.com/b','https://p3-juejin.byteimg.com/x'])assert.ok(isClipboardCdn(new URL(address)))
  for(const address of ['http://pbs.twimg.com/a','https://pbs.twimg.com.bad.test/a','https://picx.zhimg.com:9000/a','https://a@pbs.twimg.com/','https://127.0.0.1/'])assert.ok(!isClipboardCdn(new URL(address)))
})

test('Obsidian wiki images bind files without touching code, and missing images keep their position',async()=>{
  const md='前文 ![[截图 1.png|320]] 后文。\n\n\x60![[example.png]]\x60\n\n![[缺图.jpg]]'
  const {source,body,missing}=await paste('',md,[new File(['abc'],'截图 1.png',{type:'image/png'})])
  assert.equal(missing,1)
  assert.equal(body.querySelectorAll('img').length,1)
  assert.equal(body.querySelector('code').textContent,'![[example.png]]')
  assert.match(source,/前文 !\[\]\(\/_linkgo\/files\/image\/1\) 后文。/)
  assert.ok(source.endsWith('〔图片未导入〕'))
})

test('document cards, nested checklists, quotes and repeated line breaks keep meaningful content',async()=>{
  const card=encodeURIComponent(JSON.stringify({src:'https://cdn.nlark.com/sample.png'}))
  const {body}=await paste('<div data-type="quote">引用<br>第二行</div><div data-card-key="image" data-card-value="'+card+'"></div>'+
    '<ul><li><input type="checkbox" checked>甲<ul><li><input type="checkbox">乙</li></ul></li></ul>'+
    '<p>第一行<br>第二行</p><div data-type="code-block" data-language="js"><div>one()</div><div><br></div><div>two()</div></div>')
  assert.equal(body.querySelectorAll('blockquote br').length,1)
  assert.equal(body.querySelector('img').getAttribute('src'),'/_linkgo/files/image/1')
  assert.equal(body.querySelectorAll('.md-check').length,2)
  assert.equal(body.querySelector('pre').textContent,'one()\n\ntwo()')
})

test('prewrapped posts and desktop clipboard object markers retain their line and file positions',async()=>{
  const files=[new File(['one'],'one.png',{type:'image/png'}),new File(['two'],'two.png',{type:'image/png'})]
  const {body,calls}=await paste('<div data-testid="tweetText"><span>第一行\n第二行</span></div>'+
    '<p style="white-space: pre-wrap">甲\ufffc乙\n丙\ufffc丁</p>','',files)
  assert.equal(calls,2)
  assert.equal(body.querySelectorAll('br').length,2)
  for(const img of body.querySelectorAll('img'))img.replaceWith(img.alt)
  assert.equal(body.textContent.replace(/\s/g,''),'第一行第二行甲one.png乙丙two.png丁')
})

test('desktop object markers keep surrounding plain text, code and mixed HTML pictures',async()=>{
  const files=['a.png','b.png'].map(name=>new File([name],name,{type:'image/png'}))
  for(const [html,plain] of [['','前\ufffc中\ufffc后'],['<p>前<img src="file:///a.png">中\ufffc后</p>','']]){
    const {body,missing}=await paste(html,plain,files)
    assert.equal(missing,0)
    assert.equal(body.querySelectorAll('img').length,2)
    for(const img of body.querySelectorAll('img'))img.replaceWith('图')
    assert.equal(body.textContent.trim(),'前图中图后')
  }
  const code=await paste('','示例 \x60\ufffc\x60\n\n~~~txt\n\ufffc\n~~~\n\n配图\ufffc结束',files.slice(0,1))
  assert.equal(code.body.querySelectorAll('img').length,1)
  assert.deepEqual([...code.body.querySelectorAll('code')].map(node=>node.textContent),['\ufffc','\ufffc'])
  const mismatch=await paste('','前\ufffc后',files)
  assert.equal(mismatch.source,'前〔图片未导入〕后')
})

test('clipboard image work is cancelled even when a reader resolves late',async()=>{
  const controller=new AbortController()
  const work=platformPaste(clipboardTemplate('<img src="https://img.test/a">'),'',[])
  await assert.rejects(work(controller.signal,()=>{},()=>assert.fail('no write after cancellation'),async()=>{
    controller.abort()
    return new File(['x'],'a.png',{type:'image/png'})
  }),{name:'AbortError'})
})

test('partial desktop table selections keep boundaries, empty cells and distinct tables',async()=>{
  const row='<td>开头</td><td></td><td><a href="./a">资料</a></td>'
  const doc='<html><head><base href="https://example.org/docs/"></head><body>前文<!--StartFragment-->'+
    '<tr>'+row+'</tr><tr><td colspan="3">末行</td></tr><!--EndFragment-->后文</body></html>'
  const {body}=await paste(doc)
  const table=body.querySelector('table')
  assert.deepEqual(Array.from(table.rows,row=>Array.from(row.cells,cell=>cell.textContent)),[['开头','','资料'],['末行']])
  assert.equal(table.rows[1].cells[0].colSpan,3)
  assert.equal(table.querySelector('a').href,'https://example.org/docs/a')
  assert.equal(body.textContent.trim(),'开头资料末行')
  for(const part of [row,'<tr>'+row+'</tr>','<tbody><tr>'+row+'</tr></tbody>']){
    const {body}=await paste(part)
    assert.equal(body.querySelector('table').rows[0].cells.length,3)
  }
  const split=await paste('<tr><td>A</td></tr><p>中间</p><tr><td>B</td></tr>')
  assert.deepEqual(Array.from(split.body.children,e=>[e.tagName,e.textContent]),[['TABLE','A'],['P','中间'],['TABLE','B']])
})
test('clipped accessible rows and bare cell runs stay separate across neighbouring prose',async()=>{
  const html='<p>开头</p><div role="row"><span role="columnheader" aria-colspan="2"># 进度</span></div>'+
    '<div role="row"><span role="gridcell">甲</span><span role="gridcell">乙</span></div>'+
    '<p>中间</p><span data-type="tableHeader">项目</span><span data-type="tableCell"></span>'+
    '<span data-type="tableCell">末格</span><p>结束</p>'
  const {body}=await paste(html,'# 进度\n甲乙')
  assert.deepEqual(Array.from(body.children,el=>el.localName),['p','table','p','table','p'])
  const [first,second]=body.querySelectorAll('table')
  assert.equal(first.querySelector('th').colSpan,2)
  assert.deepEqual(Array.from(first.rows[1].cells,cell=>cell.textContent),['甲','乙'])
  assert.deepEqual(Array.from(second.rows[0].cells,cell=>cell.textContent),['项目','','末格'])
  assert.equal(second.rows[0].cells[0].tagName,'TH')
})
test('CSS table cell lines, formatting, code and images survive reopening and Markdown delivery',async()=>{
  const html='<div style="display:table;white-space:pre-wrap">\n<div style="display:table-row">\n'+
    '<span style="display:table-cell;font-weight:700; text-align:right">一\n二\n\n三</span>'+
    '<div style="display:table-cell">图前<img src="https://img.test/chart.png">图后</div>\n</div>'+
    '<div style="display:table-row"><div style="display:table-cell"><pre><code>if ok:\n\n  run()</code></pre></div>'+
    '<div style="display:table-cell"><span style="white-space:normal">a\nb</span></div></div></div>'
  const {body,source,calls}=await paste(html)
  assert.equal(calls,1)
  const draft=openMarkdown({body:body.innerHTML,markdown:source})
  const reopened=renderMarkdownElement(draft.source,draft.images)
  assert.equal(reopened.innerHTML,body.innerHTML)
  reopened.querySelector('img').src='https://cdn.test/table.png'
  const sent=renderMarkdownElement(distributionMarkdown(source,reopened.innerHTML),new Map())
  const cells=sent.querySelectorAll('td')
  assert.equal(cells.length,4)
  assert.equal(cells[0].getAttribute('align'),'right')
  assert.equal(cells[0].querySelector('strong').innerHTML,'一<br>二<br><br>三')
  assert.equal(cells[1].firstChild.nodeValue,'图前')
  assert.equal(cells[1].querySelector('img').src,'https://cdn.test/table.png')
  assert.equal(cells[1].lastChild.nodeValue,'图后')
  assert.equal(cells[2].querySelector('code').textContent,'if ok:\n\n  run()')
  assert.equal(cells[3].textContent,'a b')
  assert.equal(sent.querySelector('[style]'),null)
})
test('clipped grid column indices account for both rowspan and colspan without inventing leading columns',async()=>{
  const html='<div role="grid"><div role="row"><span role="cell" aria-colindex="8" aria-rowspan="2" aria-colspan="2">组</span>'+
    '<span role="cell" aria-colindex="10">A</span><span role="cell" aria-colindex="11">B</span></div>'+
    '<div role="row"><span role="cell" aria-colindex="11">C</span></div>'+
    '<div role="row"><span role="cell" aria-colindex="8">D</span><span role="cell" aria-colindex="10">E</span></div></div>'
  const {body}=await paste(html)
  const rows=body.querySelector('table').rows
  assert.deepEqual(Array.from(rows,row=>Array.from(row.cells,c=>c.textContent)),[['组','A','B'],['','C'],['D','','E']])
  assert.equal(rows[0].cells[0].rowSpan,2)
  assert.equal(rows[0].cells[0].colSpan,2)
  const huge=await paste(html.replace('aria-colindex="10">E','aria-colindex="90000000">E'))
  assert.equal(huge.body.querySelectorAll('td').length,6)
  assert.equal(huge.body.textContent.replace(/\s/g,''),'组ABCDE')
})
test('CSS table caption, header and footer use the visual order, including images',async()=>{
  const row=text=>'<div style="display:table-row"><div style="display:table-cell">'+text+'</div></div>'
  const html='<div style="display:table"><div style="display:table-footer-group">'+row('小计')+'</div>'+
    row('第一组')+'<div style="display:table-caption">图表<img src="https://img.test/1.png"></div>'+
    '<div style="display:table-header-group">'+row('组别')+'</div></div>'
  const {body,calls}=await paste(html)
  assert.equal(calls,1)
  const table=body.querySelector('table')
  assert.equal(table.previousElementSibling.querySelector('img').getAttribute('src'),'/_linkgo/files/image/1')
  assert.deepEqual(Array.from(table.rows,row=>row.textContent),['组别','第一组','小计'])
  assert.equal(body.textContent.replace(/\s/g,''),'图表组别第一组小计')
})
test('table semantics inside code and ordinary CSS grid layouts do not create tables',async()=>{
  const {body}=await paste('<pre><code><span style="display:table-cell">sample</span></code></pre>'+
    '<div style="display:grid"><div>第一项</div><div>第二项</div></div>')
  assert.equal(body.querySelector('table'),null)
  assert.equal(body.textContent.replace(/\s/g,''),'sample第一项第二项')
})
test('block styled grid cells take precedence over the clipboard plain text heading',async()=>{
  const html='<div data-block-type="table"><div data-block-type="table_row">'+
    '<span data-block-type="table_cell" style="display:block"># 标号</span>'+
    '<span data-block-type="table_cell" style="display:block">说明</span></div></div>'
  const {body}=await paste(html,'# 标号\t说明')
  assert.deepEqual(Array.from(body.querySelectorAll('td'),e=>e.textContent),['# 标号','说明'])
  assert.equal(body.querySelector('h1'),null)
})
test('accessible grids preserve merged cells, nested content, alignment and row group boundaries',async()=>{
  const html='<h2>测量</h2><div role="grid">'+
    '<div role="rowgroup"><div role="row"><span role="columnheader" aria-colspan="2">范围</span><span role="columnheader">记录</span></div></div>'+
    '<div role="rowgroup"><div role="row"><span role="rowheader" aria-rowspan="0">甲</span><span role="gridcell" style="text-align:right">42</span>'+
    '<div role="gridcell"><a href="/file">报告</a><br><img src="https://img.test/a.png" alt="测量结果"></div></div>'+
    '<div role="row"><span role="gridcell"></span><div role="gridcell"><div role="table"><div role="row"><span role="cell">明细</span></div></div></div></div></div>'+
    '<div role="rowgroup"><div role="row"><div role="gridcell" aria-colspan="3">合计</div></div></div></div><p>末段</p>'
  const {body,source,calls}=await paste(html,'',[],undefined,'https://example.org/article')
  const [outer,inner]=body.querySelectorAll('table')
  assert.equal(outer.rows.length,4)
  assert.equal(outer.rows[0].cells[0].tagName,'TH')
  assert.equal(outer.rows[0].cells[0].colSpan,2)
  assert.equal(outer.rows[1].cells[0].rowSpan,2)
  assert.equal(outer.rows[1].cells[1].getAttribute('align'),'right')
  assert.equal(outer.rows[1].cells[2].querySelector('a').href,'https://example.org/file')
  assert.ok(outer.rows[1].cells[2].querySelector('br + img'))
  assert.equal(outer.rows[2].cells[0].textContent,'')
  assert.equal(outer.rows[3].cells[0].colSpan,3)
  assert.equal(inner.textContent,'明细')
  assert.equal(body.textContent.replace(/\s/g,''),'测量范围记录甲42报告明细合计末段')
  assert.equal(calls,1)
  assert.equal(articleResources(source).length,1)
  const sent=renderMarkdownElement(distributionMarkdown(source,body.innerHTML),new Map())
  assert.ok(sent.querySelector('table').isEqualNode(outer))
})
test('table conversion never discards content outside a grid cell or mistakes a code sample for a grid',async()=>{
  const html='<div role="grid"><div>保留标签</div><div role="row"><span role="gridcell">甲</span></div></div>'+
    '<pre><code>&lt;div role="table"&gt;</code></pre><p>结束</p>'
  const {body}=await paste(html)
  assert.equal(body.querySelector('table'),null)
  assert.equal(body.textContent.replace(/\s/g,''),'保留标签甲<divrole="table">结束')
})
test('blank lines and indentation in table code survive paste, reopening and image substitution',async()=>{
  const code='if ready:\n\n    first()\n    second()'
  const html='<table><tbody><tr><td rowspan="0">数据</td><td><pre><code class="language-python">'+code+'</code></pre></td></tr>'+
    '<tr><td><img src="https://img.test/b.jpg">图后</td></tr></tbody>'+
    '<thead><tr><th>组别</th><th>操作</th></tr></thead><tfoot><tr><td colspan="2">合计</td></tr></tfoot></table><h3>下节</h3>'
  const {body,source}=await paste(html)
  const draft=openMarkdown({body:body.innerHTML,markdown:source})
  const reopened=renderMarkdownElement(draft.source,draft.images)
  assert.equal(reopened.innerHTML,body.innerHTML)
  reopened.querySelector('img').setAttribute('src','https://cdn.test/uploaded.jpg')
  const sent=distributionMarkdown(source,reopened.innerHTML)
  const delivered=renderMarkdownElement(sent,new Map())
  assert.equal(delivered.querySelector('pre code').textContent,code)
  assert.equal(delivered.querySelector('table').rows[1].cells[0].rowSpan,2)
  assert.equal(delivered.querySelector('table').rows[0].cells[0].textContent,'组别')
  assert.equal(delivered.querySelector('table').rows[2].cells[0].querySelector('img').src,'https://cdn.test/uploaded.jpg')
  assert.equal(delivered.querySelector('h3').textContent,'下节')
  assert.doesNotMatch(sent,/img\.test|\/_linkgo\/files/)
})
test('table captions stay before their rows, including inside a cell, with each footer last',async()=>{
  const html='<p>开始</p><table><caption>表一 <strong>结果</strong></caption>'+
    '<tfoot><tr><td colspan="2">总计</td></tr></tfoot><tbody><tr><td rowspan="2">甲</td><td>'+
    '<table><caption>明细<img src="https://img.test/a.png"></caption><tr><td>一</td></tr></table>'+
    '</td></tr><tr><td>二</td></tr></tbody></table><p>结束</p>'
  const {body,source}=await paste(html)
  assert.equal(body.textContent.replace(/\s/g,''),'开始表一结果甲明细一二总计结束')
  const [outer,inner]=body.querySelectorAll('table')
  assert.equal(outer.previousElementSibling.querySelector('strong').textContent,'结果')
  assert.equal(inner.previousElementSibling.querySelector('img').getAttribute('src'),'/_linkgo/files/image/1')
  assert.equal(outer.rows[0].cells[0].rowSpan,2)
  assert.equal(outer.rows[2].cells[0].colSpan,2)
  assert.doesNotMatch(source,/img\.test/)
})

test('Tencent viewer emphasis next to punctuation survives with links, images and merged cells',async()=>{
  const html='<div class="rich-viewer"><h2>测试</h2><p><strong><span>要求：</span></strong><span>正文</span>，<em>说明：</em>示例</p>'+
    '<div class="image-container"><div class="image"><img src="https://developer.qcloudimg.com/http-save/a.png"></div></div>'+
    '<p>● <strong>重点</strong><strong>链接，</strong>请看<a href="https://example.org/">原文</a></p>'+
    '<table><tbody><tr><td rowspan="2"><p><strong>选项</strong></p></td><td>A</td></tr><tr><td>B</td></tr></tbody></table></div>'
  const {body,source}=await paste(html)
  assert.equal(body.textContent.replace(/\s/g,''),'测试要求：正文，说明：示例●重点链接，请看原文选项AB')
  assert.equal(body.querySelector('td').rowSpan,2)
  assert.equal(body.querySelector('img').getAttribute('src'),'/_linkgo/files/image/1')
  assert.equal(body.querySelector('a').getAttribute('href'),'https://example.org/')
  assert.equal(body.querySelector('strong').textContent,'要求：')
  assert.equal(body.querySelector('em').textContent,'说明：')
  assert.doesNotMatch(source,/data-linkgo-emphasis/)
  assert.equal((await paste('<p><b>正常</b></p>')).source,'**正常**')
})

test('CSDN empty headings and a code example do not suppress the entire paste',async()=>{
  const {body}=await paste('<h3></h3><h3>小节</h3><pre><code>  a = 1</code></pre><h4><br></h4><p>最后一段</p>')
  assert.equal(body.querySelectorAll('h3,h4').length,1)
  assert.equal(body.querySelector('h3').textContent,'小节')
  assert.equal(body.querySelector('pre').textContent,'  a = 1')
  assert.equal(body.querySelector('p').textContent,'最后一段')
})

test('WeChat spacer emphasis does not turn into Markdown markers next to Chinese punctuation',async()=>{
  const {body}=await paste('<section><p><strong>温度：</strong>升高</p></section>'+
    '<section><p><strong><span><br></span></strong><br></p><p>末段<img data-src="https://mmbiz.qpic.cn/test"></p></section>')
  assert.equal(body.textContent.replace(/\s/g,''),'温度：升高末段')
  assert.equal(body.querySelector('strong').textContent,'温度：')
  assert.equal(body.querySelectorAll('img').length,1)
})

test('Rednote carousel clones require matching original slides in the same copied fragment',async()=>{
  const slide=(index,filename,clone=false)=>'<div class="swiper-slide'+(clone?' swiper-slide-duplicate':'')+'" data-swiper-slide-index="'+index+'">'+
    '<div class="note-slider-img"><img src="https://sns-web-i10.rednotecdn.com/'+filename+'.jpg"></div></div>'
  const first=slide(0,'a'),last=slide(1,'b')
  const html='<div class="swiper-wrapper">'+slide(1,'b',true)+first+last+slide(0,'a',true)+'</div>'+
    '<div class="note-content"><div id="detail-title">旅行</div><div id="detail-desc"><span class="note-text">图集</span></div></div>'
  const {body,calls}=await paste(html)
  assert.equal(calls,2)
  assert.equal(body.querySelector('h1').textContent,'旅行')
  assert.deepEqual([...body.querySelectorAll('img')].map(img=>img.getAttribute('src')),['/_linkgo/files/image/1','/_linkgo/files/image/2'])
  const partial=await paste('<div class="swiper-wrapper">'+slide(2,'b',true)+first+slide(1,'a')+slide(0,'c',true)+'</div>')
  assert.equal(partial.body.querySelectorAll('img').length,4)
  assert.equal(partial.calls,3)
})

test('Feishu preserves heading levels, nested bullet images and author text through delivery',async()=>{
  const line=(kind,text)=>'<div class="ace-line list-div"><div><ul class="list-'+kind+' r-list"><li>'+text+'</li></ul></div></div>'
  const {body,source}=await paste('<div data-zone-container="*"><div class="ace-line heading-h3"><div data-line-wrapper="true">小节<span data-enter="true">\u200b</span></div></div>'+
    line('bullet1','甲')+line('bullet2','乙')+line('indent1','<span data-zero-space="true">\u200b</span><img src="https://p1-hera.feishucdn.com/a">')+
    line('bullet2','丙')+line('bullet1','丁')+'<div class="ace-line">零\u200b宽</div>'+line('bullet1','结束')+'</div>')
  assert.equal(body.querySelector('h3').textContent,'小节')
  assert.equal(body.querySelectorAll('li li').length,2)
  assert.equal(body.querySelectorAll('li').length,5)
  assert.ok(body.querySelector('li li img'))
  assert.equal(body.textContent.replace(/\s/g,''),'小节甲乙丙丁零\u200b宽结束')
  body.querySelector('img').setAttribute('src','https://example.org/image.png')
  const next=renderMarkdownElement(distributionMarkdown(source,body.innerHTML),new Map())
  assert.equal(next.querySelector('li li img').getAttribute('src'),'https://example.org/image.png')
  assert.equal(next.textContent,body.textContent)
})

test('Yuque Lake headings and lists survive without OCR copies or folding controls',async()=>{
  const img='<ne-card data-card-name="image"><div class="ne-ui-image-ocr-mask"><div class="ne-ui-image-ocr-text">误识别的字</div></div><div><img src="https://cdn.nlark.com/test.png"></div></ne-card>'
  const row=text=>'<ne-uli><ne-uli-i><span class="ne-list-symbol">●</span></ne-uli-i><ne-uli-c><ne-text>'+text+'</ne-text></ne-uli-c></ne-uli>'
  const {body,missing,unloadedYuque}=await paste('<div class="ne-viewer-body"><ne-h2><ne-heading-ext>折叠</ne-heading-ext><ne-heading-content>标题</ne-heading-content></ne-h2>'+
    '<ne-p><ne-text ne-bold="true">正文</ne-text><span class="ne-viewer-b-filler"><br></span></ne-p>'+row('甲')+row('乙')+
    '<ne-p>'+img+'</ne-p><ne-h3>结尾</ne-h3><ne-card data-card-name="image"></ne-card></div>')
  assert.equal(body.querySelector('h2').textContent,'标题')
  assert.equal(body.querySelector('h3').textContent,'结尾')
  assert.equal(body.querySelector('strong').textContent,'正文')
  assert.equal(body.querySelectorAll('ul').length,1)
  assert.equal(body.querySelectorAll('li').length,2)
  assert.equal(body.querySelectorAll('img').length,1)
  assert.equal(missing,1)
  assert.equal(unloadedYuque,1)
  assert.equal(body.textContent.replace(/\s/g,''),'标题正文甲乙结尾〔图片未导入〕')
})

test('Lake cards can recover an unloaded image and retain a formula without its duplicate preview',async()=>{
  const card=(name,value,html)=>'<ne-card data-card-name="'+name+'" data-card-type="block" value="data:'+encodeURIComponent(JSON.stringify(value))+'">'+html+'</ne-card>'
  const {body,calls,missing}=await paste(card('image',{src:'https://cdn.nlark.com/actual.jpg'},'<img>')+
    card('formula',{latex:'v_i'},'<img alt="公式" src="blob:preview">'))
  assert.equal(calls,1)
  assert.equal(missing,0)
  assert.equal(body.querySelectorAll('img').length,1)
  assert.ok(body.textContent.includes('$$v_i$$'))
})

test('Notion retains IDs on HTML fallback when the last entry has no subtree',async t=>{
  const id='11223344-2222-3333-4444-555555555555',space='99999999-2222-3333-4444-555555555555'
  const address='attachment:'+id+':sample.png'
  const block={id,type:'image',space_id:space,properties:{source:[[address]]}}
  const html=clipboardTemplate('<h3>图示</h3><img src="'+address+'"><p>后文</p>').content
  const blocks=[{blockId:id,blockSubtree:{block:{[id]:{value:block}}}},{blockId:'absent'}]
  assert.equal(notionClipboardBlocks(JSON.stringify({blocks}),html,''),undefined)
  const img=html.querySelector('img')
  assert.equal(img.dataset.blockId,id)
  assert.equal(img.dataset.notionSpace,space)
  assert.equal(html.textContent,'图示后文')
  const url=desktopImageUrl(address,id,space).href
  const paths=[]
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    paths.push(String(path))
    if(path==='/_linkgo/notion-image')assert.deepEqual(JSON.parse(options.body),{address,blockId:id,spaceId:space})
    return new Response('png',{headers:{'content-type':'image/png'}})
  })
  await fetchSourceImage(url,new AbortController().signal,true)
  await fetchSourceImage(url+'&other=1',new AbortController().signal,true)
  assert.deepEqual(paths,['/_linkgo/notion-image',url+'&other=1'])
})

test('opaque lazy keys are ignored in favor of the real source and cannot become a page request',async()=>{
  const token='AZ34+9u/'.repeat(12)
  const reader=async url=>{
    assert.equal(url,'https://q4.itc.cn/actual.jpg')
    return new File(['photo'],'a.jpg',{type:'image/jpeg'})
  }
  const {missing,calls}=await paste('<img data-src="'+token+'" src="//q4.itc.cn/actual.jpg"><img data-src="'+token+'">','',[],reader,'https://www.sohu.com/a/123')
  assert.equal(calls,1)
  assert.equal(missing,1)
})

test('new public image hosts are constrained and temporary failures retry once without sending credentials',async t=>{
  for(const host of ['img2024.cnblogs.com','resources.modelscope.cn','ai-studio-static-online.cdn.bcebos.com',
    'p6-xtjj-sign.byteimg.com','nimg.ws.126.net','static.ws.126.net','q4.itc.cn','developer.qcloudimg.com','sns-web-i10.rednotecdn.com']){
    assert.ok(isClipboardCdn(new URL('https://'+host+'/photo')))
    assert.ok(!isClipboardCdn(new URL('https://'+host+'.invalid/photo')))
  }
  const signal=new AbortController().signal
  const url='https://p6-xtjj-sign.byteimg.com/a'
  const responses=[502,200,403,504,504]
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(path,'/_linkgo/article-image')
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    return new Response('image',{status:responses.shift(),headers:{'Content-Type':'image/png'}})
  })
  assert.equal((await fetchSourceImage(url,signal,true)).size,5)
  await assert.rejects(fetchSourceImage(url,signal,true))
  assert.equal(responses.length,2)
  await assert.rejects(fetchSourceImage(url,signal,true))
  assert.equal(responses.length,0)
})

test('an interrupted image body is discarded and shares one retry with request errors',async t=>{
  const url='https://p6-xtjj-sign.byteimg.com/figure.png'
  const headers={'Content-Type':'image/png','Content-Length':'5'}
  const responses=[
    ()=>new Response('ab',{headers}),
    ()=>new Response('image',{headers}),
    ()=>new Response(new ReadableStream({start(controller){controller.error(new TypeError('read interrupted'))}}),{headers}),
    ()=>new Response('image',{headers}),
    ()=>new Response('ab',{status:206,headers}),
    ()=>new Response('ab',{headers}),
    ()=>new Response('image',{headers:{...headers,'Content-Length':'8','Content-Encoding':'gzip'}})
  ]
  t.mock.method(globalThis,'fetch',async()=>responses.shift()())
  const read=(signal=new AbortController().signal)=>fetchSourceImage(url,signal,true)
  await assert.rejects(read(AbortSignal.abort()),{name:'AbortError'})
  assert.equal(responses.length,7)
  assert.equal(await (await read()).text(),'image')
  assert.equal(await (await read()).text(),'image')
  await assert.rejects(read(),/未传输完整/)
  assert.equal(responses.length,1)
  assert.equal(await (await read()).text(),'image')
})

test('file manager repairs exactly the selected gap, not example code or another gap',()=>{
  const marker='〔图片未导入〕'
  const source=['甲'+marker+'乙','\x60'+marker+'\x60','~~~md',marker,'~~~','![原图](https://a.test/a)','丙〔Notion 图片未导入：第二张〕丁'].join('\n')
  const items=articleResources(source)
  assert.deepEqual(items.map(x=>x.line),[1,6,7])
  assert.deepEqual(items.map(x=>!!x.missing),[true,false,true])
  const item=items[2]
  const changed=source.slice(0,item.from)+replaceResource(item,'/_linkgo/files/image/abc')+source.slice(item.to)
  assert.ok(changed.endsWith('丙![第二张](/_linkgo/files/image/abc)丁'))
  assert.equal(articleResources(changed).filter(x=>x.missing).length,1)
})

test('linked image recovery keeps captions, duplicate positions, surrounding links and failed originals',async()=>{
  const url='https://q4.itc.cn/a.jpg',local='/_linkgo/files/image/abc'
  const before=['甲[![图一]('+url+' "说明")](https://example.com)乙','![图二][shared]','','[shared]: '+url,'',
    '![图三](https://img.test/expired)','![本机]('+local+')','~~~md','![代码](https://img.test/code)','~~~',
    '![不可读](https://127.0.0.1/x)','〔图片未导入〕'].join('\n')
  const calls=[],steps=[]
  const {changes,failed}=await saveLinkedPictures(articleResources(before),new AbortController().signal,
    (i,n)=>steps.push([i,n]),async address=>{
      calls.push(address)
      if(address!==url)throw Error('unavailable')
      return new File(['img'],'a.jpg',{type:'image/jpeg'})
    },async()=>local)
  assert.deepEqual(calls,[url,'https://img.test/expired'])
  assert.deepEqual(steps.at(-1),[2,2])
  assert.equal(failed,1)
  let after=before
  for(const {from,to,insert} of changes.reverse())after=after.slice(0,from)+insert+after.slice(to)
  assert.equal(after,before.replace(url,local).replace('![图二][shared]','![图二]('+local+')'))
})

test('linked image recovery cannot commit late reads or swallow storage errors',async()=>{
  const items=articleResources('![图片](https://img.test/x)')
  const controller=new AbortController()
  const file=new File(['img'],'test.jpg',{type:'image/jpeg'})
  await assert.rejects(saveLinkedPictures(items,controller.signal,()=>{},async()=>{
    controller.abort()
    return file
  },async()=>assert.fail('late save')),{name:'AbortError'})
  await assert.rejects(saveLinkedPictures(items,new AbortController().signal,()=>{},async()=>file,
    async()=>{throw Error('quota')}),/quota/)
})

test('accessible HTML equations retain operator spacing, accents, labels and aligned values',async()=>{
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const html='<p>预测<math><mover accent="true"><mi>y</mi><mo>^</mo></mover><mo>=</mo><mi>f</mi><mo>⁡</mo><mfenced><mi>x</mi></mfenced></math>不变。</p>'+
    '<math display="block"><semantics><mrow><munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover>'+
    '<mspace width="0.167em"/><mi>x</mi><mtext> 误差 &amp; 比例 5% </mtext></mrow>'+
    '<annotation encoding="text/plain">替代文字</annotation></semantics></math>'
  const {source,body}=await paste(html)
  assert.doesNotMatch(source,/替代文字/)
  assert.match(source,/\\hat\{y\}/)
  assert.match(source,/\\sum\\limits_\{i=1\}\^\{n\}/)
  assert.match(source,/\\text\{ 误差 \\& 比例 5\\% \}/)
  const rendered=clipboardTemplate(formulaBody(body.innerHTML)).content
  assert.equal(rendered.querySelectorAll('.math-inline').length,1)
  assert.equal(rendered.querySelectorAll('.math-display').length,1)
})
test('a math preview image never takes the file position of a real clipboard picture',async()=>{
  const preview='<mjx-container><img src="blob:preview"><math><mi>x</mi></math></mjx-container>'
  for(const [images,files,expected] of [[preview+'<img src="blob:a">',['preview','a'],['a']],['<img src="blob:a">'+preview+'<img src="blob:b">',['a','preview','b'],['a','b']]]){
    const work=platformPaste(clipboardSelection('<p>甲'+images+'乙</p>'),'',files.map(n=>new File([n],'image.png',{type:'image/png'})))
    const read=[]
    const {source,missing}=await work(new AbortController().signal,()=>{},async file=>{
      read.push(await file.text())
      return '/_linkgo/files/image/'+read.length
    },()=>assert.fail('should keep local files'))
    assert.equal(missing,0)
    assert.deepEqual(read,expected)
    assert.match(source,/\$x\$/)
  }
})

function notionSelection(raw,order,source){
  const block=Object.fromEntries(raw.map(value=>[value.id,{value}]))
  const blocks=order.map((blockId,i)=>i?{blockId}:{blockId,blockSubtree:{block}})
  const html=clipboardTemplate(source).content
  return {html,rich:notionClipboardBlocks(JSON.stringify({blocks}),html,'space')}
}
function pictureBlock(id,src=''){
  return {id,type:'image',properties:{source:[[src]],caption:[['配图 '+id]]}}
}
function pairs(fragment){
  return Array.from(fragment.querySelectorAll('figure'),item=>[
    item.querySelector('figcaption')?.textContent,item.querySelector('img')?.getAttribute('src')
  ])
}

test('Notion image matching follows the selection tree, not record order or unselected records',()=>{
  const selection=notionSelection([
    pictureBlock('b'),pictureBlock('unused'),pictureBlock('a'),{id:'note',type:'quote',content:['a']}
  ],['note','b'],'<img src="/a.png"><img src="/b.png">')
  assert.deepEqual(pairs(selection.rich),[['配图 a','/a.png'],['配图 b','/b.png']])
  assert.equal(selection.rich.querySelectorAll('blockquote img').length,1)
})

test('Notion image matching reserves named pictures before pairing anonymous previews',()=>{
  const id='12345678-0000-2222-1111-123456789012'
  const selection=notionSelection([pictureBlock('a'),pictureBlock(id)],['a',id],
    '<figure data-block-id="'+id.replaceAll('-','')+'"><img src="/b.png"></figure><img src="/a.png">')
  assert.deepEqual(pairs(selection.rich),[['配图 a','/a.png'],['配图 '+id,'/b.png']])
  const repeated=notionSelection([pictureBlock('a','/same.png'),pictureBlock('b','/same.png')],['a','b'],
    '<img data-block-id="a" src="/same.png"><img data-block-id="b" src="/same.png">')
  assert.deepEqual(Array.from(repeated.rich.querySelectorAll('img'),img=>img.dataset.blockId),['a','b'])
})

test('Notion picture omitted by a partial clipboard tree falls back to the full HTML selection',()=>{
  const selection=notionSelection([{id:'p',type:'text',properties:{title:[['标题']]}}],['p'],
    '<p>标题</p><figure data-block-id="later"><img src="/later.png"><figcaption>示意图</figcaption></figure>')
  assert.equal(selection.rich,undefined)
  assert.equal(selection.html.querySelector('img').getAttribute('src'),'/later.png')
})

test('image response guard rejects a partial 200 and respects explicit rate limit backoff',async t=>{
  const url='https://p6-xtjj-sign.byteimg.com/figure.png?signature=private'
  const signal=new AbortController().signal
  const headers={'Content-Type':'image/png'}
  const responses=[
    new Response('ab',{headers:{...headers,'Content-Range':'bytes 0-1/30'}}),
    new Response('image',{headers:{'Content-Type':'image/x-png'}}),
    new Response(null,{status:503,headers:{'Retry-After':'60'}}),
    new Response('<html>Sign in</html>',{headers}),
    new Response('GIF89a\u0002\u0000\u0003\u0000',{headers})
  ]
  t.mock.method(globalThis,'fetch',async()=>responses.shift())
  const read=()=>fetchSourceImage(url,signal,true)
  const first=await read()
  assert.equal(await first.text(),'image')
  assert.equal(first.type,'image/png')
  await assert.rejects(read(),/稍后/)
  assert.equal(responses.length,2)
  await assert.rejects(read(),/图片|原图/)
  assert.equal((await read()).type,'image/gif')
  assert.equal(responses.length,0)
})

test('Notion reads discard partial bytes before trying the extension and stop on rate limits',async t=>{
  const {readImage}=await import('../../studio/src/notionPaste.ts')
  const calls=[]
  const headers={'Content-Type':'image/png'}
  const responses=[
    new Response('ab',{status:206,headers}),
    new Response('ab',{headers:{...headers,'Content-Range':'bytes 0-1/20'}}),
    new Response('ab',{headers:{...headers,'Content-Length':'8'}}),
    new Response(null,{status:429}),
    new Response(null,{status:503,headers:{'retry-after':'10'}})
  ]
  window.chrome={runtime:{sendMessage(id,message,reply){
    calls.push(message.type)
    reply({data:'data:image/png;base64,aW1hZ2U='})
  }}}
  t.after(()=>{delete window.chrome})
  const realFetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(url,options)=>url.startsWith('data:')?realFetch(url,options):responses.shift())
  const read=(src,signal=new AbortController().signal)=>readImage(src,'id','space',signal)
  const url='https://img.notionusercontent.com/figure.png'
  for(const src of [url,url,'attachment:image.png']){
    assert.equal(await (await read(src)).text(),'image')
  }
  assert.deepEqual(calls,Array(3).fill('importNotionImage'))
  await assert.rejects(read(url,AbortSignal.abort()),{name:'AbortError'})
  for(const src of [url,'attachment:image.png'])await assert.rejects(read(src),/稍后/)
  assert.equal(calls.length,3)
  assert.equal(responses.length,0)
})

test('image response guard cancels oversized and non-image streams without consuming them',async t=>{
  let cancels=0,reads=0
  const response=headers=>new Response(new ReadableStream({
    pull(controller){reads++;controller.enqueue(new Uint8Array([1]));controller.close()},
    cancel(){cancels++}
  },{highWaterMark:0}),{headers})
  const queue=[
    response({'Content-Type':'image/png','Content-Length':String(24*1024*1024+1)}),
    response({'Content-Type':'text/html'}),
    response({'Content-Type':'image/png','Content-Length':'wrong'}),
    response({'Content-Type':'image/svg+xml'})
  ]
  t.mock.method(globalThis,'fetch',async()=>queue.shift())
  for(let i=0;i<4;i++)await assert.rejects(fetchSourceImage('https://mmbiz.qpic.cn/a',new AbortController().signal,true))
  assert.equal(cancels,4)
  assert.equal(reads,0)
})

test('private attachment cooldown cannot trigger a third request through the preview image',async t=>{
  const {notionPaste}=await import('../../studio/src/notionPaste.ts')
  const id='11111111-2222-3333-4444-555555555555'
  const html='<div class="notion-image-block" data-block-id="'+id+'" data-notion-space="'+id+'">'+
    '<img alt="示意图" src="attachment:'+id+':sample.png"></div>'
  let requests=0,extension=0,probes=0
  const OriginalImage=globalThis.Image
  globalThis.Image=class{decode(){probes++;return Promise.resolve()}removeAttribute(){}}
  window.chrome={runtime:{sendMessage(id,message,reply){extension++;reply({imageBackoff:true})}}}
  t.after(()=>{delete window.chrome;if(OriginalImage)globalThis.Image=OriginalImage;else delete globalThis.Image})
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:++requests===1?429:403}))
  for(let i=0;i<2;i++){
    const paste=notionPaste({types:['text/html'],getData:key=>key==='text/html'?html:'',files:[]})
    const result=await paste(new AbortController().signal,()=>{})
    assert.equal(result.failed,1)
    assert.match(result.source,/Notion 图片未导入/)
    assert.doesNotMatch(result.source,/attachment:|app.notion.com/)
  }
  assert.equal(requests,2)
  assert.equal(extension,1)
  assert.equal(probes,0)
})

test('image response cancellation releases even a stalled body and refusals ignore range headers',async t=>{
  let released=0,calls=0
  const started=Promise.withResolvers()
  const controller=new AbortController()
  const body=new ReadableStream({
    pull(){started.resolve()},cancel(){released++}
  },{highWaterMark:0})
  const replies=[new Response(body,{headers:{'content-type':'image/jpeg'}}),
    new Response(null,{status:403,headers:{'content-range':'bytes */4'}})]
  t.mock.method(globalThis,'fetch',async()=>{calls++;return replies.shift()})
  const read=signal=>fetchSourceImage('https://mmbiz.qpic.cn/stop',signal,true)
  const pending=read(controller.signal)
  await started.promise
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(released,1)
  assert.equal(body.locked,false)
  await assert.rejects(read(new AbortController().signal),/无法获取原图/)
  assert.equal(calls,2)
})

test('list boundaries keep detached captions and direct sublists in order across a number reset',async()=>{
  const {normalizeListStarts}=await import('../../studio/src/orderedLists.ts')
  const template=document.createElement('template')
  template.innerHTML='<ol start="4"><li>甲</li><li value="9">乙</li>乙注<ul><li>乙子项</li></ul><li>丙</li>结语</ol>'
  normalizeListStarts(template.content)
  assert.equal(template.content.textContent,'甲乙乙注乙子项丙结语')
  const ordered=[...template.content.querySelectorAll('ol')]
  assert.deepEqual(ordered.map(list=>list.start),[4,9])
  assert.equal(ordered[1].querySelector('ul').previousSibling.nodeValue,'乙注')
})

test('rich body numbering is normalized before unsafe or unrelated list attributes are removed',async()=>{
  const {cleanBody,cleanBodyElement}=await import('../../studio/src/data.ts')
  const value='<p reversed value="unused">说明</p><ol reversed><li value="6" onclick="bad()">甲</li><li>乙</li>'+
    '<li value="10">丙<ul><li value="8">次</li></ul></li></ol><span value="wrong">末尾</span>'
  const html=cleanBody(value)
  assert.equal(cleanBodyElement(value).innerHTML,html)
  assert.equal(cleanBody(html),html)
  assert.doesNotMatch(html,/value=|reversed|onclick|bad/)
  assert.deepEqual([...cleanBodyElement(html).querySelectorAll('ol')].map(list=>list.start),[6,5,10])
})

test('plain Markdown paste keeps adjacent figure captions separate and never downloads code illustrations',async()=>{
  const tag='<img src="https://img.test/diagram.png" alt="计算图">'
  const example='<img src="https://img.test/example.png">',tick=String.fromCharCode(96)
  const left='<figure>'+tag+'<figcaption>术语 '+tick+example+tick+'</figcaption></figure>'
  const right='<figure><a href="https://article.test/part-2">'+tag+'</a><figcaption>第二幅</figcaption></figure>'
  const source=['## 参考图',left+right,'> '+right,'原始 '+tick+example+tick+' 保持字面值'].join('\r\n\r\n')
  const urls=[]
  const pasted=await paste('',source,[],async url=>{
    urls.push(url)
    return new File([url],'photo.png',{type:'image/png'})
  })
  const {body}=pasted
  assert.deepEqual(urls,['https://img.test/diagram.png'])
  assert.equal(pasted.missing,0)
  assert.equal(body.querySelectorAll('img').length,3)
  assert.equal(body.querySelectorAll('a[href="https://article.test/part-2"] img').length,2)
  assert.deepEqual(Array.from(body.querySelectorAll('code'),c=>c.textContent),[example,example])
  assert.equal(body.querySelector('blockquote')?.textContent.trim(),'第二幅')
  assert.equal(body.querySelector('code')?.closest('p').querySelectorAll('img').length,0)
  assert.doesNotMatch(pasted.source,/linkgoasset|<figure>|<figcaption>/)
  const sent=distributionMarkdown(pasted.source,body.innerHTML)
  assert.deepEqual(articleResources(sent).map(a=>a.line),articleResources(pasted.source).map(a=>a.line))
})

test('a single clipboard file cannot silently replace two different same-named local images',async()=>{
  for(const [html,plain] of [
    ['', '开头 ![[东/图.png]] 中间 ![[西/图.png]] 结尾'],
    ['', '开头 ![甲](东/图.png) 中间 ![乙](西/图.png) 结尾'],
    ['<p>开头 <img src="东/图.png"> 中间 <img src="西/图.png"> 结尾</p>', '']
  ]){
    const file=new File(['only one'],'图.png',{type:'image/png'})
    const {source,missing,calls}=await paste(html,plain,[file])
    assert.equal(calls,0,source)
    assert.equal(missing,2)
    assert.doesNotMatch(source,/东|西|linkgo|cid:|!\[\[/)
    assert.match(source,/开头.*图片未导入.*中间.*图片未导入.*结尾/)
  }
})

test('repeated images from two Obsidian folders are grouped by original while names, captions and order stay local',async()=>{
  const md='甲 ![[东边/重名@2x.png|第一张]] 乙 ![[西边/重名@2x.png|第二张]] 丙 ![[东边/重名@2x.png|再次出现]]'
  const files=['east','west'].map(bytes=>new File([bytes],'重名@2x.png',{type:'image/png'}))
  const seen=[]
  const work=platformPaste(clipboardSelection(''),md,files,'https://example.org/article')
  assert.equal(typeof work,'function')
  const {source,missing}=await work(new AbortController().signal,()=>{},async f=>{
    seen.push(await f.text());return '/_linkgo/files/image/'+seen.length
  },async()=>assert.fail('local notes must not request URLs'))
  assert.equal(missing,0,source)
  assert.deepEqual(seen,['east','west'])
  assert.doesNotMatch(source,/东边|西边|linkgo-local|cid:|example\.org/)
  const root=renderMarkdownElement(source,new Map())
  assert.deepEqual(Array.from(root.querySelectorAll('img'),i=>[i.alt,i.getAttribute('src')]),[
    ['第一张','/_linkgo/files/image/1'],['第二张','/_linkgo/files/image/2'],['再次出现','/_linkgo/files/image/1']])
  const mixed=await paste('','![[东边/重名@2x.png]] 和 ![另一处](./东边/重名%402x.png)',files.slice(0,1))
  assert.equal(mixed.missing,0,mixed.source)
  assert.equal(mixed.calls,1)
  assert.equal(mixed.body.querySelectorAll('img').length,2)
})

test('Obsidian note-only pastes keep aliases, discard comments and never resolve vault paths relative to a web page',async()=>{
  const md='查看 [[私密目录/记录#数据|实验结果]] 和 ==关键数据==。 %%私下修改%%\n\n\x60[[原始|演示]]\x60 与 $x_i$'
  for(const html of ['','<div>'+md+'</div>']){
    const {source,body}=await paste(html,md)
    assert.equal(body.querySelector('mark')?.textContent,'关键数据')
    assert.match(source,/查看 实验结果 和/)
    assert.doesNotMatch(source,/私密目录|私下修改|%%/)
    assert.equal(body.querySelector('code')?.textContent,'[[原始|演示]]')
    assert.equal(body.querySelector('.article-formula')?.textContent,'$x_i$')
  }
  const plain=await paste('','页首 [[资料/记录#小节]]，末段。')
  assert.equal(plain.source,'页首 小节，末段。')
  const remote=[]
  const hidden=await paste('','例图 ![[私人文件夹/保密图.jpg]]',[],async url=>{remote.push(url)},'https://example.org/path')
  assert.deepEqual(remote,[])
  assert.equal(hidden.missing,1)
  assert.doesNotMatch(hidden.source,/私人文件夹|保密图|example\.org|cid:/)
  assert.throws(()=>platformPaste(clipboardSelection(''),'%%备忘 ![[隐藏.png]]%%',[]),/注释/)
  assert.throws(()=>platformPaste(clipboardSelection(''),'正文 [[目录/链接|别名]] %%未闭合',[]),/未闭合/)
})

test('ordinary Markdown, shell examples, arrays and code do not imply a vault just because they contain two brackets',()=>{
  for(const plain of [
    '[[1,2],[3,4]]','${{ key }} [[ $a == b ]]','[[a]](https://example.org)','[示例](https://example.org/[[path/x]])',
    '\x60[[保留/路径|代码]]\x60；%%n%%','~~~md\n![[示例.png]]\n~~~\n\n%%n%%','$$X = [[1,2],[3,4]]$$',
    '同一处 [[name]] 模板变量','百分号 %%a %%b','\\[[私密/数据|文字]]'
  ]){
    const parsed=platformPaste(clipboardSelection(''),plain,[])
    assert.equal(parsed??plain,plain,plain)
  }
})

test('hidden HTML never adds hidden text or fetches an invisible image, even with a Markdown-looking plain fallback',async()=>{
  const html='<p>首段<span hidden>删改记录<img src="https://example.org/private.png"></span>公开文字</p>'+
    '<div style="color:red; DISPLAY: none !important">不应出现 <img src="https://example.org/track.png"></div>'+
    '<p><span aria-hidden="true">可见图标</span><a href="https://example.org/visible">末段</a></p>'
  const requested=[]
  const {body,source}=await paste(html,'## 首段\n删改记录\n不应出现\n末段',[],async url=>{requested.push(url)})
  assert.deepEqual(requested,[])
  assert.match(body.textContent,/首段公开文字/)
  assert.match(body.textContent,/可见图标末段/)
  assert.doesNotMatch(source,/删改记录|不应出现|track|private|图片未导入/)
  assert.equal(body.querySelector('a')?.getAttribute('href'),'https://example.org/visible')
  const copy=paste('<span hidden>内部版本</span><p>公开内容</p>','## 内部版本\n\n公开内容')
  assert.equal((await copy).source.trim(),'公开内容')
})

test('discarded hidden images reserve their own file slots before matching the visible image',async()=>{
  const html='<p>甲<img src="blob:one"></p><span hidden>中<img src="blob:skip"></span><p>乙<img src="blob:two"></p>'
  const files=['first','hidden','last'].map(x=>new File([x],'image.png',{type:'image/png'}))
  const seen=[]
  const work=platformPaste(clipboardSelection(html),'',files)
  const {source,missing}=await work(new AbortController().signal,()=>{},async f=>{
    const id=files.indexOf(f)+1
    seen.push(await f.text())
    return '/_linkgo/files/image/'+id
  },async()=>assert.fail('desktop-only pictures'))
  assert.deepEqual(seen.sort(),['first','last'])
  assert.equal(missing,0)
  assert.match(source,/甲.*image\/1.*乙.*image\/3/s)
  assert.doesNotMatch(source,/中|image\/2|blob:/)
  assert.throws(()=>platformPaste(clipboardSelection('<img hidden src="blob:skip">'),'隐藏图片',files.slice(0,1)),/隐藏/)
})

test('hidden math annotations of visible formulas remain usable and hidden formula copies are not duplicated',async()=>{
  const math='<span class="katex"><span class="katex-mathml" style="display:none"><math><semantics>'+
    '<annotation encoding="application/x-tex">\\alpha+1</annotation></semantics></math></span>'+
    '<span aria-hidden="true" class="katex-html">alpha + 1</span></span>'
  const {source,body}=await paste('<p>样例'+math+'</p><div hidden>'+math+'</div>')
  assert.equal(body.querySelectorAll('.article-formula').length,1,source)
  assert.equal(body.querySelector('.article-formula').textContent,'$\\alpha+1$')
  assert.doesNotMatch(source,/katex-html|alpha \+ 1/)
})

test('pasting a table scopes reused pipe references without changing original or shortcut destinations',()=>{
  const first='旧图 ![早|晚]\n\n[早|晚]: https://old.example/p.png'
  const table='| 图 | 说明 |\n|---|---|\n| ![早\\|晚][] | 开始 |\n| ![早\\|晚] | 中间 |\n| [图解][早\\|晚] | 收尾 |\n\n[早|晚]: https://new.example/q.png'
  const merged=joinMarkdown(first,table)
  const el=document.createElement('template')
  el.innerHTML=renderMarkdownElement(merged,new Map()).innerHTML
  assert.deepEqual([...el.content.querySelectorAll('img')].map(img=>img.getAttribute('src')),[
    'https://old.example/p.png','https://new.example/q.png','https://new.example/q.png'
  ])
  assert.equal(el.content.querySelector('td a')?.getAttribute('href'),'https://new.example/q.png')
  assert.equal(el.content.querySelector('tr:last-child td:last-child')?.textContent,'收尾')
})

test('local clipboard locations match encoded names without treating different folders as one original',async()=>{
  const picture=new File(['one'],'重名@2x+图.png',{type:'image/png'})
  for(const [html,plain] of [
    ['<img src="东/重名@2x+图.png"><img src="./东/重名%402x%2B图.png">',''],
    ['','![甲](东/重名@2x+图.png) 和 ![乙](./东/重名%402x%2B图.png)'],
    ['','![[东/重名@2x+图.png|甲]] 和 ![乙](东/重名@2x+图.png)'],
    ['<img src="file:///C:/东/重名@2x+图.png"><img src="file:///C:/东/重名%402x%2B图.png">','']
  ]){
    const {source,body,missing,calls}=await paste(html,plain,[picture])
    assert.equal(missing,0,source)
    assert.equal(calls,1)
    assert.deepEqual([...body.querySelectorAll('img')].map(img=>img.getAttribute('src')),Array(2).fill('/_linkgo/files/image/1'))
    assert.doesNotMatch(source,/东|cid:|file:/)
  }
  const different=await paste('','![甲](东/甲/重名@2x+图.png) 和 ![乙](东%2F甲/重名%402x%2B图.png)',[picture])
  assert.equal(different.missing,2)
})

test('paste discards only local picture destinations, keeping ordinary links and quoted Markdown examples',async()=>{
  const picture=new File(['one'],'p.png',{type:'image/png'})
  const local='../私人资料/p.png'
  const example='~~~md\n[![示例](p.png)](p.png)\n~~~'
  for(const [html,plain] of [
    ['<a href="'+local+'"><img src="'+local+'" alt="预览"></a><a href="https://example.org/detail"><img src="'+local+'" alt="文章"></a>',''],
    ['','[![预览]('+local+')]('+local+') [![文章]('+local+')](https://example.org/detail)\n\n'+example],
    ['','[![预览][原图]][原图] [![文章][原图]][详情]\n\n[原图]: <'+local+'>\n[详情]: https://example.org/detail\n\n'+example],
    ['','[![预览][图]][原图] [![文章][图]][详情]\n\n[图]: <file:///C:/私人资料/p.png>\n[原图]: <file:///C:/私人资料/p.png>\n[详情]: https://example.org/detail\n\n'+example]
  ]){
    const {source,body,missing,calls}=await paste(html,plain,[picture])
    assert.equal(missing,0,source)
    assert.equal(calls,1)
    assert.doesNotMatch(source,/私人资料|%E7%A7%81|file:|cid:|linkgo-local/)
    assert.deepEqual([...body.querySelectorAll('img')].map(img=>img.alt),['预览','文章'])
    assert.deepEqual([...body.querySelectorAll('a')].map(a=>a.href),['https://example.org/detail'])
    if(plain)assert.ok(source.includes(example))
  }
})

test('image-only signed reference wrappers are never left in the paste, including a failed transfer',async()=>{
  const link='https://img.test/poster.png?x-amz-signature=SECRET'
  const input='[![海报][大图]][大图] 和 [![小图][大图]][大图]\n\n[大图]: <'+link+'> "全文"'
  for(const failed of [false,true]){
    const {source,body,calls,missing}=await paste('',input,[],failed?async()=>{throw Error('expired')}:undefined)
    assert.doesNotMatch(source,/SECRET|signature|大图/)
    assert.equal(missing,failed?2:0)
    assert.equal(calls,failed?0:1)
    assert.equal(body.querySelectorAll('img').length,failed?0:2)
    assert.equal(body.querySelectorAll('a').length,0)
  }
})

test('clipboard file slots recognize raster signatures behind missing or generic MIME metadata',async()=>{
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
  for(const type of ['','application/octet-stream']){
    const files=[new File([gif],'屏幕截图.JFIF',{type})]
    for(const [html,plain] of [
      ['<p>甲<img src="blob:preview" alt="插图">乙</p>',''],['','甲 ![图](屏幕截图.JFIF) 乙'],
      ['<p>甲\ufffc乙</p>',''],['','甲\ufffc乙']
    ]){
      const seen=[]
      const work=platformPaste(clipboardSelection(html),plain,files)
      assert.equal(typeof work,'function',plain||html)
      const {source,missing}=await work(new AbortController().signal,()=>{},async file=>{
        seen.push([file.type,file.name,Buffer.from(await file.arrayBuffer())])
        return '/_linkgo/files/image/real'
      })
      assert.equal(missing,0,source)
      assert.match(source,/甲.*\/_linkgo\/files\/image\/real.*乙/)
      assert.deepEqual(seen,[['image/gif',files[0].name,gif]])
    }
  }
  for(const file of [new File(['<html>private</html>'],'伪图.png'),new File([gif],'说明.txt'),new File([gif],'封面.jpg',{type:'text/plain'})]){
    const {missing,calls}=await paste('<img src="blob:unknown" alt="需补图">','',[file])
    assert.equal(calls,0)
    assert.equal(missing,1)
  }
})

test('a throttled image origin skips smaller variants, still uses another site or clipboard bytes and permits a new paste',async()=>{
  const {ImageBackoff}=await import('../../extension/imageMetadata.mjs')
  const html='<p>甲<img data-original="https://busy.test/full?a=1" '+
    'srcset="https://BUSY.test/2 2x, https://busy.test/1 1x" src="https://mirror.test/pic">乙</p>'
  const calls=[]
  const first=await paste(html,'',[],async url=>{
    calls.push(url)
    if(url.includes('busy.test'))throw new ImageBackoff()
    return new File(['local'],'a.png',{type:'image/png'})
  })
  assert.deepEqual(calls,['https://busy.test/full?a=1','https://mirror.test/pic'])
  assert.equal(first.calls,1)
  assert.equal(first.linked,0)
  assert.equal(first.missing,0)
  assert.equal(first.body.querySelector('img').getAttribute('src'),'/_linkgo/files/image/1')
  const next=await paste(html,'',[],async url=>{
    calls.push(url)
    return new File(['local'],'b.png',{type:'image/png'})
  })
  assert.equal(calls.at(-1),'https://busy.test/full?a=1')
  assert.equal(next.calls,1)
  const privateCopy=await paste(html.replace('https://mirror.test/pic','data:image/png;base64,YQ=='),'',[],async url=>{
    assert.equal(url,'https://busy.test/full?a=1')
    throw new ImageBackoff()
  })
  assert.equal(privateCopy.calls,1)
  assert.equal(privateCopy.missing,0)
})

test('linked image repair stops queued requests to a throttled site while keeping completed reads and other sites',async()=>{
  const {ImageBackoff}=await import('../../extension/imageMetadata.mjs')
  const urls=Array.from({length:12},(_,i)=>'https://'+(i===9?'other':'busy')+'.test/'+i+'.png')
  const items=articleResources(urls.map((src,i)=>'![配图'+i+']('+src+')').join('\n'))
  const read=[],progress=[]
  const repaired=await saveLinkedPictures(items,new AbortController().signal,(done,total)=>progress.push([done,total]),
    async url=>{
      read.push(url)
      if(url===urls[0])throw new ImageBackoff()
      return new File(['valid'],'one.png',{type:'image/png'})
    },async()=>'/_linkgo/files/image/ok')
  assert.deepEqual(read,[...urls.slice(0,4),urls[9]])
  assert.deepEqual(repaired.changes.map(item=>item.from),[1,2,3,9].map(i=>items[i].from))
  assert.equal(repaired.failed,8)
  assert.deepEqual(progress.at(-1),[12,12])
})

test('private picture references keep readable link labels without exporting local addresses or temporary keys',async()=>{
  const file=new File(['图'],'foo.png',{type:'image/png'})
  for(const url of ['file:///C:/private/foo.png','cid:foo.png','blob:https://example.org/foo.png',
    'https://p0-xtjj-private.juejin.cn/foo.png?policy=private&x-orig-sign=secret',
    'https://img.test/foo.png?%74oken=secret','https://doc.test/foo.png?q-signature=secret']){
    const shared='[![首图][原]][原] 同 [**大图**][原] [原][] [原]，以及 [内联]('+url+')\n\n'+
      '[说明 ![次图][原] 末][原] [阅读](https://guide.test/view?token=example)\n\n[原]: <'+url+'> "附件说明"\n\n'+
      '~~~md\n[原]: 字面值\n~~~'
    const result=await paste('',shared,[file])
    assert.equal(result.missing,0)
    assert.equal(result.body.querySelectorAll('img').length,2)
    assert.equal(result.body.querySelectorAll('a').length,1)
    assert.equal(result.body.querySelector('a').getAttribute('href'),'https://guide.test/view?token=example')
    assert.equal(result.body.querySelector('strong').textContent,'大图')
    assert.match(result.body.textContent,/同 大图 原 原，以及 内联/)
    assert.match(result.body.textContent,/说明\s+末/)
    assert.match(result.source,/\[原\]: 字面值/)
    assert.doesNotMatch(result.source,/private|secret|foo\.png|附件说明/)
  }
})

test('a temporary picture address shared by a caption and a failed image cannot become a public fallback',async()=>{
  const url='https://p0-xtjj-private.juejin.cn/p.png?x-orig-authkey=private&x-orig-expires=123'
  for(const [html,plain] of [
    ['<div><img src="'+url+'" alt="贴图"><a href="'+url+'"><em>查看原图</em></a></div>',''],
    ['','![贴图][源] [*查看原图*][源]\n\n[源]: <'+url+'>'],
    ['','![贴图]('+url+') [*查看原图*]('+url+')']
  ]){
    const result=await paste(html,plain,[],async()=>{throw Error('expired')})
    assert.equal(result.missing,1)
    assert.equal(result.linked,0)
    assert.doesNotMatch(result.source,/private|expires|x-orig/)
    assert.equal(result.body.querySelector('em')?.textContent,'查看原图')
    assert.match(result.body.textContent,/图片未导入/)
  }
})

test('partially selected grid keeps cell math and a separate spreadsheet value inside a complete row',async()=>{
  const {body,source}=await paste('<div role=grid><div role=row>'+
    '<div role=gridcell data-latex="Y_1">旧预览</div><div role=gridcell data-formula="=SUM(B1:B3)">55</div></div></div>')
  assert.equal(body.querySelectorAll('td').length,2)
  const {formulaBody}=await import('../../studio/src/formulaBody.ts')
  const result=document.createElement('div')
  result.innerHTML=formulaBody(body.innerHTML)
  assert.equal(result.querySelector('td .math-inline')?.getAttribute('alt'),'Y_1')
  assert.match(source,/Y_1/)
  assert.doesNotMatch(source,/旧预览|SUM/)
  assert.equal(body.querySelector('td:last-child').textContent,'55')
})

test('Markdown clipboard pairs escaped desktop names by original spelling and removes alternate local captions',async()=>{
  const prefix='file:///C:/private/'
  for(const [written,filename,alias] of [['图\\(1\\)','图(1)','图%281%29'],['A&amp;B','A&B','A%26B']]){
    const plain='前![甲]('+prefix+written+'.png)中![乙]('+prefix+'图\\(2\\).png)后 '+
      '[**原图**]('+prefix+alias+'.png) [相关](https://example.org/read)'
    const files=['图(2).png',filename+'.png'].map(name=>new File([name],name,{type:'image/png'}))
    const work=platformPaste(clipboardSelection(''),plain,files)
    const seen=new Map()
    const out=await work(new AbortController().signal,()=>{},async file=>{
      const bytes=await file.text()
      const path='/_linkgo/files/image/'+seen.size
      seen.set(path,bytes)
      return path
    })
    const body=renderMarkdownElement(out.source,new Map())
    assert.deepEqual(Array.from(body.querySelectorAll('img'),img=>seen.get(img.getAttribute('src'))),[filename+'.png','图(2).png'])
    assert.equal(out.missing,0)
    assert.equal(body.querySelector('strong').textContent,'原图')
    assert.equal(body.querySelectorAll('a').length,1)
    assert.doesNotMatch(out.source,/private|file:|linkgo-local/)
  }
})

test('HTML and Markdown paste decode repeated Base64 once, correct the container and reject a disguised error page',async t=>{
  const data='data:image/jpeg;base64,iVBORw0KGgo%3D'
  const bad='data:image/png;base64,'+Buffer.from('<!doctype html>').toString('base64')
  const requests=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network request')})
  for(const [html,plain] of [
    ['<p>前<img src="'+data+'">二<img src="'+data+'">末<img src="'+bad+'"></p>',''],
    ['','前![图]('+data+')二![图]('+data+')末![图]('+bad+')']
  ]){
    const saved=[]
    const work=platformPaste(clipboardSelection(html),plain,[])
    const out=await work(new AbortController().signal,()=>{},async file=>{
      saved.push([file.type,Buffer.from(await file.arrayBuffer()).toString('hex')])
      return '/_linkgo/files/image/local'
    })
    assert.deepEqual(saved,[['image/png','89504e470d0a1a0a']])
    assert.equal(out.missing,1)
    assert.equal(out.linked,0)
    assert.equal(renderMarkdownElement(out.source,new Map()).querySelectorAll('img').length,2)
    assert.match(out.source,/末〔图片未导入/)
    assert.doesNotMatch(out.source,/data:image/)
  }
  assert.equal(requests.mock.callCount(),0)
})
