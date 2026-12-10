import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useData, SHELF_SLOTS } from '../lib/store.jsx'
import { supabase, uploadPhoto, deletePhoto } from '../lib/supabase.js'
import { textOn, tint } from '../lib/color.js'
import { useWantlist } from '../lib/wantlist.js'
import { getRelease, fromRelease } from '../lib/discogs.js'
import { useAddToCollection, getReleaseCached } from '../lib/collect.js'
import { orderDateText, isDue, sortOrders, isPlaceholder, setPendingPlaceholder } from '../lib/orders.js'
import { startSearch } from './Search.jsx'
import { vinylFormatDefaults } from '../lib/format.js'
import OrderSheet from '../components/OrderSheet.jsx'
import ItemForm from '../components/ItemForm.jsx'
import Sheet from '../components/Sheet.jsx'
import ItemPicker from '../components/ItemPicker.jsx'
import Marquee from '../components/Marquee.jsx'
import ImageCropper from '../components/ImageCropper.jsx'
import SpineColorSheet from '../components/SpineColorSheet.jsx'
import { VinylDisc, VinylDot } from '../components/VinylDot.jsx'
import { discsOf, sizeOf } from '../lib/format.js'
import { GearIcon, PersonIcon, DiscIcon, NoteIcon, CheckIcon, PlusIcon, ShopIcon } from '../components/Icons.jsx'

function TextSheet({ edit, onClose, onSave }) {
  const [value, setValue] = useState(edit?.value ?? '')
  return (
    <Sheet open={!!edit} onClose={onClose} title={edit?.title}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSave(value.trim())
        }}
      >
        <input className="text-input" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder={edit?.placeholder} />
        <button className="btn primary block">Speichern</button>
      </form>
    </Sheet>
  )
}

function ImageButton({ className, onFile, children, label }) {
  const input = useRef(null)
  return (
    <button type="button" className={className} onClick={() => input.current.click()} aria-label={label}>
      {children}
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) onFile(f)
        }}
      />
    </button>
  )
}

// Records of an album that look different (colour, name or pattern); empty when all look the same.
function distinctDiscs(item) {
  if (!item) return []
  const discs = discsOf(item)
  const look = ({ size, ...d }) => JSON.stringify(d) // a different size alone does not show
  const same = discs.every((d) => look(d) === look(discs[0]))
  return same ? [] : discs
}

/** Choose which record of the favourite album is shown on the shelf. */
function DiscChoice({ item, value, onChange }) {
  return (
    <div className="chips">
      {distinctDiscs(item).map((d, i) => (
        <button type="button" key={i} className={'chip' + ((value ?? 0) === i ? ' on' : '')} onClick={() => onChange(i)}>
          <VinylDot color={d.colors} pattern={d.pattern} cover={d.picture || item.thumb_url} size={20} shape={d.shape} /> Platte {i + 1}
          {d.name ? <span className="chip-sub">{d.name}</span> : null}
        </button>
      ))}
    </div>
  )
}

/**
 * Turn the record with a finger, like on a turntable: it follows the finger around
 * its centre and keeps spinning a little when let go. A plain tap still counts as a tap.
 */
function useSpin() {
  const st = useRef({ angle: 0, v: 0, raf: 0, drag: null, moved: false })
  const apply = (el) => {
    const art = el?.querySelector('.vinyl-rot')
    if (art) art.style.transform = `rotate(${st.current.angle}deg) translateZ(0)`
  }
  const angleAt = (el, e) => {
    const r = el.getBoundingClientRect()
    return (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI
  }
  useEffect(() => () => cancelAnimationFrame(st.current.raf), [])
  return {
    onPointerDown(e) {
      const s = st.current
      cancelAnimationFrame(s.raf)
      e.currentTarget.setPointerCapture?.(e.pointerId)
      s.drag = { a: angleAt(e.currentTarget, e), t: e.timeStamp, x: e.clientX, y: e.clientY }
      s.moved = false
      s.v = 0
    },
    onPointerMove(e) {
      const s = st.current
      if (!s.drag) return
      if (!s.moved && Math.hypot(e.clientX - s.drag.x, e.clientY - s.drag.y) < 6) return
      s.moved = true
      const a = angleAt(e.currentTarget, e)
      let d = a - s.drag.a
      if (d > 180) d -= 360
      if (d < -180) d += 360
      const dt = Math.max(1, e.timeStamp - s.drag.t)
      s.v = 0.6 * s.v + 0.4 * (d / dt) // degrees per ms, smoothed
      s.angle += d
      s.drag.a = a
      s.drag.t = e.timeStamp
      apply(e.currentTarget)
    },
    onPointerUp(e) {
      const s = st.current
      const el = e.currentTarget
      if (!s.drag) return
      s.drag = null
      if (!s.moved) return
      let last = performance.now()
      const step = (now) => {
        const dt = now - last
        last = now
        s.angle += s.v * dt
        s.v *= Math.pow(0.985, dt / 16) // slows down like a turntable left alone
        apply(el)
        if (Math.abs(s.v) > 0.005) s.raf = requestAnimationFrame(step)
      }
      if (Math.abs(s.v) > 0.02) s.raf = requestAnimationFrame(step)
    },
    // true right after a turn, so the following click does not open the picker
    wasTurned: () => st.current.moved,
  }
}

const is12Inch = (item) => {
  const size = sizeOf(item)
  return !size || size === '12"'
}

const ICON_COLORS = [
  { name: 'Rot', hex: '#d9565f' },
  { name: 'Rosa', hex: '#e88aa6' },
  { name: 'Orange', hex: '#e67e22' },
  { name: 'Gold', hex: '#c9a227' },
  { name: 'Grün', hex: '#2e8b57' },
  { name: 'Blau', hex: '#2e6fd8' },
  { name: 'Lila', hex: '#8e44ad' },
  { name: 'Schwarz', hex: '#1a1a1a' },
]
const DEFAULT_ICON = ICON_COLORS[0].hex

const DEFAULT_BG = '#fff8ef'
const HOME_BGS = [
  { name: 'Creme', hex: DEFAULT_BG },
  { name: 'Sand', hex: '#f3e6d3' },
  { name: 'Rosé', hex: '#fbe4e1' },
  { name: 'Salbei', hex: '#e4ecdf' },
  { name: 'Himmel', hex: '#e2ebf5' },
  { name: 'Lavendel', hex: '#ebe5f4' },
  { name: 'Grau', hex: '#e9e7e4' },
  { name: 'Nacht', hex: '#24211e' },
]

function Settings({ open, onClose, onEdit }) {
  const { profile, items, updateProfile, refreshAllPrices, progress } = useData()
  const bg = profile.home_bg || DEFAULT_BG
  const icon = profile.fav_icon_color || DEFAULT_ICON
  const front = items.find((i) => i.id === (profile.shelf_record_id ?? profile.fav_album_id))
  const save = (patch) =>
    updateProfile(patch).catch((e) =>
      alert('Speichern fehlgeschlagen: ' + e.message + '\n\nFalls eine Spalte fehlt: Das SQL-Update in Supabase muss noch ausgeführt werden.'),
    )

  return (
    <Sheet open={open} onClose={onClose} title="Einstellungen">
      <button className="btn ghost block" onClick={() => onEdit('name')}>Name ändern</button>
      <button className="btn ghost block" onClick={() => onEdit('handle')}>Untertitel ändern</button>

      <label className="field-label">Hintergrundfarbe der Startseite</label>
      <div className="bg-swatches">
        {HOME_BGS.map((c) => (
          <button
            key={c.hex}
            className={'bg-swatch' + (bg.toLowerCase() === c.hex ? ' on' : '')}
            onClick={() => save({ home_bg: c.hex === DEFAULT_BG ? null : c.hex })}
          >
            <span style={{ background: c.hex }} />
            <small>{c.name}</small>
          </button>
        ))}
        <label className={'bg-swatch' + (!HOME_BGS.some((c) => c.hex === bg.toLowerCase()) ? ' on' : '')}>
          <input type="color" value={bg} onChange={(e) => save({ home_bg: e.target.value })} />
          <small>Eigene</small>
        </label>
      </div>

      <label className="field-label">Platte im Regal zeigen als</label>
      <div className="segmented">
        {[
          ['cover', 'Cover'],
          ['vinyl', 'Platte'],
        ].map(([id, name]) => (
          <button key={id} className={(profile.fav_display || 'vinyl') === id ? 'on' : ''} onClick={() => save({ fav_display: id })}>
            {name}
          </button>
        ))}
      </div>

      {front && profile.fav_display !== 'cover' && distinctDiscs(front).length > 0 && (
        <>
          <label className="field-label">Welche Platte von „{front.title}“ zeigen?</label>
          <DiscChoice item={front} value={profile.fav_disc} onChange={(i) => save({ fav_disc: i })} />
        </>
      )}

      <label className="field-label">Farbe der Favoriten-Symbole</label>
      <div className="bg-swatches">
        {ICON_COLORS.map((c) => (
          <button
            key={c.hex}
            className={'bg-swatch' + (icon.toLowerCase() === c.hex ? ' on' : '')}
            onClick={() => save({ fav_icon_color: c.hex === DEFAULT_ICON ? null : c.hex })}
          >
            <span style={{ background: c.hex }} />
            <small>{c.name}</small>
          </button>
        ))}
        <label className={'bg-swatch' + (!ICON_COLORS.some((c) => c.hex === icon.toLowerCase()) ? ' on' : '')}>
          <input type="color" value={icon} onChange={(e) => save({ fav_icon_color: e.target.value })} />
          <small>Eigene</small>
        </label>
      </div>

      <button className="btn ghost block settings-gap" disabled={!!progress} onClick={refreshAllPrices}>
        {progress ? `Preise aktualisieren: ${progress.done + 1} / ${progress.total}` : 'Alle Preise aktualisieren'}
      </button>
      <button className="btn danger block" onClick={() => supabase.auth.signOut()}>Abmelden</button>
      <p className="muted small app-version">
        Version vom {typeof __BUILD__ !== 'undefined' ? __BUILD__ : '–'} · Abstand oben {safeTop()} px
      </p>
    </Sheet>
  )
}

/** Height of the area iOS keeps free at the top (0 when the status bar sits above the app). */
function safeTop() {
  const el = document.createElement('div')
  el.style.cssText = 'position:fixed;top:0;height:env(safe-area-inset-top,0px);visibility:hidden'
  document.body.appendChild(el)
  const h = Math.round(el.getBoundingClientRect().height)
  el.remove()
  return h
}

const WANT_STEP = 132 // cover width 120 + gap 12
const HOLD_MS = 350 // press this long on a cover to pick it up

/** Wantlist in our own order (profile.want_order); records not sorted yet come first, newest first. */
function sortWants(wants, order) {
  if (!wants || !order?.length) return wants
  const pos = new Map(order.map((id, i) => [Number(id), i]))
  const fresh = wants.filter((w) => !pos.has(w.discogs_release_id))
  const sorted = wants.filter((w) => pos.has(w.discogs_release_id)).sort((a, b) => pos.get(a.discogs_release_id) - pos.get(b.discogs_release_id))
  return [...fresh, ...sorted]
}

/**
 * The Discogs wantlist as a row of covers. Pressing a cover a moment picks it up,
 * then it can be dragged to another place; the order is saved in the profile.
 */
function Wantlist() {
  const { wants: raw, error } = useWantlist({ refresh: true })
  const { profile, updateProfile } = useData()
  const wants = useMemo(() => sortWants(raw, profile.want_order), [raw, profile.want_order])
  const rowRef = useRef(null)
  // { phase: 'wait' | 'drag', index, x, y, lastX, startScroll, timer } – kept in a ref so the
  // touch handlers see changes at once (a React state update would come one frame too late)
  const press = useRef(null)
  const [drag, setDrag] = useState(null) // { index, over, dx }
  const wantsRef = useRef(wants)
  wantsRef.current = wants
  const justDragged = useRef(false)
  const auto = useRef(null)

  const update = useCallback((clientX) => {
    const p = press.current, row = rowRef.current, list = wantsRef.current
    if (!p || p.phase !== 'drag' || !row || !list) return
    p.lastX = clientX
    const dx = clientX - p.x + (row.scrollLeft - p.startScroll)
    const over = Math.max(0, Math.min(list.length - 1, p.index + Math.round(dx / WANT_STEP)))
    setDrag({ index: p.index, over, dx })
  }, [])

  // near the edges the row scrolls along while dragging
  const autoScroll = useCallback(() => {
    const p = press.current, row = rowRef.current
    if (!p || p.phase !== 'drag' || !row) return
    const r = row.getBoundingClientRect()
    const v = p.lastX < r.left + 40 ? -8 : p.lastX > r.right - 40 ? 8 : 0
    if (v) {
      row.scrollLeft += v
      update(p.lastX)
    }
    auto.current = requestAnimationFrame(autoScroll)
  }, [update])

  const begin = useCallback((index, x, y) => {
    const row = rowRef.current
    if (!row) return
    clearTimeout(press.current?.timer)
    const p = { phase: 'wait', index, x, y, lastX: x, startScroll: row.scrollLeft }
    p.timer = setTimeout(() => {
      if (press.current !== p) return
      p.phase = 'drag'
      p.startScroll = row.scrollLeft
      navigator.vibrate?.(10)
      setDrag({ index, over: index, dx: 0 })
      auto.current = requestAnimationFrame(autoScroll)
    }, HOLD_MS)
    press.current = p
  }, [autoScroll])

  /** Returns true while a cover is being dragged (then the page must not scroll). */
  const move = useCallback((x, y) => {
    const p = press.current
    if (!p) return false
    if (p.phase === 'wait') {
      // moved before the hold time: it is a scroll or a tap, not a drag
      if (Math.abs(x - p.x) > 10 || Math.abs(y - p.y) > 10) {
        clearTimeout(p.timer)
        press.current = null
      }
      return false
    }
    update(x)
    return true
  }, [update])

  const finish = useCallback(async () => {
    const p = press.current
    press.current = null
    if (!p) return false
    clearTimeout(p.timer)
    cancelAnimationFrame(auto.current)
    if (p.phase !== 'drag') return false
    const row = rowRef.current, list = wantsRef.current
    const dx = p.lastX - p.x + ((row?.scrollLeft ?? p.startScroll) - p.startScroll)
    const over = Math.max(0, Math.min(list.length - 1, p.index + Math.round(dx / WANT_STEP)))
    setDrag(null)
    justDragged.current = true
    setTimeout(() => (justDragged.current = false), 400)
    if (over !== p.index) {
      const next = [...list]
      const [moved] = next.splice(p.index, 1)
      next.splice(over, 0, moved)
      updateProfile({ want_order: next.map((w) => w.discogs_release_id) }).catch((err) =>
        alert('Reihenfolge nicht gespeichert: ' + err.message + '\n\nFalls die Spalte fehlt: Das SQL-Update in Supabase muss noch ausgeführt werden.'),
      )
    }
    return true
  }, [updateProfile])

  // iPhone: plain touch events instead of pointer events. iOS cancels pointer events as soon
  // as it thinks a scroll starts, which made the drag work only sometimes. A touchmove that is
  // cancelled from the very start of the drag reliably keeps the row and the page still.
  useEffect(() => {
    const row = rowRef.current
    if (!row) return
    const onStart = (e) => {
      if (e.touches.length > 1) return finish()
      const el = e.target.closest?.('.want')
      if (!el || !row.contains(el)) return
      const t = e.touches[0]
      begin(Number(el.dataset.index), t.clientX, t.clientY)
    }
    const onMove = (e) => {
      const t = e.touches[0]
      if (t && move(t.clientX, t.clientY) && e.cancelable) e.preventDefault()
    }
    const onEnd = async (e) => {
      const p = press.current
      if (p?.phase === 'drag' && e.cancelable) e.preventDefault() // no tap on the cover after a drag
      await finish()
    }
    // the row scrolled while waiting: that was a swipe, not a hold
    const onScroll = () => {
      const p = press.current
      if (p?.phase === 'wait' && Math.abs(row.scrollLeft - p.startScroll) > 4) {
        clearTimeout(p.timer)
        press.current = null
      }
    }
    row.addEventListener('touchstart', onStart, { passive: true })
    row.addEventListener('touchmove', onMove, { passive: false })
    row.addEventListener('touchend', onEnd, { passive: false })
    row.addEventListener('touchcancel', onEnd)
    row.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      row.removeEventListener('touchstart', onStart)
      row.removeEventListener('touchmove', onMove)
      row.removeEventListener('touchend', onEnd)
      row.removeEventListener('touchcancel', onEnd)
      row.removeEventListener('scroll', onScroll)
    }
  }, [wants?.length, begin, move, finish])

  // mouse (computer): the same with pointer events
  const isMouse = (e) => e.pointerType === 'mouse' || e.pointerType === 'pen'
  const onPointerDown = (e, index) => {
    if (!isMouse(e) || e.button > 0) return
    begin(index, e.clientX, e.clientY)
  }
  const onPointerMove = (e) => {
    if (!isMouse(e)) return
    const p = press.current
    if (p?.phase === 'drag') rowRef.current?.setPointerCapture?.(e.pointerId)
    move(e.clientX, e.clientY)
  }
  const onPointerUp = (e) => isMouse(e) && finish()

  const shift = (i) => {
    if (!drag || i === drag.index) return 0
    if (drag.index < drag.over && i > drag.index && i <= drag.over) return -WANT_STEP
    if (drag.index > drag.over && i < drag.index && i >= drag.over) return WANT_STEP
    return 0
  }

  return (
    <section className="wantlist">
      <h2 className="section-title">Wantlist{wants?.length ? <span className="count">{wants.length}</span> : null}</h2>
      {error && <p className="muted small pad">Wantlist nicht ladbar: {error}</p>}
      {!error && !wants && <p className="muted small pad">Lädt …</p>}
      {wants && !wants.length && <p className="muted small pad">Wantlist ist leer.</p>}
      {wants?.length > 0 && (
        <div
          ref={rowRef}
          className={'want-row' + (drag ? ' sorting' : '')}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {wants.map((w, i) => (
            <Link
              key={w.discogs_release_id}
              to={`/release/${w.discogs_release_id}`}
              className={'want' + (drag?.index === i ? ' lifted' : '')}
              style={drag ? { transform: `translateX(${drag.index === i ? drag.dx : shift(i)}px)` } : undefined}
              data-index={i}
              draggable={false}
              onPointerDown={(e) => onPointerDown(e, i)}
              onContextMenu={(e) => e.preventDefault()}
              onClick={(e) => justDragged.current && e.preventDefault()}
            >
              {w.cover_url || w.thumb_url ? <img src={w.cover_url || w.thumb_url} alt="" loading="lazy" draggable={false} /> : <span className="want-empty" />}
              <strong>{w.title}</strong>
              <small>{w.artist}</small>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

function OrderCardBody({ order: o }) {
  return (
    <>
      {o.thumb_url || o.cover_url ? <img className="order-cover" src={o.thumb_url || o.cover_url} alt="" loading="lazy" /> : <span className="order-cover empty"><DiscIcon width={28} height={28} /></span>}
      <span className="order-text">
        <strong className="ellipsis">{o.title}</strong>
        <span className="order-artist-row">
          <span className="order-artist ellipsis">{o.artist}</span>
          {o.shop && (
            <span className="order-shop" aria-label={`Bestellt bei ${o.shop}`}>
              <ShopIcon width={12} height={12} /> <span className="ellipsis">{o.shop}</span>
            </span>
          )}
        </span>
      </span>
    </>
  )
}

/** Records ordered but not arrived yet, soonest first. */
function Ordered() {
  const { orders, addOrder, updateOrder, deleteOrder } = useData()
  const navigate = useNavigate()
  const addToCollection = useAddToCollection()
  const [dateFor, setDateFor] = useState(null) // order whose date is being changed
  const [editing, setEditing] = useState(null) // placeholder being added ({}) or edited
  const [arrived, setArrived] = useState(null) // { order, data } while the add form is open
  const [loadingId, setLoadingId] = useState(null)
  const [busy, setBusy] = useState(false)

  const list = sortOrders(orders)

  // A placeholder is not on Discogs yet: look for it in the search; adding the found
  // record to the collection removes the placeholder.
  const findOnDiscogs = (order) => {
    setPendingPlaceholder(order)
    startSearch([order.artist, order.title].filter(Boolean).join(' '))
    navigate('/suche')
  }

  const savePlaceholder = async ({ photoFile, removePhoto, ...fields }) => {
    const old = editing?.cover_url ?? null
    let cover_url = old
    if (photoFile) cover_url = await uploadPhoto(photoFile, 'orders', 800)
    else if (removePhoto) cover_url = null
    const row = { ...fields, cover_url, thumb_url: cover_url }
    if (editing?.id) await updateOrder(editing.id, row)
    else await addOrder(row)
    if (old && old !== cover_url) deletePhoto(old)
    setEditing(null)
  }

  const removePlaceholder = async () => {
    await deleteOrder(editing.id)
    deletePhoto(editing.cover_url)
    setEditing(null)
  }

  const openArrived = async (order) => {
    if (isPlaceholder(order)) return findOnDiscogs(order)
    setLoadingId(order.id)
    try {
      const data = await getReleaseCached(order.discogs_release_id, getRelease)
      setArrived({ order, data })
    } catch (e) {
      alert('Discogs nicht erreichbar: ' + e.message)
    } finally {
      setLoadingId(null)
    }
  }

  // Saving the form adds the record and takes it off this list; cancelling keeps it here.
  const save = async (form) => {
    setBusy(true)
    try {
      const { item, discogsOk } = await addToCollection(arrived.data, form)
      if (!discogsOk) alert('Gespeichert. Hinweis: In deinem Discogs-Konto konnte die Platte nicht eingetragen werden.')
      setArrived(null)
      navigate(`/sammlung/${item.id}`)
    } catch (e) {
      alert('Speichern fehlgeschlagen: ' + e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="ordered">
      <div className="section-head">
        <h2 className="section-title">Bestellte Platten{orders.length > 0 && <span className="count">{orders.length}</span>}</h2>
        <button className="icon-btn" onClick={() => setEditing({})} aria-label="Platte hinzufügen, die noch nicht auf Discogs ist">
          <PlusIcon />
        </button>
      </div>
      {!orders.length && <p className="muted small order-empty">Gerade ist nichts bestellt. Über die Suche kannst du bei einer Platte „Platte bestellt“ antippen.</p>}
      <div className="order-list">
        {list.map((o) => (
          <div key={o.id} className="order-card">
            {isPlaceholder(o) ? (
              <button className="order-main" onClick={() => setEditing(o)}>
                <OrderCardBody order={o} />
              </button>
            ) : (
              <Link to={`/release/${o.discogs_release_id}`} className="order-main">
                <OrderCardBody order={o} />
              </Link>
            )}
            <div className="order-tags">
              <button className={'order-date' + (o.date ? '' : ' empty') + (isDue(o) ? ' due' : '')} onClick={() => setDateFor(o)}>
                {orderDateText(o) ?? '+ Datum eintragen'}
              </button>
            </div>
            <button
              className="order-arrived"
              onClick={() => openArrived(o)}
              disabled={loadingId === o.id}
              aria-label={`${o.title} ist angekommen`}
            >
              {loadingId === o.id ? '…' : <CheckIcon width={22} height={22} />}
            </button>
          </div>
        ))}
      </div>

      <OrderSheet
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.id ? 'Platzhalter bearbeiten' : 'Platte ohne Discogs-Eintrag'}
        order={editing}
        withDetails
        submitLabel={editing?.id ? 'Speichern' : 'Hinzufügen'}
        onSave={savePlaceholder}
        onRemove={editing?.id ? removePlaceholder : undefined}
      >
        {editing?.id ? (
          <button type="button" className="btn ghost block" onClick={() => findOnDiscogs(editing)}>
            Auf Discogs suchen und ersetzen
          </button>
        ) : (
          <p className="muted small">Gibt es die Platte später auf Discogs, tipp auf die Karte und dann auf „Auf Discogs suchen und ersetzen“.</p>
        )}
      </OrderSheet>
      <OrderSheet
        open={!!dateFor}
        onClose={() => setDateFor(null)}
        title="Bestellung ändern"
        order={dateFor}
        onSave={async (dates) => {
          await updateOrder(dateFor.id, dates)
          setDateFor(null)
        }}
      />
      <Sheet open={!!arrived} onClose={() => !busy && setArrived(null)} title="Zur Sammlung hinzufügen" full>
        {arrived && (
          <ItemForm
            defaults={vinylFormatDefaults(arrived.data.release.formats)}
            cover={arrived.order.thumb_url}
            images={fromRelease(arrived.data.release).images}
            submitLabel="Hinzufügen"
            busy={busy}
            onSubmit={save}
          />
        )}
      </Sheet>
    </section>
  )
}

// Records of an album that look different, each once (for the dots on its spine).
function spineDiscs(item) {
  const seen = new Set()
  return discsOf(item).filter(({ size, ...d }) => {
    const key = JSON.stringify(d)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function Spine({ item, label, onClick, tilt }) {
  // the variant at a glance: a small record in its colours and pattern at the bottom
  const dots = item ? spineDiscs(item).slice(0, 3) : []
  return (
    <button
      className={'spine' + (item ? '' : ' empty') + (tilt ? ' tilt' : '')}
      style={item ? { background: item.spine_color ?? '#888', color: textOn(item.spine_color ?? '#888') } : undefined}
      onClick={onClick}
      aria-label={item ? `${label ? label + ': ' : ''}${item.title} – ${item.artist}` : 'Leerer Platz'}
    >
      {item && (
        <>
          <span className="spine-text" style={{ bottom: 8 + dots.length * 18 }}>
            <Marquee vertical speed={22} text={`${item.title} – ${item.artist}`} />
          </span>
          <span className="spine-dots">
            {dots.map((d, i) => (
              <VinylDot key={i} color={d.colors} pattern={d.pattern} cover={d.picture || item.thumb_url} shape={d.shape} size={16} />
            ))}
          </span>
        </>
      )}
    </button>
  )
}

export default function Home() {
  const { profile, items, updateProfile, updateItem } = useData()
  const [edit, setEdit] = useState(null)
  const [picker, setPicker] = useState(null) // 'fav' (favourite album) | 'front' (record in the shelf) | slot index
  const [settings, setSettings] = useState(false)
  const [busy, setBusy] = useState(null)
  const [crop, setCrop] = useState(null) // { field, file }
  const [colorFor, setColorFor] = useState(null) // record whose shelf colour is being chosen
  const [discFor, setDiscFor] = useState(null) // new favourite album with several different records
  const spin = useSpin()

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const fav = profile.fav_album_id ? byId.get(profile.fav_album_id) : null
  // The record shown big in the shelf (any size), separate from the favourite album (12" only).
  // Until one is chosen, the favourite album is shown, like before.
  const front = byId.get(profile.shelf_record_id ?? profile.fav_album_id) ?? null
  // Every album only once in the shelf: the big record is its first spine, so a slot
  // holding it (or an album already further left) is shown as an empty spot.
  const shelf = (() => {
    const seen = new Set(front ? [front.id] : [])
    return Array.from({ length: SHELF_SLOTS }, (_, i) => {
      const it = byId.get(profile.shelf?.[i]) ?? null
      if (!it || seen.has(it.id)) return null
      seen.add(it.id)
      return it
    })
  })()
  const shelfBg = tint(front?.spine_color ?? '#e8a0a0', 0.75)
  // the big record is already in the shelf, so it is not offered for a spine
  const notFront = useCallback((i) => i.id !== front?.id, [front?.id])
  const pageBg = profile.home_bg || DEFAULT_BG
  const showVinyl = profile.fav_display !== 'cover' // the record is the default
  const pageInk = textOn(pageBg)
  const dark = pageInk === '#ffffff'

  // Paint the whole screen (incl. overscroll areas) in the chosen colour while Home is shown.
  useEffect(() => {
    const els = [document.documentElement, document.body]
    els.forEach((el) => (el.style.background = pageBg))
    return () => els.forEach((el) => (el.style.background = ''))
  }, [pageBg])

  const edits = {
    name: { field: 'name', title: 'Name', placeholder: 'z. B. Nikos & Anni' },
    handle: { field: 'handle', title: 'Untertitel', placeholder: 'z. B. @vinylliebe' },
    artist: { field: 'fav_artist', title: 'Lieblingskünstler:in', placeholder: 'z. B. Taylor Swift' },
    song: { field: 'fav_song', title: 'Lieblingssong', placeholder: 'z. B. Best' },
  }
  const openEdit = (key) => {
    setSettings(false)
    const e = edits[key]
    setEdit({ ...e, value: profile[e.field] ?? '' })
  }

  const uploadTo = async (field, file, maxSize) => {
    setBusy(field)
    try {
      const old = profile[field]
      const url = await uploadPhoto(file, field === 'banner_url' ? 'banner' : 'avatar', maxSize)
      await updateProfile({ [field]: url })
      deletePhoto(old)
    } catch (e) {
      alert('Upload fehlgeschlagen: ' + e.message)
    } finally {
      setBusy(null)
    }
  }

  const onPick = async (item) => {
    if (picker === 'fav') {
      await updateProfile({ fav_album_id: item?.id ?? null })
      setPicker(null)
      return // the favourite album only fills its box: no shelf colour needed
    } else if (picker === 'front') {
      try {
        // an album taken from the shelf to be the big record leaves its spot empty
        const slots = Array.from({ length: SHELF_SLOTS }, (_, i) => profile.shelf?.[i] ?? null)
        const patch = { shelf_record_id: item?.id ?? null, fav_disc: null }
        if (item && slots.includes(item.id)) patch.shelf = slots.map((id) => (id === item.id ? null : id))
        await updateProfile(patch)
      } catch (e) {
        alert('Speichern fehlgeschlagen: ' + e.message + '\n\nFalls eine Spalte fehlt: Das SQL-Update in Supabase muss noch ausgeführt werden.')
        return
      }
    } else {
      // an album already elsewhere in the shelf moves here; its old spot stays empty
      const next = Array.from({ length: SHELF_SLOTS }, (_, i) => (item && profile.shelf?.[i] === item.id ? null : profile.shelf?.[i] ?? null))
      next[picker] = item?.id ?? null
      await updateProfile({ shelf: next })
    }
    const wasFront = picker === 'front'
    setPicker(null)
    if (item && wasFront && showVinyl && distinctDiscs(item).length > 0) setDiscFor(item) // first: which record
    else if (item) setColorFor(item) // second step: choose the colour from the cover
  }

  return (
    <div
      className={'page home' + (dark ? ' dark' : '')}
      style={{ '--home-bg': pageBg, '--home-ink': pageInk }}
    >
      <ImageButton className="banner" label="Titelbild ändern" onFile={(f) => setCrop({ field: 'banner_url', file: f })}>
        {profile.banner_url ? <img src={profile.banner_url} alt="" /> : <span className="banner-empty">Titelbild wählen</span>}
        {busy === 'banner_url' && <span className="uploading">Lädt …</span>}
      </ImageButton>

      <section className="profile-card">
        <button className="icon-btn settings-btn" onClick={() => setSettings(true)} aria-label="Einstellungen">
          <GearIcon />
        </button>
        <ImageButton className="avatar" label="Profilbild ändern" onFile={(f) => setCrop({ field: 'avatar_url', file: f })}>
          {profile.avatar_url ? <img src={profile.avatar_url} alt="" /> : <PersonIcon width={48} height={48} />}
          {busy === 'avatar_url' && <span className="uploading">…</span>}
        </ImageButton>
        <button className="profile-name" onClick={() => openEdit('name')}>{profile.name}</button>
        <button className="profile-handle" onClick={() => openEdit('handle')}>{profile.handle}</button>
      </section>

      <section className="favorites" style={profile.fav_icon_color ? { '--fav-icon': profile.fav_icon_color } : undefined}>
        <button onClick={() => openEdit('artist')}>
          <PersonIcon className="fav-icon" />
          <Marquee speed={16} text={profile.fav_artist || 'Künstler:in'} />
        </button>
        <button onClick={() => setPicker('fav')}>
          <DiscIcon className="fav-icon" />
          <Marquee speed={16} text={fav?.title || 'Album'} />
        </button>
        <button onClick={() => openEdit('song')}>
          <NoteIcon className="fav-icon" />
          <Marquee speed={16} text={profile.fav_song || 'Song'} />
        </button>
      </section>

      <h2 className="section-title">
        <Link to="/sammlung">Meine Sammlung <span className="chevron">›</span></Link>
      </h2>

      <section className="shelf" style={{ background: shelfBg }}>
        <button
          className={'shelf-front' + (front && showVinyl ? ' as-vinyl' : '')}
          onClick={() => !(front && showVinyl && spin.wasTurned()) && setPicker('front')}
          aria-label="Platte im Regal"
          {...(front && showVinyl ? { onPointerDown: spin.onPointerDown, onPointerMove: spin.onPointerMove, onPointerUp: spin.onPointerUp, onPointerCancel: spin.onPointerUp } : {})}
        >
          {front && showVinyl ? (
            <VinylDisc item={front} disc={profile.fav_disc ?? 0} />
          ) : front?.cover_url ? (
            <img src={front.cover_url} alt={front.title} />
          ) : (
            <span>Platte wählen</span>
          )}
        </button>
        <div className="shelf-spines">
          {front && <Spine tilt item={front} label="Platte im Regal" onClick={() => setPicker('front')} />}
          {shelf.map((it, i) => (
            <Spine key={i} item={it} onClick={() => setPicker(i)} />
          ))}
        </div>
      </section>

      <Wantlist />

      <Ordered />

      {crop && (
        <ImageCropper
          file={crop.file}
          aspect={crop.field === 'banner_url' ? 3.125 : 1}
          round={crop.field === 'avatar_url'}
          maxSize={crop.field === 'banner_url' ? 1600 : 600}
          title={crop.field === 'banner_url' ? 'Titelbild' : 'Profilbild'}
          onCancel={() => setCrop(null)}
          onDone={(blob) => {
            const { field } = crop
            setCrop(null)
            uploadTo(field, blob, field === 'banner_url' ? 1600 : 600)
          }}
        />
      )}

      <Sheet open={!!discFor} onClose={() => { setColorFor(discFor); setDiscFor(null) }} title="Welche Platte zeigen?">
        <p className="muted small">Das Album hat mehrere Platten. Welche soll im Regal liegen?</p>
        {discFor && (
          <DiscChoice
            item={discFor}
            value={null}
            onChange={async (i) => {
              try {
                await updateProfile({ fav_disc: i })
              } catch (e) {
                alert('Speichern fehlgeschlagen: ' + e.message + '\n\nFalls eine Spalte fehlt: Das SQL-Update in Supabase muss noch ausgeführt werden.')
              }
              setColorFor(discFor)
              setDiscFor(null)
            }}
          />
        )}
      </Sheet>

      <SpineColorSheet
        item={colorFor}
        onClose={() => setColorFor(null)}
        onSave={async (color) => {
          try {
            if (color !== colorFor.spine_color) await updateItem(colorFor.id, { spine_color: color })
            setColorFor(null)
          } catch (e) {
            alert('Speichern fehlgeschlagen: ' + e.message)
          }
        }}
      />

      <TextSheet
        key={edit?.field}
        edit={edit}
        onClose={() => setEdit(null)}
        onSave={async (v) => {
          const required = edit.field === 'name' || edit.field === 'handle'
          if (!(required && !v)) await updateProfile({ [edit.field]: v || null })
          setEdit(null)
        }}
      />
      <ItemPicker
        open={picker !== null}
        title={picker === 'fav' ? 'Lieblingsalbum wählen' : picker === 'front' ? 'Platte fürs Regal wählen' : 'Rücken fürs Regal wählen'}
        filter={picker === 'fav' ? is12Inch : typeof picker === 'number' && front ? notFront : undefined}
        hint={picker === 'fav' ? 'Nur 12-Zoll-Platten. Die große Platte im Regal wählst du separat, indem du auf sie tippst.' : undefined}
        allowClear={picker !== null && picker !== 'front'}
        onClose={() => setPicker(null)}
        onPick={onPick}
      />
      <Settings open={settings} onClose={() => setSettings(false)} onEdit={openEdit} />
    </div>
  )
}
