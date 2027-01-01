// Test-only loader. Keep each module's URL (including cache-busting
// queries), but execute the worker and adapter code from the download.
// Do not fall back to a source file if a packaged dependency is missing.
import {readFileSync} from 'node:fs'
import {createRequire,registerHooks} from 'node:module'
import {createHash} from 'node:crypto'

const root=new URL('../extension/',import.meta.url).href
// A direct local test can exercise an isolated candidate while Chromium is
// still reading the previous build. Package checks invoked via npm always
// inspect the actual website download, even with a candidate in the shell.
const candidate=!process.env.npm_lifecycle_event&&process.env.LINKGO_BROWSER_ARCHIVE
const release=candidate||new URL('../website/downloads/linkgo-extension.zip',import.meta.url)
const studio=createRequire(new URL('../studio/package.json',import.meta.url))
export const loaded=new Set()
export let sha256
let entries

function readArchive(){
  const {unzipSync}=studio('fflate')
  const bytes=readFileSync(release)
  sha256=createHash('sha256').update(bytes).digest('hex')
  if(candidate&&sha256!==process.env.LINKGO_BROWSER_SHA256)
    throw Error('Unexpected candidate archive. Set LINKGO_BROWSER_SHA256 to the expected lowercase SHA-256.')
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
