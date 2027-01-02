import assert from 'node:assert/strict'
import {title} from './articleFlow.mjs'

export function logger(){
  return {uploads:[],writes:[],reads:[]}
}

const wxPath='/cgi-bin/appmsg'
export const wxId='881021'
const account='<script>window.testAccount={user_name:"local-writer"}</script>'
export function wechatWriter(log,options={}){
  const {cold=false,hidden=false,partial=false}=options
  let visits=0
  return {origin:'https://mp.weixin.qq.com',imageHosts:['mmbiz.qpic.cn'],pages:url=>{
    if(url.pathname==='/'){
      visits++
      const redirect='location.replace("/cgi-bin/home?token=127")'
      return cold&&visits===1?'<section class="login__panel">扫码登录</section><script>setTimeout(()=>'+redirect+',950)</script>':
        '<script>'+redirect+'</script>'
    }
    if(url.pathname==='/cgi-bin/home')return account+'<header class="weui-desktop-account">公众号</header>'
    if(url.pathname===wxPath){
      const id=url.searchParams.get('appmsgid')
      if(!id)return account+(hidden?'<div hidden><form id="loginForm"><input type="password"></form></div>':'')+'<main>新建图文</main>'
      log.reads.push(id)
      const data=log.writes[0]
      if(id!==wxId||!data)return
      return account+'<div id="title"><textarea>'+data.title0+'</textarea></div><div id="js_editor_insertarea" contenteditable="true">'+data.content0+'</div>'
    }
  },api:({url,body,method})=>{
    if(url.pathname==='/')return {type:'text/html',text:'<header class="weui-desktop-account__nickname">账户</header>'}
    assert.equal(method,'POST')
    if(url.pathname==='/cgi-bin/filetransfer'){
      const png=body.indexOf(Buffer.from([137,80,78,71,13,10,26,10]))
      assert.ok(png>=0)
      const width=body.readUInt32BE(png+16)
      const index=width===900&&body.readUInt32BE(png+20)===383?'cover':width-128
      log.uploads.push(index)
      const object=options.collision&&index===1?0:index
      const content=index==='cover'?(options.coverId??'2500'):String(1500+index)
      return {json:{base_resp:{ret:0},content,cdn_url:'https://mmbiz.qpic.cn/image-'+object+'.png?wx_fmt=png&x='+index}}
    }
    assert.equal(url.pathname,'/cgi-bin/operate_appmsg')
    assert.equal(url.searchParams.get('sub'),'create')
    const data=Object.fromEntries(new URLSearchParams(body.toString()))
    assert.equal(data.AppMsgId,'')
    assert.equal(data.title0,title)
    log.writes.push(data)
    return {status:partial?206:200,json:{base_resp:{ret:0},appMsgId:wxId,digest0:data.digest0}}
  }}
}

export const csdnId='2849201'
export function csdnWriter(log,options={}){
  return {origin:'https://editor.csdn.net',imageHosts:['i-blog.csdnimg.cn'],pages:url=>{
    if(url.pathname!=='/md/')return
    const id=url.searchParams.get('articleId')
    if(id){
      log.reads.push(id)
      if(!log.writes.length||id!==csdnId)return
      return '<input id="title" value="'+log.writes[0].title+'"><main>'+log.writes[0].content+'</main>'
    }
    // Isolate the simulated editor's native request and picture methods.
    return '<input class="article-bar__title" placeholder="文章标题"><script>'+
      'const post=(path,body)=>fetch(path,{method:"POST",body}).then(r=>r.json());'+
      'window.csdn={upload:{uploadImg:async({file})=>[await post("/picture",file)]}};'+
      'const load=()=>({A:{request:options=>post("/editor",JSON.stringify(options))}});load.m={58230:true};'+
      'window.webpackChunkcsdnEdit={push:chunk=>chunk[2](load)};</script>'
  },api:({url,method,body})=>{
    assert.equal(method,'POST')
    if(url.pathname==='/picture'){
      const index=body.readUInt32BE(16)-128
      log.uploads.push(index)
      const object=options.collision&&index===1?0:index
      return {json:{data:{data:{imageUrl:'https://i-blog.csdnimg.cn/image-'+object+'.png?fit=full&k='+index+(options.signed?'&token=temporary':'')}}}}
    }
    assert.equal(url.pathname,'/editor')
    const req=JSON.parse(body)
    if(req.method==='POST'){
      assert.equal(new URL(req.url).pathname,'/blog-console-api/v3/mdeditor/saveArticle')
      assert.equal(req.body.status,2)
      assert.equal(req.body.pubStatus,'draft')
      assert.equal(req.body.id,'')
      log.writes.push(req.body)
      return {json:{body:{code:200,data:{id:csdnId}}}}
    }
    assert.equal(req.method,'GET')
    assert.equal(new URL(req.url).pathname,'/blog-console-api/v3/editor/getArticle')
    log.reads.push(req.params.id)
    const saved=log.writes[0]
    return {json:{status:options.limited?429:200,body:{code:200,data:{...saved,id:csdnId,description:saved.Description}}}}
  }}
}

export const jjId='7718663042159003207'
export const zhId='21346273912567'
export function zhihuWriter(log,options={}){
  const edit='/p/'+zhId+'/edit'
  const composer='<input placeholder="文章标题"><div class="public-DraftEditor-content" contenteditable="true"></div>'
  const header='const editor=document.querySelector("[contenteditable]"),input=document.querySelector("input");'
  return {origin:'https://zhuanlan.zhihu.com',pages:url=>{
    if(url.pathname==='/write')return composer+'<script>'+header+
      'editor.addEventListener("paste",async e=>{e.preventDefault();'+
      'const body=document.createElement("template");body.innerHTML=e.clipboardData.getData("text/html");'+
      'const order=[];for(const img of body.content.querySelectorAll("img")){'+
      'const blob=await (await fetch(img.src)).blob();const bitmap=await createImageBitmap(blob);const number=bitmap.width-128;bitmap.close();order.push(number);'+
      'img.src="/image-"+'+(options.aliasUpload?'(number===1?0:number)':'number')+'+".png";'+
      'const group=document.createElement("figure");img.replaceWith(group);'+
      'const label=document.createElement("figcaption");label.textContent="添加图片注释，不超过 140 字（可选）";group.append(img,label)}'+
      'for(const a of body.content.querySelectorAll("a[href]"))a.href="https://link.zhihu.com/?target="+encodeURIComponent(a.href);'+
      'editor.replaceChildren(body.content);history.replaceState(null,"","'+edit+'");'+
      'await fetch("/test-save",{method:"POST",body:JSON.stringify({title:input.value,html:editor.innerHTML,order})})'+
      '})</script>'
    if(url.pathname!==edit||!log.writes.length)return
    const {changedLink,preview,placeholder,swap,lazy}=options
    log.reads.push(zhId)
    const saved=log.writes[0]
    return composer+'<script>'+header+'input.value='+JSON.stringify(saved.title)+';editor.innerHTML='+
      JSON.stringify(saved.html).replaceAll('<','\\u003c')+';'+
      (placeholder?'for(const el of editor.querySelectorAll("figcaption"))el.innerHTML="<span aria-hidden=true>添加图片说明（选填）</span>";':'')+
      (changedLink?'editor.querySelector("a").href="https://example.org/other";':'')+
      (swap?'const [a,b]=editor.querySelectorAll("img");const first=a.src;a.src=b.src;b.src=first;':'')+
      (lazy?'const tail=editor.querySelectorAll("img")[6];const full=tail.src;tail.loading="lazy";'+
        'tail.src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";'+
        'tail.scrollIntoView=()=>{tail.src=full};':'')+
      (preview?'editor.querySelector("img").src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";':'')+
      '</script>'
  },api:({url,method,body})=>{
    assert.equal(method,'POST')
    assert.equal(url.pathname,'/test-save')
    const draft=JSON.parse(body)
    log.uploads.push(...draft.order)
    log.writes.push(draft)
    return {json:{ok:true}}
  }}
}
const imageService='imagex.bytedanceapi.com'
const node='images.bytedtos.com'
const object=i=>'tos-cn-i-73owjymdk6/'+i
export function juejinWriter(log,{repeat=false}={}){
  let step=0
  const ok=data=>({json:{err_no:0,data}})
  return {origin:'https://juejin.cn',apiHosts:['api.juejin.cn',imageService,node],
    pages:url=>{
      if(url.pathname!=='/editor/drafts/'+jjId)return
      log.reads.push(jjId)
      if(!log.writes.length)return
      const draft=log.writes[0]
      return '<header class="editor-header"><input class="title-input"></header><div class="CodeMirror"></div><script>'+
        'const draft='+JSON.stringify({...draft,id:jjId}).replaceAll('<','\\u003c')+';'+
        'document.querySelector("input").value=draft.title;document.querySelector("header").__vue__={post:draft};'+
        'const cm=document.querySelector(".CodeMirror");cm.textContent=draft.mark_content;cm.CodeMirror={getValue:()=>cm.textContent}</script>'
    },api:({url,method,body})=>{
      if(url.hostname===imageService){
        const action=url.searchParams.get('Action')
        if(action==='ApplyImageUpload'){
          const duplicate=repeat&&step===1
          if(duplicate)repeat=false
          const key=String(duplicate?step:++step)
          return {json:{Result:{UploadAddress:{SessionKey:key,StoreInfos:[{Auth:'local',StoreUri:object(key)}],UploadHosts:[node]}}}}
        }
        assert.equal(action,'CommitImageUpload')
        return {json:{Result:{Results:[{Uri:object(url.searchParams.get('SessionKey')),UriStatus:2000}]}}}
      }
      if(url.hostname===node){
        assert.equal(method,'PUT')
        const width=body.readUInt32BE(16)
        const index=width===1280&&body.readUInt32BE(20)===720?'cover':width-128
        assert.equal(url.pathname,'/'+object((index==='cover'?log.uploads.length:index)+1))
        log.uploads.push(index)
        return {status:200}
      }
      if(url.pathname==='/user_api/v1/user/get')return ok({user_id:'7410340213456810311'})
      if(url.pathname==='/imagex/v2/gen_token')return ok({token:{AccessKeyId:'test',SecretAccessKey:'test',SessionToken:'test'}})
      if(url.pathname==='/imagex/v2/get_img_url')return ok({main_url:'https://p3-xt.juejin.cn/'+url.searchParams.get('uri')+'~tplv-image.image?sign=local'})
      assert.equal(method,'POST')
      assert.equal(url.pathname,'/content_api/v1/article_draft/create')
      log.writes.push(JSON.parse(body))
      return ok({draft_id:jjId})
    }}
}
