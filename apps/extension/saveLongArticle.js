// Serialized into the writer tab. Change only temporary image references in
// the editor document. Changing an IMG element would only fix its preview.
export async function saveLongArticle(title,html,repair){
  try{
    if(location.origin!=='https://creator.xiaohongshu.com'||location.pathname!=='/publish/publish')
      throw new Error('小红书已离开长文编辑页')
    const visible=el=>el.getClientRects().length&&!el.disabled
    const input=[...document.querySelectorAll('textarea[aria-label="长文标题"],input[aria-label="长文标题"],textarea[placeholder*="标题"],input[placeholder*="标题"],.title-input input,input.article-title')].find(visible)
    const editor=[...document.querySelectorAll('[aria-label="长文正文"][contenteditable=true],.ProseMirror[contenteditable=true],.tiptap[contenteditable=true]')].find(visible)
    const source=new DOMParser().parseFromString(html,'text/html').body
    const normalize=text=>text.replace(/[\s\u200b\ufeff]+/g,'')
    const clean=el=>{
      const copy=el.cloneNode(true)
      for(const control of copy.querySelectorAll('[role=status],button,[role=button]'))control.remove()
      return copy
    }
    const outline=el=>JSON.stringify([...el.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(n=>[n.tagName,normalize(n.textContent)]))
    const sourceText=normalize(source.textContent),sourceOutline=outline(source)
    const matches=()=>{
      if(!input?.isConnected||input.value!==title||!editor?.isConnected)return false
      const body=clean(editor)
      return normalize(body.textContent)===sourceText&&outline(body)===sourceOutline
    }
    const cleanImages=()=>[...editor.querySelectorAll('img:not(.ProseMirror-separator):not([role=presentation]):not(button img):not([role=status] img):not([aria-hidden=true])')]
    const isLoaded=img=>img.complete&&img.naturalWidth>0&&img.naturalHeight>0
    const pause=()=>new Promise(resolve=>setTimeout(resolve,250))
    if(!matches())throw new Error('小红书标题或正文已变化，停止暂存，请核对草稿箱')
    const images=[...source.querySelectorAll('img')]
    const view=editor.editor?.view||editor.pmViewDesc?.view
    const hasView=view?.dom===editor&&view.state?.doc&&typeof view.dispatch==='function'
    if(repair&&!hasView)throw new Error('未找到小红书原稿的图片节点，未修改草稿，请核对草稿箱')
    if(hasView&&images.length){
      const slots=[]
      let offset=0
      view.state.doc.descendants((node,pos)=>{
        if(node.isText)offset+=normalize(node.text).length
        if(/image|picture|^img$/i.test(node.type.name)&&node.isAtom){
          slots.push({node,pos,offset})
          return false
        }
      })
      if(slots.length!==images.length)throw new Error('小红书图片节点数量不符，停止暂存，请核对草稿箱')
      const tr=view.state.tr
      const displayed=cleanImages()
      for(const [i,{node,pos,offset}] of slots.entries()){
        const before=document.createRange()
        before.selectNodeContents(source)
        before.setEndBefore(images[i])
        if(normalize(before.toString()).length!==offset)
          throw new Error('小红书第 '+(i+1)+' 张图片位置不符，未替换配图，请核对草稿箱')
        const attrs={...node.attrs}
        // A repair must not replace a healthy image that the author may have changed.
        if(repair&&displayed.length===slots.length&&isLoaded(displayed[i]))continue
        const fields=['src','url','originUrl','originalUrl','previewUrl','localUrl','imageUrl','originalSrc']
        const temporary=fields.filter(key=>typeof attrs[key]==='string'&&attrs[key].startsWith('blob:'))
        if(!temporary.length)continue
        const original=images[i].getAttribute('src')
        if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(original))throw new Error('小红书原图不可用，请核对草稿箱')
        const remote=fields.map(key=>attrs[key]).find(value=>typeof value==='string'&&/^https:\/\//i.test(value))
        for(const key of temporary)attrs[key]=remote||original
        tr.setNodeMarkup(pos,undefined,attrs,node.marks)
      }
      if(tr.docChanged)view.dispatch(tr)
    }
    // Do not save a transient node update while a native upload is running.
    let stable=0
    for(let i=0;i<120;i++){
      await pause()
      if(!matches())throw new Error('小红书正文已改变，已停止暂存，请核对草稿箱')
      const save=[...document.querySelectorAll('button,[role=button],.save-btn,.btn,span,div')].find(el=>
        visible(el)&&el.getAttribute('aria-disabled')!=='true'&&!el.closest('button:disabled,[aria-disabled=true]')&&
        (el.matches('button,[role=button]')||!el.children.length)&&/^(暂存离开|保存草稿)$/.test(el.textContent.trim()))
      const busy=[...editor.querySelectorAll('[role=status],[aria-label*="图片加载失败"]')].some(el=>
        visible(el)&&getComputedStyle(el).visibility!=='hidden'&&/上传中|正在上传|正在处理|图片加载失败/.test(el.getAttribute('aria-label')||el.innerText||''))
      const nodes=cleanImages()
      stable=save&&!busy&&nodes.length===images.length&&nodes.every(isLoaded)?stable+1:0
      if(stable<4)continue
      save.click()
      for(let j=0;j<80;j++){
        await pause()
        const card=[...document.querySelectorAll('button,[role=button],.draft-item,.draft-card,[data-draft-id]')].some(el=>
          visible(el)&&((el.innerText||'').split('\n').some(line=>line.trim()===title)||(el.getAttribute('aria-label')||'').startsWith(title+' ')))
        if(card&&(!editor.isConnected||!visible(editor)))return {staged:true}
      }
      throw new Error('小红书已执行暂存，未收到草稿卡片，请核对草稿箱')
    }
    throw new Error('小红书配图未就绪，已停止暂存，请核对草稿箱')
  }catch(error){return {error:error.message||'小红书暂存失败，请核对草稿箱'}}
}
