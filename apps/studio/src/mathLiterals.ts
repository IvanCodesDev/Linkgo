// Use the same TeX alphabet for native Office equations and web MathML.
// Literal input never becomes a TeX command or a table delimiter.
const symbols:Record<string,string>={
  '−':'-', '×':'\\times{}','±':'\\pm{}','∓':'\\mp{}','÷':'\\div{}','⋅':'\\cdot{}','·':'\\cdot{}',
  '≤':'\\leq{}','≥':'\\geq{}','≠':'\\neq{}','≈':'\\approx{}','≡':'\\equiv{}','∝':'\\propto{}',
  '→':'\\to{}','←':'\\leftarrow{}','↦':'\\mapsto{}','⇒':'\\Rightarrow{}','⇔':'\\Leftrightarrow{}',
  '∈':'\\in{}','∉':'\\notin{}','⊂':'\\subset{}','⊆':'\\subseteq{}','∩':'\\cap{}','∪':'\\cup{}',
  '∅':'\\emptyset{}','∀':'\\forall{}','∃':'\\exists{}','∞':'\\infty{}','∂':'\\partial{}','∇':'\\nabla{}',
  '∧':'\\wedge{}','∨':'\\vee{}','¬':'\\neg{}','…':'\\ldots{}','⋯':'\\cdots{}','°':'{}^{\\circ}',
  '∑':'\\sum ','∏':'\\prod ','∫':'\\int ','∮':'\\oint ','∥':'\\parallel{}','|':'\\vert{}',
  '\\':'\\backslash{}','^':'\\text{\\textasciicircum{}}','~':'\\sim{}','\u2061':'{}','\u2062':'{}','\u2009':'\\,',
}
const greek='alpha beta gamma delta varepsilon zeta eta theta iota kappa lambda mu nu xi o pi rho varsigma sigma tau upsilon varphi chi psi omega'.split(' ')
Array.from('αβγδεζηθικλμνξοπρςστυφχψω').forEach((letter,index)=>{
  const name=greek[index]
  symbols[letter]=name==='o'?'o':'\\'+name+'{}'
})
for(const [letter,name] of Object.entries({Γ:'Gamma',Δ:'Delta',Θ:'Theta',Λ:'Lambda',Ξ:'Xi',Π:'Pi',Σ:'Sigma',Υ:'Upsilon',Φ:'Phi',Ψ:'Psi',Ω:'Omega',ϕ:'phi',ϵ:'epsilon',ϑ:'vartheta',ϱ:'varrho'})){
  symbols[letter]='\\'+name+'{}'
}
for(const letter of 'ℝℕℂℚℤℙℍ')symbols[letter]='\\mathbb{'+letter.normalize('NFKC')+'}'

export const fonts=new Map([['double-struck','mathbb'],['script','mathcal'],['fraktur','mathfrak'],['monospace','mathtt'],['sans-serif','mathsf']])
const textSymbols:Record<string,string>={'\\':'\\textbackslash{}','^':'\\textasciicircum{}','~':'\\textasciitilde{}'}
export const accents=new Map(Object.entries({'̂':'hat','^':'hat','̌':'check','̃':'tilde','̄':'bar','ˉ':'bar','̇':'dot','̈':'ddot','⃗':'vec','→':'vec','̆':'breve'}))

export function mathLabel(raw:string){
  return '\\text{'+raw.replace(/[{}_%$&#\\^~]/g,c=>textSymbols[c]??'\\'+c)+'}'
}

export function mathLiteral(raw:string){
  let text=''
  for(const letter of raw){
    if(/[{}_%$&#]/.test(letter)){text+='\\'+letter;continue}
    // Word and Office on the web both use Unicode mathematical italics.
    const code=letter.codePointAt(0)!
    if(letter==='ℎ'){text+='h';continue}
    if(code>=0x1d400&&code<=0x1d7ff){
      const plain=letter.normalize('NFKC')
      const glyph=symbols[plain]??plain
      if(code<=0x1d433||code>=0x1d7ce&&code<=0x1d7d7)text+='\\mathbf{'+glyph+'}'
      else if(code>=0x1d538&&code<=0x1d56b||code>=0x1d7d8&&code<=0x1d7e1)text+='\\mathbb{'+glyph+'}'
      else if(code>=0x1d434&&code<=0x1d467||code>=0x1d6e2&&code<=0x1d71b)text+=glyph
      else text+=letter
    }else text+=symbols[letter]??letter
  }
  return text
}
