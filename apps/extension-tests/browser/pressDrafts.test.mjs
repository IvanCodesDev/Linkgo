import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {browserWriter,bundle} from './browserHarness.mjs'
import {checkLongContent,longOrder,order,technicalPost,title,excerpt,uploadNumber} from './technicalPost.mjs'
import {mediaEditor,mediaManagement,neteaseWriter,sohuWriter} from '../../extension/draftLinks.mjs'

const {unzipSync,strFromU8}=createRequire(new URL('../../studio/package.json',import.meta.url))('fflate')
const editor=(heading='',content='',intro='')=>'<textarea placeholder="文章标题">'+heading+'</textarea>'+
  '<div contenteditable="true" class="public-DraftEditor-content">'+content+'</div>'+
  '<textarea placeholder="文章简介">'+intro+'</textarea>'+
  '<button id="publish" onclick="fetch(\'/unexpected\',{method:\'POST\'})">发布</button>'

function photoNumbers(html){
  return [...html.matchAll(/<img[^>]+\bsrc="https:\/\/[^"]+\/image-(\d+)\.png/g)].map(m=>Number(m[1]))
}
function swapped(html){
  return html.replace(/image-([01])\.png/g,(_,n)=>'image-'+(1-Number(n))+'.png')
}
function list(url){
  return '<ul><li><span>'+title+'</span>草稿<a href="'+url+'">编辑</a></li></ul>'
}

for(const mode of ['long','duplicate','partial upload','swapped','changed link','switched author','lost']){
  test('sohu / photo uploads, author and final receipt: '+mode,async t=>{
    const origin=new URL(sohuWriter).origin
    const id='1234567890123456789'
    const saved=mediaEditor('sohu',id)
    const uploads=[]
    let reads=0,article,writes=0,restore=false
    const client=await browserWriter(t,{origin,imageHosts:['img.itc.cn','copy.itc.cn'],api(req){
      const {method,url,body}=req
      if(url.pathname==='/mpbp/bp/account/list'){
        assert.equal(method,'GET')
        if(++reads===1&&mode==='long')return {status:503}
        return {json:{data:{data:[{accounts:[{id:article&&!restore&&mode==='switched author'?22:12}]}]}}}
      }
      assert.equal(method,'POST')
      assert.equal(url.searchParams.get('accountId'),'12')
      if(url.pathname==='/commons/front/outerUpload/image/file'){
        const n=uploadNumber(req)
        uploads.push(n)
        const address=n===1&&mode==='duplicate'?'https://copy.itc.cn/image-0.png?resize=1':'https://img.itc.cn/image-'+n+'.png'
        return {status:n===1&&mode==='partial upload'?206:200,json:{url:address}}
      }
      assert.equal(url.pathname,'/mpbp/bp/news/v4/news/draft/v2')
      writes++
      article=JSON.parse(body)
      assert.equal(article.id,0)
      assert.equal(article.title,title)
      assert.equal(article.brief,excerpt)
      assert.equal(article.accountId,12)
      assert.deepEqual(photoNumbers(article.content),mode==='long'?longOrder:order)
      if(mode==='long')checkLongContent(article.content)
      if(mode==='lost')return {partial:true}
      return {json:{success:true,data:{id}}}
    },pages(url){
      if(url.href===sohuWriter)return editor()
      if(url.href===mediaManagement('sohu'))return list(saved)
      if(url.href!==saved||!article)return ''
      const content=restore?article.content.replaceAll('.png"','.png?expires=4400000000"'):
        mode==='swapped'?swapped(article.content):
        mode==='changed link'?article.content.replace('example.org/reference','example.org/unrelated'):article.content
      return editor(article.title,content,article.brief)
    }})
    const message={...technicalPost(client,'sohu',mode==='long'),integrityVersion:1}
    const result=await client.deliver(message)
    if(mode==='duplicate'||mode==='partial upload'){
      assert.match(result.error||'',mode==='duplicate'?/重复/:/206/,JSON.stringify(result))
      assert.deepEqual(uploads,[0,1])
      assert.equal(writes,0)
    }else{
      assert.equal(writes,1,JSON.stringify(result))
      if(mode==='long'){
        assert.equal(result.url,saved,JSON.stringify(result))
        assert.equal(result.integrity.images,'positions')
      }else{
        assert.match(result.error||'',mode==='lost'?/核对草稿箱/:mode==='switched author'?/账号/:/配图|链接/)
        assert.equal(!!result.hasDraftId,mode!=='lost')
        await client.restart()
        const lookup={...message,verifyOnly:true,...(mode==='lost'?{}:{html:'',images:[],requireDraftId:true})}
        if(mode==='switched author')assert.match((await client.deliver({...lookup,attempt:'2'})).error,/账号/)
        restore=true
        const checked=await client.deliver({...lookup,attempt:'3'})
        assert.equal(checked.url,saved,JSON.stringify(checked))
      }
      assert.deepEqual(uploads,mode==='long'?Array.from({length:12},(_,i)=>i):[0,1,2])
      assert.equal(writes,1)
    }
    client.assertHealthy()
  })
}

function wordForm(saved,content,mode,stored,readback){
  // The hash router does not send the draft id to the local HTTP server.
  // Only a fresh GET of the writer can put the stored article back on screen.
  const words='<input type="file" id="word" accept=".doc,.docx" hidden>'
  const extra=mode==='two inputs'?words:mode==='occupied'?'<div contenteditable="true">原稿</div>':''
  const initial=editor()+words+extra+'<button id="save">存为草稿</button>'
  return '<main></main><script>'+
    'const main=document.querySelector("main"),saved='+JSON.stringify(saved)+';'+
    'if(location.href===saved){main.innerHTML='+JSON.stringify(stored?editor(title,readback,excerpt):'')+'}'+
    'else if(location.href==='+JSON.stringify(mediaManagement('netease'))+'){main.innerHTML='+JSON.stringify(stored?list(saved):'')+'}'+
    'else{main.innerHTML='+JSON.stringify(initial)+';'+
    'const subject=document.querySelector("textarea"),field=document.querySelector("#word"),article=document.querySelector("[contenteditable]");'+
    'field.onchange=async()=>{const file=field.files[0];await fetch("/import?name="+encodeURIComponent(file.name),{method:"POST",body:file});'+
    'subject.value=file.name;article.innerHTML='+JSON.stringify(content)+';};'+
    'subject.oninput=()=>{'+(mode==='swapped during import'?'article.innerHTML='+JSON.stringify(swapped(content))+';':'')+
    (mode==='other document'?'history.replaceState(null,"","#/article-publish?docId=OTHER");':'')+'};'+
    'document.querySelector("#save").onclick=async()=>{const articleData={title:subject.value,body:article.innerHTML,brief:document.querySelectorAll("textarea")[1].value};'+
    'await fetch("/store",{method:"POST",body:JSON.stringify(articleData)});'+
    (mode==='list'?'':'history.replaceState(null,"",saved);')+'};}</script>'
}

for(const mode of ['long','list','occupied','two inputs','swapped during import','other document','wrong saved photo']){
  test('netease / import DOCX through the writer and verify: '+mode,async t=>{
    const origin=new URL(neteaseWriter).origin
    const saved=mediaEditor('netease','docId=LG53241')
    const uploads=[]
    let raw='',article,writes=0,restore=false
    const client=await browserWriter(t,{origin,imageHosts:['img.126.net'],api({method,url,body}){
      assert.equal(method,'POST')
      if(url.pathname==='/import'){
        assert.equal(url.searchParams.get('name'),title+'.docx')
        uploads.push(body)
        return {json:{ok:true}}
      }
      assert.equal(url.pathname,'/store')
      writes++
      article=JSON.parse(body)
      assert.equal(article.title,title)
      assert.equal(article.brief,excerpt)
      assert.deepEqual(photoNumbers(article.body),mode==='long'?longOrder:order)
      if(mode==='long')checkLongContent(article.body)
      return {json:{ok:true}}
    },pages(url){
      if(url.pathname!==new URL(neteaseWriter).pathname)return ''
      const content=article?.body||''
      return wordForm(saved,raw,mode,!!article,!restore&&mode==='wrong saved photo'?swapped(content):content)
    }})
    await client.page.addScriptTag({content:await bundle('wordFixture.js')})
    const original=technicalPost(client,'netease',mode==='long')
    raw=original.html
    for(const [i,{marker}] of original.images.entries())raw=raw.replaceAll(marker,'https://img.126.net/image-'+i+'.png')
    const {writable}=await client.page.evaluate(({html,images})=>window.wordDraft(html,images),original)
    const message={...original,word:writable.word,images:[],integrityVersion:1}
    const result=await client.deliver(message)
    if(mode==='two inputs'||mode==='occupied'){
      assert.match(result.error||'',/唯一|多个/,JSON.stringify(result))
      assert.deepEqual([uploads.length,writes],[0,0])
      client.assertHealthy()
      return
    }
    assert.equal(uploads.length,1,JSON.stringify(result))
    assert.deepEqual(uploads[0],Buffer.from(writable.word,'base64'))
    const entries=unzipSync(uploads[0])
    assert.match(strFromU8(entries['word/document.xml']),/导入.*首图.*校对.*参考资料.*结束段落/s)
    assert.match(strFromU8(entries['word/_rels/document.xml.rels']),/https:\/\/example\.org\/reference/)
    const png=Object.entries(entries).filter(([name])=>name.startsWith('word/media/')&&name.endsWith('.png'))
    assert.deepEqual(png.map(([,data])=>Buffer.from(data).readUInt32BE(16)).sort((a,b)=>a-b),
      original.images.map((_,i)=>128+i))
    if(mode==='other document'||mode==='swapped during import'){
      assert.match(result.error||'',/核对草稿箱/,JSON.stringify(result))
      assert.equal(writes,0)
    }else{
      if(mode==='wrong saved photo'){
        assert.match(result.error||'',/配图/,JSON.stringify(result))
        assert.equal(result.hasDraftId,true)
        await client.restart()
        restore=true
        const checked=await client.deliver({platform:'netease',taskId:original.taskId,title,images:[],html:'',verifyOnly:true,requireDraftId:true,attempt:'2'})
        assert.equal(checked.url,saved,JSON.stringify(checked))
      }else assert.equal(result.url,saved,JSON.stringify(result))
      assert.equal(writes,1)
      assert.equal(uploads.length,1)
    }
    client.assertHealthy()
  })
}
