import {withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'

const editor='https://editor.csdn.net/md/'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

// Run inside the site's editor. Use its own request client for a new draft,
// never clear the restored document, switch files or reuse its article ID.
export async function csdnEditor(action,payload){
  if(location.origin!=='https://editor.csdn.net'||!/^\/md\/?$/.test(location.pathname))return {error:'请登录 CSDN'}
  const base='https://bizapi.csdn.net/blog-console-api/v3/'
  const uncertain='CSDN 未确认保存，请核对草稿箱'
  try{
    if(action==='upload'){
      const data=payload.data
      if(!data.startsWith('data:image/'))return {error:'CSDN 图片格式无效'}
      const blob=await (await fetch(data)).blob()
      const ext=blob.type==='image/jpeg'?'jpg':blob.type.split('/')[1]
      const file=new File([blob],'linkgo-'+payload.index+'.'+ext,{type:blob.type})
      const [response]=await window.csdn.upload.uploadImg({appName:'direct_blog',file,imageTemplate:''})
      const src=response?.data?.data?.imageUrl
      if(!src||!/^https:\/\/(?:[\w-]+\.)+csdnimg\.cn\//i.test(src))return {error:'CSDN 未确认第 '+payload.index+' 张图片上传'}
      return {url:src}
    }
    // The Markdown bundle exposes its request client through this module.
    // Fail closed if a new build changes it. No credentials leave the page.
    let client
    const chunks=window.webpackChunkcsdnEdit
    if(chunks&&chunks.push!==Array.prototype.push){
      chunks.push([['linkgo-'+crypto.randomUUID()],{},load=>{
        if(load.m?.[58230])client=load(58230)?.A
      }])
    }
    if(typeof client?.request!=='function')return {error:'CSDN 写作服务未就绪'}
    if(action==='ready'){
      const input=document.querySelector('input.article-bar__title,input[placeholder*="文章标题"]')
      if(!input||payload.upload&&!window.csdn?.upload?.uploadImg)return {error:'CSDN 写作服务未就绪'}
      if(input.maxLength>0&&payload.title.length>input.maxLength)return {error:'标题超过 CSDN 长度限制'}
      return {ready:true}
    }
    if(action==='verify'&&/^[1-9]\d+$/.test(payload.id)){
      const res=await client.request({method:'GET',url:base+'editor/getArticle',withCredentials:true,params:{id:payload.id,model_type:''}})
      const saved=res?.body?.data
      const clean=s=>String(s??'').replace(/\r\n?/g,'\n').trimEnd()
      return {verified:!!saved&&String(saved.article_id??saved.id)===payload.id&&saved.title===payload.title&&
        clean(saved.markdowncontent)===clean(payload.markdown)}
    }
    if(action!=='save')return {error:'CSDN 草稿操作无效'}
    const res=await client.request({method:'POST',url:base+'mdeditor/saveArticle',withCredentials:true,body:{
      id:'',title:payload.title,markdowncontent:payload.markdown,content:payload.html,
      status:2,pubStatus:'draft',source:'pc_mdeditor',is_new:1,not_auto_saved:'1',
      readType:'public',type:'original',tags:'',categories:'',cover_images:[],cover_type:0
    }},false)
    const body=res?.body
    const id=String(body?.data?.id??'')
    if(body?.code===401)return {error:'请登录 CSDN'}
    if(body?.code&&body.code!==200)return {error:'CSDN 拒绝保存草稿：'+String(body.message||body.msg||body.code).slice(0,100)}
    return /^[1-9]\d+$/.test(id)?{id}:{error:uncertain}
  }catch{
    return {error:action==='save'?uncertain:action==='upload'?'CSDN 第 '+payload.index+' 张图片上传失败':'CSDN 写作服务未就绪'}
  }
}

export async function csdnDraft({taskId,title,markdown,html,images},report){
  const key='csdn-draft:'+taskId
  const saved=(await chrome.storage.local.get(key))[key]
  return withDraftTab(editor,async tab=>{
    async function run(action,payload){
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:csdnEditor,args:[action,payload]})
        .catch(()=>[])
      const result=frame?.result
      if(!result||result.error)throw new Error(result?.error||(action==='save'?'CSDN 未确认保存，请核对草稿箱':'CSDN 写作服务未就绪'))
      return result
    }
    report(35,'连接 CSDN 写作服务')
    const embedded=images.filter(({marker})=>markdown.includes(marker)||html.includes(marker))
    let ready=false
    for(let i=0;i<80;i++){
      await sleep(300)
      const page=await chrome.tabs.get(tab.id)
      if(page.pendingUrl||!page.url||page.url==='about:blank')continue
      if(!page.url.startsWith('https://editor.csdn.net/'))throw new Error('请登录 CSDN')
      try{await run('ready',{title,upload:!!embedded.length&&!saved});ready=true;break}
      catch(error){if(error.message!=='CSDN 写作服务未就绪')throw error}
    }
    if(!ready)throw new Error('CSDN 写作服务未就绪')
    const urls=[]
    for(const [i,{marker,source}] of embedded.entries()){
      report(40+Math.floor(40*i/embedded.length),'处理图片 '+(i+1)+'/'+embedded.length)
      const url=saved?.urls?.[i]??(/^https:\/\/(?:[\w-]+\.)+csdnimg\.cn\//i.test(source)?source:
        (await run('upload',{index:i+1,data:await imageData(source)})).url)
      urls.push(url)
      markdown=markdown.replaceAll(marker,()=>url)
      html=html.replaceAll(marker,()=>url.replaceAll('&','&amp;').replaceAll('"','&quot;'))
    }
    markdown=markdown.replace(/\r\n?/g,'\n')
    report(85,'保存 CSDN 草稿')
    const {id}=saved||await run('save',{title,markdown,html})
    if(!saved)await chrome.storage.local.set({[key]:{id,urls}})
    report(96,'核对 CSDN 草稿')
    for(let i=0;i<6;i++){
      await sleep(600)
      if((await run('verify',{id,title,markdown})).verified)return {url:editor+'?articleId='+id}
    }
    throw new Error('CSDN 已返回编号，尚未确认保存内容，请核对草稿箱')
  })
}
