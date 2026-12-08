// The same page interface as browser.mjs, for headless Firefox over
// WebDriver BiDi (Firefox's own remote protocol), with no dependency.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function launch(binary = process.env.FIREFOX ?? 'firefox') {
  const profile = mkdtempSync(join(tmpdir(), 'leyla-audio-demo-ff-'))
  // Sound and video may start without a click, as Chromium's flag allows.
  writeFileSync(join(profile, 'user.js'), [
    'user_pref("media.autoplay.default", 0);',
    'user_pref("media.autoplay.blocking_policy", 0);',
    'user_pref("media.autoplay.block-webaudio", false);',
    'user_pref("browser.shell.checkDefaultBrowser", false);',
  ].join('\n'))
  const child = spawn(binary, ['--headless', '--remote-debugging-port=0', '--profile', profile, '--no-remote'], { stdio: ['ignore', 'ignore', 'pipe'] })
  process.once('exit', () => child.kill())
  const url = await new Promise((resolve, reject) => {
    let text = ''
    child.stderr.on('data', (chunk) => {
      text += chunk
      const match = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(text)
      if (match) resolve(match[1])
    })
    child.on('exit', (code) => reject(new Error('firefox exited ' + code + ': ' + text)))
  })
  const ws = new WebSocket(url.replace(/\/?$/, '') + '/session')
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let next = 1
  const pending = new Map()
  const listeners = []
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.type === 'error') reject(new Error(message.error + ': ' + message.message))
      else resolve(message.result)
    } else if (message.type === 'event') {
      for (const listener of listeners) listener(message)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = next++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send('session.new', { capabilities: {} })
  await send('session.subscribe', { events: ['log.entryAdded'] })

  return {
    async page(url, { width = 1280, height = 860 } = {}) {
      const { context } = await send('browsingContext.create', { type: 'tab' })
      await send('browsingContext.setViewport', { context, viewport: { width, height } })
      const errors = []
      listeners.push((m) => {
        if (m.method === 'log.entryAdded' && m.params.source?.context === context && m.params.level === 'error') errors.push(m.params.text)
      })
      await send('browsingContext.navigate', { context, url, wait: 'complete' })
      const page = {
        errors,
        async evaluate(expression) {
          const result = await send('script.evaluate', {
            expression: '(async () => JSON.stringify(await (' + expression + ')))()',
            target: { context }, awaitPromise: true, resultOwnership: 'none',
          })
          if (result.type === 'exception') throw new Error(result.exceptionDetails.text)
          return result.result.type === 'string' ? JSON.parse(result.result.value) : undefined
        },
        async waitFor(expression, timeout = 15000) {
          const until = Date.now() + timeout
          for (;;) {
            const value = await page.evaluate(expression).catch(() => undefined)
            if (value) return value
            if (Date.now() > until) throw new Error('timed out waiting for ' + expression)
            await new Promise((r) => setTimeout(r, 50))
          }
        },
        async setFile(selector, path) {
          const result = await send('script.evaluate', {
            expression: 'document.querySelector(' + JSON.stringify(selector) + ')',
            target: { context }, awaitPromise: false, resultOwnership: 'root',
          })
          await send('input.setFiles', { context, element: { sharedId: result.result.sharedId }, files: [path] })
        },
        async screenshot() {
          const { data } = await send('browsingContext.captureScreenshot', { context })
          return Buffer.from(data, 'base64')
        },
        close: () => send('browsingContext.close', { context }),
      }
      return page
    },
    async close() {
      await send('session.end').catch(() => {})
      ws.close()
      child.kill()
      await new Promise((r) => child.once('exit', r))
      rmSync(profile, { recursive: true, force: true })
    },
  }
}
