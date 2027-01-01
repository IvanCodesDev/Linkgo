// Only import public article URLs. Drop tracking, session and preview parameters.
export function articleSource(address){
  let url
  try{url=new URL(address)}catch{return}
  if(url.username||url.password)return
  const path=url.pathname.replace(/\/$/,'')
  // Personal blogs put the author in a single DNS label instead of the path.
  // Keep the actual origin for relative links and for re-opening the source.
  const standard=url.origin==='https://blog.csdn.net'&&/^\/[\w.-]+\/article\/details\/[1-9]\d*$/.test(path)
  const personal=/^https:\/\/\w(?:[\w-]{0,61}\w)?\.blog\.csdn\.net$/.test(url.origin)
    &&/^\/article\/details\/[1-9]\d*$/.test(path)
  if(standard||personal){
    return {platform:'csdn',url:url.origin+path}
  }
  if(url.origin!=='https://mp.weixin.qq.com')return
  if(/^\/s\/[\w-]+$/.test(path))return {platform:'wechat',url:url.origin+path}
  if(path!=='/s')return
  const params=new URLSearchParams()
  for(const key of ['__biz','mid','idx','sn']){
    const value=url.searchParams.get(key)
    if(!value&&key==='sn')continue
    if(!value||!/^[\w=+/-]{1,160}$/.test(value))return
    params.set(key,value)
  }
  return {platform:'wechat',url:url.origin+path+'?'+params}
}

// Runs in the isolated world of the tab where the user opened LinkGo.
// Use a detached clone: never scroll, click, or edit the page itself.
export function captureArticle(platform,expectedUrl){
  if(location.href!==expectedUrl||!['csdn','wechat'].includes(platform))return {error:'页面已切换，请重新读取'}
  const csdn=platform==='csdn'
  function showing(node){
    if(node.closest('[hidden],[inert],[aria-hidden="true"]'))return false
    for(let el=node;el;el=el.parentElement){
      const style=getComputedStyle(el)
      if(style.display==='none'||style.visibility==='hidden'||style.opacity==='0')return false
    }
    return true
  }
  const headings=[...document.querySelectorAll(csdn?'#articleContentId, h1.title-article':'#activity-name, h1.rich_media_title')].filter(showing)
  const heading=headings.find(el=>el.id===(csdn?'articleContentId':'activity-name'))||headings[0]
  const title=heading?.textContent.replace(/\s+/g,' ').trim()
  const roots=[...document.querySelectorAll(csdn?'#content_views':'#js_content')]
  if(csdn&&!roots.length)roots.push(...document.querySelectorAll('#article_content'))
  if(!title||!roots.length)return {error:'没有读到文章标题或正文，请在已加载的文章页重试'}
  const visible=roots.filter(showing)
  if(!visible.length)return {error:'正文尚未显示，请等待原文加载后重试'}
  if(visible.length!==1)return {error:'检测到多个正文区域，请在单篇原文页重试'}
  const root=visible[0]
  if([...document.querySelectorAll('.article-pay-box:not([hidden]), #article_content.locked, .paywall:not([hidden]), #js_pay_preview_desc:not([hidden])')].some(el=>el.getClientRects().length)){
    return {error:'当前只显示部分正文，请在可阅读完整内容的页面重试'}
  }

  const inert=document.createElement('template').content.ownerDocument
  const body=inert.importNode(root,true)
  // Copy only the visible state of article checklists, never form fields.
  // The live checked property can differ from the initial HTML attribute.
  const boxes=root.querySelectorAll('input[type="checkbox"]')
  body.querySelectorAll('input[type="checkbox"]').forEach((box,i)=>{
    if(!box.closest('li,[role="listitem"],[data-type="taskItem"]')||box.closest('pre,code,[hidden],form'))return
    const mark=inert.createElement('span')
    mark.setAttribute('role','checkbox')
    mark.setAttribute('aria-checked',String(boxes[i].checked))
    box.replaceWith(mark)
  })
  // currentSrc is a property of the live page. A detached copy loses
  // the browser's choice of a PICTURE source or a responsive variant.
  const originals=root.querySelectorAll('img')
  const selected=new WeakMap()
  const deferred=new WeakMap()
  body.querySelectorAll('img').forEach((img,i)=>{
    const original=originals[i]
    const current=original?.currentSrc
    if(current&&/^(?:https?):\/\//i.test(current))selected.set(img,current)
    // A PICTURE might still be outside the lazy viewport. Only inspect
    // the first source that applies here, not mobile or print alternatives.
    const parent=original?.parentElement
    if(parent?.tagName!=='PICTURE')return
    for(const child of parent.children){
      if(child===original)break
      if(child.tagName!=='SOURCE'||!child.matches('[srcset],[data-srcset]'))continue
      if(child.media&&!window.matchMedia?.(child.media).matches)continue
      if(child.type&&!/^image\/(?:png|jpe?g|webp|avif|gif|apng)$/i.test(child.type))continue
      const urls=variants(child)
      if(urls.length)deferred.set(img,urls)
      break
    }
  })
  // CSDN adds an invisible SVG next to the author's paragraphs. The cloned
  // tree has no stylesheets, so check visibility on the original elements.
  const svgs=root.querySelectorAll('svg')
  const copies=body.querySelectorAll('svg')
  for(let i=0;i<svgs.length;i++){
    const svg=svgs[i],css=getComputedStyle(svg)
    if(css.display==='none'||css.visibility==='hidden'||css.width==='0px'||css.height==='0px')copies[i].remove()
  }
  // Some layouts keep a second, hidden mobile article in the same root.
  // Check the live stylesheet before losing classes in the detached copy.
  // Do not use geometry: below-the-fold content can have zero rectangles.
  const blocks='article,section,div,p,figure,picture,aside,header,footer'
  const sections=root.querySelectorAll(blocks)
  const clones=body.querySelectorAll(blocks)
  if(sections.length===clones.length)sections.forEach((node,i)=>{
    if(!body.contains(clones[i])||node.closest('pre,code,math,mjx-container,.katex,.MathJax'))return
    if(getComputedStyle(node).display==='none')clones[i].remove()
  })
  // Recover authored math before removing MathJax / KaTeX display layers.
  function writeMath(node,value,display){
    let tex=value.trim()
    if(!tex)return
    if(/^(?:\$\$[\s\S]+\$\$|\\\[[\s\S]+\\\])$/.test(tex)){node.replaceWith(tex);return}
    if(/^\$[^$]+\$$/.test(tex))tex=tex.slice(1,-1)
    if(/^\\\(.+\\\)$/.test(tex)){node.replaceWith(tex);return}
    const protect=tex.includes('$')||/^\d/.test(node.nextSibling?.textContent||'')
    node.replaceWith(display||tex.includes('\n')?'$$'+tex+'$$':protect?'\\('+tex+'\\)':'$'+tex+'$')
  }
  for(const script of body.querySelectorAll('script[type^="math/tex"]')){
    if(script.closest('pre,code')||!script.textContent.trim())continue
    const output=script.previousElementSibling
    if(output?.matches('.MathJax,.MathJax_Display,mjx-container,.mjx-chtml')&&
      (script.previousSibling===output||!script.previousSibling?.textContent?.trim()))output.remove()
    writeMath(script,script.textContent,script.type.includes('display'))
  }
  // Keep only inert presentation nodes when no authored TeX is present.
  // Studio uses the same conversion as paste before comparing the text.
  const mathElements=new WeakSet()
  const vocabulary=new Set('math mrow mi mo mn mtext mspace msub msup msubsup mfrac msqrt mroot mstyle munder mover munderover mfenced mtable mtr mtd'.split(' '))
  for(const formula of body.querySelectorAll('.katex,mjx-container,.MathJax_Display,.MathJax,[data-formula],[data-tex],[data-latex],math')){
    if(!body.contains(formula)||mathElements.has(formula)||formula.closest('pre,code'))continue
    // A container can group independent expressions with prose between
    // them. Let each child be read instead of treating the first as all.
    if(formula.localName!=='math'&&formula.querySelectorAll('math').length>1){
      formula.replaceWith(...formula.childNodes)
      continue
    }
    const math=formula.localName==='math'?formula:formula.querySelector('math')
    const original=Array.from(formula.querySelectorAll('annotation[encoding="application/x-tex" i],annotation[encoding="application/x-latex" i]'),el=>el.textContent.trim()).find(Boolean)
    const tex=original||[formula,math].flatMap(host=>['data-formula','data-tex','data-latex','alttext'].map(k=>host?.getAttribute(k)?.trim())).find(Boolean)
    const display=(math||formula).closest('.katex-display,.MathJax_Display,[display="true"],[display="block"]')
    if(tex?.trim()){writeMath(formula,tex,display);continue}
    if(!math)continue
    // A presentation tree can be followed by prose or a second rendering
    // inside <semantics>. Never transfer those alternatives as article text
    // or allow their images to enter the list of files to download.
    for(const group of [...math.querySelectorAll('semantics')].reverse()){
      const [main,...extra]=group.children
      if(main&&extra.every(child=>['annotation','annotation-xml'].includes(child.localName)))group.replaceWith(main)
    }
    const nodes=[math,...math.querySelectorAll('*')]
    if(nodes.some(el=>!vocabulary.has(el.localName))){
      const src=math.getAttribute('altimg')
      if(!src)return {error:'正文包含无法完整还原的公式，请从原文复制公式或配图'}
      const image=inert.createElement('img')
      image.setAttribute('src',src)
      image.alt='数学公式'
      formula.replaceWith(image)
      continue
    }
    for(const el of nodes){
      mathElements.add(el)
      for(const attr of el.getAttributeNames()){
        if(el.localName==='mspace'&&['width','linebreak'].includes(attr))continue
        if(el.localName==='mtd'&&['columnspan','rowspan'].includes(attr))continue
        if(!['mathvariant','linethickness','bevelled','open','close','separators','accent','accentunder'].includes(attr))el.removeAttribute(attr)
      }
    }
    if(display)math.setAttribute('display','block')
    if(formula!==math)formula.replaceWith(math)
  }
  const pageExtras=[
    'script,noscript,style,link,meta,base,template,form,button,textarea,input,select,nav,aside,footer,[hidden]',
    '.MathJax_Preview,.MathJax,.MathJax_Display,.article-copyright,.article-info-box,.article-bar-bottom',
    '.recommend-box,.comment-box,.hide-article-box,.hljs-button,.copy-code-btn,.line-numbers-rows',
    '.code-snippet__line-index,.code-snippet__line-number,.code-snippet__line-numbers,.code-snippet__line-index-list',
    '.toc-anchor:empty,.anchor:empty,[id^="js_share_"],#js_toobar3,#js_pc_qr_code'
  ]
  for(const el of body.querySelectorAll(pageExtras.join(','))){
    if(el.matches('aside,footer')&&!el.hidden&&el.matches('.footnotes,[data-footnotes],[role="doc-endnotes"],[role="doc-footnote"]'))continue
    el.remove()
  }
  const first=body.firstElementChild
  if(first?.matches('h1')&&first.textContent.trim()===title&&first.id==='articleContentId')first.remove()
  if(body.querySelector('iframe,video,audio,object,embed,mpvideo,mpvoice,mp-common-videosnap,mp-common-mpaudio,mp-common-miniprogram,mpvote,canvas')){
    return {error:'正文含视频、音频或交互组件，暂时无法完整导入。请在文章编辑器手动处理这些内容。'}
  }
  for(const svg of body.querySelectorAll('svg')){
    if(svg.getAttribute('aria-hidden')==='true'&&!svg.querySelector('image,text')){svg.remove();continue}
    return {error:'正文含无法转换的矢量图或公式，请在文章编辑器手动处理'}
  }
  for(const node of body.querySelectorAll('pre')){
    // Studio resolves row boundaries for both capture and clipboard paste.
    // Keep only the code's structural wrappers and text, not token styles.
    for(const ui of node.querySelectorAll('button,.hljs-ln-numbers,.linenumber,.line-number,.code-copy-btn'))ui.remove()
    const codes=node.querySelectorAll(':scope > code')
    const lang=[node,...codes].map(n=>n.getAttribute('data-lang')||n.getAttribute('data-language')||
      /(?:^|\s)(?:language-|lang-|code-snippet__)([\w+#-]+)/.exec(n.className)?.[1]).find(Boolean)
    if(lang&&/^[\w+#-]{1,40}$/.test(lang))node.dataset.language=lang
    else node.removeAttribute('data-language')
    for(const el of Array.from(node.querySelectorAll('*')).reverse()){
      if(el.matches('br,div,p,ol,li,table,thead,tbody,tr,td,th,code'))continue
      if(el.matches('.line,.code-line,.hljs-ln-line,.token-line,.cm-line,.CodeMirror-line,.view-line')){
        const row=inert.createElement('div')
        row.append(...el.childNodes)
        el.replaceWith(row)
      }else el.replaceWith(...el.childNodes)
    }
  }
  for(const span of body.querySelectorAll('span[style]')){
    if(!span.textContent.trim()||span.closest('pre,code'))continue
    const wrap=tag=>{
      const inline=inert.createElement(tag)
      inline.append(...span.childNodes)
      span.append(inline)
    }
    if(/^(bold|[6-9]00)$/.test(span.style.fontWeight)&&!span.closest('b,strong')&&!span.querySelector('b,strong'))wrap('strong')
    if(span.style.fontStyle==='italic'&&!span.closest('i,em')&&!span.querySelector('i,em'))wrap('em')
  }
  // This function is injected on its own. A lazy IMG may have no currentSrc
  // yet. Keep commas in CDN resize parameters when reading width variants.
  function variants(img){
    const result=[]
    for(const key of ['data-srcset','srcset']){
      const set=img.getAttribute(key)
      if(!set||set.length>32768)continue
      const entries=[]
      for(const item of set.split(/,\s+|(?<=\d[wx]),/)){
        const match=item.trim().match(/^(\S+?)(?:\s+(\d+w|(?:\d*\.)?\d+x))?$/)
        if(!match)continue
        const weight=match[2]?parseFloat(match[2]):1
        if(weight>0&&Number.isFinite(weight))entries.push({url:match[1],weight})
      }
      result.push(...entries.sort((a,b)=>b.weight-a.weight).slice(0,6).map(row=>row.url))
    }
    return result
  }
  const fields=['data-original','data-actualsrc','data-original-src','data-origin-src','data-original-url','data-actual-src',
    'data-src','data-lazy-src','data-lazyload','data-lazy','data-echo','data-url']
  const alternatives=[]
  let count=0
  for(const img of body.querySelectorAll('img')){
    if(img.getAttribute('width')==='1'&&img.getAttribute('height')==='1'&&!img.alt&&
      !fields.some(field=>img.hasAttribute(field))&&!img.matches('[srcset],[data-srcset],picture img')){img.remove();continue}
    count++
    const choices=new Set()
    const sources=fields.map(attr=>img.getAttribute(attr)?.trim())
    for(const src of [...sources,...variants(img),selected.get(img),...(deferred.get(img)??[]),img.getAttribute('src')?.trim()]){
      // An unfilled lazy attribute (including a fragment) can resolve to
      // the article itself. Never fetch the document as a photo or retain
      // its query parameters in front of a valid currentSrc / src.
      if(!src||/^(?:[#?]|(?:null|undefined|false|true|0|1)$)/i.test(src))continue
      try{
        const candidate=new URL(src,location.href)
        if(candidate.username||candidate.password||candidate.port||!['https:','http:'].includes(candidate.protocol))continue
        if(candidate.hostname===location.hostname&&candidate.pathname===location.pathname)continue
        if(/\/(?:blank|loading|placeholder|spacer|transparent|pixel)\.(?:jpe?g|png|gif|webp|svg)$/i.test(candidate.pathname))continue
        candidate.protocol='https:'
        candidate.hash=''
        choices.add(candidate.href)
        if(choices.size===3)break
      }catch{/* Try the next representation of this image. */}
    }
    const [url,...other]=choices
    if(!url){
      return {error:'正文第 '+count+' 张图片没有可用的原图地址，请等待原文加载后重试'}
    }
    img.setAttribute('src',url)
    // Keep alternates out of the article markup. Only the owning IMG
    // can use them and Studio independently checks each public CDN.
    if(other.length)alternatives.push({index:count-1,src:url,urls:other})
  }
  const destinations=new Map()
  for(const el of body.querySelectorAll('[id],a[name]')){
    const name=el.id||el.getAttribute('name')
    if(name&&!destinations.has(name))destinations.set(name,el)
  }
  const referenced=new Map()
  const page=new URL(location.href)
  page.hash=''
  // A fragment may refer to a heading with the public URL while this tab
  // includes tracking or session parameters. Do not publish those parameters
  // even when a link points to a comment outside the captured article.
  function sameArticle(link){
    const path=page.pathname.replace(/\/$/,'')
    if(link.origin!==page.origin||link.pathname.replace(/\/$/,'')!==path)return false
    if(!csdn&&path==='/s'){
      for(const key of ['__biz','mid','idx','sn']){
        if(link.searchParams.get(key)!==page.searchParams.get(key))return false
      }
    }
    return true
  }
  const canonical=new URL(page.href)
  canonical.search=''
  if(!csdn&&page.pathname.replace(/\/$/,'')==='/s'){
    for(const key of ['__biz','mid','idx','sn']){
      const value=page.searchParams.get(key)
      if(value)canonical.searchParams.set(key,value)
    }
  }
  for(const a of body.querySelectorAll('a[href]')){
    let url
    try{url=new URL(a.getAttribute('href'),location.href)}catch{/* keep only the text */}
    if(!url||!['https:','http:'].includes(url.protocol)||url.username||url.password)a.removeAttribute('href')
    else{
      const hash=url.hash,local=sameArticle(url)
      if(hash&&local){
        try{
          const target=destinations.get(decodeURIComponent(hash.slice(1)))
          if(target){
            if(!referenced.has(target))referenced.set(target,'section-'+(referenced.size+1))
            a.setAttribute('href','#'+referenced.get(target))
            continue
          }
        }catch{ /* Keep the original HTTPS link for malformed fragments. */ }
      }
      a.setAttribute('href',local?canonical.href+hash:url.href)
    }
  }
  if(!count&&!body.textContent.trim())return {error:'正文为空，请等待文章加载后重试'}
  // Keep a structural subset only. Studio sanitizes again after Markdown rendering.
  const keep=new Set('P DIV SECTION ARTICLE FIGURE FIGCAPTION BR STRONG B EM I U UL OL LI BLOCKQUOTE H1 H2 H3 H4 H5 H6 DEL S HR PRE CODE KBD SAMP TT VAR INS DETAILS SUMMARY TABLE CAPTION THEAD TBODY TFOOT TR TH TD A IMG SPAN MARK SUP SUB'.split(' '))
  const attrs={A:['href'],IMG:['src','alt'],CODE:['class'],PRE:['data-language'],OL:['start','reversed'],LI:['value'],TH:['rowspan','colspan'],TD:['rowspan','colspan']}
  for(const el of Array.from(body.querySelectorAll('*')).reverse()){
    if(mathElements.has(el))continue
    if(!keep.has(el.tagName)){el.replaceWith(...el.childNodes);continue}
    const codeRow=el.matches('span.line,span.code-line,span.hljs-ln-line,span.token-line,span.cm-line,span.CodeMirror-line,span.view-line')&&el.closest('code')
    const language=el.matches('code')&&(el.getAttribute('data-lang')||el.getAttribute('data-language'))
    // Keep only the layout keywords needed to reconstruct copied tables
    // and line breaks. Never pass through the page's raw CSS or URLs.
    const layout=[]
    if(el.hasAttribute('style')){
      const {display,whiteSpace,textAlign,fontWeight,fontStyle}=el.style
      if(el.matches('span')&&/(?:^|,)\s*["']?(?:monospace|ui-monospace|consolas|menlo|monaco|courier new|sfmono-regular)["']?\s*(?:,|$)/i.test(el.style.fontFamily))layout.push('font-family:monospace')
      if(el.matches('span')&&/^(?:sub|super)$/.test(el.style.verticalAlign))layout.push('vertical-align:'+el.style.verticalAlign)
      if(/^(inline-table|table(?:-caption|-row|-cell|-(?:row|header|footer)-group)?)$/.test(display))layout.push('display:'+display)
      if(/^(pre|pre-wrap|pre-line|break-spaces|normal|nowrap)$/.test(whiteSpace))layout.push('white-space:'+whiteSpace)
      if(/^(left|center|right)$/.test(textAlign))layout.push('text-align:'+textAlign)
      if(el.matches('td,th,div,section')){
        if(/^(bold|[6-9]00)$/.test(fontWeight))layout.push('font-weight:'+fontWeight)
        if(fontStyle==='italic')layout.push('font-style:italic')
      }
    }
    for(const attr of el.getAttributeNames()){
      if(el.matches('li,ol,ul,div,span,section,article')){
        const value=el.getAttribute(attr)
        if(attr==='role'&&/^(list|listitem|checkbox|blockquote|grid|table|caption|rowgroup|row|columnheader|rowheader|cell|gridcell)$/.test(value))continue
        if(attr==='aria-colindex'&&/^[1-9]\d{0,8}$/.test(value))continue
        if((attr==='data-type'||attr==='data-node-type')&&/^table(Row|Cell|Header)?$/.test(value))continue
        if(attr==='data-block-type'&&/^table([_-](row|cell))?$/.test(value))continue
        if(/^(aria-)?(rowspan|colspan)$/.test(attr)&&/^\d{1,5}$/.test(value))continue
        if(attr==='data-type'&&/^(orderedList|bulletList|taskList|taskItem|listItem)$/.test(value))continue
        if((attr==='aria-checked'||attr==='data-checked')&&/^(true|false)$/.test(value))continue
        if(attr==='aria-level'&&/^[1-9]\d*$/.test(value))continue
        if(attr==='data-start'&&/^-?\d+$/.test(value))continue
      }
      if(attr==='align'&&/^(left|center|right)$/i.test(el.getAttribute(attr)))continue
      if(!attrs[el.tagName]?.includes(attr))el.removeAttribute(attr)
    }
    if(layout.length)el.setAttribute('style',layout.join(';'))
    if(codeRow)el.className='code-line'
    if(language&&/^[\w+#-]{1,40}$/.test(language))el.setAttribute('data-language',language)
    if(referenced.has(el))el.setAttribute('data-lg-target',referenced.get(el))
  }
  const walker=document.createTreeWalker(body,NodeFilter.SHOW_COMMENT)
  const comments=[]
  while(walker.nextNode())comments.push(walker.currentNode)
  for(const c of comments)c.remove()
  const html=body.innerHTML
  const size=new TextEncoder()
  if(size.encode(html).length>1500000||size.encode(JSON.stringify(alternatives)).length>1500000)
    return {error:'文章过长，请分段导入到文章编辑器'}
  return {title,html,count,...(alternatives.length?{alternatives}:{})}
}
