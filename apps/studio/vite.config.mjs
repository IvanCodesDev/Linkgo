import {defineConfig} from 'vite'
import {readFileSync} from 'node:fs'
import mathjax from './scripts/mathjax.mjs'
import sourceImages from './scripts/sourceImages.mjs'
import feishuAuth from './scripts/feishuAuth.mjs'

export default defineConfig({
  define: {__LINKGO_VERSION__: JSON.stringify(JSON.parse(readFileSync(new URL('../extension/manifest.json',import.meta.url),'utf8')).version)},
  plugins: [sourceImages,feishuAuth,mathjax()],
  optimizeDeps:{include:['docx']},
  // Cache stable dependencies across changes to studio views. Keep CodeMirror
  // separate from React so non-editor routes don't preload the editor.
  build:{rolldownOptions:{output:{codeSplitting:{groups:[
    {name:'react-runtime',test:/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/},
    // The importer and exporter also use the parser, without CodeMirror.
    {name:'markdown-libs',test:/[\\/]node_modules[\\/](@lezer[\\/]markdown|marked|turndown|highlight\.js)[\\/]/,priority:1},
    {name:'codemirror',test:/[\\/]node_modules[\\/]@codemirror[\\/]/},
    {name:'mathjax-common',test:/virtual:mathjax-common-paths$/}
  ]}}}},
})
