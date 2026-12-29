import type {Target} from './tasks'

// The task keeps the original text. Only the outgoing copy is adapted.
const limits:Partial<Record<Target,number>>={modelscope:200,douyin:30,juejin:100,wechat:120,huawei:200,huaweidev:200,tencent:200,csdn:256}
const nativeLength=new Set<Target>(['modelscope','csdn','juejin','huawei','huaweidev','tencent'])
const noField=new Set<Target>(['aistudio','dingtalk','tencentdocs','reddit','stackoverflow','notion','feishu','yuque','baijiahao','x','googledev','microsoft'])
const existingWriters=new Set<Target>(['wechat','51cto','huawei','aliyun','weibo','douyin'])

export function excerptGroup(platform:Target){
  if(nativeLength.has(platform)&&limits[platform]===200)return 'utf16-200'
  return noField.has(platform)?'none':String(limits[platform]??'full')
}

// Native maxlength counts UTF-16 units. Other limits count code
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

export function singleLineExcerpt(source?:string){
  return source?.split(/[\r\n\u0085\u2028\u2029]+/).map(line=>line.trim()).filter(Boolean).join(' ')||''
}

export function articleExcerpt(platform:Target,source?:string){
  // Obsidian stores the trimmed, multiline description verbatim in YAML.
  const text=platform==='obsidian'?source?.trim()||'':excerptGroup(platform)==='none'?'':singleLineExcerpt(source)
  const limit=limits[platform]
  const value=limit?shortText(text,limit,nativeLength.has(platform)):text
  return {value,truncated:value!==text,limit,needsUpdate:!!value&&platform!=='obsidian'&&!existingWriters.has(platform)}
}

export function excerptCounter(platform:Target,source?:string){
  const {value,limit,truncated}=articleExcerpt(platform,source)
  const size=nativeLength.has(platform)?value.length:Array.from(value).length
  const counter=limit?size+' / '+limit:size+' 字'
  return truncated?(value?'将截短 · '+counter:'首个字符超限，将不发送简介'):counter
}
