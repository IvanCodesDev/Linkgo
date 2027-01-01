import {EditorView} from '@codemirror/view'

const log=item=>console.log('writer:'+JSON.stringify(item))
const {options}=window
const saved=new URL(location.href).searchParams.has('draftId')?JSON.parse(localStorage.getItem('saved')||'null'):null
const title=document.querySelector('#title'),picker=document.querySelector('.toolbar input')
const excerpt=document.querySelector('textarea[placeholder="文章简介"]')
const save=document.querySelector('.save'),account=document.querySelector('header a')
const original=location.pathname
const address=original+'?draftId=first_7'
let view
const mount=doc=>{
  if(view)view.destroy()
  document.querySelector('main').replaceChildren()
  view=new EditorView({
    doc,parent:document.querySelector('main'),
    extensions:[EditorView.domEventHandlers({
      paste(event){
        const file=event.clipboardData?.files[0]
        if(!file)return false
        receive(file,'paste')
        return true
      },
      drop(event){
        const file=event.dataTransfer?.files[0]
        if(!file)return false
        receive(file,'drop')
        return true
      }
    })]
  })
}
const write=insert=>view.dispatch({changes:{from:0,to:view.state.doc.length,insert}})
title.value=saved?.title||''
if(excerpt)excerpt.value=saved?.excerpt||''
mount(saved?.markdown||'')
log({opened:saved})
const onPick=()=>receive(picker.files[0],'picker')
if(options.interrupt==='input')picker.oninput=onPick
else picker.onchange=onPick
async function receive(file,via){
  const image=await createImageBitmap(file)
  const index=image.width-128
  image.close()
  log({picked:index,via})
  if(index===4&&options.suspended&&!localStorage.suspended){
    localStorage.suspended='yes'
    // The editor can finish inserting the asset while the extension's next
    // in-page poll is throttled past the independent worker deadline.
    const schedule=window.setTimeout.bind(window)
    window.setTimeout=(fn,ms,...args)=>schedule(fn,ms===250?180000:ms,...args)
    if(options.suspended==='pending')return
  }
  if(index===1&&via==='picker'&&options.interrupt!=='input'&&options.interrupt&&!localStorage.interrupted){
    localStorage.interrupted='yes'
    if(options.interrupt==='reload')location.reload()
    if(options.interrupt==='remount')mount('')
    if(options.interrupt!=='remount')return
  }
  const alt='!['+file.name+']'
  const stale=options.stale&&index===1&&(options.permanent||via==='picker')
  const uri=options.stale?'https://developer-private-123.cos.ap-guangzhou.myqcloud.com/column/article/image-'+
    (stale?0:index)+'.png?q-signature=signature'+index:location.origin+'/image-'+index+'.png'
  write(alt+'(blob:placeholder)')
  setTimeout(()=>{
    write(alt+'('+uri+')')
    log({uploaded:index})
  },180)
}
title.oninput=()=>{
  log({titleInput:true})
  if(options.restoreOnTitle){
    write('恢复的本地草稿')
    log({restored:true})
  }
  setTimeout(()=>{
    if(options.redirect){
      history.replaceState(null,'',original+'?draftId=old_1')
      log({redirected:true})
    }
    if(options.switchAccount){
      account.href='/developer/user/88'
      log({switched:true})
    }
    save.disabled=false
  },180)
}
document.querySelectorAll('input[placeholder]').forEach(node=>{
  if(node!==title)node.oninput=()=>log({titleInput:true,wrongInput:true})
})
save.onclick=()=>{
  const article={title:title.value,markdown:view.state.doc.toString(),...(excerpt?{excerpt:excerpt.value}:{})}
  log({saved:article,as:account.pathname,at:location.search})
  localStorage.setItem('saved',JSON.stringify(article))
  if(options.linkOnly){
    const link=document.createElement('a')
    link.textContent=article.title
    link.href=address
    document.body.append(link)
    return
  }
  history.replaceState(null,'',address)
}
document.querySelector('.publish').onclick=()=>{throw Error('Publish must never be clicked')}
