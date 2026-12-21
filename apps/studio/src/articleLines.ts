// Inline runs form one line. Block boundaries separate runs even when
// textContent would concatenate them. Walk iteratively for deeply nested
// pasted documents; no layout reads or DOM clones are required.
export const articleBlock=/^(?:P|DIV|H[1-6]|BR|HR|PRE|BLOCKQUOTE|OL|UL|LI|TABLE|TR|TD|TH|DETAILS|SUMMARY|SECTION|FIGURE|FIGCAPTION)$/
const nonProse=/^(?:CODE|PRE|IMG|VIDEO|AUDIO)$/
export function articleLines(root:Element|DocumentFragment,proseOnly=false){
  const lines:string[]=[]
  let parts:string[]=[]
  function finish(){
    if(!parts.length)return
    const line=parts.join('').replace(/\s+/g,' ').trim()
    if(line)lines.push(line)
    parts=[]
  }
  let node:Node|null=root.firstChild
  while(node){
    const skip=proseOnly&&nonProse.test(node.nodeName)
    if(skip||articleBlock.test(node.nodeName))finish()
    if(node.nodeType===3)parts.push(node.textContent||'')
    if(!skip&&node.firstChild){node=node.firstChild;continue}
    while(node&&node!==root&&!node.nextSibling){
      node=node.parentNode
      if(node&&articleBlock.test(node.nodeName))finish()
    }
    node=node&&node!==root?node.nextSibling:null
  }
  finish()
  return lines
}
