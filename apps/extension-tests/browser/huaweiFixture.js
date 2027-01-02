import {EditorView} from '@codemirror/view'

const log=event=>console.log('writer:'+JSON.stringify(event))
const saved=JSON.parse(localStorage.getItem('saved')||'null')
const field=selector=>document.querySelector(selector)
const {options}=window
const phase=options.mode
const author=document.createElement('header')
author.innerHTML='<button class="user-dropdown" data-user-id="writer_123">我的账号</button>'
document.body.append(author)
if(options.switch&&localStorage.interrupted&&!localStorage.switched){
  localStorage.switched='1'
  author.firstChild.dataset.userId='writer_789'
}
let title=field('.title-input')
const summary=field('textarea')
function remountTitle(){
  const next=title.cloneNode(true)
  title.replaceWith(next)
  title=next
  log({remount:true})
}
const preview=field('.cherry-previewer')
if(options.stale)preview.innerHTML='<p>旧的临时图片预览</p>'
const cover=field('.cover-preview')
title.value=saved?.title||''
summary.value=saved?.excerpt||''
function showCover(src){
  const image=new Image()
  image.src=src
  cover.replaceChildren(image)
}
if(saved?.cover)showCover(saved.cover)
if(!saved&&phase==='duplicate form'){
  document.body.append(field('.editor-card').cloneNode(true))
}
async function upload(file,method){
  const bitmap=await createImageBitmap(file)
  const index=bitmap.width-128
  bitmap.close()
  if(phase==='freeze fifth'&&index===4&&!localStorage.fifthAttempt){
    localStorage.fifthAttempt='1'
    await fetch('/fifth',{method:'POST'})
    throw Error('Unexpected fifth upload response')
  }
  log({upload:index,method})
  if(phase==='interrupted'&&!localStorage.interrupted){
    if(options.temporary&&index===0)return location.origin+'/image-0.png#token=temporary'
    if(index===2){
      localStorage.interrupted='1'
      if(options.collision)return location.origin+'/image-0.png'
      document.body.insertAdjacentHTML('beforeend','<div class="el-message--error">上传失败</div>')
    }
  }
  if(phase==='different owner'&&index===0)author.firstChild.dataset.userId='writer_789'
  if(phase==='duplicate image')return location.origin+'/image-0.png?signature='+index
  if(phase==='expired')return location.origin+'/image-'+index+'.png?Expires=1500000000'
  return location.origin+'/image-'+index+'.png'
}

let timer
new EditorView({
  doc:saved?.markdown||'',parent:field('.md-editor'),
  extensions:[
    EditorView.domEventHandlers({paste(event,view){
      const file=event.clipboardData?.files[0]
      if(!file)return false
      const write=insert=>view.dispatch({changes:{from:0,to:view.state.doc.length,insert}})
      write('!['+file.name+'](blob:uploading)')
      if(phase==='late picker'||phase==='frozen preview'){
        log({stuck:true})
        return true
      }
      upload(file,'paste').then(src=>setTimeout(()=>{
        write(window.options.sized?"!["+file.name+"#120px#auto#center](<"+src+"> '说明')":'!['+file.name+'#120px#100px]('+src+')')
        if(phase==='mirror'&&src.endsWith('/image-0.png'))showCover(src)
        if(phase==='unrelated cover')showCover(location.origin+'/image-5.png')
      },250))
      return true
    }}),
    EditorView.updateListener.of(update=>{
      if(!update.docChanged)return
      clearTimeout(timer)
      const value=update.state.doc.toString()
      timer=setTimeout(()=>{
        preview.textContent=value
        if(phase==='locked'&&value.startsWith('##'))summary.readOnly=true
        if(options.changeTitle&&value.startsWith('##'))title.value='用户重新输入的标题'
      },options.renderDelay||150)
    })
  ]
})
log({opened:saved})
if(saved&&phase==='changed after mount'){
  setTimeout(()=>{title.value='其他稿件';log({stale:true})},750)
}
field('.cover-remove').onclick=()=>cover.replaceChildren()
const input=field('input[type=file]')
if(!saved&&phase==='late picker'){
  input.disabled=true
  setTimeout(()=>{input.disabled=false;log({available:true})},3400)
}
if(!saved&&phase==='remount before upload'){
  input.disabled=true
  setTimeout(()=>{remountTitle();input.disabled=false;log({available:true})},3400)
}
if(!saved&&phase==='duplicate picker'){
  const copy=input.cloneNode(true)
  copy.onchange=()=>log({unexpected:true})
  input.after(copy)
}
if(!saved&&phase==='duplicate remove'){
  const button=field('.cover-remove')
  const other=button.cloneNode(true)
  other.onclick=()=>log({unexpected:true})
  button.after(other)
}
if(options.paste)input.remove()
input.onchange=async()=>{
  const file=input.files[0]
  const src=URL.createObjectURL(file)
  showCover(src)
  const url=await upload(file,'picker')
  if(phase==='remount after upload')remountTitle()
  if(phase==='paused preview')return
  setTimeout(()=>{showCover(url);URL.revokeObjectURL(src)},200)
}
field('.save').onclick=()=>{
  const article={title:title.value,excerpt:summary.value,markdown:preview.textContent,cover:cover.querySelector('img')?.src||''}
  log({saved:article})
  localStorage.setItem('saved',JSON.stringify(article))
  if(phase==='navigate')location.replace('/creator/post?id=891&type=article')
  else if(phase==='duplicate id')history.replaceState(null,'',location.href+'&id=891&id=892')
  else history.replaceState(null,'',location.href+'&id=891')
}
field('.publish').onclick=()=>{throw Error('Publish must never be clicked')}
