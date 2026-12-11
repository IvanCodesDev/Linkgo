// The Toutiao writer maps every HTML heading to its single native heading
// style. Keep the HTML tags and carry their depth in the editable text too.
export function prepareToutiaoHtml(html) {
  const article=document.createElement('template')
  article.innerHTML=html
  const headings=[...article.content.querySelectorAll('h1,h2,h3,h4,h5,h6')]
  if (!headings.some(heading=>heading.tagName!=='H1')) return html
  const section=[]
  for (const heading of headings) {
    const depth=Number(heading.tagName[1])
    section.length=Math.min(section.length,depth)
    while (section.length<depth-1) section.push(1)
    section[depth-1]=(section[depth-1]||0)+1
    heading.prepend(section.join('.')+' ')
  }
  return article.innerHTML
}
