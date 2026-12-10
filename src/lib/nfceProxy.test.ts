import { describe, expect, it } from 'vitest'
import { GET, isAllowedNfceUrl } from '../../api/nfce'

describe('/api/nfce', () => {
  it('só aceita endereços do governo', () => {
    expect(isAllowedNfceUrl('https://www.fazenda.pr.gov.br/nfce/qrcode?p=1|2')).not.toBeNull()
    expect(isAllowedNfceUrl('http://nfce.sefaz.ba.gov.br/servicos/nfce/qrcode.aspx?p=1')).not.toBeNull()
    expect(isAllowedNfceUrl('https://exemplo.com/?p=1')).toBeNull()
    expect(isAllowedNfceUrl('https://gov.br.exemplo.com/')).toBeNull()
    expect(isAllowedNfceUrl('https://x.gov.br:8080/')).toBeNull()
    expect(isAllowedNfceUrl('file:///etc/passwd')).toBeNull()
  })

  it('recusa endereço inválido', async () => {
    const res = await GET(new Request('https://app/api/nfce?url=https://exemplo.com'))
    expect(res.status).toBe(400)
  })
})
