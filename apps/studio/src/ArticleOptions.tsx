import {CoverUpload} from './CoverUpload'
import {Choice} from './Choice'
import {useEffect, useState} from 'react'
import type {Draft} from './data'

export type ArticleImage = {src:string, alt:string}

type CheckResult = {sources:string[], failed:string[]}
export function useImageCheck(sources:string[]) {
  const [attempt,setAttempt]=useState(0)
  const [result,setResult]=useState<CheckResult>()
  useEffect(()=>{
    let current=true
    const checks=[...new Set(sources)].map(src=>new Promise<string|null>(resolve=>{
      const img=new Image()
      const finish=(value:string|null)=>{
        clearTimeout(timer)
        img.onload=null
        img.onerror=null
        resolve(value)
      }
      const timer=window.setTimeout(()=>finish(src),10000)
      img.onload=()=>finish(img.naturalWidth?null:src)
      img.onerror=()=>finish(src)
      if(src)img.src=src
      else finish(src)
    }))
    Promise.all(checks).then(values=>{
      if(current)setResult({sources,failed:values.filter((value):value is string=>value!==null)})
    })
    return ()=>{current=false}
  },[sources,attempt])
  return {retry:()=>{setResult(undefined);setAttempt(n=>n+1)},checking:sources.length>0&&result?.sources!==sources,failed:result?.sources===sources?result.failed:[]}
}

export function ArticleOptions({article,images,update,onBusy}:{onBusy:(busy:boolean)=>void,article:Draft,images:ArticleImage[],update:(change:Partial<Draft>)=>void}){
  const covers=images.filter((image,index)=>image.src && images.findIndex(other=>other.src===image.src)===index)
  return <details className="article-options">
    <summary>摘要与封面<span className="muted">{article.excerpt||article.cover?'已设置':'选填'}</span></summary>
    <div className="option-fields">
      <label>文章摘要<textarea rows={3} placeholder="填写文章摘要" value={article.excerpt||''} onChange={e=>update({excerpt:e.target.value})}/></label>
      <div>文章封面<Choice label="文章封面" value={article.cover||''} onChange={value=>update({cover:value||undefined})} options={[
        ['','无封面'],...(article.cover&&!covers.some(i=>i.src===article.cover)?[[article.cover,'当前封面']]:[]),
        ...covers.map(image=>[image.src,'正文第 '+(images.indexOf(image)+1)+' 张图'+(image.alt?' · '+image.alt:'')])
      ]}/></div>
      <CoverUpload key={article.id} cover={article.cover} onChange={cover=>update({cover})} onBusy={onBusy}/>
    </div>
  </details>
}
