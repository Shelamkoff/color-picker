import {
  COLOR_FORMATS, hsvToRgb,
  formatColor, roundAlpha, parseColorInput,
} from './colorMath.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const ICON_EYEDROPPER = 'M11 7l6 6 M4 16l11.7 -11.7a1 1 0 0 1 1.4 0l2.6 2.6a1 1 0 0 1 0 1.4l-11.7 11.7h-4v-4z'
const ICON_CHECK = 'M5 12l5 5l10 -10'
const ICON_REMOVE = 'M18 6l-12 12 M6 6l12 12'

/**
 * @param {Document} document
 * @param {string} tag
 * @param {string} [className]
 * @param {Record<string, string>} [attrs]
 * @returns {HTMLElement}
 */
function createElement(document, tag, className, attrs) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}

/** @param {HTMLElement} button @param {string} pathData @param {string} [size] */
function appendIcon(button, pathData, size = '16') {
  const document = button.ownerDocument
  const icon = document.createElementNS(SVG_NS, 'svg')
  const attributes = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': 'true',
  }
  for (const [name, value] of Object.entries(attributes)) icon.setAttribute(name, value)
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', pathData)
  icon.append(path)
  button.append(icon)
}

/**
 * @typedef {{
 *   onApply?: (cssColor: string) => void,
 *   onRemove?: () => void,
 *   onChange?: (cssColor: string) => void,
 *   onFormatChange?: (formatted: string, format: import('./colorMath.js').ColorFormat) => void,
 *   showRemove?: boolean,
 *   ownerDocument?: Document,
 * }} ColorPickerOptions
 */

/** @typedef {{version: number, edited: boolean, data: string, value: string, ended: boolean, committed: boolean}} CompositionDraft */

/**
 * Reusable color picker UI component.
 * Renders SV area, hue bar, alpha bar, format toggle, hex input, eyedropper, apply/remove buttons.
 */
export class ColorPicker {
  /** @type {HTMLElement} */
  #el

  /** @type {ColorPickerOptions} */
  #options

  // HSVA state
  #hue = 0
  #sat = 0
  #val = 1
  #alpha = 1
  /** @type {import('./colorMath.js').ColorFormat} */
  #colorFormat = 'HEX'
  #destroyed = false
  #isOpen = false
  #isComposing = false
  /** @type {CompositionDraft | null} */
  #compositionDraft = null
  #syncedInput = ''
  /** @type {string | null | undefined} */
  #validityBeforeDraft
  #alphaGradientColor = ''
  /** @type {{target: HTMLElement, pointerId: number, stop: () => void} | null} */
  #drag = null
  #asyncVersion = 0
  #formatVersion = 0
  /** @type {AbortController | null} */
  #eyeDropperController = null
  /** @type {AbortController} */
  #listenerController

  // DOM refs
  /** @type {HTMLElement | null} */ #svArea = null
  /** @type {HTMLElement | null} */ #svCursor = null
  /** @type {HTMLElement | null} */ #hueBar = null
  /** @type {HTMLElement | null} */ #hueCursor = null
  /** @type {HTMLElement | null} */ #alphaBar = null
  /** @type {HTMLElement | null} */ #alphaCursor = null
  /** @type {HTMLInputElement | null} */ #colorInput = null
  /** @type {HTMLElement | null} */ #formatBtn = null
  /** @type {HTMLElement | null} */ #previewEl = null

  /** @param {ColorPickerOptions} [options] */
  constructor(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('ColorPicker options must be an object')
    }
    // Keep the existing receiver snapshot for own methods. Spread omits
    // class accessors and non-enumerable settings, so read those separately.
    const source = options
    options = { ...source }
    if (!Object.prototype.hasOwnProperty.call(options, 'ownerDocument')) options.ownerDocument = source.ownerDocument
    if (!Object.prototype.hasOwnProperty.call(options, 'showRemove')) options.showRemove = source.showRemove
    for (const callback of /** @type {const} */ (['onApply', 'onRemove', 'onChange', 'onFormatChange'])) {
      if (!Object.prototype.hasOwnProperty.call(options, callback)) {
        const method = source[callback]
        // Prototype methods may use private fields on the settings instance.
        if (method !== undefined) {
          if (typeof method !== 'function') throw new TypeError(`ColorPicker ${callback} must be a function`)
          Object.assign(options, { [callback]: method.bind(source) })
        }
      } else if (options[callback] !== undefined && typeof options[callback] !== 'function') {
        throw new TypeError(`ColorPicker ${callback} must be a function`)
      }
    }
    if (options.showRemove !== undefined && typeof options.showRemove !== 'boolean') {
      throw new TypeError('ColorPicker showRemove must be a boolean')
    }
    const ownerDocument = options.ownerDocument === undefined ? globalThis.document : options.ownerDocument
    if (!ownerDocument || ownerDocument.nodeType !== 9 || typeof ownerDocument.createElement !== 'function') {
      throw new TypeError('ColorPicker requires an ownerDocument')
    }
    this.#options = options
    const Controller = ownerDocument.defaultView?.AbortController ?? AbortController
    this.#listenerController = new Controller()
    this.#el = this.#build(ownerDocument)
  }

  /** @returns {HTMLElement} */
  get element() {
    return this.#el
  }

  /**
   * Open the picker with a given color.
   * @param {string} hex Any supported CSS color value.
   * @param {number} [alpha]
   */
  open(hex, alpha) {
    if (this.#destroyed) throw new Error('Cannot open a destroyed ColorPicker')
    const parsed = parseColorInput(hex)
    if (!parsed) throw new TypeError(`Invalid color: ${hex}`)
    const resolvedAlpha = alpha === undefined ? parsed.a : alpha
    if (!Number.isFinite(resolvedAlpha)) throw new RangeError('Color alpha must be a finite number')
    if (!this.#stopInteractions()) return
    this.#resetComposition()
    this.#hue = parsed.h
    this.#sat = parsed.s
    this.#val = parsed.v
    this.#alpha = Math.max(0, Math.min(1, resolvedAlpha))
    this.#isOpen = true
    this.#updateUI()
    this.#el.style.display = ''
  }

  close() {
    this.#isOpen = false
    this.#resetComposition()
    if (!this.#stopInteractions()) return
    this.#el.style.display = 'none'
  }

  destroy() {
    if (this.#destroyed) return
    this.#destroyed = true
    this.#isOpen = false
    this.#resetComposition()
    this.#stopInteractions()
    this.#listenerController.abort()
    this.#options = {}
    this.#el.remove()
  }

  #cancelEyeDropper() {
    const controller = this.#eyeDropperController
    // Abort dispatch is synchronous and may start another interaction.
    this.#eyeDropperController = null
    const version = ++this.#asyncVersion
    controller?.abort()
    return this.#asyncVersion === version
  }

  #stopInteractions() {
    if (!this.#cancelEyeDropper()) return false
    const version = this.#asyncVersion
    this.#drag?.stop()
    return this.#asyncVersion === version
  }

  /** @param {Document} document */
  #build(document) {
    const ce = (/** @type {string} */ tag, /** @type {string} */ className, /** @type {Record<string, string>} */ attrs = {}) =>
      createElement(document, tag, className, attrs)
    const root = ce('div', 'oe-color-dropdown')
    root.style.display = 'none'
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', 'Color picker')

    root.addEventListener('mousedown', (e) => {
      if (e.target === this.#colorInput) return
      e.preventDefault()
      e.stopPropagation()
    }, { signal: this.#listenerController.signal })
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.#canHandleKey(e)) return
      e.preventDefault()
      e.stopPropagation()
      this.close()
    }, { signal: this.#listenerController.signal })

    // SV area
    this.#svArea = ce('div', 'oe-color-sv', {
      role: 'slider', tabindex: '0', 'aria-label': 'Saturation and brightness',
      'aria-valuemin': '0', 'aria-valuemax': '100',
    })
    this.#svCursor = ce('div', 'oe-color-sv__cursor')
    this.#svArea.appendChild(this.#svCursor)
    this.#svArea.addEventListener('pointerdown', (e) => this.#startDrag(this.#handleSvDrag, e), { signal: this.#listenerController.signal })
    this.#svArea.addEventListener('keydown', (e) => this.#handleSvKeydown(e), { signal: this.#listenerController.signal })

    // Hue bar
    this.#hueBar = ce('div', 'oe-color-hue', {
      role: 'slider', tabindex: '0', 'aria-label': 'Hue',
      'aria-valuemin': '0', 'aria-valuemax': '360',
    })
    this.#hueCursor = ce('div', 'oe-color-hue__cursor')
    this.#hueBar.appendChild(this.#hueCursor)
    this.#hueBar.addEventListener('pointerdown', (e) => this.#startDrag(this.#handleHueDrag, e), { signal: this.#listenerController.signal })
    this.#hueBar.addEventListener('keydown', (e) => this.#handleHueKeydown(e), { signal: this.#listenerController.signal })

    // Alpha bar
    this.#alphaBar = ce('div', 'oe-color-alpha', {
      role: 'slider', tabindex: '0', 'aria-label': 'Opacity',
      'aria-valuemin': '0', 'aria-valuemax': '100',
    })
    this.#alphaCursor = ce('div', 'oe-color-alpha__cursor')
    this.#alphaBar.appendChild(this.#alphaCursor)
    this.#alphaBar.addEventListener('pointerdown', (e) => this.#startDrag(this.#handleAlphaDrag, e), { signal: this.#listenerController.signal })
    this.#alphaBar.addEventListener('keydown', (e) => this.#handleAlphaKeydown(e), { signal: this.#listenerController.signal })

    // Bottom controls
    const bottom = ce('div', 'oe-color-bottom')

    this.#previewEl = ce('div', 'oe-color-preview')

    this.#formatBtn = ce('button', 'oe-color-format', { type: 'button' })
    this.#formatBtn.setAttribute('aria-label', `${this.#colorFormat}, change color format`)
    this.#formatBtn.textContent = this.#colorFormat
    this.#formatBtn.addEventListener('click', (e) => {
      if (e.defaultPrevented) return
      e.preventDefault(); e.stopPropagation()
      const previous = this.#toCss()
      if (!this.#syncColorFromInput()) return
      const version = this.#asyncVersion
      // A nested format switch can supersede this notification without
      // cancelling the active EyeDropper or drag.
      const formatVersion = ++this.#formatVersion
      const idx = COLOR_FORMATS.indexOf(this.#colorFormat)
      this.#colorFormat = COLOR_FORMATS[(idx + 1) % COLOR_FORMATS.length] ?? 'HEX'
      this.#updateUI()
      const color = this.#toCss()
      if (color !== previous) this.#options.onChange?.(color)
      if (version === this.#asyncVersion && formatVersion === this.#formatVersion) this.#notifyFormatChange()
    }, { signal: this.#listenerController.signal })

    this.#colorInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
    this.#colorInput.type = 'text'
    this.#colorInput.className = 'oe-color-hex'
    // CSS color syntax stays LTR in an otherwise RTL host.
    this.#colorInput.dir = 'ltr'
    this.#colorInput.spellcheck = false
    this.#colorInput.setAttribute('aria-label', 'Color value')
    this.#colorInput.addEventListener('compositionstart', () => {
      if (!this.#isOpen || !this.#colorInput) return
      this.#isComposing = true
      this.#compositionDraft = { version: this.#asyncVersion, edited: false, data: '', value: this.#colorInput.value,
        ended: false, committed: false }
    }, { signal: this.#listenerController.signal })
    this.#colorInput.addEventListener('compositionend', (e) => this.#finishComposition(e), { signal: this.#listenerController.signal })
    this.#colorInput.addEventListener('blur', () => {
      // A blur may abandon composition without an end event. Do not discard
      // a genuinely completed draft still waiting for its final input.
      if (this.#isComposing) this.#resetComposition()
    }, { signal: this.#listenerController.signal })
    this.#colorInput.addEventListener('keydown', (e) => {
      if (!this.#canHandleKey(e)) return
      // Tab belongs to native focus navigation and the embedding host.
      if (e.key === 'Tab') return
      e.stopPropagation()
      if (e.key === 'Enter') {
        e.preventDefault()
        this.#applyFromInput()
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        this.close()
      }
    }, { signal: this.#listenerController.signal })
    this.#colorInput.addEventListener('input', (e) => this.#onInputChange(/** @type {InputEvent} */ (e)), { signal: this.#listenerController.signal })

    // Eyedropper
    const eyedropperBtn = ce('button', 'oe-color-btn oe-color-btn--eyedropper', { type: 'button' })
    eyedropperBtn.setAttribute('aria-label', 'Pick color from screen')
    appendIcon(eyedropperBtn, ICON_EYEDROPPER)
    // @ts-ignore — EyeDropper Web API
    if (typeof document.defaultView?.EyeDropper !== 'function') eyedropperBtn.style.display = 'none'
    eyedropperBtn.addEventListener('click', (e) => {
      if (e.defaultPrevented) return
      e.preventDefault(); e.stopPropagation()
      void this.#pickFromScreen()
    }, { signal: this.#listenerController.signal })

    // Apply
    const applyBtn = ce('button', 'oe-color-btn oe-color-btn--apply', { type: 'button' })
    applyBtn.setAttribute('aria-label', 'Apply color')
    appendIcon(applyBtn, ICON_CHECK)
    applyBtn.addEventListener('click', (e) => {
      if (e.defaultPrevented) return
      e.preventDefault(); e.stopPropagation()
      this.#applyFromInput()
    }, { signal: this.#listenerController.signal })

    const value = ce('div', 'oe-color-value')
    value.append(this.#previewEl, this.#formatBtn, this.#colorInput)
    const actions = ce('div', 'oe-color-actions')
    actions.append(eyedropperBtn, applyBtn)

    // Remove
    if (this.#options.showRemove !== false) {
      const removeBtn = ce('button', 'oe-color-btn oe-color-btn--remove', { type: 'button' })
      removeBtn.setAttribute('aria-label', 'Remove color')
      appendIcon(removeBtn, ICON_REMOVE, '14')
      removeBtn.addEventListener('click', (e) => {
        if (e.defaultPrevented) return
        e.preventDefault(); e.stopPropagation()
        if (!this.#isOpen || !this.#stopInteractions()) return
        this.#options.onRemove?.()
      }, { signal: this.#listenerController.signal })
      actions.append(removeBtn)
    }
    bottom.append(value, actions)

    root.append(this.#svArea, this.#hueBar, this.#alphaBar, bottom)
    return root
  }

  async #pickFromScreen() {
    const view = this.#el.ownerDocument.defaultView
    // @ts-ignore — EyeDropper Web API
    const EyeDropper = view?.EyeDropper
    if (!this.#isOpen || typeof EyeDropper !== 'function') return
    if (!this.#stopInteractions()) return
    const Controller = view?.AbortController ?? AbortController
    const controller = new Controller()
    this.#eyeDropperController = controller
    const asyncVersion = this.#asyncVersion
    let parsed
    try {
      const dropper = new EyeDropper()
      if (this.#asyncVersion !== asyncVersion) return
      const result = await dropper.open({ signal: controller.signal })
      if (this.#asyncVersion !== asyncVersion) return
      parsed = parseColorInput(result?.sRGBHex)
    } catch {
      return
    } finally {
      if (this.#eyeDropperController === controller) this.#eyeDropperController = null
    }
    if (!this.#isOpen || this.#destroyed || this.#asyncVersion !== asyncVersion) return
    if (!parsed) return
    this.#hue = parsed.h; this.#sat = parsed.s; this.#val = parsed.v; this.#alpha = 1
    this.#updateUI()
    this.#options.onChange?.(this.#toCss())
  }

  /** @param {boolean} [syncInput] Preserve the draft and caret while typing. */
  #updateUI(syncInput = true) {
    if (!this.#svArea || !this.#svCursor || !this.#hueCursor || !this.#alphaCursor || !this.#alphaBar || !this.#previewEl || !this.#colorInput || !this.#formatBtn) return

    this.#svArea.style.backgroundColor = `hsl(${this.#hue}, 100%, 50%)`
    this.#svCursor.style.left = `${this.#sat * 100}%`
    this.#svCursor.style.top = `${(1 - this.#val) * 100}%`
    this.#hueCursor.style.left = `${(this.#hue / 360) * 100}%`
    this.#alphaCursor.style.left = `${this.#alpha * 100}%`
    this.#updateSliderAria()

    const { r, g, b } = hsvToRgb(this.#hue, this.#sat, this.#val)
    const rgbStr = `${r}, ${g}, ${b}`
    if (rgbStr !== this.#alphaGradientColor) {
      this.#alphaGradientColor = rgbStr
      this.#alphaBar.style.background =
        `linear-gradient(to right, rgba(${rgbStr}, 0), rgb(${rgbStr})), var(--oe-checker)`
    }

    this.#svCursor.style.borderColor = (this.#val > 0.6 && this.#sat < 0.4) ? '#333' : '#fff'
    this.#previewEl.style.setProperty('--oe-preview-color', `rgba(${rgbStr}, ${this.#alpha})`)
    if (syncInput) {
      // A newer control selection replaces the input and retires its IME draft.
      this.#resetComposition()
      this.#colorInput.value = this.#formattedColor()
      this.#clearDraftError()
    }
    this.#syncedInput = this.#colorInput.value
    if (this.#formatBtn.textContent !== this.#colorFormat) {
      this.#formatBtn.textContent = this.#colorFormat
      this.#formatBtn.setAttribute('aria-label', `${this.#colorFormat}, change color format`)
    }
  }

  #toCss() {
    const { r, g, b } = hsvToRgb(this.#hue, this.#sat, this.#val)
    return this.#alpha < 1
      ? `rgba(${r}, ${g}, ${b}, ${roundAlpha(this.#alpha)})`
      : `rgb(${r}, ${g}, ${b})`
  }

  #formattedColor() {
    return formatColor(this.#hue, this.#sat, this.#val, this.#alpha, this.#colorFormat)
  }

  #notifyFormatChange() {
    const formatted = this.#formattedColor()
    this.#options.onFormatChange?.(formatted, this.#colorFormat)
  }

  #markDraftInvalid() {
    const input = this.#colorInput
    if (!input) return
    const current = input.getAttribute('aria-invalid')
    // Keep an existing host error and the original value across repeated edits.
    if (current === 'true') return
    this.#validityBeforeDraft = current
    input.setAttribute('aria-invalid', 'true')
  }

  #clearDraftError() {
    const previous = this.#validityBeforeDraft
    if (previous === undefined) return
    this.#validityBeforeDraft = undefined
    // A host may have replaced our indication with its own diagnostic.
    const input = this.#colorInput
    if (input?.getAttribute('aria-invalid') !== 'true') return
    if (previous === null) input.removeAttribute('aria-invalid')
    else input.setAttribute('aria-invalid', previous)
  }

  #reconcileVisibleDraftValidity() {
    // A superseded edit cannot own the model or the replacement interaction,
    // but its still-visible draft must have the correct validity indication.
    const input = this.#colorInput
    if (!this.#isOpen || !input) return
    // Returning to the last synchronized (possibly rounded) value is valid
    // without reparsing it, even after an invalid draft was marked.
    if (input.value !== this.#syncedInput && !parseColorInput(input.value)) this.#markDraftInvalid()
    else this.#clearDraftError()
  }

  #syncColorFromInput(apply = false) {
    if (!this.#isOpen || !this.#colorInput) return false
    // A format-only switch leaves a held pointer or screen pick in progress.
    // While composing, it formats the committed color rather than treating
    // the unfinished draft as a new selection.
    if (!apply && (this.#isComposing || this.#colorInput.value === this.#syncedInput)) return true
    if (!this.#stopInteractions()) {
      this.#reconcileVisibleDraftValidity()
      return false
    }
    // A form or a host script can replace the visible text without input.
    // Still keep full precision when the rounded display is untouched.
    const value = this.#colorInput.value
    if (value !== this.#syncedInput) {
      const parsed = parseColorInput(value)
      if (!parsed) {
        this.#markDraftInvalid()
        return false
      }
      this.#hue = parsed.h; this.#sat = parsed.s; this.#val = parsed.v; this.#alpha = parsed.a
    }
    return true
  }

  #applyFromInput() {
    if (this.#isComposing || !this.#syncColorFromInput(true)) return
    this.#updateUI()
    this.#options.onApply?.(this.#toCss())
  }

  #resetComposition() {
    this.#isComposing = false
    this.#compositionDraft = null
  }

  /** @param {CompositionEvent} event */
  #finishComposition(event) {
    const draft = this.#compositionDraft
    this.#isComposing = false
    if (!draft || draft.version !== this.#asyncVersion || !this.#isOpen) {
      this.#compositionDraft = null
      return
    }
    draft.ended = true
    const finalData = event.data ?? ''
    // Engines can deliver the final input before or after compositionend.
    // Coalesce the completed draft; when final data is different and the
    // field still contains the provisional text, wait for that final input.
    queueMicrotask(() => {
      if (this.#compositionDraft !== draft || draft.committed || draft.version !== this.#asyncVersion || !this.#isOpen) return
      if ((draft.edited && draft.data === finalData) || this.#colorInput?.value !== draft.value) this.#commitInputChange(draft)
    })
  }

  /** @param {InputEvent} event */
  #onInputChange(event) {
    if (!this.#isOpen || !this.#colorInput) return
    const draft = this.#compositionDraft
    if (this.#isComposing) {
      // Preserve current interaction retirement and visible validity, but
      // do not publish an in-progress IME candidate as a committed color.
      if (!draft || draft.version !== this.#asyncVersion || !this.#stopInteractions()) {
        this.#reconcileVisibleDraftValidity()
        return
      }
      if (this.#compositionDraft !== draft || !this.#isComposing) return
      draft.version = this.#asyncVersion
      draft.edited = true
      draft.data = event.data ?? ''
      draft.value = this.#colorInput.value
      this.#reconcileVisibleDraftValidity()
      return
    }
    if (draft?.ended && draft.version === this.#asyncVersion) {
      if (!draft.committed) {
        this.#commitInputChange(draft)
        return
      }
      this.#compositionDraft = null
      // A matching final input following compositionend is the same edit.
      if (this.#colorInput.value === draft.value && (event.isComposing || event.inputType === 'insertCompositionText' || event.inputType === 'insertText')) return
    } else if (draft) this.#compositionDraft = null
    // An old composition input can arrive after a newer open/close or edit.
    if (event.isComposing || event.inputType === 'insertCompositionText') {
      this.#reconcileVisibleDraftValidity()
      return
    }
    this.#commitInputChange()
  }

  /** @param {CompositionDraft | null} [draft] */
  #commitInputChange(draft = null) {
    if (!this.#isOpen || !this.#colorInput || !this.#stopInteractions()) {
      this.#reconcileVisibleDraftValidity()
      return
    }
    const value = this.#colorInput.value
    if (draft) {
      if (this.#compositionDraft !== draft) return
      draft.committed = true
      draft.value = value
      draft.version = this.#asyncVersion
      if (value === this.#syncedInput) {
        this.#reconcileVisibleDraftValidity()
        return
      }
    }
    const parsed = parseColorInput(value)
    if (!parsed) {
      this.#markDraftInvalid()
      return
    }
    this.#clearDraftError()
    this.#hue = parsed.h; this.#sat = parsed.s; this.#val = parsed.v; this.#alpha = parsed.a
    this.#updateUI(false)
    this.#options.onChange?.(this.#toCss())
  }

  #updateSliderAria() {
    this.#svArea?.setAttribute('aria-valuenow', String(Math.round(this.#sat * 100)))
    this.#svArea?.setAttribute('aria-valuetext', `Saturation ${Math.round(this.#sat * 100)}%, brightness ${Math.round(this.#val * 100)}%`)
    this.#hueBar?.setAttribute('aria-valuenow', String(Math.round(this.#hue)))
    this.#alphaBar?.setAttribute('aria-valuenow', String(Math.round(roundAlpha(this.#alpha) * 100)))
  }

  /** @type {(e: PointerEvent) => void} */
  #handleSvDrag = (e) => {
    if (!this.#svArea) return
    const rect = this.#svArea.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    this.#sat = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    this.#val = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height))
    this.#updateUI()
    this.#options.onChange?.(this.#toCss())
  }

  /** @type {(e: PointerEvent) => void} */
  #handleHueDrag = (e) => {
    if (!this.#hueBar) return
    const rect = this.#hueBar.getBoundingClientRect()
    if (rect.width <= 0) return
    this.#hue = Math.max(0, Math.min(360, (e.clientX - rect.left) / rect.width * 360))
    this.#updateUI()
    this.#options.onChange?.(this.#toCss())
  }

  /** @type {(e: PointerEvent) => void} */
  #handleAlphaDrag = (e) => {
    if (!this.#alphaBar) return
    const rect = this.#alphaBar.getBoundingClientRect()
    if (rect.width <= 0) return
    this.#alpha = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    this.#updateUI()
    this.#options.onChange?.(this.#toCss())
  }

  /** @param {KeyboardEvent} e */
  #canHandleKey(e) {
    // Shift changes the step. Other modifiers belong to the browser or host.
    // Respect the input's composition lifecycle as well as each event's
    // flags; IMEs can report the commit key after isComposing has cleared.
    const inputComposing = this.#isComposing && e.target === this.#colorInput
    return this.#isOpen && !inputComposing && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229
      && !e.altKey && !e.ctrlKey && !e.metaKey
  }

  /** @param {KeyboardEvent} e */
  #handleSvKeydown = (e) => {
    if (!this.#canHandleKey(e)) return
    const step = e.shiftKey ? 0.1 : 0.01
    let sat = this.#sat, val = this.#val
    switch (e.key) {
      case 'ArrowLeft': sat = Math.max(0, sat - step); break
      case 'ArrowRight': sat = Math.min(1, sat + step); break
      case 'ArrowDown': val = Math.max(0, val - step); break
      case 'ArrowUp': val = Math.min(1, val + step); break
      case 'Home': sat = 0; break
      case 'End': sat = 1; break
      default: return
    }
    this.#commitKeyboardChange(e, () => { this.#sat = sat; this.#val = val })
  }

  /** @param {KeyboardEvent} e */
  #handleHueKeydown = (e) => {
    if (!this.#canHandleKey(e)) return
    const step = e.shiftKey || e.key === 'PageUp' || e.key === 'PageDown' ? 10 : 1
    let hue = this.#hue
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
      case 'PageDown': hue = (hue - step + 360) % 360; break
      case 'ArrowRight':
      case 'ArrowUp':
      case 'PageUp': hue = (hue + step) % 360; break
      case 'Home': hue = 0; break
      case 'End': hue = 359; break
      default: return
    }
    this.#commitKeyboardChange(e, () => { this.#hue = hue })
  }

  /** @param {KeyboardEvent} e */
  #handleAlphaKeydown = (e) => {
    if (!this.#canHandleKey(e)) return
    // Use thousandths so half-percent inputs (e.g. 0.145) stay on the
    // rounding boundary after a step. Keep any finer input precision.
    const step = e.shiftKey || e.key === 'PageUp' || e.key === 'PageDown' ? 100 : 10
    const thousandths = this.#alpha * 1000
    let alpha
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
      case 'PageDown': alpha = Math.max(0, thousandths - step) / 1000; break
      case 'ArrowRight':
      case 'ArrowUp':
      case 'PageUp': alpha = Math.min(1000, thousandths + step) / 1000; break
      case 'Home': alpha = 0; break
      case 'End': alpha = 1; break
      default: return
    }
    this.#commitKeyboardChange(e, () => { this.#alpha = alpha })
  }

  /**
   * @param {KeyboardEvent} e
   * @param {() => void} commit
   */
  #commitKeyboardChange(e, commit) {
    e.preventDefault()
    e.stopPropagation()
    // Cancellation dispatch can synchronously hand ownership to another
    // interaction. Keep the old edit out of the color model until it wins.
    if (!this.#stopInteractions()) return
    commit()
    this.#updateUI()
    this.#options.onChange?.(this.#toCss())
  }

  /**
   * @param {(e: PointerEvent) => void} handler
   * @param {PointerEvent} e
   */
  #startDrag(handler, e) {
    if (!this.#isOpen || this.#destroyed || this.#drag) return
    if (e.defaultPrevented || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const target = /** @type {HTMLElement} */ (e.currentTarget)
    const ownerDocument = target.ownerDocument
    const view = ownerDocument.defaultView
    const pointerId = e.pointerId
    const trackPrimaryButton = (e.pointerType === 'mouse' || e.pointerType === 'pen') && (e.buttons & 1) !== 0
    let captured = false
    let active = true
    const update = (/** @type {PointerEvent} */ event) => {
      if (!this.#cancelEyeDropper() || !active) return
      try { handler(event) } catch (error) {
        stop()
        throw error
      }
    }
    const onMove = (/** @type {PointerEvent} */ ev) => {
      if (!active || ev.pointerId !== pointerId) return
      // A mouse button or pen tip can be released outside the document or
      // while another button stays held. Do not treat subsequent hover as drag.
      if (trackPrimaryButton && (ev.buttons & 1) === 0) return stop()
      // A host can consume an individual move without ending the gesture.
      if (ev.defaultPrevented) return
      ev.preventDefault()
      update(ev)
    }
    const onUp = (/** @type {PointerEvent} */ ev) => {
      // A capture transfer reports loss on the previous owner first.
      if (ev.type === 'lostpointercapture' && ev.target !== target && ev.target !== ownerDocument) return
      if (ev.pointerId === pointerId) stop()
    }
    const onVisibilityChange = () => {
      if (ownerDocument.hidden) stop()
    }
    const releaseCapture = () => {
      try {
        if (target.hasPointerCapture(pointerId)
          && (this.#drag?.target !== target || this.#drag.pointerId !== pointerId)) target.releasePointerCapture(pointerId)
      } catch { /* pointer capture may already have ended */ }
    }
    const stop = () => {
      if (!active) return
      active = false
      if (captured) target.removeEventListener('pointermove', onMove)
      else ownerDocument.removeEventListener('pointermove', onMove, true)
      target.removeEventListener('lostpointercapture', onUp)
      ownerDocument.removeEventListener('pointerup', onUp, true)
      ownerDocument.removeEventListener('pointercancel', onUp, true)
      ownerDocument.removeEventListener('lostpointercapture', onUp, true)
      ownerDocument.removeEventListener('visibilitychange', onVisibilityChange)
      view?.removeEventListener('blur', stop)
      if (this.#drag === drag) this.#drag = null
      releaseCapture()
    }
    const drag = { target, pointerId, stop }
    this.#drag = drag
    target.addEventListener('lostpointercapture', onUp)
    // Removing the slider during a drag can retarget pointer events to the document.
    ownerDocument.addEventListener('pointerup', onUp, true)
    ownerDocument.addEventListener('pointercancel', onUp, true)
    ownerDocument.addEventListener('lostpointercapture', onUp, true)
    ownerDocument.addEventListener('visibilitychange', onVisibilityChange)
    view?.addEventListener('blur', stop)
    target.focus({ preventScroll: true })
    if (!active) return
    // A browser may silently decline capture. Listen on exactly one target
    // so the drag still follows the pointer outside the slider without duplicates.
    try {
      target.setPointerCapture(pointerId)
      captured = target.hasPointerCapture(pointerId)
    } catch { /* fall back to the owner document */ }
    if (!active) {
      // Capture setup can finish after a host has retired this drag.
      releaseCapture()
      return
    }
    if (captured) target.addEventListener('pointermove', onMove)
    else ownerDocument.addEventListener('pointermove', onMove, true)
    update(e)
  }
}
