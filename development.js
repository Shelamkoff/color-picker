// Keep the CSS asset address when a dev server prebundles the JS entry.
import stylesheet from './colorPicker.css?url'

export * from './exports.js'
export const colorPickerStylesUrl = new URL(stylesheet, import.meta.url).href
