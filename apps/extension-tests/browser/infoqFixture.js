import {Editor} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'

const log=event=>console.log('writer:'+JSON.stringify(event))
if(window.options.needsFrame||window.options.frameSlots)document.addEventListener('visibilitychange',()=>log({visibility:document.visibilityState}))
const saved=JSON.parse(localStorage.getItem('saved')||'null')
if(saved&&window.options.staleProgress){
  const toast=document.createElement('div')
  toast.textContent='正在上传图片 0 / 1'
  document.body.append(toast)
  log({staleProgress:true})
}
if(saved&&window.options.tailChange){
  saved.body=saved.body.replace(/\/image-([23])\.png(?:\?sign=\w+)?/g,(_,i)=>
    '/image-'+(window.options.tailChange==='swap'?5-Number(i):i)+'.png?sign=fresh')
}
if(saved&&window.options.flipped){
  saved.body=saved.body.replace(/\/image-(\d+)\.png/g,(_,i)=>'/image-'+(1-Number(i))+'.png')
}
const title=document.querySelector('input')
title.value=saved?.title||''
if(!saved&&window.options.shell){
  // An initial blank server-rendered form can precede the real Tiptap
  // editor. It must not receive the title or the body.
  const stub=document.querySelector('main')
  stub.innerHTML='<div class="ProseMirror" contenteditable="true"><p></p></div>'
  const original=title.cloneNode(true)
  original.oninput=()=>log({stub:true})
  stub.firstChild.onpaste=()=>log({stub:true})
  title.replaceWith(original)
  setTimeout(()=>{
    original.replaceWith(title)
    stub.replaceChildren()
    mount()
  },1400)
}else mount()

function mount(){
  const editor=new Editor({
    element:document.querySelector('main'),
    extensions:[StarterKit,(window.options.lazySlot===undefined?Image:Image.extend({
      addAttributes(){return {...this.parent(),'data-original':{default:null}}}
    })).configure({inline:!!window.options.inline})],
    content:saved?.body||'<p></p>',
    editorProps:{handlePaste(view,event){
      const file=event.clipboardData?.files?.[0]
      if(!file)return false
      const inlinePreview=window.options.dataPreviewSlot!==undefined&&file.name==='article-'+(window.options.dataPreviewSlot+1)+'.png'
      const src=inlinePreview?'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=':URL.createObjectURL(file)
      const lazy=file.name==='article-'+(window.options.lazySlot+1)+'.png'
      const preview=view.state.schema.nodes.image.create({src,...(lazy?{'data-original':location.origin+'/pending.png'}:{})})
      view.dispatch(view.state.tr.replaceSelectionWith(preview))
      createImageBitmap(file).then(bitmap=>{
        const index=bitmap.width-128
        bitmap.close()
        log({upload:index,hidden:document.hidden})
        function finish(){
          view.state.doc.descendants((node,pos)=>{
            if(node.attrs.src!==src)return
            const uploaded=window.options.aliasUpload===index?0:index
            view.dispatch(view.state.tr.setNodeMarkup(pos,undefined,{src:location.origin+'/image-'+uploaded+'.png'}))
            if(!inlinePreview)URL.revokeObjectURL(src)
          })
          log({replaced:index,hidden:document.hidden})
          if(window.options.aliasUpload!==undefined){
            // The editor autosaves before the explicit save action.
            localStorage.setItem('saved',JSON.stringify({title:title.value,body:editor.getHTML()}))
          }
          if((!saved&&window.options.interruptAt===index)||window.options.interruptSlots?.includes(index)){
            const article={title:title.value,body:editor.getHTML()}
            localStorage.setItem('saved',JSON.stringify(article))
            log({autosave:article.body})
            // An autosave can outlive the JS context which was handling
            // the paste. Recreate the document before the callback returns.
            location.reload()
          }
        }
        if(lazy||window.options.viewportSlots?.includes(index)){
          const pending=[...view.dom.querySelectorAll('img')].find(img=>img.src===src)
          pending.scrollIntoView=()=>{
            log({visited:index})
            setTimeout(finish,120)
          }
        }else if(window.options.needsFrame||window.options.needsFrameAt===index||window.options.frameSlots?.includes(index)){
          let timer
          const frame=requestAnimationFrame(()=>{clearTimeout(timer);finish()})
          if(window.options.fallback)timer=setTimeout(()=>{cancelAnimationFrame(frame);finish()},24000)
        }
        else setTimeout(finish,window.options.delayedSlot===index?4500:window.options.uploadTime||120)
      })
      return true
    }}
  })
  log({opened:saved?.body||'',hidden:document.hidden})
  const button=document.querySelector('button')
  if(window.options.nestedAction)button.innerHTML='<span class="btn">保存草稿</span>'
  button.onclick=()=>{
    const draft={title:title.value,body:editor.getHTML()}
    if(window.options.rewrite){
      // The service may sign images again at readback. A swapped adjacent
      // pair still has exactly the same text offsets and image count.
      let i=0
      draft.body=draft.body.replace(/\/image-(\d+)\.png/g,(_,n)=>{
        if(window.options.rewrite==='collapse')return '/image-0.png?ticket=shared'
        if(window.options.rewrite==='partialCollapse'&&n==='1')return '/image-0.png?ticket=fresh1'
        const index=window.options.rewrite==='swap'?1-Number(n):Number(n)
        return '/image-'+index+'.png?ticket=fresh'+(++i)
      })
    }
    localStorage.setItem('saved',JSON.stringify(draft))
    log({saved:draft.body})
  }
}
