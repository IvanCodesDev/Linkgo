import type {Destination} from './data'

type Directory=FileSystemDirectoryHandle & {
  queryPermission:(options:{mode:'readwrite'})=>Promise<PermissionState>
  requestPermission:(options:{mode:'readwrite'})=>Promise<PermissionState>
}
export type Vault={root:Directory,account:string}
const access={mode:'readwrite'} as const
const picker=()=>(window as Window & {showDirectoryPicker?:(options:{mode:'readwrite',id:string})=>Promise<Directory>}).showDirectoryPicker
export const supportsVault=()=>!!picker()&&!!window.indexedDB&&!!window.navigator.locks

// Studio keeps the handle, never an absolute path. Task history and exports
// contain only a display name and an opaque ID, not filesystem permissions.
async function vaultRequest<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore)=>IDBRequest<T>){
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const open=indexedDB.open('linkgo-obsidian',1)
    open.onupgradeneeded=()=>open.result.createObjectStore('vault')
    open.onsuccess=()=>resolve(open.result)
    open.onerror=()=>reject(open.error)
  })
  try{
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction('vault',mode)
      const request=run(tx.objectStore('vault'))
      tx.oncomplete=()=>resolve(request.result)
      tx.onabort=()=>reject(tx.error)
    })
  }finally{db.close()}
}
export async function vaultRecord<T>(key:string,write?:T|null):Promise<T|undefined>{
  if(write===undefined)return vaultRequest('readonly',store=>store.get(key))
  if(write===null)await vaultRequest('readwrite',store=>store.delete(key))
  else await vaultRequest('readwrite',store=>store.put(write,key))
}
export async function reservedNoteNames(account:string){
  const prefix='note:'+account+':'
  const range=IDBKeyRange.bound(prefix,prefix+'\uffff')
  const plans=await vaultRequest('readonly',store=>store.getAll(range))
  return new Set<string>(plans.flatMap(p=>typeof p?.name==='string'?[p.name.normalize('NFC').toLowerCase()]:[]))
}
export const lastVault=()=>vaultRecord<Vault>('current')
export const forgetVault=()=>vaultRecord('current',null)
export const vaultLocation=({root,account}:Vault):Destination=>({account,id:root.name,label:root.name+' / LinkGo'})
export async function writable(vault:Vault,ask=false){
  const status=ask?await vault.root.requestPermission(access):await vault.root.queryPermission(access)
  if(status!=='granted')return false
  try{await vault.root.getDirectoryHandle('.obsidian')}
  catch{throw Error('请选择包含 .obsidian 文件夹的仓库根目录')}
  return true
}
export async function chooseVault(){
  const select=picker()
  if(!select)throw Error('请在桌面版 Chrome 或 Edge 中选择本地仓库')
  const root=await select.call(window,{mode:'readwrite',id:'linkgo-obsidian'})
  const prior=await lastVault()
  const account=prior&&await root.isSameEntry(prior.root)?prior.account:crypto.randomUUID()
  const vault={account,root}
  if(!await writable(vault))throw Error('需要仓库读写权限才能保存笔记')
  await vaultRecord('current',vault)
  return vault
}
export async function selectedVault(target:Destination|undefined,ask=false){
  const vault=await lastVault()
  if(!vault||vault.account!==target?.account||vault.root.name!==target.id)
    throw Error('保存位置已更改，请重新选择仓库并分发')
  if(!await writable(vault,ask))throw Error('仓库写入权限已失效，点击重试重新授权')
  return vault
}
