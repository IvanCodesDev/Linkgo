import {useEffect,useRef,useState} from 'react'
import {storeFile} from './articleFiles'

export function CoverUpload({cover,onChange,onBusy}:{cover?:string,onChange:(url?:string)=>void,onBusy:(busy:boolean)=>void}){
  const picker=useRef<HTMLInputElement>(null)
  const live=useRef(true)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{live.current=true;return ()=>{live.current=false;onBusy(false)}},[onBusy])
  async function upload(file:File){
    setBusy(true);onBusy(true);setError('')
    const url=URL.createObjectURL(file)
    try{
      if(!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type))throw new Error('请选择 JPG、PNG、WebP 或 GIF 图片')
      const img=new Image()
      img.src=url
      await img.decode().catch(()=>{throw new Error('无法读取这张图片，请重新选择')})
      const src=await storeFile(file)
      if(live.current)onChange(src)
    }catch(err){if(live.current)setError(err instanceof Error?err.message:'封面保存失败')}
    finally{URL.revokeObjectURL(url);if(live.current){setBusy(false);onBusy(false)}}
  }
  return <div className="cover-upload">
    {cover&&<img src={cover} alt="文章封面"/>}
    <button type="button" disabled={busy} onClick={()=>picker.current?.click()}>{busy?'正在保存封面…':cover?'更换封面':'上传封面'}</button>
    {cover&&<button type="button" disabled={busy} onClick={()=>{onChange();setError('')}}>移除封面</button>}
    <input ref={picker} hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void upload(file)}}/>
    {error&&<span role="alert">{error}</span>}
  </div>
}
