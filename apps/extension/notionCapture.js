// Loaded in the isolated extension world. Read only the current document,
// never the sidebar, comments, adjacent pages, or an underlying page in a peek.
const notionDocument=(()=>{
  function page(){
    const url=new URL(location.href)
    const value=url.searchParams.get('p')||url.pathname.replace(/\/$/,'').split('/').pop()
    return value.replace(/-/g,'').match(/[\da-f]{32}$/i)?.[0].toLowerCase()
  }
  function current(){
    const id=page()
    if(!id)return
    const roots=[...document.querySelectorAll('.notion-page-content,[data-testid="page-content"]')]
    const root=roots.findLast(el=>el.getClientRects().length)
    if(!root)return
    const frame=root.closest('.notion-page-content-parent,.notion-peek-renderer,.notion-frame,main')||root.parentElement
    const heading=frame.querySelector('.notion-page-block h1,h1.notion-title,h1[contenteditable],.notion-page-block [role="heading"],[data-testid="page-title"],h1')
    if(!heading||root.contains(heading))return
    const owner=heading.closest('.notion-page-block[data-block-id]')?.dataset.blockId
    if(owner&&owner.replace(/-/g,'').toLowerCase()!==id)return
    if(new URL(location.href).searchParams.has('p')&&!owner&&!root.closest('.notion-peek-renderer'))return
    return {id,root,frame,heading}
  }
  const placeholder='.notion-selectable-placeholder,.notion-virtualized-placeholder,[data-block-id][aria-busy="true"]'
  const formulaSource='[data-tex],[data-latex],[data-formula],math,annotation[encoding="application/x-tex" i],annotation[encoding="application/x-latex" i]'
  function populated(node){
    if(node.localName==='annotation'||node.localName==='math'){
      if(node.textContent.trim()||node.getAttribute('alttext')?.trim())return true
    }
    return ['data-tex','data-latex','data-formula'].some(name=>node.getAttribute(name)?.trim())
  }
  function formulaSources(el){
    return Number(el.matches(formulaSource)&&populated(el))+[...el.querySelectorAll(formulaSource)].filter(populated).length
  }
  // A recycled page can keep a hidden copy of a loaded block. Ignore
  // that copy before checking image readiness or joining block IDs.
  // Preserve just the hidden MathML source of a visible equation.
  const hiddenRules='[hidden],[style*="none" i]'
  function hidden(el){
    if(!el.hasAttribute('hidden')&&el.style?.display?.trim().toLowerCase()!=='none')return false
    return !(el.matches('math,semantics,annotation,.katex-mathml,mjx-assistive-mml')&&
      el.parentElement?.closest('math,.katex,mjx-container,.MathJax,[data-tex],[data-latex],[data-formula]'))
  }
  function hiddenBlock(el,root){
    for(let p=el.closest(hiddenRules);p&&p!==root&&root.contains(p);p=p.parentElement?.closest(hiddenRules)){
      if(hidden(p))return true
    }
    return false
  }
  function check(doc){
    const live=current()
    if(!doc||doc.root!==live?.root||doc.id!==live.id||doc.heading!==live.heading)throw Error('页面已切换，请重新打开 LinkGo')
  }
  function capture(doc,assembled){
    check(doc)
    const title=doc.heading.textContent.replace(/[\u200b\ufeff]/g,'').trim()
    if(!title)throw Error('请先填写 Notion 页面标题')
    const copy=assembled||doc.root.cloneNode(true)
    for(const el of copy.querySelectorAll(hiddenRules))if(hidden(el))el.remove()
    if(copy.querySelector(placeholder))
      throw Error('正文尚未全部加载，请浏览完整篇文章后再试')
    if(copy.querySelector('.notion-toggle-block [aria-expanded="false"]'))throw Error('请展开折叠内容后再试')
    if(copy.querySelector('.notion-collection_view-block,.notion-video-block,.notion-audio-block,.notion-file-block,.notion-pdf-block,video,audio,iframe'))
      throw Error('页面含数据库、媒体或附件，请先在文章编辑器处理这些内容')
    for(const item of copy.querySelectorAll('button,[role=button]:not([contenteditable]),.notion-block-handle,.notion-presence-container,.notion-selectable-halo,.notion-page-icon,script,style,svg:not(.katex *)')){
      if(item.matches('button[role=checkbox][aria-checked]')&&item.closest('.notion-to_do-block,.notion-to-do-block')){
        // Transfer only the state of a checklist control, never the button.
        const mark=document.createElement('span')
        mark.setAttribute('role','checkbox')
        mark.setAttribute('aria-checked',item.getAttribute('aria-checked'))
        item.replaceWith(mark)
        continue
      }
      if(item.matches('button,[role=button]')&&formulaSources(item))continue
      if(!item.querySelector('[contenteditable=true],[data-block-id],.katex,img,a[href]')&&!item.matches('a[href],img'))item.remove()
    }
    for(const block of copy.querySelectorAll('.notion-equation-block')){
      if(!formulaSources(block))throw Error('公式尚未加载，请稍后重试')
      block.classList.add('katex-display')
    }
    for(const block of copy.querySelectorAll('.notion-image-block')){
      if(!block.querySelector('img'))throw Error('部分配图尚未加载，请滚动到图片后重试')
    }
    for(const block of copy.querySelectorAll('.notion-divider-block'))block.replaceWith(document.createElement('hr'))
    for(const block of copy.querySelectorAll('.notion-code-block')){
      const text=block.querySelector('pre,[contenteditable=true],.notion-code-block-line-numbers + div,code')
      if(!text)continue
      const pre=document.createElement('pre')
      const language=block.dataset.language||text.dataset.language
      if(language)pre.dataset.language=language
      for(const br of text.querySelectorAll('br'))br.replaceWith('\n')
      for(const line of text.querySelectorAll('div + div'))line.prepend('\n')
      pre.textContent=text.textContent
      block.replaceWith(pre)
    }
    // Keep list markers until Studio normalizes both clipboard and page
    // selections. A real paragraph containing e.g. "2." is still content.
    for(const img of copy.querySelectorAll('img')){
      const src=img.dataset.src||img.getAttribute('src')||img.srcset?.split(' ')[0]
      if(!src||!/^(https:|data:image\/|blob:)/i.test(new URL(src,location.href).href))throw Error('配图尚未加载，请稍后重试')
      img.setAttribute('src',new URL(src,location.href).href)
      img.removeAttribute('srcset')
      img.removeAttribute('data-src')
    }
    for(const a of copy.querySelectorAll('a[href]'))a.setAttribute('href',new URL(a.getAttribute('href'),location.href).href)
    const count=copy.querySelectorAll('img').length
    if(!count&&!copy.textContent.trim()&&!formulaSources(copy))throw Error('还没有读到正文')
    // Remove unrelated attributes, especially IDs and editor metadata.
    for(const el of copy.querySelectorAll('*')){
      for(const {name} of [...el.attributes]){
        if(el.localName==='math'&&(name==='alttext'||name==='display'))continue
        if(!/^(class|href|src|alt|style|data-block-id|data-tex|data-latex|data-formula|data-language|encoding|contenteditable|role|aria-level|aria-checked|aria-hidden|checked|type|start|colspan|rowspan)$/.test(name))el.removeAttribute(name)
      }
    }
    return {title,html:copy.innerHTML,count}
  }

  // A long Notion page can recycle off-screen blocks. Join overlapping
  // windows by block ID, keeping repeated paragraphs and nested tables intact.
  function blocks(root){
    const found=[]
    for(const el of root.querySelectorAll('[data-block-id]')){
      if(hiddenBlock(el,root))continue
      const outer=el.parentElement.closest('[data-block-id]')
      if(outer&&outer!==root&&root.contains(outer))continue
      found.push(el)
    }
    return found
  }
  function incomplete(el){
    return el.matches(placeholder)||[...el.querySelectorAll(placeholder)].some(item=>!hiddenBlock(item,el))||
      (el.matches('.notion-image-block')&&!el.querySelector('img[src],img[data-src],img[srcset]'))||
      (el.matches('.notion-code-block')&&!el.querySelector('pre,code,[contenteditable=true]'))||
      (el.matches('.notion-equation-block')&&!formulaSources(el))
  }
  function scrollParent(root){
    for(let el=root;el;el=el.parentElement){
      if(el.clientHeight>0&&el.scrollHeight>el.clientHeight+1&&/auto|scroll/.test(getComputedStyle(el).overflowY))return el
    }
    return document.scrollingElement
  }
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  async function read(doc,signal,report=()=>{}){
    signal.throwIfAborted()
    check(doc)
    const {root,heading,id}=doc
    const scroller=scrollParent(root)
    if(!scroller?.clientHeight||scroller.scrollHeight<=scroller.clientHeight+1)return capture(doc)
    const start=scroller.scrollTop,title=heading.textContent
    const order=[],seen=new Map()
    const deadline=Date.now()+90000
    const gap='正文区段未能连续读取，已停止导入，请等待页面加载后再试'
    function guard(){
      signal.throwIfAborted()
      if(page()!==id||!root.isConnected||!scroller.isConnected||heading.textContent!==title)throw Error('文章已切换或修改，请重新读取')
      if(Date.now()>deadline)throw Error('长文读取超时，请等图片加载完成后重试')
    }
    function merge(nodes){
      if(!nodes.length)return
      const ids=nodes.map(el=>el.dataset.blockId)
      if(new Set(ids).size!==ids.length||ids.some(key=>!key))throw Error(gap)
      if(order.length&&!ids.some(key=>seen.has(key)))throw Error(gap)
      const nextKnown=[]
      let next
      for(let i=ids.length-1;i>=0;i--){
        nextKnown[i]=next
        if(seen.has(ids[i]))next=ids[i]
      }
      let at=0
      for(const [i,el] of nodes.entries()){
        const key=ids[i]
        if(!seen.has(key)){
          // Some blocks first appear between two previously loaded siblings.
          const insert=nextKnown[i]?order.indexOf(nextKnown[i],at):order.length
          if(insert<at)throw Error(gap)
          order.splice(insert,0,key)
          seen.set(key,null)
          at=insert+1
        }else{
          const found=order.indexOf(key,at)
          if(found<0)throw Error('正文顺序发生变化，请重新读取')
          at=found+1
        }
        if(incomplete(el))continue
        const previous=seen.get(key)
        // Inline TeX can arrive without changing textContent. Keep the
        // more complete copy when overlapping viewports recycle a block.
        if(!previous||previous.textContent.trim().length<el.textContent.trim().length||
            previous.querySelectorAll('img').length<el.querySelectorAll('img').length||
            formulaSources(previous)<formulaSources(el))seen.set(key,el.cloneNode(true))
      }
    }
    let last=-1,stableBottom=false
    try{
      scroller.scrollTop=0
      for(;;){
        guard()
        await wait(stableBottom?360:105)
        guard()
        const y=scroller.scrollTop
        const end=scroller.scrollHeight-scroller.clientHeight
        const bounds=scroller===document.scrollingElement?{top:0,bottom:innerHeight}:scroller.getBoundingClientRect()
        const visible=el=>{
          const rect=el.getBoundingClientRect()
          return rect.bottom>bounds.top&&rect.top<bounds.bottom
        }
        // Wait only for unresolved blocks in this viewport, not placeholders
        // below the fold which will be rendered by a later scroll.
        for(let n=0;n<16;n++){
          const pending=[...root.querySelectorAll(placeholder+',.notion-image-block,.notion-code-block,.notion-equation-block')]
          if(!pending.some(el=>visible(el)&&incomplete(el)))break
          await wait(100)
          guard()
        }
        const nodes=blocks(root)
        merge(nodes)
        report(Math.min(99,Math.round(100*(y+scroller.clientHeight)/scroller.scrollHeight)))
        if(y>=end-1&&scroller.scrollHeight<=y+scroller.clientHeight+1){
          if(stableBottom)break
          stableBottom=true
          continue
        }
        stableBottom=false
        if(y<=last)throw Error(gap)
        last=y
        scroller.scrollTop=y+Math.max(1,Math.floor(scroller.clientHeight*.72))
      }
      guard()
      const final=blocks(root)
      if(final.length===order.length&&final.every((el,i)=>el.dataset.blockId===order[i]&&!incomplete(el)&&
          (el.textContent.trim()||!seen.get(order[i])?.textContent.trim())&&
          (!seen.get(order[i])||formulaSources(el)>=formulaSources(seen.get(order[i]))))&&![...root.querySelectorAll(placeholder)].some(el=>!hiddenBlock(el,root)))
        return capture(doc)
      if(!order.length||order.some(key=>!seen.get(key)))throw Error(gap)
      const assembled=document.createElement('div')
      for(const key of order)assembled.append(seen.get(key))
      return capture(doc,assembled)
    }finally{
      if(page()===id&&scroller.isConnected)scroller.scrollTop=start
    }
  }
  return {current,capture,read}
})()
