import assert from 'node:assert/strict'
import {after} from 'node:test'
import {registerHooks} from 'node:module'
import {JSDOM} from 'jsdom'
import {cyclingMarkdown,places} from '../../studio/scripts/cyclingSample.mjs'
import {prepareToutiaoHtml} from '../../extension/toutiaoHeadings.js'

// Use the same Markdown and platform math conversion as the development
// acceptance page. Replace the rasterization/upload boundary with tiny files.
const dom=new JSDOM('',{url:'http://127.0.0.1:5176'})
for(const name of ['window','document','NodeFilter','Node','HTMLElement','Element','DOMParser'])globalThis[name]=dom.window[name]
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
after(()=>{hooks.deregister();dom.window.close()})
const {renderMarkdown}=await import('../../studio/src/markdown.ts')
const {formulaBody}=await import('../../studio/src/formulaBody.ts')
export function cyclingBody(platform){
  const png=id=>'data:image/png;base64,'+btoa(String(id))
  const images=new Map(places.map((_,i)=>['linkgo-image/flow-'+i,png(i)]))
  const body=renderMarkdown(cyclingMarkdown('LG17H'),images)
  const box=document.createElement('article')
  box.innerHTML=formulaBody(body,platform)
  assert.equal(box.querySelectorAll('h1,h2,h3,h4,h5,h6').length,18)
  assert.equal(box.querySelectorAll('pre').length,4)
  assert.equal(box.querySelectorAll('table').length,1)
  assert.equal(box.querySelectorAll('img').length,12)
  box.querySelector('img.math-display').src=png(11)
  if(['infoq','xiaohongshu'].includes(platform))box.insertAdjacentHTML('afterbegin','<p><img alt="文章封面" src="'+png(0)+'"></p>')
  return ['infoq','xiaohongshu'].includes(platform)?prepareToutiaoHtml(box.innerHTML,platform):box.innerHTML
}
