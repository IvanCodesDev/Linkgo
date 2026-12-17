import {Component,lazy,Suspense,type ComponentType} from 'react'

// A failed chunk load must not unmount the rest of the workbench or discard
// in-memory edits. React.lazy caches failures, so retry with a fresh loader.
export function deferredView<Props extends object>(label:string,load:()=>Promise<ComponentType<Props>>){
  let pending:Promise<ComponentType<Props>>|undefined
  const start=()=>pending??=load()
  const create=()=>lazy(async()=>({default:await start()}))
  let View=create()
  return class DeferredView extends Component<Props>{
    static preload(){
      void start().catch(()=>{pending=undefined})
    }
    state={failed:false}
    static getDerivedStateFromError(){return {failed:true}}
    retry=()=>{
      pending=undefined
      View=create()
      this.setState({failed:false})
    }
    render(){
      if(this.state.failed)return <div className="save-warning" role="alert">{label}暂时无法加载。<button onClick={this.retry}>重新加载</button></div>
      return <Suspense fallback={<p className="subline" role="status">正在加载{label}…</p>}><View {...this.props}/></Suspense>
    }
  }
}
