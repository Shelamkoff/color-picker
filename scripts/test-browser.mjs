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

  // A pasted non-CSS inner space must not silently commit a color that
  // the browser rejects. Outer whitespace remains a documented convenience.
  const syntaxPage = await browser.newPage()
  const syntaxUrl = `${origin}/__color_picker_inner_whitespace__`
  await syntaxPage.route(syntaxUrl, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="/colorPicker.css"><style>#host>.oe-color-dropdown{position:static;transform:none;width:420px}</style><div id="host"></div>' }))
  const syntaxErrors = []
  syntaxPage.on('pageerror', error => syntaxErrors.push(error.message))
  try {
    const malformed = [
      ['rgb(255,\u00a00,0)', 'rgb(255, 0, 0)', 'rgb(255, 0, 0)'],
      ['rgb(255 0 0\u00a0/ .5)', 'rgb(255 0 0 / .5)', 'rgba(255, 0, 0, 0.5)'],
      ['rgb(\u00a0255 0 0)', 'rgb( 255 0 0)', 'rgb(255, 0, 0)'],
      ['rgba(255,0,0,\u2003.5)', 'rgba(255,0,0, .5)', 'rgba(255, 0, 0, 0.5)'],
      ['hsl(120\u00a0,100%,50%)', 'hsl(120 ,100%,50%)', 'rgb(0, 255, 0)'],
      ['hsl(120 100% 50% / \u202f50%)', 'hsl(120 100% 50% / 50%)', 'rgba(0, 255, 0, 0.5)'],
      ['oklch(50% 0 0\u00a0)', 'oklch(50% 0 0 )', 'rgb(99, 99, 99)'],
      ['oklch(50% 0 0 / \u20070.5)', 'oklch(50% 0 0 / 0.5)', 'rgba(99, 99, 99, 0.5)'],
    ]
    for (const modulePath of ['/index.js', '/dist/index.js']) {
      await syntaxPage.goto(syntaxUrl)
      await syntaxPage.evaluate(async modulePath => {
        const { ColorPicker } = await import(modulePath)
        const changes = [], applies = [], formats = [], inputs = []
        const picker = new ColorPicker({
          onChange: value => changes.push(value), onApply: value => applies.push(value),
          onFormatChange: (value, format) => formats.push([value, format]),
        })
        document.querySelector('#host').append(picker.element)
        const input = picker.element.querySelector('input')
        input.addEventListener('input', event => inputs.push({ value: input.value, trusted: event.isTrusted }))
        window.syntaxFixture = { picker, input, changes, applies, formats, inputs }
      }, modulePath)
      const input = syntaxPage.getByRole('textbox', { name: 'Color value' })
      const apply = syntaxPage.getByRole('button', { name: 'Apply color' })
      const format = syntaxPage.getByRole('button', { name: /change color format/ })
      const type = async value => {
        await input.focus()
        await syntaxPage.keyboard.press('Control+A')
        await syntaxPage.keyboard.insertText(value)
      }
      const read = () => syntaxPage.evaluate(() => {
        const { picker, input, changes, applies, formats, inputs } = window.syntaxFixture
        return { text: input.value, invalid: input.getAttribute('aria-invalid'),
          preview: picker.element.querySelector('.oe-color-preview').style.getPropertyValue('--oe-preview-color'),
          changes: [...changes], applies: [...applies], formats: [...formats], inputs: [...inputs] }
      })
      for (const [invalid, valid, normalized] of malformed) {
        const native = await syntaxPage.evaluate(([invalid, valid]) => {
          const context = document.createElement('canvas').getContext('2d')
          const assign = value => {
            context.fillStyle = '#ff00ff'
            context.fillStyle = value
            return context.fillStyle
          }
          return { rejects: !CSS.supports('color', invalid), untouched: assign(invalid) === '#ff00ff',
            validSupported: CSS.supports('color', valid), validAssigned: assign(valid) !== '#ff00ff' }
        }, [invalid, valid])
        assert.equal(native.rejects, true, invalid)
        assert.equal(native.untouched, true, invalid)
        if (!valid.startsWith('oklch(') || native.validSupported) {
          assert.equal(native.validSupported, true, valid)
          assert.equal(native.validAssigned, true, valid)
        }
        await syntaxPage.evaluate(() => {
          const { picker, changes, applies, formats, inputs } = window.syntaxFixture
          picker.open('#123456')
          changes.length = applies.length = formats.length = inputs.length = 0
        })
        const before = await read()
        await type(invalid)
        const rejected = { ...before, text: invalid, invalid: 'true', inputs: [{ value: invalid, trusted: true }] }
        assert.deepEqual(await read(), rejected, modulePath + ' draft ' + JSON.stringify(invalid))
        await input.press('Enter')
        await apply.click()
        await format.click()
        const openRejected = await syntaxPage.evaluate(value => {
          try { window.syntaxFixture.picker.open(value); return false }
          catch (error) { return error instanceof TypeError }
        }, invalid)
        assert.equal(openRejected, true, invalid)
        assert.deepEqual(await read(), rejected, modulePath + ' actions ' + JSON.stringify(invalid))
        await type(valid)
        assert.equal((await read()).invalid, null, valid)
        await input.press('Enter')
        const accepted = await read()
        assert.deepEqual(accepted.changes, [normalized], valid)
        assert.deepEqual(accepted.applies, [normalized], valid)
        assert.deepEqual(accepted.formats, [], valid)
        assert.deepEqual(accepted.inputs, [{ value: invalid, trusted: true }, { value: valid, trusted: true }], valid)
      }
      await syntaxPage.evaluate(() => window.syntaxFixture.picker.destroy())
    }
    assert.deepEqual(syntaxErrors, [])
    console.log(`${engineName}: native CSS whitespace rejection and trusted input/apply (16 source/dist cases)`)
  } finally { await syntaxPage.close() }

  // The keyboard format cycle must round a byte-derived exact half-degree
  // just as an explicitly entered hue, without changing the saved RGB.
  const huePage = await browser.newPage()
  const hueUrl = `${origin}/__color_picker_hue_ties__`
  await huePage.route(hueUrl, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="/colorPicker.css"><style>#host>.oe-color-dropdown{position:static;transform:none;width:420px}</style><div id="host"></div>' }))
  const hueErrors = []
  huePage.on('pageerror', error => hueErrors.push(error.message))
  try {
    const fixtures = [
      ['#210a09', [33, 10, 9], 3], ['#21220a', [33, 34, 10], 63],
      ['#049c89', [4, 156, 137], 173], ['#1a2122', [26, 33, 34], 188],
      ['#222129', [34, 33, 41], 248], ['#453d42', [69, 61, 66], 323],
      ['#080100', [8, 1, 0], 8], ['#080001', [8, 0, 1], 353],
    ]
    for (const modulePath of ['/index.js', '/dist/index.js']) {
      await huePage.goto(hueUrl)
      await huePage.evaluate(async modulePath => {
        const { ColorPicker } = await import(modulePath)
        const changes = [], applies = [], formats = [], keys = []
        const picker = new ColorPicker({
          showRemove: false,
          onChange: value => changes.push(value), onApply: value => applies.push(value),
          onFormatChange: (value, format) => formats.push([value, format]),
        })
        document.querySelector('#host').append(picker.element)
        picker.element.querySelector('.oe-color-format').addEventListener('keydown', event => keys.push(event.isTrusted))
        window.hueFixture = { picker, changes, applies, formats, keys }
      }, modulePath)
      const input = huePage.getByRole('textbox', { name: 'Color value' })
      const format = huePage.getByRole('button', { name: /change color format/ })
      for (const [hex, channels, expected] of fixtures) {
        const rgb = `rgb(${channels.join(', ')})`
        for (const source of [hex, `rgb(${channels.join(' ')})`]) {
          await huePage.evaluate(source => {
            const { picker, changes, applies, formats, keys } = window.hueFixture
            picker.open(source)
            changes.length = applies.length = formats.length = keys.length = 0
          }, source)
          await format.focus()
          await huePage.keyboard.press('Enter')
          assert.equal(await input.inputValue(), rgb, source)
          await huePage.keyboard.press('Enter')
          const hsl = await input.inputValue()
          assert.equal(Number(hsl.match(/^hsl\((\d+),/)[1]), expected, source)
          await input.press('Enter')
          await format.focus()
          await huePage.keyboard.press('Enter')
          assert.equal(await input.inputValue(), hex, source)
          const events = await huePage.evaluate(() => {
            const { changes, applies, formats, keys } = window.hueFixture
            return { changes, applies, formats, keys }
          })
          assert.deepEqual(events, { changes: [], applies: [rgb],
            formats: [[rgb, 'RGB'], [hsl, 'HSL'], [hex, 'HEX']], keys: [true, true, true] }, source)
        }
      }
      for (const [hue, expected] of [[172.499999999, 172], [172.5, 173], [172.500000001, 173],
        [-2.500000001, 357], [-2.5, 358], [-2.499999999, 358]]) {
        await huePage.evaluate(hue => window.hueFixture.picker.open(`hsl(${hue} 60% 50%)`), hue)
        await format.focus()
        await huePage.keyboard.press('Enter')
        await huePage.keyboard.press('Enter')
        assert.equal(Number((await input.inputValue()).match(/^hsl\((\d+),/)[1]), expected)
        await huePage.keyboard.press('Enter')
      }
      await huePage.evaluate(() => window.hueFixture.picker.destroy())
    }
    assert.deepEqual(hueErrors, [])
    console.log(`${engineName}: native half-degree hue format cycle and preserved RGB (44 source/dist cases)`)
  } finally { await huePage.close() }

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

  // Controlled host instrumentation around the real native capture setter.
  // The trusted press is real; the synchronous lifecycle callback is a fixture.
  const capturePage = await browser.newPage({ viewport: { width: 800, height: 600 } })
  const captureUrl = `${origin}/__color_picker_capture_reentry__`
  await capturePage.route(captureUrl, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="/colorPicker.css"><style>#host>.oe-color-dropdown{position:static;transform:none;width:420px}#outside{position:fixed;left:650px;top:200px;width:100px;height:60px}</style><div id="host"></div><button id="outside">Outside</button>' }))
  const captureErrors = []
  capturePage.on('pageerror', error => captureErrors.push(error.message))
  try {
    for (const path of ['/index.js', '/dist/index.js']) {
      const cases = ['.oe-color-sv', '.oe-color-hue', '.oe-color-alpha'].flatMap(selector =>
        ['reopen', 'close'].map(action => ({ selector, action, timing: 'before' })))
      cases.push(...['none', 'reopen', 'close', 'destroy'].map(action => ({ selector: '.oe-color-hue', action, timing: 'after' })))
      for (const scenario of cases) {
        const { selector, action, timing } = scenario
        const detail = `${path} ${selector} ${action} ${timing}`
        await capturePage.goto(captureUrl)
        await capturePage.evaluate(async ({ path, selector, action, timing }) => {
          const { ColorPicker } = await import(path)
          const changes = [], events = []
          const picker = new ColorPicker({ onChange: value => changes.push(value) })
          document.querySelector('#host').append(picker.element)
          picker.open('#ff0000')
          const slider = picker.element.querySelector(selector)
          const capture = slider.setPointerCapture.bind(slider)
          let pointerId
          const retire = () => {
            if (action === 'reopen') picker.open('#123456')
            if (action === 'close') picker.close()
            if (action === 'destroy') picker.destroy()
          }
          slider.setPointerCapture = id => {
            pointerId = id
            if (timing === 'before') retire()
            capture(id)
            if (timing === 'after') retire()
          }
          for (const type of ['pointermove', 'pointerup', 'gotpointercapture']) {
            document.addEventListener(type, event => {
              events.push({ type, trusted: event.isTrusted, slider: event.target === slider, outside: event.target.id === 'outside' })
            }, true)
          }
          window.captureFixture = { picker, slider, changes, events, id: () => pointerId, restore() { slider.setPointerCapture = capture } }
        }, { path, ...scenario })
        const box = await capturePage.locator(selector).boundingBox()
        const read = () => capturePage.evaluate(() => {
          const { picker, slider, changes, events, id } = window.captureFixture
          return { captured: slider.hasPointerCapture(id()), changes: [...changes], events: [...events],
            connected: picker.element.isConnected, hidden: picker.element.style.display === 'none',
            value: picker.element.querySelector('input').value, focused: document.activeElement === slider }
        })
        await capturePage.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await capturePage.mouse.down()
        const down = await read()
        assert.equal(down.captured, action === 'none', detail)
        assert.equal(down.connected, action !== 'destroy', detail)
        assert.equal(down.hidden, action === 'close', detail)
        assert.equal(down.changes.length, action === 'none' ? 1 : 0, detail)
        if (action === 'none' || action === 'reopen') assert.equal(down.focused, true, detail)
        if (action === 'reopen') assert.equal(down.value, '#123456', detail)
        await capturePage.mouse.move(700, 230)
        const moved = await read()
        assert.equal(moved.captured, action === 'none', detail)
        assert.deepEqual(moved.events.at(-1), { type: 'pointermove', trusted: true,
          slider: action === 'none', outside: action !== 'none' }, detail)
        if (action !== 'none') assert.equal(moved.changes.length, 0, detail)
        await capturePage.mouse.up()
        const up = await read()
        assert.equal(up.captured, false, detail)
        assert.deepEqual(up.events.at(-1), { type: 'pointerup', trusted: true,
          slider: action === 'none', outside: action !== 'none' }, detail)
        if (action !== 'destroy') {
          await capturePage.evaluate(() => {
            const fixture = window.captureFixture
            fixture.restore()
            fixture.picker.open('#ff0000')
            fixture.changes.length = 0
          })
          await capturePage.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          await capturePage.mouse.down()
          assert.equal((await read()).changes.length, 1, detail + ' new press')
          await capturePage.mouse.move(box.x + box.width / 4, box.y + box.height / 4)
          assert.equal((await read()).changes.length, 2, detail + ' new move')
          await capturePage.mouse.up()
        }
        await capturePage.evaluate(() => window.captureFixture.picker.destroy())
      }
    }
    assert.deepEqual(captureErrors, [])
    console.log(`${engineName}: native capture setup with controlled lifecycle reentry (20 source/dist cases)`)
  } finally { await capturePage.close() }

  // A host can consume an individual trusted move during a held drag. That
  // move must neither commit a color nor retire the gesture's real release.
  const dragPage = await browser.newPage({ viewport: { width: 800, height: 600 } })
  const dragUrl = `${origin}/__color_picker_cancelled_drag__`
  await dragPage.route(dragUrl, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="/colorPicker.css"><style>#anchor>.oe-color-dropdown{position:static;transform:none}</style><div id="anchor"></div>' }))
  const dragErrors = []
  dragPage.on('pageerror', error => dragErrors.push(error.message))
  try {
    for (const [selector, first, last] of [
      ['.oe-color-sv', 'rgb(191, 143, 143)', 'rgb(64, 16, 16)'],
      ['.oe-color-hue', 'rgb(128, 255, 0)', 'rgb(128, 0, 255)'],
      ['.oe-color-alpha', 'rgba(255, 0, 0, 0.25)', 'rgba(255, 0, 0, 0.75)'],
    ]) {
      for (const capture of ['native', 'declined']) {
        await dragPage.goto(dragUrl)
        await dragPage.evaluate(async ({ selector, capture }) => {
          const { ColorPicker } = await import('/index.js')
          const state = window.dragFixture = { changes: [], applies: [], events: [], cancel: false, pointerId: null }
          const picker = new ColorPicker({ onChange: color => state.changes.push(color), onApply: color => state.applies.push(color) })
          state.picker = picker
          document.querySelector('#anchor').append(picker.element)
          picker.open('#ff0000')
          state.slider = picker.element.querySelector(selector)
          if (capture === 'declined') state.slider.setPointerCapture = () => {}
          document.addEventListener('pointerdown', event => { state.pointerId = event.pointerId }, true)
          const consume = event => {
            if (!state.cancel) return
            event.preventDefault()
            state.events.push({ type: event.type, trusted: event.isTrusted, prevented: event.defaultPrevented })
          }
          document.addEventListener('pointermove', consume, true)
          document.addEventListener('pointerup', consume, true)
        }, { selector, capture })
        const slider = dragPage.locator(selector)
        const box = await slider.boundingBox()
        const move = ratio => dragPage.mouse.move(box.x + box.width * ratio, box.y + box.height * ratio)
        const read = () => dragPage.evaluate(() => {
          const { slider, picker, changes, applies, pointerId } = window.dragFixture
          return { changes: [...changes], applies: [...applies],
            captured: slider.hasPointerCapture(pointerId),
            value: picker.element.querySelector('input').value,
            preview: picker.element.querySelector('.oe-color-preview').style.getPropertyValue('--oe-preview-color'),
            aria: slider.getAttribute('aria-valuenow'), text: slider.getAttribute('aria-valuetext') }
        })
        await move(.25)
        await dragPage.mouse.down()
        const initial = await read()
        assert.deepEqual(initial.changes, [first], selector + ' initial')
        assert.equal(initial.captured, capture === 'native', selector + ' capture')
        await dragPage.evaluate(() => window.dragFixture.cancel = true)
        await move(.5)
        assert.deepEqual(await read(), initial, selector + ' cancelled move')
        assert.deepEqual(await dragPage.evaluate(() => window.dragFixture.events), [
          { type: 'pointermove', trusted: true, prevented: true },
        ])
        await dragPage.evaluate(() => window.dragFixture.cancel = false)
        await move(.75)
        const accepted = await read()
        assert.deepEqual(accepted.changes, [first, last], selector + ' resumed held drag')
        assert.notEqual(accepted.value, initial.value)
        await dragPage.evaluate(() => window.dragFixture.cancel = true)
        await dragPage.mouse.up()
        assert.equal((await read()).captured, false)
        assert.deepEqual(await dragPage.evaluate(() => window.dragFixture.events), [
          { type: 'pointermove', trusted: true, prevented: true }, { type: 'pointerup', trusted: true, prevented: true },
        ])
        await dragPage.evaluate(() => window.dragFixture.cancel = false)
        await move(.1)
        assert.deepEqual(await read(), { ...accepted, captured: false }, selector + ' released hover')
        await dragPage.getByRole('button', { name: 'Apply color' }).click()
        assert.deepEqual((await read()).applies, [last], selector + ' selected value')
        await dragPage.evaluate(() => window.dragFixture.picker.destroy())
      }
    }
    assert.deepEqual(dragErrors, [])
    console.log(`${engineName}: host-cancelled trusted drag moves retain model and release ownership (6 cases)`)
  } finally { await dragPage.close() }

  if (engineName === 'chromium') {
    // CDP drives Chromium's real composition pipeline; this is not physical
    // IME/keyboard qualification. All colors and pages are local fixtures.
    const imePage = await browser.newPage()
    const session = await imePage.context().newCDPSession(imePage)
    const url = `${origin}/__color_picker_ime_fixture__`
    await imePage.route(url, route => route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><link rel="stylesheet" href="/colorPicker.css"><div id="anchor" style="position:relative"></div><button id="outside">Outside</button>' }))
    const imeErrors = []
    imePage.on('pageerror', error => imeErrors.push(error.message))
    try {
      for (const action of ['commit same', 'commit other', 'cancel', 'blur']) {
        await imePage.goto(url)
        await imePage.evaluate(async () => {
          const { ColorPicker } = await import('/index.js')
          window.imeChanges = []
          window.imePicker = new ColorPicker({ onChange: color => window.imeChanges.push(color) })
          document.querySelector('#anchor').append(window.imePicker.element)
          window.imePicker.open('#ff0000')
          const input = window.imePicker.element.querySelector('input')
          input.focus(); input.select()
        })
        const read = () => imePage.evaluate(() => {
          const input = window.imePicker.element.querySelector('input')
          return { value: input.value, invalid: input.getAttribute('aria-invalid'), changes: window.imeChanges.slice(),
            preview: window.imePicker.element.querySelector('.oe-color-preview').style.getPropertyValue('--oe-preview-color') }
        })
        await session.send('Input.imeSetComposition', { text: 'blue', selectionStart: 4, selectionEnd: 4 })
        assert.deepEqual(await read(), { value: 'blue', invalid: null, changes: [], preview: 'rgba(255, 0, 0, 1)' })
        if (action === 'commit same') await session.send('Input.insertText', { text: 'blue' })
        else if (action === 'commit other') await session.send('Input.insertText', { text: 'green' })
        else if (action === 'cancel') await session.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
        else await imePage.locator('#outside').focus()
        const value = action === 'cancel' ? '' : action === 'commit other' ? 'green' : 'blue'
        const changes = action === 'cancel' ? [] : [action === 'commit other' ? 'rgb(0, 128, 0)' : 'rgb(0, 0, 255)']
        const preview = action === 'cancel' ? 'rgba(255, 0, 0, 1)' : action === 'commit other' ? 'rgba(0, 128, 0, 1)' : 'rgba(0, 0, 255, 1)'
        await imePage.waitForFunction(({ value, changes }) => window.imePicker.element.querySelector('input').value === value &&
          JSON.stringify(window.imeChanges) === JSON.stringify(changes), { value, changes })
        assert.deepEqual(await read(), { value, invalid: action === 'cancel' ? 'true' : null, changes, preview })
        await imePage.evaluate(() => window.imePicker.destroy())
      }
      assert.deepEqual(imeErrors, [])
      console.log('chromium: controlled native composition commits once, cancels without a color change and commits on blur (4 cases)')
    } finally { await imePage.close() }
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

  // Color surfaces represent data, not chrome. Emulate the browser's forced
  // palette and compare actual rendered pixels with the ordinary color mode.
  for (const scheme of ['light', 'dark']) {
    const colorPage = await browser.newPage({ colorScheme: scheme, forcedColors: 'active' })
    const colorErrors = []
    colorPage.on('pageerror', error => colorErrors.push(error.message))
    try {
      await colorPage.goto(`${origin}/demo.html`)
      await colorPage.waitForFunction(() => document.body.dataset.status === 'pass')
      const supportsForcedColors = await colorPage.evaluate(() => matchMedia('(forced-colors: active)').matches)
      if (!supportsForcedColors && engineName !== 'chromium') {
        console.log(`${engineName}: forced-colors emulation unavailable; no ${scheme} palette result`)
        continue
      }
      assert.equal(supportsForcedColors, true, 'Expected forced-colors emulation')
      const colorInput = colorPage.getByRole('textbox', { name: 'Color value' })
      const paint = async (name, x, y) => {
        const png = await colorPage.locator('.oe-color-' + name).screenshot()
        return colorPage.evaluate(async ({ image, x, y }) => {
          const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + image)).blob())
          const canvas = document.createElement('canvas')
          canvas.width = bitmap.width; canvas.height = bitmap.height
          const ctx = canvas.getContext('2d')
          ctx.drawImage(bitmap, 0, 0)
          bitmap.close()
          return Array.from(ctx.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data)
        }, { image: png.toString('base64'), x, y })
      }
      const dominant = (pixel, channel, label) => {
        assert.ok(pixel[channel] > 100 && pixel[channel] - Math.max(...pixel.slice(0, 3).filter((_, index) => index !== channel)) > 60,
          `${scheme}: ${label} lost its color (${pixel})`)
      }
      const colors = async value => {
        await colorInput.fill(value)
        return {
          sv: await paint('sv', .75, .25), hue: await paint('hue', 1 / 3, .5),
          alpha: await paint('alpha', .85, .5), preview: await paint('preview', .5, .5),
        }
      }
      await colorPage.emulateMedia({ forcedColors: 'none' })
      const normalRed = await colors('#ff0000')
      const normalGreen = await colors('#00ff00')
      await colorPage.emulateMedia({ forcedColors: 'active' })
      const forcedRed = await colors('#ff0000')
      const forcedGreen = await colors('#00ff00')
      assert.deepEqual(normalRed.preview, [255, 0, 0, 255], 'ordinary red preview')
      assert.deepEqual(normalGreen.preview, [0, 255, 0, 255], 'ordinary green preview')
      assert.deepEqual(forcedRed.preview, normalRed.preview, `${scheme}: forced red preview`)
      assert.deepEqual(forcedGreen.preview, normalGreen.preview, `${scheme}: forced green preview`)
      for (const [result, channel] of [[normalRed, 0], [normalGreen, 1], [forcedRed, 0], [forcedGreen, 1]]) {
        dominant(result.sv, channel, 'saturation/value field')
        dominant(result.hue, 1, 'hue gradient')
        dominant(result.alpha, channel, 'opacity gradient')
      }
      const translucent = await colors('#00ff0080')
      dominant(translucent.preview, 1, 'translucent preview')
      assert.notDeepEqual(translucent.preview, forcedGreen.preview, 'translucent preview must differ from opaque color')
      const graphics = await colorPage.evaluate(() => ['sv', 'hue', 'alpha', 'preview'].map(name => {
        const style = getComputedStyle(document.querySelector('.oe-color-' + name))
        return { image: style.backgroundImage, adjust: style.forcedColorAdjust }
      }))
      assert.ok(graphics.every(value => value.image.includes('linear-gradient') && value.adjust === 'none'), 'Color data surfaces must retain their gradients')
      const chrome = await colorPage.evaluate(() => ['dropdown', 'hex', 'format', 'btn--apply'].map(name =>
        getComputedStyle(document.querySelector('.oe-color-' + name)).forcedColorAdjust))
      assert.deepEqual(chrome, ['auto', 'auto', 'auto', 'auto'], 'Normal UI must still follow the forced palette')
      const systemColors = await colorPage.evaluate(() => {
        const probe = document.createElement('span')
        probe.style.cssText = 'forced-color-adjust:none;color:Highlight;border-color:CanvasText'
        document.body.append(probe)
        const style = getComputedStyle(probe)
        const result = { highlight: style.color, text: style.borderTopColor }
        probe.remove()
        return result
      })
      assert.equal(await colorPage.locator('.oe-color-preview').evaluate(el => getComputedStyle(el).borderTopColor), systemColors.text)
      await colorInput.press('Shift+Tab') // format
      for (const name of ['Opacity', 'Hue', 'Saturation and brightness']) {
        await colorPage.keyboard.press('Shift+Tab')
        const slider = colorPage.getByRole('slider', { name, exact: true })
        const focus = await slider.evaluate(el => {
          const style = getComputedStyle(el)
          return { focused: el.matches(':focus-visible'), color: style.outlineColor, width: style.outlineWidth, style: style.outlineStyle }
        })
        assert.deepEqual(focus, { focused: true, color: systemColors.highlight, width: '2px', style: 'solid' }, `${scheme}: ${name} focus`)
        if (name === 'Hue') {
          await colorPage.keyboard.press('Home')
          assert.equal(await colorInput.inputValue(), '#ff000080', 'Keyboard hue change must update the visible color')
          assert.equal(await colorPage.locator('#value').textContent(), 'rgba(255, 0, 0, 0.5)', 'Keyboard hue change must notify the host')
        }
      }
      await colorInput.fill('not a color')
      assert.equal(await colorInput.getAttribute('aria-invalid'), 'true')
      await colorInput.press('Enter')
      assert.equal(await colorPage.locator('#value').textContent(), 'rgba(255, 0, 0, 0.5)', 'Invalid text must not replace the color')
      await colorInput.press('Tab')
      const invalid = await colorInput.evaluate(el => getComputedStyle(el).outline)
      await colorPage.keyboard.press('Shift+Tab')
      const focused = await colorInput.evaluate(el => ({ visible: el.matches(':focus-visible'), outline: getComputedStyle(el).outline }))
      assert.equal(focused.visible, true)
      assert.notEqual(focused.outline, invalid, 'Invalid text must retain a visible keyboard focus indication')
      assert.equal(await colorInput.getAttribute('aria-invalid'), 'true')
      assert.deepEqual(colorErrors, [], 'Forced-colors demo emitted an unexpected page error')
      console.log(`${engineName}: ${scheme} forced-colors color data pixels, native keyboard and chrome palette PASS`)
    } finally { await colorPage.close() }
  }

  // CSS color syntax is LTR even when the surrounding host is RTL. The
  // selected character's actual painted pixels reveal the native text order.
  const bidiPage = await browser.newPage({ viewport: { width: 700, height: 500 } })
  const bidiUrl = `${origin}/__color_picker_bidi__`
  await bidiPage.route(bidiUrl, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="/colorPicker.css"><style>#host>.oe-color-dropdown{position:static;transform:none;width:420px}.oe-color-hex::selection{background:#ff00ff;color:#000}</style><main id="host" dir="rtl" style="--oe-input-bg:#fff;--oe-text-1:#222;--oe-input-bg-focus:#eee"></main>' }))
  const bidiErrors = []
  bidiPage.on('pageerror', error => bidiErrors.push(error.message))
  try {
    await bidiPage.goto(bidiUrl)
    await bidiPage.evaluate(async () => {
      const { ColorPicker } = await import('/index.js')
      const applied = []
      const picker = new ColorPicker({ onApply: color => applied.push(color) })
      document.querySelector('#host').append(picker.element)
      picker.open('#abcdef')
      window.bidiFixture = { picker, applied }
    })
    const valueInput = bidiPage.getByRole('textbox', { name: 'Color value' })
    const selectedX = async index => {
      await valueInput.evaluate((el, index) => { el.focus(); el.setSelectionRange(index, index + 1) }, index)
      const png = await valueInput.screenshot()
      return bidiPage.evaluate(async image => {
        const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + image)).blob())
        const canvas = document.createElement('canvas')
        canvas.width = bitmap.width; canvas.height = bitmap.height
        const ctx = canvas.getContext('2d')
        ctx.drawImage(bitmap, 0, 0)
        bitmap.close()
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
        let left = Infinity
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 255) left = Math.min(left, (i / 4) % canvas.width)
        }
        return Number.isFinite(left) ? left : null
      }, png.toString('base64'))
    }
    for (const direction of ['rtl', 'ltr', 'rtl']) {
      await bidiPage.locator('#host').evaluate((el, direction) => el.dir = direction, direction)
      for (const value of ['#abcdef', '#ffffff', '#123456', '#12ab34cd', 'rgb(12, 34, 56)', 'hsl(100, 40%, 50%)']) {
        await valueInput.fill(value)
        assert.equal(await valueInput.inputValue(), value)
        assert.equal(await valueInput.getAttribute('aria-invalid'), null)
        if (engineName === 'chromium') {
          const first = await selectedX(0), last = await selectedX(value.length - 1)
          assert.ok(first !== null && last !== null && first < last, `${direction}: ${value} did not paint in syntax order (${first}, ${last})`)
        }
        assert.equal(await valueInput.evaluate(el => getComputedStyle(el).direction), 'ltr')
      }
      const geometry = await bidiPage.evaluate(() => {
        const preview = document.querySelector('.oe-color-preview')
        const apply = document.querySelector('.oe-color-btn--apply')
        const format = document.querySelector('.oe-color-format')
        const input = document.querySelector('.oe-color-hex')
        return { mirrored: preview.getBoundingClientRect().x > apply.getBoundingClientRect().x,
          formatDirection: getComputedStyle(format).direction, inputColor: getComputedStyle(input).color }
      })
      assert.deepEqual(geometry, { mirrored: direction === 'rtl', formatDirection: direction, inputColor: 'rgb(34, 34, 34)' })
      await valueInput.press('Shift+Tab')
      assert.equal(await bidiPage.getByRole('button', { name: /change color format/ }).evaluate(el => el === document.activeElement), true)
      await bidiPage.keyboard.press('Tab')
      assert.equal(await valueInput.evaluate(el => el === document.activeElement), true)
    }
    await valueInput.fill('#abcdef')
    await valueInput.press('Enter')
    assert.deepEqual(await bidiPage.evaluate(() => window.bidiFixture.applied), ['rgb(171, 205, 239)'])
    assert.deepEqual(bidiErrors, [])
    console.log(`${engineName}: LTR color syntax and host RTL layout, theme and keyboard PASS`)
  } finally { await bidiPage.close() }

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
