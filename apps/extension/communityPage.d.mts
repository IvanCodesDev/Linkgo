// The studio can only measure a detached projection. Editor actions are
// private to the extension worker and its isolated tab.
type PictureRange={from:number,to:number,html?:boolean,linkEnd?:number,wrapper?:{from:number,to:number,href:string}}
type MeasureInput={
  html:string,markdown:string,images:{marker:string,source:string}[],
  postPictures?:PictureRange[],publicLinks?:string[],recordPlan:true
}
export function postPage(platform:'reddit'|'stackoverflow',action:'measure',input:MeasureInput):
  Promise<{error:string}|{picturePlan:string,markdownSize:number,textSize:number}>
