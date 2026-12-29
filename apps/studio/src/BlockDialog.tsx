import {useDeferredValue,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {ArticleBody,useFormulaPreview} from './ArticleBody'
import {renderMarkdown} from './markdown'
import {formulaPattern,isDisplay} from './formulaSyntax'
import {Choice} from './Choice'
import {blockMarkdown,indentCode,type Block} from './editorBlocks'
import {TableEditor} from './TableEditor'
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

export function BlockDialog({initial,close,save}:{initial:Block,close:()=>void,save:(block:Block)=>void}){
  const [block,set]=useState(initial)
  const [preview,setPreview]=useState(false)
  const dialog=useRef<HTMLDialogElement>(null)
  const field=useRef<HTMLTextAreaElement>(null)
  const range=useRef<[number,number,('forward'|'backward'|'none')?]|null>(null)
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
    :/\n\s*\n/.test(block.value.trim())?'请删除公式中间的空行。'
    :''
  const deferred=useDeferredValue(block.kind==='table'&&!preview?null:block)
  const source=useMemo(()=>deferred?blockMarkdown(deferred):'',[deferred])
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
        <span>Tab 缩进，Shift + Tab 取消缩进</span></div>
      <textarea className="block-code" ref={field} aria-label="代码内容" spellCheck={false} placeholder="输入或粘贴代码" value={block.value}
        onChange={e=>set({...block,value:e.target.value})}
        onKeyDown={e=>{
          if(e.key!=='Tab'||e.nativeEvent.isComposing||e.ctrlKey||e.metaKey||e.altKey)return
          const {value,selectionStart,selectionEnd,selectionDirection}=e.currentTarget
          const edit=indentCode(value,selectionStart,selectionEnd,e.shiftKey)
          if(!edit)return
          e.preventDefault()
          range.current=[edit.start,edit.end,selectionDirection]
          set({...block,value:edit.value})
        }}/>
      {!empty&&<ArticleBody className="block-preview" label="代码预览" body={renderMarkdown(source,emptyImages)}/>}
    </>}
    <footer><span>Ctrl / ⌘ + Enter</span><button onClick={close}>取消</button>
      <button className="action-btn" disabled={empty||!!invalid} onClick={()=>save(block)}>{initial.editing?'应用修改':'插入'}</button></footer>
  </dialog>
}
