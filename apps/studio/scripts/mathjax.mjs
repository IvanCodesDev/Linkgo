import {readFileSync,readdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {normalizePath,transformWithOxc} from 'vite'

// Use the ESM sources shipped with MathJax 3 for production. Its default JS
// entry points target ES5 and include CommonJS helpers in every module.
const root=normalizePath(fileURLToPath(new URL('../',import.meta.resolve('mathjax-full/ts/core/MathItem.ts'))))
const fonts=root+'output/svg/fonts/tex/'
const support=normalizePath(fileURLToPath(new URL('../src/formulaGlyphs.ts',import.meta.url)))
const base='virtual:mathjax-common-paths'
const extra='virtual:mathjax-extra-paths-'
const frequent=new Set(Array.from('ℂℍℕℙℚℝℤℏℓℜℑℵ℘←↑→↓↔↕↦↩⇐⇒⇔∀∃∄∅∇∈∉∋∏∐∑−∓∗∘∙√∝∞∠∣∥∧∨∩∪∫∬∭∮∴∵∼≃≅≈≠≡≤≥≪≫≺≻⊂⊃⊆⊇⊕⊗⊙⊢⊥⋅⋆⋮⋯⋱'))

// Keep Latin/Greek variables, operators, delimiters and common numeric
// symbols in the first response. Only move outlines, never font metrics.
function common(variant,code){
  if(variant==='normal'){
    return code<=0x20ff||frequent.has(String.fromCodePoint(code))||code>=0x2300&&code<=0x23ff||
      code>=0x1d400&&code<=0x1d467|| // bold and italic variables
      code>=0x1d538&&code<=0x1d551|| // double-struck capitals
      code>=0x1d6e2&&code<=0x1d71b|| // italic Greek
      code>=0x1d7ce&&code<=0x1d7d7   // bold digits
  }
  if(variant==='bold')return code<=0x7f
  return ['italic','smallop','largeop','tex-size3','tex-size4','tex-calligraphic'].includes(variant)
}

function group(variant,code){
  if(common(variant,code))return base
  if(variant==='normal'){
    // Several script and Fraktur capitals live in Letterlike Symbols.
    if('ℬℰℱℋℐℒℳℛℯℊℴℭℌℑℜℨ'.includes(String.fromCodePoint(code)))return extra+'letters'
    if(code<0x1d400)return extra+'symbols'
    if(code>=0x1d5a0&&code<0x1d6a4||code>=0x1d7e2)return extra+'styles'
    return extra+'letters'
  }
  if(variant==='bold'||variant==='tex-variant')return extra+'symbols'
  if(variant.startsWith('fraktur')||variant.startsWith('tex-calligraphic'))return extra+'letters'
  return extra+'styles'
}

export default function mathjax(){
  const sources=new Map()
  const tables=new Map()
  return {
    name:'linkgo-mathjax',
    apply:'build',
    enforce:'pre',
    resolveId(id){
      if(tables.has(id))return '\0'+id
      const match=/^mathjax-full\/js\/([\w/-]+)\.js$/.exec(id)
      if(match)return root+match[1]+'.ts'
    },
    buildStart(){
      sources.clear()
      tables.clear()
      for(const name of readdirSync(fonts).sort()){
        if(!name.endsWith('.ts'))continue
        const id=fonts+name
        const original=readFileSync(id,'utf8')
        const variant=name.slice(0,-3)
        const font=/export const (\w+): SVGCharMap = AddPaths\(font,/.exec(original)?.[1]
        if(!font)continue
        const deferred=new Map()
        let usesBase=false
        const source=original.replace(/^( +0x([\da-f]+): )'([A-Za-z0-9 .-]+)',/gmi,(row,key,hex,path)=>{
          const code=parseInt(hex,16)
          const name=group(variant,code)
          if(!tables.has(name))tables.set(name,[])
          const offset=tables.get(name).push(path)-1
          if(name===base){
            usesBase=true
            return key+'commonPaths['+offset+'],'
          }
          if(!deferred.has(name))deferred.set(name,{start:offset,codes:[]})
          deferred.get(name).codes.push(code)
          return key+"'',"
        })
        const lines=[source]
        if(usesBase)lines.push('import commonPaths from "'+base+'";')
        if(deferred.size)lines.push('import {deferGlyphs} from '+JSON.stringify(support)+';')
        for(const [name,{codes,start}] of deferred){
          lines.push('deferGlyphs('+font+','+JSON.stringify(codes)+','+start+',()=>import("'+name+'"),"'+name+'");')
        }
        sources.set(id,lines.join('\n'))
      }
    },
    load(id){
      if(id.startsWith('\0')&&tables.has(id.slice(1)))return 'export default '+JSON.stringify(tables.get(id.slice(1)))
      return sources.get(id)
    },
    async transform(code,id){
      if(!id.startsWith(root)||!id.endsWith('.ts'))return
      // These two re-exports are types in MathJax 3.2.2. Per-file TS
      // transforms cannot infer that they must be erased at runtime.
      if(id===root+'output/svg/Wrapper.ts')code=code.replace('export {Constructor, StringMap}','export type {Constructor, StringMap}')
      // MathJax uses uninitialized subclass fields as type declarations.
      // Defining them at runtime would overwrite the inherited DOM adaptor.
      const result=await transformWithOxc(code,id,{typescript:{removeClassFieldsWithoutInitializer:true}})
      return result.code
    }
  }
}
