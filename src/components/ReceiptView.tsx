import { useRef, useState } from 'react'
import { ARTIFACT } from '../lib/env'
import type { Receipt } from '../lib/receipt'
import type { Market } from '../lib/types'
import { ReceiptReview } from './ReceiptReview'

interface Props {
  markets: Market[]
  currentMarketId?: string
  onCreateMarket(name: string): Promise<Market>
  onMarketsChanged(): Promise<unknown>
  onOpenProduct(barcode: string): void
}

type Step =
  | { kind: 'capture'; error?: string }
  | { kind: 'loading'; message: string }
  | { kind: 'review'; receipt: Receipt }

export function ReceiptView(props: Props) {
  const [step, setStep] = useState<Step>({ kind: 'capture' })
  // Cada leitura ganha um número: se a pessoa cancelar, o resultado da leitura antiga é ignorado.
  const run = useRef(0)

  const readPhoto = async (photo: File | undefined) => {
    if (!photo) return
    const id = ++run.current
    setStep({ kind: 'loading', message: 'Preparando a leitura…' })
    try {
      // O leitor é grande: só é baixado quando alguém lê um cupom (e nunca na versão de teste).
      if (import.meta.env.MODE === 'artifact') throw new Error('indisponível na versão de teste')
      const { readReceiptPhoto } = await import('../lib/receiptOcr')
      const receipt = await readReceiptPhoto(photo, (message) => {
        if (run.current === id) setStep({ kind: 'loading', message })
      })
      if (run.current !== id) return
      if (!receipt.items.length) {
        setStep({
          kind: 'capture',
          error:
            'Não encontrei os itens na foto. Tire a foto bem de frente, com boa luz, o papel esticado e a parte dos itens inteira.',
        })
        return
      }
      setStep({ kind: 'review', receipt })
    } catch (e) {
      console.error(e)
      if (run.current === id) {
        setStep({
          kind: 'capture',
          error: 'Não foi possível ler a foto. Na primeira vez é preciso internet para baixar o leitor.',
        })
      }
    }
  }

  if (step.kind === 'review') {
    return (
      <ReceiptReview
        receipt={step.receipt}
        {...props}
        onRestart={() => setStep({ kind: 'capture' })}
      />
    )
  }

  if (step.kind === 'loading') {
    return (
      <section className="receipt">
        <div className="card center">
          <p>{step.message}</p>
          <progress style={{ width: '100%' }} />
          <button
            className="secondary"
            onClick={() => {
              run.current++
              setStep({ kind: 'capture' })
            }}
          >
            Cancelar
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="receipt scan">
      <p className="hint">
        Tire uma <strong>foto do cupom fiscal</strong>. O app lê o código de barras, o nome e o preço de cada item, e o
        mercado. Você confere tudo antes de salvar.
      </p>

      {ARTIFACT && (
        <p className="notice">Nesta versão de teste a leitura do cupom não funciona. Use o app publicado.</p>
      )}

      {step.error && <p className="verdict worse">{step.error}</p>}

      <label className="button-like primary">
        🧾 Tirar foto do cupom
        <input
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          disabled={ARTIFACT}
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            readPhoto(f)
          }}
        />
      </label>
      <label className="button-like">
        🖼️ Escolher foto da galeria
        <input
          type="file"
          accept="image/*"
          hidden
          disabled={ARTIFACT}
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            readPhoto(f)
          }}
        />
      </label>

      <p className="muted small">
        Dicas: estique o papel, fotografe de frente e deixe as colunas Código, Descrição, Qtde, Vl.Unit e Vl.Total
        inteiras na foto. A foto só é usada para a leitura e não fica salva. Na primeira vez o app baixa o leitor (uns 25
        MB); depois funciona até sem internet.
      </p>
    </section>
  )
}
