import type { Market } from '../lib/types'

interface Props {
  markets: Market[]
  currentMarketId?: string
  onChange(id: string | undefined): void
  onCreate(name: string): Promise<Market>
}

const NEW = '__novo__'

export function MarketBar({ markets, currentMarketId, onChange, onCreate }: Props) {
  return (
    <label className="marketbar">
      <span>Estou no:</span>
      <select
        value={currentMarketId ?? ''}
        onChange={async (e) => {
          const v = e.target.value
          if (v === NEW) {
            const name = prompt('Nome do mercado (ex.: Atacadão Centro)')?.trim()
            if (name) await onCreate(name)
            return
          }
          onChange(v || undefined)
        }}
      >
        <option value="">Escolha o mercado…</option>
        {markets.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
        <option value={NEW}>+ Novo mercado…</option>
      </select>
    </label>
  )
}
