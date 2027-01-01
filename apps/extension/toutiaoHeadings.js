// The Toutiao writer maps every HTML heading to its single native heading
// style. Keep the HTML tags and carry their depth in the editable text too.
export function prepareToutiaoHtml(html,platform='toutiao',savedImages=0,checkTimers=false) {
  const article=document.createElement('template')
  article.innerHTML=html
  const headings=[...article.content.querySelectorAll('h1,h2,h3,h4,h5,h6')]
  const red=platform==='xiaohongshu'
  const single=platform==='baijiahao'
  const info=platform==='infoq'
  if(info&&Number.isSafeInteger(savedImages)&&savedImages>0){
    // Retain the slots for comparison, without attaching image bytes to
    // the already saved suffix. A marker may also occur in the missing part.
    const images=[...article.content.querySelectorAll('img')]
    if(savedImages>=images.length)throw Error('InfoQ 配图回执已变化，请重新核对草稿箱')
    for(const image of images.slice(-savedImages))image.removeAttribute('src')
  }
  const number=headings.some(h=>Number(h.tagName[1])>(red?2:info?5:1))
  const section=[]
  for (const heading of headings) {
    const depth=Number(heading.tagName[1])
    section.length=Math.min(section.length,depth)
    while (section.length<depth-1) section.push(1)
    section[depth-1]=(section[depth-1]||0)+1
    // Only label the unsupported depth on InfoQ. Existing H1-H5 can then
    // stay untouched when correcting a draft that flattened its H6 to text.
    if(number&&(!info||depth===6))heading.prepend(section.join('.')+' ')
    if(single||(red&&depth>2)||(info&&depth>5)){
      const native=document.createElement(single?'h3':info?'h5':'h2')
      native.append(...heading.childNodes)
      heading.replaceWith(native)
    }
  }
  if(red){
    // The long-form editor flattens PRE to a single line on paste.
    for(const pre of article.content.querySelectorAll('pre')){
      const p=document.createElement('p')
      for(const [i,line] of pre.textContent.replace(/\r\n?/g,'\n').split('\n').entries()){
        if(i)p.append(document.createElement('br'))
        const code=document.createElement('code')
        code.textContent=line.replace(/^\s+/,s=>s.replace(/\t/g,'    ').replaceAll(' ','\u00a0'))
        p.append(code)
      }
      pre.replaceWith(p)
    }
  }
  const prepared=article.innerHTML
  // A newly frozen page can still run a synchronous injection while
  // the editor's startup and upload timers have stopped completely.
  if(info&&checkTimers)return new Promise(resolve=>setTimeout(()=>resolve(prepared),0))
  return prepared
}
