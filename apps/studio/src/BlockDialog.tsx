import {useDeferredValue,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {AlignCenter,AlignLeft,AlignRight,Plus,Minus,X,Undo2} from 'lucide-react'
import {ArticleBody,useFormulaPreview} from './ArticleBody'
import {renderMarkdown} from './markdown'
import {formulaPattern,isDisplay} from './formulaSyntax'
import {Choice} from './Choice'
import {blockMarkdown,pasteGrid,type Alignment,type Block,type Grid} from './editorBlocks'
import './blockDialog.css'

const templates=[
  ['分数','\\frac{','a','}{b}'],['根号','\\sqrt{','x','}'],['上标','','x','^{2}'],['下标','','x','_{i}'],
  ['求和','\\sum_{i=1}^{n} ','x','_i'],['积分','\\int_{0}^{1} ','f(x)','\\,dx'],
  ['极限','\\lim_{x\\to 0} ','f(x)',''],['矩阵','\\begin{bmatrix}','a',' & b \\\\ c & d\\end{bmatrix}']
]
const symbols=[['α','\\alpha '],['β','\\beta '],['θ','\\theta '],['π','\\pi '],['∞','\\infty '],['±','\\pm '],['×','\\times '],['≤','\\le '],['≥','\\ge '],['≈','\\approx '],['≠','\\ne '],['→','\\to ']]
const languages=[['','纯文本'],['python','Python'],['javascript','JavaScript'],['typescript','TypeScript'],['json','JSON'],['bash','Bash'],['html','HTML'],['css','CSS'],['xml','XML']]
const names={formula:'数学公式',code:'代码块',table:'表格'}
const emptyImages=new Map<string,string>()

function FormulaPreview({source}:{source:string}){
  const body=useMemo(()=>renderMarkdown(source,emptyImages),[source])
  const html=useFormulaPreview(body)
  const ready=html.includes('class="math-inline"')||html.includes('class="math-display"')
  return <div className="block-preview formula-result" aria-label="公式预览">
    {!source?<span>输入 LaTeX 或选择上方模板</span>:ready?
      <div className="article-body" dangerouslySetInnerHTML={{__html:html}}/>:
      <span role="status">等待渲染，若未显示请检查命令和括号</span>}
  </div>
}

function TableEditor({grid,change}:{grid:Grid,change:(g:Grid)=>void}){
  const {cells,align}=grid
  const [row,setRow]=useState(0),[col,setCol]=useState(0)
  const [undo,setUndo]=useState<Grid[]>([])
  const [error,setError]=useState('')
  const wrap=useRef<HTMLDivElement>(null)
  const focus=useRef<[number,number]|null>([0,0])
  useLayoutEffect(()=>{
    if(!focus.current)return
    const [i,j]=focus.current
    focus.current=null
    wrap.current?.querySelector<HTMLInputElement>('[data-cell="'+i+'-'+j+'"]')?.focus()
  },[grid])
  function replace(next:Grid,i=row,j=col){
    if(next.cells.length*next.align.length>5000){setError('单张表格最多 5000 个单元格，请拆成多张表格。');return}
    setError('')
    focus.current=[i,j]
    setRow(i);setCol(j)
    setUndo(list=>[...list.slice(-19),grid])
    change(next)
  }
  function resize(axis:'row'|'col',add:boolean){
    const index=(axis==='row'?row:col)+Number(add)
    const next={cells:cells.map(r=>r.slice()),align:align.slice()}
    if(axis==='row'){
      next.cells.splice(index,add?0:1,...(add?[align.map(()=>'')]:[]))
      replace(next,Math.min(index,next.cells.length-1),col)
    }else{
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
      <button aria-label="撤销表格操作" disabled={!undo.length} onClick={()=>{
        const prev=undo.at(-1)!
        setUndo(undo.slice(0,-1));focus.current=[0,0];change(prev);setRow(0);setCol(0);setError('')
      }}><Undo2/></button>
    </div>
    <div className="block-grid" ref={wrap}><table><tbody>{cells.map((line,i)=>
      <tr key={i}>{line.map((value,j)=><td key={j}>
        <input aria-label={(i?'第 '+i+' 行':'表头')+'第 '+(j+1)+' 列'} data-cell={i+'-'+j} value={value}
          style={{textAlign:align[j]||'left'}} placeholder={i?'':'列名 '+(j+1)}
          onFocus={()=>{setRow(i);setCol(j)}}
          onChange={e=>{
            const next=cells.slice()
            next[i]=line.slice();next[i][j]=e.target.value
            change({cells:next,align})
          }}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing||e.shiftKey||e.ctrlKey||e.metaKey)return
            const enter=e.key==='Enter'
            if(!enter&&!(e.key==='Tab'&&i===cells.length-1&&j===line.length-1))return
            e.preventDefault()
            const column=enter?j:0
            if(i===cells.length-1)replace({cells:[...cells,align.map(()=>'')],align},i+1,column)
            else wrap.current?.querySelector<HTMLInputElement>('[data-cell="'+(i+1)+'-'+column+'"]')?.focus()
          }}
          onPaste={e=>{
            const text=e.clipboardData.getData('text/plain')
            if(!/[\t\n\r]/.test(text))return
            e.preventDefault()
            const blank=i===0&&j===0&&cells.every(line=>line.every(value=>!value))&&!align.some(Boolean)
            try{replace(pasteGrid(blank?{cells:[],align:[]}:grid,i,j,text),i,j)}catch(err){setError((err as Error).message)}
          }}/>
      </td>)}</tr>)}</tbody></table></div>
    <p className="block-hint" role="status">{error||'首行为表头，可直接粘贴电子表格。选中单元格后向下加行或向右加列。'}</p>
  </>
}

export function BlockDialog({initial,close,save}:{initial:Block,close:()=>void,save:(block:Block)=>void}){
  const [block,set]=useState(initial)
  const [preview,setPreview]=useState(false)
  const dialog=useRef<HTMLDialogElement>(null)
  const field=useRef<HTMLTextAreaElement>(null)
  const range=useRef<[number,number]|null>(null)
  useLayoutEffect(()=>{
    dialog.current?.showModal()
    const target=field.current??dialog.current?.querySelector('input')
    target?.focus()
    if(field.current)field.current.setSelectionRange(field.current.value.length,field.current.value.length)
  },[])
  useLayoutEffect(()=>{
    if(!range.current)return
    field.current?.focus()
    field.current?.setSelectionRange(...range.current)
    range.current=null
  },[block])
  function snippet(left:string,sample='',right=''){
    const el=field.current
    if(!el||block.kind==='table')return
    const {selectionStart:start,selectionEnd:end,value}=el
    const content=sample?value.slice(start,end)||sample:''
    const pos=start+left.length
    range.current=[pos,pos+content.length]
    set({...block,value:value.slice(0,start)+left+content+right+value.slice(end)})
  }
  const empty=block.kind!=='table'&&!block.value.trim()
  const invalid=block.kind!=='formula'?''
    :!block.display&&block.value.trim().includes('\n')?'多行内容请选择独立公式。'
    :block.inCell&&block.value.includes('|')?'表格内请用 \\vert 表示竖线。'
    :/\n\s*\n/.test(block.value.trim())?'请删除公式中间的空行。'
    :''
  const deferred=useDeferredValue(block)
  const source=useMemo(()=>deferred.kind==='table'&&!preview?'':blockMarkdown(deferred),[deferred,preview])
  const title=(initial.editing?'编辑':'插入')+names[block.kind]
  return <dialog ref={dialog} className="block-dialog" aria-label={title} onCancel={e=>{e.preventDefault();close()}}
    onKeyDown={e=>{
      if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing){
        e.preventDefault()
        if(!empty&&!invalid)save(block)
      }
    }}>
    <div className="modal-head"><h2>{title}</h2><button onClick={close} aria-label="关闭"><X/></button></div>
    {block.kind==='formula'&&<>
      <div className="block-bar">
        <div className="block-switch">{[false,true].map(display=><button key={String(display)} aria-pressed={block.display===display}
          disabled={display&&block.inCell} onClick={()=>set({...block,display})}>{display?'独立公式':'行内公式'}</button>)}</div>
        <span>LaTeX</span>
      </div>
      <div className="block-templates">
        <div>{templates.map(([label,left,sample,right])=><button key={label} onClick={()=>snippet(left,sample,right)}>{label}</button>)}</div>
        <div>{symbols.map(([label,tex])=><button key={label} onClick={()=>snippet(tex)}>{label}</button>)}</div>
      </div>
      <textarea ref={field} spellCheck={false} aria-label="公式源码" placeholder="输入公式，无需添加 $ 符号" value={block.value}
        onChange={e=>set({...block,value:e.target.value})}
        onPaste={e=>{
          const text=e.clipboardData.getData('text/plain').trim()
          const match=formulaPattern.exec(text)
          if(match&&match[0]===text&&e.currentTarget.selectionEnd-e.currentTarget.selectionStart===block.value.length){
            e.preventDefault()
            set({...block,value:match.slice(1).find(Boolean)!.trim(),display:!block.inCell&&isDisplay(text)})
          }
        }}/>
      {invalid?<p className="block-hint">{invalid}</p>:<FormulaPreview source={empty?'':source}/>}
    </>}
    {block.kind==='table'&&<>
      <div className="block-bar"><div className="block-switch">
        <button aria-pressed={!preview} onClick={()=>setPreview(false)}>编辑</button>
        <button aria-pressed={preview} onClick={()=>setPreview(true)}>预览</button>
      </div><span>{block.grid.cells.length} 行 × {block.grid.align.length} 列</span></div>
      <div hidden={preview}><TableEditor grid={block.grid} change={grid=>set({...block,grid})}/></div>
      {preview&&<ArticleBody className="block-preview" label="表格预览" body={renderMarkdown(source,emptyImages)}/>}
    </>}
    {block.kind==='code'&&<>
      <div className="block-bar"><Choice label="代码语言" value={block.language} onChange={language=>set({...block,language})}
        options={languages.some(([key])=>key===block.language)?languages:[[block.language,block.language],...languages]}/>
        <span>Tab 插入缩进</span></div>
      <textarea className="block-code" ref={field} aria-label="代码内容" spellCheck={false} placeholder="输入或粘贴代码" value={block.value}
        onChange={e=>set({...block,value:e.target.value})}
        onKeyDown={e=>{if(e.key==='Tab'&&!e.shiftKey&&e.currentTarget.selectionStart===e.currentTarget.selectionEnd){e.preventDefault();snippet('    ')}}}/>
      {!empty&&<ArticleBody className="block-preview" label="代码预览" body={renderMarkdown(source,emptyImages)}/>}
    </>}
    <footer><span>Ctrl / ⌘ + Enter</span><button onClick={close}>取消</button>
      <button className="action-btn" disabled={empty||!!invalid} onClick={()=>save(block)}>{initial.editing?'应用修改':'插入'}</button></footer>
  </dialog>
}
