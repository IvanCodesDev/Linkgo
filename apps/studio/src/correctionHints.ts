import {readIntegrity} from '../../extension/deliveryIntegrity.mjs'
import {deliverySnapshot,postPictureSummary} from './deliverySnapshot'
import {renderDraftBody} from './markdown'
import {contentDifferences,type LocalTask,type Target} from './tasks'
import {forTarget} from './variants'

// A saved receipt without explicit differences needs no extra UI. Only
// resolve locations against the frozen article, never a newer editor copy.
export function deliveryCorrection(task:LocalTask,id:Target){
  const result=task[id]
  if(task.cancelledAt||result?.state!=='created')return
  const fields=contentDifferences(result,id)
  if(!fields.length)return
  const review=result.url||result.mediaId?{label:fields.join('、'),done:!!result.contentReviewed}:undefined
  if(result.contentReviewed)return review?{review}:undefined

  const proof=readIntegrity(result.integrity,id)
  if(!proof)return
  const {changedHeading,changedImage,changedLink,changedTable,changedTableRow,changedTableColumn,
    changedCode,changedCodeLine,picturePlan}=proof
  const article=forTarget(task.article,id)
  const details:string[]=[]
  let missingPictures:boolean|undefined
  let snapshot:ReturnType<typeof deliverySnapshot>|undefined
  if(changedHeading||changedImage||changedLink||changedTable||changedCode||picturePlan){
    try{snapshot=deliverySnapshot(renderDraftBody(article))}
    catch{ /* Old receipts may lack a readable article. Omit unverified positions. */ }
  }
  if(proof.headings==='changed')details.push(changedHeading&&snapshot&&changedHeading<=snapshot.headings?'第 '+changedHeading+' 个小标题':'小标题层级')
  if(proof.wordSpacing==='changed')details.push('正文空格')
  if(proof.listNumbering==='changed')details.push('列表编号')
  if(proof.imagePositions==='changed'){
    const count=snapshot?snapshot.images+snapshot.math+(article.cover&&!snapshot.first(article.cover)?1:0):0
    details.push(changedImage&&changedImage<=count?'第 '+changedImage+' 处图片的位置':'图片位置')
  }
  if(proof.links==='changed')details.push(changedLink&&snapshot&&changedLink<=snapshot.links?'第 '+changedLink+' 个文字链接':'文字链接')
  if(proof.tables==='changed'){
    const table=changedTable&&snapshot&&changedTable<=snapshot.tables?'第 '+changedTable+' 张表格':'表格'
    details.push(changedTable&&changedTableRow&&changedTableColumn&&snapshot?.hasCell(changedTable,changedTableRow,changedTableColumn)?
      table+'的第 '+changedTableRow+' 行第 '+changedTableColumn+' 列':table)
  }
  if(proof.code==='changed'){
    const block=changedCode&&snapshot&&changedCode<=snapshot.code?'第 '+changedCode+' 个代码块':'代码内容和缩进'
    details.push(changedCode&&changedCodeLine&&snapshot?.hasLine(changedCode,changedCodeLine)?
      block+'的第 '+changedCodeLine+' 行':block)
  }
  const hints=details.length?['请核对'+details.join('、')]:[]
  if(picturePlan&&/[pt]/.test(picturePlan)){
    // A cover reused as the first illustration occupies just one position.
    const offset=article.cover&&snapshot&&!snapshot.first(article.cover)?1:0
    if(snapshot&&picturePlan.length===snapshot.images+offset){
      missingPictures=true
      if(offset&&picturePlan[0]!=='l')hints.push('待补配图 1（封面）')
      const {message,missing}=postPictureSummary(picturePlan,offset)
      if(missing)hints.push(message.length>80?'待补 '+missing+' 处配图':message)
    }else hints.push('请在草稿中核对待补图号')
  }
  return {hint:hints.join('，'),missingPictures,review}
}
