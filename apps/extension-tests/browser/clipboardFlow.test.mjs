import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {chooseTargets} from './articleFlow.mjs'
import {csdnWriter,logger} from './articleTargets.mjs'

// Dispatch an isolated ClipboardEvent through the bundled Markdown editor.
// Never read or overwrite the machine's clipboard.
async function paste(editor,html){
  const field=editor.locator('.md-source .cm-content')
  await field.click()
  const intercepted=await field.evaluate((el,html)=>{
    const data=new DataTransfer()
    data.setData('text/plain','剪贴板纯文本')
    data.setData('text/html',html)
    return !el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}))
  },html)
  assert.equal(intercepted,true)
  await field.getByText('末段核对',{exact:false}).first().waitFor({timeout:8000}).catch(async error=>{
    throw Error((await editor.locator('body').innerText()).slice(0,550),{cause:error})
  })
  return (await field.locator('.cm-line').allTextContents()).join('\n')
}
const attr=data=>JSON.stringify(data).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')
const url='https://docimg2.docs.qq.com/image/'
function tencent(embedded){
  const text='技术周记\r\n📷甲\b乙\b丙\b丁\x13HYPERLINK "https://example.org/one" normalLink \x14甲站\x15和\x13HYPERLINK "https://example.org/two" normalLink \x14乙站\x15\r\n末段核对\r\n'
  const mainStory=[{operationType:'InsertText',param:{text,range:{gcpBegin:0}}}]
  for(const [i,match] of [...text.matchAll(/\x08/g)].entries()){
    const pic={blipFill:{blip:{embed:url+i+'.png?private=temporary'}}}
    mainStory.push({operationType:'ModifyDrawingProp',param:{range:{gcpBegin:match.index},property:{inlineKeyword:{graphic:{graphicData:{pic}}}}}})
  }
  return '<div tdoc-data-src="'+attr({mainStory,subStory:['未选中']})+'"></div><div class="document"><h2>技术周记</h2>'+
    '<p>📷甲<img src="'+embedded+'">乙<span>丙</span><img src="blob:old">丁<a href="https://example.org/one">甲站</a>和<span>乙</span>站</p>'+
    '<p>末段核对</p></div>'
}
function dingtalk(pictures){
  const tree=['root',{},['section',{},['h2',{},'技术周记'],['ol',{start:4},['li',{},'下载'],['li',{},'安装']],
    ['figure',{},['img',{src:pictures[0].source,alt:'首图'}],['figcaption',{},'第一步']],
    ['pre',{language:'python'},['code',{},'if ready:\n    write()']],
    ['p',{},'图间说明',['img',{src:pictures[1].source,alt:'中图'}],'第二步'],
    ['p',{},['img',{src:pictures[2].source,alt:'末图'}],'末段核对']]]
  return '<article data-clipboard-cangjie="'+attr(tree)+'"></article>'
}
for(const platform of ['tencentdocs','dingtalk'])test(platform+' / paste selected rich text into the bundled editor and deliver exactly three photos to CSDN',async t=>{
  const log=logger(),reads=[]
  const app=await browserWriter(t,{origin:'https://docimg2.docs.qq.com',pages:()=>'',options:{bundled:true},
    otherSites:[csdnWriter(log)],api:request=>{
      const {url,method,headers}=request
      assert.equal(method,'GET')
      assert.equal(headers.cookie,undefined)
      assert.equal(headers.referer,undefined)
      assert.match(url.pathname,/^\/image\/\d+\.png$/)
      const i=Number(url.pathname.match(/^\/image\/(\d+)\.png$/)[1])
      reads.push(i)
      return {type:'image/png',text:Buffer.from(app.pictures[i].source.split(',')[1],'base64'),
        headers:{'Access-Control-Allow-Origin':'*'}}
    }})
  const editor=app.page
  editor.setDefaultTimeout(10000)
  await editor.getByText('新建文章',{exact:true}).click()
  await editor.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await editor.getByLabel('文章标题').fill('剪贴板图文')
  const qq=platform==='tencentdocs'
  const content=qq?tencent(app.pictures[0].source).replace('<div class="document">','<!--StartFragment--><div class="document">')+
    '<!--EndFragment-->':dingtalk(app.pictures)
  const markdown=await paste(editor,content)
  assert.deepEqual(reads.sort(),qq?[1,2]:[])
  assert.equal((markdown.match(/\/_linkgo\/files\/image\//g)||[]).length,3,markdown)
  assert.doesNotMatch(markdown,/base64|docimg|blob:|未选中|剪贴板纯文本|cangjie|HYPERLINK|temporary/)
  if(qq)assert.match(markdown,/技术周记.*甲.*乙.*丙.*丁.*甲站.*example\.org\/one.*乙站.*example\.org\/two/s)
  else assert.match(markdown,/技术周记.*下载.*安装.*第一步.*python\nif ready:\n    write\(\).*图间说明.*第二步/s)
  await chooseTargets(editor,['csdn'])
  await editor.locator('.delivery-status').filter({hasText:/已建稿|需要处理|保存待确认/}).waitFor({timeout:30000})
  assert.equal(await editor.locator('.delivery-status').textContent(),'已建稿')
  assert.deepEqual(log.uploads,[0,1,2])
  assert.equal(log.writes.length,1)
  const saved=log.writes[0].markdowncontent
  assert.match(saved,/技术周记.*image-0\.png.*image-1\.png.*image-2\.png.*末段核对/s)
  assert.doesNotMatch(saved,/blob:|linkgoasset|temporary|base64|docimg|_linkgo\/files/)
  app.assertHealthy()
})

for(const platform of ['tencentdocs','dingtalk'])test(platform+' / denied clipboard image leaves one repairable position without leaking its private link',async t=>{
  const qq=platform==='tencentdocs'
  const origin=qq?'https://docimg2.docs.qq.com':'https://alidocs.dingtalk.com'
  const path=qq?'/image/1.png':'/core/api/resources/img/'+'a'.repeat(36)
  const reads=[]
  const app=await browserWriter(t,{origin,pages:()=>'',options:{bundled:true},api:request=>{
    if(request.url.pathname!==path&&request.url.pathname!=='/image/2.png')return
    assert.equal(request.method,'GET')
    assert.equal(request.headers.cookie,undefined)
    assert.equal(request.headers.referer,undefined)
    reads.push(request.url.pathname)
    const headers={'Access-Control-Allow-Origin':'*'}
    if(request.url.pathname===path)return {status:403,headers}
    return {type:'image/png',text:Buffer.from(app.pictures[2].source.split(',')[1],'base64'),headers}
  }})
  const editor=app.page
  editor.setDefaultTimeout(10000)
  await editor.getByText('新建文章',{exact:true}).click()
  const source=origin+path+'?tmpCode=private'
  const html=qq?tencent(app.pictures[0].source):
    '<article data-clipboard-cangjie=""><p>前段<img src="'+source+'" alt="'+source+'">末段核对</p></article>'
  const markdown=await paste(editor,html)
  assert.equal(reads.filter(p=>p===path).length,1)
  assert.equal((markdown.match(/〔图片未导入〕/g)||[]).length,1,markdown)
  assert.equal((markdown.match(/\/_linkgo\/files\/image\//g)||[]).length,qq?2:0)
  assert.doesNotMatch(markdown,/docimg|tmpCode|blob:|private|temporary|alidocs|base64/)
  assert.match(markdown,qq?/乙.*图片未导入.*丙/s:/前段.*图片未导入.*末段核对/s)
  const text=await editor.locator('body').innerText()
  assert.match(text,qq?/腾讯文档有 1 处图片未导入/:/钉钉文档有 1 处图片未导入/)
  if(qq)assert.match(text,/拒绝读取 1 处图片.*管理文件.*补选原图/)
  assert.doesNotMatch(text,/docimg|tmpCode|private|temporary|alidocs/)
  app.assertHealthy()
})
