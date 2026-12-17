const filters = document.querySelector('#filters')
const search = filters.querySelector('input')
const buttons = Array.from(filters.querySelectorAll('button'))
const rows = Array.from(document.querySelectorAll('.catalog li'))
const pager = document.querySelector('.pager')
const prev = document.querySelector('#prev')
const next = document.querySelector('#next')
const size = 20
let page = 1
let mode = 'all'
function display() {
  const query = search.value.trim().toLowerCase()
  const results = rows.filter(row => {
    const label = row.querySelector('strong').textContent
    const matches = (label+' '+row.id+' '+row.dataset.keywords).toLowerCase().includes(query)
    return matches && (mode === 'all' || mode === row.dataset.kind || mode === 'source' && row.hasAttribute('data-source'))
  })
  const pages = Math.ceil(results.length / size)
  page = Math.max(1, Math.min(page, pages))
  const visible = new Set(results.slice((page - 1) * size, page * size))
  for (const row of rows) row.hidden = !visible.has(row)
  for (const button of buttons) button.setAttribute('aria-pressed', String(mode === button.dataset.filter))
  filters.querySelector('[role=status]').textContent = pages
    ? '共 '+results.length+' 个平台' + (pages > 1 ? '，第 '+page+' 页' : '')
    : '没有匹配的平台，请更换名称或筛选条件。'
  pager.hidden = pages < 2
  pager.querySelector('span').textContent = page+' / '+pages
  prev.disabled = page === 1
  next.disabled = page >= pages
}
function turn(step) {
  page += step
  display()
  const first = rows.find(row => !row.hidden)
  first.tabIndex = -1
  first.focus({preventScroll:true})
  filters.scrollIntoView({block:'start'})
}
function locate() {
  const target = rows.find(row => row.id === location.hash.slice(1))
  if (target) {
    mode = 'all'
    search.value = ''
    page = 1 + Math.floor(rows.indexOf(target) / size)
  }
  display()
  if (target) target.scrollIntoView({block:'center'})
}
prev.addEventListener('click', () => turn(-1))
next.addEventListener('click', () => turn(1))
search.addEventListener('input', () => { page = 1; display() })
for (const button of buttons) button.addEventListener('click', () => {
  mode = button.dataset.filter
  page = 1
  display()
})
filters.hidden = false
window.addEventListener('hashchange', locate)
locate()
