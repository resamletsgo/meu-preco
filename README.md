# Meu Preço

App para usar no celular dentro do mercado: aponte a câmera para o código de barras (ou QR) do produto, anote o preço e o app guarda tudo. Quando você escanear o mesmo produto em outro mercado, ele mostra na hora se está mais caro ou mais barato que nos lugares onde você já viu.

É um PWA (site que pode ser instalado na tela inicial) e funciona offline depois do primeiro acesso.

## O que ele faz

- **Lê código de barras e QR pela câmera** (EAN-13, EAN-8, UPC, Code 128, Code 39, ITF e QR). Usa o leitor nativo do navegador quando existe (Chrome no Android, Safari recente) e o ZXing nos demais.
- **Lê de uma foto**, para quando a câmera ao vivo não focar bem, e aceita o código **digitado**.
- **Mercado atual** escolhido no topo da tela. Dá para cadastrar um mercado novo ali mesmo.
- **Registro de preço** por produto e mercado, com data e hora.
- **Comparação**: enquanto você digita o preço, mostra quanto está mais caro ou mais barato que o melhor preço de outro mercado, e se subiu ou baixou desde a última vez neste mercado. Na tela do produto aparecem o último preço, o menor preço e uma tabela por mercado (último e menor).
- **Histórico** de todos os produtos consultados, com busca por nome ou código.
- **Nome do produto** preenchido automaticamente pelo [Open Food Facts](https://br.openfoodfacts.org/) quando o produto está lá (precisa de internet; se não achar, é só digitar).
- **Cupom fiscal** (aba Cupom): lê a foto do cupom impresso (DANFE NFC-e) e traz de uma vez os itens (código de barras, nome e preço unitário), o mercado (com CNPJ) e a data. Antes de salvar, mostra uma tela de revisão para corrigir nome, quantidade, preço e a qual produto cada item corresponde, com a comparação de cada item com os preços já salvos e uma comparação geral (total da compra, quanto teria gasto comprando cada item no mercado mais barato e quanto os mesmos itens custariam em cada outro mercado).
- **Listas de compras** (aba Listas): várias listas; adicione itens digitando ("arroz 5kg", "leite 2", "pão"; o app entende quantidade e unidade), pelo código de barras ou colando uma lista do WhatsApp (um item por linha). Avisa de item repetido (somar ou adicionar como novo), permite editar e mover itens entre listas. O app abre na aba Listas. Cada item mostra o **último preço pago** (há quantos dias) e o total da linha (preço × quantidade), além do total estimado da lista. A lista não depende de mercado. Itens digitados são ligados pelo nome ao produto salvo (marcado como "palpite"; dá para trocar).
- **Vincular código de barras**: um produto sem código (que veio do cupom ou da lista) pode ganhar o código de barras lido pela câmera, na tela do produto ou no item da lista. Os preços dele passam para o código, e da próxima vez que você escanear o produto aparece o histórico.
- **Modo Compra**: ao ir às compras você escolhe o mercado; marque cada item com ✓ (peguei) ou ✕ (não achei) e, se quiser, digite o preço pago, que entra no histórico de preços do produto. Ao finalizar, o que foi pego sai da lista, o que faltou continua, vai para outra lista ou sai, e a compra fica em **Compras anteriores**.
- **Nuvem** (aba Mercados): entre com a conta Google e mercados, produtos, preços, cupons e listas ficam guardados num banco Postgres gratuito (Neon), em qualquer aparelho em que você entrar com a mesma conta.
- **Backup**: exporta e importa os dados em um arquivo JSON (aba Mercados).

Os dados ficam primeiro no aparelho, no IndexedDB do navegador, e o app funciona sem internet. Se a nuvem estiver ligada, cada alteração entra numa fila e sobe para o banco quando houver internet. Fora isso, só saem do aparelho o código do produto na consulta de nome ao Open Food Facts. A foto do cupom é lida no próprio aparelho e não fica salva.

### Banco na nuvem (Neon pela Vercel) com login Google

1. **Banco**: no painel da Vercel, projeto **meu-preco** → **Storage** → **Create Database** → **Neon** (Free) → **Connect**. A Vercel cria `DATABASE_URL` sozinha.
2. **Login Google**: em [console.cloud.google.com](https://console.cloud.google.com/), crie um projeto, configure a **tela de consentimento OAuth** (Google Auth Platform → Branding/Público: tipo **Externo**, e adicione seu e-mail em **Usuários de teste**) e crie em **Clientes** um **ID do cliente OAuth** do tipo **Aplicativo da Web**, com `https://meu-preco-seven.vercel.app` em **Origens JavaScript autorizadas** (não precisa de URI de redirecionamento nem de chave secreta).
3. Na Vercel, **Settings → Environment Variables**, crie `GOOGLE_CLIENT_ID` com o ID do cliente (termina em `.apps.googleusercontent.com`). Opcional: `ALLOWED_EMAILS` com os e-mails que podem entrar, separados por vírgula.
4. **Deployments** → último deploy → **Redeploy**.
5. No app, aba **Mercados** → **Nuvem** → **Fazer login com o Google**. Tudo o que já está no aparelho sobe.

Como funciona: o botão do Google entrega ao app um "ID token" assinado. A função `api/sync.ts` confere a assinatura com as chaves públicas do Google e devolve uma sessão própria, guardada no aparelho até você sair. Cada registro é guardado inteiro (JSON) na tabela `meu_preco_data`, separado por conta, e em caso de conflito vale a alteração mais recente.

Versão anterior com senha: os dados que já estavam na nuvem (tabela `meu_preco_records`) passam para a conta Google no primeiro login feito num aparelho que estava conectado com a senha (o app manda a senha sozinho). Isso acontece uma vez só.

### Como funciona a leitura do cupom

A foto é lida no próprio aparelho com o [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) (modelos ONNX rodando em WebAssembly, pelo pacote [`@gutenye/ocr-browser`](https://github.com/gutenye/ocr)). É grátis, não usa servidor e a foto não sai do celular.

- Na primeira leitura o navegador baixa o leitor (uns 25 MB). Ele fica guardado pelo service worker e depois funciona sem internet. Ele não entra na instalação do app, então quem não usa o cupom não baixa nada.
- O texto vira itens em `src/lib/receipt.ts`, para o layout em colunas Código, Descrição, Qtde, Un, Vl.Unit e Vl.Total. Com o papel curvo os valores podem sair na altura do item vizinho, por isso itens e valores são juntados pela ordem, não pela linha. Cada item é conferido (dígito do EAN, quantidade × preço = total) e a soma é comparada com o Valor total; o que não bate aparece como aviso na revisão.
- CNPJ, mês e ano também saem da chave de acesso de 44 números, que serve para corrigir um CNPJ mal lido e para avisar de cupom repetido. Se a data não aparecer na foto, a pessoa ajusta na revisão.
- Produtos do cupom com EAN ficam ligados ao mesmo produto que você escaneia. Itens com código interno do mercado (ex.: hortifrúti) viram produtos "sem código de barras", e o app lembra esse código para ligar automaticamente no próximo cupom do mesmo mercado.
- Os testes usam o texto lido de duas fotos reais (`src/lib/fixtures/`).

## Como rodar no computador

Precisa do [Node.js](https://nodejs.org/) 20 ou mais novo.

```bash
npm install
npm run dev
```

Abra o endereço que aparecer (normalmente http://localhost:5173).

Outros comandos:

```bash
npm test          # testes automáticos
npm run lint      # verificação do código
npm run build     # gera a versão de produção em dist/
npm run preview   # serve a pasta dist/ localmente
```

### Testar no celular durante o desenvolvimento

O navegador só libera a câmera em páginas **HTTPS** (ou em `localhost`). Para testar no celular, o jeito mais simples é publicar (veja abaixo). Outra opção é rodar `npx vite --host` e abrir pelo IP do computador no Chrome do Android com a flag `chrome://flags/#unsafely-treat-insecure-origin-as-secure` apontando para esse endereço.

## Como publicar

### GitHub Pages (já configurado)

O repositório tem o workflow `.github/workflows/deploy.yml`, que publica o app a cada push na branch `main`.

1. No GitHub, abra **Settings → Pages**.
2. Em **Build and deployment → Source**, escolha **GitHub Actions**.
3. Faça um push na `main` (ou rode o workflow manualmente em **Actions → Publicar no GitHub Pages → Run workflow**).

O app fica em `https://<seu-usuario>.github.io/meu-preco/`.

> Repositório privado só publica no Pages em planos pagos do GitHub. Se o seu for privado no plano gratuito, use a Vercel.

### Vercel

1. Entre em [vercel.com](https://vercel.com/) com a conta do GitHub e clique em **Add New → Project**.
2. Importe o repositório `meu-preco`. A Vercel detecta o Vite sozinha (build `npm run build`, pasta `dist`).
3. Clique em **Deploy**. Não precisa definir `BASE_PATH`.

### Versão de teste em arquivo único

`npm run build:artifact` gera `dist-artifact/index.html`, um único arquivo com o app inteiro, que pode ser aberto como página dentro do Claude ou em qualquer lugar que sirva um HTML. Nesse modo a câmera ao vivo fica desligada (a leitura é por foto), o backup é copiado em vez de baixado e, se o navegador não deixar usar o banco local, os dados ficam só na memória até fechar a página.

### Instalar no celular

Abra o endereço publicado no celular e:

- **Android (Chrome)**: menu ⋮ → **Instalar app** (ou "Adicionar à tela inicial").
- **iPhone (Safari)**: botão de compartilhar → **Adicionar à Tela de Início**.

Na primeira vez, permita o uso da câmera.

## Estrutura do código

```
src/
  App.tsx                 navegação entre as abas e tela do produto
  components/
    MarketBar.tsx         seletor "Estou no:" do topo
    ScanView.tsx          câmera, foto e código digitado
    ReceiptView.tsx       leitura do cupom fiscal (foto)
    ReceiptReview.tsx     revisão dos itens do cupom e comparação geral
    ProductView.tsx       registrar preço, comparação e histórico do produto
    HistoryView.tsx       lista de produtos consultados
    MarketsView.tsx       mercados e backup
    CloudSync.tsx         cartão "Nuvem" (conectar, status, sincronizar)
  lib/
    db.ts                 banco local (IndexedDB) com mercados, produtos e preços
    sync.ts               sincronização com a nuvem (fila de alterações)
    compare.ts            cálculo de último preço, menor preço e resumo por mercado
    money.ts              leitura e formatação de valores em reais
    scanner.ts            leitura de códigos (BarcodeDetector + ZXing)
    receipt.ts            texto da foto do cupom → mercado, data e itens
    receiptMatch.ts       liga itens do cupom aos produtos e calcula a comparação
    receiptOcr.ts         leitor de texto da foto (PaddleOCR no navegador)
    onlineServices.ts     nome do produto (Open Food Facts) e ponto de extensão para preços online
api/
  sync.ts                 função da Vercel que guarda os dados no banco Neon
```

## Próximos passos: busca de preços online

O arquivo `src/lib/onlineServices.ts` já define a interface `OnlinePriceProvider`. Para ligar uma fonte de preços:

1. Crie um objeto com `id`, `name` e uma função `search(barcode)` que devolve uma lista de `{ source, storeName, priceCents, observedAt?, url? }`.
2. Adicione esse objeto à lista `onlinePriceProviders`.

A tela do produto passa a mostrar automaticamente a seção **Preços online** com os resultados, do mais barato para o mais caro.

Fontes possíveis no Brasil: Menor Preço (Nota Paraná), Preço da Hora (Bahia) e outros portais estaduais baseados em NFC-e. Algumas delas exigem um pequeno servidor intermediário por causa de CORS ou autenticação.
