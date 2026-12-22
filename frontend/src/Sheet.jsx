import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'

/** A panel over the page: full height on a phone, in the middle of a larger screen.
 * The browser keeps the focus inside, gives it back to the opener afterwards and closes it with Escape. */
export function Sheet({ open, onClose, title, note, closeLabel = 'Kapat', className = '', footer, children }) {
  const box = useRef(null), heading = useRef(null), pressed = useRef(null), id = useId()
  useEffect(() => {
    if (open && !box.current.open) box.current.showModal()
    if (!open && box.current.open) box.current.close()
  }, [open])
  // A new title is a new page of the same sheet, so it is read out as well.
  useEffect(() => { if (open) heading.current.focus({ preventScroll: true }) }, [open, title])
  return <dialog ref={box} className={`sheet ${className}`} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); onClose() }} onClose={() => { if (open) onClose() }}
    // A press beside the sheet closes it; a drag that only ends there, e.g. to select text, does not.
    onPointerDown={event => { pressed.current = event.target }}
    onClick={event => { if (event.target === box.current && pressed.current === box.current) onClose() }}>
    {open && <div className="sheet-box">
      <header className="sheet-head">
        <div>{note && <span className="sheet-note">{note}</span>}<h2 id={id} ref={heading} tabIndex={-1}>{title}</h2></div>
        <button type="button" className="icon-button" aria-label={closeLabel} title={closeLabel} onClick={onClose}><X size={20} aria-hidden="true" /></button>
      </header>
      <div className="sheet-body">{children}</div>
      {footer && <footer className="sheet-foot">{footer}</footer>}
    </div>}
  </dialog>
}
