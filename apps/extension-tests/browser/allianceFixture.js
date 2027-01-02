// A local editor service and its observable replies. No personal profile or
// real platform service is used by this page.
const log=item=>console.log('writer:'+JSON.stringify(item))
const options=window.options
const root=document.querySelector('#writer')
const readyAt=Date.now()+(options.authDelay||0)
const uid=options.changeOnResume&&localStorage.reloading?'another-writer':'local-writer'
const id='0123456789198765432'
const imageHost='https://communityfile-drcn.op.hicloud.com'
const saved=JSON.parse(localStorage.getItem('saved')||'null')
const response=produce=>({subscribe(next,error,complete){
  let closed=false
  Promise.resolve().then(produce).then(reply=>{
    if(closed)return
    next(reply)
    if(!closed)complete()
  },error)
  return {unsubscribe(){closed=true}}
}})
log({opened:true})
const service={
  draftBlogDataAuth(params){
    if(params.blogId||params.tid)throw Error('Must not write the restored form')
    log({saved:params})
    localStorage.setItem('saved',JSON.stringify(params))
    if(options.reloadAfterSave)setTimeout(()=>location.reload(),80)
    return response(()=>({code:0,result:{blogId:id},...(options.saveConflict?{success:false}:{})}))
  },
  getBlogInfoByIDAuth({blogId}){
    log({checked:blogId})
    const original=JSON.parse(localStorage.getItem('saved'))
    const photos=original.pictureList.map(p=>({...p,filePath:p.filePath+'?updated=1'}))
    if(options.swap)[photos[0].filePath,photos[1].filePath]=[photos[1].filePath,photos[0].filePath]
    return response(()=>({code:0,result:{...original,blogId,authorId:uid,status:0,uploadInfoList:photos}}))
  }
}
const editor={
  forumHttpCallService:service,authService:{isLogin:()=>!options.guest&&Date.now()>=readyAt},
  userInfo:{get uid(){return options.guest||Date.now()<readyAt?'':uid}},
  blogDataForm:{value:{title:'保留的未完成原稿'}},draftId:'old-id',
  markdownAuthService:{placeholderToMarked(markdown,images){
    return markdown.replace(/cid:(pic_\d+)/g,(_,key)=>images.find(x=>x.fileName===key)?.filePath||'')
  }},
  getSubmitData(){
    const form=this.blogDataForm.value
    const pictureList=[]
    const mdContent=this.markdownContent.replace(/https:\/\/communityfile-drcn\.op\.hicloud\.com\/image-\d+\.png/g,url=>{
      const fileName='pic_'+(pictureList.length+1)
      pictureList.push({fileName,filePath:url})
      return 'cid:'+fileName
    })
    if(options.navigate)history.replaceState({},'',location.pathname+'?editorType=2&did=445')
    return {title:form.title,summary:form.abstract,blogId:this.draftId,editorType:this.editorType,
      mdContent:options.truncate?mdContent.slice(0,-2):options.reorder?mdContent.replace('cid:pic_1','cid:pic_2'):mdContent,
      content:this.markdownHtml,pictureList,coverPic:this.coverImage?.fileDestUlr}
  }
}
const upload={
  forumHttpCallService:service,myUpload:{},
  fileupload(file){
    return response(async()=>{
      const bitmap=await createImageBitmap(file)
      const index=bitmap.width-128
      bitmap.close()
      log({picked:index})
      if(options.reloadOnSecond&&index===1&&!localStorage.reloading){
        localStorage.reloading='true'
        location.reload()
        return new Promise(()=>{})
      }
      const fileDestUlr=imageHost+'/image-'+(options.repeated&&index===1?0:index)+'.png'
      log({uploaded:index})
      return {status:options.uploadConflict?403:200,body:{result:{resultCode:0,UploadFileRsp:{fileInfoList:[{fileDestUlr}]}}}}
    })
  }
}
const mount=()=>{
  root.innerHTML='<app-blog-create><form><input formcontrolname="title"></form><app-upload></app-upload></app-blog-create>'
  root.__ngContext__=[[editor],[upload]]
  if(options.multiple)root.__ngContext__.push([{...editor,userInfo:{uid:'other'}}])
  if(options.guest)root.innerHTML+='<a href="/login">请先登录</a>'
}
if(options.delay&&!saved)setTimeout(mount,options.delay)
else mount()
