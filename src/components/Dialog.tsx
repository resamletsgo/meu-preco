import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

/**
 * Diálogos do próprio app, no lugar de prompt()/confirm() do navegador
 * (que ficam feios no celular e são bloqueados em alguns lugares).
 */

type Request = { id: number } & (
  | { kind: 'text'; title: string; initial: string; placeholder?: string; resolve(v: string | null): void }
  | { kind: 'confirm'; title: string; confirmLabel: string; resolve(v: boolean): void }
)

let current: Request | null = null
let nextId = 1
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

type NewRequest = Request extends infer R ? (R extends Request ? Omit<R, 'id'> : never) : never

function open(req: NewRequest) {
  current = { ...req, id: nextId++ } as Request
  emit()
}

function close() {
  current = null
  emit()
}

export function askText(title: string, initial = '', placeholder?: string): Promise<string | null> {
  return new Promise((resolve) => open({ kind: 'text', title, initial, placeholder, resolve }))
}

export function askConfirm(title: string, confirmLabel = 'Apagar'): Promise<boolean> {
  return new Promise((resolve) => open({ kind: 'confirm', title, confirmLabel, resolve }))
}

export function DialogHost() {
  const req = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current,
  )
  if (!req) return null
  return <DialogView key={req.id} req={req} />
}

function DialogView({ req }: { req: Request }) {
  const [value, setValue] = useState(req.kind === 'text' ? req.initial : '')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const cancel = () => {
    close()
    if (req.kind === 'text') req.resolve(null)
    else req.resolve(false)
  }

  const ok = () => {
    close()
    if (req.kind === 'text') req.resolve(value.trim() || null)
    else req.resolve(true)
  }

  return (
    <div className="dialog-backdrop" onClick={cancel}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          ok()
        }}
      >
        <p className="dialog-title">{req.title}</p>
        {req.kind === 'text' && (
          <input
            ref={inputRef}
            value={value}
            placeholder={req.placeholder}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        <div className="row">
          <button type="button" className="secondary" onClick={cancel}>
            Cancelar
          </button>
          <button
            type="submit"
            className={req.kind === 'confirm' ? 'danger' : ''}
            disabled={req.kind === 'text' && !value.trim()}
          >
            {req.kind === 'text' ? 'OK' : req.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  )
}
