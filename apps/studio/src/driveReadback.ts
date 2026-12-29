// External text links can survive DOCX import with the right label but
// the wrong destination. Skip bookmarks and image-only links, whose
// addresses cannot be correlated with a visible text range.
export function driveTextLinks(root:DocumentFragment){
  const links:{node:Element,url:string}[]=[]
  for(const node of root.querySelectorAll('a[href]')){
    const href=node.getAttribute('href')||''
    if(!/^(?:https?:\/\/|mailto:|tel:)/i.test(href)||!node.textContent?.replace(/[\s\u200b\ufeff]/g,''))continue
    try{
      const url=new URL(href)
      if(!url.username&&!url.password)links.push({node,url:url.href})
    }catch{/* Not an absolute link written by the Word exporter. */}
  }
  return links
}

// Work after writing the DOCX and only on the disposable verification HTML.
// A read-only retry sends neither original hrefs nor live image addresses.
// Keep fingerprints in transit only, never in the persisted checks.
export async function prepareDriveReadback(root:DocumentFragment,verifyOnly:boolean){
  // Counts only guide a short wait. They never establish a successful
  // read, which still requires comparing the visible document itself.
  const hint={characters:(root.textContent??'').replace(/[\s\u200b\ufeff]/g,'').length,pictures:root.querySelectorAll('img').length}
  const links=driveTextLinks(root)
  if(verifyOnly){
    for(const node of root.querySelectorAll('*')){
      for(const attr of [...node.attributes]){
        if(node.tagName==='OL'&&attr.name==='reversed'){
          node.setAttribute('reversed','')
          continue
        }
        const structural=(node.tagName==='TD'||node.tagName==='TH')&&(attr.name==='colspan'||attr.name==='rowspan')||
          node.tagName==='OL'&&attr.name==='start'||node.tagName==='LI'&&attr.name==='value'
        if(!structural||!/^[-+]?\d{1,10}$/.test(attr.value.trim()))node.removeAttribute(attr.name)
      }
    }
  }else{
    for(const node of root.querySelectorAll('[data-lg-link]'))node.removeAttribute('data-lg-link')
  }
  if(!links.length||links.length>512)return hint
  try{
    const encoder=new TextEncoder()
    const hashes=new Map<string,string>()
    await Promise.all([...new Set(links.map(({url})=>url))].map(async url=>{
      const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(url))
      hashes.set(url,Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''))
    }))
    for(const {node,url} of links)node.setAttribute('data-lg-link',hashes.get(url)!)
  }catch{/* A missing digest implementation must not prevent saving. */}
  return hint
}
