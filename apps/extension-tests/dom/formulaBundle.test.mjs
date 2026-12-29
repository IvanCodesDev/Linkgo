// Compare the production MathJax transform to the package's untouched JS.
// Run the build in memory. No generated chunks are written to the workspace.
import assert from 'node:assert/strict'
import test from 'node:test'
import {registerHooks,createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {JSDOM} from 'jsdom'

const studio=createRequire(new URL('../../studio/package.json',import.meta.url))
const {build}=studio('vite')
const root=fileURLToPath(new URL('../../studio/',import.meta.url))

test('production routes keep distribution, editing and math code out of unrelated downloads',async t=>{
  const result=await build({root,logLevel:'error',build:{write:false}})
  const chunks=(result[0]??result).output.filter(chunk=>chunk.type==='chunk')
  const byFile=new Map(chunks.map(chunk=>[chunk.fileName,chunk]))
  const size=chunk=>Buffer.byteLength(chunk.code)
  for(const chunk of chunks)assert.ok(size(chunk)<=500000,chunk.name+' is '+size(chunk)+' bytes')
  // Simulate a studio-only update in memory. Dependency URLs must stay
  // identical, otherwise browsers have to fetch the editor all over again.
  const changed=await build({root,logLevel:'error',build:{write:false},plugins:[{
    name:'simulate-studio-edit',
    transform(code,id){
      if(/\/src\/(main|MarkdownEditor)\.tsx$/.test(id))return code+'\nconsole.debug("studio build probe")'
    }
  }]})
  const after=(changed[0]??changed).output.filter(chunk=>chunk.type==='chunk')
  for(const name of ['index','MarkdownEditor','react-runtime','codemirror','markdown-libs']){
    const original=chunks.find(chunk=>chunk.name===name)
    const rebuilt=after.find(chunk=>chunk.name===name)
    assert.ok(original&&rebuilt,name)
    if(name==='index'||name==='MarkdownEditor')assert.notEqual(original.fileName,rebuilt.fileName)
    else{
      assert.equal(original.fileName,rebuilt.fileName,name)
      assert.equal(original.code===rebuilt.code,true,name)
    }
  }
  // Include shared static imports. Moving an eager dependency into its own
  // file must not look like an improvement to startup cost.
  for(const name of ['index','Library','History','MarkdownEditor']){
    const route=chunks.find(chunk=>chunk.name===name)
    assert.ok(route,name)
    const required=new Set([route])
    for(const chunk of required){
      for(const file of chunk.imports){
        assert.ok(byFile.has(file),file)
        required.add(byFile.get(file))
      }
    }
    const modules=[...required].flatMap(chunk=>Object.keys(chunk.modules)).join('\n').replaceAll('\\','/')
    const bytes=[...required].reduce((total,chunk)=>total+size(chunk),0)
    t.diagnostic(name+' and static imports: '+bytes+' bytes')
    assert.doesNotMatch(modules,/mathjax-full|virtual:mathjax-|\/(sendDraft|preflight|reserveDelivery|deliveryReceipts)\.ts\b/)
    if(name!=='History')assert.doesNotMatch(modules,/\/tasks\.ts\b/)
    if(name==='History')assert.doesNotMatch(modules,/\/draftLinks\.mjs\b/)
    if(name!=='MarkdownEditor'){
      assert.equal(modules.includes('/articleFiles.ts'),false,name+' should not load attachment hashing and repair at startup')
      assert.doesNotMatch(modules,/\/markdown\.ts\b|codemirror|highlight\.js|\/fflate\//)
      // Basic article cleanup needs list numbering but never paste repair, binary image readers or Word conversion.
      assert.doesNotMatch(modules,/\/clipboardLists\.ts\b|\/imageMetadata\.mjs\b|\/wordFields\.ts\b|\/useDistribution\.tsx\b/)
      assert.ok(bytes<350000,name+' and its dependencies are '+bytes+' bytes')
    }
  }
})

test('production math bundle preserves all glyph paths and only loads the requested font families',async t=>{
  const dom=new JSDOM('')
  t.after(()=>dom.window.close())
  for(const name of ['window','document','NodeFilter','Element','HTMLElement','DOMParser','Node'])globalThis[name]=dom.window[name]
  const entry={body:resolve(root,'src/formulaBody.ts'),engine:resolve(root,'src/formulaRenderer.ts')}
  const result=await build({root,logLevel:'error',build:{write:false,lib:{entry,formats:['es']}}})
  const files=new Map(),entries={}
  for(const chunk of (result[0]??result).output){
    if(chunk.type!=='chunk')continue
    const url='linkgo-build:///'+chunk.fileName
    files.set(url,chunk.code)
    if(chunk.isEntry)entries[chunk.name]=url
  }
  const downloads=[]
  const hooks=registerHooks({
    resolve(name,ctx,next){
      if(name.startsWith('linkgo-build:')||ctx.parentURL?.startsWith('linkgo-build:')){
        return {url:new URL(name,ctx.parentURL).href,shortCircuit:true}
      }
      if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
      return next(name,ctx)
    },
    load(url,ctx,next){
      if(!files.has(url))return next(url,ctx)
      if(url.includes('mathjax-extra-paths'))downloads.push(url)
      return {shortCircuit:true,format:'module',source:files.get(url)}
    }
  })
  t.after(()=>hooks.deregister())
  const original=await import('../../studio/src/formulaBody.ts')
  const bundled=await import(entries.body)
  const sample=[
    '$x_i+y^2$', '$\\alpha+\\beta=\\pi$', '$\\ell$', '$B_t^{\\mathrm{audio}}$',
    '$$\\sum_{i=1}^nw_i x_i$$', '$$\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$',
    '$\\mathbf{A}\\mathbf{x}=\\mathbf{b}$', '$\\mathbb{E}[X]$', '$\\mathcal{L}$',
    '$\\hat{x}+\\bar{v}$', '$\\forall v\\in V,\\quad v\\ne 0$', '$\\text{中文}$',
    '$\\int_0^1f(x)\\,dx$', '$\\operatorname{softmax}(x)$',
    '$$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$$'
  ].map(tex=>'<p>'+tex+'</p>').join('')
  for(const target of [undefined,'primebot','wechat']){
    assert.equal(bundled.formulaBody(sample,target),original.formulaBody(sample,target))
  }
  assert.deepEqual(downloads,[])
  const tagged='<p>见 $\\eqref{test}$</p><p>$$x\\tag{5}\\label{test}$$</p>'
  const unusual=tagged+'<p>$\\mathfrak{ABC}$</p><p>$$\\mathsf{YZ}+\\mathtt{UV}$$</p>'
  async function requestFamily(body,group){
    const before=downloads.length
    const requests=[]
    for(const target of [undefined,'wechat']){
      assert.throws(()=>bundled.formulaBody(body,target),error=>{
        if(typeof error.load!=='function')return false
        requests.push(error.load())
        return true
      })
    }
    assert.equal(requests[0],requests[1])
    await Promise.all(requests)
    assert.equal(downloads.length,before+1)
    assert.ok(downloads.at(-1).includes('extra-paths-'+group),downloads.at(-1))
    assert.equal(bundled.formulaBody(body),original.formulaBody(body))
  }
  await requestFamily('<p>$\\mathfrak{ABC}$</p>','letters')
  await requestFamily(unusual,'styles')
  await requestFamily('<p>$\\subsetneq$</p>','symbols')
  for(const target of [undefined,'primebot','wechat']){
    assert.equal(bundled.formulaBody(unusual,target),original.formulaBody(unusual,target))
  }
  assert.match(bundled.formulaBody(tagged,'primebot'),/见 \(5\)/)
  assert.throws(()=>bundled.formulaBody('<p>$\\frac{x}$</p>','wechat'),/第 1 处公式转换失败/)
  assert.equal(downloads.length,3)
  const baseline=(await import('../../studio/src/formulaRenderer.ts')).output.font.variant
  const actual=(await import(entries.engine)).output.font.variant
  let paths=0
  for(const [style,{chars}] of Object.entries(baseline)){
    for(const [code,value] of Object.entries(chars)){
      if(value[3]?.p===undefined)continue
      assert.equal(actual[style].chars[code]?.[3]?.p,value[3].p,style+' '+code)
      paths++
    }
  }
  assert.ok(paths>1000)
  t.diagnostic('Verified '+paths+' SVG paths')
})
