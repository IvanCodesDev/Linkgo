import {existsSync,readFileSync} from 'node:fs'
import {createRequire,registerHooks} from 'node:module'
export const studio=createRequire(new URL('../../studio/package.json',import.meta.url))
const {transformSync}=studio('rolldown/utils')
export const hooks=registerHooks({
  resolve(name,ctx,next){
    if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name)){
      return next(name+(existsSync(new URL(name+'.tsx',ctx.parentURL))?'.tsx':'.ts'),ctx)
    }
    return next(name,ctx)
  },
  load(url,ctx,next){
    if(url.endsWith('.css'))return {shortCircuit:true,format:'module',source:''}
    if(!url.endsWith('.tsx'))return next(url,ctx)
    const {code:outputText}=transformSync(url,readFileSync(new URL(url),'utf8'),{lang:'tsx',jsx:{runtime:'automatic'}})
    return {shortCircuit:true,format:'module',source:outputText}
  }
})
