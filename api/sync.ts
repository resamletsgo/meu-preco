/**
 * Função da Vercel: guarda os dados do app num banco Postgres (Neon) para não
 * perder nada e para usar em mais de um aparelho.
 *
 * O app continua funcionando offline com o IndexedDB. Quando tem internet,
 * chama POST /api/sync com as alterações locais ("push") e recebe as
 * alterações que a nuvem tem desde a última vez ("pull"). Cada registro
 * (mercado, produto, preço, cupom) é guardado inteiro em JSON; vale a versão
 * alterada por último.
 *
 * Proteção: uma senha. A primeira senha usada fica guardada (só o hash) e as
 * próximas chamadas precisam dela.
 *
 * Configuração: a Vercel cria DATABASE_URL ao ligar o Neon em Storage.
 */
import { neon } from '@neondatabase/serverless'

export type Query = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

const KINDS = new Set(['markets', 'products', 'prices', 'receipts'])
export const MAX_PUSH = 500
export const PAGE = 1000

export interface Change {
  kind: string
  id: string
  data: unknown
  deleted: boolean
  updatedAt: number
}

export class HttpError extends Error {
  status: number
  code?: string
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export async function ensureSchema(q: Query) {
  await q(`create table if not exists meu_preco_meta (key text primary key, value text not null)`)
  await q(`create sequence if not exists meu_preco_seq`)
  await q(`create table if not exists meu_preco_records (
    kind text not null,
    id text not null,
    data jsonb,
    deleted boolean not null default false,
    updated_at bigint not null,
    seq bigint not null,
    primary key (kind, id)
  )`)
  await q(`create index if not exists meu_preco_records_seq on meu_preco_records (seq)`)
}

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

/** PBKDF2 (Web Crypto, funciona na Vercel e nos testes). Guarda "sal:hash". */
async function hashPassword(password: string, salt = hex(crypto.getRandomValues(new Uint8Array(16)))) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 210_000 },
    key,
    256,
  )
  return `${salt}:${hex(bits)}`
}

async function checkPassword(password: string, stored: string) {
  const [salt, want = ''] = stored.split(':')
  const got = (await hashPassword(password, salt)).split(':')[1]
  let diff = got.length ^ want.length
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ (want.charCodeAt(i) || 0)
  return diff === 0
}

/** Confere a senha. Se ainda não existe nenhuma, a primeira usada vira a senha. */
async function authorize(q: Query, password: unknown) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 200) {
    throw new HttpError(401, 'A senha precisa ter pelo menos 6 caracteres.', 'bad-password')
  }
  let rows = await q(`select value from meu_preco_meta where key = 'password'`)
  if (!rows.length) {
    await q(`insert into meu_preco_meta (key, value) values ('password', $1) on conflict (key) do nothing`, [
      await hashPassword(password),
    ])
    rows = await q(`select value from meu_preco_meta where key = 'password'`)
  }
  if (!(await checkPassword(password, String(rows[0].value)))) {
    throw new HttpError(401, 'Senha errada.', 'bad-password')
  }
}

function parseChanges(raw: unknown): Change[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_PUSH) throw new HttpError(400, 'Lista de alterações inválida.')
  return raw.map((c) => {
    const ok =
      c &&
      typeof c === 'object' &&
      KINDS.has(c.kind) &&
      typeof c.id === 'string' &&
      c.id.length > 0 &&
      c.id.length <= 300 &&
      typeof c.deleted === 'boolean' &&
      Number.isSafeInteger(c.updatedAt) &&
      (c.deleted || (c.data && typeof c.data === 'object' && !Array.isArray(c.data)))
    if (!ok) throw new HttpError(400, 'Alteração inválida.')
    return { kind: c.kind, id: c.id, data: c.deleted ? null : c.data, deleted: c.deleted, updatedAt: c.updatedAt }
  })
}

export async function handleSync(q: Query, body: unknown) {
  const b = (body ?? {}) as { password?: unknown; since?: unknown; changes?: unknown }
  const since = Number.isSafeInteger(b.since) && (b.since as number) >= 0 ? (b.since as number) : 0
  const changes = parseChanges(b.changes)

  await ensureSchema(q)
  await authorize(q, b.password)

  if (changes.length) {
    // Grava cada registro só se a versão enviada for a mais recente.
    await q(
      `insert into meu_preco_records (kind, id, data, deleted, updated_at, seq)
       select x.kind, x.id, x.data, x.deleted, x."updatedAt", nextval('meu_preco_seq')
       from jsonb_to_recordset($1::jsonb) as x(kind text, id text, data jsonb, deleted boolean, "updatedAt" bigint)
       on conflict (kind, id) do update
         set data = excluded.data, deleted = excluded.deleted, updated_at = excluded.updated_at, seq = excluded.seq
         where excluded.updated_at >= meu_preco_records.updated_at`,
      [JSON.stringify(changes)],
    )
  }

  const rows = await q(
    `select kind, id, data, deleted, updated_at, seq from meu_preco_records where seq > $1 order by seq limit ${PAGE}`,
    [since],
  )
  const out: Change[] = rows.map((r) => ({
    kind: String(r.kind),
    id: String(r.id),
    data: r.data ?? null,
    deleted: Boolean(r.deleted),
    updatedAt: Number(r.updated_at),
  }))
  const cursor = rows.length ? Number(rows[rows.length - 1].seq) : since
  return { changes: out, cursor, more: rows.length === PAGE }
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

type Env = Record<string, string | undefined>
export function databaseUrl(env: Env = (globalThis as { process?: { env: Env } }).process?.env ?? {}) {
  return env.DATABASE_URL || env.POSTGRES_URL || env.NEON_DATABASE_URL
}

export async function POST(request: Request): Promise<Response> {
  const url = databaseUrl()
  if (!url) {
    return json(503, {
      error: 'O banco na nuvem ainda não foi ligado na Vercel (Storage → Neon).',
      code: 'no-db',
    })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json(400, { error: 'Pedido inválido.' })
  }
  const sql = neon(url)
  const q: Query = (text, params) => sql.query(text, params ?? []) as Promise<Record<string, unknown>[]>
  try {
    return json(200, await handleSync(q, body))
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message, code: e.code })
    console.error(e)
    return json(500, { error: 'Erro no banco na nuvem.' })
  }
}

export const config = { maxDuration: 30 }
