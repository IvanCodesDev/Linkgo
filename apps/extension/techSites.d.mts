type TechSite={name:string,origin:string,home:string,login:string,editor:string,account:string,imageMB:number}
export const techSites:{
  cnblogs:TechSite
  modelscope:TechSite & {titleMax:number}
  aistudio:TechSite & {titleMax:number}
}
export const preparationInterrupted:string
