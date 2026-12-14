// Check numbers are shared across every plant and print path. Do not derive one
// from an employee's last payment: an original must receive its explicit number
// from the server-authorized print operation.
export function canonicalCheckNumber(value) {
  if (typeof value === 'string' && !/^\d+$/.test(value)) return null
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0 || number > 2147483647) return null
  return String(number)
}

export function checkStockPresentation({ checkNumber, printMode = 'copy', originalAuthorized = false } = {}) {
  const number = canonicalCheckNumber(checkNumber)
  const mode = !number || !['original', 'copy'].includes(printMode)
    || printMode === 'original' && !originalAuthorized ? 'draft' : printMode
  const original = mode === 'original'
  return {
    mode,
    original,
    number,
    visibleNumber: number ?? '—',
    micrNumber: original ? number.padStart(6, '0') : null,
    label: original ? null : mode === 'copy' ? 'COPY — NOT NEGOTIABLE' : 'DRAFT — NOT VALID',
  }
}

// E-13B character positions count from the document's right edge. The supplied
// font uses 1536/2048 em advances and a 209/2048 em right side bearing; 12pt
// therefore gives the required 0.125in (3.175mm) pitch. Align the printed glyph
// right edge, not the font's extra right bearing, with the numbered position.
export const MICR_PITCH_MM = 25.4 / 8
export const MICR_FONT_SIZE_PT = 12
export const MICR_FAMILY = 'Farmplast E13B Print'
export const MICR_TEXT_STYLE = {
  fontFamily: `'${MICR_FAMILY}'`,
  fontSize: `${MICR_FONT_SIZE_PT}pt`,
  fontStyle: 'normal',
  fontWeight: 400,
  fontSynthesis: 'none',
  fontKerning: 'none',
  fontVariantLigatures: 'none',
  letterSpacing: '0px',
  lineHeight: 1,
  whiteSpace: 'nowrap',
  direction: 'ltr',
}
// Center the line box in the 3/16"–7/16" print band, relative to the tear edge.
export const MICR_BOTTOM_MM = 25.4 * (5 / 16 - MICR_FONT_SIZE_PT / 72 / 2)
const MICR_RIGHT_BEARING_MM = 209 / 2048 * MICR_FONT_SIZE_PT * 25.4 / 72
export function micrPositionRightMm(position) {
  return 25.4 * 5 / 16 + (position - 1) * MICR_PITCH_MM - MICR_RIGHT_BEARING_MM
}

export function checkMicrFieldLayout(micrNumber) {
  return {
    serial: { first: 45 + micrNumber.length + 1, last: 45, rightMm: micrPositionRightMm(45) },
    transit: { first: 43, last: 33, rightMm: micrPositionRightMm(33) },
    // Keep the existing blank separator at position32 and the existing account
    // encoding (ten digits followed by On-Us) at positions31 through21. Account
    // field contents are bank-specific; no new bank-account format is invented.
    account: { first: 31, last: 21, rightMm: micrPositionRightMm(21) },
  }
}
