import micrFontUrl from '../assets/fonts/MICRE13B.ttf'
import { MICR_FAMILY, MICR_FONT_SIZE_PT, MICR_PITCH_MM, MICR_TEXT_STYLE } from './checkStock.js'

// Recheck the glyphs, pitch and right bearing before accepting a different TTF.
export const MICR_INTEGRITY = 'sha256-AMJWln0jdP4Yd3a6T477KMOkbLyyX8GGm4g43ZydtNM='

function verifyPrintMetrics(doc, face) {
  // Validate actual layout in the destination window, using no payment data.
  const sample = doc.createElement('span')
  sample.className = 'payroll-micr'
  sample.textContent = '0123456789AC'
  Object.assign(sample.style, MICR_TEXT_STYLE, {
    position: 'absolute', left: '0', top: '0', visibility: 'hidden', width: 'max-content',
  })
  doc.body.appendChild(sample)
  try {
    const range = doc.createRange()
    const pitch = MICR_PITCH_MM * 96 / 25.4
    const origin = sample.getBoundingClientRect().left
    const style = doc.defaultView.getComputedStyle(sample)
    if (face.status !== 'loaded' || !doc.fonts.has(face) ||
        style.fontFamily.replace(/["']/g, '') !== MICR_FAMILY ||
        Math.abs(parseFloat(style.fontSize) - MICR_FONT_SIZE_PT * 96 / 72) > 0.05 ||
        style.fontWeight !== '400' || style.fontStyle !== 'normal') {
      throw Error('The check font is unavailable or has been overridden. Reload the application and try again.')
    }
    for (let i = 0; i < sample.textContent.length; i++) {
      range.setStart(sample.firstChild, i)
      range.setEnd(sample.firstChild, i + 1)
      const box = range.getBoundingClientRect()
      if (Math.abs(box.width - pitch) > 0.2 || Math.abs(box.right - origin - (i + 1) * pitch) > 0.2) {
        throw Error('Check font spacing is incorrect. Reset browser zoom to 100% and try again.')
      }
    }
  } finally {
    sample.remove()
  }
}

// Run before staging any original or requesting a one-time print permit.
// A copy contains no MICR data and does not need this font.
export async function prepareMicrFont(target) {
  const controller = new AbortController()
  let timer, closedPoll
  try {
    const loading = (async () => {
      try {
        const response = await fetch(micrFontUrl, { signal: controller.signal, integrity: MICR_INTEGRITY })
        if (!response.ok) throw Error('Font request failed')
        const bytes = await response.arrayBuffer()
        return await new target.FontFace(MICR_FAMILY, bytes, { weight: '400' }).load()
      } catch {
        throw Error('Unable to verify the check font. Reload the application and try again.')
      }
    })()
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('The check font took too long to load. Try again.')), 20000)
    })
    const closed = new Promise((_, reject) => {
      closedPoll = setInterval(() => {
        if (target.closed) reject(Error('The print window was closed before printing.'))
      }, 100)
    })
    const face = await Promise.race([loading, timeout, closed])
    if (target.closed) throw Error('The print window was closed before printing.')
    const doc = target.document
    doc.fonts.add(face)
    try {
      verifyPrintMetrics(doc, face)
    } catch (error) {
      doc.fonts.delete(face)
      throw error
    }
  } finally {
    clearTimeout(timer)
    clearInterval(closedPoll)
    controller.abort()
  }
}
