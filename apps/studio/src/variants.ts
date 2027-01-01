import type {Draft} from './data'
export type Variant=Pick<Draft,'cover'|'coverCrop'> & {title?:string,excerpt?:string}
export type Variants=Record<string,Variant>
export function forTarget(article:Draft,id:string):Draft{
  const value=article.variants?.[id]
  if(!value)return article
  return {...article,title:value.title?.trim()||article.title,
    coverCrop:id==='baijiahao'?undefined:value.cover===undefined?article.coverCrop:value.coverCrop,
    excerpt:value.excerpt??article.excerpt,cover:id==='baijiahao'?undefined:(value.cover??article.cover)||undefined}
}
export function coversFor(article:Draft,ids:readonly string[]){
  return [...new Set(ids.flatMap(id=>{
    const cover=id==='baijiahao'?undefined:forTarget(article,id).cover
    return cover?[cover]:[]
  }))]
}
