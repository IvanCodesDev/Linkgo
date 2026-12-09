import {useMemo} from 'react'
import {formulaBody} from './formulaBody'

export function ArticleBody({body,className='',label}:{body:string,className?:string,label?:string}){
  const html=useMemo(()=>formulaBody(body),[body])
  return <div className={'article-body '+className} aria-label={label} dangerouslySetInnerHTML={{__html:html}}/>
}
