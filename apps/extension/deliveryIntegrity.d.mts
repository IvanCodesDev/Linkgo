export type IntegrityChecks={
  version:1
  platform:string
  title?:'match'
  headings?:'match'|'changed'
  changedHeading?:number
  wordSpacing?:'changed'
  listNumbering?:'changed'
  body?:'markdown'|'text'|'blocks'|'html'|'file'
  images?:'references'|'count'|'positions'|'loaded'|'bytes'|'files'|'links'
  imagePositions?:'match'|'adjacent'|'changed'
  changedImage?:number
  links?:'match'|'changed'
  changedLink?:number
  picturePlan?:string
  tables?:'source'|'count'|'grid'|'cells'|'changed'
  changedTable?:number
  changedTableRow?:number
  changedTableColumn?:number
  formulas?:'source'|'equations'
  code?:'source'|'text'|'count'|'changed'
  changedCode?:number
  changedCodeLine?:number
  excerpt?:'match'|'field'
  cover?:'reference'|'bytes'|'file'
}
export function readPicturePlan(value:unknown,platform:string):string|undefined
export function readIntegrity(value:unknown,platform:string):IntegrityChecks|undefined
export function browserErrorPage(message:unknown):boolean
export function numberedReceipt(platform:string,message?:string):{id:string,detail:string}|undefined
