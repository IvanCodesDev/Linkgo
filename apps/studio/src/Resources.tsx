import {useEffect,useRef} from 'react'
import {File,Music2,Video,Image as Picture,X} from 'lucide-react'
import {fileKinds,articleResources} from './articleFiles'

export type Resource=ReturnType<typeof articleResources>[number]
export function Resources({items,close,rename,replace,remove}:{items:Resource[],close:()=>void,rename:(item:Resource,name:string)=>void,replace:(item:Resource)=>void,remove:(item:Resource)=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{dialog.current?.showModal()},[])
  return <dialog ref={dialog} className="resources" aria-labelledby="resources-label" onCancel={close}>
    <div className="modal-head"><h2 id="resources-label">文章文件</h2><button aria-label="关闭" onClick={close}><X/></button></div>
    {!items.length&&<p className="muted">当前文章还没有图片或附件。</p>}
    {items.map((item,index)=>{
      const Icon={image:Picture,video:Video,audio:Music2,file:File}[item.kind]
      return <div className="resource-row" key={item.url+'-'+index}><Icon/><div>
        <form onSubmit={e=>{e.preventDefault();rename(item,String(new FormData(e.currentTarget).get('name')||''))}}>
          <input name="name" aria-label={'第 '+(index+1)+' 个文件的名称'} defaultValue={item.label} required/><button>保存名称</button>
        </form><div className="resource-actions"><span>{fileKinds[item.kind]}</span><button onClick={()=>replace(item)}>替换</button><button onClick={()=>remove(item)}>从正文移除</button></div>
      </div></div>
    })}
  </dialog>
}
