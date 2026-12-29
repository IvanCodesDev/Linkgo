// Only use an alternative encoding when the file identifies it. Guessing
// from a malformed UTF-8 sequence can silently corrupt text and image paths.
export function articleText(bytes:Uint8Array,html=false){
  let encoding='utf-8'
  if(bytes[0]===0xff&&bytes[1]===0xfe)encoding='utf-16le'
  else if(bytes[0]===0xfe&&bytes[1]===0xff)encoding='utf-16be'
  else if(html&&!(bytes[0]===0xef&&bytes[1]===0xbb&&bytes[2]===0xbf)){
    const head=document.createElement('template')
    head.innerHTML=new TextDecoder().decode(bytes.subarray(0,1024)).split(/<body\b|<\/head\b/i,1)[0]
    const meta=head.content.querySelector('meta[charset],meta[http-equiv="content-type" i][content]')
    const charset=meta?.getAttribute('charset')?.trim()||
      /(?:^|;)\s*charset\s*=\s*["']?\s*([a-z0-9_-]+)/i.exec(meta?.getAttribute('content')||'')?.[1]
    if(charset&&/^(gb2312|gbk|gb18030|x-gbk|cp936)$/i.test(charset))encoding='gb18030'
  }
  return new TextDecoder(encoding,{fatal:true}).decode(bytes)
}
