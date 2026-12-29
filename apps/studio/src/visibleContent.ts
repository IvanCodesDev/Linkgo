// Template fragments have no layout. Only use an explicit HTML or inline
// hiding rule. aria-hidden alone commonly marks visible icons and math.
export const hiddenCandidates='[hidden],[style*="none" i]'
const mathSource='math,.katex,mjx-container,.MathJax,[data-tex],[data-latex],[data-formula]'

export function removeHiddenContent(root:DocumentFragment){
  let removed=false
  for(const item of root.querySelectorAll<HTMLElement>(hiddenCandidates)){
    if(!item.hasAttribute('hidden')&&item.style?.display?.trim().toLowerCase()!=='none')continue
    // A visible equation may keep its editable TeX only in a hidden
    // MathML annotation. A hidden copy of the whole equation is still omitted.
    if(item.parentElement?.closest(mathSource)&&item.matches('math,semantics,annotation,.katex-mathml,mjx-assistive-mml'))continue
    item.remove()
    removed=true
  }
  return removed
}
