import { useEffect, useState } from 'react'
import { api } from '../lib/api'

export default function LocationAutocomplete({ value, onChange, onSelect, placeholder }) {
  const [items, setItems] = useState([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const query = String(value || '').trim()
    if (query.length < 2) { setItems([]); setOpen(false); return undefined }
    const timer = setTimeout(async () => {
      try {
        const next = (await api.get(`/vendors/locations/suggest?q=${encodeURIComponent(query)}`)).items || []
        setItems(next)
        setOpen(next.length > 0)
      } catch { setItems([]); setOpen(false) }
    }, 160)
    return () => clearTimeout(timer)
  }, [value])
  const choose = (item) => { onChange(item.label); onSelect?.(item); setOpen(false) }
  return (
    <div className="relative">
      <input className="input" value={value || ''} onChange={(event) => onChange(event.target.value)} onFocus={() => items.length && setOpen(true)} placeholder={placeholder} autoComplete="off" />
      {open && items.length ? (
        <div className="absolute left-0 right-0 z-[100] mt-1 max-h-56 overflow-auto rounded-[8px] border p-1 shadow-lg" style={{ background: 'var(--panel)', borderColor: 'var(--border)' }} role="listbox">
          {items.map((item) => <button key={`${item.label}-${item.countryCode}`} type="button" className="block w-full rounded px-2 py-1.5 text-left text-[12px] hover:bg-[var(--surface-2)]" onMouseDown={(event) => event.preventDefault()} onClick={() => choose(item)}>{item.label}</button>)}
        </div>
      ) : null}
    </div>
  )
}
