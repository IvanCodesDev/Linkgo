// Worker-only binding. A studio message cannot supply this symbol over
// runtime messaging. A resumed job receives a fresh binding after dequeue.
export const ctoReceiptKey=Symbol('51CTO job key')

// This function also runs inside the official page via chrome.scripting.
export function readCtoBlock(stage) {
  const status = performance.getEntriesByType('navigation')[0]?.responseStatus
  const challenge = /^Security Verification$/i.test(document.title.trim()) &&
    (/验证连接安全性|确认您是真人|verify you are human/i.test(document.body?.innerText||'') ||
      document.querySelector?.('iframe[src^="https://captcha.eo.gtimg.com/"]'))
  if(challenge){
    if(stage==='entry')return '51CTO 需要真人验证，尚未提交正文'
    if(stage==='open')return '请在 51CTO 完成人机验证后打开草稿'
    return '51CTO 需要真人验证，尚未确认保存，请核对草稿箱'
  }
  const deniedPage = document.title.includes('请求已被拦截')
  if (![403, 451, 567].includes(status) && !deniedPage) return null
  const text = document.body?.innerText || ''
  const requestId = /(?:请求\s*ID|Request\s*ID)\s*[:：]?\s*([A-Z0-9][A-Z0-9-]{7,79})\b/i.exec(text)?.[1]
  const protection = status === 567 || /EdgeOne|请求已被站点的安全策略拦截/i.test(text) ? '站点防护拦截' : '拒绝访问'
  const page = {entry:'写作页', list:'草稿箱', verify:'草稿编辑页', writing:'写作页', open:'草稿编辑页'}[stage]
  const reason = status >= 400 ? '（HTTP ' + status + '）' : ''
  const next = stage === 'entry' ? '本次正文尚未写入，恢复访问后可重试。'
    : stage === 'open' ? '恢复访问后可重新打开。'
    : '尚未确认保存，恢复访问后请核对草稿。'
  return '51CTO ' + protection + page + reason + '。' + next + (requestId ? '请求 ID ' + requestId : '')
}

// Previous extension versions only persisted the human-readable error.
export function ctoLookupBlocked(message = '') {
  return /HTTP (?:403|451|567)\b|请求已被拦截|拒绝访问|站点防护拦截|需要真人验证/.test(message)
    && /尚未确认保存|未确认保存|拒绝访问草稿箱|拦截草稿箱/.test(message)
}
