/** Shared behavior checks for real browsers and the explicitly mocked DOM runner. */
export async function runColorPickerRegressions(ColorPicker) {
  const assert = (condition, message) => { if (!condition) throw new Error(message) }
  const cases = []
  const test = (name, run) => cases.push({ name, run })
  const pickers = []
  const results = []
  const settle = async () => { await Promise.resolve(); await Promise.resolve() }

  function mount(options = {}) {
    const picker = new ColorPicker(options)
    pickers.push(picker)
    document.body.append(picker.element)
    picker.open('#ff0000')
    return picker
  }

  function control(picker, selector) {
    const element = picker.element.querySelector(selector)
    assert(element, `Missing control: ${selector}`)
    return element
  }

  function press(element, key, extra = {}) {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
  }

  function pointer(element, type, extra = {}) {
    const rect = element.getBoundingClientRect()
    element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 11, pointerType: 'mouse', button: 0, buttons: 1,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      ...extra,
    }))
  }

  function enter(picker, value) {
    const input = control(picker, '.oe-color-hex')
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return input
  }

  function trackDragListeners() {
    const prototype = EventTarget.prototype
    const addDescriptor = Object.getOwnPropertyDescriptor(prototype, 'addEventListener')
    const removeDescriptor = Object.getOwnPropertyDescriptor(prototype, 'removeEventListener')
    const add = prototype.addEventListener
    const remove = prototype.removeEventListener
    const active = []
    const types = ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']
    prototype.addEventListener = function (type, listener, options) {
      if (types.includes(type)) active.push({ target: this, type, listener })
      return add.call(this, type, listener, options)
    }
    prototype.removeEventListener = function (type, listener, options) {
      const index = active.findIndex(item => item.target === this && item.type === type && item.listener === listener)
      if (index !== -1) active.splice(index, 1)
      return remove.call(this, type, listener, options)
    }
    return {
      count: () => active.length,
      restore() {
        if (addDescriptor) Object.defineProperty(prototype, 'addEventListener', addDescriptor)
        else delete prototype.addEventListener
        if (removeDescriptor) Object.defineProperty(prototype, 'removeEventListener', removeDescriptor)
        else delete prototype.removeEventListener
      },
    }
  }

  function mockEyeDropper() {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'EyeDropper')
    const pending = []
    Object.defineProperty(window, 'EyeDropper', {
      configurable: true,
      value: class {
        open(options) {
          return new Promise((resolve, reject) => pending.push({ resolve, reject, signal: options?.signal }))
        }
      },
    })
    return {
      pending,
      restore() {
        if (descriptor) Object.defineProperty(window, 'EyeDropper', descriptor)
        else delete window.EyeDropper
      },
    }
  }

  test('invalid alpha leaves the previous color and controls unchanged', () => {
    const applied = []
    const picker = mount({ onApply: value => applied.push(value) })
    picker.open('rgba(255, 0, 0, 0.25)')
    const input = control(picker, '.oe-color-hex')
    const before = input.value
    for (const alpha of [NaN, null, Infinity, '0.5']) {
      let failure
      try { picker.open('#00ff00', alpha) } catch (error) { failure = error }
      assert(failure instanceof RangeError, 'Invalid alpha was not rejected: ' + alpha)
      control(picker, '.oe-color-btn--apply').click()
      assert(input.value === before && applied.at(-1) === 'rgba(255, 0, 0, 0.25)', 'Rejected open partially replaced the current color')
    }
    picker.open('#00ff0080', undefined)
    assert(input.value === '#00ff0080', 'Undefined alpha should retain the parsed opacity')
  })

  test('invalid options fail at construction', () => {
    for (const options of [null, [], { onChange: true }, { showRemove: 'false' }]) {
      let failure
      try { new ColorPicker(options) } catch (error) { failure = error }
      assert(failure instanceof TypeError, `Invalid options were accepted: ${JSON.stringify(options)}`)
    }
  })

  test('the remove action invokes the host only when enabled', () => {
    let removed = 0
    const onRemove = () => { removed++ }
    const picker = mount({ onRemove })
    control(picker, '.oe-color-btn--remove').click()
    assert(removed === 1, 'The remove action did not notify the host')

    const withoutRemove = mount({ onRemove, showRemove: false })
    assert(!withoutRemove.element.querySelector('.oe-color-btn--remove'), 'showRemove did not omit the remove action')
  })

  for (const operation of ['close', 'destroy', 'open']) {
    test(`${operation} from the initial drag callback releases all drag listeners`, () => {
      const listeners = trackDragListeners()
      let changed = 0
      let picker
      try {
        picker = mount({ onChange() {
          changed += 1
          if (operation === 'open') picker.open('#0000ff')
          else picker[operation]()
        } })
        const hue = control(picker, '.oe-color-hue')
        pointer(hue, 'pointerdown')
        pointer(hue, 'pointermove', { clientX: 0 })
        assert(changed === 1, 'A completed interaction emitted another change')
        assert(listeners.count() === 0, 'A completed interaction retained drag listeners')
        if (operation === 'open') assert(control(picker, '.oe-color-hex').value === '#0000ff', 'Old drag overwrote the newly opened color')
      } finally {
        picker?.destroy()
        listeners.restore()
      }
    })
  }

  test('closing from focus during pointerdown prevents a new drag', () => {
    const listeners = trackDragListeners()
    let changed = 0
    let picker
    try {
      picker = mount({ onChange: () => changed++ })
      const hue = control(picker, '.oe-color-hue')
      hue.addEventListener('focus', () => picker.close(), { once: true })
      pointer(hue, 'pointerdown')
      pointer(hue, 'pointermove')
      assert(changed === 0, 'Pointerdown continued after focus closed the picker')
      assert(listeners.count() === 0, 'A focus callback closed the picker but drag listeners were still installed')
    } finally {
      picker?.destroy()
      listeners.restore()
    }
  })

  test('a throwing initial drag callback does not retain listeners', () => {
    const listeners = trackDragListeners()
    const expected = new Error('Expected callback failure')
    const errors = []
    const onError = event => {
      if (event.error === expected) {
        errors.push(event.error)
        event.preventDefault()
      }
    }
    window.addEventListener('error', onError)
    let picker
    try {
      picker = mount({ onChange() { throw expected } })
      pointer(control(picker, '.oe-color-hue'), 'pointerdown')
      assert(errors.length === 1, 'The callback exception did not reach the host')
      assert(listeners.count() === 0, 'A failed callback retained drag listeners')
    } finally {
      picker?.destroy()
      window.removeEventListener('error', onError)
      listeners.restore()
    }
  })

  test('a throwing drag move ends the active interaction', () => {
    const listeners = trackDragListeners()
    const expected = new Error('Expected move failure')
    let changed = 0
    let observed = 0
    const onError = event => {
      if (event.error === expected) {
        observed += 1
        event.preventDefault()
      }
    }
    window.addEventListener('error', onError)
    let picker
    try {
      picker = mount({ onChange() { if (++changed > 1) throw expected } })
      const hue = control(picker, '.oe-color-hue')
      pointer(hue, 'pointerdown')
      pointer(hue, 'pointermove')
      assert(observed === 1, 'The callback exception did not reach the host')
      assert(listeners.count() === 0, 'A failed move retained drag listeners')
    } finally {
      picker?.destroy()
      window.removeEventListener('error', onError)
      listeners.restore()
    }
  })

  test('hiding the document cancels a drag even without blur or pointerup', () => {
    let changes = 0
    const picker = mount({ onChange: () => changes++ })
    const hue = control(picker, '.oe-color-hue')
    const previous = Object.getOwnPropertyDescriptor(document, 'hidden')
    try {
      pointer(hue, 'pointerdown')
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      pointer(hue, 'pointermove')
      assert(changes === 1, 'The hidden document kept a live drag')
      Object.defineProperty(document, 'hidden', { value: false, configurable: true })
      pointer(hue, 'pointerdown', { pointerId: 9 })
      document.dispatchEvent(new Event('visibilitychange'))
      pointer(hue, 'pointermove', { pointerId: 9 })
      pointer(hue, 'pointerup', { pointerId: 9 })
      assert(changes === 3, 'A visible document should allow a new drag')
    } finally {
      if (previous) Object.defineProperty(document, 'hidden', previous)
      else delete document.hidden
    }
  })

  for (const interruption of ['lostpointercapture', 'blur']) {
    test(`${interruption} ends the active drag`, () => {
      let changed = 0
      const picker = mount({ onChange: () => changed++ })
      const hue = control(picker, '.oe-color-hue')
      pointer(hue, 'pointerdown')
      if (interruption === 'blur') window.dispatchEvent(new Event('blur'))
      else pointer(hue, 'lostpointercapture')
      pointer(hue, 'pointermove')
      assert(changed === 1, 'An interrupted drag continued emitting changes')
    })
  }

  for (const mode of ['throws', 'is ignored']) {
    test(`a drag follows its pointer outside the slider when capture ${mode}`, () => {
      const changes = []
      const picker = mount({ onChange: color => changes.push(color) })
      const hue = control(picker, '.oe-color-hue')
      const rect = hue.getBoundingClientRect()
      hue.setPointerCapture = () => {
        if (mode === 'throws') throw new DOMException('Capture failed', 'NotFoundError')
      }
      hue.hasPointerCapture = () => false
      const listeners = trackDragListeners()
      try {
        pointer(hue, 'pointerdown')
        pointer(hue, 'pointermove', { clientX: rect.left + rect.width / 3 })
        pointer(document.body, 'pointermove', { pointerId: 12, clientX: rect.left })
        pointer(document.body, 'pointermove', { clientX: rect.left - 10 })
        pointer(document.body, 'pointerup')
        pointer(document.body, 'pointermove')
        assert(changes.join('|') === 'rgb(0, 255, 255)|rgb(0, 255, 0)|rgb(255, 0, 0)',
          `Missing, duplicated or stale drag event: ${changes.join(' | ')}`)
        assert(listeners.count() === 0, 'Pointerup retained fallback drag listeners')
      } finally {
        picker.destroy()
        listeners.restore()
      }
    })
  }

  for (const action of ['reopen', 'close', 'destroy']) {
    test(`late capture acquired after ${action} is released with the retired drag`, () => {
      const changes = []
      const picker = mount({ onChange: value => changes.push(value) })
      const hue = control(picker, '.oe-color-hue')
      let captured = false, releases = 0
      hue.setPointerCapture = () => {
        if (action === 'reopen') picker.open('#123456')
        else if (action === 'close') picker.close()
        else picker.destroy()
        captured = true
      }
      hue.hasPointerCapture = () => captured
      hue.releasePointerCapture = () => { captured = false; releases++ }
      const listeners = trackDragListeners()
      try {
        pointer(hue, 'pointerdown')
        assert(!captured && releases === 1, 'Retired drag kept a late capture')
        assert(listeners.count() === 0, 'Retired drag retained listeners')
        pointer(hue, 'pointermove')
        pointer(document.body, 'pointerup')
        assert(changes.length === 0, 'Retired drag emitted a color')
        if (action === 'reopen') assert(control(picker, '.oe-color-hex').value === '#123456', 'Reopen lost its color')
        if (action === 'close') assert(picker.element.style.display === 'none', 'Close was overwritten')
        if (action === 'destroy') assert(!picker.element.isConnected, 'Destroy was overwritten')
      } finally { picker.destroy(); listeners.restore() }
    })
  }

  for (const sameOwner of [true, false]) {
    test(`late capture cleanup preserves the newer ${sameOwner ? 'same' : 'different'} target/pointer owner`, () => {
      const changes = []
      const picker = mount({ onChange: value => changes.push(value) })
      const old = control(picker, '.oe-color-hue')
      const next = sameOwner ? old : control(picker, '.oe-color-alpha')
      const nextId = sameOwner ? 11 : 22
      const captures = new Map()
      for (const slider of new Set([old, next])) {
        captures.set(slider, new Set())
        slider.hasPointerCapture = id => captures.get(slider).has(id)
        slider.releasePointerCapture = id => captures.get(slider).delete(id)
        slider.setPointerCapture = id => captures.get(slider).add(id)
      }
      const nativeCapture = old.setPointerCapture
      let reenter = true
      old.setPointerCapture = id => {
        if (reenter) {
          reenter = false
          picker.open('#123456')
          pointer(next, 'pointerdown', { pointerId: nextId })
        }
        nativeCapture(id)
      }
      const listeners = trackDragListeners()
      try {
        pointer(old, 'pointerdown')
        assert(old.hasPointerCapture(11) === sameOwner, 'Old late capture survived without current ownership')
        assert(next.hasPointerCapture(nextId), 'Old cleanup released a newer drag capture')
        assert(changes.length === 1, 'Retired drag published after the newer drag')
        pointer(next, 'pointermove', { pointerId: nextId, clientX: 10 })
        assert(changes.length === 2, 'New drag no longer owns movement')
        pointer(next, 'pointerup', { pointerId: nextId, buttons: 0 })
        assert(!next.hasPointerCapture(nextId) && listeners.count() === 0, 'New drag release left resources')
      } finally { picker.destroy(); listeners.restore() }
    })
  }

  for (const selector of ['.oe-color-sv', '.oe-color-hue', '.oe-color-alpha']) {
    for (const capture of ['owned', 'fallback']) {
      test(`cancelled active movement preserves the selected color and drag ownership (${selector}, ${capture})`, () => {
        const changes = []
        const picker = mount({ onChange: value => changes.push(value) })
        const slider = control(picker, selector)
        const rect = slider.getBoundingClientRect()
        let captured = false, cancelMove = false, cancelled = 0
        slider.setPointerCapture = () => { captured = capture === 'owned' }
        slider.hasPointerCapture = () => captured
        slider.releasePointerCapture = () => { captured = false }
        const cancel = event => {
          if (!cancelMove) return
          event.preventDefault()
          cancelled++
        }
        // Host capture runs before either the owned target listener or the
        // document fallback installed by pointerdown.
        document.addEventListener('pointermove', cancel, true)
        const listeners = trackDragListeners()
        const point = ratio => ({
          clientX: rect.left + rect.width * ratio,
          clientY: rect.top + rect.height * ratio,
        })
        const state = () => JSON.stringify({
          value: control(picker, '.oe-color-hex').value,
          preview: control(picker, '.oe-color-preview').style.getPropertyValue('--oe-preview-color'),
          aria: slider.getAttribute('aria-valuenow'),
          text: slider.getAttribute('aria-valuetext'),
          changes,
        })
        try {
          pointer(slider, 'pointerdown', point(.25))
          const previous = state()
          assert(changes.length === 1 && captured === (capture === 'owned'), 'Initial gesture did not start in the selected capture mode')
          cancelMove = true
          pointer(slider, 'pointermove', point(.5))
          assert(cancelled === 1, 'Host cancellation did not reach the active drag')
          assert(state() === previous, 'Cancelled move published a color or altered controls')
          cancelMove = false
          pointer(slider, 'pointermove', point(.75))
          assert(changes.length === 2 && state() !== previous, 'The same held gesture did not resume')
          const accepted = state()
          // Lost primary-contact ownership is authoritative even when that
          // movement was cancelled by the host.
          cancelMove = true
          pointer(slider, 'pointermove', { ...point(.9), buttons: 0, button: -1 })
          assert(cancelled === 2 && listeners.count() === 0 && !captured, 'Cancelled release left active drag resources')
          cancelMove = false
          pointer(slider, 'pointermove', point(.1))
          assert(state() === accepted, 'Hover after release changed the selected color')
          pointer(slider, 'pointerdown', { ...point(.1), pointerId: 12 })
          pointer(slider, 'pointerup', { pointerId: 12 })
          assert(changes.length === 3 && listeners.count() === 0, 'The released gesture blocked the next drag')
        } finally {
          picker.destroy()
          listeners.restore()
          document.removeEventListener('pointermove', cancel, true)
        }
      })
    }
  }

  test('a missed mouse release outside the document ends the fallback drag on return', () => {
    let changes = 0
    const picker = mount({ onChange: () => changes++ })
    const hue = control(picker, '.oe-color-hue')
    hue.setPointerCapture = () => {}
    hue.hasPointerCapture = () => false
    const listeners = trackDragListeners()
    try {
      pointer(hue, 'pointerdown')
      pointer(document.body, 'pointermove', { buttons: 0, button: -1 })
      assert(changes === 1, 'Hover after an outside release changed the color')
      assert(listeners.count() === 0, 'Lost mouse release left document listeners attached')
      pointer(hue, 'pointerdown', { pointerId: 12 })
      pointer(hue, 'pointerup', { pointerId: 12 })
      assert(changes === 2, 'The stale gesture blocked the next drag')
    } finally {
      picker.destroy()
      listeners.restore()
    }
  })

  for (const pointerType of ['mouse', 'pen']) {
    test(`a synthetic ${pointerType} stream without button masks can still drive the slider`, () => {
      let changes = 0
      const picker = mount({ onChange: () => changes++ })
      const hue = control(picker, '.oe-color-hue')
      pointer(hue, 'pointerdown', { pointerType, buttons: 0 })
      pointer(hue, 'pointermove', { pointerType, buttons: 0, clientX: hue.getBoundingClientRect().left })
      pointer(hue, 'pointerup', { pointerType, buttons: 0 })
      assert(changes === 2, 'The unreported button mask suppressed movement')
    })
  }

  for (const remaining of [2, 4]) {
    test(`releasing the primary mouse button ends a drag with buttons=${remaining}`, () => {
      let changes = 0
      const picker = mount({ onChange: () => changes++ })
      const hue = control(picker, '.oe-color-hue')
      pointer(hue, 'pointerdown')
      pointer(hue, 'pointermove', { buttons: remaining | 1, button: -1 })
      assert(changes === 2, 'An additional mouse button interrupted the drag')
      pointer(hue, 'pointermove', { buttons: remaining, button: 0 })
      pointer(hue, 'pointermove', { buttons: remaining, button: -1 })
      assert(changes === 2, 'A secondary button kept the drag alive')
    })
  }

  for (const remaining of [0, 2]) {
    test(`releasing the pen tip ends a drag with buttons=${remaining}`, () => {
      const changes = []
      const picker = mount({ onChange: color => changes.push(color) })
      const hue = control(picker, '.oe-color-hue')
      // Model a standards-shaped pen stream without actual hardware capture.
      hue.setPointerCapture = () => {}
      hue.hasPointerCapture = () => false
      const pen = { pointerType: 'pen' }
      const listeners = trackDragListeners()
      try {
        pointer(hue, 'pointerdown', { ...pen, buttons: 1 })
        pointer(hue, 'pointermove', { ...pen, buttons: 3, button: -1 })
        assert(changes.length === 2, 'The pen barrel button interrupted tip contact')
        pointer(hue, 'pointermove', { ...pen, buttons: remaining, button: 0 })
        pointer(hue, 'pointermove', { ...pen, buttons: remaining, button: -1 })
        assert(changes.length === 2, 'Pen hover after tip release changed the color')
        assert(listeners.count() === 0, 'Tip release retained drag listeners')
        pointer(hue, 'pointerdown', { ...pen, pointerId: 12, buttons: 1 })
        pointer(hue, 'pointerup', { ...pen, pointerId: 12, buttons: 0 })
        assert(changes.length === 3, 'Retired pen drag blocked the next contact')
      } finally {
        picker.destroy()
        listeners.restore()
      }
    })
  }

  test('capture loss on a previous target does not end the active slider drag', () => {
    let changes = 0
    const picker = mount({ onChange: () => changes++ })
    const hue = control(picker, '.oe-color-hue')
    const previous = control(picker, '.oe-color-alpha')
    pointer(hue, 'pointerdown')
    pointer(previous, 'lostpointercapture')
    pointer(hue, 'pointermove', { clientX: hue.getBoundingClientRect().left })
    pointer(hue, 'pointerup')
    assert(changes === 2, 'The previous capture owner interrupted the new drag')
  })

  test('pen barrel buttons and canceled presses leave the color unchanged', () => {
    let changes = 0
    const picker = mount({ onChange: () => changes++ })
    const hue = control(picker, '.oe-color-hue')
    pointer(hue, 'pointerdown', { pointerType: 'pen', button: 2, buttons: 2 })
    pointer(hue, 'pointerup')
    hue.addEventListener('pointerdown', event => event.preventDefault(), { capture: true, once: true })
    pointer(hue, 'pointerdown')
    pointer(hue, 'pointerup')
    assert(changes === 0, 'An already handled pointer changed the color')
  })

  test('right mouse button cannot start a drag', () => {
    let changed = 0
    const picker = mount({ onChange: () => changed++ })
    pointer(control(picker, '.oe-color-hue'), 'pointerdown', { button: 2, buttons: 2 })
    assert(changed === 0, 'Right mouse button changed the color')
  })

  test('a second touch cannot take control of an active color drag', () => {
    const changed = []
    const picker = mount({ onChange: color => changed.push(color) })
    const hue = control(picker, '.oe-color-hue')
    const alpha = control(picker, '.oe-color-alpha')
    const primary = { pointerType: 'touch', pointerId: 1, isPrimary: true }
    const secondary = { pointerType: 'touch', pointerId: 2, isPrimary: false }
    const rect = hue.getBoundingClientRect()

    pointer(hue, 'pointerdown', primary)
    pointer(alpha, 'pointerdown', secondary)
    pointer(alpha, 'pointerup', secondary)
    pointer(hue, 'pointermove', { ...primary, clientX: rect.left + rect.width / 3 })
    pointer(hue, 'pointerup', primary)

    assert(JSON.stringify(changed) === JSON.stringify(['rgb(0, 255, 255)', 'rgb(0, 255, 0)']),
      `The primary pointer lost control or the second pointer changed opacity: ${changed.join(' | ')}`)
  })

  test('the saturation, brightness and opacity controls expose and apply keyboard and pointer selections', () => {
    const changed = []
    const picker = mount({ onChange: color => changed.push(color) })
    const sv = control(picker, '.oe-color-sv')
    press(sv, 'Home')
    press(sv, 'ArrowDown', { shiftKey: true })
    assert(sv.getAttribute('aria-valuetext') === 'Saturation 0%, brightness 90%', 'The keyboard did not update both SV coordinates')

    const alpha = control(picker, '.oe-color-alpha')
    pointer(alpha, 'pointerdown')
    pointer(alpha, 'pointerup')
    assert(alpha.getAttribute('aria-valuenow') === '50', 'The opacity value did not track the pointer')
    assert(changed.at(-1) === 'rgba(230, 230, 230, 0.5)', 'The opacity action altered or discarded the RGB channels')
  })

  test('the saturation and brightness plane maps a pointer to both color coordinates', () => {
    const changed = []
    const picker = mount({ onChange: color => changed.push(color) })
    const sv = control(picker, '.oe-color-sv')
    const { left, top, width, height } = sv.getBoundingClientRect()
    pointer(sv, 'pointerdown', { clientX: left + width / 2, clientY: top + height * 0.4 })
    pointer(sv, 'pointerup')
    assert(sv.getAttribute('aria-valuetext') === 'Saturation 50%, brightness 60%', 'The two axes did not follow the pointer')
    assert(changed.at(-1) === 'rgb(153, 77, 77)', 'The color does not match the selected point')
  })

  test('alpha slider announces the same rounded percentage as the CSS value', () => {
    const picker = mount()
    picker.open('#ff0000', 0.145)
    const alpha = control(picker, '.oe-color-alpha')
    assert(alpha.getAttribute('aria-valuenow') === '15', 'Expected 15% for 0.145')
  })

  for (const [initial, key, expected] of [
    [0.145, 'ArrowRight', 0.16],
    [0.575, 'PageDown', 0.48],
    [0.145 - 1e-12, 'ArrowRight', 0.15],
  ]) {
    test(`opacity keeps decimal precision from ${initial} on ${key}`, () => {
      const changed = []
      const picker = mount({ onChange: color => changed.push(color) })
      picker.open('#ff0000', initial)
      press(control(picker, '.oe-color-alpha'), key)
      assert(changed.at(-1) === `rgba(255, 0, 0, ${expected})`, `Unexpected color: ${changed.at(-1)}`)
    })
  }

  test('coarse opacity steps reach fully opaque red without a residual alpha channel', () => {
    const changed = []
    const picker = mount({ onChange: color => changed.push(color) })
    const alpha = control(picker, '.oe-color-alpha')
    press(alpha, 'Home')
    for (let i = 0; i < 10; i++) press(alpha, 'PageUp')
    assert(control(picker, '.oe-color-hex').value === '#ff0000', 'Opaque HEX still has an alpha byte')
    assert(changed.at(-1) === 'rgb(255, 0, 0)', 'Opaque color did not match End')
  })

  test('the hue keyboard wraps at red and supports coarse steps and endpoints', () => {
    const picker = mount()
    const hue = control(picker, '.oe-color-hue')
    for (const [key, expected] of [['PageDown', '350'], ['PageUp', '0'], ['End', '359'], ['ArrowRight', '0'], ['Home', '0']]) {
      press(hue, key)
      assert(hue.getAttribute('aria-valuenow') === expected, `Unexpected hue after ${key}`)
    }
  })

  test('invalid input cannot apply a previous color through either action', () => {
    const applied = []
    const picker = mount({ onApply: value => applied.push(value) })
    const input = enter(picker, 'not a color')
    control(picker, '.oe-color-btn--apply').click()
    press(input, 'Enter')
    assert(applied.length === 0, 'Invalid input applied the previous color')
    assert(input.getAttribute('aria-invalid') === 'true', 'Invalid input was not exposed to assistive technology')
    enter(picker, '#00ff00')
    control(picker, '.oe-color-btn--apply').click()
    assert(applied.at(-1) === 'rgb(0, 255, 0)', 'Corrected input could not be applied')
    assert(input.getAttribute('aria-invalid') !== 'true', 'Corrected input remained marked invalid')
  })

  test('apply reads the visible field even after edits without an input event', () => {
    const applied = []
    const picker = mount({ onApply: value => applied.push(value) })
    const input = control(picker, '.oe-color-hex')
    // Form restoration or a host script can set the DOM value silently.
    input.value = 'invalid'
    press(input, 'Enter')
    assert(applied.length === 0 && input.getAttribute('aria-invalid') === 'true', 'Applied a stale valid color')
    input.value = '#00ff00'
    control(picker, '.oe-color-btn--apply').click()
    assert(applied.length === 1 && applied[0] === 'rgb(0, 255, 0)', 'Ignored the restored field value')
  })

  test('the format button exposes its current visible format in its accessible name', () => {
    const picker = mount()
    const button = control(picker, '.oe-color-format')
    for (const [index, format] of ['HEX', 'RGB', 'HSL', 'HEX'].entries()) {
      assert(button.textContent === format, 'Unexpected visible format')
      assert(button.getAttribute('aria-label')?.startsWith(format + ', '), 'The accessible name did not announce ' + format)
      assert(button.getAttribute('aria-label')?.includes('change color format'), 'Missing activation purpose')
      if (index < 3) button.click()
    }
  })

  test('a nested format switch only announces the surviving format once', () => {
    const formats = []
    const picker = mount({
      onChange: () => control(picker, '.oe-color-format').click(),
      onFormatChange: (_, format) => formats.push(format),
    })
    control(picker, '.oe-color-hex').value = '#00ff00'
    const button = control(picker, '.oe-color-format')
    button.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))
    assert(button.textContent === 'HSL', 'Nested switch did not finish')
    assert(button.getAttribute('aria-label')?.startsWith('HSL, '), 'Nested switch exposed stale format')
    assert(formats.join() === 'HSL', 'Announced stale or duplicate format: ' + formats)
  })

  test('cancelled action clicks leave the draft and active screen pick alone', () => {
    const mock = mockEyeDropper()
    try {
      const actions = []
      const picker = mount({
        onApply: () => actions.push('apply'), onRemove: () => actions.push('remove'),
        onFormatChange: () => actions.push('format'),
      })
      const input = control(picker, '.oe-color-hex')
      input.value = 'lime'
      control(picker, '.oe-color-btn--eyedropper').click()
      picker.element.addEventListener('click', event => event.preventDefault(), true)
      for (const selector of ['.oe-color-format', '.oe-color-btn--apply', '.oe-color-btn--remove', '.oe-color-btn--eyedropper']) {
        control(picker, selector).click()
      }
      assert(actions.length === 0, 'Cancelled actions fired: ' + actions)
      assert(input.value === 'lime', 'Cancelled click replaced the draft')
      assert(mock.pending.length === 1 && !mock.pending[0].signal.aborted, 'Cancelled click replaced the screen pick')
    } finally { mock.restore() }
  })

  test('format switching reads the visible draft without applying a stale color', () => {
    const formats = []
    const picker = mount({ onFormatChange: value => formats.push(value) })
    const input = control(picker, '.oe-color-hex')
    const format = control(picker, '.oe-color-format')
    input.value = 'invalid'
    format.click()
    assert(input.value === 'invalid' && input.getAttribute('aria-invalid') === 'true', 'Lost the invalid draft')
    assert(formats.length === 0, 'Announced a color for an invalid draft')
    input.value = '#00ff00'
    format.click()
    assert(input.value === 'rgb(0, 255, 0)' && formats[0] === input.value, 'Converted a stale color')
  })

  test('a format change reports a silently restored color exactly once', () => {
    const changes = []
    const picker = mount({ onChange: value => changes.push(value) })
    const format = control(picker, '.oe-color-format')
    control(picker, '.oe-color-hex').value = '#00ff00'
    format.click()
    assert(changes.length === 1 && changes[0] === 'rgb(0, 255, 0)', 'Host preview is stale')
    enter(picker, '#0000ff')
    format.click()
    assert(changes.length === 2 && changes[1] === 'rgb(0, 0, 255)', 'Repeated a previous input change')
  })

  test('Enter preserves an untouched color after switching to rounded HSL display', () => {
    const applied = []
    const picker = mount({ onApply: value => applied.push(value) })
    picker.open('#123456')
    control(picker, '.oe-color-btn--apply').click()
    control(picker, '.oe-color-format').click()
    control(picker, '.oe-color-format').click()
    press(control(picker, '.oe-color-hex'), 'Enter')
    assert(applied.length === 2 && applied[0] === applied[1], 'Enter reparsed the rounded display and changed the selected color')
  })

  const cssInputs = [
    { input: '#abcd', expected: 'rgba(170, 187, 204, 0.87)' },
    { input: '#f000', expected: 'rgba(255, 0, 0, 0)', opaque: 'rgb(255, 0, 0)' },
    { input: 'rgb(18 52 86 / 25%)', expected: 'rgba(18, 52, 86, 0.25)' },
    { input: 'rgb(100% 0 50% / .4)', expected: 'rgba(255, 0, 128, 0.4)' },
    { input: 'rgb(105.5 13.4999 198.5 / .5)', expected: 'rgba(106, 13, 199, 0.5)' },
    { input: 'rgba(2.55e2 +0 0 / 5e-1)', expected: 'rgba(255, 0, 0, 0.5)' },
    { input: 'rgb(18 52 86 / 0%)', expected: 'rgba(18, 52, 86, 0)', opaque: 'rgb(18, 52, 86)' },
    { input: 'hsl(.5turn 100% 50% / 25%)', expected: 'rgba(0, 255, 255, 0.25)' },
    { input: 'hsla(-120deg 100% 50% / .75)', expected: 'rgba(0, 0, 255, 0.75)' },
    { input: 'hsl(200grad 100% 50%)', expected: 'rgb(0, 255, 255)' },
    { input: 'hsl(3.141592653589793rad 100% 50%)', expected: 'rgb(0, 255, 255)' },
    { input: 'rebeccapurple', expected: 'rgb(102, 51, 153)' },
    { input: 'LightGoldenRodYellow', expected: 'rgb(250, 250, 210)' },
    { input: 'GrEy', expected: 'rgb(128, 128, 128)' },
    { input: 'transparent', expected: 'rgba(0, 0, 0, 0)', opaque: 'rgb(0, 0, 0)' },
    { input: 'oklch(50% 0 180deg / 25%)', expected: 'rgba(99, 99, 99, 0.25)' },
    { input: 'oklch(.5 0% .75turn / 0)', expected: 'rgba(99, 99, 99, 0)', opaque: 'rgb(99, 99, 99)' },
    { input: 'oklch(100% 0 0)', expected: 'rgb(255, 255, 255)' },
    { input: 'oklch(0% 0 0)', expected: 'rgb(0, 0, 0)' },
  ]

  for (const fixture of cssInputs) {
    test(`open, edit, apply and reopen preserve the normalized color for ${fixture.input}`, () => {
      const applied = []
      const changed = []
      const picker = mount({ onApply: value => applied.push(value), onChange: value => changed.push(value) })
      picker.open(fixture.input)
      const apply = control(picker, '.oe-color-btn--apply')
      const format = control(picker, '.oe-color-format')
      const input = control(picker, '.oe-color-hex')
      apply.click()
      assert(applied.at(-1) === fixture.expected, `Unexpected open result: ${applied.at(-1)}`)

      format.click()
      format.click()
      press(input, 'Enter')
      assert(applied.at(-1) === fixture.expected, 'An unchanged HSL display changed the imported color')

      picker.close()
      picker.open(applied.at(-1))
      apply.click()
      assert(applied.at(-1) === fixture.expected, 'The normalized callback value changed when reopened')

      enter(picker, fixture.input)
      assert(input.value === fixture.input, 'Typing replaced the draft text')
      assert(input.getAttribute('aria-invalid') !== 'true', 'Supported CSS input was marked invalid')
      assert(changed.at(-1) === fixture.expected, `Unexpected input result: ${changed.at(-1)}`)
      press(input, 'Enter')
      assert(applied.at(-1) === fixture.expected, 'Enter changed the accepted input')

      if (fixture.opaque) {
        press(control(picker, '.oe-color-alpha'), 'End')
        assert(changed.at(-1) === fixture.opaque, 'Zero alpha discarded the hidden RGB channels')
      }
    })
  }

  test('malformed CSS syntax and Unicode lookalikes cannot replace or apply the previous selection', () => {
    const applied = []
    const changed = []
    const picker = mount({ onApply: value => applied.push(value), onChange: value => changed.push(value) })
    const invalid = [
      'rgb(255, 0 0)', 'rgb(255 0, 0)', 'rgb(255, 0, 0 / .5)',
      'hsl(120, 100% 50%)', 'hsl(120 100%, 50% / .5)',
      'oklch(50%, .1, 30)', 'oklch(50% .1 / 30)', 'oklch(50% .1 30 // .5)',
      'red / .5', '#12345', 'blacK', 'oKlch(50% 0 0)',
      'rgb(255,\u00a00,0)', 'rgb(255 0 0\u00a0/ .5)', 'rgb(\u00a0255 0 0)',
      'rgba(255,0,0,\u2003.5)', 'hsl(120\u00a0,100%,50%)',
      'hsl(120 100% 50% / \u202f50%)', 'oklch(50% 0 0\u00a0)', 'oklch(50% 0 0 / \u20070.5)',
    ]
    for (const value of invalid) {
      const input = enter(picker, value)
      assert(input.getAttribute('aria-invalid') === 'true', `Malformed input was accepted: ${value}`)
      control(picker, '.oe-color-btn--apply').click()
      press(input, 'Enter')
      let failure
      try { picker.open(value) } catch (error) { failure = error }
      assert(failure instanceof TypeError, `open accepted malformed input: ${value}`)
    }
    assert(applied.length === 0 && changed.length === 0, 'Malformed syntax emitted a committed color')
    picker.open('#123456')
    control(picker, '.oe-color-btn--apply').click()
    assert(applied.at(-1) === 'rgb(18, 52, 86)', 'Invalid input left the picker unusable')
  })

  test('the value input leaves Tab to host focus management without exposing handled keys', () => {
    const applied = []
    const picker = mount({ onApply: color => applied.push(color) })
    const input = control(picker, '.oe-color-hex')
    const seen = []
    const listener = event => seen.push([event.key, event.shiftKey])
    document.body.addEventListener('keydown', listener)
    try {
      for (const shiftKey of [false, true]) {
        const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
        input.dispatchEvent(tab)
        assert(!tab.defaultPrevented, 'The picker prevented native Tab navigation')
      }
      press(input, 'ArrowLeft')
      press(input, 'a')
      press(input, 'Enter')
      assert(applied.join() === 'rgb(255, 0, 0)', 'Enter did not apply the current color')
      press(input, 'Escape')
      assert(picker.element.style.display === 'none', 'Escape did not close the picker')
      assert(JSON.stringify(seen) === JSON.stringify([['Tab', false], ['Tab', true]]),
        'Host did not receive only unhandled Tab directions: ' + JSON.stringify(seen))
    } finally { document.body.removeEventListener('keydown', listener) }
  })

  test('sliders respect host shortcuts, canceled events and IME confirmation', () => {
    const changes = []
    const picker = mount({ onChange: color => changes.push(color) })
    for (const selector of ['.oe-color-hue', '.oe-color-sv', '.oe-color-alpha']) {
      const slider = control(picker, selector)
      for (const flags of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }, { keyCode: 229 }]) {
        const event = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true, ...flags })
        if (flags.keyCode) Object.defineProperty(event, 'keyCode', { value: flags.keyCode })
        slider.dispatchEvent(event)
        assert(!event.defaultPrevented, selector + ' consumed a host or IME shortcut')
      }
      const handled = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
      handled.preventDefault()
      slider.dispatchEvent(handled)
      assert(changes.length === 0, selector + ' changed the color')
    }
    const hue = control(picker, '.oe-color-hue')
    press(hue, 'ArrowRight', { shiftKey: true })
    assert(changes.length === 1 && hue.getAttribute('aria-valuenow') === '10', 'Shift step changed')
  })

  test('IME Escape on a toolbar control leaves the current draft open', () => {
    const picker = mount()
    const apply = control(picker, '.oe-color-btn--apply')
    const composing = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(composing, 'keyCode', { value: 229 })
    apply.dispatchEvent(composing)
    assert(!composing.defaultPrevented, 'Picker consumed the IME key')
    assert(picker.element.style.display !== 'none', 'IME Escape discarded the draft')
    press(apply, 'Escape')
    assert(picker.element.style.display === 'none', 'Escape after composition must close the picker')
  })

  test('composition Enter does not apply a color', () => {
    let applied = 0
    const picker = mount({ onApply: () => applied++ })
    press(control(picker, '.oe-color-hex'), 'Enter', { isComposing: true })
    assert(applied === 0, 'IME composition confirmation applied the color')
  })

  test('an active composition session shields Enter and Escape even without key event flags', () => {
    const applied = []
    const picker = mount({ onApply: color => applied.push(color) })
    const input = control(picker, '.oe-color-hex')
    const keys = []
    const onKey = event => keys.push(event.key)
    document.body.addEventListener('keydown', onKey)
    try {
      input.focus()
      input.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }))
      for (const key of ['Enter', 'Escape', 'Tab']) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: false })
        input.dispatchEvent(event)
        assert(!event.defaultPrevented, `Composition consumed ${key}`)
      }
      assert(applied.length === 0 && picker.element.style.display !== 'none', 'Composition applied or closed the picker')
      assert(keys.join() === 'Enter,Escape,Tab', 'Composition intercepted host keys')
      input.dispatchEvent(new window.CompositionEvent('compositionend', { bubbles: true }))
      press(input, 'Enter', { ctrlKey: true })
      assert(applied.length === 0, 'Composition end changed host shortcut handling')
      press(input, 'Enter')
      assert(applied.join() === 'rgb(255, 0, 0)', 'Enter did not recover after compositionend')
      press(input, 'Escape')
      assert(picker.element.style.display === 'none', 'Escape did not recover after compositionend')
    } finally { document.body.removeEventListener('keydown', onKey) }
  })

  for (const interruption of ['blur', 'reopen', 'close/reopen']) {
    test(`a ${interruption} retires an abandoned composition session`, () => {
      const applied = []
      const picker = mount({ onApply: color => applied.push(color) })
      const input = control(picker, '.oe-color-hex')
      const other = document.createElement('button')
      document.body.append(other)
      try {
        input.focus()
        input.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }))
        if (interruption === 'blur') { other.focus(); input.focus() }
        else {
          if (interruption === 'close/reopen') picker.close()
          picker.open('#123456')
          input.focus()
        }
        press(input, 'Enter')
        assert(applied.join() === (interruption === 'blur' ? 'rgb(255, 0, 0)' : 'rgb(18, 52, 86)'), 'Abandoned composition blocked the new value')
      } finally { other.remove() }
    })
  }

  test('invalid open preserves an active composition session and the current value', () => {
    const applied = []
    const picker = mount({ onApply: color => applied.push(color) })
    const input = control(picker, '.oe-color-hex')
    input.focus()
    input.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }))
    try { picker.open('invalid') } catch { /* expected invalid color */ }
    press(input, 'Enter')
    assert(applied.length === 0, 'Rejected open reset composition state')
    input.dispatchEvent(new window.CompositionEvent('compositionend', { bubbles: true }))
    press(input, 'Enter')
    assert(applied.join() === 'rgb(255, 0, 0)', 'Rejected open changed the current color')
  })

  function composingInput(input, value, data, isComposing = true) {
    input.value = value
    input.dispatchEvent(new window.InputEvent('input', {
      bubbles: true, isComposing, inputType: 'insertCompositionText', data,
    }))
  }

  function composition(input, type, data = '') {
    const event = new window.CompositionEvent(type, { bubbles: true, data })
    // Happy DOM currently omits CompositionEvent.data; model the native
    // read-only event value explicitly there, not the picker behavior.
    if (event.data === undefined) Object.defineProperty(event, 'data', { value: data })
    input.dispatchEvent(event)
  }

  for (const order of ['input before compositionend', 'compositionend before input', 'same final input']) {
    test(`IME publishes a committed draft once (${order})`, async () => {
      const changes = [], applies = []
      const picker = mount({ onChange: value => changes.push(value), onApply: value => applies.push(value) })
      const input = control(picker, '.oe-color-hex')
      const preview = control(picker, '.oe-color-preview')
      const before = preview.style.getPropertyValue('--oe-preview-color')
      input.focus(); composition(input, 'compositionstart')
      composingInput(input, 'blue', 'blue')
      assert(changes.length === 0 && preview.style.getPropertyValue('--oe-preview-color') === before,
        'A provisional valid composition published a committed color')
      if (order === 'input before compositionend') {
        composingInput(input, 'green', 'green')
        assert(changes.length === 0, 'Final composing input published before completion')
        composition(input, 'compositionend', 'green')
      } else if (order === 'compositionend before input') {
        composition(input, 'compositionend', 'green')
        await settle()
        assert(changes.length === 0, 'A not-yet-updated final field committed the old provisional composition')
        composingInput(input, 'green', 'green', false)
      } else {
        composition(input, 'compositionend', 'blue')
      }
      await settle()
      const expected = order === 'same final input' ? 'rgb(0, 0, 255)' : 'rgb(0, 128, 0)'
      assert(changes.join() === expected, 'Expected exactly one completed color: ' + changes.join(' | '))
      composingInput(input, input.value, order === 'same final input' ? 'blue' : 'green', false)
      await settle()
      assert(changes.join() === expected, 'Duplicate final input emitted a second committed change')
      press(input, 'Enter')
      assert(applies.join() === expected, 'Completed IME draft could not be applied')
      enter(picker, 'yellow')
      assert(changes.at(-1) === 'rgb(255, 255, 0)' && changes.length === 2, 'Ordinary live input no longer commits')
    })
  }

  test('a composition with only a final input still commits it once', async () => {
    const changes = []
    const picker = mount({ onChange: value => changes.push(value) })
    const input = control(picker, '.oe-color-hex')
    input.focus(); composition(input, 'compositionstart')
    composition(input, 'compositionend', 'blue'); await settle()
    assert(changes.length === 0, 'Composition with no field edit emitted a color')
    composingInput(input, 'blue', 'blue', false); await settle()
    composingInput(input, 'blue', 'blue', false)
    assert(changes.join() === 'rgb(0, 0, 255)', 'Final-only composition lost or duplicated its color')
  })

  for (const finalValue of ['', '#ff0000']) {
    test(`cancelled composition leaves the prior model and draft validity (${finalValue || 'empty'})`, async () => {
      const changes = [], applies = []
      const picker = mount({ onChange: value => changes.push(value), onApply: value => applies.push(value) })
      const input = control(picker, '.oe-color-hex')
      const preview = control(picker, '.oe-color-preview')
      const before = preview.style.getPropertyValue('--oe-preview-color')
      input.focus(); composition(input, 'compositionstart')
      composingInput(input, 'blue', 'blue')
      composingInput(input, finalValue, '')
      composition(input, 'compositionend', '')
      await settle()
      assert(changes.length === 0 && preview.style.getPropertyValue('--oe-preview-color') === before,
        'Cancelled composition left a provisional color in the model')
      assert((input.getAttribute('aria-invalid') === 'true') === !finalValue, 'Cancelled draft validity was stale')
      press(input, 'Enter')
      assert(applies.join() === (finalValue ? 'rgb(255, 0, 0)' : ''), 'Cancelled draft applied a provisional color')
    })
  }

  test('a completed composition followed by blur still commits once', async () => {
    const changes = []
    const picker = mount({ onChange: value => changes.push(value) })
    const input = control(picker, '.oe-color-hex')
    const other = document.createElement('button'); document.body.append(other)
    try {
      input.focus(); composition(input, 'compositionstart')
      composingInput(input, 'blue', 'blue')
      composition(input, 'compositionend', 'blue')
      other.focus(); await settle()
      assert(changes.join() === 'rgb(0, 0, 255)', 'Blur lost or duplicated the completed composition')
      assert(document.activeElement === other, 'Composition completion stole host focus')
    } finally { other.remove() }
  })

  for (const action of ['reopen', 'close/reopen', 'slider']) {
    test(`a newer ${action} owns color instead of a queued completed composition`, async () => {
      const changes = [], applies = []
      const picker = mount({ onChange: value => changes.push(value), onApply: value => applies.push(value) })
      const input = control(picker, '.oe-color-hex')
      input.focus(); composition(input, 'compositionstart')
      composingInput(input, 'blue', 'blue')
      composition(input, 'compositionend', 'blue')
      if (action === 'slider') press(control(picker, '.oe-color-hue'), 'PageUp')
      else {
        if (action === 'close/reopen') picker.close()
        picker.open('#123456')
      }
      await settle()
      const expected = action === 'slider' ? 'rgb(255, 43, 0)' : 'rgb(18, 52, 86)'
      assert(changes.join() === (action === 'slider' ? expected : ''), 'Superseded composition emitted a color: ' + changes.join(' | '))
      press(input, 'Enter')
      assert(applies.join() === expected, 'Queued composition replaced a newer interaction')
    })
  }

  test('Apply leaves an active IME candidate intact until composition commits', async () => {
    const changes = [], applies = []
    const picker = mount({ onChange: value => changes.push(value), onApply: value => applies.push(value) })
    const input = control(picker, '.oe-color-hex')
    const apply = control(picker, '.oe-color-btn--apply')
    input.focus(); composition(input, 'compositionstart')
    composingInput(input, 'blue', 'blue')
    apply.click()
    assert(applies.length === 0 && changes.length === 0, 'Apply submitted an unconfirmed IME candidate')
    assert(input.value === 'blue', 'Apply overwrote the composing text')
    composition(input, 'compositionend', 'blue'); await settle()
    apply.click()
    assert(changes.join() === 'rgb(0, 0, 255)' && applies.join() === 'rgb(0, 0, 255)',
      'A completed composition must change and apply the final color once')
  })

  test('format switching during active composition uses the committed color and retires the draft', async () => {
    const changes = [], formats = [], applies = []
    const picker = mount({ onChange: value => changes.push(value), onFormatChange: (value, format) => formats.push([value, format]), onApply: value => applies.push(value) })
    const input = control(picker, '.oe-color-hex')
    input.focus(); composition(input, 'compositionstart')
    composingInput(input, 'blue', 'blue')
    control(picker, '.oe-color-format').click()
    composition(input, 'compositionend', 'blue'); await settle()
    assert(changes.length === 0 && formats.length === 1 && formats[0][1] === 'RGB', 'Format switch published a provisional color')
    assert(input.value === 'rgb(255, 0, 0)', 'Format switch used the unfinished draft')
    press(input, 'Enter')
    assert(applies.join() === 'rgb(255, 0, 0)', 'Retired composition blocked the new format')
  })

  test('a superseding screen-pick request cannot be cancelled by composition completion', async () => {
    const mock = mockEyeDropper()
    try {
      const changes = []
      const picker = mount({ onChange: value => changes.push(value) })
      const input = control(picker, '.oe-color-hex'), button = control(picker, '.oe-color-btn--eyedropper')
      button.click()
      mock.pending[0].signal.addEventListener('abort', () => button.click(), { once: true })
      input.focus(); composition(input, 'compositionstart')
      composingInput(input, 'blue', 'blue')
      composition(input, 'compositionend', 'blue'); await settle()
      assert(changes.length === 0 && mock.pending.length === 2 && !mock.pending[1].signal.aborted,
        'Superseded composing draft cancelled or replaced the current screen pick')
      mock.pending[1].resolve({ sRGBHex: '#00ff00' }); await settle()
      assert(changes.join() === 'rgb(0, 255, 0)' && input.value === '#00ff00', 'Current mocked screen selection lost ownership')
      mock.pending[0].resolve({ sRGBHex: '#0000ff' }); await settle()
      assert(changes.length === 1, 'Retired mocked screen-selection result escaped')
    } finally { mock.restore() }
  })

  test('IME keys with keyCode 229 cannot apply or close the picker', () => {
    let applied = 0
    const picker = mount({ onApply: () => applied++ })
    const input = control(picker, '.oe-color-hex')
    press(input, 'Enter', { isComposing: false, keyCode: 229 })
    assert(applied === 0, 'IME Enter applied the color')
    press(input, 'Escape', { isComposing: false, keyCode: 229 })
    assert(picker.element.style.display !== 'none', 'IME Escape closed the picker')
    press(input, 'Enter')
    assert(applied === 1, 'Enter after composition should apply the color')
  })

  for (const selector of ['.oe-color-sv', '.oe-color-hue', '.oe-color-alpha', '.oe-color-format', '.oe-color-hex', '.oe-color-btn--apply', '.oe-color-btn--remove']) {
    test(`Escape closes the picker from ${selector}`, () => {
      const picker = mount()
      press(control(picker, selector), 'Escape')
      assert(picker.element.style.display === 'none', 'Escape did not close the picker')
    })
  }

  test('the color input has an accessible name', () => {
    const picker = mount()
    const input = control(picker, '.oe-color-hex')
    assert(Boolean(input.getAttribute('aria-label') || input.labels?.length), 'Color input has no accessible name')
  })

  test('closing prevents retained controls from emitting callbacks', () => {
    const actions = []
    const picker = mount({ onApply: () => actions.push('apply'), onChange: () => actions.push('change'), onRemove: () => actions.push('remove'), onFormatChange: () => actions.push('format') })
    picker.close()
    control(picker, '.oe-color-btn--apply').click()
    control(picker, '.oe-color-btn--remove').click()
    control(picker, '.oe-color-format').click()
    press(control(picker, '.oe-color-hue'), 'ArrowRight')
    enter(picker, '#00ff00')
    assert(actions.length === 0, 'Closed controls emitted callbacks')
  })

  for (const operation of ['close', 'destroy', 'open']) {
    test(`${operation} aborts EyeDropper and ignores its stale result`, async () => {
      const mock = mockEyeDropper()
      let picker
      try {
        const changed = []
        picker = mount({ onChange: value => changed.push(value) })
        control(picker, '.oe-color-btn--eyedropper').click()
        assert(mock.pending.length === 1, 'EyeDropper did not open')
        if (operation === 'open') picker.open('#0000ff')
        else picker[operation]()
        assert(mock.pending[0].signal?.aborted, 'EyeDropper was not cancelled with its AbortSignal')
        mock.pending[0].resolve({ sRGBHex: '#00ff00' })
        await settle()
        assert(changed.length === 0, 'A stale EyeDropper result emitted a change')
        if (operation === 'open') assert(control(picker, '.oe-color-hex').value === '#0000ff', 'A stale EyeDropper result replaced the reopened color')
      } finally {
        picker?.destroy()
        mock.restore()
      }
    })
  }

  for (const [outer, nested] of [['pick', 'destroy'], ['open', 'close'], ['close', 'open'], ['pick', 'open']]) {
    test(`EyeDropper abort during ${outer} respects a nested ${nested}`, () => {
      const mock = mockEyeDropper()
      try {
        const picker = mount()
        const button = control(picker, '.oe-color-btn--eyedropper')
        button.click()
        mock.pending[0].signal.addEventListener('abort', () => {
          if (nested === 'open') picker.open('#0000ff')
          else picker[nested]()
        })
        if (outer === 'pick') button.click()
        else if (outer === 'open') picker.open('#00ff00')
        else picker.close()

        assert(mock.pending.length === 1, 'A stale request opened after abort')
        if (nested === 'close') assert(picker.element.style.display === 'none', 'Nested close was lost')
        if (nested === 'destroy') assert(!picker.element.isConnected, 'Destroyed picker remained mounted')
        if (nested === 'open') {
          assert(picker.element.style.display !== 'none', 'Nested open was hidden')
          assert(control(picker, '.oe-color-hex').value === '#0000ff', 'Nested color was lost')
        }
      } finally { mock.restore() }
    })
  }

  test('applying a color retires an unfinished screen pick even if the picker stays open', async () => {
    const mock = mockEyeDropper()
    try {
      const applied = [], changes = []
      const picker = mount({ onApply: color => applied.push(color), onChange: color => changes.push(color) })
      control(picker, '.oe-color-btn--eyedropper').click()
      control(picker, '.oe-color-btn--apply').click()
      mock.pending[0].resolve({ sRGBHex: '#0000ff' })
      await settle()
      assert(applied.length === 1 && applied[0] === 'rgb(255, 0, 0)', 'Apply did not commit the displayed color')
      assert(changes.length === 0, 'A late screen pick changed the committed color')
      assert(mock.pending[0].signal.aborted, 'Apply did not release the pending screen pick')
    } finally { mock.restore() }
  })

  test('removing a color cancels a screen pick even when the host keeps the picker open', async () => {
    const mock = mockEyeDropper()
    try {
      const actions = []
      const picker = mount({ onRemove: () => actions.push('removed'), onChange: color => actions.push(color) })
      control(picker, '.oe-color-btn--eyedropper').click()
      control(picker, '.oe-color-btn--remove').click()
      mock.pending[0].resolve({ sRGBHex: '#0000ff' })
      await settle()
      assert(actions.length === 1 && actions[0] === 'removed', 'An obsolete pick restored the removed color')
      assert(mock.pending[0].signal.aborted, 'Remove did not release the pending screen pick')
    } finally { mock.restore() }
  })

  test('a late EyeDropper result cannot replace a newer draft or slider edit', async () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      const input = control(picker, '.oe-color-hex')
      const button = control(picker, '.oe-color-btn--eyedropper')
      for (const edit of [
        () => enter(picker, '#12'),
        () => enter(picker, '#0000ff'),
        () => press(control(picker, '.oe-color-alpha'), 'ArrowLeft'),
        () => pointer(control(picker, '.oe-color-hue'), 'pointerdown'),
      ]) {
        button.click()
        const request = mock.pending.at(-1)
        edit()
        const edited = input.value
        request.resolve({ sRGBHex: '#00ff00' })
        await settle()
        assert(input.value === edited, 'An earlier screen pick overwrote the latest edit')
        assert(request.signal.aborted, 'The edit left the old screen pick active')
      }
    } finally { mock.restore() }
  })

  test('closing during EyeDropper cancellation prevents a replacement from opening', () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      const button = control(picker, '.oe-color-btn--eyedropper')
      button.click()
      mock.pending[0].signal.addEventListener('abort', () => picker.close())
      button.click()
      assert(mock.pending.length === 1, 'The closed picker started a second screen pick')
      assert(picker.element.style.display === 'none', 'The picker reopened during cancellation')
    } finally { mock.restore() }
  })

  test('a newer open from an abort listener wins over the interrupted open', () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      control(picker, '.oe-color-btn--eyedropper').click()
      mock.pending[0].signal.addEventListener('abort', () => picker.open('#0000ff'))
      picker.open('#00ff00')
      assert(control(picker, '.oe-color-hex').value === '#0000ff', 'The interrupted open replaced a newer color')
    } finally { mock.restore() }
  })

  for (const [selector, key, committedCss, committedHex] of [
    ['.oe-color-hue', 'ArrowRight', 'rgb(255, 4, 0)', '#ff0400'],
    ['.oe-color-sv', 'ArrowDown', 'rgb(252, 0, 0)', '#fc0000'],
    ['.oe-color-alpha', 'ArrowLeft', 'rgba(255, 0, 0, 0.99)', '#ff0000fc'],
  ]) {
    for (const replacePick of [false, true]) {
      test(`${selector} keyboard edit ${replacePick ? 'yields to a replacement screen pick' : 'commits after retiring a screen pick'}`, async () => {
        const mock = mockEyeDropper()
        try {
          const applied = [], changed = []
          const picker = mount({ onApply: color => applied.push(color), onChange: color => changed.push(color) })
          const button = control(picker, '.oe-color-btn--eyedropper')
          const input = control(picker, '.oe-color-hex')
          button.click()
          if (replacePick) {
            mock.pending[0].signal.addEventListener('abort', () => button.click(), { once: true })
          }
          press(control(picker, selector), key)
          assert(mock.pending.length === (replacePick ? 2 : 1), 'Wrong screen-pick ownership')
          assert(mock.pending[0].signal.aborted, 'The previous screen pick was not cancelled')
          if (replacePick) assert(!mock.pending[1].signal.aborted, 'The newer screen pick was cancelled too')
          const expected = replacePick ? 'rgb(255, 0, 0)' : committedCss
          assert(input.value === (replacePick ? '#ff0000' : committedHex), 'The displayed draft changed incorrectly')
          assert(JSON.stringify(changed) === JSON.stringify(replacePick ? [] : [expected]), 'Wrong committed change callback')

          for (const request of mock.pending) request.reject(new DOMException('Cancelled', 'AbortError'))
          await settle()
          control(picker, '.oe-color-btn--apply').click()
          assert(applied.length === 1 && applied[0] === expected, 'Apply returned a hidden keyboard edit: ' + applied.join())
        } finally { mock.restore() }
      })
    }
  }

  test('switching an untouched display format keeps a pending screen pick', async () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      control(picker, '.oe-color-btn--eyedropper').click()
      control(picker, '.oe-color-format').click()
      assert(!mock.pending[0].signal.aborted, 'Changing format cancelled the pending selection')
      mock.pending[0].resolve({ sRGBHex: '#00ff00' })
      await settle()
      assert(control(picker, '.oe-color-hex').value === 'rgb(0, 255, 0)', 'Lost the new screen color')
    } finally { mock.restore() }
  })

  test('switching format after typing a valid draft keeps a pending screen pick', async () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      enter(picker, '#123456')
      control(picker, '.oe-color-btn--eyedropper').click()
      control(picker, '.oe-color-format').click()
      assert(!mock.pending[0].signal.aborted, 'Changing format cancelled the pending selection')
      mock.pending[0].resolve({ sRGBHex: '#00ff00' })
      await settle()
      assert(control(picker, '.oe-color-hex').value === 'rgb(0, 255, 0)', 'Lost the new screen color')
    } finally { mock.restore() }
  })

  test('a new EyeDropper request aborts its predecessor', async () => {
    const mock = mockEyeDropper()
    let picker
    try {
      const changed = []
      picker = mount({ onChange: value => changed.push(value) })
      const button = control(picker, '.oe-color-btn--eyedropper')
      button.click()
      button.click()
      assert(mock.pending.length === 2 && mock.pending[0].signal?.aborted, 'Previous EyeDropper request was not cancelled')
      mock.pending[0].resolve({ sRGBHex: '#ff0000' })
      mock.pending[1].resolve({ sRGBHex: '#00ff00' })
      await settle()
      assert(changed.length === 1 && changed[0] === 'rgb(0, 255, 0)', 'EyeDropper did not retain the newest result')
    } finally {
      picker?.destroy()
      mock.restore()
    }
  })

  test('cancelling EyeDropper leaves the current color usable', async () => {
    const mock = mockEyeDropper()
    let picker
    try {
      const applied = []
      picker = mount({ onApply: value => applied.push(value) })
      control(picker, '.oe-color-btn--eyedropper').click()
      mock.pending[0].reject(new DOMException('Cancelled', 'AbortError'))
      await settle()
      control(picker, '.oe-color-btn--apply').click()
      assert(applied.at(-1) === 'rgb(255, 0, 0)', 'EyeDropper cancellation broke the selected color')
    } finally {
      picker?.destroy()
      mock.restore()
    }
  })

  test('a committed or removed color cannot be overwritten by an older slider drag', () => {
    for (const action of ['apply', 'remove']) {
      const changes = []
      const picker = mount({ onChange: value => changes.push(value) })
      const hue = control(picker, '.oe-color-hue')
      pointer(hue, 'pointerdown')
      control(picker, '.oe-color-btn--' + action).click()
      pointer(hue, 'pointermove', { clientX: hue.getBoundingClientRect().left })
      assert(changes.length === 1, action + ' left a stale drag active')
      pointer(hue, 'pointerdown', { pointerId: 12 })
      assert(changes.length === 2, 'The next drag was blocked')
      picker.destroy()
    }
  })

  test('starting a screen pick retires the previous pointer interaction', async () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      const hue = control(picker, '.oe-color-hue')
      pointer(hue, 'pointerdown')
      control(picker, '.oe-color-btn--eyedropper').click()
      pointer(hue, 'pointermove')
      const request = mock.pending[0]
      request.resolve({ sRGBHex: '#0000ff' })
      await settle()
      assert(!request.signal.aborted, 'A stale slider move aborted the new screen pick')
      assert(control(picker, '.oe-color-hex').value === '#0000ff', 'The picked color was lost')
    } finally { mock.restore() }
  })

  test('editing by text or keyboard supersedes a held pointer on another slider', () => {
    const picker = mount()
    const hue = control(picker, '.oe-color-hue')
    const input = control(picker, '.oe-color-hex')
    for (const edit of [
      () => enter(picker, '#12'),
      () => press(control(picker, '.oe-color-alpha'), 'ArrowLeft'),
    ]) {
      pointer(hue, 'pointerdown')
      edit()
      const current = input.value
      pointer(hue, 'pointermove', { clientX: hue.getBoundingClientRect().left })
      assert(input.value === current, 'The previous pointer move overwrote the latest edit')
      pointer(hue, 'pointerup')
    }
  })

  test('reading a screen pick result cannot replace a color opened by the host', async () => {
    const mock = mockEyeDropper()
    try {
      const changes = []
      const picker = mount({ onChange: value => changes.push(value) })
      control(picker, '.oe-color-btn--eyedropper').click()
      mock.pending[0].resolve({ get sRGBHex() {
        picker.open('#0000ff')
        return '#00ff00'
      } })
      await settle()
      assert(control(picker, '.oe-color-hex').value === '#0000ff', 'The stale pick replaced the new color')
      assert(changes.length === 0, 'The stale pick emitted a change')
    } finally { mock.restore() }
  })

  for (const action of ['input', 'apply', 'format']) {
    test(`invalid visible draft remains marked when ${action} yields to a replacement screen pick`, async () => {
      const mock = mockEyeDropper()
      try {
        const applied = [], changed = [], formats = []
        const picker = mount({ onApply: color => applied.push(color), onChange: color => changed.push(color), onFormatChange: color => formats.push(color) })
        const button = control(picker, '.oe-color-btn--eyedropper')
        const input = control(picker, '.oe-color-hex')
        button.click()
        mock.pending[0].signal.addEventListener('abort', () => button.click(), { once: true })
        if (action === 'input') enter(picker, 'invalid')
        else {
          input.value = 'invalid'
          control(picker, action === 'apply' ? '.oe-color-btn--apply' : '.oe-color-format').click()
        }
        assert(mock.pending.length === 2 && mock.pending[0].signal.aborted && !mock.pending[1].signal.aborted, 'Wrong replacement ownership')
        assert(input.value === 'invalid' && input.getAttribute('aria-invalid') === 'true', 'Visible invalid draft lost its error indication')
        assert(applied.length === 0 && changed.length === 0 && formats.length === 0, 'Superseded action committed a color')
        mock.pending[1].reject(new DOMException('Cancelled', 'AbortError'))
        await settle()
        assert(input.value === 'invalid' && input.getAttribute('aria-invalid') === 'true', 'Cancelling replacement cleared the invalid draft indication')
        control(picker, '.oe-color-btn--apply').click()
        press(input, 'Enter')
        assert(applied.length === 0, 'Invalid draft applied an earlier color')
        enter(picker, '#0000ff')
        assert(input.getAttribute('aria-invalid') !== 'true', 'Corrected draft remained marked invalid')
        assert(changed.length === 1 && changed[0] === 'rgb(0, 0, 255)', 'Corrected draft did not commit exactly once')
        control(picker, '.oe-color-btn--apply').click()
        assert(applied.length === 1 && applied[0] === 'rgb(0, 0, 255)', 'Corrected value could not be applied')
      } finally { mock.restore() }
    })
  }

  test('invalid retired text does not mark a newer valid open during screen-pick cancellation', () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      control(picker, '.oe-color-btn--eyedropper').click()
      mock.pending[0].signal.addEventListener('abort', () => picker.open('#0000ff'), { once: true })
      const input = enter(picker, 'invalid')
      assert(input.value === '#0000ff' && input.getAttribute('aria-invalid') !== 'true', 'A retired draft marked the replacement color invalid')
    } finally { mock.restore() }
  })

  for (const text of ['invalid', '#123456']) {
    test(`a newer successful screen pick owns a superseded ${text === 'invalid' ? 'invalid' : 'valid'} draft`, async () => {
      const mock = mockEyeDropper()
      try {
        const changed = []
        const picker = mount({ onChange: color => changed.push(color) })
        const button = control(picker, '.oe-color-btn--eyedropper')
        button.click()
        mock.pending[0].signal.addEventListener('abort', () => button.click(), { once: true })
        const input = enter(picker, text)
        assert(input.value === text && (input.getAttribute('aria-invalid') === 'true') === (text === 'invalid'), 'The current visible draft had the wrong validity')
        assert(changed.length === 0 && mock.pending.length === 2 && !mock.pending[1].signal.aborted, 'The retired text took precedence over the new picker')
        mock.pending[1].resolve({ sRGBHex: '#00ff00' })
        await settle()
        assert(input.value === '#00ff00' && input.getAttribute('aria-invalid') !== 'true', 'The accepted screen color did not replace the draft')
        assert(changed.length === 1 && changed[0] === 'rgb(0, 255, 0)', 'The newer pick did not commit exactly once')
      } finally { mock.restore() }
    })
  }

  for (const action of ['input', 'apply', 'format']) {
    test(`corrected visible draft clears stale invalid indication when ${action} yields to a replacement screen pick`, async () => {
      const mock = mockEyeDropper()
      try {
        const applied = [], changed = [], formats = []
        const picker = mount({ onApply: color => applied.push(color), onChange: color => changed.push(color), onFormatChange: color => formats.push(color) })
        const button = control(picker, '.oe-color-btn--eyedropper')
        const input = enter(picker, 'invalid')
        assert(input.getAttribute('aria-invalid') === 'true', 'Invalid starting draft was not marked')
        button.click()
        mock.pending[0].signal.addEventListener('abort', () => button.click(), { once: true })
        if (action === 'input') enter(picker, '#123456')
        else {
          input.value = '#123456'
          control(picker, action === 'apply' ? '.oe-color-btn--apply' : '.oe-color-format').click()
        }
        assert(mock.pending.length === 2 && mock.pending[0].signal.aborted && !mock.pending[1].signal.aborted, 'Wrong replacement ownership')
        assert(input.value === '#123456' && input.getAttribute('aria-invalid') !== 'true', 'The corrected visible draft retained an invalid indication')
        assert(applied.length === 0 && changed.length === 0 && formats.length === 0, 'Superseded action committed a color')
        mock.pending[1].reject(new DOMException('Cancelled', 'AbortError'))
        await settle()
        assert(input.value === '#123456' && input.getAttribute('aria-invalid') !== 'true', 'Cancelling replacement restored the invalid indication')
        control(picker, '.oe-color-btn--apply').click()
        assert(applied.length === 1 && applied[0] === 'rgb(18, 52, 86)', 'Corrected visible draft could not be applied later')
      } finally { mock.restore() }
    })
  }


  for (const [format, switches] of [['HEX', 0], ['RGB', 1], ['HSL', 2]]) {
    for (const action of ['input', 'apply']) {
      for (const hostValidity of [false, true]) {
        test(`restoring the exact synced ${format} draft during superseded ${action} preserves current validity (host=${hostValidity})`, async () => {
          const mock = mockEyeDropper()
          try {
            const applied = [], changed = [], formats = []
            const picker = mount({ onApply: color => applied.push(color), onChange: color => changed.push(color), onFormatChange: color => formats.push(color) })
            picker.open('rgb(18.5 52.125 86.75 / .145)')
            const formatButton = control(picker, '.oe-color-format')
            for (let i = 0; i < switches; i++) formatButton.click()
            assert(formatButton.textContent === format, 'Wrong starting format')
            formats.length = 0
            const input = control(picker, '.oe-color-hex')
            const synced = input.value
            const preview = control(picker, '.oe-color-preview')
            const originalPreview = preview.style.getPropertyValue('--oe-preview-color')
            enter(picker, 'invalid')
            assert(input.getAttribute('aria-invalid') === 'true', 'Invalid starting draft was not marked')

            if (hostValidity) {
              input.setAttribute('aria-invalid', 'grammar')
              input.setCustomValidity('Host validation')
            }
            const screen = control(picker, '.oe-color-btn--eyedropper')
            const apply = control(picker, '.oe-color-btn--apply')
            screen.click()
            mock.pending[0].signal.addEventListener('abort', () => screen.click(), { once: true })
            if (action === 'input') enter(picker, synced)
            else {
              input.value = synced
              apply.click()
            }

            const expectedValidity = hostValidity ? 'grammar' : null
            const expectedMessage = hostValidity ? 'Host validation' : ''
            assert(input.value === synced && input.getAttribute('aria-invalid') === expectedValidity &&
              input.validationMessage === expectedMessage, 'Synced valid draft retained a stale indication or lost host validation')
            assert(preview.style.getPropertyValue('--oe-preview-color') === originalPreview, 'A retired edit changed the precise color')
            assert(mock.pending.length === 2 && mock.pending[0].signal.aborted && !mock.pending[1].signal.aborted, 'Wrong replacement ownership')
            assert(applied.length === 0 && changed.length === 0 && formats.length === 0, 'Superseded action committed a color')

            mock.pending[1].reject(new DOMException('Cancelled', 'AbortError'))
            await settle()
            assert(input.value === synced && input.getAttribute('aria-invalid') === expectedValidity &&
              input.validationMessage === expectedMessage, 'Cancelling replacement changed current validity')
            if (!hostValidity) {
              apply.click()
              assert(applied.length === 1 && applied[0] === 'rgba(19, 52, 87, 0.15)', 'The original precise color could not be applied')
              assert(preview.style.getPropertyValue('--oe-preview-color') === originalPreview, 'An exact synced display was reparsed')
            }
          } finally { mock.restore() }
        })
      }
    }
  }

  test('a superseded valid draft does not clear unrelated host validity', async () => {
    const mock = mockEyeDropper()
    try {
      const picker = mount()
      const button = control(picker, '.oe-color-btn--eyedropper')
      const input = enter(picker, 'invalid')
      input.setAttribute('aria-invalid', 'grammar')
      input.setCustomValidity('Host validation')
      button.click()
      mock.pending[0].signal.addEventListener('abort', () => button.click(), { once: true })
      enter(picker, '#123456')
      assert(input.getAttribute('aria-invalid') === 'grammar' && input.validationMessage === 'Host validation', 'The retired action cleared host validation')
      assert(!mock.pending[1].signal.aborted, 'The retired draft canceled the new screen pick')
      mock.pending[1].reject(new DOMException('Cancelled', 'AbortError'))
      await settle()
      assert(input.getAttribute('aria-invalid') === 'grammar' && input.validationMessage === 'Host validation', 'Screen pick cancellation cleared host validation')
    } finally { mock.restore() }
  })

  test('late IME input after reopening updates validity without publishing a change', () => {
    const changes = []
    const picker = mount({ onChange: value => changes.push(value) })
    const input = control(picker, '.oe-color-hex')
    composition(input, 'compositionstart')
    picker.close()
    picker.open('#123456')
    composingInput(input, 'invalid', 'invalid')
    assert(input.getAttribute('aria-invalid') === 'true', 'Late invalid text was not marked')
    composingInput(input, 'red', 'red')
    assert(!input.hasAttribute('aria-invalid'), 'Corrected text kept a stale error')
    assert(changes.length === 0, 'Superseded input committed a change')
  })

  test('valid input and Apply preserve validation installed by the host', () => {
    const picker = mount()
    const input = enter(picker, 'invalid')
    input.setAttribute('aria-invalid', 'grammar')
    input.setCustomValidity('Host validation')
    enter(picker, 'blue')
    assert(input.getAttribute('aria-invalid') === 'grammar', 'Editing cleared a host diagnostic')
    press(input, 'Enter')
    assert(input.getAttribute('aria-invalid') === 'grammar' && input.validationMessage === 'Host validation',
      'Applying a valid color cleared a host diagnostic')
  })

  test('correcting repeated invalid edits restores pre-existing host validation', () => {
    for (const validity of ['true', 'grammar', 'spelling', 'false']) {
      const picker = mount()
      const input = control(picker, '.oe-color-hex')
      input.setAttribute('aria-invalid', validity)
      enter(picker, 'invalid')
      enter(picker, 'still invalid')
      assert(input.getAttribute('aria-invalid') === 'true', 'Invalid text is not marked')
      enter(picker, 'blue')
      assert(input.getAttribute('aria-invalid') === validity, 'Original host validity lost: ' + validity)
    }
  })

  for (const item of cases) {
    try {
      await item.run()
      results.push({ name: item.name, status: 'pass' })
    } catch (error) {
      results.push({ name: item.name, status: 'fail', error: error?.stack || String(error) })
    } finally {
      for (const picker of pickers.splice(0)) picker.destroy()
    }
  }

  const failed = results.filter(result => result.status === 'fail')
  return { passed: results.length - failed.length, failed: failed.length, results }
}
