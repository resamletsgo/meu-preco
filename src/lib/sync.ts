/**
 * Sincronização com o banco na nuvem (função /api/sync na Vercel).
 *
 * O app grava tudo primeiro no IndexedDB (funciona sem internet) e cada
 * alteração entra numa fila. Quando há internet, a fila sobe para a nuvem e o
 * que mudou em outros aparelhos desce. Na primeira conexão, tudo o que já
 * existe no aparelho entra na fila. O login é com a conta Google.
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
  /** Sessão devolvida pela nuvem depois do login com o Google. */
  session?: string
  email?: string
  name?: string
  /** Senha da versão anterior (antes do login com Google), mandada uma vez no login. */
  password?: string
  /** Último número de sequência recebido da nuvem. */
  cursor: number
  lastSyncAt?: number
}

export interface SyncStatus {
  /** Já leu a configuração salva (antes disso não dá para saber se está logado). */
  ready: boolean
  connected: boolean
  running: boolean
  email?: string
  lastSyncAt?: number
  pending: number
  error?: string
  /** O aparelho usava a senha antiga e precisa entrar com o Google. */
  needsLogin?: boolean
}

let status: SyncStatus = { ready: false, connected: false, running: false, pending: 0 }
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

async function post<T>(body: unknown): Promise<T> {
  let res: Response
  try {
    res = await endpoint.fetch(endpoint.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new SyncError('Sem conexão com a internet. Os dados ficam no aparelho e sobem depois.', 'offline')
  }
  const type = res.headers.get('content-type') ?? ''
  if (!type.includes('application/json')) {
    throw new SyncError('A nuvem só funciona no app publicado na Vercel.', 'no-api')
  }
  const out = await res.json()
  if (!res.ok) throw new SyncError(out?.error || `Erro ${res.status} na nuvem.`, out?.code)
  return out as T
}

function call(session: string, since: number, changes: RemoteChange[]) {
  return post<{ changes: RemoteChange[]; cursor: number; more: boolean }>({ session, since, changes })
}

/** Client ID do Google configurado na Vercel (null se faltar configurar). */
export async function getGoogleClientId(): Promise<string | null> {
  let res: Response
  try {
    res = await endpoint.fetch(endpoint.url)
  } catch {
    throw new SyncError('Sem conexão com a internet.', 'offline')
  }
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) {
    throw new SyncError('A nuvem só funciona no app publicado na Vercel.', 'no-api')
  }
  return ((await res.json()) as { googleClientId?: string | null }).googleClientId ?? null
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
    const res = await call(cfg.session!, cfg.cursor, changes)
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
        if (!cfg?.session) return
        emit({ running: true })
        try {
          await runSync(cfg)
        } catch (e) {
          const err = e as SyncError
          if (err.code === 'no-session') {
            // Sessão apagada na nuvem: pede login de novo (a fila continua guardada).
            await setMeta(CONFIG_KEY, { ...cfg, session: undefined })
            emit({ connected: false, needsLogin: true })
          }
          emit({ error: err.message, pending: await countOutbox() })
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
 * Entra com a conta Google (ID token do botão do Google) e liga este aparelho
 * à nuvem. Tudo o que já está no aparelho sobe. Se o aparelho usava a senha
 * antiga, ela vai junto uma vez para os dados antigos da nuvem passarem para
 * a conta Google. Devolve quantos registros antigos foram passados.
 */
export async function loginWithGoogle(idToken: string): Promise<number> {
  const old = await getMeta<SyncConfig>(CONFIG_KEY)
  const r = await post<{ session: string; email?: string; name?: string; claimed: number }>({
    action: 'login',
    idToken,
    legacyPassword: old?.password,
  })
  await enqueueEverything()
  await setMeta(CONFIG_KEY, { session: r.session, email: r.email, name: r.name, cursor: 0 } satisfies SyncConfig)
  emit({ connected: true, needsLogin: false, email: r.email, error: undefined, pending: await countOutbox() })
  await syncNow()
  if (status.error) throw new Error(status.error)
  return r.claimed
}

/** Sai da conta neste aparelho (os dados continuam no aparelho e na nuvem). */
export async function logout() {
  const cfg = await getMeta<SyncConfig>(CONFIG_KEY)
  await setMeta(CONFIG_KEY, undefined)
  emit({ connected: false, needsLogin: false, email: undefined, error: undefined, lastSyncAt: undefined })
  if (cfg?.session) await post({ action: 'logout', session: cfg.session }).catch(() => undefined)
}

let started = false
/** Começa a sincronizar sozinho: ao abrir, ao alterar algo, ao voltar a internet. */
export async function startSync() {
  if (started) return
  started = true
  setChangeListener(schedule)
  const cfg = await getMeta<SyncConfig>(CONFIG_KEY)
  emit({
    ready: true,
    connected: !!cfg?.session,
    needsLogin: !!cfg && !cfg.session,
    email: cfg?.email,
    lastSyncAt: cfg?.lastSyncAt,
    pending: await countOutbox(),
  })
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => void syncNow())
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncNow()
    })
  }
  if (cfg?.session) await syncNow()
}

/** Só para testes. */
export function _resetSyncForTests() {
  started = false
  status = { ready: false, connected: false, running: false, pending: 0 }
  listeners.clear()
  dataListeners.clear()
  setChangeListener(undefined)
}
