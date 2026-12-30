import { useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import './flowDialog.css'

// Use the same firmware labels, hit targets and visibility rules in the two
// layouts. SVG preserves the wide service tables and the curves in Trends.
// On a phone, reflow the equipment controls into a single scrollable column.
const compact = '(max-width: 640px), (max-width: 730px) and (orientation: portrait)'
function subscribe(callback) {
  const query = window.matchMedia(compact)
  query.addEventListener('change', callback)
  return () => query.removeEventListener('change', callback)
}
const isCompact = () => window.matchMedia(compact).matches

// Compare against the 16-bit source palette, independent of the converter's
// choice to round or truncate each component when expanding a color.
function rgb565(css) {
  const v = parseInt(css?.slice(1), 16)
  return (v >>> 8 & 0xf800) | (v >>> 5 & 0x7e0) | (v >>> 3 & 31)
}
const colors = new Map(Object.entries({
  '#eff6fd': '#f0f7ff', '#b0c8dc': '#a6bdd3', '#7cd5ff': '#53e0f3',
  '#ffca76': '#ffba68', '#63eabd': '#69e6b5', '#ff97c9': '#ee99d0',
  '#ff947c': '#ff938a', '#0a1b2b': '#091522', '#203a56': '#182e43',
  '#11253a': '#102234', '#446887': '#30485e', '#7691a9': '#839db2',
  '#0e3e39': '#0d2c30', '#304b62': '#23394c', '#194c6e': '#123d50',
}).map(([k, v]) => [rgb565(k), v]))
const tint = value => colors.get(rgb565(value)) || value
const accent = value => ['#53e0f3', '#ffba68', '#69e6b5', '#ee99d0', '#ff938a'].includes(value)
const contains = (r, x, y) => x >= r.x && x < r.x+r.w && y >= r.y && y < r.y+r.h
const sameBox = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
const tapAt = (tap, { x, y, w, h }) => tap(x + Math.floor(w / 2), y + Math.floor(h / 2))
const symbolName = { '×': 'Close', '+': 'Increase', '-': 'Decrease', 'C': 'Clear' }

function prepare({ page, shapes, targets }) {
  const service = page >= 11
  // The optional hardware stop bar lies below the site's working area.
  const visible = s => service ? !(s.y < 73 && s.h === 1) : s.y >= 75 && s.y < 725
  const labels = shapes.filter(s => s.kind === 'text' && visible(s))
  const heading = service ? 'Service' : labels.find(s => s.x === 137 && s.y === 132)?.text
  const controls = targets.filter(visible).map(t => {
    const texts = labels.filter(s => contains(t, s.x, s.y))
    const text = texts.map(s => s.text).join(' ')
    const label = symbolName[text] || text || t.cmd
    return { ...t, label, texts }
  })
  const brightness = Number.parseInt(labels.find(s => s.x === 1005 && s.y === 225)?.text, 10)
  const layers = shapes.filter(visible).map(s => {
    if (s.kind === 'text') return { ...s, color: tint(s.color) }
    const control = controls.find(t => sameBox(t, s))
    const fill = tint(s.fill), stroke = tint(s.stroke)
    const primary = control && accent(fill) &&
      (['Accept', 'Enter', 'HandStart'].includes(control.cmd) || (control.cmd === 'Close' && s.y > 550))
    const tone = fill === '#123d50' ? '#53e0f3' : accent(fill) && s.h > 40 && s.w >= 60 ? fill : null
    return { ...s, control, fill, stroke, primary, tone }
  })
  return { page, service, heading, controls, layers, brightness }
}

const icons = [
  '', 'M5 3h14v13l-4 5H9l-4-5z M5 8h14M12 8v7m-3-2 6 2', // Mixer
  'M9 5h10v16H5V5h4M9 3h6v4H9zM9 12h6M9 16h4',
  'M5 7q7-8 14 0v10q-7 8-14 0zM5 7q7 5 14 0M5 16q7 5 14 0',
  'M12 4a8 8 0 1 1-8 8V4h8M12 9a3 3 0 1 1-3 3 3 3 0 0 1 3-3M4 20h16',
  'M3 20V5h4v8l7-4v4l7-4v11zM7 16v1m5-1v1m5-1v1',
  'M6 19V6l6-3 6 3v13M6 6h12M6 15l6 5 6-5M12 20v2',
  'M3 7l18 12V7L3 19zM12 13V4m-4 0h8',
  'M12 3a9 9 0 1 0 .1 0M9 9a3 3 0 1 1 4 3l-1 1v1m0 3h.01',
  'M4 4h16v16H4zM8 8h8M8 12h.1M12 12h.1M16 12h.1M8 16h.1M12 16h.1M16 16h.1',
  'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4h4v4H8zm6 6h4v4h-4zM6 16h4v4H6z',
]
function HeaderMark({ page }) {
  const service = page >= 11
  return <g transform={service ? 'translate(28 15)' : 'translate(136 108)'}>
    <rect width="48" height="48" rx="13" fill="#123846" stroke="#265362" />
    <path transform="translate(9 9) scale(1.25)" fill="none" stroke="#65e6f3" strokeWidth="1.65"
      strokeLinecap="round" strokeLinejoin="round" d={service ? 'M4 19V9m5 10V5m6 14V9m5 10V3' : icons[page]} />
    {service && <text x="64" y="32" fill="#e6f3ff" fontSize="23" fontWeight="640">Material Flow</text>}
  </g>
}

function Field({ shape, id }) {
  const { x, y, w, h, r, fill, stroke, tone, primary, control } = shape
  if (w <= 0 || h <= 0) return null
  if (w === 1080 && h === 650 || w === 1280 && h === 800) return null
  if (control?.label === 'Close' && y === 99) return null
  let bg = fill, edge = stroke
  if (primary) {
    bg = fill === '#69e6b5' ? '#65e5bb' : 'url(#' + id + ')'
    edge = null
  } else if (tone) {
    bg = tone + (control?.cmd === 'Keypad' ? '10' : '1c')
    edge = tone + '88'
  } else if (control && fill === '#182e43') {
    edge = '#345168'
  }
  return <rect x={x} y={y} width={w} height={h} rx={Math.min(r || 0, h/2)}
    fill={bg} stroke={edge && edge !== bg ? edge : undefined} strokeWidth={1.3} />
}

function Label({ item, field, heading }) {
  const { x, y, size, text, align, maxWidth } = item
  let color = item.color
  if (field?.tone && color === '#091522') color = field.primary ? '#051922' : field.tone
  if (text === '×' || ((text === '+' || text === '-') && field?.h >= 50)) {
    return <path transform={'translate(' + x + ' ' + y + ')'} fill="none"
      stroke={color} strokeWidth="2.8" strokeLinecap="round"
      d={text === '×' ? 'M-9 -9L9 9M-9 9L9 -9' : text === '+' ? 'M-10 0H10M0 -10V10' : 'M-10 0H10'} />
  }
  const strong = heading || size >= 28
  const weight = strong ? 660 : field?.control || field?.tone ? 600 : 500
  const left = heading ? 201 : x
  return <text x={left} y={y} textAnchor={align} dy=".35em" data-fit={heading ? maxWidth - 64 : maxWidth}
    fontSize={size} fontWeight={weight} fill={color} letterSpacing={strong ? '-.025em' : undefined}>
    {text}
  </text>
}

function SvgControl({ control, onTap, onDrag, brightness }) {
  const { x,y,w,h,cmd,arg,label } = control
  const slider = cmd === 'LightSlider'
  const current = useRef(null)
  function slide(e, phase) {
    const point = new DOMPoint(e.clientX,e.clientY).matrixTransform(e.currentTarget.getScreenCTM().inverse())
    onDrag(phase, Math.round(point.x), y + Math.floor(h/2))
  }
  function down(e) {
    if (!slider || !e.isPrimary || e.button !== 0) return
    e.preventDefault()
    current.current = e.pointerId
    e.currentTarget.setPointerCapture(e.pointerId)
    slide(e, 'start')
  }
  function finish(e) {
    if (current.current !== e.pointerId) return
    current.current = null
    slide(e, e.type === 'pointerup' ? 'end' : 'cancel')
  }
  function keyDown(e) {
    if (slider && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      const delta = e.key === 'ArrowLeft' ? -5 : 5
      const level = e.key === 'Home' ? 10 : e.key === 'End' ? 100 : Math.min(100, Math.max(10, brightness + delta))
      const px = Math.round(548 + (level - 10) * 378/90)
      onDrag('start', px, 225)
      onDrag('end', px, 225)
    } else if (!slider && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) tapAt(onTap, control)
    }
  }
  return <rect className="flow-dialog-hit" x={x} y={y} width={w} height={h} rx={11}
    role={slider ? 'slider' : 'button'} tabIndex={0} aria-label={slider ? 'Backlight brightness' : label}
    data-cmd={cmd} data-arg={arg}
    aria-valuenow={slider ? brightness : undefined} aria-valuemin={slider ? 10 : undefined}
    aria-valuemax={slider ? 100 : undefined} aria-orientation={slider ? 'horizontal' : undefined}
    onPointerDown={down} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onPointerMove={e => { if (current.current === e.pointerId) slide(e, 'move') }}
    onClick={() => { if (!slider) tapAt(onTap, control) }} onKeyDown={keyDown} />
}

function VectorForm({ model, onTap, onDrag, table = false }) {
  const { service, layers, controls, page, brightness } = model
  const uid = useId()
  const root = useRef(null)
  useLayoutEffect(() => {
    // Width limits are supplied for each language-independent label slot.
    // Measure rendered glyphs so Windows, iOS and fallback fonts all fit.
    const rows = Array.from(root.current.querySelectorAll('text[data-fit]'))
    for (const el of rows) el.removeAttribute('textLength')
    const fits = rows.map(el => [el, Number(el.dataset.fit), el.getComputedTextLength()])
    for (const [el, max, width] of fits) {
      if (max > 0 && width > max) {
        el.setAttribute('textLength', String(max))
        el.setAttribute('lengthAdjust', 'spacingAndGlyphs')
      } else if (el.hasAttribute('textLength')) {
        el.removeAttribute('textLength')
        el.removeAttribute('lengthAdjust')
      }
    }
  }, [layers])
  const fields = layers.filter(s => s.kind === 'rect' && (s.control || s.tone))
  return <svg ref={root} className="flow-dialog-vector" viewBox={table ? '0 160 1280 640' : service ? '0 0 1280 800' : '100 75 1080 650'}>
    <defs>
      <linearGradient id={uid} x2=".9" y2="1">
        <stop stopColor="#74ecfa"/><stop offset="1" stopColor="#3ed5eb"/>
      </linearGradient>
    </defs>
    <g pointerEvents="none">
      {!table && <HeaderMark page={page} />}
      {layers.map((s, i) => {
        if (table && s.y < 160) return null
        if (s.kind === 'rect') return <Field key={i} shape={s} id={uid} />
        const field = fields.find(t => contains(t, s.x, s.y))
        return <Label key={i} item={s} field={field} heading={!service && s.x === 137 && s.y === 132} />
      })}
    </g>
    {controls.filter(c => !table || c.y >= 160).map(c => <SvgControl key={c.x + '/' + c.y} control={c}
      onTap={onTap} onDrag={onDrag} brightness={brightness} />)}
  </svg>
}

function PhoneField({ field, onTap }) {
  const { control, tone, primary, texts } = field
  const label = texts.map(s => s.text).join(' ')
  const small = label === '-' || label === '+'
  const style = tone && !primary ? {
    color: tone, backgroundColor: tone + '12', borderColor: tone + '77',
  } : undefined
  return <button type="button" key={label} className="flow-phone-field" disabled={!control}
    data-cmd={control?.cmd} data-arg={control?.arg} data-primary={primary} data-small={small}
    aria-label={control?.label || label} style={style} onClick={() => tapAt(onTap, control)}>
    {texts.map((s,i) => <span key={i}>{s.text === '-' ? '−' : s.text}</span>)}
  </button>
}

// A field may be inactive on one refresh (for example a step at its limit).
// Keep its label in the same place and let the firmware decide if it is enabled.
function phoneRows({ layers, page }) {
  const labels = layers.filter(s => s.kind === 'text' && !(s.x === 1117 && s.y === 131) && !(s.x === 137 && s.y === 132))
  const fields = layers.filter(s => {
    if (s.kind !== 'rect' || s.y === 99) return false
    if (s.control || s.tone) return true
    return s.r && s.h >= 50 && s.h <= 100 && s.w >= 60 && s.fill === '#102234'
  }).map(s => ({ ...s, texts: labels.filter(t => contains(s, t.x, t.y)) }))
  const free = labels.filter(t => !fields.some(s => s.texts.includes(t)))
  const rows = new Map()
  function place(s, section = 0) {
    const x = s.x
    let y = s.h ? Math.round(s.y + s.h/2) : s.y
    // In a narrow layout move each of the paired labels next to its controls.
    if (page === 1 && y === 369) y = 420
    if (page === 3 && y === 389) y = 438
    if (page === 3 && y === 490) y = 539
    if ((page === 1 || page === 4) && y > 190 && y < 580 && x > 600) section = 1
    if (page === 10 && y === 225) section = x < 440 ? 0 : 1
    if (page === 10 && y > 225) section = 2
    if (y > 580) section = 3
    if (page === 9 && x < 600 && y > 400) section = 4
    if (page === 9 && x > 600) section = 2
    const order = section * 1000 + Math.round(y/8)*8
    const existing = [...rows.keys()].find(key => Math.abs(key - order) <= 8)
    const key = existing ?? order
    if (!rows.has(key)) rows.set(key, [])
    rows.get(key).push(s)
  }
  for (const field of fields) if (field.texts.length) place(field)
  for (const label of free) place(label)
  return [...rows.entries()].sort(([a],[b]) => a-b).map(([order,items]) => {
    items.sort((a,b) => a.x - b.x || a.y - b.y)
    const y = order % 1000
    if (items.length >= 4 && ((page === 1 && y === 424) || (page === 3 && y > 380 && y < 565) || (page === 10 && y === 336))) {
      const split = page === 1 ? 890 : 640
      const columns = [items.filter(s => s.x < split), items.filter(s => s.x >= split)]
      if (columns.every(col => col.length)) {
        if (page !== 10) for (const col of columns) col.sort((a,b) => a.y - b.y)
        return columns
      }
    }
    if (items.length === 4 && y < 180)
      return [items.slice(0,2),items.slice(2)]
    if (items.length === 2 && (items[0].control?.cmd === 'Address' || page === 9 && order > 4000))
      return [[items[0]],[items[1]]]
    return [items]
  }).flat()
}

function PhoneForm({ model, onTap, onDrag }) {
  const { heading, controls, brightness } = model
  const close = controls.find(t => t.y === 99 && t.cmd === 'Close')
  const slider = controls.find(t => t.cmd === 'LightSlider')
  const rows = phoneRows(model)
  function adjust(value) {
    const x = Math.round(548 + (value - 10) * 378/90)
    onDrag('start', x, 225)
    onDrag('end', x, 225)
  }
  return <div className="flow-phone-form">
    <header><h2>{heading}</h2>
      {close && <button data-cmd="Close" data-arg={0} aria-label="Close" type="button"
        onClick={() => tapAt(onTap, close)}>×</button>}
    </header>
    {rows.map((items,i) => <div key={i} className="flow-phone-row">
      {items.map((item,j) => {
        if (item.kind === 'rect') return <PhoneField key={j} field={item} onTap={onTap} />
        if (slider && item.x === 1005 && item.y === 225) return <input type="range" key={j}
          min="10" max="100" aria-label="Backlight brightness" data-cmd="LightSlider"
          value={brightness} onChange={e => adjust(Number(e.target.value))} />
        const styles = { color: item.color === '#091522' ? '#65e6b5' : item.color, textAlign: item.align === 'middle' ? 'center' : item.align }
        return <span key={j} style={styles} data-large={item.size >= 35} data-small={item.size < 20}>
          {item.text}{slider && item.x === 201 && item.y === 225 && <output>{brightness}%</output>}
        </span>
      })}
    </div>)}
  </div>
}

function PhoneService({ model, onTap, onDrag }) {
  const { page, controls } = model
  const head = controls.filter(t => t.y < 160)
  return <div className="flow-phone-service">
    <header><strong>Service</strong>
      {head.filter(t => t.y < 80).map(t =>
        <button type="button" key={t.cmd} data-cmd={t.cmd} data-arg={t.arg}
          onClick={() => tapAt(onTap,t)}>{t.label}</button>)}
    </header>
    <div className="flow-phone-tabs">
      {head.filter(t => t.cmd === 'ServiceTab').map(t =>
        <button type="button" key={t.arg} data-cmd={t.cmd} data-arg={t.arg}
          aria-current={page === t.arg + 11 ? 'page' : undefined}
          onClick={() => tapAt(onTap,t)}>{t.label}</button>)}
    </div>
    <div className="flow-phone-table" key={page}>
      <VectorForm model={model} onTap={onTap} onDrag={onDrag} table />
    </div>
  </div>
}

export default function FlowDialog({ dialog, onTap, onDrag }) {
  const model = prepare(dialog)
  const { page, heading, service } = model
  const phone = useSyncExternalStore(subscribe, isCompact, () => false)
  const root = useRef(null)
  useLayoutEffect(() => {
    const previous = document.activeElement
    return () => previous?.focus?.({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    root.current.scrollTo(0,0)
    root.current.focus({ preventScroll: true })
  }, [page, phone])
  function onKeyDown(e) {
    if (e.key !== 'Tab') return
    const items = e.currentTarget.querySelectorAll('[data-cmd]')
    if (!items.length) return e.preventDefault()
    const first = items[0], last = items[items.length-1]
    if ((e.shiftKey && (e.target === first || e.target === root.current)) || (!e.shiftKey && e.target === last)) {
      e.preventDefault()
      const next = e.shiftKey ? last : first
      next.focus()
    }
  }
  const Form = !phone ? VectorForm : service ? PhoneService : PhoneForm
  return <div className="flow-dialog" role="dialog" aria-label={heading || 'Equipment'}
    tabIndex={-1} data-page={page} data-service={service} aria-modal="true"
    ref={root} onKeyDown={onKeyDown}>
    <Form model={model} onTap={onTap} onDrag={onDrag} />
  </div>
}
