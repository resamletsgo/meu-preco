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
 * Login: com a conta Google. O app manda o "ID token" do Google, esta função
 * confere a assinatura com as chaves públicas do Google e devolve uma sessão
 * própria (válida até sair). Os dados ficam separados por conta Google.
 *
 * Os dados da versão anterior (protegida por senha) passam para a conta Google
 * no primeiro login feito com a senha antiga (o app manda sozinho, se o
 * aparelho já estava conectado).
 *
 * Configuração (Vercel → Settings → Environment Variables):
 * - DATABASE_URL: criada sozinha ao ligar o Neon em Storage.
 * - GOOGLE_CLIENT_ID: ID do cliente OAuth (tipo "Aplicativo da Web").
 * - ALLOWED_EMAILS (opcional): e-mails que podem entrar, separados por vírgula.
 */
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

export type Query = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

const KINDS = new Set(['markets', 'products', 'prices', 'receipts', 'lists', 'listItems', 'purchases'])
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
  // Tabela da versão com senha (um dono só). Fica guardada; é copiada para a
  // conta Google no primeiro login com a senha.
  await q(`create table if not exists meu_preco_records (
    kind text not null,
    id text not null,
    data jsonb,
    deleted boolean not null default false,
    updated_at bigint not null,
    seq bigint not null,
    primary key (kind, id)
  )`)
  await q(`create table if not exists meu_preco_data (
    owner text not null,
    kind text not null,
    id text not null,
    data jsonb,
    deleted boolean not null default false,
    updated_at bigint not null,
    seq bigint not null,
    primary key (owner, kind, id)
  )`)
  await q(`create index if not exists meu_preco_data_seq on meu_preco_data (owner, seq)`)
  await q(`create table if not exists meu_preco_sessions (
    token_hash text primary key,
    owner text not null,
    email text,
    created_at bigint not null
  )`)
}

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

/** PBKDF2 (Web Crypto, funciona na Vercel e nos testes). Guarda "sal:hash". */
export async function hashPassword(password: string, salt = hex(crypto.getRandomValues(new Uint8Array(16)))) {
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

export interface GoogleUser {
  sub: string
  email?: string
  name?: string
}

export type VerifyIdToken = (idToken: string) => Promise<GoogleUser>

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined

/** Confere o ID token do Google (assinatura, emissor, validade e o nosso client ID). */
export function googleVerifier(clientId: string): VerifyIdToken {
  return async (idToken) => {
    jwks ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
    const { payload } = await jwtVerify(idToken, jwks, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: clientId,
    })
    if (!payload.sub) throw new Error('sem sub')
    if (payload.email && payload.email_verified === false) throw new Error('e-mail não verificado')
    return { sub: payload.sub, email: payload.email as string | undefined, name: payload.name as string | undefined }
  }
}

async function sha256(text: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

/**
 * Passa os dados da versão com senha para esta conta, uma vez só e só com a
 * senha certa. Devolve quantos registros foram copiados.
 */
async function claimLegacy(q: Query, owner: string, password: unknown): Promise<number> {
  if (typeof password !== 'string' || !password) return 0
  const [pw] = await q(`select value from meu_preco_meta where key = 'password'`)
  if (!pw || !(await checkPassword(password, String(pw.value)))) return 0
  const taken = await q(
    `insert into meu_preco_meta (key, value) values ('legacy_owner', $1) on conflict (key) do nothing returning value`,
    [owner],
  )
  if (!taken.length) return 0
  const rows = await q(
    `insert into meu_preco_data (owner, kind, id, data, deleted, updated_at, seq)
     select $1, kind, id, data, deleted, updated_at, nextval('meu_preco_seq') from meu_preco_records
     on conflict (owner, kind, id) do nothing
     returning id`,
    [owner],
  )
  return rows.length
}

export interface LoginOptions {
  verify: VerifyIdToken
  allowedEmails?: string[]
}

export async function handleLogin(q: Query, body: unknown, opts: LoginOptions) {
  const b = (body ?? {}) as { idToken?: unknown; legacyPassword?: unknown }
  if (typeof b.idToken !== 'string' || b.idToken.length > 5000) throw new HttpError(400, 'Login inválido.')
  let user: GoogleUser
  try {
    user = await opts.verify(b.idToken)
  } catch {
    throw new HttpError(401, 'Não consegui confirmar o login com o Google. Tente de novo.', 'bad-login')
  }
  const allowed = opts.allowedEmails?.filter(Boolean) ?? []
  if (allowed.length && !allowed.includes((user.email ?? '').toLowerCase())) {
    throw new HttpError(403, 'Esta conta Google não tem acesso a este app.', 'not-allowed')
  }
  await ensureSchema(q)
  const owner = `google:${user.sub}`
  const claimed = await claimLegacy(q, owner, b.legacyPassword)
  const session = hex(crypto.getRandomValues(new Uint8Array(32)))
  await q(`insert into meu_preco_sessions (token_hash, owner, email, created_at) values ($1, $2, $3, $4)`, [
    await sha256(session),
    owner,
    user.email ?? null,
    Date.now(),
  ])
  return { session, email: user.email, name: user.name, claimed }
}

async function authorize(q: Query, session: unknown): Promise<string> {
  if (typeof session !== 'string' || session.length !== 64) {
    throw new HttpError(401, 'Entre com o Google para sincronizar.', 'no-session')
  }
  const [row] = await q(`select owner from meu_preco_sessions where token_hash = $1`, [await sha256(session)])
  if (!row) throw new HttpError(401, 'Sua sessão expirou. Entre com o Google de novo.', 'no-session')
  return String(row.owner)
}

export async function handleLogout(q: Query, body: unknown) {
  const session = (body as { session?: unknown })?.session
  if (typeof session === 'string') {
    await ensureSchema(q)
    await q(`delete from meu_preco_sessions where token_hash = $1`, [await sha256(session)])
  }
  return { ok: true }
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
  const b = (body ?? {}) as { session?: unknown; since?: unknown; changes?: unknown }
  const since = Number.isSafeInteger(b.since) && (b.since as number) >= 0 ? (b.since as number) : 0
  const changes = parseChanges(b.changes)

  await ensureSchema(q)
  const owner = await authorize(q, b.session)

  if (changes.length) {
    // Grava cada registro só se a versão enviada for a mais recente.
    await q(
      `insert into meu_preco_data (owner, kind, id, data, deleted, updated_at, seq)
       select $2, x.kind, x.id, x.data, x.deleted, x."updatedAt", nextval('meu_preco_seq')
       from jsonb_to_recordset($1::jsonb) as x(kind text, id text, data jsonb, deleted boolean, "updatedAt" bigint)
       on conflict (owner, kind, id) do update
         set data = excluded.data, deleted = excluded.deleted, updated_at = excluded.updated_at, seq = excluded.seq
         where excluded.updated_at >= meu_preco_data.updated_at`,
      [JSON.stringify(changes), owner],
    )
  }

  const rows = await q(
    `select kind, id, data, deleted, updated_at, seq from meu_preco_data
     where owner = $1 and seq > $2 order by seq limit ${PAGE}`,
    [owner, since],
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

/**
 * Só aceita algo com cara de ID do cliente OAuth. Evita publicar por engano
 * outra coisa colada na variável (como a chave secreta "GOCSPX-...").
 */
export function googleClientId(env: Env): string | null {
  const id = (env.GOOGLE_CLIENT_ID ?? '').trim()
  return /^[\w-]+\.apps\.googleusercontent\.com$/.test(id) ? id : null
}

/** GET /api/sync: o que o app precisa saber para mostrar o botão do Google. */
export async function GET(): Promise<Response> {
  const env = (globalThis as { process?: { env: Env } }).process?.env ?? {}
  return json(200, { googleClientId: googleClientId(env), database: !!databaseUrl(env) })
}

export async function POST(request: Request): Promise<Response> {
  const env = (globalThis as { process?: { env: Env } }).process?.env ?? {}
  const url = databaseUrl(env)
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
  const action = (body as { action?: unknown })?.action
  try {
    if (action === 'login') {
      const clientId = googleClientId(env)
      if (!clientId) {
        return json(503, {
          error: 'GOOGLE_CLIENT_ID na Vercel precisa ser o ID do cliente (termina em .apps.googleusercontent.com).',
          code: 'no-google',
        })
      }
      const allowedEmails = (env.ALLOWED_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase())
      return json(200, await handleLogin(q, body, { verify: googleVerifier(clientId), allowedEmails }))
    }
    if (action === 'logout') return json(200, await handleLogout(q, body))
    return json(200, await handleSync(q, body))
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message, code: e.code })
    console.error(e)
    return json(500, { error: 'Erro no banco na nuvem.' })
  }
}

export const config = { maxDuration: 30 }
