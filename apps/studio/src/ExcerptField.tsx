import {useDeferredValue,useMemo} from 'react'
import type {Draft} from './data'
import {articleExcerpt} from './articleExcerpt'
import {targets,isTarget} from './deliveryTargets'

function bodyLength(html:string){
  // Read the rendered text without loading media or counting markup and URLs.
  const template=document.createElement('template')
  template.innerHTML=html
  const text=template.content.textContent??''
  let count=0
  for(const char of text)if(!/[\s\u200b]/u.test(char))count++
  return count
}

export function ExcerptField({article,update,editorBody}:{
  article:Draft,update:(change:Partial<Draft>)=>void,editorBody?:string
}){
  const compact=editorBody!==undefined
  const body=useDeferredValue(editorBody)
  const bodyCount=useMemo(()=>body===undefined?0:bodyLength(body),[body])
  const source=article.excerpt||''
  const {count,note}=useMemo(()=>{
    const notes:string[]=[]
    let count=0
    for(const _ of source)count++
    if(count>0)for(const id of new Set(article.targets)){
      if(!isTarget(id)||article.variants?.[id]?.excerpt!==undefined)continue
      const {truncated,value}=articleExcerpt(id,source)
      if(truncated)notes.push(targets[id].name+(value?'将保留前 '+Array.from(value).length+' 字':'将不发送简介'))
    }
    return {count,note:notes.join(' · ')}
  },[source,article.targets,article.variants])
  return <div className={compact?'md-excerpt':'preview-excerpt'}>
    <label htmlFor="article-excerpt">文章简介</label>
    <textarea id="article-excerpt" rows={compact?2:3} placeholder="选填，分发时同步到支持简介的平台"
      aria-describedby={note?'excerpt-note':undefined} value={source} onChange={e=>update({excerpt:e.target.value})}/>
    <span>{compact?<>正文 {bodyCount} 字{count>0&&` · 简介 ${count} 字`}</>:`${count} 字`}</span>
    {note&&<small id="excerpt-note">{note}</small>}
  </div>
}
