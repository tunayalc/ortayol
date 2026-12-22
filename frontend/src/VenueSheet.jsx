import { useState } from 'react'
import { categories } from './catalog'
import { Sheet } from './Sheet'

const groups = [...new Set(categories.map(item => item.group))]
// "kahvalti" finds "Kahvaltı": not every keyboard has the Turkish letters.
const plain = text => text.toLocaleLowerCase('tr').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i')

/** All kinds of place, by group and with a search: to choose what is wanted (step 1) or what is not (strict conditions). */
export function VenueSheet({ open, onClose, title, hint, count, chosen, onToggle, limit = Infinity, disabled, nameOf = label => label }) {
  const [words, setWords] = useState('')
  const found = categories.filter(item => plain(`${item.label} ${item.group}`).includes(plain(words.trim())))
  const close = () => { setWords(''); onClose() }
  return <Sheet open={open} onClose={close} title={title}
    footer={<><span className="venue-count" role="status">{count}</span><button type="button" className="primary" onClick={close}>Tamam</button></>}>
    <input type="search" aria-label="Tür ara" placeholder="Tür ara" value={words} maxLength={40} onChange={event => setWords(event.target.value)} />
    <p className="hint">{hint}</p>
    {groups.map(group => ({ group, items: found.filter(item => item.group === group) })).filter(({ items }) => items.length).map(({ group, items }) => <fieldset key={group}>
      <legend>{group}</legend>
      <div className="chips">{items.map(({ id, label }) => <label className="chip" key={id}>
        <input type="checkbox" aria-label={nameOf(label)} checked={chosen.includes(id)} disabled={disabled || (!chosen.includes(id) && chosen.length >= limit)}
          onChange={() => onToggle(id)} />{label}</label>)}</div>
    </fieldset>)}
    {!found.length && <p role="status">Bu adla bir tür yok.</p>}
  </Sheet>
}
