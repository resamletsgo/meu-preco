import { ARTIFACT } from '../lib/env'
import { askConfirm, askText } from './Dialog'
import { useRef, useState } from 'react'
import { addMarket, countPricesByMarket, deleteMarket, exportBackup, importBackup, renameMarket } from '../lib/db'
import type { Market } from '../lib/types'
import { CloudSync } from './CloudSync'

interface Props {
  markets: Market[]
  currentMarketId?: string
  onSelect(id: string): void
  onChanged(): Promise<unknown>
}

export function MarketsView({ markets, currentMarketId, onSelect, onChanged }: Props) {
  const [name, setName] = useState('')
  const [msg, setMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const doExport = async () => {
    const data = await exportBackup()
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `meu-preco-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  // Onde downloads são bloqueados (versão de teste no Claude), copia o backup.
  const doCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(await exportBackup()))
      setMsg('Backup copiado. Cole em um arquivo .json para guardar.')
    } catch {
      setMsg('Não foi possível copiar.')
    }
  }

  const doImport = async (file: File | undefined) => {
    if (!file) return
    try {
      const r = await importBackup(JSON.parse(await file.text()))
      await onChanged()
      setMsg(`Backup importado: ${r.markets} mercados, ${r.products} produtos, ${r.prices} preços.`)
    } catch (e) {
      setMsg((e as Error).message || 'Não foi possível importar o arquivo.')
    }
  }

  return (
    <section>
      <form
        className="card manual"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!name.trim()) return
          const m = await addMarket(name)
          setName('')
          await onChanged()
          onSelect(m.id)
        }}
      >
        <input placeholder="Nome do novo mercado" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit">Adicionar</button>
      </form>

      {markets.length === 0 ? (
        <p className="muted center">Nenhum mercado cadastrado.</p>
      ) : (
        <ul className="list card">
          {markets.map((m) => (
            <li key={m.id}>
              <span>
                {m.name}
                {m.id === currentMarketId && <span className="tag">atual</span>}
              </span>
              <span className="row-end">
                {m.id !== currentMarketId && (
                  <button className="link" onClick={() => onSelect(m.id)}>
                    Estou aqui
                  </button>
                )}
                <button
                  className="icon"
                  aria-label="Renomear"
                  onClick={async () => {
                    const n = await askText('Novo nome do mercado', m.name)
                    if (n) {
                      await renameMarket(m.id, n)
                      await onChanged()
                    }
                  }}
                >
                  ✎
                </button>
                <button
                  className="icon"
                  aria-label="Apagar"
                  onClick={async () => {
                    const n = await countPricesByMarket(m.id)
                    const ok = await askConfirm(
                      n
                        ? `Apagar "${m.name}" e os ${n} preços registrados nele?`
                        : `Apagar "${m.name}"?`,
                    )
                    if (ok) {
                      await deleteMarket(m.id)
                      await onChanged()
                    }
                  }}
                >
                  ✕
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {!ARTIFACT && <CloudSync onChanged={onChanged} />}

      <div className="card">
        <h2>Backup</h2>
        <p className="muted small">
          Exporte um arquivo de vez em quando como cópia extra
          {ARTIFACT ? ' (nesta versão de teste os dados ficam só aqui)' : ''}.
        </p>
        <div className="row">
          {!ARTIFACT && (
            <button className="secondary" onClick={doExport}>
              Exportar
            </button>
          )}
          <button className="secondary" onClick={doCopy}>
            Copiar
          </button>
          <button className="secondary" onClick={() => fileRef.current?.click()}>
            Importar
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              doImport(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>
        {msg && <p className="ok">{msg}</p>}
      </div>
    </section>
  )
}
