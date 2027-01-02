import type {Draft} from './data'
export type Variant=Pick<Draft,'cover'|'coverCrop'> & {title?:string,excerpt?:string}
export type Variants=Record<string,Variant>
export function forTarget(article:Draft,id:string):Draft{
  const value=article.variants?.[id]
  // The writer has no separate cover field. Editing a title during
  // review must not change which pictures this destination receives.
  const manual=id==='baijiahao'
  if(!value&&!manual)return article
  return {...article,title:value?.title?.trim()||article.title,excerpt:value?.excerpt??article.excerpt,
    cover:manual?undefined:(value?.cover??article.cover)||undefined,
    coverCrop:manual?undefined:value?.cover===undefined?article.coverCrop:value.coverCrop}
}
export function coversFor(article:Draft,ids:readonly string[]){
  return [...new Set(ids.flatMap(id=>{
    const cover=forTarget(article,id).cover
    return cover?[cover]:[]
  }))]
}
