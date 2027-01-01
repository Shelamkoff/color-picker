import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { runColorPickerRegressions } from './browser/regression-suite.js'

test('ColorPicker lifecycle and input behavior in a simulated DOM', async t => {
  const window = new Window({ url: 'https://color-picker.test/' })
  const globals = {
    window,
    document: window.document,
    AbortController: window.AbortController,
    DOMException: window.DOMException,
    Event: window.Event,
    EventTarget: window.EventTarget,
    HTMLElement: window.HTMLElement,
    KeyboardEvent: window.KeyboardEvent,
    PointerEvent: window.PointerEvent,
  }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }

  // Happy DOM has no layout engine. Supply fixed slider geometry explicitly;
  // native layout, pointer capture, focus painting and touch require test:browser.
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const picker = this.closest('.oe-color-dropdown')
    if (!this.isConnected || picker?.style.display === 'none') return new window.DOMRect(0, 0, 0, 0)
    return new window.DOMRect(0, 0, 200, this.classList.contains('oe-color-sv') ? 140 : 12)
  }

  try {
    const moduleUrl = process.env.COLOR_PICKER_TEST_MODULE ?? new URL('../ColorPicker.js', import.meta.url).href
    const { ColorPicker } = await import(moduleUrl)
    const report = await runColorPickerRegressions(ColorPicker)
    t.diagnostic(`${report.passed}/${report.results.length} simulated DOM scenarios passed`)
    const failures = report.results.filter(result => result.status === 'fail')
    assert.equal(report.failed, 0, JSON.stringify(failures, null, 2))
  } finally {
    await window.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

test('a picker shields its host from pointer focus changes except on the editable value', async t => {
  const { ColorPicker } = await import('../index.js')
  const window = new Window()
  t.after(() => window.happyDOM.close())
  assert.throws(() => new ColorPicker({ ownerDocument: null }), /ownerDocument/)
  const picker = new ColorPicker({ ownerDocument: window.document })
  window.document.body.append(picker.element)
  const down = node => node.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  const targets = []
  window.document.body.addEventListener('mousedown', event => targets.push(event.target))
  const input = picker.element.querySelector('input[type=text]')
  const button = picker.element.querySelector('button')
  assert.equal(down(input), true)
  assert.equal(down(button), false)
  assert.deepEqual(targets, [input])
  picker.destroy()
  assert.equal(down(button), true)
})

test('cancelled keys do not change, submit or close a color picker', async t => {
  const { ColorPicker } = await import('../index.js')
  const window = new Window()
  const changed = [], applied = []
  const picker = new ColorPicker({
    ownerDocument: window.document,
    onChange: color => changed.push(color),
    onApply: color => applied.push(color),
  })
  t.after(async () => { picker.destroy(); await window.happyDOM.close() })
  const { element } = picker
  window.document.body.append(element)
  picker.open('#ff0000')
  const input = element.querySelector('input[type=text]')
  const press = (target, key) => target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true,
  }))
  const cancel = event => event.preventDefault()
  window.document.body.addEventListener('keydown', cancel, true)
  for (const slider of element.querySelectorAll('[role=slider]')) press(slider, 'ArrowLeft')
  press(input, 'Enter')
  press(input, 'Escape')
  assert.deepEqual(changed, [])
  assert.deepEqual(applied, [])
  assert.notEqual(element.style.display, 'none')
  window.document.body.removeEventListener('keydown', cancel, true)
  press(input, 'Enter')
  assert.deepEqual(applied, ['rgb(255, 0, 0)'])
  press(input, 'Escape')
  assert.equal(element.style.display, 'none')
})

test('picker reads class options once, including the owner document and prototype callbacks', async t => {
  const { ColorPicker } = await import('../index.js')
  const window = new Window()
  t.after(() => window.happyDOM.close())
  let reads = 0
  const applied = []
  class Settings {
    #results = applied
    get ownerDocument() { reads++; return window.document }
    get showRemove() { return false }
    onApply(value) { this.#results.push(value) }
  }
  const picker = new ColorPicker(new Settings())
  t.after(() => picker.destroy())
  window.document.body.append(picker.element)
  picker.open('#ff0000')
  picker.element.querySelector('.oe-color-btn--apply').click()
  assert.equal(picker.element.ownerDocument, window.document)
  assert.equal(reads, 1)
  assert.equal(picker.element.querySelector('.oe-color-btn--remove'), null)
  assert.deepEqual(applied, ['rgb(255, 0, 0)'])
})

test('own option methods retain their original settings snapshot', async t => {
  const { ColorPicker } = await import('../index.js')
  const window = new Window()
  t.after(() => window.happyDOM.close())
  const calls = []
  const settings = {
    ownerDocument: window.document,
    label: 'preview',
    onApply(value) { calls.push([this.label, value]) },
  }
  const picker = new ColorPicker(settings)
  t.after(() => picker.destroy())
  settings.label = 'changed'
  window.document.body.append(picker.element)
  picker.open('#ff0000')
  picker.element.querySelector('.oe-color-btn--apply').click()
  assert.deepEqual(calls, [['preview', 'rgb(255, 0, 0)']])
})

test('the picker opens named colors without Object.hasOwn', async t => {
  const { ColorPicker } = await import('../index.js')
  const window = new Window()
  t.after(() => window.happyDOM.close())
  const hasOwn = Object.hasOwn
  let picker
  try {
    Object.hasOwn = undefined
    picker = new ColorPicker({ ownerDocument: window.document })
    picker.open('rebeccapurple')
    assert.equal(picker.element.querySelector('input[type=text]').value, '#663399')
  } finally {
    Object.hasOwn = hasOwn
    picker?.destroy()
  }
})

test('open distinguishes an omitted alpha from an explicitly non-numeric alpha', async t => {
  const { ColorPicker } = await import('../index.js')
  const window = new Window()
  t.after(() => window.happyDOM.close())
  const picker = new ColorPicker({ ownerDocument: window.document })
  t.after(() => picker.destroy())
  window.document.body.append(picker.element)
  const input = picker.element.querySelector('.oe-color-hex')
  picker.open('#12345680')
  assert.equal(input.value, '#12345680')
  assert.throws(() => picker.open('#ff0000', null), RangeError)
  assert.equal(input.value, '#12345680')
  assert.equal(picker.element.style.display, '')
  picker.open('#ff000080', undefined)
  assert.equal(input.value, '#ff000080')
  picker.open('#ff000080', 0)
  assert.equal(input.value, '#ff000000')
  picker.open('#ff000080', 2)
  assert.equal(input.value, '#ff0000')
  picker.close()
  assert.throws(() => picker.open('#00ff00', null), RangeError)
  assert.equal(picker.element.style.display, 'none')
  assert.equal(input.value, '#ff0000')
})
