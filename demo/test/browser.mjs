// Just enough of the Chrome DevTools Protocol to drive headless Chromium
// from node:test, with no dependency: launch, open a page, evaluate, set a
// file input, collect console errors.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function launch(binary = process.env.CHROMIUM ?? 'chromium', extraArgs = []) {
  const profile = mkdtempSync(join(tmpdir(), 'leyla-audio-demo-'))
  const child = spawn(binary, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--no-sandbox', ...extraArgs, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  // A test run that is killed must not leave the browser behind.
  process.once('exit', () => child.kill())
  const url = await new Promise((resolve, reject) => {
    let text = ''
    child.stderr.on('data', (chunk) => {
      text += chunk
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(text)
      if (match) resolve(match[1])
    })
    child.on('exit', (code) => reject(new Error('chromium exited ' + code + ': ' + text)))
  })
  const ws = new WebSocket(url)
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
      if (message.error) reject(new Error(message.error.message))
      else resolve(message.result)
    } else if (message.method) {
      for (const listener of listeners) listener(message)
    }
  }
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = next++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, sessionId }))
  })

  return {
    async page(url, { width = 1280, height = 860 } = {}) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
      const errors = []
      listeners.push((m) => {
        if (m.sessionId !== sessionId) return
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '))
      })
      const call = (method, params) => send(method, params, sessionId)
      await call('Runtime.enable')
      await call('Page.enable')
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await call('Page.navigate', { url })
      const page = {
        errors,
        call,
        async evaluate(expression) {
          const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
          if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
          return result.result.value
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
          const { result } = await call('Runtime.evaluate', { expression: 'document.querySelector(' + JSON.stringify(selector) + ')' })
          await call('DOM.enable')
          await call('DOM.setFileInputFiles', { files: [path], objectId: result.objectId })
        },
        async screenshot() {
          const { data } = await call('Page.captureScreenshot', { format: 'png' })
          return Buffer.from(data, 'base64')
        },
        close: () => send('Target.closeTarget', { targetId }),
      }
      await page.waitFor('document.readyState === "complete"')
      return page
    },
    async close() {
      ws.close()
      child.kill()
      await new Promise((r) => child.once('exit', r))
      rmSync(profile, { recursive: true, force: true })
    },
  }
}
