export default function CheckTextSizeToggle({ checked, onChange, disabled }) {
  return (
    <label className="no-print inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm font-semibold text-slate-100 has-checked:border-cyan-500 has-checked:text-cyan-200 has-disabled:cursor-default has-disabled:opacity-60">
      <input
        type="checkbox"
        className="size-4 shrink-0 accent-cyan-500"
        checked={checked}
        disabled={disabled}
        onChange={event => onChange(event.target.checked)}
      />
      Larger check text (+25%)
    </label>
  )
}
