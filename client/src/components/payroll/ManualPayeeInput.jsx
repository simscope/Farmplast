import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { loadManualPayeeNames, manualPayees } from '../../utils/manualPayees'

export default function ManualPayeeInput({ employees, inputRef, inputClass, disabled, value, onChange }) {
  const id = useId()
  const list = useRef(null)
  const [search,setSearch] = useState(null)
  const [highlight,setHighlight] = useState(-1)
  const [history,setHistory] = useState({names:[],status:'idle'})
  const [above,setAbove] = useState(false)
  const open = !disabled && search !== null
  const names = useMemo(()=>manualPayees(employees,history.names),[employees,history.names])
  const term = (search || '').trim().toLowerCase()
  const matches = term ? names.filter(name=>name.toLowerCase().includes(term)) : names

  useEffect(()=>{
    if (!open || history.status === 'ready') return
    const controller = new AbortController()
    loadManualPayeeNames(supabase,controller.signal).then(names=>{
      if (!controller.signal.aborted) setHistory({names,status:'ready'})
    }).catch(()=>{
      if (!controller.signal.aborted) setHistory({names:[],status:'error'})
    })
    return ()=>controller.abort()
  },[open,history.status])

  useEffect(()=>{
    if (open && highlight >= 0) list.current?.children[highlight]?.scrollIntoView({block:'nearest'})
  },[highlight,open])

  function show(text = '') {
    const rect = inputRef.current.getBoundingClientRect()
    const frame = inputRef.current.closest('.payroll-dialog-body')?.getBoundingClientRect()
    setAbove(frame && frame.bottom - rect.bottom < 210 && rect.top - frame.top > frame.bottom - rect.bottom)
    setHighlight(-1)
    setSearch(text)
  }
  function hide() { setSearch(null); setHighlight(-1) }
  function choose(name) {
    if (disabled) return
    onChange(name)
    hide()
    inputRef.current.focus()
  }
  function keyDown(event) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) show()
      if (matches.length) setHighlight(event.key === 'ArrowDown'
        ? (highlight+1)%matches.length : highlight <= 0 ? matches.length-1 : highlight-1)
    } else if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      hide()
    } else if (open && event.key === 'Enter') {
      event.preventDefault()
      if (matches[highlight]) choose(matches[highlight])
      else hide()
    } else if (event.key === 'Tab') hide()
  }

  return <div className="relative min-w-0 text-xs text-slate-300 sm:col-span-2"
    onBlur={event=>{if (!event.currentTarget.contains(event.relatedTarget)) hide()}}>
    <label htmlFor={id}>Pay to</label>
    <input id={id} ref={inputRef} role="combobox" aria-autocomplete="list" aria-expanded={open}
      aria-controls={open ? id+'-names' : undefined}
      aria-activedescendant={open && matches[highlight] ? id+'-'+highlight : undefined}
      className={inputClass+' pr-12'} value={value} disabled={disabled}
      onChange={event=>{onChange(event.target.value);show(event.target.value)}}
      onClick={()=>{if (!open) show()}} onKeyDown={keyDown}
      placeholder="Choose a payee or type a name" maxLength={100} autoComplete="off"/>
    <button type="button" aria-label="Show payees" tabIndex={-1} disabled={disabled}
      aria-expanded={open} className="absolute bottom-0 right-0 flex h-10 w-11 items-center justify-center rounded-r-lg text-cyan-200 hover:bg-slate-700 disabled:opacity-40"
      onMouseDown={event=>event.preventDefault()}
      onClick={()=>{inputRef.current.focus(); if (open) hide(); else show()}}>
      <ChevronDown size={18} className={open ? 'rotate-180' : ''}/>
    </button>
    {open && <div className={`absolute inset-x-0 z-20 overflow-hidden rounded-lg border border-slate-600 bg-slate-900 shadow-xl ${above ? 'bottom-[calc(100%-1rem)]' : 'top-full mt-1'}`}>
      <ul ref={list} id={id+'-names'} role="listbox" aria-label="Payees" className="max-h-48 overflow-y-auto overscroll-contain py-1"
        onMouseDown={event=>event.preventDefault()}>
        {matches.map((name,index)=><li key={name} id={id+'-'+index} role="option" aria-selected={index===highlight}
          className={`cursor-pointer break-words px-3 py-2.5 text-sm hover:bg-cyan-900 ${highlight===index?'bg-cyan-800 text-white':'text-slate-100'}`}
          onClick={()=>choose(name)}>{name}</li>)}
      </ul>
      {history.status==='error' && <p role="status" className="px-3 pb-2 text-amber-200">Saved names unavailable. Type a name or reopen the list to retry.</p>}
      {!matches.length && history.status!=='error' && <p role="status" className="px-3 pb-2">{history.status==='ready'?'No matches. You can still type a new name.':'Loading names…'}</p>}
    </div>}
  </div>
}
