// Runs in the isolated world of a specific saved news article. No publish action.
export async function coverInEditor({id,title,data,fillOnly=false}){
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const clean=value=>String(value??'').replace(/[\s\u200b\ufeff]+/g,'')
  const checkPage=()=>{
    const url=new URL(location.href)
    if(url.origin!=='https://baijiahao.baidu.com'||url.pathname!=='/builder/rc/edit'||
      url.searchParams.get('article_id')!==id||url.searchParams.get('type')!=='news')throw new Error('已离开指定的百家号草稿')
  }
  const visible=el=>el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden'&&!el.closest('[aria-hidden=true]')
  const find=(root,selector,re)=>[...root.querySelectorAll(selector)].find(el=>visible(el)&&!el.disabled&&re.test(clean(el.innerText||el.textContent)))
  const waitFor=async(probe,reason,attempts=40)=>{
    const deadline=Date.now()+attempts*400
    do{
      checkPage()
      const result=probe()
      if(result)return result
      await wait(350)
    }while(Date.now()<deadline)
    throw new Error(reason)
  }
  const titleMatches=()=>[...document.querySelectorAll('[data-testid="news-title-input"],[data-lexical-editor=true],[contenteditable],input,textarea,[role=textbox]')]
    .some(el=>[el.value,el.textContent,el.innerText].some(v=>clean(v)===clean(title)))
  const outside='[role=dialog],.cheetah-modal,[contenteditable=true],.cheetah-drawer'
  const single=()=>find(document,'label,[role=radio],span',/^(单图|单张)$/)?.closest('label,[role=radio]')||
    find(document,'span',/^单图$/)
  // Scope all reads to the form row containing the single/triple controls.
  // The editor, media picker and recommendations also contain cover images.
  function coverRow(){
    let node=single()?.parentElement
    for(;node&&node!==document.body;node=node.parentElement){
      const text=clean(node.textContent)
      if(/活动投稿|智能创作/.test(text))break
      if(/三图/.test(text)&&/选择封面|优质封面|查看封面展示页|更换|设置封面/.test(text))return node
    }
  }
  function slot(row=coverRow()){
    if(!row)return
    const matches=[...row.querySelectorAll('div,span,button,label')].filter(el=>
      visible(el)&&clean(el.innerText||el.textContent)==='选择封面'&&!el.closest(outside))
    return matches.reverse().find(el=>el.getBoundingClientRect().width>100&&el.getBoundingClientRect().width<400)??matches[0]
  }
  function preview(){
    const row=coverRow()
    if(!row||slot(row))return
    for(const img of row.querySelectorAll('*')){
      if(img.closest(outside)||!visible(img))continue
      const rect=img.getBoundingClientRect()
      if(rect.width<65||rect.height<40||rect.width>450||rect.height>360)continue
      const src=img.currentSrc||img.src||getComputedStyle(img).backgroundImage?.match(/url\(["']?([^"')]+)/)?.[1]
      if(src&&/^https:\/\//.test(src)&&!/(?:placeholder|default[-_]cover|\.svg\b)/i.test(src))return src
    }
  }
  function saveButton(){
    const action=/^(保存草稿|存为草稿|存草稿|存入草稿箱|保存至草稿箱|保存到草稿箱|存草稿箱)([（(]?(Ctrl|Command|⌘)\+?S[)）]?)?$/i
    for(const node of document.querySelectorAll('button,[role=button],a,span,div,input[type=button]')){
      if(node.closest(outside)||![node.value,node.textContent,node.getAttribute('aria-label'),node.title].some(v=>action.test(clean(v))))continue
      const button=node.closest('button,[role=button],a')||node
      if(!visible(button)||button.disabled||button.getAttribute('aria-disabled')==='true'||/发布|预览/.test(button.textContent))continue
      let bar=button.parentElement
      for(let i=0;bar&&i<6&&bar!==document.body;i++,bar=bar.parentElement){
        const text=clean(bar.innerText||bar.textContent)
        if(text.length<250&&text.includes('预览')&&text.includes('发布'))return button
        if(button.closest('[role=menu]')&&button.closest('[role=menuitem]')&&action.test(clean(button.textContent)))return button
      }
    }
  }
  try{
    checkPage()
    await waitFor(titleMatches,'请先打开原草稿，待标题加载后再补封面',100)
    const field=await waitFor(coverRow,'没有找到百家号单图封面入口')
    field.scrollIntoView?.({block:'center',behavior:'instant'})
    if(!data){
      const src=await waitFor(preview,'未在独立封面栏读到图片',43).catch(error=>{
        if(error.message==='未在独立封面栏读到图片'&&slot())throw new Error('单图栏仍显示选择封面')
        throw error
      })
      return {src}
    }
    if(!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(data))throw new Error('请选择 PNG、JPG、WebP 或 GIF 封面')
    const blob=await (await fetch(data)).blob()
    // The title may hydrate first. Do not replace an existing user cover.
    await wait(1500)
    if(preview())return {existing:true,src:preview()}
    if(document.querySelector('[role=dialog][aria-modal=true]'))throw new Error('请先关闭编辑器里的弹窗')
    const radio=single()
    if(radio&&!radio.querySelector('input:checked')&&radio.getAttribute('aria-checked')!=='true')radio.click()
    const pick=await waitFor(()=>slot(),'没有找到空的单图封面栏',12)
    if(preview())return {existing:true,src:preview()}
    if(!titleMatches())throw new Error('草稿标题已更改，已停止补封面')
    const dialogs=()=>[...document.querySelectorAll('[role=dialog],.cheetah-modal,.cheetah-drawer,[aria-modal=true]')].filter(visible)
    const coverDialog=()=>dialogs().find(el=>/本地上传|AI封面|AI封图|选择封面|本地图片|上传图片/.test(el.textContent))
    pick.scrollIntoView({block:'center',behavior:'instant'})
    const leaf=[...pick.querySelectorAll('*')].reverse().find(el=>clean(el.textContent)==='选择封面')||pick
    leaf.click()
    const modal=await waitFor(coverDialog,'没有打开封面选择框',16)
    const tab=find(modal,'[role=tab]',/^本地上传$/)||find(modal,'button,span,div',/^本地上传$/)
    tab?.click()
    const thumbs=()=>[...modal.querySelectorAll('img')].filter(el=>visible(el)&&el.naturalWidth>60&&el.width>30&&/^https:\/\//.test(el.src))
    const previous=new Set(thumbs().map(img=>img.src))
    const input=await waitFor(()=>[...modal.querySelectorAll('input[type=file]')].find(el=>!el.disabled&&/image|png|jpg|jpeg/i.test(el.accept)),'封面窗口未提供图片上传控件',15)
    const files=new DataTransfer()
    files.items.add(new File([blob],'linkgo-cover.'+blob.type.split('/')[1],{type:blob.type}))
    input.files=files.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
    let cropped=false,readySince=0
    const selectedButton=()=>[...modal.querySelectorAll('button')].reverse().find(el=>visible(el)&&!el.disabled&&
      el.getAttribute('aria-disabled')!=='true'&&!/disabled|loading/i.test(el.className)&&/^(确定|确认)[(（]1[)）]$/.test(clean(el.textContent)))
    const confirm=await waitFor(()=>{
      const crop=dialogs().find(el=>el!==modal&&/裁剪|编辑图片/.test(el.innerText))
      if(crop){
        const done=find(crop,'button',/^(确认|确定|完成)$/)
        if(!cropped&&done){cropped=true;done.click()}
        return
      }
      const button=selectedButton()
      if(!button){readySince=0;return}
      if(!readySince)readySince=Date.now()
      // The picker enables "确定 (1)" during local preview, before upload finishes.
      const uploaded=thumbs().some(img=>!previous.has(img.src))
      if(Date.now()-readySince>(uploaded?1200:4500))return button
    },'百家号没有确认选中一张封面图',75)
    confirm.click()
    let cropConfirmed=false,reconfirmed=false
    const confirmedAt=Date.now()
    const src=await waitFor(()=>{
      const crop=dialogs().find(el=>/裁剪|编辑图片|调整封面|封面设置/.test(el.innerText)&&!selectedButton())
      if(crop&&!cropConfirmed){
        const done=find(crop,'button',/^(确认|确定|完成|保存)$/)
        if(done){cropConfirmed=true;done.click()}
        return
      }
      if(!visible(modal)||!slot())return preview()
      if(!reconfirmed&&Date.now()-confirmedAt>4200&&selectedButton()){
        reconfirmed=true
        selectedButton().click()
      }
    },'封面选择后没有出现预览',35).catch(error=>{
      if(visible(modal)){
        const reason=find(modal,'[role=alert],[class*=error],[class*=warning]',/尺寸|上传失败|不符合|清晰度|大小|比例|像素/)?.innerText
        if(reason)throw new Error(reason.slice(0,65))
        if(selectedButton())throw new Error('封面已选中，但百家号未完成确认')
        throw new Error('百家号还未完成封面裁剪或确认')
      }
      if(slot())throw new Error('百家号未接受所选封面，请检查图片尺寸')
      throw error
    })
    checkPage()
    if(!titleMatches())throw new Error('标题已更改，已停止保存')
    await wait(1500)
    // If the site did not retain a cover, leave the visible editor populated.
    // A second save here may reset that form or take the author out of it.
    if(fillOnly){
      checkPage()
      if(!titleMatches()||!preview()||dialogs().length)throw new Error('未确认当前编辑页已显示封面')
      return {src:preview(),filled:true}
    }
    // Compact layouts may keep the draft action inside a footer overflow
    // menu. Only expand a labelled More control next to preview/publish.
    if(!saveButton()){
      const more=Array.from(document.querySelectorAll('button,[role=button]')).find(el=>{
        if(!visible(el)||el.disabled||el.closest(outside))return false
        const text=clean(el.parentElement?.parentElement?.textContent)
        return text.length<220&&text.includes('预览')&&text.includes('发布')&&
          [el.textContent,el.title,el.getAttribute('aria-label')].some(s=>/^(更多|更多操作)$/.test(clean(s)))
      })
      if(more&&!/发布|预览/.test(more.textContent))more.click()
    }
    const save=await waitFor(saveButton,'未找到存草稿按钮',32).catch(error=>{
      if(error.message!=='未找到存草稿按钮')throw error
      const nodes=Array.from(document.querySelectorAll('button,[role=button],a,span,div')).filter(node=>
        /^(存草稿|保存草稿|存为草稿)$/.test(clean(node.textContent))&&!node.closest('[contenteditable=true]'))
      const reason=!nodes.length?'当前布局无存草稿按钮':nodes.every(el=>!visible(el))?'当前布局隐藏了存草稿按钮':
        nodes.some(el=>el.closest('[disabled],[aria-disabled=true]'))?'存草稿按钮仍不可用':'未识别到安全的存草稿入口'
      throw new Error('已选择单图，'+reason)
    })
    checkPage()
    if(!titleMatches()||dialogs().length)throw new Error('编辑页仍有弹窗或标题已改变，已停止保存')
    if(!preview())throw new Error('保存前单图封面已消失')
    save.click()
    // Only watch the editor's own notifications. A toast by itself does
    // not prove that the cover will exist on the next visit.
    const notice=await waitFor(()=>find(document,
      '[role=alert],[role=status],.cheetah-message-notice,[class*="toast"],[class*="message-content"]',
      /保存成功|草稿已保存|已存入草稿|已保存至草稿|存草稿成功|保存失败|保存出错|存稿失败|请稍后重试/),
      '等待存稿响应',24).catch(()=>null)
    const status=clean(notice?.innerText||notice?.textContent)
    if(/失败|出错|重试/.test(status))throw new Error('百家号提示存草稿失败，请稍后重试')
    return {src,saveClicked:true,saveAcknowledged:!!notice}
  }catch(error){return {error:error.message}}
}
