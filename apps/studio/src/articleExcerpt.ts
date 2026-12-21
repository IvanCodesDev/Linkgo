import type {Target} from './tasks'

// The task keeps the original text. Only the outgoing copy is adapted.
const limits:Partial<Record<Target,number>>={douyin:30,juejin:100,wechat:120,huawei:200,huaweidev:200,csdn:256}
const noField=new Set<Target>(['feishu','yuque','baijiahao','x','googledev','microsoft'])
const existingWriters=new Set<Target>(['wechat','51cto','huawei','aliyun','weibo','douyin'])

export function excerptGroup(platform:Target){
  if(platform==='huawei'||platform==='huaweidev')return 'utf16-200'
  return noField.has(platform)?'none':String(limits[platform]??'full')
}

// Huawei's native maxlength counts UTF-16 units. Other limits count code
// points. In both cases move a cut inside a grapheme to the previous boundary.
let segments:Intl.Segmenter|undefined
function shortText(text:string,limit:number,utf16:boolean){
  if(text.length<=limit)return text
  let end=limit
  if(!utf16){
    end=0
    let count=0
    for(const char of text){
      end+=char.length
      if(++count===limit)break
    }
  }
  if(end===text.length)return text
  if(typeof Intl.Segmenter==='function'){
    segments??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
    end=segments.segment(text).containing(end)?.index??end
  }
  return text.slice(0,end).replace(/[\ud800-\udbff]$/,'').trimEnd()
}

export function articleExcerpt(platform:Target,source?:string){
  const text=excerptGroup(platform)==='none'?'':source?.split(/[\r\n\u0085\u2028\u2029]+/).map(line=>line.trim()).filter(Boolean).join(' ')||''
  const limit=limits[platform]
  const value=limit?shortText(text,limit,platform==='huawei'||platform==='huaweidev'):text
  return {value,truncated:value!==text,limit,needsUpdate:!!value&&!existingWriters.has(platform)}
}
