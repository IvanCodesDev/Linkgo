import {spawnSync} from 'node:child_process'
import {readFileSync,existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const studio=new URL('../apps/studio/',import.meta.url)
const pkg=JSON.parse(readFileSync(new URL('package.json',studio),'utf8'))
const deps=Object.keys({...pkg.dependencies,...pkg.devDependencies})
if(deps.some(name=>!existsSync(new URL('node_modules/'+name+'/package.json',studio)))){
  console.log('正在安装本地文章编辑器依赖…')
  const npm=process.env.npm_execpath
  if(!npm)throw Error('请在项目根目录运行 npm start')
  const result=spawnSync(process.execPath,[npm,'ci'],{cwd:fileURLToPath(studio),stdio:'inherit'})
  if(result.error)throw result.error
  if(result.status!==0)process.exit(result.status??1)
}
await import('../apps/studio/scripts/dev.mjs')
