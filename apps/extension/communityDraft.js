import {withDraftTab} from './draftTabs.js'
import {uploadCto} from './upload51cto.js'
import {imageData} from './imageData.js'

const platforms = {
  tencent: {name: '腾讯云开发者社区', editor: 'https://cloud.tencent.com/developer/article/write-new',
    origins: ['https://cloud.tencent.com', 'https://developer.cloud.tencent.com']},
  '51cto': {name: '51CTO', editor: 'https://blog.51cto.com/blogger/publish', origins: ['https://blog.51cto.com']},
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

// These functions run in the platform editor. They must be self-contained.
async function ready(platform) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  let switched = false
  for (let i = 0; i < 40; i++) {
    const title = document.querySelector('textarea[placeholder*="标题"],input[placeholder*="标题"],input#title')
    if (platform === '51cto' && title && document.querySelector('meta[name="csrf-token"]')?.content) return {ready: true}
    if (platform === 'tencent' && title) {
      const cm = document.querySelector('.CodeMirror')?.CodeMirror
      if (title.value.trim() || cm?.getValue().trim() || document.querySelector('[contenteditable=true]')?.textContent.trim()) {
        return {error: '编辑器已恢复其他稿件，请先保存该稿件后再分发'}
      }
      if (cm) return {ready: true}
      const toggle = [...document.querySelectorAll('.header-btn,button')].find(el => /切换.*(?:MD|Markdown)/i.test(el.textContent))
      if (toggle && !switched) {toggle.click(); switched = true}
    }
    await wait(250)
  }
  return {error: '未能打开文章编辑器，请登录目标平台并确认账号具备写文章权限'}
}

async function saveCto(title, markdown, excerpt) {
  try {
    const csrf = document.querySelector('meta[name="csrf-token"]')?.content
    if (!csrf) return {error: '请重新登录 51CTO'}
    const body = new URLSearchParams({title, content: markdown, abstract: excerpt || '', copy_code: '1', is_old: '0', _csrf: csrf})
    const res = await fetch('/blogger/draft', {method: 'POST', body, credentials: 'same-origin', signal: AbortSignal.timeout(30000)})
    const json = await res.json()
    if (res.ok && /^[1-9]\d*$/.test(String(json.data?.did))) return {url: location.origin + '/blogger/draft/' + json.data.did}
    return {error: typeof json.message === 'string' && json.message ? json.message.slice(0,160) : '未收到 51CTO 草稿编号，请核对草稿箱'}
  } catch {return {error: '51CTO 保存回执中断，请先核对草稿箱'}}
}

async function uploadTencent(data, index) {
  try {
    const cm = document.querySelector('.CodeMirror').CodeMirror
    const before = cm.getValue()
    if (before.trim()) return {error: '编辑器已有内容，已停止图片写入'}
    const blob = await (await fetch(data)).blob()
    const transfer = new DataTransfer()
    transfer.items.add(new File([blob], 'linkgo-' + (index+1) + '.' + blob.type.split('/')[1], {type: blob.type}))
    const input = cm.getWrapperElement().parentElement?.querySelector('input[type=file][accept*="image"]')
    if (input) {
      input.files = transfer.files
      input.dispatchEvent(new Event('change', {bubbles: true}))
    } else {
      cm.focus()
      cm.getInputField().dispatchEvent(new ClipboardEvent('paste', {clipboardData: transfer, bubbles: true, cancelable: true}))
    }
    for (let i = 0; i < 120; i++) {
      const value = cm.getValue()
      const match = value.trim().match(/^!\[[^\]]*\]\(\s*<?(https:\/\/[^\s)<>]+)>?\s*\)$/)
      if (match) {
        cm.setValue(before)
        return {url: match[1]}
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  } catch { /* The editor may have been closed during upload. */ }
  return {error: '腾讯云编辑器未返回图片地址，请核对已打开的编辑页'}
}

async function saveTencent(title, markdown) {
  const titleInput = document.querySelector('textarea[placeholder*="标题"],input[placeholder*="标题"]')
  const cm = document.querySelector('.CodeMirror')?.CodeMirror
  if (!titleInput || !cm || titleInput.value.trim() || cm.getValue().trim()) return {error: '腾讯云编辑器当前无法写入新稿'}
  if (titleInput.maxLength > 0 && title.length > titleInput.maxLength) return {error: '标题超过腾讯云编辑器长度限制'}
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(titleInput), 'value').set
  setter.call(titleInput, title)
  titleInput.dispatchEvent(new Event('input', {bubbles: true}))
  cm.setValue(markdown)
  if (cm.getValue() !== markdown || titleInput.value !== title) return {error: '腾讯云编辑器中的标题或正文与原稿不一致'}
  for (let i = 0; i < 20; i++) {
    const button = [...document.querySelectorAll('button,a,[role=button],.header-btn')].find(el =>
      /^(保存草稿|存草稿|保存至草稿箱)$/.test(el.textContent.trim()) && !el.disabled && el.getClientRects().length)
    if (button) {button.click(); return {submitted: true}}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  return {error: '稿件已填入腾讯云编辑器，未找到可用的保存草稿按钮，请核对当前编辑页'}
}

async function call(target, func, args) {
  const [execution] = await chrome.scripting.executeScript({target, world:'MAIN', func, args})
  if (!execution?.result || execution.result.error) throw new Error(execution?.result?.error || '未收到目标编辑器响应，请核对已打开的写作页')
  return execution
}

async function checkTencentDraft(url, title, markdown) {
  return withDraftTab(url, async tab => {
    for (let i = 0; i < 60; i++) {
      await delay(300)
      const current = await chrome.tabs.get(tab.id)
      if (current.status !== 'complete' || current.url !== url) continue
      const [read] = await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN',
        args: [title, markdown], func: (expectedTitle, expectedBody) => {
          const input = document.querySelector('textarea[placeholder*="标题"],input[placeholder*="标题"]')
          return input?.value === expectedTitle && document.querySelector('.CodeMirror')?.CodeMirror?.getValue() === expectedBody
        }})
      if (read?.result) return {url}
    }
    throw new Error('腾讯云已分配草稿地址，但重开后未核对到完整正文，请先检查已打开的草稿')
  })
}

export async function communityDraft({platform, title, markdown, images, excerpt}, report) {
  const config = platforms[platform]
  return withDraftTab(config.editor, async tab => {
    report(34, '打开' + config.name + '写作页')
    let target
    for (let i = 0; i < 100; i++) {
      await delay(250)
      const current = await chrome.tabs.get(tab.id)
      if (current.status !== 'complete' || current.url === 'about:blank') continue
      if (!current.url) throw new Error('请登录' + config.name + '，再继续分发')
      const url = new URL(current.url)
      if (!config.origins.includes(url.origin) || /login|passport/.test(url.pathname)) throw new Error('请登录' + config.name + '，再继续分发')
      const paths = platform === 'tencent' ? ['/developer/article/write-new','/article/write-new'] : ['/blogger/publish']
      if (!paths.includes(url.pathname) || url.searchParams.has('draftId')) throw new Error('平台没有打开新建文章页，请核对当前编辑器')
      const execution = await call({tabId: tab.id}, ready, [platform])
      target = {tabId:tab.id, documentIds:[execution.documentId]}
      break
    }
    if (!target) throw new Error(config.name + '写作页加载超时')
    const embedded = images.filter(image => markdown.includes(image.marker))
    for (const [i, image] of embedded.entries()) {
      report(40 + Math.floor(42*i/embedded.length), '上传图片 '+(i+1)+'/'+embedded.length)
      const bytes = await imageData(image.source)
      const {result} = await call(target, platform === 'tencent' ? uploadTencent : uploadCto, [bytes, i])
      markdown = markdown.replaceAll(image.marker, () => result.url)
    }
    report(85, '保存' + config.name + '草稿')
    markdown = markdown.replace(/\r\n?/g, '\n')
    if (platform === '51cto') {
      const {result} = await call(target, saveCto, [title, markdown, excerpt || ''])
      return result
    }
    await call(target, saveTencent, [title, markdown])
    report(94, '等待腾讯云草稿地址')
    for (let i = 0; i < 100; i++) {
      await delay(300)
      const current = await chrome.tabs.get(tab.id)
      if (!current.url) continue
      const url = new URL(current.url)
      if (config.origins.includes(url.origin) && /^(?:\/developer)?\/article\/write-new\/?$/.test(url.pathname) &&
          /^[\w-]+$/.test(url.searchParams.get('draftId') || '')) {
        report(97, '重新打开并核对腾讯云草稿')
        return checkTencentDraft(url.href, title, markdown)
      }
    }
    throw new Error('腾讯云尚未返回这篇文章的草稿地址，请先核对平台草稿箱')
  })
}
