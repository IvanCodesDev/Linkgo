import {readConnection,saveConnection,disconnect} from './notionApi.js'

const form=document.querySelector('form')
const token=document.querySelector('#token')
const parent=document.querySelector('#parent')
const current=document.querySelector('#current')
const status=document.querySelector('#status')
const remove=document.querySelector('#disconnect')
function show(target){
  current.hidden=remove.hidden=!target
  current.textContent=target?'已连接 · '+target.label:''
  parent.value=target&&target.id!=='private'?'https://www.notion.so/'+target.id:''
  token.placeholder=target?'留空沿用当前令牌':'粘贴已启用 Notion API 的令牌'
  token.required=!target
}
show((await readConnection())?.target)
form.addEventListener('submit',async event=>{
  event.preventDefault()
  if(remove.disabled)return
  for(const button of form.querySelectorAll('button'))button.disabled=true
  status.textContent='正在核对保存位置…'
  try{
    const target=await saveConnection(token.value.trim()||(await readConnection())?.token,parent.value.trim())
    show(target)
    status.textContent='已连接，返回 LinkGo 即可继续分发。'
  }catch(error){
    status.textContent=error.message.startsWith('请连接 Notion')?'令牌无效或已过期，请重新创建并粘贴。':error.message
  }
  finally{
    token.value=''
    for(const button of form.querySelectorAll('button'))button.disabled=false
  }
})
remove.addEventListener('click',async()=>{
  await disconnect()
  token.value=''
  show()
  status.textContent='已断开连接。'
})
