import extensionPackage from '../../extension/manifest.json' with {type:'json'}

// Compare the browser's numeric version only. Keep the release name for display.
export const extensionRelease=extensionPackage.version_name??extensionPackage.version
export function extensionLabel(version?:string){
  return version===extensionPackage.version?extensionRelease:version
}
export function olderPackage(version?:string){
  if(typeof version!=='string'||!/^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(version))return false
  const current=version.split('.').map(Number)
  const packaged=extensionPackage.version.split('.').map(Number)
  for(let i=0;i<4;i++){
    const delta=(current[i]??0)-(packaged[i]??0)
    if(delta)return delta<0
  }
  return false
}
