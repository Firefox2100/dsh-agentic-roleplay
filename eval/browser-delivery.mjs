// Usage: node eval/browser-delivery.mjs <local CDP port> <report.json> "<turn>" "<next turn>" ...
// Open a throwaway roleplay save in an isolated Chromium browser before running.
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const [port, output, ...messages] = process.argv.slice(2)
if (!/^\d+$/.test(port ?? '') || output === undefined || messages.length === 0) throw new Error('Expected a local CDP port, report path, and at least one turn')
const width = Number(process.env.BENCH_BROWSER_WIDTH ?? 1440)
const height = Number(process.env.BENCH_BROWSER_HEIGHT ?? 900)
if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Expected positive integer viewport dimensions')
const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const tab = tabs.find(item => item.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(item.url))
if (tab === undefined) throw new Error('Open a local DSH roleplay chat in the benchmark browser')
const socket = new WebSocket(tab.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})

let nextId = 0
function call(method, params = {}) {
  if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Benchmark browser disconnected'))
  return new Promise((resolve, reject) => {
    const id = ++nextId
    const closed = () => {
      socket.removeEventListener('message', receive)
      reject(new Error('Benchmark browser disconnected'))
    }
    const receive = (event) => {
      const reply = JSON.parse(event.data)
      if (reply.id !== id) return
      socket.removeEventListener('message', receive)
      socket.removeEventListener('close', closed)
      if (reply.error === undefined) resolve(reply.result)
      else reject(new Error(reply.error.message))
    }
    socket.addEventListener('message', receive)
    socket.addEventListener('close', closed, { once: true })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression) {
  const reply = await call('Runtime.evaluate', { expression, returnByValue: true, userGesture: true })
  if (reply.exceptionDetails !== undefined) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
  return reply.result.value
}

async function until(expression, timeoutMs) {
  const deadline = performance.now() + timeoutMs
  do {
    const observed = await evaluate(expression)
    if (observed) return observed
    await delay(80)
  } while (performance.now() < deadline)
  throw new Error(`The browser did not reach the expected state within ${timeoutMs / 1000}s`)
}

const composer = 'document.querySelector(\'[data-composer-input][contenteditable="true"]\')'
const send = 'document.querySelector(\'button[aria-label="Send message"]\')'
async function draft(text) {
  await until(`Boolean(${composer})`, 60_000)
  await evaluate(`${composer}.focus()`)
  await call('Input.insertText', { text })
  return await until(`(${send}?.disabled === false) && performance.now()`, 60_000)
}

// A double animation frame puts at least one rendering opportunity between a visible DOM detection and its timestamp.
// The transcript observer runs in the page, so the CDP polling interval does not quantize preview or final timings.
function startObservation() {
  const existing = new Set([...document.querySelectorAll('[data-testid="roleplay-narration"]')].map(node => node.innerText))
  const began = performance.now()
  const markers = { began, submittedAt: performance.timeOrigin + began, preview: null, final: null, layout: {}, observed: {} }
  const scheduled = new Set()
  const visible = (node) => {
    const rect = node.getBoundingClientRect()
    let top = Math.max(0, rect.top)
    let bottom = Math.min(innerHeight, rect.bottom)
    for (let parent = node.parentElement; parent !== null && bottom > top; parent = parent.parentElement) {
      if (!/^(auto|scroll|hidden|clip)$/.test(getComputedStyle(parent).overflowY)) continue
      const clip = parent.getBoundingClientRect()
      top = Math.max(top, clip.top)
      bottom = Math.min(bottom, clip.bottom)
    }
    return rect.width > 0 && rect.left < innerWidth && rect.right > 0 && bottom > top && getComputedStyle(node).visibility === 'visible'
  }
  const tick = () => {
    for (const [kind, testId] of [['preview', 'roleplay-preview'], ['final', 'roleplay-narration']]) {
      if (scheduled.has(kind)) continue
      const matching = [...document.querySelectorAll(`[data-testid="${testId}"]`)].filter(entry =>
        entry.innerText.trim() !== '' && (kind === 'preview' || !existing.has(entry.innerText)))
      if (markers.observed[kind] === undefined && matching[0] !== undefined) {
        markers.observed[kind] = { at: performance.now(), bounds: matching[0].getBoundingClientRect().toJSON(), visible: visible(matching[0]) }
      }
      const node = matching.find(visible)
      if (node === undefined) continue
      scheduled.add(kind)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!visible(node)) { scheduled.delete(kind); return }
        const rect = node.getBoundingClientRect()
        const scrollers = []
        for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
          if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) {
            scrollers.push({ top: parent.scrollTop, height: parent.clientHeight, contentHeight: parent.scrollHeight })
          }
        }
        markers.layout[kind] = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          viewportWidth: innerWidth, viewportHeight: innerHeight, scrollers }
        markers[kind] = performance.now()
      }))
    }
    if (markers.final === null && performance.now() - began < 600_000) requestAnimationFrame(tick)
  }
  window.__roleplayDeliveryMeasurement = markers
  requestAnimationFrame(tick)
  document.querySelector('button[aria-label="Send message"]').click()
}

const rows = []
try {
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const save = () => writeFileSync(output, JSON.stringify({ viewport: { width, height }, rows }, null, 2))
  await until(`document.querySelectorAll('[data-testid="roleplay-narration"]').length`, 60_000)
  await draft(messages[0])
  for (const [index, message] of messages.entries()) {
    await evaluate(`(${startObservation.toString()})()`)
    const rendered = await until(`(() => {
      const measurement = window.__roleplayDeliveryMeasurement
      return measurement && (measurement.final !== null ||
        (measurement.observed.final && performance.now() - measurement.observed.final.at >= 2000)) && measurement
    })()`, 600_000)
    const browser = {
      turn: index + 1,
      message,
      submittedAt: Math.round(rendered.submittedAt),
      previewFrameMs: rendered.preview === null ? null : Math.round(rendered.preview - rendered.began),
      finalFrameMs: rendered.final === null ? null : Math.round(rendered.final - rendered.began),
      layout: rendered.layout,
      observed: rendered.observed,
    }
    rows.push(browser)
    save()
    if (index + 1 < messages.length) {
      const ready = await draft(messages[index + 1])
      browser.nextSendEnabledMs = Math.round(ready - rendered.began)
    }
    save()
    console.log(JSON.stringify(browser))
  }
} finally { socket.close() }
