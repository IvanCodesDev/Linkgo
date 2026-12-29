(()=>{
  const style=new CSSStyleSheet()
  style.replaceSync(`
:host{all:initial;color:#1b2530;font:14px/1.5 "Microsoft YaHei","PingFang SC","Segoe UI",sans-serif;--action-blue:#00bbff;--action-rim:#9de6fe}
*{box-sizing:border-box}button,input,textarea{font:inherit;color:inherit;background:transparent;outline:none;border:0;margin:0;padding:0}
button{cursor:pointer;display:flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap}
button:focus-visible,input[type=checkbox]:focus-visible{outline:1px dashed #8194a3;outline-offset:2px}
button:disabled{opacity:.48;cursor:default}
.trigger{font:650 14px/1 "Segoe UI",sans-serif;letter-spacing:-.3px;height:30px;padding:0 8px;gap:5px;color:inherit}
.sheet{display:flex;flex-direction:column;width:min(314px,calc(100vw - 24px));max-height:inherit;background:radial-gradient(ellipse 70% 65px at 50% 105%,#d4f1ff,transparent),white;border-radius:18px;box-shadow:0 6px 26px #20344c1a,0 1px 4px #152f4820;padding:19px;overflow:auto;overscroll-behavior:contain}
.menu{width:min(202px,calc(100vw - 24px));padding:7px 14px;border-radius:13px}
.menu button{justify-content:flex-start;gap:11px;padding:0 3px;min-height:39px}
.menu button:last-of-type{border-top:1px solid #e7eef4;margin-top:4px;padding-top:4px}
.menu button svg:nth-of-type(2){margin-left:auto}
header,.row,.meta{display:flex;align-items:center;gap:10px}
header{font-size:16px;font-weight:600;margin-bottom:15px}
header button:last-child,.row button,.meta span:last-child{margin-left:auto}
header button{width:22px;height:24px}
.search{display:flex;align-items:center;gap:6px;font-size:13px;border-radius:18px;border:1px solid #d8e5f3;padding:0 10px;height:32px;flex:none;color:#697889}
.search input{width:100%;color:#1b2530;min-width:0}
.list{overflow:auto;overscroll-behavior:contain;min-height:74px;max-height:min(259px,40vh);margin:10px 0;scrollbar-width:thin;scrollbar-color:#c5d5e5 transparent}
.row{font-size:14px;min-height:37px;gap:11px}
label.row{cursor:pointer}
.row img{object-fit:contain;width:18px;height:18px}
input[type=checkbox]{appearance:none;width:15px;height:15px;flex:none;border:1px solid #bfccd8;border-radius:4px;background:white;display:grid;place-items:center}
input:checked{color:white;background:var(--action-blue);border-color:var(--action-rim);box-shadow:inset 0 0 2px var(--action-rim)}
input:checked:after{content:"";width:7px;height:4px;border-left:2px solid white;border-bottom:2px solid white;transform:translateY(-1px) rotate(-45deg)}
.primary{flex:none;width:100%;height:38px;border-radius:20px;font-weight:600;margin-top:14px;color:white;border:1px solid var(--action-rim);background:var(--action-blue);box-shadow:inset 0 0 3px 1px var(--action-rim),inset 0 0 5px 2px #00d2ff}
small,.meta,.note{font-size:12px;color:#697889}
textarea{margin-top:8px;width:100%;resize:none;border:1px solid #d8e5f3;border-radius:9px;padding:7px;font-size:13px}
.note{margin-top:8px;overflow-wrap:anywhere}
.note:empty{display:none}
h3{font-size:15px;line-height:1.5;margin:0 0 10px;overflow-wrap:anywhere}
.track{border-radius:4px;background:#e7f1fa;margin:9px 0;height:4px;flex:none}
.track div{height:4px;border-radius:4px;background:var(--action-blue);transition:width .2s}
.result{min-height:47px;border-bottom:1px solid #edf2f6;gap:8px;font-size:13px}
.result small{margin-left:auto}
.link{color:#2869a4;font-size:13px}
.options,.cover{display:flex;align-items:center;gap:9px;min-height:32px}
.options{justify-content:space-between;border-top:1px solid #e7eef4;padding-top:9px}
.cover img{height:36px;width:63px;object-fit:cover;border-radius:6px}
.cover .link:last-child:not(:first-child){color:#697889}
.footer{margin-top:16px}
header{cursor:grab;touch-action:none;user-select:none}
header:active{cursor:grabbing}
.picker{width:min(434px,calc(100vw - 24px))}
.picker .list,.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,178px),1fr));gap:2px 8px;align-content:start}
.picker .row{font-size:13px;gap:7px}
.tools{display:flex;gap:12px;justify-content:flex-end;margin-bottom:8px}
.options,.cover{flex-wrap:wrap}
.gallery{grid-template-columns:repeat(auto-fill,minmax(72px,1fr));max-height:124px;overflow:auto;gap:7px;flex:none}
.gallery:not(:empty){margin-top:8px}
.gallery img{width:100%;height:55px;object-fit:cover;border-radius:7px}
.sheet.dark{color:#e1e5e9;background:radial-gradient(ellipse 70% 65px at 50% 105%,#14415c,transparent),#242526}
.dark .link{color:#70d8ff}
.dark .search,.dark textarea,.dark .options,.dark .result,.dark.menu button:last-of-type{border-color:#484b50}
.dark .search input{color:inherit}
.dark small,.dark .meta,.dark .note,.dark .search,.dark .cover .link:last-child:not(:first-child){color:#bcc4cd}
.dark input[type=checkbox]:not(:checked){background:transparent;border-color:#70777e}
.dark .row img[data-id=x],.dark .row img[data-id=notion]{filter:invert(1)}
[hidden]{display:none}
`.trim())
  function el(tag,cls,text){
    const node=document.createElement(tag)
    if(cls)node.className=cls
    if(text)node.textContent=text
    return node
  }
  const paths={
    send:'M21 3 10 14m11-11-7 18-4-7-7-4Z',import:'M12 2v13m-5-5 5 5 5-5M4 13v7h16v-7',
    history:'M3 4v6h6M3 10a9 9 0 1 1 1 7m8-10v6l3 2',
    picture:'M3 4h18v16H3ZM3 17l5-5 4 4 4-6 5 6M10 8a1.4 1.4 0 1 1-2.8 0A1.4 1.4 0 1 1 10 8Z',
    text:'M4 5h16M4 11h16M4 17h10',
    right:'m9 6 6 6-6 6',back:'m15 6-6 6 6 6',close:'M5 5l14 14M5 19 19 5',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6'
  }
  function icon(name,size=17){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    for(const [k,v] of Object.entries({width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.75,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true}))svg.setAttribute(k,v)
    const path=(d,fill)=>{
      const p=document.createElementNS(svg.namespaceURI,'path')
      p.setAttribute('d',d)
      if(fill){p.setAttribute('fill',fill);p.setAttribute('stroke','none')}
      svg.append(p)
    }
    if(name==='logo'){
      path('M1 2h7v10q0 5 5 5h10v6H11Q1 23 1 13Z','currentColor')
      path('M13 2h10v10h-4V9l-6 6-3-3 6-6h-3Z','#898989')
    }else path(paths[name])
    return svg
  }
  const host=el('div'),floating=el('div')
  host.style.cssText='display:inline-flex;align-items:center;flex-shrink:0;color:inherit'
  floating.style.cssText='position:fixed;z-index:2147483646;display:none'
  function mount(node){
    const root=node.attachShadow({mode:'closed'})
    root.adoptedStyleSheets=[style]
    return root
  }
  const bar=mount(host),root=mount(floating)
  const panel=el('section','sheet'),note=el('div','note')
  note.setAttribute('role','status')
  panel.setAttribute('role','dialog')
  panel.setAttribute('aria-label','LinkGo')
  root.append(panel)
  let current,view='',catalog,chosen=new Set(),loading=false,revision=0,reading
  let options={cover:'',excerpt:''}
  let placed,drag,acceptCover
  const excerptKey=page=>'linkgo.notion.excerpt.'+page
  async function remember(values){
    try{await chrome.storage.local.set(values)}
    catch{if(view==='picker')note.textContent='当前设置仅在此标签页生效'}
  }
  async function loadOptions(){
    if(options.loaded)return
    const key=excerptKey(current),draft=options
    let stored
    try{stored=await chrome.storage.local.get([key,'notionPanelPosition'])}catch{/* Optional preferences. */}
    if(draft!==options||draft.loaded)return
    const pos=stored?.notionPanelPosition
    if(!placed&&Number.isFinite(pos?.left)&&Number.isFinite(pos?.top))placed=pos
    if(typeof stored?.[key]==='string')draft.excerpt=stored[key]
    draft.loaded=true
  }
  const jobs=new Map()
  function error(e){note.textContent=e?.message||'请检查文章编辑器连接后重试'}
  function button(label,action,cls='',glyph=''){
    const b=el('button',cls,label)
    b.type='button'
    if(glyph)b.prepend(icon(glyph))
    b.onclick=async event=>{
      if(!event.isTrusted||b.disabled)return
      note.textContent=''
      try{await action()}catch(e){if(b.isConnected)error(e)}
    }
    return b
  }
  const trigger=button('LinkGo',()=>view?close():menu(),'trigger','logo')
  trigger.setAttribute('aria-haspopup','dialog')
  trigger.setAttribute('aria-expanded','false')
  bar.append(trigger)
  async function request(action,fields={}){
    if(!chrome.runtime?.id)throw Error('扩展已更新，请刷新 Notion 页面')
    const reply=await chrome.runtime.sendMessage({type:'notion',action,page:current,...fields})
    if(reply?.error||!reply)throw Error(reply?.error||'文章编辑器连接失败')
    return reply
  }
  function position(){
    if(!view)return
    const rect=host.getBoundingClientRect()
    if(placed&&view!=='menu'){
      floating.style.maxHeight=Math.max(90,innerHeight-16)+'px'
      floating.style.right='auto'
      floating.style.left=Math.max(0,Math.min(placed.left,innerWidth-panel.offsetWidth))+'px'
      floating.style.top=Math.max(0,Math.min(placed.top,innerHeight-panel.offsetHeight))+'px'
      return
    }
    floating.style.left='auto'
    floating.style.top=rect.bottom+6+'px'
    floating.style.right=Math.max(12,Math.min(innerWidth-12-panel.offsetWidth,innerWidth-rect.right))+'px'
    floating.style.maxHeight=Math.max(90,innerHeight-rect.bottom-18)+'px'
  }
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(position).observe(panel)
  panel.addEventListener('pointerdown',event=>{
    if(event.button!==0||drag||!event.target.closest('header')||event.target.closest('button'))return
    const rect=panel.getBoundingClientRect()
    panel.setPointerCapture(event.pointerId)
    drag={id:event.pointerId,x:event.clientX-rect.left,y:event.clientY-rect.top}
    event.preventDefault()
  })
  panel.addEventListener('pointermove',event=>{
    if(drag?.id!==event.pointerId)return
    placed={left:event.clientX-drag.x,top:event.clientY-drag.y}
    position()
  })
  for(const type of ['pointerup','pointercancel','lostpointercapture'])panel.addEventListener(type,event=>{
    if(drag?.id!==event.pointerId)return
    drag=undefined
    if(placed)void remember({notionPanelPosition:placed})
  })
  for(const type of ['dragover','drop'])panel.addEventListener(type,event=>{
    if(view!=='picker'||!event.isTrusted||!Array.from(event.dataTransfer?.types||[]).includes('Files'))return
    event.preventDefault()
    event.stopPropagation()
    if(type==='drop')acceptCover?.(event.dataTransfer.files[0])
  })
  function close(){
    reading?.abort()
    drag=acceptCover=undefined
    revision++
    view=''
    floating.style.display='none'
    panel.replaceChildren()
    trigger.setAttribute('aria-expanded','false')
  }
  function show(name,title,...children){
    reading?.abort()
    revision++
    view=name
    panel.className='sheet '+name
    panel.classList.toggle('dark',!!host.closest('.dark,.dark-mode,[data-theme="dark"]'))
    panel.replaceChildren()
    if(title){
      const header=el('header')
      header.title='拖动以移动面板'
      const back=button('',menu,'','back'),cancel=button('',close,'','close')
      back.setAttribute('aria-label','返回')
      cancel.setAttribute('aria-label','关闭')
      header.append(back,title,cancel)
      panel.append(header)
    }
    note.textContent=''
    panel.append(...children,note)
    panel.scrollTop=0
    floating.style.display='block'
    trigger.setAttribute('aria-expanded','true')
    position()
  }
  async function readArticle(source){
    if(loading||reading)return
    if(!source||source.id!==current)throw Error('请等待 Notion 页面加载完成')
    const controller=new AbortController()
    reading=controller
    const locked=[...panel.children].filter(node=>node!==note&&node.tagName!=='HEADER')
    for(const node of locked)node.inert=true
    note.textContent='正在读取全文…'
    try{
      const article=await notionDocument.read(source,controller.signal,percent=>{
        note.textContent='正在读取全文 '+percent+'%'
      })
      if(!controller.signal.aborted)return article
    }catch(e){
      if(!controller.signal.aborted)throw e
    }finally{
      for(const node of locked)node.inert=false
      if(!controller.signal.aborted)note.textContent=''
      reading=undefined
    }
  }
  function menu(){
    const job=jobs.get(current)
    const send=button('发送到文章编辑器',async()=>{
      const rev=revision
      await loadOptions()
      if(rev!==revision)return
      const article=await readArticle(notionDocument.current())
      if(!article||rev!==revision)return
      loading=true
      try{await request('import',{article:{...article,cover:options.cover,excerpt:options.excerpt,targets:[]}});if(rev===revision)close()}finally{loading=false}
    },'','import')
    const pick=button('一键分发',()=>job&&!job.finished?result(job):picker(),'','send')
    pick.append(icon('right',14))
    const history=button('分发记录',async()=>{await request('history');close()},'','history')
    show('menu','',send,pick,...(job?[button(job.finished?'上次分发结果':'查看分发进度',()=>result(job),'','right')]:[]),history)
  }
  function logo(data){
    const img=el('img')
    img.alt=''
    img.src=data
    return img
  }
  async function picker(){
    const rev=revision
    const key=excerptKey(current)
    await loadOptions()
    if(rev!==revision)return
    if(!catalog){
      const data=await request('catalog')
      if(rev!==revision)return
      catalog=data.rows
      chosen=new Set((Array.isArray(data.selected)?data.selected:[]).filter(id=>catalog.some(row=>row[0]===id)))
    }
    const source=notionDocument.current()
    if(!source||source.id!==current)throw Error('请等待页面加载完成')
    const filter=el('label','search'),query=el('input'),list=el('div','list')
    query.type='text'
    query.placeholder='搜索平台'
    query.setAttribute('aria-label','搜索平台')
    filter.append(icon('search',15),query)
    const settings=el('div','options'),intro=el('textarea'),cover=el('input')
    intro.placeholder='填写文章简介（选填）'
    intro.rows=2
    intro.setAttribute('aria-label','文章简介')
    intro.value=options.excerpt
    intro.hidden=!intro.value
    intro.oninput=()=>{
      options.excerpt=intro.value
      void remember({[key]:intro.value})
    }
    const toggleIntro=button('文章简介',()=>{
      intro.hidden=!intro.hidden
      toggleIntro.setAttribute('aria-expanded',String(!intro.hidden))
      if(!intro.hidden)intro.focus()
    },'link','text')
    toggleIntro.setAttribute('aria-expanded',String(!intro.hidden))
    settings.append(toggleIntro)
    const coverLine=el('div','cover')
    const gallery=el('div','gallery')
    function selectBodyCover(){
      if(gallery.childElementCount){gallery.replaceChildren();return}
      if(notionDocument.current()?.root!==source.root)throw Error('页面已切换，请重新打开 LinkGo')
      const seen=new Set()
      for(const img of source.root?.querySelectorAll('.notion-image-block img')||[]){
        const raw=img.dataset.src||img.getAttribute('src')||img.srcset?.split(' ')[0]
        if(!raw)continue
        let src
        try{src=new URL(raw,location.href).href}catch{continue}
        if(!/^(https:\/\/|blob:https:\/\/|data:image\/)/i.test(src)||seen.has(src))continue
        seen.add(src)
        const pick=button('',()=>{
          options.cover=src
          renderCover()
        })
        const thumb=logo(src)
        thumb.loading='lazy'
        pick.setAttribute('aria-label','使用第 '+seen.size+' 张配图作为封面')
        pick.append(thumb)
        gallery.append(pick)
      }
      if(!seen.size)throw Error('未找到已加载的正文配图，请先滚动到图片位置')
    }
    cover.type='file'
    cover.accept='image/jpeg,image/png,image/webp,image/gif'
    cover.hidden=true
    settings.append(coverLine,cover)
    function renderCover(){
      gallery.replaceChildren()
      coverLine.replaceChildren()
      if(options.cover){
        const preview=logo(options.cover)
        preview.alt='文章封面'
        coverLine.append(preview)
      }
      coverLine.append(button(options.cover?'更换封面':'上传封面',()=>cover.click(),'link',options.cover?'':'picture'))
      coverLine.append(button('从正文选',selectBodyCover,'link'))
      if(options.cover)coverLine.append(button('移除',()=>{
        options.cover=''
        renderCover()
      },'link'))
    }
    renderCover()
    coverLine.title='可拖入图片或粘贴图片'
    cover.onchange=()=>{acceptCover?.(cover.files[0]);cover.value=''}
    acceptCover=file=>{
      if(!file||loading||reading||settings.inert)return
      if(!/^image\/(jpeg|png|webp|gif)$/.test(file.type)||file.size>4*1024*1024){
        error(Error('请选择 4 MB 以内的 JPG、PNG、WebP 或 GIF 封面'))
        return
      }
      const reader=new FileReader()
      const rev=revision
      settings.inert=true
      gallery.inert=true
      submit.disabled=true
      reader.onloadend=async()=>{
        if(rev!==revision)return
        try{
          const image=logo(reader.result)
          await image.decode()
          if(rev!==revision)return
          options.cover=reader.result
          renderCover()
        }catch{error(Error('封面无法读取，请重新选择'))}
        finally{settings.inert=false;gallery.inert=false;submit.disabled=!chosen.size}
      }
      reader.readAsDataURL(file)
    }
    const submit=button('一键分发',async()=>{
      if(loading||settings.inert||!chosen.size)return
      if(notionDocument.current()?.id!==current)throw Error('页面已切换，请重新打开 LinkGo')
      const settingsSnapshot={cover:options.cover,excerpt:intro.value.trim(),targets:catalog.map(row=>row[0]).filter(id=>chosen.has(id))}
      const content=await readArticle(source)
      if(!content)return
      const article={...content,...settingsSnapshot}
      const page=current
      const job={title:article.title,status:{message:'连接文章编辑器…'}}
      const previous=jobs.get(page)
      jobs.set(page,job)
      loading=true
      submit.disabled=true
      try{
        const {ticket}=await request('import',{article})
        job.ticket=ticket
        if(current===page)options.cover=''
        if(current===page&&view==='picker')result(job)
        setTimeout(()=>{
          if(!job.connected&&jobs.get(page)===job){
            job.finished=true
            job.status={message:'未连接文章编辑器，请确认 LinkGo 已启动后查看任务',review:true}
            if(current===page&&view==='result')result(job)
          }
        },15000)
      }catch(e){
        if(previous)jobs.set(page,previous)
        else jobs.delete(page)
        throw e
      }finally{loading=false;submit.disabled=false}
    },'primary')
    const tools=el('div','tools')
    let onlySelected=false
    const count=button('',()=>{
      onlySelected=!onlySelected
      query.value=''
      rows()
    },'link')
    const reset=button('清空选择',()=>{
      chosen.clear()
      query.value=''
      changed()
      rows()
    },'link')
    tools.append(count,reset)
    function sync(){
      if(!chosen.size)onlySelected=false
      count.textContent=onlySelected?'显示全部':chosen.size?'只看已选（'+chosen.size+'）':'已选 0 个'
      count.disabled=!chosen.size
      count.setAttribute('aria-pressed',String(onlySelected))
      reset.hidden=!chosen.size
      query.placeholder=onlySelected?'搜索已选平台':'搜索平台'
      submit.disabled=settings.inert||!chosen.size
    }
    function changed(){
      sync()
      void remember({notionTargets:[...chosen]})
    }
    function rows(){
      sync()
      list.replaceChildren()
      const match=query.value.trim().toLowerCase()
      for(const [id,name,data] of catalog){
        if(onlySelected&&!chosen.has(id)||!(name+' '+id+(id==='bilibili'?'B站':id==='aistudio'?'飞浆 百度飞桨 PaddlePaddle':'')).toLowerCase().includes(match))continue
        const row=el('label','row'),box=el('input')
        box.type='checkbox'
        box.checked=chosen.has(id)
        box.onchange=()=>{
          const filtered=onlySelected
          if(box.checked)chosen.add(id);else chosen.delete(id)
          changed()
          if(filtered)rows()
        }
        const badge=logo(data)
        badge.dataset.id=id
        row.append(box,badge,name)
        list.append(row)
      }
      if(!list.childElementCount)list.append(el('small','','未找到匹配的平台'))
      list.scrollTop=0
    }
    query.oninput=rows
    rows()
    show('picker','目标平台',tools,filter,list,settings,gallery,intro,submit)
  }
  function result(job){
    const {ticket,status}=job
    const body=el('div'),rows=status.rows||[]
    const meta=el('div','meta')
    meta.append(el('span','',status.message))
    body.append(el('h3','',job.title),meta)
    if(rows.length){
      const track=el('div','track'),bar=el('div')
      bar.style.width=status.percent+'%'
      track.append(bar)
      meta.append(el('span','',bar.style.width))
      body.append(track)
      const list=el('div','list')
      list.style.maxHeight='min(320px,45vh)'
      for(const {id,label,open} of rows){
        const platform=catalog.find(row=>row[0]===id)
        if(!platform)continue
        const row=el('div','row result')
        row.append(logo(platform[2]),platform[1])
        if(open){
          const link=button(label==='待核对'?'打开核对 ↗':id==='dingtalk'||id==='tencentdocs'||id==='yuque'||id==='feishu'||id==='notion'||id==='obsidian'?'打开文档 ↗':'打开草稿 ↗',async()=>{
            link.disabled=true
            try{await request('open',{ticket,platform:id})}finally{setTimeout(()=>link.disabled=false,1500)}
          },'link')
          row.append(link)
        }else row.append(el('small','',label))
        list.append(row)
      }
      body.append(list)
    }
    const details=button(status.review?'前往文章编辑器处理 →':'查看任务详情 →',()=>request('details',{ticket}),'link footer')
    const offset=panel.querySelector('.list')?.scrollTop||0
    show('result',rows.length&&!status.running?'分发结果':'分发进度',body,details)
    if(offset&&rows.length)body.querySelector('.list').scrollTop=offset
  }
  chrome.runtime.onMessage.addListener(msg=>{
    const job=jobs.get(msg.page)
    if(msg.type!=='notionStatus'||!job||job.ticket&&job.ticket!==msg.ticket)return
    job.connected=true
    job.status=msg.status
    job.finished=!!msg.status.review||!!msg.status.rows&&!msg.status.running
    if(job.ticket&&msg.page===current&&view==='result')result(job)
  })
  document.addEventListener('pointerdown',e=>{
    if(view&&!e.composedPath().some(el=>el===host||el===floating))close()
  },true)
  // Notion handles clipboard shortcuts in capture, before a shadow root can
  // stop bubbling. Register at document_start and leave native editing intact.
  function guardEditing(event){
    if(!view)return
    if(event.type==='keydown'&&event.key==='Escape'&&!event.isComposing){
      event.stopImmediatePropagation()
      close()
      trigger.focus()
      return
    }
    // Outside the closed shadow tree the event target is the panel host.
    if(event.target===floating&&view==='picker'&&event.type==='paste'&&event.isTrusted&&event.clipboardData?.files.length){
      event.preventDefault()
      event.stopImmediatePropagation()
      acceptCover?.(event.clipboardData.files[0])
      return
    }
    if(event.target===floating&&root.activeElement?.matches('textarea,input[type=text]')){
      event.stopImmediatePropagation()
    }
  }
  for(const type of ['keydown','keypress','keyup','copy','cut','paste','beforeinput','compositionstart','compositionupdate','compositionend']){
    window.addEventListener(type,guardEditing,true)
  }
  floating.addEventListener('keydown',e=>e.stopPropagation())
  root.addEventListener('input',e=>e.stopPropagation())
  window.addEventListener('resize',position)
  function refresh(){
    const doc=notionDocument.current()
    if(current!==doc?.id){close();current=doc?.id;options={cover:'',excerpt:''}}
    if(!doc){host.remove();return}
    const top=document.querySelector('.notion-topbar,[data-testid="topbar"],header.notion-topbar,header[role=banner]')
    const controls=top?.querySelector('.notion-topbar-action-buttons,[data-testid="topbar-actions"]')
    const share=[...top?.querySelectorAll('button,[role=button]')||[]].find(node=>
      /^(分享|共享|Share)(?:\s|$)/i.test(node.getAttribute('aria-label')||node.textContent.trim()))
    let anchor=share
    if(controls&&share&&controls.contains(share))while(anchor.parentElement!==controls)anchor=anchor.parentElement
    if(!anchor&&controls)anchor=[...controls.children].find(el=>el!==host)
    if(!anchor){close();host.remove();return}
    if(host.nextSibling!==anchor)anchor.before(host)
    if(!floating.isConnected)document.body.append(floating)
    position()
  }
  let timer
  const observer=new MutationObserver(()=>{
    timer??=setTimeout(()=>{timer=undefined;refresh()},180)
  })
  function start(){
    observer.observe(document.body,{childList:true,subtree:true})
    window.addEventListener('popstate',refresh)
    refresh()
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true})
  else start()
})()
