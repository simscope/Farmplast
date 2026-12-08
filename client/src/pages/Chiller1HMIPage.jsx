import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  AlertTriangle,
  Fan,
  Thermometer,
  Gauge,
  Activity,
  Settings,
  Power,
  RotateCcw,
  Save,
  Zap,
  Lock,
  Snowflake,
  Wind,
  Cpu,
} from 'lucide-react'
import {chillerBackend as supabase} from '../lib/chillerBackend'
import { monitoring } from '../lib/monitoring'
import Ch1Programming from '../components/Ch1Programming'
import {loadFirmwareStatus} from '../utils/ch1Firmware'
import { commandOutcome } from '../utils/ch1CommandState.mjs'
import useMonitoringPolling from '../hooks/useMonitoringPolling'
import { POINT_DETAIL_COLUMNS } from '../utils/monitoringColumns'
import '../components/monitoring/monitoringResponsive.css'
import {
  POLL_INTERVAL_MS,
  normalizeRow,
  groupAssets,
  getAssetStatus,
  pageButtonStyle,
  statCardStyle,
} from '../utils/monitoringHelpers'

function useViewport() {
  const getWidth = () => (typeof window !== 'undefined' ? window.innerWidth : 1440)
  const [width, setWidth] = useState(getWidth)

  useEffect(() => {
    function onResize() {
      setWidth(getWidth())
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return {
    width,
    isMobile: width < 768,
    isTablet: width >= 768 && width < 1200,
    isDesktop: width >= 1200,
  }
}

function toText(v) {
  return String(v || '').toUpperCase().trim()
}

function parseNumericValue(point) {
  const candidates = [
    point?.value_number,
    point?.value,
    point?.current_value,
    point?.reading,
    point?.raw_value,
    point?.display_value,
    point?.value_text,
  ]

  for (const candidate of candidates) {
    if (typeof candidate === 'number' && !Number.isNaN(candidate)) return candidate

    if (typeof candidate === 'string') {
      const cleaned = candidate.replace(/[^\d.-]/g, '')
      const parsed = Number(cleaned)
      if (!Number.isNaN(parsed)) return parsed
    }
  }

  return null
}

function buildSearchText(point) {
  return [
    point?.point_code,
    point?.point_name,
    point?.name,
    point?.label,
    point?.description,
    point?.display_name,
  ]
    .map((x) => toText(x))
    .join(' | ')
}

function findPointByAliases(points, aliases) {
  const normalizedAliases = aliases.map((a) => toText(a))

  return points.find((point) => {
    const text = buildSearchText(point)
    return normalizedAliases.some((alias) => text.includes(alias))
  })
}

function getTemperature(points, aliases, fallback = null) {
  const point = findPointByAliases(points, aliases)
  const parsed = parseNumericValue(point)
  return parsed ?? fallback
}

function getBoolean(points, aliases) {
  const point = findPointByAliases(points, aliases)
  const raw = point?.value_boolean

  if (typeof raw === 'boolean') return raw

  const parsed = parseNumericValue(point)
  if (parsed === 1) return true
  if (parsed === 0) return false

  const text = toText(
    point?.value_text ?? point?.value ?? point?.display_value ?? point?.raw_value
  )

  if (['ON', 'RUN', 'TRUE', 'ACTIVE', 'ENABLE', 'ENABLED', 'OPEN', 'AUTO'].includes(text)) {
    return true
  }

  if (['OFF', 'STOP', 'FALSE', 'INACTIVE', 'DISABLE', 'DISABLED', 'CLOSED', 'MANUAL'].includes(text)) {
    return false
  }

  return false
}

function fmtTemp(value, digits = 1) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—'
  return `${Number(value).toFixed(digits)}°F`
}

function fmtHz(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—'
  return `${Number(value).toFixed(0)} Hz`
}

function Badge({ children, tone = 'slate' }) {
  const tones = {
    slate: {
      border: '1px solid rgba(148,163,184,0.20)',
      bg: 'rgba(255,255,255,0.05)',
      color: '#e2e8f0',
    },
    green: {
      border: '1px solid rgba(74,222,128,0.28)',
      bg: 'rgba(20,83,45,0.24)',
      color: '#86efac',
    },
    red: {
      border: '1px solid rgba(248,113,113,0.30)',
      bg: 'rgba(127,29,29,0.24)',
      color: '#fca5a5',
    },
    cyan: {
      border: '1px solid rgba(34,211,238,0.28)',
      bg: 'rgba(8,47,73,0.24)',
      color: '#67e8f9',
    },
    yellow: {
      border: '1px solid rgba(250,204,21,0.28)',
      bg: 'rgba(113,63,18,0.24)',
      color: '#fde68a',
    },
  }

  const t = tones[tone] || tones.slate

  return (
    <div
      style={{
        borderRadius: 999,
        padding: '8px 14px',
        fontSize: 12,
        fontWeight: 900,
        letterSpacing: 0.7,
        textTransform: 'uppercase',
        border: t.border,
        background: t.bg,
        color: t.color,
      }}
    >
      {children}
    </div>
  )
}

function Panel({ title, icon, children, danger = false, accent = 'cyan' }) {
  const borderColor =
    danger
      ? 'rgba(248,113,113,0.28)'
      : accent === 'yellow'
        ? 'rgba(250,204,21,0.24)'
        : accent === 'green'
          ? 'rgba(74,222,128,0.24)'
          : 'rgba(56,189,248,0.20)'

  return (
    <div
      style={{
        borderRadius: 28,
        border: `1px solid ${borderColor}`,
        background:
          danger
            ? 'linear-gradient(180deg, rgba(48,12,20,0.95) 0%, rgba(18,8,14,0.98) 100%)'
            : 'linear-gradient(180deg, rgba(15,23,42,0.96) 0%, rgba(2,6,23,0.98) 100%)',
        boxShadow: '0 0 0 1px rgba(96,165,250,0.05) inset, 0 20px 50px rgba(0,0,0,0.24)',
        overflow: 'hidden',
      }}
    >
      <div className="mon-panel-body" style={{ padding: 20 }}>
        <div className="mon-panel-heading"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            marginBottom: 16,
          }}
        >
          {icon}
          <div style={{ fontSize: 18, fontWeight: 900 }}>{title}</div>
        </div>
        {children}
      </div>
    </div>
  )
}

function SectionTitle({ icon, title, subtitle, tone = 'cyan' }) {
  const color =
    tone === 'yellow'
      ? '#fde68a'
      : tone === 'green'
        ? '#86efac'
        : tone === 'red'
          ? '#fca5a5'
          : '#67e8f9'

  return (
    <div
      style={{
        borderRadius: 26,
        border: '1px solid rgba(148,163,184,0.16)',
        background: 'linear-gradient(180deg, rgba(15,23,42,0.70) 0%, rgba(2,6,23,0.84) 100%)',
        padding: '18px 20px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div
          style={{
            width: 42,
            height: 42,
            borderRadius: 14,
            display: 'grid',
            placeItems: 'center',
            background: 'rgba(255,255,255,0.05)',
            color,
          }}
        >
          {icon}
        </div>
        <div>
          <div style={{ fontSize: 24, fontWeight: 900 }}>{title}</div>
          <div style={{ marginTop: 4, color: '#94a3b8', fontSize: 14 }}>{subtitle}</div>
        </div>
      </div>
    </div>
  )
}

function SmallMetric({ title, value, subtitle = '', accent = 'cyan' }) {
  const tones = {
    cyan: {
      border: 'rgba(34,211,238,0.24)',
      bg: 'rgba(8,47,73,0.20)',
      title: '#67e8f9',
      value: '#e0f2fe',
    },
    red: {
      border: 'rgba(248,113,113,0.24)',
      bg: 'rgba(127,29,29,0.20)',
      title: '#fca5a5',
      value: '#fee2e2',
    },
    green: {
      border: 'rgba(74,222,128,0.24)',
      bg: 'rgba(20,83,45,0.20)',
      title: '#86efac',
      value: '#dcfce7',
    },
    yellow: {
      border: 'rgba(250,204,21,0.24)',
      bg: 'rgba(113,63,18,0.20)',
      title: '#fde68a',
      value: '#fef3c7',
    },
    slate: {
      border: 'rgba(148,163,184,0.20)',
      bg: 'rgba(255,255,255,0.04)',
      title: '#cbd5e1',
      value: '#f8fafc',
    },
  }

  const t = tones[accent] || tones.cyan

  return (
    <div
      style={{
        borderRadius: 22,
        border: `1px solid ${t.border}`,
        background: t.bg,
        padding: '16px 18px',
        minHeight: 104,
      }}
    >
      <div style={{ color: t.title, fontSize: 12, fontWeight: 900, letterSpacing: 0.9 }}>
        {title}
      </div>

      <div
        style={{
          marginTop: 8,
          color: t.value,
          fontSize: 28,
          lineHeight: 1,
          fontWeight: 900,
          wordBreak: 'break-word',
        }}
      >
        {value}
      </div>

      {subtitle ? (
        <div style={{ marginTop: 10, color: '#94a3b8', fontSize: 13 }}>{subtitle}</div>
      ) : null}
    </div>
  )
}

function Pill({ label, active, onText = 'ON', offText = 'OFF' }) {
  return (
    <div
      style={{
        borderRadius: 18,
        padding: '14px 16px',
        border: active
          ? '1px solid rgba(74,222,128,0.28)'
          : '1px solid rgba(148,163,184,0.18)',
        background: active ? 'rgba(20,83,45,0.22)' : 'rgba(255,255,255,0.04)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
      }}
    >
      <div style={{ fontSize: 14, fontWeight: 800, color: '#e2e8f0' }}>{label}</div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          color: active ? '#86efac' : '#94a3b8',
          fontSize: 13,
          fontWeight: 900,
        }}
      >
        <span
          style={{
            width: 10,
            height: 10,
            borderRadius: 999,
            background: active ? '#22c55e' : '#64748b',
            boxShadow: active ? '0 0 12px rgba(34,197,94,0.65)' : 'none',
          }}
        />
        {active ? onText : offText}
      </div>
    </div>
  )
}

function CommandButton({
  label,
  icon,
  active = false,
  danger = false,
  onClick,
  disabled = false,
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        borderRadius: 18,
        border: danger
          ? '1px solid rgba(248,113,113,0.30)'
          : active
            ? '1px solid rgba(34,211,238,0.30)'
            : '1px solid rgba(148,163,184,0.16)',
        background: danger
          ? 'rgba(127,29,29,0.28)'
          : active
            ? 'rgba(8,47,73,0.28)'
            : 'rgba(255,255,255,0.04)',
        color: disabled ? '#64748b' : '#f8fafc',
        padding: '14px 16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        fontSize: 14,
        fontWeight: 800,
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      {icon}
      {label}
    </button>
  )
}

function FanSetpointCard({
  inputValue,
  setInputValue,
  liveValue,
  onSave,
  saving,
  condOut,
}) {
  const liveNum = Number(liveValue)
  const condNum = Number(condOut)
  const thresholdReached =
    !Number.isNaN(liveNum) && !Number.isNaN(condNum) ? condNum >= liveNum : false

  return (
    <div
      style={{
        width: '100%',
        borderRadius: 28,
        border: '1px solid rgba(250,204,21,0.26)',
        background:
          'linear-gradient(180deg, rgba(54,36,8,0.54) 0%, rgba(28,20,8,0.72) 100%)',
        padding: '22px 18px',
        boxShadow: '0 0 0 1px rgba(250,204,21,0.05) inset',
      }}
    >
      <div
        style={{
          color: '#facc15',
          fontSize: 12,
          fontWeight: 900,
          letterSpacing: 1.2,
          textTransform: 'uppercase',
        }}
      >
        Fan start setpoint
      </div>

      <div
        style={{
          marginTop: 12,
          fontSize: 42,
          lineHeight: 1,
          fontWeight: 900,
          color: '#fde68a',
        }}
      >
        {liveValue === null || liveValue === undefined || Number.isNaN(Number(liveValue))
          ? '—'
          : `${Number(liveValue).toFixed(1)}°F`}
      </div>

      <div style={{ marginTop: 10, color: '#cbd5e1', fontSize: 13 }}>
        fan auto start by condenser out
      </div>

      <div style={{ marginTop: 16 }}>
        <label
          htmlFor="fan-setpoint-input"
          style={{
            display: 'block',
            marginBottom: 8,
            color: '#e2e8f0',
            fontSize: 13,
            fontWeight: 800,
          }}
        >
          New setpoint, °F
        </label>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto',
            gap: 10,
          }}
        >
          <input
            id="fan-setpoint-input"
            type="number"
            step="0.1"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            style={{
              width: '100%',
              height: 48,
              borderRadius: 16,
              border: '1px solid rgba(250,204,21,0.24)',
              background: 'rgba(15,23,42,0.72)',
              color: '#f8fafc',
              padding: '0 14px',
              fontSize: 16,
              fontWeight: 700,
              outline: 'none',
            }}
          />

          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            style={{
              height: 48,
              padding: '0 16px',
              borderRadius: 16,
              border: '1px solid rgba(250,204,21,0.28)',
              background: 'rgba(113,63,18,0.30)',
              color: saving ? '#94a3b8' : '#fde68a',
              fontSize: 14,
              fontWeight: 900,
              cursor: saving ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Save size={16} />
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      <div
        style={{
          marginTop: 14,
          display: 'flex',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <Badge tone={thresholdReached ? 'yellow' : 'slate'}>
          {thresholdReached ? 'threshold reached' : 'below threshold'}
        </Badge>

        <Badge tone="red">
          cond out {condOut === null || Number.isNaN(Number(condOut)) ? '—' : `${Number(condOut).toFixed(1)}°F`}
        </Badge>
      </div>
    </div>
  )
}

function ChillerMimic({
  isMobile,
  chwIn,
  chwOut,
  condIn,
  condOut,
  compressorA,
  compressorB,
  alarm,
}) {
  const lineBlue = '#38bdf8'
  const lineRed = '#fb7185'

  return (
    <div className="mon-schematic" role="region" aria-label="Scrollable chiller water and condenser schematic" tabIndex={0}
      style={{
        borderRadius: 28,
        border: alarm
          ? '1px solid rgba(248,113,113,0.24)'
          : '1px solid rgba(56,189,248,0.14)',
        background:
          'radial-gradient(circle at center, rgba(59,130,246,0.10) 0%, rgba(15,23,42,0.42) 55%, rgba(2,6,23,0.76) 100%)',
        minHeight: isMobile ? 300 : 360,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 14,
      }}
    >
      <p className="mon-scroll-hint">Swipe horizontally to see the full schematic.</p>
      <svg
        viewBox="0 0 760 420"
        style={{ width: '100%', height: '100%', display: 'block' }}
      >
        <defs>
          <filter id="glowBlueCh">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>

          <filter id="glowRedCh">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>

          <linearGradient id="shellCh" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1a2742" />
            <stop offset="100%" stopColor="#10182d" />
          </linearGradient>

          <linearGradient id="compressorCh" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#263a5f" />
            <stop offset="100%" stopColor="#11192e" />
          </linearGradient>
        </defs>

        <path d="M 40 110 H 210" stroke={lineBlue} strokeWidth="12" strokeLinecap="round" fill="none" filter="url(#glowBlueCh)" />
        <path d="M 550 110 H 720" stroke={lineBlue} strokeWidth="12" strokeLinecap="round" fill="none" filter="url(#glowBlueCh)" />
        <path d="M 40 300 H 210" stroke={lineRed} strokeWidth="12" strokeLinecap="round" fill="none" filter="url(#glowRedCh)" />
        <path d="M 550 300 H 720" stroke={lineRed} strokeWidth="12" strokeLinecap="round" fill="none" filter="url(#glowRedCh)" />

        <polygon points="190,110 172,101 172,119" fill="#7dd3fc" />
        <polygon points="570,110 588,101 588,119" fill="#7dd3fc" />
        <polygon points="190,300 172,291 172,309" fill="#fda4af" />
        <polygon points="570,300 588,291 588,309" fill="#fda4af" />

        <rect
          x="210"
          y="68"
          width="340"
          height="275"
          rx="36"
          ry="36"
          fill="url(#shellCh)"
          stroke={alarm ? 'rgba(248,113,113,0.30)' : 'rgba(148,163,184,0.24)'}
          strokeWidth="2"
        />

        <rect
          x="290"
          y="88"
          width="180"
          height="235"
          rx="24"
          ry="24"
          fill="#0b1222"
          stroke="rgba(148,163,184,0.12)"
          strokeWidth="1.5"
        />

        {[0, 1, 2, 3, 4, 5, 6].map((i) => {
          const x = 320 + i * 20
          return (
            <line
              key={i}
              x1={x}
              y1="102"
              x2={x + 50}
              y2="305"
              stroke={i % 2 === 0 ? '#67e8f9' : '#fda4af'}
              strokeWidth="4"
              strokeLinecap="round"
              opacity="0.9"
            />
          )
        })}

        <text x="380" y="158" fill="#e2e8f0" fontSize="22" fontWeight="900" textAnchor="middle">
          CHILLER
        </text>
        <text x="380" y="188" fill="#94a3b8" fontSize="16" fontWeight="800" textAnchor="middle">
          EVAP / CONDENSER LOOP
        </text>

        <rect
          x="225"
          y="92"
          width="48"
          height="96"
          rx="20"
          fill="url(#compressorCh)"
          stroke={compressorA ? 'rgba(74,222,128,0.40)' : 'rgba(148,163,184,0.18)'}
        />
        <text x="249" y="132" fill="#e2e8f0" fontSize="18" fontWeight="900" textAnchor="middle">A</text>
        <circle cx="249" cy="158" r="8" fill={compressorA ? '#22c55e' : '#64748b'} />

        <rect
          x="225"
          y="222"
          width="48"
          height="96"
          rx="20"
          fill="url(#compressorCh)"
          stroke={compressorB ? 'rgba(74,222,128,0.40)' : 'rgba(148,163,184,0.18)'}
        />
        <text x="249" y="262" fill="#e2e8f0" fontSize="18" fontWeight="900" textAnchor="middle">B</text>
        <circle cx="249" cy="288" r="8" fill={compressorB ? '#22c55e' : '#64748b'} />

        <text x="70" y="88" fill="#7dd3fc" fontSize="18" fontWeight="900">CHW IN</text>
        <text x="615" y="88" fill="#7dd3fc" fontSize="18" fontWeight="900">CHW OUT</text>
        <text x="55" y="278" fill="#fda4af" fontSize="18" fontWeight="900">COND IN</text>
        <text x="605" y="278" fill="#fda4af" fontSize="18" fontWeight="900">COND OUT</text>

        <text x="60" y="135" fill="#e2e8f0" fontSize="28" fontWeight="900">{fmtTemp(chwIn)}</text>
        <text x="598" y="135" fill="#e2e8f0" fontSize="28" fontWeight="900">{fmtTemp(chwOut)}</text>
        <text x="60" y="325" fill="#fee2e2" fontSize="28" fontWeight="900">{fmtTemp(condIn)}</text>
        <text x="585" y="325" fill="#fee2e2" fontSize="28" fontWeight="900">{fmtTemp(condOut)}</text>
      </svg>
    </div>
  )
}

function FanMimic({ fanRunning, fan30Active, fan60Active, fanAutoMode, alarm }) {
  const ringColor = alarm ? '#fb7185' : fanRunning ? '#22c55e' : '#64748b'
  const bladeColor = fanRunning ? '#cbd5e1' : '#94a3b8'
  const hubColor = fanRunning ? '#e2e8f0' : '#cbd5e1'
  const hzText = fan60Active ? '60 HZ' : fan30Active ? '30 HZ' : 'STOP'

  return (
    <div
      style={{
        borderRadius: 28,
        border: alarm
          ? '1px solid rgba(248,113,113,0.24)'
          : '1px solid rgba(74,222,128,0.16)',
        background:
          'radial-gradient(circle at center, rgba(34,197,94,0.10) 0%, rgba(15,23,42,0.42) 55%, rgba(2,6,23,0.76) 100%)',
        minHeight: 300,
        display: 'grid',
        placeItems: 'center',
        padding: 20,
      }}
    >
      <div style={{ textAlign: 'center' }}>
        <svg width="250" height="250" viewBox="0 0 250 250" style={{ display: 'block', margin: '0 auto' }}>
          <defs>
            <radialGradient id="fanBgSym" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="rgba(30,41,59,0.98)" />
              <stop offset="100%" stopColor="rgba(2,6,23,1)" />
            </radialGradient>

            <filter id="fanGlowSym">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            {/* одна симметричная лопасть */}
            <path
              id="fanBladeSym"
              d="
                M125 116
                C136 88, 160 80, 174 90
                C172 107, 155 121, 132 126
                C127 125, 125 121, 125 116
                Z
              "
            />
          </defs>

          {/* outer ring */}
          <circle
            cx="125"
            cy="125"
            r="95"
            fill="none"
            stroke={ringColor}
            strokeWidth="10"
            filter={fanRunning ? 'url(#fanGlowSym)' : 'none'}
          />

          {/* inner body */}
          <circle
            cx="125"
            cy="125"
            r="72"
            fill="url(#fanBgSym)"
            stroke="rgba(148,163,184,0.18)"
            strokeWidth="2"
          />

          {/* 3 одинаковые симметричные лопасти */}
          <use href="#fanBladeSym" fill={bladeColor} />
          <use href="#fanBladeSym" fill={bladeColor} transform="rotate(120 125 125)" />
          <use href="#fanBladeSym" fill={bladeColor} transform="rotate(240 125 125)" />

          {/* center hub */}
          <circle
            cx="125"
            cy="125"
            r="17"
            fill={hubColor}
            stroke="rgba(255,255,255,0.18)"
            strokeWidth="2"
          />
        </svg>

        <div style={{ marginTop: 18, fontSize: 28, fontWeight: 900, color: '#f8fafc' }}>
          {hzText}
        </div>

        <div style={{ marginTop: 6, color: '#94a3b8', fontSize: 14 }}>
          {fanAutoMode ? 'auto fan control' : 'manual fan control'}
        </div>
      </div>
    </div>
  )
}

export default function Chiller1HMIPage() {
  const navigate = useNavigate()
  const { isMobile, isDesktop } = useViewport()

  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [fanSetpointInput, setFanSetpointInput] = useState('')
  const [sendingSetpoint, setSendingSetpoint] = useState(false)
  const [sendingSpeed, setSendingSpeed] = useState('')
  const [sendingMode, setSendingMode] = useState('')
  const [sendingPower, setSendingPower] = useState('')
  const [resettingAlert, setResettingAlert] = useState(false)
  const [commandMessage, setCommandMessage] = useState('')

  const [showResetModal, setShowResetModal] = useState(false)
  const [resetPinInput, setResetPinInput] = useState('')
  const [resetPinError, setResetPinError] = useState('')

  const [controlData, setControlData] = useState(null)
  const [controlError, setControlError] = useState('')
  const [pendingCommand, setPendingCommand] = useState(null)
  const [tuning, setTuning] = useState({d1:'',d2:'',hyst:''})
  const commandGuard = useRef(false)
  const pendingRef = useRef(null)
  const sendingAny = sendingSetpoint || !!sendingSpeed || !!sendingMode || !!sendingPower || resettingAlert || !!pendingCommand

  async function sendCommand(commandType, commandValue, pin) {
    if (commandGuard.current || pendingRef.current) throw new Error('Wait for the pending command to be confirmed.')
    commandGuard.current = true
    setCommandMessage('Sending requested state…')
    try {
      const id=crypto.randomUUID()
      const {data,error}=await supabase.rpc('ch1_command',{p_id:id,p_type:commandType,p_value:commandValue??null,p_pin:pin??null})
      if(error || data?.error) {
        let detail=data?.error
        try {detail ||= (await error?.context?.json())?.error} catch { /* fallback */ }
        throw new Error(detail || 'Command rejected: check sign-in, device connectivity and pending jobs.')
      }
      pendingRef.current=data.command
      setPendingCommand(data.command)
      setCommandMessage('REQUESTED: pending ESP32 acknowledgement. ACTUAL values remain device-reported.')
    } finally {commandGuard.current=false}
  }

  function openResetAlertModal() {
    setResetPinInput('')
    setResetPinError('')
    setShowResetModal(true)
  }

  function closeResetAlertModal() {
    setShowResetModal(false)
    setResetPinInput('')
    setResetPinError('')
  }

  async function confirmResetAlertWithPin() {
    if (!resetPinInput) {setResetPinError('Enter PIN code');return}
    setResetPinError('')
    await handleResetAlert(resetPinInput)
  }

  const loadTelemetry = useCallback(async (signal, silent) => {
    try {
      if (!silent) setLoading(true)

      const { data, error: fetchError } = await monitoring
        .from('v_asset_points_latest')
        .select(POINT_DETAIL_COLUMNS)
        .eq('asset_code', 'CH-NJ-01')
        .order('display_order', { ascending: true })
        .abortSignal(signal)

      if (signal.aborted) return
      if (fetchError) throw fetchError

      const controller=await loadFirmwareStatus(supabase,signal)
      if(signal.aborted) return
      if(controller.error || controller.data?.error) setControlError('Controller API unavailable or operator sign-in required. Live telemetry remains available.')
      else {
        setControlData(controller.data);setControlError('')
        if(pendingRef.current) {
          const outcome=commandOutcome(pendingRef.current,controller.data.commands)
          if(outcome==='applied' || outcome==='timeout') {
            setCommandMessage(outcome==='applied' ? 'APPLIED: ESP32 acknowledgement and reported state confirmed.' : 'TIMEOUT: no matching ESP32 reported state. Check device connectivity.')
            pendingRef.current=null;setPendingCommand(null)
          }
        }
      }
      const normalized = Array.isArray(data) ? data.map(normalizeRow) : []
      setRows(normalized)

      if (!normalized.length) {
        setError('No live telemetry rows returned for CH-NJ-01.')
      } else {
        setError('')
      }
    } catch (err) {
      if (signal.aborted) return
      setRows([])
      setError(err?.message || 'Failed to load CH-NJ-01 telemetry.')
    } finally {
      if (!signal.aborted && commandOutcome(pendingRef.current)==='timeout') {
        pendingRef.current=null;setPendingCommand(null)
        setCommandMessage('TIMEOUT: command was not confirmed. Reported telemetry was not changed locally.')
      }
      if (!signal.aborted) setLoading(false)
    }
  }, [])

  const fetchData = useMonitoringPolling(loadTelemetry, POLL_INTERVAL_MS)

  const assets = useMemo(() => groupAssets(rows), [rows])

  const asset = useMemo(() => {
    return assets.find((item) => String(item.asset_code || '').toUpperCase() === 'CH-NJ-01') || null
  }, [assets])

  const points = Array.isArray(asset?.points) ? asset.points : []
  const status = getAssetStatus(asset || {})
  const online = !!status?.online
  const alarm = !!status?.alarm

  const chwIn = getTemperature(points, ['CH1_CHW_IN', 'CHW IN'])
  const chwOut = getTemperature(points, ['CH1_CHW_OUT', 'CHW OUT'])
  const condIn = getTemperature(points, ['CH1_CDW_IN', 'COND IN', 'CDW IN'])
  const condOut = getTemperature(points, ['CH1_CDW_OUT', 'COND OUT', 'CDW OUT'])

  const compressorA = getBoolean(points, ['CH1_COMP1', 'COMP1', 'COMP A'])
  const compressorB = getBoolean(points, ['CH1_COMP2', 'COMP2', 'COMP B'])

  const fanRunning = getBoolean(points, ['CH1_FAN_ENABLE', 'FAN ENABLE'])
  const fanAutoMode = getBoolean(points, ['CH1_AUTO', 'AUTO'])
  const fan30Active = getBoolean(points, ['CH1_FAN_30'])
  const fan60Active = getBoolean(points, ['CH1_FAN_60'])
  const fanSetpoint = getTemperature(points, ['CH1_SETPOINT', 'SETPOINT'])
  const fanSpeed = fan60Active ? 60 : fan30Active ? 30 : null

  const deltaChw =
    chwIn !== null && chwOut !== null ? Number(chwIn) - Number(chwOut) : null

  const deltaCond =
    condOut !== null && condIn !== null ? Number(condOut) - Number(condIn) : null

  useEffect(() => {
    if (fanSetpoint !== null && fanSetpoint !== undefined && !Number.isNaN(Number(fanSetpoint))) {
      setFanSetpointInput(Number(fanSetpoint).toFixed(1))
    }
  }, [fanSetpoint])

  async function handleSaveSetpoint() {
    const value = Number(fanSetpointInput)

    if (Number.isNaN(value)) {
      setCommandMessage('Setpoint must be a valid number.')
      return
    }

    setSendingSetpoint(true)

    try {
      await sendCommand('fan_setpoint', value.toFixed(1))
    } catch (err) {
      setCommandMessage(err?.message || 'Failed to send fan setpoint command.')
    } finally {
      setSendingSetpoint(false)
    }
  }

  async function handleSetFanSpeed(speed) {
    setSendingSpeed(String(speed))

    try {
      await sendCommand('fan_speed', speed)
    } catch (err) {
      setCommandMessage(err?.message || `Failed to send fan speed ${speed} Hz.`)
    } finally {
      setSendingSpeed('')
    }
  }

  async function handleResetAlert(pin) {
    setResettingAlert(true)

    try {
      await sendCommand('reset_alert', 1, pin)
      closeResetAlertModal()
    } catch (err) {
      setResetPinError(err?.message || 'Failed to send reset_alert command.')
    } finally {
      setResettingAlert(false)
    }
  }

  async function handleFanOff() {
    setSendingPower('off')
    try {
      await sendCommand('fan_off', 1)
    } catch (err) {
      setCommandMessage(err?.message || 'Failed to send fan_off command.')
    } finally {
      setSendingPower('')
    }
  }

  async function handleFanAuto() {
    setSendingMode('auto')
    try {
      await sendCommand('fan_mode', 'auto')
    } catch (err) {
      setCommandMessage(err?.message || 'Failed to send fan_mode auto.')
    } finally {
      setSendingMode('')
    }
  }

  async function handleFanManual() {
    setSendingMode('manual')
    try {
      await sendCommand('fan_mode', 'manual')
    } catch (err) {
      setCommandMessage(err?.message || 'Failed to send fan_mode manual.')
    } finally {
      setSendingMode('')
    }
  }

  const pagePadding = isMobile ? 12 : 18

  return (
    <div className="monitoring-page monitoring-hmi monitoring-ch1"
      style={{
        minHeight: '100vh',
        background:
          'radial-gradient(circle at top, #0f766e 0%, #031323 24%, #020617 58%, #01030a 100%)',
        color: '#f8fafc',
        padding: pagePadding,
      }}
    >
      <div style={{ maxWidth: 1680, margin: '0 auto' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 16,
            flexWrap: 'wrap',
            marginBottom: 18,
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 360px' }}>
            <button
              onClick={() => navigate('/monitoring/nj')}
              style={{
                ...pageButtonStyle(true, isMobile),
                marginBottom: 14,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <ArrowLeft size={16} />
              Back to NJ dashboard
            </button>

            <div
              style={{
                color: '#67e8f9',
                fontSize: 13,
                fontWeight: 900,
                letterSpacing: 1.2,
              }}
            >
              FARMPLAST / NEW JERSEY / HMI
            </div>

            <h1
              style={{
                margin: '8px 0 8px',
                fontSize: isMobile ? 30 : 'clamp(32px, 4vw, 56px)',
                lineHeight: 1.02,
              }}
            >
              Chiller 1
            </h1>

            <div style={{ color: '#cbd5e1', fontSize: isMobile ? 14 : 15 }}>
              chiller section and condenser fan section separated
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Badge tone={online ? 'green' : 'red'}>
              {online ? 'online' : 'offline'}
            </Badge>
            <Badge tone={alarm ? 'red' : 'slate'}>
              {alarm ? 'alarm active' : 'normal'}
            </Badge>
            <Badge tone={fanRunning ? 'green' : 'slate'}>
              {fanRunning ? 'fan on' : 'fan off'}
            </Badge>
            <Badge tone={fanAutoMode ? 'yellow' : 'slate'}>
              {fanAutoMode ? 'auto' : 'manual'}
            </Badge>
            <Badge tone="cyan">{asset?.asset_code || 'CH-NJ-01'}</Badge>

          </div>
        </div>

        {error ? (
          <div
            style={{
              ...statCardStyle(isMobile),
              marginBottom: 18,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              color: '#fecaca',
              border: '1px solid rgba(239, 68, 68, 0.28)',
              background: 'rgba(127, 29, 29, 0.22)',
            }}
          >
            <AlertTriangle size={18} />
            {error}
          </div>
        ) : null}

        {commandMessage ? (
          <div
            style={{
              ...statCardStyle(isMobile),
              marginBottom: 18,
              color: '#cbd5e1',
            }}
          >
            {commandMessage}
          </div>
        ) : null}

        <Panel title="CONTROLLER · ESP32-CH1" icon={<Cpu size={18} />}>
          <Ch1Programming data={controlData} error={controlError} onRefresh={() => fetchData()} />
          <p>REQUESTED: {controlData?.desired ? `${controlData.desired.values.auto ? 'AUTO' : 'MANUAL'} · Fan ${controlData.desired.values.fan_enable ? (controlData.desired.values.fan_60 ? '60 Hz' : controlData.desired.values.fan_30 ? '30 Hz' : 'enabled') : 'OFF'} · Setpoint ${controlData.desired.values.setpoint}°F · D1 ${controlData.desired.values.d1} · D2 ${controlData.desired.values.d2} · HYST ${controlData.desired.values.hyst}` : 'Not available'}</p>
          <p>ACTUAL: shown in the live fan state below · {pendingCommand ? 'COMMAND PENDING' : 'No local pending command'}</p>
        </Panel>

        {loading ? (
          <div style={statCardStyle(isMobile)}>Loading Chiller 1 HMI…</div>
        ) : (
          <div style={{ display: 'grid', gap: 18 }}>
            <SectionTitle
              icon={<Snowflake size={22} />}
              title="Chiller section"
              subtitle="evaporator, condenser water, compressors"
              tone="cyan"
            />

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isDesktop ? '1.2fr 0.8fr' : '1fr',
                gap: 18,
              }}
            >
              <Panel title="Chiller overview" icon={<Activity size={18} />} danger={alarm}>
                <ChillerMimic
                  isMobile={isMobile}
                  chwIn={chwIn}
                  chwOut={chwOut}
                  condIn={condIn}
                  condOut={condOut}
                  compressorA={compressorA}
                  compressorB={compressorB}
                  alarm={alarm}
                />
              </Panel>

              <Panel title="Chiller status" icon={<Cpu size={18} />}>
                <div style={{ display: 'grid', gap: 14 }}>
                  <Pill label="Compressor A" active={compressorA} onText="RUN" offText="STOP" />
                  <Pill label="Compressor B" active={compressorB} onText="RUN" offText="STOP" />
                  <Pill label="Alarm" active={alarm} onText="ACTIVE" offText="NORMAL" />
                  <Pill label="Chiller online" active={online} onText="ONLINE" offText="OFFLINE" />
                </div>
              </Panel>
            </div>

            <Panel title="Chiller temperatures and load" icon={<Thermometer size={18} />}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(6, minmax(0, 1fr))',
                  gap: 14,
                }}
              >
                <SmallMetric title="CHW IN" value={fmtTemp(chwIn)} subtitle="entering chilled water" accent="cyan" />
                <SmallMetric title="CHW OUT" value={fmtTemp(chwOut)} subtitle="leaving chilled water" accent="cyan" />
                <SmallMetric title="COND IN" value={fmtTemp(condIn)} subtitle="entering condenser water" accent="red" />
                <SmallMetric title="COND OUT" value={fmtTemp(condOut)} subtitle="leaving condenser water" accent="red" />
                <SmallMetric
                  title="ΔT CHW"
                  value={deltaChw === null ? '—' : `${Number(deltaChw).toFixed(1)}°F`}
                  subtitle="CHW IN - CHW OUT"
                  accent="cyan"
                />
                <SmallMetric
                  title="ΔT COND"
                  value={deltaCond === null ? '—' : `${Number(deltaCond).toFixed(1)}°F`}
                  subtitle="COND OUT - COND IN"
                  accent="red"
                />
              </div>
            </Panel>

            <SectionTitle
              icon={<Wind size={22} />}
              title="Fan section"
              subtitle="manual OFF / 30 Hz / 60 Hz and auto threshold control"
              tone="yellow"
            />

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isDesktop ? '0.95fr 1.05fr' : '1fr',
                gap: 18,
              }}
            >
              <Panel title="Fan live state" icon={<Fan size={18} />} accent="green">
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : '0.9fr 1.1fr',
                    gap: 18,
                    alignItems: 'stretch',
                  }}
                >
                  <FanMimic
                    fanRunning={fanRunning}
                    fan30Active={fan30Active}
                    fan60Active={fan60Active}
                    fanAutoMode={fanAutoMode}
                    alarm={alarm}
                  />

                  <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
                    <SmallMetric
                      title="FAN STATUS"
                      value={fanRunning ? 'RUN' : 'STOP'}
                      subtitle="actual enable state"
                      accent={fanRunning ? 'green' : 'slate'}
                    />
                    <SmallMetric
                      title="MODE"
                      value={fanAutoMode ? 'AUTO' : 'MANUAL'}
                      subtitle="current fan mode"
                      accent={fanAutoMode ? 'yellow' : 'slate'}
                    />
                    <SmallMetric
                      title="FREQUENCY"
                      value={fmtHz(fanSpeed)}
                      subtitle="actual selected speed"
                      accent="cyan"
                    />
                    <SmallMetric
                      title="COND OUT"
                      value={fmtTemp(condOut)}
                      subtitle="main control temperature"
                      accent="red"
                    />
                  </div>
                </div>
              </Panel>

              <Panel title="Fan control" icon={<Settings size={18} />} accent="yellow" danger={alarm}>
                <div style={{ display: 'grid', gap: 18 }}>
                  <FanSetpointCard
                    inputValue={fanSetpointInput}
                    setInputValue={setFanSetpointInput}
                    liveValue={fanSetpoint}
                    onSave={handleSaveSetpoint}
                    saving={!!sendingAny}
                    condOut={condOut}
                  />
                  <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
                    {['d1','d2','hyst'].map(field => <label key={field}>{field.toUpperCase()} (reported: {getTemperature(points,['CH1_'+field.toUpperCase()]) ?? '—'})
                      <input aria-label={field.toUpperCase()} type="number" min="0" max="100" step="0.1" value={tuning[field]} onChange={e=>setTuning({...tuning,[field]:e.target.value})} style={{width:80,margin:6}} />
                      <button disabled={!!sendingAny || tuning[field]==='' || !online} onClick={async()=>{try{await sendCommand(field,Number(tuning[field]))}catch(err){setCommandMessage(err.message)}}}>Save</button>
                    </label>)}
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
                      gap: 12,
                    }}
                  >
                    <CommandButton
                      label={sendingMode === 'auto' ? 'Sending…' : 'AUTO'}
                      icon={<Fan size={16} />}
                      active={fanAutoMode}
                      onClick={handleFanAuto}
                      disabled={!!sendingAny || !online}
                    />
                    <CommandButton
                      label={sendingMode === 'manual' ? 'Sending…' : 'MANUAL'}
                      icon={<Settings size={16} />}
                      active={!fanAutoMode}
                      onClick={handleFanManual}
                      disabled={!!sendingAny || !online}
                    />
                    <CommandButton
                      label={sendingPower === 'off' ? 'Sending…' : 'OFF'}
                      icon={<Power size={16} />}
                      active={!fanRunning && !fan30Active && !fan60Active}
                      onClick={handleFanOff}
                      disabled={!!sendingAny || !online}
                    />
                    <CommandButton
                      label={sendingSpeed === '30' ? 'Sending…' : '30 Hz'}
                      icon={<Zap size={16} />}
                      active={fan30Active}
                      onClick={() => handleSetFanSpeed(30)}
                      disabled={!!sendingAny || !online}
                    />
                    <CommandButton
                      label={sendingSpeed === '60' ? 'Sending…' : '60 Hz'}
                      icon={<Zap size={16} />}
                      active={fan60Active}
                      onClick={() => handleSetFanSpeed(60)}
                      disabled={!!sendingAny || !online}
                    />
                    <CommandButton
                      label={resettingAlert ? 'Resetting…' : 'RESET ALERT'}
                      icon={<RotateCcw size={16} />}
                      danger
                      onClick={openResetAlertModal}
                      disabled={!!sendingAny || !online}
                    />
                  </div>
                </div>
              </Panel>
            </div>
          </div>
        )}

        {showResetModal ? (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(2,6,23,0.78)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 16,
              zIndex: 2000,
            }}
          >
            <div
              style={{
                width: '100%',
                maxWidth: 420,
                borderRadius: 28,
                border: '1px solid rgba(248,113,113,0.28)',
                background:
                  'linear-gradient(180deg, rgba(28,10,16,0.96) 0%, rgba(10,10,18,0.98) 100%)',
                boxShadow: '0 20px 60px rgba(0,0,0,0.45)',
                overflow: 'hidden',
              }}
            >
              <div style={{ padding: 22 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    marginBottom: 14,
                  }}
                >
                  <Lock size={18} />
                  <div style={{ fontSize: 20, fontWeight: 900 }}>
                    Reset alert authorization
                  </div>
                </div>

                <div style={{ color: '#cbd5e1', fontSize: 14, marginBottom: 14 }}>
                  Enter PIN code to send <strong>RESET ALERT</strong> command.
                </div>

                <label
                  htmlFor="reset-alert-pin"
                  style={{
                    display: 'block',
                    marginBottom: 8,
                    color: '#e2e8f0',
                    fontSize: 13,
                    fontWeight: 800,
                  }}
                >
                  PIN code
                </label>

                <input
                  id="reset-alert-pin"
                  type="password"
                  inputMode="numeric"
                  value={resetPinInput}
                  onChange={(e) => {
                    setResetPinInput(e.target.value)
                    if (resetPinError) setResetPinError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') confirmResetAlertWithPin()
                    if (e.key === 'Escape') closeResetAlertModal()
                  }}
                  autoFocus
                  style={{
                    width: '100%',
                    height: 50,
                    borderRadius: 16,
                    border: '1px solid rgba(248,113,113,0.24)',
                    background: 'rgba(15,23,42,0.72)',
                    color: '#f8fafc',
                    padding: '0 14px',
                    fontSize: 16,
                    fontWeight: 700,
                    outline: 'none',
                  }}
                />

                {resetPinError ? (
                  <div
                    style={{
                      marginTop: 10,
                      color: '#fca5a5',
                      fontSize: 13,
                      fontWeight: 700,
                    }}
                  >
                    {resetPinError}
                  </div>
                ) : null}

                <div
                  style={{
                    marginTop: 18,
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 12,
                  }}
                >
                  <button
                    type="button"
                    onClick={closeResetAlertModal}
                    style={{
                      height: 48,
                      borderRadius: 16,
                      border: '1px solid rgba(148,163,184,0.18)',
                      background: 'rgba(255,255,255,0.04)',
                      color: '#e2e8f0',
                      fontSize: 14,
                      fontWeight: 900,
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    onClick={confirmResetAlertWithPin}
                    style={{
                      height: 48,
                      borderRadius: 16,
                      border: '1px solid rgba(248,113,113,0.28)',
                      background: 'rgba(127,29,29,0.28)',
                      color: '#fecaca',
                      fontSize: 14,
                      fontWeight: 900,
                      cursor: 'pointer',
                    }}
                  >
                    Confirm reset
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
