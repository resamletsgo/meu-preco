// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  accessKeyFromUrl,
  isValidGtin,
  looksLikeNfceUrl,
  parseBrNumber,
  parseReceiptText,
  parseSefazDocument,
} from './receipt'

const KEY = '41261212345678000190650010000123451000123456'
const QR = `https://www.fazenda.pr.gov.br/nfce/qrcode?p=${KEY}|2|1|1|ABCDEF0123456789`

// Layout usado pela maioria das SEFAZ (PR, RS, BA, SP...).
const SEFAZ_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<div id="conteudo">
  <div class="txtCenter">
    <div id="u20" class="txtTopo">SUPERMERCADO BOM PRECO LTDA</div>
    <div class="text">CNPJ: 12.345.678/0001-90</div>
    <div class="text">RUA DAS FLORES, 100, CENTRO, CURITIBA, PR</div>
  </div>
  <table id="tabResult" cellspacing="0" cellpadding="0" align="center" border="0">
    <tr id="Item + 1">
      <td valign="top"><span class="txtTit">ARROZ TIO JOAO 5KG</span><span class="RCod">(Código: 7893500018469 )</span><br />
        <span class="Rqtd"><strong>Qtde.:</strong>2</span><span class="RUN"><strong>UN: </strong>UN</span>
        <span class="RvlUnit"><strong>Vl. Unit.:</strong>&nbsp;&nbsp;24,90</span></td>
      <td align="right" valign="top" class="txtTit noWrap">Vl. Total<br /><span class="valor">49,80</span></td>
    </tr>
    <tr id="Item + 2">
      <td valign="top"><span class="txtTit">BANANA PRATA KG</span><span class="RCod">(Código: 2005 )</span><br />
        <span class="Rqtd"><strong>Qtde.:</strong>1,235</span><span class="RUN"><strong>UN: </strong>KG</span>
        <span class="RvlUnit"><strong>Vl. Unit.:</strong>&nbsp;&nbsp;6,99</span></td>
      <td align="right" valign="top" class="txtTit noWrap">Vl. Total<br /><span class="valor">8,63</span></td>
    </tr>
  </table>
  <div id="totalNota" class="txtRight">
    <div id="linhaTotal"><label>Qtd. total de itens:</label><span class="totalNumb">2</span></div>
    <div id="linhaTotal" class="linhaShade"><label>Valor a pagar R$:</label><span class="totalNumb txtMax">58,43</span></div>
  </div>
  <div id="infos">
    <ul><li><strong>Número: </strong>12345<strong> Série: </strong>1<strong> Emissão: </strong>09/12/2026 18:42:10 - Via Consumidor</li></ul>
    <span class="chave">4126 1212 3456 7800 0190 6500 1000 0123 4510 0012 3456</span>
  </div>
</div></body></html>`

describe('números', () => {
  it('lê números no formato brasileiro', () => {
    expect(parseBrNumber('1.234,56')).toBe(1234.56)
    expect(parseBrNumber('0,515')).toBe(0.515)
    expect(parseBrNumber('Qtde.: 3')).toBe(3)
    expect(parseBrNumber('')).toBeNull()
  })

  it('valida EAN', () => {
    expect(isValidGtin('7893500018469')).toBe(true)
    expect(isValidGtin('7893500018468')).toBe(false)
    expect(isValidGtin('2005')).toBe(false)
    expect(isValidGtin('96385074')).toBe(true)
  })
})

describe('QR code', () => {
  it('reconhece o endereço da NFC-e e a chave', () => {
    expect(looksLikeNfceUrl(QR)).toBe(true)
    expect(looksLikeNfceUrl('https://exemplo.com/?p=1')).toBe(false)
    expect(looksLikeNfceUrl('7893500018469')).toBe(false)
    expect(accessKeyFromUrl(QR)).toBe(KEY)
  })
})

describe('página da SEFAZ', () => {
  it('lê mercado, itens, total e data', () => {
    const r = parseSefazDocument(SEFAZ_HTML, QR)
    expect(r.marketName).toBe('SUPERMERCADO BOM PRECO LTDA')
    expect(r.cnpj).toBe('12345678000190')
    expect(r.accessKey).toBe(KEY)
    expect(r.totalCents).toBe(5843)
    expect(new Date(r.issuedAt!).toISOString()).toBe('2026-12-09T21:42:10.000Z')
    expect(r.items).toEqual([
      { name: 'ARROZ TIO JOAO 5KG', code: '7893500018469', quantity: 2, unit: 'UN', unitPriceCents: 2490, totalCents: 4980 },
      { name: 'BANANA PRATA KG', code: '2005', quantity: 1.235, unit: 'KG', unitPriceCents: 699, totalCents: 863 },
    ])
  })

  it('usa a leitura pelo texto quando a página tem outro layout', () => {
    const html = `<html><body><h3>MERCADO X</h3><p>CNPJ: 12.345.678/0001-90</p>
      <div>LEITE INTEGRAL 1L (Código: 7891000100103) Qtde.: 6 UN: UN Vl. Unit.: 4,59 Vl. Total 27,54</div>
      <div>CAFE 500G (Código: 123) Qtde.: 1 UN: PCT Vl. Unit.: 18,90 Vl. Total 18,90</div></body></html>`
    const r = parseSefazDocument(html)
    expect(r.items.map((i) => [i.name, i.quantity, i.unitPriceCents])).toEqual([
      ['LEITE INTEGRAL 1L', 6, 459],
      ['CAFE 500G', 1, 1890],
    ])
  })

  it('lê o XML quando o portal devolve a nota em XML', () => {
    const xml = `<?xml version="1.0"?><nfeProc><NFe><infNFe Id="NFe${KEY}">
      <ide><dhEmi>2026-12-09T18:42:10-03:00</dhEmi></ide>
      <emit><CNPJ>12345678000190</CNPJ><xNome>BOM PRECO LTDA</xNome><xFant>Bom Preço</xFant></emit>
      <det nItem="1"><prod><cProd>55</cProd><cEAN>7893500018469</cEAN><xProd>ARROZ 5KG</xProd><uCom>UN</uCom>
        <qCom>2.0000</qCom><vUnCom>24.9000000000</vUnCom><vProd>49.80</vProd><vDesc>1.00</vDesc></prod></det>
      <total><ICMSTot><vNF>48.80</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`
    const r = parseSefazDocument(xml)
    expect(r.marketName).toBe('Bom Preço')
    expect(r.accessKey).toBe(KEY)
    expect(r.totalCents).toBe(4880)
    expect(r.items[0]).toMatchObject({ code: '7893500018469', quantity: 2, unitPriceCents: 2490, totalCents: 4880 })
  })
})

describe('texto lido da foto (OCR)', () => {
  it('monta itens de um cupom impresso', () => {
    const text = `SUPERMERCADO BOM PRECO LTDA
CNPJ: 12.345.678/0001-90
RUA DAS FLORES, 100
001 7893500018469 ARROZ TIO JOAO 5KG 2 UN X 24,90 49,80
002 2005 BANANA PRATA KG
1,235 KG X 6,99 8,63
QTD. TOTAL DE ITENS 2
VALOR A PAGAR R$ 58,43
Emissão: 09/12/2026 18:42:10`
    const r = parseReceiptText(text)
    expect(r.marketName).toBe('SUPERMERCADO BOM PRECO LTDA')
    expect(r.cnpj).toBe('12345678000190')
    expect(r.totalCents).toBe(5843)
    expect(r.items).toEqual([
      { name: 'ARROZ TIO JOAO 5KG', code: '7893500018469', quantity: 2, unit: 'UN', unitPriceCents: 2490, totalCents: 4980 },
      { name: 'BANANA PRATA KG', code: '2005', quantity: 1.235, unit: 'KG', unitPriceCents: 699, totalCents: 863 },
    ])
  })
})
