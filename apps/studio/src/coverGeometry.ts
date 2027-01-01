import type {Target} from './tasks'

export const ratios={'原比例':0,'2.35:1':2.35,'16:9':16/9,'4:3':4/3,'1:1':1,'3:4':3/4,'9:16':9/16,'5:2':5/2,'3:1':3}
export type Ratio=keyof typeof ratios
export type Size={width:number,height:number}
// Centre coordinates are fractions of the full, orientation-corrected original.
export type Crop={ratio:Ratio,x:number,y:number,zoom:number}
export type SavedCrop=Crop & {original:string}

// LinkGo defaults for the article surface, not platform validation rules.
// Inline-only destinations use a preset only on explicit adjustment.
type Preset=Size & {ratio:Ratio}
const landscape:Preset={ratio:'16:9',width:1280,height:720}
const portrait:Preset={ratio:'3:4',width:1080,height:1440}
export const coverPresets:Record<Target,Preset|null>={
  wechat:{ratio:'2.35:1',width:900,height:383},
  juejin:landscape,zhihu:landscape,weibo:landscape,toutiao:landscape,
  douyin:portrait,xiaohongshu:portrait,
  x:{ratio:'5:2',width:1250,height:500},
  notion:{ratio:'3:1',width:1500,height:500},
  huawei:landscape,huaweidev:landscape,primebot:landscape,modelscope:landscape,aistudio:landscape,
  csdn:landscape,tencent:landscape,'51cto':landscape,infoq:landscape,aliyun:landscape,
  volcengine:landscape,oschina:landscape,cnblogs:landscape,sohu:landscape,netease:landscape,
  bilibili:landscape,baijiahao:null,
  feishu:null,yuque:null,dingtalk:null,tencentdocs:null,obsidian:null,
  googledev:null,microsoft:null,reddit:null,stackoverflow:null
}
export function defaultCrop(id?:Target){
  return centered(id?coverPresets[id]?.ratio:'原比例')
}
export function presetSize(id:Target|undefined,crop:Crop){
  const preset=id&&coverPresets[id]
  return preset&&crop.ratio===preset.ratio?{width:preset.width,height:preset.height}:undefined
}
export function ratioChoices(id:Target|undefined,current:Ratio){
  const preset=id&&coverPresets[id]
  return (Object.keys(ratios) as Ratio[]).filter(r=>r!=='5:2'&&r!=='3:1'||r===current||r===preset?.ratio)
}
export function centered(ratio:Ratio='原比例'):Crop{return {ratio,x:.5,y:.5,zoom:1}}
export function validCrop(c:SavedCrop){
  return c&&typeof c.original==='string'&&/^\/_linkgo\/files\/image\/[a-f0-9]{64}$/.test(c.original)&&
    typeof c.ratio==='string'&&Object.hasOwn(ratios,c.ratio)&&
    [c.x,c.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1)&&Number.isFinite(c.zoom)&&c.zoom>=1&&c.zoom<=3
}

const bound=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n))
export function rectangle(size:Size,crop:Crop){
  const {width:w,height:h}=size
  const aspect=ratios[crop.ratio]||w/h
  const width=Math.min(w,h*aspect)/crop.zoom,height=Math.min(h,w/aspect)/crop.zoom
  return {width,height,left:bound(w*crop.x-width/2,0,w-width),top:bound(h*crop.y-height/2,0,h-height)}
}
export function moveCrop(size:Size,crop:Crop,dx:number,dy:number):Crop{
  const r=rectangle(size,crop)
  const x=bound(r.left-dx*r.width,0,size.width-r.width)
  const y=bound(r.top-dy*r.height,0,size.height-r.height)
  return {...crop,x:(x+r.width/2)/size.width,y:(y+r.height/2)/size.height}
}

export function outputSize({width,height}:Size,maxEdge=2048):Size{
  const scale=Math.min(1,maxEdge/Math.max(width,height))
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))}
}
