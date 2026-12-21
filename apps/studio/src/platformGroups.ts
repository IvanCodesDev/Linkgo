import {isTarget} from './deliveryTargets.ts'

export type Groups={name:string,ids:string[]}[]
const key='linkgo.platform-groups.v1'
function parse(value:unknown):Groups{
  if(!Array.isArray(value)||value.length>200)throw Error('组合数量超过上限')
  const names=new Set<string>()
  return value.map(g=>{
    if(!g||typeof g.name!=='string'||!g.name.trim()||g.name.length>30||!Array.isArray(g.ids)||
      g.ids.length>100||names.has(g.name.trim()))throw Error('请检查组合名称及平台列表')
    const name=g.name.trim()
    names.add(name)
    const ids=[...new Set<string>(g.ids.filter((id:unknown)=>typeof id==='string'&&isTarget(id)))]
    if(!ids.length)throw Error('组合中没有可用的平台')
    return {name,ids}
  })
}
export function readGroups():Groups{
  return parse(JSON.parse(localStorage.getItem(key)??'[]'))
}
export function saveGroups(value:Groups){
  const groups=parse(value)
  localStorage.setItem(key,JSON.stringify(groups))
  return groups
}
export function exportGroups(){
  return JSON.stringify({format:'linkgo-groups-v1',groups:readGroups()})
}
export async function importGroups(file:File){
  if(file.size>256*1024)throw Error('组合文件过大')
  const json=JSON.parse(await file.text())
  if(json?.format!=='linkgo-groups-v1')throw Error('请使用 LinkGo 导出的组合文件')
  const groups=parse(json.groups)
  const before=readGroups()
  const added=groups.filter(g=>!before.some(old=>old.name===g.name))
  return {groups:saveGroups([...before,...added]),count:added.length}
}
