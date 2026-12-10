/**
 * `npm run build:artifact` gera o app em um único arquivo HTML para abrir
 * dentro do Claude (página de teste). Lá a câmera ao vivo, downloads e
 * service worker são bloqueados, então algumas partes se adaptam.
 */
export const ARTIFACT = import.meta.env.MODE === 'artifact'

/** Fica true se o navegador não deixou usar o banco local e os dados vivem só na memória. */
export const storage = { volatile: false }

export async function ensureIndexedDB() {
  const works = await new Promise<boolean>((resolve) => {
    try {
      const req = indexedDB.open('meu-preco-teste')
      req.onsuccess = () => {
        req.result.close()
        resolve(true)
      }
      req.onerror = () => resolve(false)
    } catch {
      resolve(false)
    }
  })
  if (!works) {
    await import('fake-indexeddb/auto')
    storage.volatile = true
  }
}
