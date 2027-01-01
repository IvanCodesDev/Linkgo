import {bundledStudio} from './extensionClient'
import {isDingTalkPlaceholder} from '../scripts/clipboardCdn.mjs'

type Site={origins:string[]}
type Permissions={contains:(site:Site)=>Promise<boolean>,request:(site:Site)=>Promise<boolean>}
function permissionApi(){
  if(!bundledStudio()||window.top!==window)return
  return (window as Window & {chrome?:{permissions?:Permissions}}).chrome?.permissions
}

// A pasted address must never turn into a wildcard, a local network
// permission, a credential-bearing origin, or a request for another scheme.
function publicHost(host:string){
  return host.length<=253&&host.includes('.')&&!/\.(?:local|localhost|internal|home\.arpa|lan|home|localdomain|corp|onion|\d+)$/.test(host)&&
    host.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
}
export function publicPicture(url:URL,allowDisplayOnly=false){
  return (url.protocol==='https:'||allowDisplayOnly&&url.protocol==='http:')&&
    !url.username&&!url.password&&!url.port&&publicHost(url.hostname)&&!isDingTalkPlaceholder(url)
}

export class ImageHostNeeded extends Error{
  host:string
  constructor(host:string){
    super('未能读取原图，可允许访问该图床后重试')
    this.host=host
  }
}

// Inspect decoded names, never rebuild the query. CNAMEs and S3-compatible
// stores can use the same credentials without a recognizable vendor suffix.
const vendorKey=/^x-(?:amz|goog|oss|obs|tos|cos|bce)-(?:access-key-id|credential|security-token|signature|signedheaders|policy|expires)$/i
const storageKey=/^(?:(?:oss|aws)?accesskeyid|googleaccessid|signature|authorization|security-token|q-(?:signature|ak|sign-time|key-time)|auth_key|_upt|access_token|token|sig|key-pair-id)$/i
export function signedStorageUrl(url:URL){
  for(const key of url.searchParams.keys())if(vendorKey.test(key)||storageKey.test(key))return true
  return false
}

export function privateImageUrl(url:URL){
  if(url.username||url.password||signedStorageUrl(url))return true
  for(const key of url.searchParams.keys()){
    if(/^(?:x-amz-.+|x-signature|tmpcode|(?:x-orig-)?(?:sign|authkey|expires))$/i.test(key))return true
  }
  return false
}

// Only offer access following a failed direct fetch. Do not treat an
// explicit HTTP error, decoding error or timeout as a missing permission.
export async function missingImageAccess(url:URL){
  if(!publicPicture(url))return false
  const api=permissionApi()
  if(!api?.contains||!api.request)return false
  try{return !await api.contains({origins:[url.origin+'/*']})}
  catch{return false}
}

// Called synchronously from the editor button. One exact host per pattern,
// including for articles that use multiple unrelated image services.
export async function requestImageAccess(hosts:readonly string[]){
  const api=permissionApi()
  if(!api||!hosts.length||!hosts.every(publicHost))return false
  const origins=Array.from(new Set(hosts),host=>'https://'+host+'/*')
  try{return await api.request({origins})}
  catch{return false}
}
