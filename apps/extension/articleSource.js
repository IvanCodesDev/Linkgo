// Only import public article URLs. Drop tracking, session and preview parameters.
export function articleSource(address){
  let url
  try{url=new URL(address)}catch{return}
  if(url.username||url.password)return
  const path=url.pathname.replace(/\/$/,'')
  if(url.origin==='https://blog.csdn.net'&&/^\/[\w.-]+\/article\/details\/[1-9]\d*$/.test(path)){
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
  const heading=document.querySelector(csdn?'#articleContentId, h1.title-article':'#activity-name, h1.rich_media_title')
  const title=heading?.textContent.replace(/\s+/g,' ').trim()
  const root=csdn?document.querySelector('#content_views')||document.querySelector('#article_content'):document.querySelector('#js_content')
  if(!title||!root)return {error:'没有读到文章标题或正文，请在已加载的文章页重试'}
  if(root.hidden||root.getAttribute('aria-hidden')==='true'||getComputedStyle(root).display==='none'||getComputedStyle(root).visibility==='hidden'){
    return {error:'正文尚未显示，请等待原文加载后重试'}
  }
  if([...document.querySelectorAll('.article-pay-box:not([hidden]), #article_content.locked, .paywall:not([hidden]), #js_pay_preview_desc:not([hidden])')].some(el=>el.getClientRects().length)){
    return {error:'当前只显示部分正文，请在可阅读完整内容的页面重试'}
  }

  const inert=document.createElement('template').content.ownerDocument
  const body=inert.importNode(root,true)
  // CSDN adds an invisible SVG next to the author's paragraphs. The cloned
  // tree has no stylesheets, so check visibility on the original elements.
  const svgs=root.querySelectorAll('svg')
  const copies=body.querySelectorAll('svg')
  for(let i=0;i<svgs.length;i++){
    const svg=svgs[i],css=getComputedStyle(svg)
    if(css.display==='none'||css.visibility==='hidden'||css.width==='0px'||css.height==='0px')copies[i].remove()
  }
  // Recover authored math before removing MathJax / KaTeX display layers.
  for(const formula of body.querySelectorAll('.katex, mjx-container, [data-formula], .MathJax_Preview + .MathJax')){
    if(formula.closest('pre,code'))continue
    const tex=formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent||formula.getAttribute('data-formula')
    if(!tex)continue
    const display=formula.closest('.katex-display,.MathJax_Display,[display="true"],[display="block"]')
    const delimiter=display?'$$':'$'
    formula.replaceWith(delimiter+tex.trim()+delimiter)
  }
  for(const script of body.querySelectorAll('script[type^="math/tex"]')){
    const delimiter=script.type.includes('display')?'$$':'$'
    script.replaceWith(delimiter+script.textContent.trim()+delimiter)
  }
  const pageExtras=[
    'script,noscript,style,link,meta,base,template,form,button,textarea,input,select,nav,aside,footer,[hidden]',
    '.MathJax_Preview,.MathJax,.MathJax_Display,.article-copyright,.article-info-box,.article-bar-bottom',
    '.recommend-box,.comment-box,.hide-article-box,.hljs-button,.copy-code-btn,.line-numbers-rows',
    '.code-snippet__line-index,.code-snippet__line-number,.code-snippet__line-numbers,.code-snippet__line-index-list',
    '.toc-anchor:empty,.anchor:empty,[id^="js_share_"],#js_toobar3,#js_pc_qr_code'
  ]
  for(const el of body.querySelectorAll(pageExtras.join(','))){
    el.remove()
  }
  const first=body.firstElementChild
  if(first?.matches('h1')&&first.textContent.trim()===title&&first.id==='articleContentId')first.remove()
  if(body.querySelector('iframe,video,audio,object,embed,mpvideo,mpvoice,mp-common-videosnap,mp-common-mpaudio,mp-common-miniprogram,mpvote,canvas')){
    return {error:'正文含视频、音频或交互组件，暂时无法完整导入。请在工作台手动处理这些内容。'}
  }
  for(const svg of body.querySelectorAll('svg')){
    if(svg.getAttribute('aria-hidden')==='true'&&!svg.querySelector('image,text')){svg.remove();continue}
    return {error:'正文含无法转换的矢量图或公式，请在工作台手动处理'}
  }
  for(const node of body.querySelectorAll('pre')){
    for(const br of node.querySelectorAll('br'))br.replaceWith('\n')
    const lines=node.querySelectorAll('ol > li')
    const codes=node.querySelectorAll(':scope > code')
    const lang=[node,...codes].map(n=>n.getAttribute('data-lang')||
      /(?:^|\s)(?:language-|lang-|code-snippet__)([\w+#-]+)/.exec(n.className)?.[1]).find(Boolean)
    const text=lines.length?Array.from(lines,line=>line.textContent).join('\n'):
      codes.length>1?Array.from(codes,c=>c.textContent.replace(/\n$/,'')).join('\n'):node.textContent
    const code=inert.createElement('code')
    if(lang&&/^[\w+#-]{1,40}$/.test(lang))code.className='language-'+lang
    code.textContent=text.replace(/\u00a0/g,' ').replace(/\r\n?/g,'\n')
    node.replaceChildren(code)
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
  let count=0
  for(const img of body.querySelectorAll('img')){
    if(img.getAttribute('width')==='1'&&img.getAttribute('height')==='1'&&!img.alt&&!img.hasAttribute('data-src')&&!img.hasAttribute('data-original')){img.remove();continue}
    count++
    let url
    for(const attr of ['data-original','data-src','data-actualsrc','data-lazy-src','data-url','src']){
      const src=img.getAttribute(attr)?.trim()
      if(!src)continue
      try{
        const candidate=new URL(src,location.href)
        if(candidate.username||candidate.password||candidate.port||!['https:','http:'].includes(candidate.protocol))continue
        url=candidate
        break
      }catch{/* Try the next representation of this image. */}
    }
    if(!url){
      return {error:'正文第 '+count+' 张图片没有可用的原图地址，请等待原文加载后重试'}
    }
    url.protocol='https:'
    url.hash=''
    img.setAttribute('src',url.href)
  }
  for(const a of body.querySelectorAll('a[href]')){
    let url
    try{url=new URL(a.getAttribute('href'),location.href)}catch{/* keep only the text */}
    if(!url||!['https:','http:'].includes(url.protocol)||url.username||url.password)a.removeAttribute('href')
    else a.setAttribute('href',url.href)
  }
  if(!count&&!body.textContent.trim())return {error:'正文为空，请等待文章加载后重试'}
  // Keep a structural subset only. Studio sanitizes again after Markdown rendering.
  const keep=new Set('P DIV SECTION ARTICLE FIGURE FIGCAPTION BR STRONG B EM I U UL OL LI BLOCKQUOTE H1 H2 H3 H4 H5 H6 DEL S HR PRE CODE DETAILS SUMMARY TABLE THEAD TBODY TR TH TD A IMG SPAN MARK SUP SUB'.split(' '))
  const attrs={A:['href'],IMG:['src','alt'],CODE:['class'],OL:['start'],TH:['rowspan','colspan'],TD:['rowspan','colspan']}
  for(const el of Array.from(body.querySelectorAll('*')).reverse()){
    if(!keep.has(el.tagName)){el.replaceWith(...el.childNodes);continue}
    for(const attr of el.getAttributeNames()){
      if(!attrs[el.tagName]?.includes(attr))el.removeAttribute(attr)
    }
  }
  const walker=document.createTreeWalker(body,NodeFilter.SHOW_COMMENT)
  const comments=[]
  while(walker.nextNode())comments.push(walker.currentNode)
  for(const c of comments)c.remove()
  const html=body.innerHTML
  if(new TextEncoder().encode(html).length>1500000)return {error:'文章过长，请分段导入工作台'}
  return {title,html,count}
}
