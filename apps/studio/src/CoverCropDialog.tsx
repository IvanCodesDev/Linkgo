import {useLayoutEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {Minus,Plus,RotateCcw,X} from 'lucide-react'
import {Choice} from './Choice'
import {platforms} from './data'
import type {CoverProps} from './CoverUpload'
import type {Target} from './tasks'
import {isTarget,targets} from './deliveryTargets'
import {usesNativeCover} from './deliveryFormats'
import {coverPresets,defaultCrop,moveCrop,outputSize,presetSize,ratioChoices,rectangle,type Crop} from './coverGeometry'
import {loadCover,saveCovers,type CoverKey,type CoverSource,type CroppedCover} from './coverImage'
import './coverCrop.css'

const platformInfo=new Map(platforms.map(([id,name,icon])=>[id,{name,icon}]))

function Stage({bitmap,crop,change}:{bitmap:ImageBitmap,crop:Crop,change:(c:Crop)=>void}){
  const canvas=useRef<HTMLCanvasElement>(null)
  const drag=useRef<{id:number,x:number,y:number,initial:Crop}|null>(null)
  const rect=rectangle(bitmap,crop)
  const aspect=rect.width/rect.height
  useLayoutEffect(()=>{
    const node=canvas.current!
    const preview=outputSize(bitmap,2048)
    node.width=preview.width
    node.height=preview.height
    node.getContext('2d')?.drawImage(bitmap,0,0,preview.width,preview.height)
  },[bitmap])
  return <div className="crop-stage">
    <div className="crop-frame" style={{aspectRatio:aspect,width:'min(94cqw,'+aspect*91+'cqh)'}}
      tabIndex={0} role="group" aria-label="裁剪区域，拖动图片或使用方向键调整位置"
      onPointerDown={e=>{
        if(e.button!==0||!e.isPrimary)return
        e.currentTarget.focus({preventScroll:true})
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,initial:crop}
      }}
      onLostPointerCapture={()=>{drag.current=null}}
      onPointerMove={e=>{
        const d=drag.current
        if(!d||d.id!==e.pointerId)return
        const box=e.currentTarget.getBoundingClientRect()
        change(moveCrop(bitmap,d.initial,(e.clientX-d.x)/box.width,(e.clientY-d.y)/box.height))
      }}
      onKeyDown={e=>{
        const step=e.shiftKey ? .1 : .015
        const dx=e.key==='ArrowLeft'?-step:e.key==='ArrowRight'?step:0
        const dy=e.key==='ArrowUp'?-step:e.key==='ArrowDown'?step:0
        if(dx||dy){e.preventDefault();change(moveCrop(bitmap,crop,dx,dy))}
      }}>
      <canvas ref={canvas} style={{width:bitmap.width/rect.width*100+'%',height:bitmap.height/rect.height*100+'%',
        left:-rect.left/rect.width*100+'%',top:-rect.top/rect.height*100+'%'}}/>
      <div className="crop-guide" aria-hidden="true"/>
      <div className="crop-corners" aria-hidden="true"/>
    </div>
  </div>
}

function placement(id:Target){
  if(id==='zhihu')return '独立封面或正文首图'
  if(id==='obsidian')return '笔记属性'
  return usesNativeCover(id)?'独立封面':'正文首图'
}

function iconFor(key:string){
  const info=isTarget(key)&&platformInfo.get(key)
  return info?'/assets/platforms/'+info.icon:undefined
}

export function CoverCropDialog({cover,crop,inheritedCrop,platform,batch,onBusy,onChange,close}:CoverProps & {cover:string,close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  const controller=useRef<AbortController|null>(null)
  const [source,setSource]=useState<CoverSource>()
  const [error,setError]=useState('')
  const [saving,setSaving]=useState(false)
  const [retry,setRetry]=useState(0)
  const variants=batch?.article.variants
  const available=batch?.article.targets.filter(isTarget).filter(id=>id!=='baijiahao'&&variants?.[id]?.cover!=='')??[]
  const [key,setKey]=useState<CoverKey>(()=>platform??available.find(id=>usesNativeCover(id)&&coverPresets[id])??available[0]??'general')
  const id=key==='general'?undefined:key
  const preset=id&&coverPresets[id]
  const options=[['general','通用封面'],...available.map(k=>[k,platformInfo.get(k)?.name??targets[k].name])]
  // Only changed compositions and the one being confirmed are saved.
  // Browsing the list must never change a cover or a distribution target.
  const [changes,setChanges]=useState<Partial<Record<CoverKey,Crop>>>({})
  const saved=platform||!id?crop:variants?.[id]?.coverCrop
  const current=changes[key]??saved??defaultCrop(id)
  function original(k:CoverKey){
    const custom=k==='general'?undefined:variants?.[k]
    return custom?.coverCrop?.original||custom?.cover||crop?.original||inheritedCrop?.original||cover
  }
  const src=original(key)
  function change(value:Crop){
    setChanges(prev=>({...prev,[key]:value}))
    setError('')
  }

  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])
  useLayoutEffect(()=>{
    if(!saving)return
    onBusy(true)
    return ()=>onBusy(false)
  },[onBusy,saving])
  useLayoutEffect(()=>{
    const request=new AbortController()
    controller.current=request
    let loaded:CoverSource|undefined
    setError('')
    setSource(undefined)
    loadCover(src,request.signal).then(result=>{
      if(request.signal.aborted){result.bitmap.close();return}
      loaded=result
      setSource(result)
    },err=>{
      if(!request.signal.aborted)setError(err instanceof Error&&err.message.includes('6400 万')?err.message:
        '无法读取原图。请检查图片是否可用，或重新上传本地封面。')
    })
    return ()=>{request.abort();loaded?.bitmap.close()}
  },[src,retry])

  async function save(){
    const signal=controller.current?.signal
    if(!signal||signal.aborted||!source||saving)return
    setSaving(true)
    setError('')
    try{
      const groups=new Map<string,Map<CoverKey,Crop>>()
      const keys:CoverKey[]=platform?[platform]:['general',...available]
      for(const k of keys){
        const value=k===key?current:changes[k]
        if(!value)continue
        const path=original(k)
        if(!groups.has(path))groups.set(path,new Map())
        groups.get(path)!.set(k,value)
      }
      const result=new Map<CoverKey,CroppedCover>()
      for(const [path,choices] of groups){
        const image:CoverSource=path===src?source:await loadCover(path,signal)
        try{
          for(const [k,item] of await saveCovers(image,choices,signal))result.set(k,item)
        }finally{
          if(image!==source)image.bitmap.close()
        }
      }
      if(signal.aborted)return
      if(batch){
        const patch:Parameters<typeof batch.update>[0]={...result.get('general')}
        for(const [k,item] of result)if(k!=='general'){
          patch.variants??={...variants}
          patch.variants[k]={...variants?.[k],...item}
        }
        batch.update(patch)
      }else{
        const item=result.get(key)!
        onChange(item.cover,item.coverCrop)
      }
      close()
    }catch(err){
      if(!signal.aborted){
        setSaving(false)
        setError(err instanceof Error?err.message:'封面保存失败，请重试')
      }
    }
  }
  const rect=source&&rectangle(source.bitmap,current)
  const exact=presetSize(id,current)
  const output=rect&&(exact??outputSize(rect))
  const upscaled=exact&&rect&&Math.round(rect.width)<exact.width
  const sizes=ratioChoices(id,current.ratio)
  const name=id?(platformInfo.get(id)?.name??targets[id].name):'通用封面'
  return createPortal(<dialog ref={dialog} className="studio-options cover-crop" aria-labelledby="crop-heading"
    onCancel={e=>{e.preventDefault();e.stopPropagation();close()}}>
    <div className="modal-head">
      <h2 id="crop-heading">调整封面</h2>
      <button aria-label="关闭调整封面" onClick={close}><X/></button>
    </div>
    <div className="crop-content" inert={saving}>
      <div className="crop-head">
        {available.length?<Choice label="选择封面平台" value={key} options={options} iconFor={iconFor}
          onChange={k=>{if(k==='general'||isTarget(k)){setKey(k);if(source)setError('')}}}/>:
          <span>{id&&<img src={iconFor(id)} width="18" height="18" alt=""/>}{name}</span>}
        <button disabled={!source} onClick={()=>change(defaultCrop(id))}><RotateCcw/>重置</button>
      </div>
      <div className="crop-spec" role="status">
        {preset?<span>LinkGo 默认 {preset.width} × {preset.height} px</span>:source&&<span>默认原比例 · 原图 {source.bitmap.width} × {source.bitmap.height} px</span>}
        {id&&<span>{placement(id)}</span>}
        {output&&!exact&&<span>输出 {output.width} × {output.height} px</span>}
        {upscaled&&<span>原图较小，将放大</span>}
      </div>
      {source?<div className="crop-workspace">
        <Stage bitmap={source.bitmap} crop={current} change={change}/>
        <div className="crop-ratios" role="group" aria-label="封面比例">
          {sizes.map(r=><button key={r} aria-pressed={current.ratio===r}
            onClick={()=>change({...current,ratio:r})}>{r}</button>)}
        </div>
        <div className="crop-zoom">
          <button aria-label="缩小" disabled={current.zoom<=1} onClick={()=>change({...current,zoom:Math.max(1,current.zoom-.1)})}><Minus/></button>
          <input aria-label="缩放封面" type="range" min={1} max={3} step={.01} value={current.zoom}
            style={{backgroundSize:(current.zoom-1)*50+'% 100%'}}
            onChange={e=>change({...current,zoom:Number(e.target.value)})}/>
          <button aria-label="放大" disabled={current.zoom>=3} onClick={()=>change({...current,zoom:Math.min(3,current.zoom+.1)})}><Plus/></button>
          <output>{Math.round(current.zoom*100)}%</output>
        </div>
      </div>:<div className="crop-loading" role="status">{error?<button onClick={()=>setRetry(retry+1)}>重新读取</button>:'正在读取原图…'}</div>}
    </div>
    <div className="option-line apply-settings crop-actions">
      {error?<small role="alert">{error}</small>:<small role="status">{saving?'正在生成封面…':source?.animated?
        '动图仅裁剪首帧，原图会保留':''}</small>}
      <button onClick={close}>取消</button>
      <button className="action-btn" disabled={saving||!source} onClick={()=>void save()}>确认</button>
    </div>
  </dialog>,document.body)
}
