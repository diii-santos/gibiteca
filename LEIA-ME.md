# Gibiteca: como colocar o app no ar

A Gibiteca é uma biblioteca e leitor de quadrinhos em PDF, com leitura balão a balão. Ela roda no navegador e é instalada no Android como app. Cada pessoa entra com a **própria** conta Google e escolhe a **própria** pasta do Drive. Nada passa por um servidor seu: o celular fala direto com o Google.

## Arquivos do pacote

| Arquivo | Para que serve |
|---|---|
| `index.html` | Telas e visual do app |
| `app.js` | Toda a lógica: biblioteca, Drive, leitor e detecção de balões |
| `config.js` | **O único arquivo que você edita**: os dados do Google |
| `manifest.webmanifest`, `icon-192.png`, `icon-512.png` | Nome e ícone do app instalado |
| `sw.js` | Faz o app abrir rápido e funcionar offline |

## Passo 1: hospedar os arquivos (grátis, com GitHub Pages)

1. Crie uma conta em github.com.
2. Clique em **New repository**, dê o nome `gibiteca`, marque **Public** e clique em **Create repository**.
3. Clique em **uploading an existing file**, arraste todos os arquivos do pacote e clique em **Commit changes**.
4. Vá em **Settings → Pages**. Em *Branch*, escolha `main` e clique em **Save**.
5. Em um ou dois minutos o app estará em `https://SEU-USUARIO.github.io/gibiteca/`.

Qualquer hospedagem com HTTPS serve (inclusive uma da Locaweb): basta subir os arquivos numa pasta.

## Passo 2: criar o login do Google (uma vez só)

1. Acesse console.cloud.google.com com uma conta **pessoal** e crie um projeto chamado "Gibiteca".
2. Em **APIs e serviços → Biblioteca**, ative a **Google Drive API**. Se quiser o seletor visual de pastas, ative também a **Google Picker API**.
3. Em **APIs e serviços → Tela de consentimento OAuth**:
   - Tipo de usuário: **Externo**
   - Nome do app: Gibiteca, com o seu e-mail de suporte
   - Escopos: adicione `.../auth/drive.readonly`
   - **Usuários de teste:** adicione o e-mail de cada pessoa que vai usar o app (até 100)
4. Em **Credenciais → Criar credenciais → ID do cliente OAuth**:
   - Tipo: **Aplicativo da Web**
   - Origens JavaScript autorizadas: `https://SEU-USUARIO.github.io` (só o domínio, sem a pasta)
   - Copie o **ID do cliente**.
5. (Opcional, para o botão "Escolher Pasta") Em **Credenciais → Criar credenciais → Chave de API**, restrinja a chave ao seu domínio e à Picker API. O **número do projeto** fica no painel inicial do projeto.
6. Abra o `config.js` no GitHub (ícone de lápis), cole os dados entre as aspas e salve:

```js
window.GIBITECA_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc123.apps.googleusercontent.com",
  GOOGLE_API_KEY: "AIza...",   // opcional
  GOOGLE_APP_ID: "1234567890"  // opcional
};
```

## Passo 3: instalar no Android

1. Abra o endereço do app no **Chrome** do celular.
2. Toque no menu ⋮ e depois em **Instalar app** (ou **Adicionar à tela inicial**).
3. Abra pelo ícone, toque em **Ajustes → Entrar Com Google** e cole o link da pasta das HQs (ou toque em **Escolher Pasta**).

Subpastas viram séries na biblioteca. Exemplo: `HQs/Vingadores/…pdf` aparece na série "Vingadores". Arquivos soltos são agrupados pelo nome, sem o número da edição.

## Como a leitura por balão funciona

- O app procura balões brancos com texto em cada página, no próprio celular. É rápido, gratuito e funciona offline.
- Toque no lado direito (ou deslize) para ir ao próximo balão. No fim da página, ele passa para a próxima. O lado esquerdo volta, e o centro mostra ou esconde as barras.
- **Editar Balões:** toque num balão para apagar ou arraste para criar um novo. A ordem é refeita sozinha, e a correção fica salva no aparelho.
- No modo **Mangá**, a leitura vai da direita para a esquerda.
- Limitações: legendas coloridas, balões encostados na borda da página e onomatopeias podem ser ignorados ou confundidos. A ordem segue as linhas da página, não os quadros, e em layouts muito inclinados ela pode sair trocada. Nesses casos, corrija em "Editar Balões".

## Antes de abrir para o público

- No **modo de teste** do Google, só os e-mails cadastrados como usuários de teste conseguem entrar, até 100 pessoas. O login também pode pedir para entrar de novo a cada 7 dias.
- Para liberar a qualquer pessoa, o escopo `drive.readonly` exige a **verificação do Google**, que inclui uma avaliação de segurança paga. A alternativa sem essa avaliação é trocar para o escopo `drive.file` e usar o seletor do Google para a pessoa escolher os PDFs. É uma mudança que dá para fazer depois.
- Para publicar na **Play Store**, use pwabuilder.com: cole o endereço do app e ele gera o pacote Android (AAB) a partir desta PWA.

## Onde os dados ficam

Capas, progresso de leitura, correções de balões e cópias das revistas abertas ficam no próprio aparelho (até cerca de 400 MB de revistas do Drive; as mais antigas saem primeiro). **Ajustes → Limpar Cache Do Aparelho** apaga as cópias do Drive e mantém as revistas adicionadas do celular.
