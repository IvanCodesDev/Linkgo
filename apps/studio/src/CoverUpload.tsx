import {useLayoutEffect,useRef,useState} from 'react'
import {imageFile,storeFile} from './articleFiles'
import {deferredView} from './deferredView'
import type {Draft} from './data'
import type {Target} from './tasks'
import type {SavedCrop} from './coverGeometry'

const CropDialog=deferredView('调整封面',async()=>(await import('./CoverCropDialog')).CoverCropDialog)
export type CoverProps={
  cover?:string,crop?:SavedCrop,inheritedCrop?:SavedCrop,platform?:Target,previewVersion?:number,
  batch?:{article:Draft,update:(patch:Partial<Draft>)=>void},
  onChange:(url?:string,crop?:SavedCrop)=>void,onBusy:(busy:boolean)=>void
}
export function CoverUpload(props:CoverProps){
  const {cover,crop,onChange,onBusy,previewVersion}=props
  const article=props.batch?.article
  const count=article?.targets.filter(id=>id!=='baijiahao'&&article.variants?.[id]?.coverCrop).length
  const [editing,setEditing]=useState(false)
  const picker=useRef<HTMLInputElement>(null)
  const pending=useRef<AbortController|null>(null)
  const change=useRef(onChange)
  useLayoutEffect(()=>{change.current=onChange})
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  function cancel(){
    pending.current?.abort()
    pending.current=null
    setBusy(false)
    onBusy(false)
  }
  useLayoutEffect(()=>()=>{
    pending.current?.abort()
    pending.current=null
    onBusy(false)
  },[onBusy])
  // Picking a different body image takes precedence over an older upload.
  useLayoutEffect(()=>{if(pending.current)cancel()},[cover])
  async function upload(file:File){
    if(pending.current)return
    const request=new AbortController()
    pending.current=request
    setBusy(true);onBusy(true);setError('')
    let url=''
    try{
      file=await imageFile(file)
      request.signal.throwIfAborted()
      if(!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type))throw new Error('请选择 JPG、PNG、WebP 或 GIF 图片')
      url=URL.createObjectURL(file)
      const img=new Image()
      img.src=url
      await img.decode().catch(()=>{throw new Error('无法读取这张图片，请重新选择')})
      request.signal.throwIfAborted()
      const src=await storeFile(file,request.signal)
      if(!request.signal.aborted)change.current(src)
    }catch(err){if(!request.signal.aborted)setError(err instanceof Error?err.message:'封面保存失败')}
    finally{
      if(url)URL.revokeObjectURL(url)
      if(pending.current===request){pending.current=null;setBusy(false);onBusy(false)}
    }
  }
  return <div className="cover-upload">
    {cover&&<img key={previewVersion} src={cover} alt="文章封面" referrerPolicy="no-referrer"/>}
    <button type="button" disabled={busy} onClick={()=>picker.current?.click()}>{busy?'正在保存封面…':cover?'更换封面':'上传封面'}</button>
    {busy?<button type="button" onClick={cancel}>取消上传</button>:cover&&<>
      <button type="button" className="crop-entry" onClick={()=>{setEditing(true);setError('')}}>调整封面</button>
      {crop&&<button type="button" onClick={()=>{onChange(crop.original);setError('')}}>恢复原图</button>}
      <button type="button" onClick={()=>{onChange();setError('')}}>移除封面</button>
      {editing&&<CropDialog key={cover} {...props} cover={cover} close={()=>setEditing(false)}/>}
    </>}
    {!!count&&<span className="muted" role="status">{count} 个平台已单独裁剪</span>}
    <input ref={picker} hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif,.jfif,.apng" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void upload(file)}}/>
    {error&&<span role="alert">{error}</span>}
  </div>
}
