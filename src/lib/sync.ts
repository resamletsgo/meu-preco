/**
 * Sincronização com o banco na nuvem (função /api/sync na Vercel).
 *
 * O app grava tudo primeiro no IndexedDB (funciona sem internet) e cada
 * alteração entra numa fila. Quando há internet, a fila sobe para a nuvem e o
 * que mudou em outros aparelhos desce. Na primeira conexão, tudo o que já
 * existe no aparelho entra na fila.
 */
import {
  applyRemote,
  clearOutbox,
  countOutbox,
  enqueueEverything,
  getMeta,
  getRecord,
  readOutbox,
  setChangeListener,
  setMeta,
  type RemoteChange,
} from './db'

const CONFIG_KEY = 'sync'
const BATCH = 200
const DEBOUNCE_MS = 2000

interface SyncConfig {
  password: string
  /** Último número de sequência recebido da nuvem. */
  cursor: number
  lastSyncAt?: number
}

export interface SyncStatus {
  connected: boolean
  running: boolean
  lastSyncAt?: number
  pending: number
  error?: string
}

let status: SyncStatus = { connected: false, running: false, pending: 0 }
const listeners = new Set<(s: SyncStatus) => void>()
const dataListeners = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
let running: Promise<void> | undefined
let again = false

/** Endereço da função. Trocável nos testes. */
export const endpoint = { url: '/api/sync', fetch: (...a: Parameters<typeof fetch>) => fetch(...a) }

function emit(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch }
  for (const l of listeners) l(status)
}

export function getSyncStatus() {
  return status
}

export function onSyncStatus(fn: (s: SyncStatus) => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** Avisa quando chegaram dados de outro aparelho (para recarregar as telas). */
export function onRemoteData(fn: () => void) {
  dataListeners.add(fn)
  return () => void dataListeners.delete(fn)
}

class SyncError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

async function call(password: string, since: number, changes: RemoteChange[]) {
  let res: Response
  try {
    res = await endpoint.fetch(endpoint.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password, since, changes }),
    })
  } catch {
    throw new SyncError('Sem conexão com a internet. Os dados ficam no aparelho e sobem depois.', 'offline')
  }
  const type = res.headers.get('content-type') ?? ''
  if (!type.includes('application/json')) {
    throw new SyncError('A nuvem só funciona no app publicado na Vercel.', 'no-api')
  }
  const body = await res.json()
  if (!res.ok) throw new SyncError(body?.error || `Erro ${res.status} na nuvem.`, body?.code)
  return body as { changes: RemoteChange[]; cursor: number; more: boolean }
}

async function runSync(cfg: SyncConfig) {
  let received = 0
  for (let round = 0; round < 1000; round++) {
    const queued = await readOutbox(BATCH)
    const changes: RemoteChange[] = []
    for (const e of queued) {
      const data = await getRecord(e.kind, e.id)
      changes.push({ kind: e.kind, id: e.id, data: data ?? null, deleted: data === undefined, updatedAt: e.updatedAt })
    }
    const res = await call(cfg.password, cfg.cursor, changes)
    await clearOutbox(queued)
    received += await applyRemote(res.changes)
    cfg = { ...cfg, cursor: res.cursor }
    await setMeta(CONFIG_KEY, cfg)
    emit({ pending: await countOutbox() })
    if (!res.more && queued.length < BATCH) break
  }
  cfg = { ...cfg, lastSyncAt: Date.now() }
  await setMeta(CONFIG_KEY, cfg)
  emit({ lastSyncAt: cfg.lastSyncAt, error: undefined })
  if (received) for (const l of dataListeners) l()
}

/** Sincroniza agora (se já estiver sincronizando, roda de novo no fim). */
export function syncNow(): Promise<void> {
  if (timer) clearTimeout(timer)
  timer = undefined
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    try {
      do {
        again = false
        const cfg = await getMeta<SyncConfig>(CONFIG_KEY)
        if (!cfg) return
        emit({ running: true })
        try {
          await runSync(cfg)
        } catch (e) {
          emit({ error: (e as Error).message, pending: await countOutbox() })
          return
        }
      } while (again)
    } finally {
      running = undefined
      emit({ running: false })
    }
  })()
  return running
}

function schedule() {
  if (!status.connected) return
  void countOutbox().then((pending) => emit({ pending }))
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void syncNow(), DEBOUNCE_MS)
}

/**
 * Liga este aparelho à nuvem com a senha. Na primeira vez em qualquer
 * aparelho, a senha escolhida vira a senha do banco.
 */
export async function connect(password: string) {
  // Confere a senha antes de guardar.
  await call(password, Number.MAX_SAFE_INTEGER, [])
  await enqueueEverything()
  await setMeta(CONFIG_KEY, { password, cursor: 0 } satisfies SyncConfig)
  emit({ connected: true, error: undefined, pending: await countOutbox() })
  await syncNow()
  if (status.error) throw new Error(status.error)
}

/** Desliga este aparelho da nuvem (os dados continuam no aparelho e na nuvem). */
export async function disconnect() {
  await setMeta(CONFIG_KEY, undefined)
  emit({ connected: false, error: undefined, lastSyncAt: undefined })
}

let started = false
/** Começa a sincronizar sozinho: ao abrir, ao alterar algo, ao voltar a internet. */
export async function startSync() {
  if (started) return
  started = true
  setChangeListener(schedule)
  const cfg = await getMeta<SyncConfig>(CONFIG_KEY)
  emit({ connected: !!cfg, lastSyncAt: cfg?.lastSyncAt, pending: await countOutbox() })
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => void syncNow())
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncNow()
    })
  }
  if (cfg) await syncNow()
}

/** Só para testes. */
export function _resetSyncForTests() {
  started = false
  status = { connected: false, running: false, pending: 0 }
  listeners.clear()
  dataListeners.clear()
  setChangeListener(undefined)
}
