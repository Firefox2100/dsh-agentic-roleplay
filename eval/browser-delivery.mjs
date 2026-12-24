// Usage: node eval/browser-delivery.mjs <local CDP port> <report.json> "<turn>" "<next turn>" ...
// Open a throwaway roleplay save in an isolated Chromium browser before running.
// BENCH_BROWSER_DOCKS selects a comma-separated mode per turn. BENCH_BROWSER_SCROLLBACK_TURN is one-based.
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const [port, output, ...messages] = process.argv.slice(2)
if (!/^\d+$/.test(port ?? '') || output === undefined || messages.length === 0) throw new Error('Expected a local CDP port, report path, and at least one turn')
const width = Number(process.env.BENCH_BROWSER_WIDTH ?? 1440)
const height = Number(process.env.BENCH_BROWSER_HEIGHT ?? 900)
const dockModes = process.env.BENCH_BROWSER_DOCKS?.split(',')
const scrollbackTurn = Number(process.env.BENCH_BROWSER_SCROLLBACK_TURN ?? 0)
if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Expected positive integer viewport dimensions')
if (dockModes?.some(mode => mode !== '' && mode !== 'folded' && mode !== 'expanded')) throw new Error('Expected folded or expanded dock modes')
if (!Number.isSafeInteger(scrollbackTurn) || scrollbackTurn < 0 || scrollbackTurn > messages.length) throw new Error('Expected a valid scrollback turn')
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
  const identity = node => node.closest('[data-chat-node-key]')?.getAttribute('data-chat-node-key') ?? node
  const existing = new Set([...document.querySelectorAll('[data-testid="roleplay-preview"], [data-testid="roleplay-narration"]')].map(identity))
  const began = performance.now()
  const markers = { began, submittedAt: performance.timeOrigin + began, preview: null, final: null, layout: {}, observed: {} }
  const scheduled = new Set()
  const composerOf = node => node.closest('[data-conversation-scroll]')?.querySelector('[data-composer-seat]')
  const geometry = (node) => {
    const scrollers = []
    for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
      if (!/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) continue
      scrollers.push({ top: parent.scrollTop, height: parent.clientHeight, contentHeight: parent.scrollHeight,
        bounds: parent.getBoundingClientRect().toJSON() })
    }
    const chat = node.closest('[data-conversation-overscroll]')
    const spacer = chat?.querySelector('[data-chat-turn-spacer]')?.getBoundingClientRect().toJSON() ?? null
    const composer = composerOf(node)?.getBoundingClientRect().toJSON() ?? null
    return { bounds: node.getBoundingClientRect().toJSON(), viewportWidth: innerWidth, viewportHeight: innerHeight,
      followingTail: chat?.hasAttribute('data-chat-following-tail') ?? null, spacer, composer, scrollers }
  }
  const reading = () => {
    const chat = document.querySelector('[data-conversation-scroll] [data-conversation-overscroll]')
    const scrollport = chat?.closest('[data-conversation-scroll]')
    if (!scrollport) return null
    const anchor = markers.scrollback?.anchor
    const row = anchor && chat.querySelector(`[data-chat-node-key="${CSS.escape(anchor)}"]`)
    return { scrollTop: scrollport.scrollTop, followingTail: chat.hasAttribute('data-chat-following-tail'),
      anchorTop: row ? row.getBoundingClientRect().top : null }
  }
  window.__roleplayReadingPosition = reading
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
    const composer = composerOf(node)
    if (composer && /^(sticky|fixed)$/.test(getComputedStyle(composer).position)) {
      const overlay = composer.getBoundingClientRect()
      if (overlay.bottom >= bottom && overlay.left < rect.right && overlay.right > rect.left) bottom = Math.min(bottom, overlay.top)
    }
    return rect.width > 0 && rect.left < innerWidth && rect.right > 0 && bottom > top && getComputedStyle(node).visibility === 'visible'
  }
  const tick = () => {
    for (const [kind, testId] of [['preview', 'roleplay-preview'], ['final', 'roleplay-narration']]) {
      if (scheduled.has(kind)) continue
      const matching = [...document.querySelectorAll(`[data-testid="${testId}"]`)].filter(entry =>
        entry.innerText.trim() !== '' && !existing.has(identity(entry)))
      if (markers.observed[kind] === undefined && matching[0] !== undefined) {
        markers.observed[kind] = { at: performance.now(), ...geometry(matching[0]), visible: visible(matching[0]), reading: reading() }
      }
      if (kind === 'final' && matching[0] !== undefined && markers.observed.final !== undefined &&
        performance.now() - markers.observed.final.at >= 2000 && markers.layout.clippedFinal === undefined && !visible(matching[0])) {
        markers.layout.clippedFinal = geometry(matching[0])
      }
      const node = matching.find(visible)
      if (node === undefined) continue
      scheduled.add(kind)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!visible(node)) { scheduled.delete(kind); return }
        const { bounds: rect, scrollers, followingTail, spacer, composer } = geometry(node)
        markers.layout[kind] = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          viewportWidth: innerWidth, viewportHeight: innerHeight, scrollers, followingTail, spacer, composer }
        markers[kind] = performance.now()
      }))
    }
    if (markers.final === null && performance.now() - began < 600_000) requestAnimationFrame(tick)
  }
  window.__roleplaySettledOutput = () => {
    const final = [...document.querySelectorAll('[data-testid="roleplay-narration"]')]
      .find(node => !existing.has(identity(node)) && node.innerText.trim() !== '')
    if (!final) return null
    const row = final.closest('[data-chat-flow-key]')
    const chat = final.closest('[data-conversation-overscroll]')
    const trailingRows = [...chat?.querySelectorAll('[data-chat-flow-key]') ?? []].filter(next =>
      row && !row.contains(next) && (row.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING))
      .map(next => ({ kind: next.getAttribute('data-chat-flow-kind'), height: next.getBoundingClientRect().height }))
      .filter(next => next.height > 0)
    return { ...geometry(final), visible: visible(final), trailingRows }
  }
  window.__roleplayDeliveryMeasurement = markers
  requestAnimationFrame(tick)
  document.querySelector('button[aria-label="Send message"]').click()
}

const rows = []
async function selectDockMode(mode) {
  if (!mode) return
  const toggle = 'document.querySelector(\'[data-testid="roleplay-turns"] button[aria-expanded]\')'
  const expanded = JSON.stringify(String(mode === 'expanded'))
  await until(`Boolean(${toggle})`, 60_000)
  await evaluate(`if (${toggle}.getAttribute('aria-expanded') !== ${expanded}) ${toggle}.click()`)
  await until(`${toggle}.getAttribute('aria-expanded') === ${expanded}`, 5000)
}
try {
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const save = () => writeFileSync(output, JSON.stringify({ viewport: { width, height }, rows }, null, 2))
  await until(`document.querySelectorAll('[data-testid="roleplay-narration"]').length`, 60_000)
  await selectDockMode(dockModes?.[0])
  await draft(messages[0])
  for (const [index, message] of messages.entries()) {
    await evaluate(`(${startObservation.toString()})()`)
    if (index + 1 === scrollbackTurn) {
      const wheel = await until(`(() => {
        const port = document.querySelector('[data-conversation-scroll]')
        if (!port || port.scrollTop < 120) return null
        const bounds = port.getBoundingClientRect()
        return {x: Math.round(bounds.left + bounds.width / 2), y: Math.round(bounds.top + 22)}
      })()`, 15_000)
      await call('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheel, deltaX: 0, deltaY: -480 })
      await until(`window.__roleplayReadingPosition()?.followingTail === false`, 10_000)
      await evaluate(`(() => {
        const chat = document.querySelector('[data-conversation-overscroll]')
        const top = chat.closest('[data-conversation-scroll]').getBoundingClientRect().top
        const row = [...chat.querySelectorAll('[data-chat-node-key]')].find(node => {
          const rect = node.getBoundingClientRect()
          return rect.bottom > top + 4 && rect.top < top + 42
        })
        const m = window.__roleplayDeliveryMeasurement
        m.scrollback = {anchor: row?.dataset.chatNodeKey}
        m.scrollback.before = window.__roleplayReadingPosition()
      })()`)
    }
    const rendered = await until(`(() => {
      const measurement = window.__roleplayDeliveryMeasurement
      return measurement?.observed.final && performance.now() - measurement.observed.final.at >= 3000 && measurement
    })()`, 600_000)
    const browser = {
      turn: index + 1,
      message,
      dock: await evaluate(`(() => {
        const expanded = document.querySelector('[data-testid="roleplay-turns"] button[aria-expanded]')?.getAttribute('aria-expanded')
        return expanded === undefined ? null : expanded === 'true' ? 'expanded' : 'folded'
      })()`),
      submittedAt: Math.round(rendered.submittedAt),
      previewFrameMs: rendered.preview === null ? null : Math.round(rendered.preview - rendered.began),
      finalFrameMs: rendered.final === null ? null : Math.round(rendered.final - rendered.began),
      layout: rendered.layout,
      observed: rendered.observed,
      settledFinal: await evaluate('window.__roleplaySettledOutput()'),
      ...(rendered.scrollback ? { scrollback: { ...rendered.scrollback, after: await evaluate('window.__roleplayReadingPosition()') } } : {}),
    }
    rows.push(browser)
    save()
    if (index + 1 < messages.length) {
      await selectDockMode(dockModes?.[index + 1])
      const ready = await draft(messages[index + 1])
      browser.nextSendEnabledMs = Math.round(ready - rendered.began)
    }
    save()
    console.log(JSON.stringify(browser))
  }
} finally { socket.close() }
