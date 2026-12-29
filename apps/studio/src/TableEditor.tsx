import {memo,useCallback,useLayoutEffect,useRef,useState} from 'react'
import {AlignCenter,AlignLeft,AlignRight,Plus,Minus,Undo2,Redo2} from 'lucide-react'
import {pasteGrid,type Alignment,type Grid} from './editorBlocks'
import {clipboardTable} from './gridClipboard'

type Point=[number,number]
type Snapshot={grid:Grid,cell:Point}
type Props={grid:Grid,change:(g:Grid)=>void}
type Edit=(i:number,j:number,value:string)=>void

// A keystroke changes just one line. Keep the other input rows mounted
// and out of React's render work, including during IME composition.
const Row=memo(function Row({line,i,align,edit}:{line:string[],i:number,align:Alignment[],edit:Edit}){
  return <tr>{line.map((value,j)=><td key={j}>
    <input aria-label={(i?'第 '+i+' 行':'表头')+'第 '+(j+1)+' 列'} data-cell={i+'-'+j} value={value}
      style={{textAlign:align[j]||'left'}} placeholder={i?'':'列名 '+(j+1)}
      onChange={event=>edit(i,j,event.target.value)}/>
  </td>)}</tr>
})

function point(target:EventTarget){
  const key=(target as HTMLElement).dataset?.cell
  if(key)return key.split('-').map(Number) as Point
}

export function TableEditor({grid,change}:Props){
  const {cells,align}=grid
  const [[row,col],select]=useState<Point>([0,0])
  const [undo,setUndo]=useState<Snapshot[]>([])
  const [redo,setRedo]=useState<Snapshot[]>([])
  const [error,setError]=useState('')
  const wrap=useRef<HTMLDivElement>(null)
  const focus=useRef<Point|null>(null)
  const caret=useRef<number|null>(null)
  const typing=useRef<Point|null>(null)
  const current=useRef({grid,change})
  function move(i:number,j:number){
    const field=wrap.current?.querySelector<HTMLInputElement>('[data-cell="'+i+'-'+j+'"]')
    field?.focus()
    if(caret.current!==null){
      field?.setSelectionRange(caret.current,caret.current)
      caret.current=null
    }
  }
  useLayoutEffect(()=>{
    current.current={grid,change}
    if(focus.current){
      move(...focus.current)
      focus.current=null
    }
  },[grid,change])

  // Keep a whole run in one cell as one undo, separate from a paste or
  // row operation. History is local to this dialog and never serialized.
  const remember=useCallback((grid:Grid,cell:Point)=>{
    setUndo(list=>[...list.slice(-19),{grid,cell}])
    setRedo([])
    setError('')
    typing.current=null
  },[])
  const edit=useCallback<Edit>((i,j,value)=>{
    const {grid,change}=current.current
    if(typing.current?.[0]!==i||typing.current[1]!==j){
      remember(grid,[i,j])
      typing.current=[i,j]
    }
    const next=grid.cells.slice()
    next[i]=next[i].slice()
    next[i][j]=value
    change({cells:next,align:grid.align})
  },[remember])
  function restore(forward:boolean){
    const previous=(forward?redo:undo).at(-1)
    if(!previous)return
    const here:Snapshot={grid,cell:[row,col]}
    setUndo(forward?[...undo,here]:undo.slice(0,-1))
    setRedo(forward?redo.slice(0,-1):[...redo,here])
    typing.current=null
    setError('')
    focus.current=previous.cell
    select(previous.cell)
    change(previous.grid)
  }
  function replace(next:Grid,i=row,j=col){
    if(next.cells.length*next.align.length>5000){setError('单张表格最多 5000 个单元格，请拆成多张表格。');return}
    remember(grid,[row,col])
    focus.current=[i,j]
    select([i,j])
    change(next)
  }
  function resize(axis:'row'|'col',add:boolean){
    const index=(axis==='row'?row:col)+Number(add)
    if(axis==='row'){
      const next=cells.slice()
      next.splice(index,add?0:1,...(add?[align.map(()=>'')]:[]))
      replace({cells:next,align},Math.min(index,next.length-1),col)
    }else{
      const next={cells:cells.map(r=>r.slice()),align:align.slice()}
      next.align.splice(index,add?0:1,...(add?['' as Alignment]:[]))
      for(const r of next.cells)r.splice(index,add?0:1,...(add?['']:[]))
      replace(next,row,Math.min(index,next.align.length-1))
    }
  }
  return <>
    <div className="block-bar grid-actions">
      <div>
        <button aria-label="在下方插入行" onClick={()=>resize('row',true)}><Plus/>行</button>
        <button aria-label="删除当前行" disabled={!row} onClick={()=>resize('row',false)}><Minus/>行</button>
        <button aria-label="在右侧插入列" onClick={()=>resize('col',true)}><Plus/>列</button>
        <button aria-label="删除当前列" disabled={align.length===1} onClick={()=>resize('col',false)}><Minus/>列</button>
      </div>
      <div>{([['left','左对齐',AlignLeft],['center','居中',AlignCenter],['right','右对齐',AlignRight]] as const).map(([key,label,Icon])=>
        <button key={key} aria-label={label} aria-pressed={align[col]===key} onClick={()=>replace({cells,align:align.map((a,j)=>j!==col?a:a===key?'':key)})}><Icon/></button>)}</div>
      <button aria-label="撤销表格操作" disabled={!undo.length} onClick={()=>restore(false)}><Undo2/></button>
      <button aria-label="重做表格操作" disabled={!redo.length} onClick={()=>restore(true)}><Redo2/></button>
    </div>
    <div className="block-grid" ref={wrap}
      onFocus={e=>{const cell=point(e.target);if(cell)select(cell)}}
      onBlur={()=>{typing.current=null}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing||e.altKey)return
        if(e.ctrlKey||e.metaKey){
          const key=e.key.toLowerCase()
          if(key==='z'||key==='y'&&!e.shiftKey){
            e.preventDefault()
            restore(e.shiftKey||key==='y')
          }
          return
        }
        const cell=point(e.target)
        if(!cell)return
        const [i,j]=cell
        const enter=e.key==='Enter',last=i===cells.length-1
        const append=e.key==='Tab'&&!e.shiftKey&&last&&j===align.length-1
        if(!enter&&!append&&(e.shiftKey||!['ArrowUp','ArrowDown'].includes(e.key)))return
        e.preventDefault()
        if(append||enter&&last&&!e.shiftKey){
          replace({cells:[...cells,align.map(()=>'')],align},i+1,append?0:j)
        }else move(i+(e.key==='ArrowUp'||e.shiftKey?-1:1),j)
      }}
      onPaste={e=>{
        const cell=point(e.target)
        if(!cell)return
        const [i,j]=cell
        const text=e.clipboardData.getData('text/plain')
        try{
          const table=clipboardTable(e.clipboardData.getData('text/html'),e.clipboardData.getData('text/uri-list'))
          if(!table&&!/[\t\n\r]/.test(text))return
          e.preventDefault()
          // A single copied cell respects the caret and selected text.
          const field=e.target as HTMLInputElement
          const single=table?.cells.length===1&&table.align.length===1
          if(single){
            const before=field.value.slice(0,field.selectionStart??0)
            const after=field.value.slice(field.selectionEnd??field.value.length)
            caret.current=before.length+table.cells[0][0].length
            table.cells[0][0]=before+table.cells[0][0]+after
          }
          const blank=!single&&i===0&&j===0&&cells.every(line=>line.every(value=>!value))&&!align.some(Boolean)
          replace(pasteGrid(blank?{cells:[],align:[]}:grid,i,j,table??text),i,j)
        }catch(err){
          caret.current=null
          e.preventDefault()
          setError((err as Error).message)
        }
      }}>
      <table><tbody>{cells.map((line,i)=><Row key={i} line={line} i={i} align={align} edit={edit}/>)}</tbody></table>
    </div>
    <p className="block-hint" role="status">{error||'首行为表头，可粘贴网页表格或电子表格。按 Enter 向下移动，Shift + Enter 返回上一行。'}</p>
  </>
}
