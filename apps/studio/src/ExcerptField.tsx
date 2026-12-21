import {useMemo} from 'react'
import type {Draft} from './data'
import {articleExcerpt} from './articleExcerpt'
import {targets,isTarget} from './deliveryTargets'

export function ExcerptField({article,update,compact=false}:{
  article:Draft,update:(change:Partial<Draft>)=>void,compact?:boolean
}){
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
    <span>{count} 字</span>
    {note&&<small id="excerpt-note">{note}</small>}
  </div>
}
