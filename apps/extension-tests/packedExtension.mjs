// Test-only loader. Keep each module's URL (including cache-busting
// queries), but execute the worker and adapter code from the download.
// Do not fall back to a source file if a packaged dependency is missing.
import {readFileSync} from 'node:fs'
import {createRequire,registerHooks} from 'node:module'
import {createHash} from 'node:crypto'

const root=new URL('../extension/',import.meta.url).href
const release=new URL('../website/downloads/linkgo-extension.zip',import.meta.url)
const studio=createRequire(new URL('../studio/package.json',import.meta.url))
export const loaded=new Set()
export let sha256
let entries

function readArchive(){
  const {unzipSync}=studio('fflate')
  const bytes=readFileSync(release)
  sha256=createHash('sha256').update(bytes).digest('hex')
  return unzipSync(bytes,{filter:({name})=>/\.m?js$/.test(name)&&!name.startsWith('assets/')})
}

registerHooks({
  load(url,context,next){
    if(!url.startsWith(root))return next(url,context)
    const name=decodeURIComponent(url.slice(root.length).split(/[?#]/,1)[0])
    if(!/\.m?js$/.test(name))return next(url,context)
    entries??=readArchive()
    if(!Object.hasOwn(entries,name))throw Error('Missing extension module in download: '+name)
    const source=entries[name]
    if(!loaded.has(name)){
      const expected=readFileSync(new URL(url),'utf8').replaceAll('\r\n','\n')
      if(!Buffer.from(source).equals(Buffer.from(expected)))throw Error('Stale extension module: '+name+'. Run npm run pack:extension')
      loaded.add(name)
    }
    return {format:'module',shortCircuit:true,source}
  }
})
