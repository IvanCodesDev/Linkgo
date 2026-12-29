function initPlatformCatalog(filters, signal) {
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
      return matches && (mode === 'all' || mode === row.dataset.kind || mode === 'paste' && row.hasAttribute('data-paste') || mode === 'source' && row.hasAttribute('data-source'))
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
    const target = rows.find(row => row.id === location.hash.slice(1) || row.dataset.alias === location.hash.slice(1))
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
  window.addEventListener('hashchange', locate, {signal})
  locate()
}

// All paths are relative to the published site, including subdirectory deployments.
const site = new URL('../', document.currentScript.src)
const guides = [
  ['docs/', '使用文档'],
  ['install/', '安装与更新'],
  ['docs/quick-start/', '首次使用教程'],
  ['docs/editor/', '文章编辑与管理'],
  ['platforms/', '平台与分发方式'],
  ['docs/distribution/', '分发与任务管理'],
  ['docs/notion/', 'Notion 使用指南'],
  ['docs/obsidian/', 'Obsidian 使用指南'],
  ['changelog/', '更新记录'],
  ['privacy/', '隐私与本地数据']
].map(([path, title]) => ({url: new URL(path, site), title}))
const guideIndex = url => guides.findIndex(guide => guide.url.pathname === url.pathname.replace(/index\.html$/, ''))
// Old bookmarks pointed at sections of the original quick start.
function redirectOldSection() {
  if (location.pathname.replace(/index\.html$/, '') !== new URL('docs/quick-start/', site).pathname) return
  const sections = {
    editor: ['edit-blocks', 'editing-tools', 'check-images', 'versions', 'export', 'backup'],
    distribution: ['options', 'documents', 'duplicates', 'recovery'],
    notion: ['notion', 'notion-delivery'],
    obsidian: ['obsidian-delivery', 'obsidian-plugin']
  }
  for (const [page, ids] of Object.entries(sections)) {
    if (ids.includes(location.hash.slice(1))) {
      location.replace(new URL('docs/' + page + '/' + location.search + location.hash, site))
      return
    }
  }
}
redirectOldSection()
window.addEventListener('hashchange', redirectOldSection)
let current = guideIndex(location)
let main = document.querySelector('main')
const compact = window.matchMedia?.('(max-width: 1024px)')
let articleEvents = new AbortController()

function setupNavigation() {
  document.body.classList.add('docs')
  main.insertAdjacentHTML('beforebegin', `
    <aside class="guide-sidebar">
      <a class="guide-brand" href="${site.href}" aria-label="LinkGo 首页">
        <img src="${site.href}assets/linkgo-mark.svg" alt="" width="38" height="38">
        <span>LinkGo</span>
      </a>
      <a class="mobile-return" href="${site.href}">返回官网 ↗</a>
      <button class="search-toggle" aria-label="搜索文档" aria-controls="docs-search" aria-expanded="false">
          <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
      </button>
      <button class="docs-menu" aria-label="文档导航" aria-controls="guide-nav" aria-expanded="false"><span></span></button>
      <nav id="guide-nav" aria-label="文档导航"></nav>
    </aside>
    <aside class="guide-tools" aria-label="文档工具">
      <div class="docs-search" id="docs-search">
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
        <input type="search" placeholder="搜索文档" aria-label="搜索文档" aria-controls="guide-results" autocomplete="off">
        <div id="guide-results" hidden></div>
      </div>
      <a href="${site.href}">返回官网 ↗</a>
    </aside>`)
  const menu = document.querySelector('.docs-menu')
  const nav = document.querySelector('#guide-nav')
  for (const {url, title} of guides) {
    const link = document.createElement('a')
    link.href = url
    link.textContent = title
    nav.append(link)
  }
  function toggle(open) {
    nav.classList.toggle('is-open', open)
    menu.setAttribute('aria-expanded', String(open))
  }
  menu.onclick = () => toggle(!nav.classList.contains('is-open'))
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) toggle(false)
  })
  compact?.addEventListener('change', () => toggle(false))
  document.addEventListener('focusin', event => {
    if (!menu.contains(event.target) && !nav.contains(event.target)) toggle(false)
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && nav.classList.contains('is-open')) {
      toggle(false)
      menu.focus()
    }
  })
}

function setupArticle() {
  const {signal} = articleEvents
  const breadcrumb = main.querySelector('nav[aria-label="面包屑"]')
  if (current > 0) {
    const overview = document.createElement('a')
    overview.href = guides[0].url
    overview.textContent = guides[0].title
    breadcrumb.replaceChildren(overview, ' / ' + guides[current].title)
  } else {
    breadcrumb.remove()
  }
  const nav = document.querySelector('#guide-nav')
  nav.querySelector('[aria-current=page]')?.removeAttribute('aria-current')
  nav.children[current]?.setAttribute('aria-current', 'page')

  const headings = [...main.querySelectorAll(':scope > h2, :scope > h3[id]')]
  if (headings.length) {
    const toc = document.createElement('div')
    toc.className = 'guide-toc'
    toc.setAttribute('role', 'group')
    toc.setAttribute('aria-label', '本页目录')
    toc.innerHTML = '<strong>本页目录</strong>'
    headings.forEach(heading => {
      heading.id ||= heading.textContent.trim()
      const link = document.createElement('a')
      link.href = '#' + heading.id
      link.textContent = heading.textContent
      if (heading.matches('h3')) link.classList.add('subchapter')
      link.style.setProperty('--mark-size', (link.textContent.length + .6) + 'em')
      toc.append(link)
    })
    nav.append(toc)
    setupContents(toc, breadcrumb)
    const links = [...toc.querySelectorAll('a')]
    let active
    function highlight() {
      const edge = compact?.matches ? breadcrumb.getBoundingClientRect().bottom + 18 : 115
      let index = Math.max(0, headings.findLastIndex(heading => heading.getBoundingClientRect().top <= edge))
      // Near the page end the selected heading may never reach the top.
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1) {
        const target = headings.findIndex(heading => heading.matches(':target') && heading.getBoundingClientRect().top >= 0)
        index = target >= 0 ? target : headings.length - 1
      }
      if (index === active) return
      links[active]?.removeAttribute('aria-current')
      active = index
      if (active >= 0) links[active].setAttribute('aria-current', 'location')
    }
    window.addEventListener('scroll', highlight, {passive:true, signal})
    window.addEventListener('hashchange', highlight, {signal})
    window.addEventListener('resize', highlight, {signal})
    highlight()
  }

  const next = document.createElement('nav')
  next.className = 'guide-next'
  next.setAttribute('aria-label', '切换文章')
  for (const step of [-1, 1]) {
    const page = guides[current + step]
    if (!page) continue
    next.insertAdjacentHTML('beforeend', `<a href="${page.url}" rel="${step < 0 ? 'prev' : 'next'}"><small>${step < 0 ? '← 上一篇' : '下一篇 →'}</small>${page.title}</a>`)
  }
  main.append(next)
  if (main.querySelector('.guide-shot > a')) setupPreview()
  main.querySelectorAll('pre').forEach(setupCopy)
  const filters = main.querySelector('#filters')
  if (filters) initPlatformCatalog(filters, signal)
}

// The same chapter links and active state serve both the sidebar and mobile sheet.
function setupContents(toc, breadcrumb) {
  const nav = toc.parentElement
  const button = document.createElement('button')
  button.className = 'toc-toggle'
  button.textContent = '本页目录'
  button.setAttribute('aria-haspopup', 'dialog')
  button.setAttribute('aria-controls', 'chapter-sheet')
  breadcrumb.append(button)
  const sheet = document.createElement('dialog')
  sheet.id = 'chapter-sheet'
  sheet.setAttribute('aria-label', '本页目录')
  sheet.innerHTML = '<button aria-label="关闭目录" autofocus>×</button>'
  document.body.append(sheet)
  button.onclick = () => {
    sheet.append(toc)
    sheet.showModal()
    const active = toc.querySelector('[aria-current]')
    if (active) toc.scrollTop = active.offsetTop - toc.clientHeight / 2
  }
  function close() {
    sheet.close()
    nav.append(toc)
  }
  sheet.oncancel = event => { event.preventDefault(); close() }
  sheet.onclick = event => {
    const bounds = sheet.getBoundingClientRect()
    if (event.target.closest('button,a') || event.clientY < bounds.top ||
        event.clientX < bounds.left || event.clientX > bounds.right) close()
  }
  compact?.addEventListener('change', () => { if (sheet.open) close() }, {signal:articleEvents.signal})
  let start
  sheet.addEventListener('touchstart', event => {
    start = toc.scrollTop <= 0 || !event.target.closest('a') ? event.touches[0].clientY : null
  }, {passive:true})
  sheet.addEventListener('touchend', event => {
    if (start != null && event.changedTouches[0].clientY - start > 70) close()
  })
}

function setupPreview() {
  const viewer = document.createElement('dialog')
  viewer.className = 'guide-viewer'
  viewer.setAttribute('aria-label', '查看大图')
  viewer.innerHTML = '<button aria-label="关闭大图" autofocus>×</button><div><span class="shot-frame"><img alt=""></span></div>'
  document.body.append(viewer)
  const image = viewer.querySelector('img')
  main.addEventListener('click', event => {
    const link = event.target.closest('.guide-shot > a')
    if (!link || !compact?.matches || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    const thumbnail = link.querySelector('img')
    image.src = (thumbnail?.closest('picture') && thumbnail.currentSrc) || link.href
    image.alt = thumbnail?.alt || ''
    const notes = link.querySelector('.shot-notes')
    image.parentElement.querySelector('.shot-notes')?.remove()
    if (notes) image.after(notes.cloneNode(true))
    image.classList.remove('zoomed')
    viewer.showModal()
  })
  viewer.onclick = event => {
    if (event.target === image) image.classList.toggle('zoomed')
    else viewer.close()
  }
  compact?.addEventListener('change', () => { if (viewer.open) viewer.close() }, {signal:articleEvents.signal})
}

// Group matches by section, using the same fragment IDs as the rendered pages.
function indexPage(article, guide) {
  const entries = []
  const add = (title, id = '') => {
    const url = new URL(guide.url)
    url.hash = id
    const entry = {title, url, page: guide.title, text: ''}
    entries.push(entry)
    return entry
  }
  let section = add(article.querySelector('h1').textContent)
  for (const block of article.children) {
    if (block.matches('h2,h3[id]')) {
      const title = block.textContent.trim()
      section = add(title, block.id || title)
    } else if (block.matches('.catalog')) {
      for (const row of block.querySelectorAll('li')) {
        add(row.querySelector('strong').textContent, row.id).text = row.textContent.trim() + ' ' + row.dataset.keywords
      }
    } else if (block.matches('.guide-links')) {
      for (const link of block.querySelectorAll('a')) {
        const entry = add(link.querySelector('strong').textContent)
        entry.url = new URL(link.getAttribute('href'), guide.url)
        entry.text = link.querySelector('span').textContent
      }
    } else if (block.matches('.code-sample')) {
      section.text += ' ' + block.querySelector('pre').textContent
    } else if (block.matches('p,ol,ul,pre,details,.guide-action')) {
      section.text += ' ' + block.textContent.trim()
    }
  }
  return entries
}

function setupSearch() {
  const box = document.querySelector('.docs-search')
  const input = box.querySelector('input')
  const results = box.querySelector('#guide-results')
  const toggle = document.querySelector('.search-toggle')
  const tools = box.parentElement
  function placeSearch() {
    const isOverview = main.classList.contains('guide-index')
    document.querySelector('.mobile-return').hidden = !isOverview
    toggle.hidden = isOverview
    results.hidden = true
    toggle?.setAttribute('aria-expanded', 'false')
    if (!compact?.matches) tools.prepend(box)
    else if (isOverview) main.querySelector('h1 + p').after(box)
    else toggle.after(box)
  }
  compact?.addEventListener('change', placeSearch)
  if (toggle) {
    toggle.onclick = () => {
      const open = toggle.getAttribute('aria-expanded') === 'false'
      toggle.setAttribute('aria-expanded', String(open))
      if (open) input.focus()
    }
  }
  function dismiss() {
    results.hidden = true
    toggle?.setAttribute('aria-expanded', 'false')
  }
  const pages = new Map()
  let loading
  function load() {
    if (loading) return loading
    loading = Promise.allSettled(guides.map(async (guide, i) => {
      if (pages.has(i)) return
      const {article} = await loadGuide(i)
      pages.set(i, indexPage(article, guide))
    })).then(() => {
      loading = null
      if (document.activeElement === input) render()
    })
    return loading
  }

  function render() {
    const query = input.value.trim().toLowerCase()
    results.hidden = !query
    if (!query) return
    results.replaceChildren()
    const matches = guides.flatMap((_, i) => pages.get(i) || []).filter(entry =>
      entry.title.toLowerCase().includes(query) || entry.text.toLowerCase().includes(query) ||
      (!entry.url.hash && entry.page.toLowerCase().includes(query))
    )
    matches.sort((a, b) => Number(b.title.toLowerCase().includes(query)) - Number(a.title.toLowerCase().includes(query)))
    const shown = new Set()
    for (const entry of matches) {
      if (shown.has(entry.url.href)) continue
      shown.add(entry.url.href)
      const link = document.createElement('a')
      link.href = entry.url
      const title = document.createElement('strong')
      title.textContent = entry.title === entry.page ? entry.title : entry.page + ' · ' + entry.title
      const excerpt = document.createElement('span')
      const start = Math.max(0, entry.text.toLowerCase().indexOf(query) - 16)
      excerpt.textContent = (start ? '…' : '') + entry.text.slice(start, start + 76)
      link.append(title, excerpt)
      results.append(link)
    }
    if (!matches.length) results.textContent = loading ? '正在搜索…' : '没有找到匹配的文档'
    if (!loading && pages.size < guides.length) results.append('部分文档未能加载，请稍后重试。')
    results.scrollTop = 0
  }

  input.onfocus = () => {
    if (pages.size < guides.length) load()
    render()
  }
  input.oninput = render
  results.onclick = event => {
    if (!event.target.closest('a')) return
    dismiss()
    input.value = ''
  }
  document.addEventListener('click', event => {
    if (!box.contains(event.target) && !toggle?.contains(event.target)) dismiss()
  })
  box.addEventListener('focusout', event => {
    if (event.relatedTarget && event.relatedTarget !== toggle && !box.contains(event.relatedTarget)) dismiss()
  })
  document.addEventListener('keydown', event => {
    if (event.isComposing || document.querySelector('dialog[open]')) return
    if (event.key === '/' && !event.target.matches('input,textarea,[contenteditable]')) {
      event.preventDefault()
      const menu = document.querySelector('.docs-menu')
      if (menu.getAttribute('aria-expanded') === 'true') menu.click()
      if (compact?.matches && !toggle.hidden) toggle.setAttribute('aria-expanded', 'true')
      input.focus()
    }
    if (event.key === 'Escape' && toggle?.getAttribute('aria-expanded') === 'true') {
      dismiss()
      toggle.focus()
      return
    }
    if (results.hidden || !box.contains(event.target)) return
    if (event.key === 'Escape') {
      input.focus()
      results.hidden = true
    } else if (event.key === 'Enter' && event.target === input) {
      results.querySelector('a')?.click()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const target = event.key === 'ArrowDown'
        ? (event.target === input ? results.firstElementChild : event.target.nextElementSibling)
        : event.target.previousElementSibling || input
      target?.focus()
    }
  })
  return placeSearch
}

function setupCopy(pre) {
  const wrapper = document.createElement('div')
  wrapper.className = 'code-sample'
  pre.before(wrapper)
  wrapper.append(pre)
  const button = document.createElement('button')
  button.type = 'button'
  button.title = '复制代码'
  button.setAttribute('aria-label', '复制代码')
  button.innerHTML = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="9" y="9" width="11" height="12" rx="2"/><path d="M15 6V3H4v12h2"/></svg>'
  const feedback = document.createElement('span')
  feedback.setAttribute('role', 'status')
  wrapper.append(button, feedback)
  let timer
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent)
      feedback.textContent = '已复制'
    } catch {
      const selection = window.getSelection()
      selection.selectAllChildren(pre)
      feedback.textContent = '已选中，请手动复制'
      try {
        if (document.execCommand('copy')) {
          feedback.textContent = '已复制'
          selection.removeAllRanges()
        }
      } catch { /* Leave the code selected for manual copying. */ }
    }
    clearTimeout(timer)
    timer = setTimeout(() => { feedback.textContent = '' }, 2200)
  }
}

// Search and navigation share the pristine articles, never live form state.
const articles = new Map([[current, {article:main.cloneNode(true), title:document.title}]])
// The icon otherwise resolves against the new URL when changing directory depth.
const favicon = document.querySelector('link[rel=icon]')
if (favicon) favicon.href = favicon.href
const pending = new Map()
function loadGuide(index) {
  if (articles.has(index)) return articles.get(index)
  if (!pending.has(index)) {
    pending.set(index, fetch(guides[index].url).then(async response => {
      if (!response.ok) throw Error(response.statusText)
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html')
      const article = doc.querySelector('main')
      if (!article?.querySelector('nav[aria-label="面包屑"]')) throw Error('Invalid guide')
      const page = {article, title:doc.title}
      articles.set(index, page)
      return page
    }).finally(() => pending.delete(index)))
  }
  return pending.get(index)
}

setupNavigation()
const placeSearch = setupSearch()
placeSearch()
setupArticle()

function switchGuide(index) {
  articleEvents.abort()
  articleEvents = new AbortController()
  document.querySelectorAll('#chapter-sheet,.guide-toc,.guide-viewer').forEach(el => el.remove())
  current = index
  const page = articles.get(index)
  document.title = page.title
  const article = document.importNode(page.article, true)
  main.replaceWith(article)
  main = article
  placeSearch()
  setupArticle()
  if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    main.animate?.([{opacity:.55}, {opacity:1}], {duration:170, easing:'ease-out'})
  }
}

let visit = 0
document.addEventListener('click', async event => {
  const link = event.target.closest('a[href]')
  if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
      event.shiftKey || event.altKey || link.target || link.hasAttribute('download')) return
  const url = new URL(link.href)
  if (url.origin !== location.origin || !/^https?:$/.test(url.protocol) || url.search) return
  const index = guideIndex(url)
  if (index < 0) return
  const request = ++visit
  if (index === current) {
    document.documentElement.classList.add('guide-jump')
    requestAnimationFrame(() => document.documentElement.classList.remove('guide-jump'))
    if (url.hash) return
    event.preventDefault()
    if (location.hash) history.pushState(null, '', url)
    window.scrollTo({top:0})
    return
  }
  event.preventDefault()
  try {
    await loadGuide(index)
    if (request !== visit) return
    history.pushState(null, '', url)
    switchGuide(index)
    main.tabIndex = -1
    main.focus({preventScroll:true})
    const target = document.getElementById(decodeURIComponent(url.hash.slice(1)))
    if (target) target.scrollIntoView({behavior:'instant', block:target.matches('.catalog li') ? 'center' : 'start'})
    else window.scrollTo({top:0, behavior:'instant'})
  } catch {
    if (request === visit) location.assign(url)
  }
})

// Restore cached markup synchronously before native history scroll restoration.
window.addEventListener('popstate', () => {
  visit++
  const index = guideIndex(location)
  if (index !== current && articles.has(index)) switchGuide(index)
})
