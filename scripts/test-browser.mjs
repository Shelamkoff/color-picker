import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit } from 'playwright'

const engines = { chromium, firefox, webkit }
const engineName = process.env.COLOR_PICKER_BROWSER ?? 'chromium'
const engine = engines[engineName]
if (!engine) throw new TypeError(`Unsupported browser: ${engineName}`)

const server = spawn(process.execPath, [fileURLToPath(new URL('./dev-server.mjs', import.meta.url))], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverErrors = ''
server.stderr.on('data', chunk => { serverErrors += chunk })
let browser
try {
  const origin = await new Promise((resolve, reject) => {
    let output = ''
    const timeout = setTimeout(() => reject(new Error(`Demo server did not start: ${serverErrors}`)), 10000)
    server.stdout.on('data', chunk => {
      output += chunk
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/)
      if (match) { clearTimeout(timeout); resolve(match[0]) }
    })
    server.once('error', error => { clearTimeout(timeout); reject(error) })
    server.once('exit', code => {
      clearTimeout(timeout)
      reject(new Error(`Demo server exited (${code}): ${serverErrors}`))
    })
  })
  browser = await engine.launch({
    executablePath: process.env.COLOR_PICKER_BROWSER_EXECUTABLE_PATH || undefined,
    headless: true,
  })

  for (const file of ['lifecycle.html', 'regressions.html', 'color-oracle.html']) {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.goto(`${origin}/test/browser/${file}`)
      await page.waitForFunction(() => ['pass', 'fail'].includes(document.body.dataset.status))
      const result = await page.locator('#result').textContent()
      assert.equal(await page.locator('body').getAttribute('data-status'), 'pass', result)
      assert.deepEqual(errors, [], `${file}: unexpected page errors`)
      if (file === 'color-oracle.html') {
        const oracle = JSON.parse(result)
        console.log(`${engineName}: native sRGB canvas compared ${oracle.compared} colors (${oracle.names} named, ${oracle.oklch} OKLCH); unsupported native syntax: ${JSON.stringify(oracle.unsupported)}`)
      } else {
        console.log(`${engineName}: ${file} PASS\n${result}`)
      }
    } finally {
      await page.close()
    }
  }

  const page = await browser.newPage({ viewport: { width: 1000, height: 750 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${origin}/demo.html`)
  await page.waitForFunction(() => document.body.dataset.status === 'pass')

  const picker = page.getByRole('dialog', { name: 'Color picker', exact: true })
  const input = page.getByRole('textbox', { name: 'Color value', exact: true })
  const format = page.getByRole('button', { name: /^(HEX|RGB|HSL), change color format$/ })
  const open = page.getByRole('button', { name: 'Open picker', exact: true })

  assert.equal(await picker.isVisible(), true)
  assert.equal(await picker.evaluate(el => getComputedStyle(el).boxShadow), 'none')
  assert.equal(await input.evaluate(el => getComputedStyle(el).borderWidth), '0px')
  await input.fill('#123456')
  assert.equal(await page.getByRole('button', { name: 'HEX, change color format', exact: true }).count(), 1)
  await format.click()
  assert.equal(await page.getByRole('button', { name: 'RGB, change color format', exact: true }).count(), 1)
  await format.click()
  assert.equal(await page.getByRole('button', { name: 'HSL, change color format', exact: true }).count(), 1)
  await input.press('Enter')
  assert.equal(await page.locator('#value').textContent(), 'rgb(18, 52, 86)')
  await input.fill('not a color')
  assert.equal(await input.getAttribute('aria-invalid'), 'true')
  const fieldPaint = () => input.evaluate(el => {
    const { backgroundColor, borderColor, outline } = getComputedStyle(el)
    return { backgroundColor, borderColor, outline }
  })
  await input.press('Tab')
  const invalid = await fieldPaint()
  await page.keyboard.press('Shift+Tab')
  assert.equal(await input.evaluate(el => el.matches(':focus-visible')), true)
  const focused = await fieldPaint()
  assert.match(invalid.outline, /solid/)
  assert.equal(focused.outline, invalid.outline, 'Keep the error visible on focus')
  assert.notDeepEqual(focused, invalid, 'Show keyboard focus even for invalid input')
  await input.fill('#ff0000')
  assert.equal(await input.getAttribute('aria-invalid'), null)

  const hue = page.getByRole('slider', { name: 'Hue', exact: true })
  await hue.press('Escape')
  assert.equal(await picker.isVisible(), false, 'Escape must hide the demo picker')
  await open.click()
  assert.equal(await picker.isVisible(), true)
  await input.fill('#ff0000')

  const hueRect = await hue.boundingBox()
  assert.ok(hueRect && hueRect.width > 0)
  await page.mouse.move(hueRect.x + 1, hueRect.y + hueRect.height / 2)
  await page.mouse.down()
  await page.mouse.move(hueRect.x + hueRect.width / 2, hueRect.y - 30, { steps: 5 })
  await page.mouse.up()
  assert.equal(await page.locator('#value').textContent(), 'rgb(0, 255, 255)', 'Pointer capture must track a drag outside the bar')
  await page.mouse.move(hueRect.x + hueRect.width * 0.75, hueRect.y + hueRect.height / 2)
  assert.equal(await page.locator('#value').textContent(), 'rgb(0, 255, 255)', 'Released pointer must not keep changing the color')

  const remount = await page.evaluateHandle(async () => {
    const { ColorPicker } = await import('/index.js')
    const host = document.createElement('div')
    host.id = 'remount-fixture'
    host.style.cssText = 'position:fixed; z-index:999; top:10px; left:10px'
    document.body.append(host)
    const colors = []
    const picker = new ColorPicker({
      onChange(color) {
        colors.push(color)
        if (colors.length === 1) picker.element.remove()
      },
    })
    picker.element.style.cssText = 'position:static; transform:none'
    host.append(picker.element)
    picker.open('red')
    return { picker, host, colors }
  })
  try {
    const host = page.locator('#remount-fixture')
    const hue = await host.getByRole('slider', { name: 'Hue' }).boundingBox()
    assert.ok(hue)
    await page.mouse.move(hue.x + hue.width / 2, hue.y + hue.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    await remount.evaluate(({ picker, host }) => host.append(picker.element))
    const alpha = await host.getByRole('slider', { name: 'Opacity' }).boundingBox()
    assert.ok(alpha)
    await page.mouse.click(alpha.x + alpha.width / 2, alpha.y + alpha.height / 2)
    assert.deepEqual(await remount.evaluate(({ colors }) => colors), ['rgb(0, 255, 255)', 'rgba(0, 255, 255, 0.5)'],
      'A pointer released while the picker was detached must not block a new drag after reattachment')
  } finally {
    await remount.evaluate(({ picker, host }) => {
      picker.destroy()
      host.remove()
    })
    await remount.dispose()
  }

  for (const width of [1000, 375, 320]) {
    await page.setViewportSize({ width, height: 812 })
    const panel = await picker.boundingBox()
    const mount = await page.locator('#mount').boundingBox()
    assert.ok(panel && mount)
    assert.ok(panel.x >= 0 && panel.x + panel.width <= width, `Picker clipped at ${width}px`)
    assert.ok(Math.abs(panel.x - mount.x) < 1, `Picker shifted outside its mount at ${width}px`)
  }
  assert.deepEqual(errors, [], 'Demo emitted an unexpected page error')
  console.log(`${engineName}: trusted pointer input, keyboard, color precision, validation, demo visibility and mobile layout PASS`)
  await page.close()

  const frameResult = await (async () => {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.goto(`${origin}/test/browser/lifecycle.html?frame-owner`)
      const result = await page.evaluate(async () => {
        const { ColorPicker } = await import('/index.js')
        const frame = document.createElement('iframe')
        document.body.append(frame)
        const ownerDocument = frame.contentDocument
        const view = frame.contentWindow
        const requests = []
        const applied = []
        const changed = []
        let picker
        try {
          Object.defineProperty(view, 'EyeDropper', { configurable: true, value: class {
            open({ signal }) {
              return new Promise(resolve => requests.push({ signal, resolve }))
            }
          } })
          picker = new ColorPicker({
            ownerDocument, onApply: color => applied.push(color), onChange: color => changed.push(color),
          })
          ownerDocument.body.append(picker.element)
          picker.open('#ff0000')
          const controls = [...picker.element.querySelectorAll('*')]
          const correctRealm = picker.element.ownerDocument === ownerDocument
            && controls.every(node => node.ownerDocument === ownerDocument && node instanceof view.Element)
          const input = picker.element.querySelector('.oe-color-hex')
          input.value = '#00ff00'
          input.dispatchEvent(new view.Event('input', { bubbles: true }))
          input.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
          picker.element.querySelector('.oe-color-btn--eyedropper').click()
          if (requests.length !== 1) throw new Error('EyeDropper did not use the frame window')
          const ownSignal = requests[0].signal instanceof view.AbortSignal
          picker.close()
          const aborted = requests[0].signal.aborted
          requests[0].resolve({ sRGBHex: '#0000ff' })
          await Promise.resolve()
          await Promise.resolve()
          const apply = picker.element.querySelector('.oe-color-btn--apply')
          picker.destroy()
          apply.click()
          return { correctRealm, ownSignal, aborted, applied, changed, connected: picker.element.isConnected }
        } finally { picker?.destroy(); frame.remove() }
      })
      assert.deepEqual(errors, [], 'frame-owned picker emitted a page error')
      return result
    } finally { await page.close() }
  })()
  assert.deepEqual(frameResult, {
    correctRealm: true, ownSignal: true, aborted: true,
    applied: ['rgb(0, 255, 0)'], changed: ['rgb(0, 255, 0)'], connected: false,
  })
  console.log(`${engineName}: same-origin iframe ownership, input and EyeDropper cancellation PASS`)

  const focusPage = await browser.newPage()
  const focusErrors = []
  focusPage.on('pageerror', error => focusErrors.push(error.message))
  try {
    await focusPage.goto(`${origin}/test/browser/lifecycle.html?frame-focus`)
    const fixture = await focusPage.evaluateHandle(async () => {
      const { ColorPicker } = await import('/index.js')
      const frame = document.createElement('iframe')
      document.body.append(frame)
      const doc = frame.contentDocument
      const host = doc.createElement('div')
      const before = doc.createElement('button')
      const after = doc.createElement('button')
      before.textContent = 'Previous host control'
      after.textContent = 'Next host control'
      doc.body.append(host)
      host.append(before)
      const applied = []
      const picker = new ColorPicker({ ownerDocument: doc, onApply: color => applied.push(color) })
      host.append(picker.element, after)
      picker.open('#123456')
      const input = picker.element.querySelector('.oe-color-hex')
      const format = picker.element.querySelector('.oe-color-format')
      const eyeDropper = picker.element.querySelector('.oe-color-btn--eyedropper')
      const apply = picker.element.querySelector('.oe-color-btn--apply')
      const next = eyeDropper.style.display === 'none' ? apply : eyeDropper
      const state = { frame, doc, picker, input, format, before, after, next, applied, keys: [], intercept: false }
      host.addEventListener('keydown', event => {
        state.keys.push([event.key, event.shiftKey])
        if (state.intercept && event.target === input && event.key === 'Tab') {
          event.preventDefault()
          ;(event.shiftKey ? before : after).focus()
        }
      })
      return state
    })
    try {
      const checkTab = async (direction, expected) => {
        await fixture.evaluate(state => { state.keys.length = 0; state.input.focus() })
        await focusPage.keyboard.press(direction)
        const result = await fixture.evaluate((state, target) => ({
          focused: state.doc.activeElement === state[target], keys: state.keys,
        }), expected)
        assert.deepEqual(result, { focused: true, keys: [['Tab', direction === 'Shift+Tab']] })
      }
      // With no interception, the browser's normal focus sequence is unchanged.
      await checkTab('Tab', 'next')
      await checkTab('Shift+Tab', 'format')
      // The embedding dialog can also manage navigation in both directions.
      await fixture.evaluate(state => { state.intercept = true })
      await checkTab('Tab', 'after')
      await checkTab('Shift+Tab', 'before')
      await fixture.evaluate(state => { state.keys.length = 0; state.format.focus() })
      await focusPage.keyboard.press('Tab')
      assert.deepEqual(await fixture.evaluate(state => ({
        focused: state.doc.activeElement === state.input, keys: state.keys,
      })), { focused: true, keys: [['Tab', false]] })
      await fixture.evaluate(state => { state.keys.length = 0; state.input.focus() })
      await focusPage.keyboard.press('ArrowLeft')
      await focusPage.keyboard.press('a')
      await fixture.evaluate(state => state.picker.open('#123456'))
      await focusPage.keyboard.press('Enter')
      await focusPage.keyboard.press('Escape')
      assert.deepEqual(await fixture.evaluate(state => ({
        keys: state.keys, applied: state.applied, closed: state.picker.element.style.display === 'none',
      })), { keys: [], applied: ['rgb(18, 52, 86)'], closed: true })
      const composition = await fixture.evaluate(state => {
        const view = state.doc.defaultView
        state.picker.open('#123456')
        state.input.focus()
        state.applied.length = 0
        state.keys.length = 0
        state.input.dispatchEvent(new view.CompositionEvent('compositionstart', { bubbles: true }))
        const press = key => {
          const event = new view.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: false })
          state.input.dispatchEvent(event)
          return event.defaultPrevented
        }
        const composing = [press('Enter'), press('Escape')]
        const during = { applied: state.applied.slice(), open: state.picker.element.style.display !== 'none', keys: state.keys.slice() }
        state.input.dispatchEvent(new view.CompositionEvent('compositionend', { bubbles: true }))
        const normal = [press('Enter'), press('Escape')]
        return { composing, during, normal, applied: state.applied, closed: state.picker.element.style.display === 'none' }
      })
      assert.deepEqual(composition, {
        composing: [false, false], during: { applied: [], open: true, keys: [['Enter', false], ['Escape', false]] },
        normal: [true, true], applied: ['rgb(18, 52, 86)'], closed: true,
      }, 'Frame-owned synthetic composition lifecycle must protect and restore ordinary keys')
      assert.deepEqual(focusErrors, [], 'frame-owned focus fixture emitted a page error')
      console.log(`${engineName}: frame-owned input Tab works with native and host-managed focus in both directions PASS`)
    } finally {
      await fixture.evaluate(state => { state.picker.destroy(); state.frame.remove() })
      await fixture.dispose()
    }
  } finally { await focusPage.close() }

  const restrictedPage = await browser.newPage()
  try {
    const url = `${origin}/strict-consumer`
    await restrictedPage.route(url, route => route.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "require-trusted-types-for 'script'; trusted-types 'none'" },
      body: '<!doctype html><html lang="en"><title>Strict consumer</title><body></body></html>',
    }))
    await restrictedPage.goto(url)
    const applied = await restrictedPage.evaluate(async () => {
      const { ColorPicker } = await import('/index.js')
      const colors = []
      const picker = new ColorPicker({ onApply: color => colors.push(color) })
      document.body.append(picker.element)
      picker.open('rebeccapurple')
      picker.element.querySelector('[aria-label="Apply color"]').click()
      picker.destroy()
      return colors
    })
    assert.deepEqual(applied, ['rgb(102, 51, 153)'], 'A strict Trusted Types policy must allow the picker to render and apply a color')
    console.log(`${engineName}: strict Trusted Types consumer PASS`)
  } finally {
    await restrictedPage.close()
  }
} finally {
  await browser?.close()
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit')
    server.kill('SIGTERM')
    await exited
  }
}
