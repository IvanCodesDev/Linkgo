// Supplemental outlines are grouped by family in the production build.
// Trigger loading outside React render. Never export a partial SVG.
export class GlyphsRequired extends Error {
  load:()=>Promise<void>
  constructor(load:()=>Promise<void>,code?:number){
    super('需要加载扩展数学字形'+(code?' U+'+code.toString(16).toUpperCase():''))
    this.load=load
  }
}

type Font=Record<number,[number,number,number,{p:string}]>
type Loader=()=>Promise<{default:string[]}>
type Group={paths?:string[],pending?:Promise<void>}
const groups=new Map<string|Loader,Group>()

export function deferGlyphs(font:Font,codes:number[],start:number,load:Loader,key:string|Loader=load){
  const group:Group=groups.get(key)??{}
  groups.set(key,group)
  const fetchPaths=()=>group.pending??=load().then(module=>{group.paths=module.default}).catch(()=>{
    group.pending=undefined
    throw new Error('数学字形加载失败，请检查网络后重试。')
  })
  codes.forEach((code,i)=>{
    Object.defineProperty(font[code][3],'p',{enumerable:true,configurable:true,get(){
      if(!group.paths)throw new GlyphsRequired(fetchPaths,code)
      return group.paths[start+i]
    }})
  })
}
