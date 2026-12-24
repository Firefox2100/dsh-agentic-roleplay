// Open a disposable DSH benchmark story in an isolated Chromium instance.
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Dsh } from './lib.mjs'

const [startupLog, port, output] = process.argv.slice(2)
if (!startupLog || !/^\d+$/.test(port ?? '') || !output) {
  throw new Error('Usage: node eval/keeper-browser-open.mjs <DSH startup log> <local CDP port> <story.json>')
}
const login = readFileSync(startupLog, 'utf8').match(/https?:\/\/\S+\?token=\S+/)?.[0]
if (!login) throw new Error('DSH startup log has no login URL')
const dsh = await Dsh.connect(login)
const label = process.env.BENCH_BROWSER_STORY_NAME ?? 'Narrow preview benchmark'
if (!process.env.BENCH_BROWSER_REOPEN) {
  const story = await dsh.start({ world: 'blackwater-observatory', player: 'arthur-moore', name: label,
    settings: { diagnostics: { keepRuns: true }, images: { mode: 'manual' }, suggestions: { count: 0 } } })
  writeFileSync(output, JSON.stringify({ id: story.id, directory: story.directory }))
}

const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
const socket = new WebSocket(tab.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})
let nextId = 0
function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++nextId
    const receive = ({ data }) => {
      const reply = JSON.parse(data)
      if (reply.id !== id) return
      socket.removeEventListener('message', receive)
      reply.error ? reject(new Error(reply.error.message)) : resolve(reply.result)
    }
    socket.addEventListener('message', receive)
    socket.send(JSON.stringify({ id, method, params }))
  })
}
const run = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true, userGesture: true })).result?.value
async function wait(expression, label) {
  for (let i = 0; i < 120; i++) {
    if (await run(expression)) return
    await delay(500)
  }
  throw new Error(`Browser did not reach ${label}`)
}
try {
  await call('Page.navigate', { url: login })
  const panel = `document.querySelector('button[aria-label="Role Play"]')`
  const sessions = `[...document.querySelectorAll('button')].find(e=>e.innerText==='Sessions')`
  await wait(`Boolean(${panel}) || Boolean(${sessions})`, 'the Role Play panel')
  if (!await run(`Boolean(${sessions})`)) await run(`${panel}.click()`)
  await wait(`Boolean(${sessions})`, 'the Sessions tab')
  await run(`${sessions}.click()`)
  const row = `[...document.querySelectorAll('[data-testid="session-row"]')].find(e=>e.innerText.includes(${JSON.stringify(label)}))`
  await wait(`Boolean(${row})`, 'the disposable save')
  await run(`${row}.querySelector('button').click()`)
  await wait(`document.querySelector('[data-composer-input][contenteditable="true"]') !== null`, 'the story composer')
} finally { socket.close() }
