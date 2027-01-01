import {EditorView} from '@codemirror/view'

const view=new EditorView({
  doc:window.markdown,
  parent:document.querySelector('main'),
  extensions:[EditorView.theme({'&':{height:'110px'},'.cm-scroller':{overflow:'auto'}})]
})
console.log('writer:'+JSON.stringify({
  lines:view.state.doc.lines,
  rendered:view.contentDOM.querySelectorAll('.cm-line').length
}))
