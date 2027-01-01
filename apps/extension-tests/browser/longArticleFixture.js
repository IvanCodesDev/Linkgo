import {Editor} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'

const options=window.options
const log=event=>console.log('writer:'+JSON.stringify(event))
const old=JSON.parse(localStorage.getItem('draft')||'null')
function gallery(draft){
  document.body.innerHTML='<button class="draft-card" data-draft-id="331"><span></span><span>编辑</span></button>'
  const card=document.querySelector('.draft-card')
  card.setAttribute('aria-label',draft.title+' 编辑')
  card.querySelector('span').textContent=draft.title
  card.onclick=()=>write(draft)
  if(options.copies)document.body.append(card.cloneNode(true))
}
function write(draft){
  document.body.innerHTML='<input aria-label="长文标题" maxlength="64"><main></main><button class="save-btn">暂存离开</button>'
  const title=document.querySelector('input')
  title.value=draft?.title||''
  if(options.lockTitle)title.oninput=()=>{title.readOnly=true;log({locked:true})}
  if(options.dualTitle)title.after(title.cloneNode(true))
  const save=document.querySelector('.save-btn')
  if(options.nested)save.innerHTML='<span class="btn">暂存离开</span>'
  if(options.dualSave){
    const other=save.cloneNode(true)
    other.onclick=()=>log({unexpected:true})
    save.after(other)
  }
  if(options.wrongSave)save.setAttribute('aria-label','发布长文')
  let html=draft?.body||'<p></p>'
  if(draft&&options.swap)html=html.replace(/image-([01])/g,(_,i)=>'image-'+(1-Number(i)))
  if(draft&&options.hideTail)html=html.replace('结束段落','')
  if(draft)html=html.replaceAll('.png?sign=old','.png?sign=new')
  const editor=new Editor({
    element:document.querySelector('main'),
    extensions:[StarterKit,Image.configure({inline:true,allowBase64:true})],
    content:html,
    editorProps:{handlePaste(view,event){
      const file=event.clipboardData?.files?.[0]
      if(!file){
        const markup=event.clipboardData?.getData('text/html')
        if(!markup)return false
        editor.commands.setContent(markup)
        log({body:true})
        return true
      }
      const tmp=URL.createObjectURL(file)
      const image=view.state.schema.nodes.image.create({src:tmp})
      const sel=document.getSelection()
      const pos=view.posAtDOM(sel.anchorNode,sel.anchorOffset)
      view.dispatch(view.state.tr.insert(pos,image))
      createImageBitmap(file).then(async bitmap=>{
        const n=bitmap.width-128
        bitmap.close()
        log({upload:n})
        const r=await fetch('/test-upload/'+n,{method:'POST'})
        const {url}=await r.json()
        view.state.doc.descendants((node,p)=>{
          if(node.attrs.src!==tmp)return
          view.dispatch(view.state.tr.setNodeMarkup(p,undefined,{src:url}))
          URL.revokeObjectURL(tmp)
        })
      })
      return true
    }}
  })
  if(draft)log({read:editor.getHTML()})
  document.querySelector('.save-btn').onclick=()=>{
    const entry={body:editor.getHTML(),title:title.value}
    localStorage.setItem('draft',JSON.stringify(entry))
    log({save:entry.body,title:entry.title})
    editor.destroy()
    gallery(entry)
  }
}
if(old||options.existing)gallery(old||options.existing)
else if(options.prefill)write(options.prefill)
else{
  document.body.innerHTML='<button>新建长文</button>'
  document.querySelector('button').onclick=()=>write(null)
}
