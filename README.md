# Cotações ZR3

Mapa de cotação digital da ZR3 Empreendimentos. Substitui o mapa impresso do UAU, que sai em duas folhas, e a pilha de orçamentos em papel.

- Lança os itens (ou cola do Excel ou do UAU) e o preço de cada fornecedor.
- Compara tudo numa tela: o menor preço de cada item fica em verde, com a variação frente à última compra.
- Escolhe de quem comprar, item por item, e mostra o total e a economia.
- Acompanha a compra em 8 etapas, do mapa até o material chegar na obra (veja "As 8 etapas").
- Aprovação digital da Diretoria (cotação e ordem de compra), com nome e hora. A diretoria também pode devolver, com o motivo.
- Guarda o nº e o PDF da ordem de compra, a data do pedido, a previsão de entrega e o PDF do orçamento de cada fornecedor. Dá para arrastar o arquivo do WhatsApp Web.
- A obra confirma, item por item, o que chegou (com nota fiscal ou foto, se quiser). Entrega parcial fica marcada como parcial.
- Baixa o mapa em PDF numa folha A4 deitada, para quando precisar mesmo imprimir.

## Como funciona

| Parte | Onde fica |
|---|---|
| Página (HTML/CSS/JS, sem build) | este repositório, publicado no GitHub Pages |
| Cotações | tabela `cotacoes` no Supabase (Postgres), um JSON por cotação |
| PDFs e fotos (mapa, orçamentos, OC, notas) e as planilhas de origem (orçamento da obra, histórico do UAU) | Google Drive, pasta "ZR3 - COTAÇÃO", pela função `drive` do Supabase (veja "Arquivos no Google Drive"). Enquanto o Drive não estiver ligado, e para os arquivos antigos: pasta privada `anexos` no Supabase Storage |
| Login | O mesmo e-mail e a mesma senha do **Cheki**, pela função `entrar-cheki` do Supabase (veja "Entrar com o login do Cheki"). Enquanto durar a troca, também o usuário antigo do Cotações (Supabase Auth) |

Arquivos:

- `index.html`: a página
- `css/estilo.css`: o visual
- `js/app.js`: a lógica
- `js/drive.js` + `css/drive.css`: arquivos no Google Drive (listas das pastas, envio, abrir, cópia dos antigos)
- `supabase/functions/drive/index.ts`: função do Supabase que entra no Drive da empresa (testes sem internet: `node supabase/testes/drive-teste.mjs`)
- `js/config.js`: endereço e chave pública do Supabase (**preencher**)
- `supabase/schema.sql`: tabela, função de mesclar o documento e pasta de anexos
- `supabase/equipe.sql`: quem é quem (papéis), quem lê, cria e apaga cotação, e as funções que gravam (`cotacao_patch`) e mudam a etapa (`cotacao_etapa`), conferindo o papel de quem grava; também as funções da tela "Equipe e obras" (só o desenvolvedor)
- `supabase/previo.sql`: só para um banco que já tem o `equipe.sql` instalado: acrescenta o orçamento prévio (etapa 0). O `equipe.sql` novo já traz tudo isso
- `supabase/obras.sql`: lista oficial das obras (`public.obras`). A obra pode existir sem orçamento; importar o orçamento de uma obra cria ou atualiza a obra
- `supabase/drive-pastas.sql`: só para um banco que já está em uso: código da obra (P15) para as pastas do Drive e `drive_id` nas importações de planilha. O `obras.sql`, o `orcamento.sql` e o `historico.sql` novos já trazem tudo isso
- `supabase/fornecedor.sql` + `fornecedor.html`: link secreto por fornecedor (vale 15 dias e só enquanto a cotação está "Em cotação"); o fornecedor, sem login, preenche preço, marca, frete, pagamento, prazo e validade, que caem direto na coluna dele. Ele só enxerga a própria coluna.
- `supabase/historico.sql`: histórico de compras do UAU (importado pelo botão "Histórico do UAU", a partir do relatório "Feedback de compras" em .xlsx) e o resumo por IC usado no mapa: última compra, melhor 12 meses, melhor 3 anos
- **PDFs**: "Criar pelo PDF do mapa do UAU" (em Nova cotação) monta a cotação com nº, data, obra, comprador e todos os itens do "Mapa de Cotação" impresso pelo UAU. O "+" no cabeçalho da coluna de cada fornecedor (ou soltar o arquivo em cima dele) anexa o PDF ou a foto do orçamento e já lê quantidade, preço e total de cada linha (PDF com texto direto; PDF escaneado ou foto pela leitura da imagem no próprio navegador, sem mandar o arquivo para fora), liga cada linha ao item da cotação pelo nome e pela quantidade e mostra tudo para conferir antes de gravar. O 📎 ao lado do "+" mostra os arquivos já recebidos daquele fornecedor (abrir, "Ler preços" de novo, tirar).
- `supabase/orcamento.sql`: orçamento de cada obra (aba Insumos do .xlsm, importado pelo botão "Orçamentos das obras", sem mão de obra) e a ligação IC → código M.xx. Vira a coluna "ZR3 · Orçamento" do mapa, como a coluna da ZR3 no mapa do UAU.
- `supabase/config.sql`: guarda o link da pasta "Drive de compras" (botão 📁 no alto da lista; o ✎ troca o link). Fica no banco, e não no código, porque este repositório é público.
- `supabase/push.sql` + `supabase/functions/notificar/`: avisos no celular e no computador (veja "Avisos no celular e no computador")
- `supabase/cheki.sql` + `supabase/functions/entrar-cheki/`: entrar com o login do Cheki; regras cargo/setor/permissão do Cheki → papel daqui (testes sem internet: `node supabase/testes/entrar-cheki-teste.mjs`)

## Instalação (uma vez, uns 20 minutos)

### 1. Criar o projeto no Supabase
1. Entre em https://supabase.com com o e-mail da ZR3 e crie uma organização "ZR3".
2. **New project** → nome `cotacoes-zr3`, região **South America (São Paulo)**, guarde a senha do banco num lugar seguro.

### 2. Criar o banco
1. No projeto, abra **SQL Editor** → **New query**.
2. Cole o conteúdo inteiro de cada arquivo e clique em **Run**, nesta ordem. Deve aparecer "Success".
   1. `supabase/schema.sql` (base das cotações)
   2. `supabase/historico.sql` (histórico de compras do UAU)
   3. `supabase/fornecedor.sql` (link para o fornecedor preencher)
   4. `supabase/orcamento.sql` (orçamento das obras)
   5. `supabase/config.sql` (link do Drive de compras)
   6. `supabase/equipe.sql` (papéis e etapas)
   7. `supabase/obras.sql` (lista das obras, com o código P15 de cada uma)
   8. os papéis de cada pessoa (veja "Equipe e papéis")

   **Atenção:** o `schema.sql` tira as regras antigas e quem põe as novas é o `equipe.sql`. Rodado sozinho, o site fica sem acesso às cotações. Num banco que já está em uso, rode `schema.sql`, `equipe.sql`, `obras.sql` e os papéis **juntos, de uma vez** (dá para colar os quatro na mesma consulta, entre `begin;` e `commit;`: se der erro, nada muda) e publique o site novo logo em seguida.

### 3. Fechar o cadastro e criar os usuários
1. **Authentication → Sign In / Providers → Email**: deixe o Email ligado e **desligue "Allow new users to sign up"**. Assim só entra quem for cadastrado.
2. **Authentication → Users → Add user → Create new user**, para cada pessoa:
   - **Email**: `<usuario>@zr3.local` (ex.: `maria@zr3.local`). A pessoa entra só com o usuário (`maria`); o site completa o resto.
   - **Password**: a senha dela. Marque **Auto Confirm User**.
3. Dê o papel a cada login (veja "Equipe e papéis"). Sem papel, a pessoa só olha.

### 4. Ligar a página ao banco
1. **Project Settings → API** (ou o botão **Connect**): copie a **Project URL** e a chave **anon / publishable**.
2. Cole as duas em `js/config.js` e faça commit.
   - A chave anon é pública por natureza. Quem protege os dados é o login com as permissões do `schema.sql`.
   - **Nunca** coloque aqui a chave `service_role` / `secret`.

### 5. Publicar
- **GitHub Pages** (Settings → Pages → Deploy from branch → `main` / root). No plano grátis do GitHub, isso só funciona com o repositório **público**. O código não tem dado nenhum da empresa: preços, fornecedores e PDFs ficam no Supabase, atrás do login.
- Depois, em **Supabase → Authentication → URL Configuration**, coloque o endereço do site em **Site URL**.
- Para testar antes de publicar, abra o `index.html` direto no navegador.

## Entrar com o login do Cheki
A tela de entrada pede o **e-mail e a senha do Cheki**. Quem ainda usa o login antigo clica em "Entrar com usuário antigo do Cotações" (fica até todo mundo passar para o Cheki; depois dá para tirar).

**Como funciona**
1. O site manda e-mail e senha, por HTTPS, para a função `entrar-cheki` do Supabase.
2. A função entra no Cheki pelo endereço HTTPS do site do Cheki (`https://www.zr3-checklist.com.br/api`, que repassa para a API; a função recusa endereço `http://`), lê quem é a pessoa (`/v1/internal/auth/me`), o cargo, o setor e o grupo de acesso (`/v1/internal/users/{id}`) e as obras dela (`/v1/internal/users/{id}/enterprises`), sai do Cheki (logout) e esquece o token. **A senha não é guardada nem escrita em log.**
3. O papel daqui vem das **regras** da tela "Equipe e obras" → "Acesso pelo Cheki": cargo (DIRETORIA, ADMINISTRADORES, INTERNOS, EXTERNOS), setor (ex.: Compras), permissão (ex.: `directorate:member`), grupo de acesso (DIRECTORATE, ADMIN, INTERNAL, EXTERNAL) ou o e-mail de uma pessoa. Se mais de uma regra servir, vale a de menor prioridade; no empate, Diretoria > Compras > Gerente de obras > Obra. O papel Desenvolvedor nunca vem do Cheki.
4. Papel **obra**: a obra vem das obras da pessoa no Cheki, ligadas às obras daqui pelo código do empreendimento (mesma tela, "Obras"). Se a pessoa tiver mais de uma obra, ou o Cheki não mostrar as obras dela, crie uma regra por e-mail com a obra escolhida.
5. **Quem não cai em regra nenhuma não entra** (nem para olhar): "Seu acesso ao Cotações ainda não foi liberado. Fale com o Pedro." A tentativa aparece em "Quem já entrou pelo Cheki", com o motivo.
6. A função cria (só na primeira vez) o login do Supabase com o mesmo e-mail, grava o papel na tabela `equipe` (a mesma de sempre) e devolve a sessão.
7. O acesso pelo Cheki **vale até a meia-noite** (a mesma regra do Cheki). No outro dia a pessoa entra de novo, e o papel é conferido de novo: quem saiu do Cheki, foi desativado ou perdeu a regra não entra mais. O Desenvolvedor não vence.

**Por pessoa** (tela "Acesso pelo Cheki"):
- **Fixo**: o papel e a obra são os que você escolheu na Equipe; o Cheki só confirma quem é. Mudar o papel ou a obra de quem entra pelo Cheki na Equipe já marca Fixo.
- **Bloquear**: a pessoa sai na hora (nem o login antigo entra) e para de receber avisos no celular.
- **Ligar um login antigo ao Cheki**: escolha a pessoa (ex.: `maria@zr3.local`) e o e-mail dela no Cheki. Ela continua sendo **a mesma conta** (histórico, avisos no celular, nome) e fica com o papel que já tem (fixo). Nada precisa ser migrado. Depois de ligada, o acesso dela vence à meia-noite também pelo login antigo: ela passa a entrar pelo Cheki. Quem já entra com o e-mail de verdade (ex.: o Desenvolvedor) é ligado sozinho na primeira entrada pelo Cheki, com o papel que já tinha.

**Instalar (uma vez)**
1. Rode `supabase/equipe.sql` e depois `supabase/cheki.sql` no SQL Editor (os dois podem rodar de novo).
2. **Edge Functions → Deploy a new function → Via Editor**, nome **`entrar-cheki`** (assim, minúsculo), cole `supabase/functions/entrar-cheki/index.ts` e publique. Em **Details**, deixe **Verify JWT desligado** (quem entra ainda não tem login; a função se protege sozinha).
3. **Edge Functions → Secrets** (todos opcionais):
   - `CHEKI_TENANT_ID`: o id da ZR3 no Cheki (recomendado; quem for de outra empresa do Cheki não entra)
   - `CHEKI_URL`: só se o endereço do Cheki mudar (padrão `https://www.zr3-checklist.com.br/api`; tem de ser `https://`)
   - `CHEKI_DOMINIOS`: só aceita e-mails destes domínios (ex.: `zr3.com.br`)
   - `CHEKI_LEITOR_EMAIL` e `CHEKI_LEITOR_SENHA`: uma conta do Cheki com `settings:manage`, só para ler as obras de cada pessoa (o Cheki só mostra as obras de alguém a quem tem essa permissão). Sem ela, a obra só vem para quem é administrador no Cheki; para os outros, use regra por e-mail com a obra
   - `CHEKI_VALIDADE_HORAS`: troca "até a meia-noite" por N horas
   - `ENTRAR_ORIGENS`: outro endereço do site, além de `https://projetoszr3.github.io`
4. Na tela "Equipe e obras" → "Acesso pelo Cheki": crie as regras, ligue as obras e os logins antigos.
5. Publique o site.

**Segurança**
- Senha errada 5 vezes no mesmo e-mail (ou 20 no mesmo IP) em 15 minutos: espera 15 minutos (o Cheki não tem esse freio no login dele). Guarda só o "hash" do e-mail e do IP.
- A função só atende o site (`https://projetoszr3.github.io` e `http://127.0.0.1` para testes), desiste do Cheki em 8 segundos e responde sempre "E-mail ou senha incorretos." quando o Cheki recusa.
- Um login bloqueado ou vencido não lê nem grava nada no banco (regra "restritiva" em todas as tabelas e na pasta `anexos`).

## Login por nome de usuário
- Na tela de entrada a pessoa digita só o **usuário** (ex.: `maria`) e a senha. O site troca para minúsculas, tira acento, troca espaço por ponto e junta `@zr3.local` antes de entrar.
- O domínio fica numa constante só, `DOMINIO_USUARIO`, no começo da parte de login do `js/app.js`. Se um dia precisar trocar, mude a constante e use o mesmo domínio ao criar os logins.
- Quem digitar um e-mail completo (com `@`) entra com ele mesmo, como antes.
- Não existe "esqueci a senha" por e-mail (o e-mail `@zr3.local` não recebe nada); a tela diz para pedir a troca. Para trocar a senha de alguém, no SQL Editor (não salve a senha em arquivo nenhum):
  ```sql
  update auth.users set encrypted_password = extensions.crypt('SENHA_NOVA', extensions.gen_salt('bf'))
   where email = 'maria@zr3.local';
  ```

## Equipe e papéis
Cada login precisa de uma linha na tabela `public.equipe`. Ela muda pelo **SQL Editor** ou, no site, pela tela **Equipe e obras** (botão na lista), que só o desenvolvedor vê. Os outros só leem a própria linha; ninguém se dá papel.

| Papel | O que faz |
|---|---|
| `compras` | monta a cotação, faz a ordem de compra (OC) no UAU e lança o nº e o PDF, faz o pedido e anota a previsão de entrega |
| `diretoria` | a única que aprova a cotação (etapa 2) e a OC (etapa 5); pode devolver com o motivo. Também monta como Compras (cria, edita, fornecedores, OC e pedido) |
| `dev` | desenvolvedor: pode tudo, em qualquer obra (montar, aprovar, confirmar a chegada) e cuida da equipe e das obras na tela "Equipe e obras". Aparece como "Desenvolvedor" |
| `gerente_obras` | vê tudo e confirma a chegada do material em qualquer obra; não aprova nem monta |
| `obra` | confirma a chegada do material, item por item. Com `obra_id`, só vê e só confirma as cotações daquela obra; sem `obra_id`, todas as obras. Não vê o mapa de preços. Também pede **orçamento prévio** (só da obra dele; sem `obra_id`, de qualquer obra) e depois só acompanha |

Sem linha na tabela: o site mostra "Seu acesso ainda não foi liberado" e fica só para olhar.

`obra_id` é o código da obra na tabela `public.obras` (o mesmo de **Orçamentos das obras**). Para ver os códigos:
```sql
select obra_id, nome, ativa from public.obras order by nome;
```
A cotação descobre a obra pelo nome da obra que veio do mapa do UAU (a mesma ligação da coluna "ZR3 · Orçamento") e grava essa obra quando Compras envia para aprovação.

Exemplo (troque usuário, nome, cargo e papel; um bloco por pessoa):
```sql
insert into public.equipe (user_id, usuario, nome, cargo, papel, obra_id)
select id, 'maria', 'Maria', 'Compras', 'compras', null
  from auth.users where email = 'maria@zr3.local'
on conflict (user_id) do update
  set usuario = excluded.usuario, nome = excluded.nome, cargo = excluded.cargo,
      papel = excluded.papel, obra_id = excluded.obra_id;

-- engenheiro preso a uma obra: o último valor é o obra_id
insert into public.equipe (user_id, usuario, nome, cargo, papel, obra_id)
select id, 'joao', 'João', 'Engenheiro', 'obra', 'id-da-obra'
  from auth.users where email = 'joao@zr3.local'
on conflict (user_id) do update
  set usuario = excluded.usuario, nome = excluded.nome, cargo = excluded.cargo,
      papel = excluded.papel, obra_id = excluded.obra_id;
```
Se aparecer "0 rows", o e-mail não bate com nenhum login criado. Quem entra com e-mail de verdade (com `@`) usa o mesmo bloco com `usuario` = `null` e o e-mail dele no `where`. Na tela e no histórico aparece **nome + cargo** (há pessoas com o mesmo primeiro nome). Para tirar o acesso: `delete from public.equipe where usuario = 'maria';`.

## Equipe e obras (tela do desenvolvedor)
- Só aparece para o papel `dev`, num botão na lista de cotações.
- **Obras**: lista com código, se já tem orçamento importado e se está ativa. "Adicionar obra" cria a obra pelo nome (o código sai do nome, sem "Residencial"). "Desativar" tira a obra da Nova cotação; as cotações dela continuam.
- **Equipe**: muda nome, cargo, papel e obra de cada pessoa, ou tira o acesso (o login continua existindo, só fica sem papel). O próprio desenvolvedor não consegue tirar o papel dele.
- **Dar acesso a um login**: o login (usuário e senha) é criado antes no painel do Supabase (Authentication → Users → Add user, com o e-mail `usuario@zr3.local`). Depois, aqui, digite o usuário, nome, cargo e papel.
- No banco, tudo isso passa por funções (`obra_salvar`, `equipe_dar_acesso`, `equipe_mudar`, `equipe_tirar`) que recusam quem não é `dev`.

## As 8 etapas
| Processo | Etapa | Quem faz |
|---|---|---|
| 1 · Cotação | 1 Montando | Compras |
| | 2 Aprovação da cotação | Diretoria (aprova ou devolve para a etapa 1) |
| | 3 Aprovada | — |
| 2 · Ordem de compra | 4 Ordem de compra: nº e PDF da OC de cada fornecedor | Compras |
| | 5 Aprovação da OC | Diretoria (aprova ou devolve para a etapa 4) |
| | 6 OC aprovada | — |
| 3 · Finalização | 7 Pedido feito: data do pedido e previsão de entrega | Compras |
| | 8 Confirmação da obra: o que chegou, item por item | Obra ou gerente de obras |

Diretoria e desenvolvedor também podem fazer as etapas de Compras; o desenvolvedor faz todas.
A cotação fica **Concluída** quando tudo chegou; se chegou só uma parte, fica **Entrega parcial**.
As travas também valem no banco: a etapa só muda pela função `cotacao_etapa`, que confere o papel; depois de aprovada, preço, item e escolha não mudam mais (só reabrindo); a obra só grava a chegada do material.
Cotações antigas continuam valendo: "Em cotação" = etapa 1, "Aguardando aprovação" = etapa 2 (agora só falta a diretoria), "Aprovada" = etapa 3 e "Pedido feito" = etapa 7 (falta a obra confirmar).

## Orçamento prévio (etapa 0)
Para quando a obra pede preço com antecedência (por exemplo, 2 meses antes de comprar), para Compras preparar o fornecedor.
- Quem pede: a obra (engenheiro, só da obra dele), Compras, diretoria ou desenvolvedor. Botão **+ Orçamento prévio**: obra, **comprar em** (data), material, itens (digitados ou lidos do PDF do mapa do UAU) e observação.
- Fica na aba **Orçamentos prévios** da lista, separada das cotações: obra, material, comprar em ("em N dias" ou "atrasado") e situação. Até 15 dias da data fica em destaque.
- Compras preenche fornecedores e preços no mesmo mapa da cotação. Situações: **Prévio: cotando** → **Prévio pronto** (volta com "Voltar a cotar"). Sem aprovação e sem OC: os preços são só referência.
- **Cancelar prévio** pede o motivo; sai da lista (fica em "Ver os cancelados" e dá para reabrir).
- **Comprar agora** (Compras, diretoria, desenvolvedor) leva a mesma cotação para a etapa 1, com o mesmo histórico. Os preços do prévio viram a revisão anterior de cada fornecedor ("Rev. N" e "antes x" no mapa) e os campos ficam vazios para o preço de agora. Daí para a frente é uma cotação normal; a tela mostra "Começou como orçamento prévio em dd/mm". Se o mapa do UAU chegar depois, use "Recarregar mapa de cotação" (o nº do UAU entra na cotação).
- No banco: status `previo`, `previo_ok` e `previo_cancelado`, conferidos por `cotacao_etapa` e `cotacao_patch` (`equipe.sql`). Num banco já instalado, rode `previo.sql` **antes** de publicar o site.

## Avisos no celular e no computador (🔔)
- Na lista de cotações, o botão **🔔 Avisos** liga os avisos **naquele aparelho** (o navegador pergunta se pode). Cada aparelho liga o seu. Tocar de novo desliga; sair do login também desliga.
- **iPhone**: só funciona pelo atalho na Tela de Início (iOS 16.4 ou mais novo). No Safari, toque em Compartilhar → Adicionar à Tela de Início, abra pelo atalho e toque em 🔔 Avisos.
- Quem recebe (nunca quem fez a mudança):

| Quando | Quem recebe |
|---|---|
| Cotação ou OC para aprovar | Diretoria e desenvolvedor |
| Cotação ou OC aprovada; cotação ou OC devolvida (com o motivo) | Compras e desenvolvedor |
| Pedido feito (com a previsão de entrega) | Obra (só a da obra dela; sem obra fixa, todas), gerente de obras e desenvolvedor |
| Chegou parte do material; tudo chegou | Compras, gerente de obras e desenvolvedor |

- **Número no ícone do app**: o que espera pela pessoa. Diretoria e desenvolvedor: cotações e OCs para aprovar. Compras: aprovadas (cotação e OC) e devolvidas. Gerente de obras: pedidos feitos e entregas parciais; obra: o mesmo, só da obra dela. Atualiza quando chega aviso e quando o site é aberto.
- Tocar no aviso abre a cotação.
- Peças: `supabase/push.sql` (aparelhos inscritos, gatilho que chama a função quando a etapa muda, e a lista de quem avisar), `supabase/functions/notificar/index.ts` (Edge Function que entrega o aviso) e `sw.js` (mostra o aviso e põe o número no ícone). A chave pública fica em `js/config.js` (`VAPID_PUBLIC_KEY`; vazia = sem botão). **A chave privada fica só no Supabase** (Edge Functions → Secrets), nunca no código.
- O gatilho manda para a função só o nº interno da cotação, a etapa de antes e a de agora, com um segredo que nasce sorteado no banco (`push_config`) e nunca sai de lá: a função pergunta ao banco quem avisar, e o banco só responde com o segredo certo. Para parar os avisos sem apagar nada: `update public.push_config set ligado = false;`

### Ligar os avisos (uma vez)
1. **Edge Functions → Secrets**: crie `VAPID_PUBLIC_KEY` e `VAPID_PRIVATE_KEY` (o par fica num arquivo fora do repositório; a pública é a mesma do `js/config.js`).
2. **Edge Functions → Deploy a new function → Via Editor**: nome `Notificar` (com N maiúsculo: é o endereço que o push.sql usa), cole o `supabase/functions/notificar/index.ts` e publique. Nas configurações da função, **desligue a verificação de JWT** (quem protege é o segredo).
3. **SQL Editor**: rode o `supabase/push.sql` (liga também a extensão `pg_net`; se avisar que não conseguiu, ligue em Database → Extensions → pg_net e rode de novo).
4. Publique o site. Se um aviso não chegar, veja Edge Functions → notificar → Logs.

## Arquivos no Google Drive
- Todo arquivo que o site guarda vai para a pasta "ZR3 - COTAÇÃO" do Google Drive da empresa (criadas sozinhas, sem duplicar; cada pasta leva uma marca, então pode ser renomeada à mão que continua sendo achada):
  ```
  ZR3 - COTAÇÃO/
    00 Base/Histórico UAU/                     HISTORICO UAU - 2026-12-10.xlsx (uma por importação)
    P15 - Studio G8/                           "<código> - <nome da obra>"
      00 Orçamento da obra/                    P15 - ORCAMENTO - rev2 - 2026-12-10.xlsm
      01 Mapas de cotação/                     todos os mapas; é aqui que Compras põe o PDF novo do UAU
        P15-COT-025 - MAPA - rev0 - 2026-12-08.pdf
      02 Cotações/
        P15-COT-025 - Joelho, tubo e curva/    uma pasta por cotação
          P15-COT-025 - ORC - <fornecedor> - rev1 - 2026-12-09.pdf
          P15-COT-025 - OC-4410 - <fornecedor>.pdf
          P15-COT-025 - NF - <fornecedor> - 2026-12-20.jpg
      03 Prévios/
        P15-PREV - 2026-12-10 - Porcelanato/   orçamento prévio sem nº do UAU
  ```
  - Nº da cotação com 3 dígitos (ou mais), datas aaaa-mm-dd, revisão com o mesmo número que o site mostra (rev0 = o original), fornecedor = o nome da coluna do mapa. Mesmo nome na pasta: "(2)", "(3)".
  - O código (P15) é o do empreendimento e fica na tela "Equipe e obras" (coluna "Pasta no Drive"). Obra sem código: pasta só com o nome e arquivos "COT-025 - …".
  - Quando o prévio ganha o nº do UAU, a pasta dele vai sozinha de "03 Prévios" para "02 Cotações", com o nome novo.
- O site também **lê** dessas pastas: na Nova cotação, depois de escolher a obra, aparece a lista dos mapas de "01 Mapas de cotação" (o mais novo em cima; os já usados ficam marcados) e um clique cria a cotação. O "↻ Recarregar mapa" lê da mesma pasta e o "+" do fornecedor abre a pasta da cotação (só os orçamentos). O arquivo do computador continua valendo e também fica guardado no Drive. O arquivo escolhido no Drive ganha o nome padrão (se ainda não tiver).
- Planilhas: em "Orçamentos das obras" e "Histórico do UAU", o botão "Escolher do Drive" lista a pasta (a importada agora fica marcada); o navegador lê a planilha do mesmo jeito que a do computador. A do computador também fica guardada no Drive. Os **dados** continuam no Supabase; o banco só anota de qual arquivo veio (`drive_id`). Só Compras, diretoria e dev veem essas pastas.
- Ninguém entra com conta Google. Quem entra no Drive é a função `drive` do Supabase, como a conta Google dona da pasta. Ela confere o login e o papel de quem pediu, com as regras da tabela `equipe` (a obra só abre OC e NF, e só da obra dela).
- Tirar um arquivo da cotação (×) não apaga do Drive: ele continua na pasta.
- Enquanto a função não estiver publicada ou faltar algum segredo, o site funciona como antes (Supabase Storage). O desenvolvedor vê "Drive desligado" na lista e o motivo na tela "Equipe e obras", onde também ficam os botões "Copiar arquivos antigos para o Drive" e "Reorganizar o Drive no padrão novo".
- **Reorganizar o Drive no padrão novo** (só dev; pode rodar de novo): copia os arquivos antigos do Supabase, leva cada arquivo que as cotações conhecem para o lugar e o nome novos (o link guardado na cotação continua valendo, porque o id do Drive não muda; o nome guardado é trocado), renomeia a pasta da obra para "P15 - Nome", leva os PDFs soltos de "1 Mapas de cotação" para "01 Mapas de cotação" e põe na lixeira do Drive só as pastas antigas que ficaram **vazias**. Nenhum arquivo é apagado; a pasta antiga com arquivo que o sistema não conhece fica, e a tela diz qual.
- Para mudar para o padrão novo (uma vez): 1) rodar `supabase/drive-pastas.sql` no SQL Editor; 2) colar o `supabase/functions/drive/index.ts` novo na função `drive` do Supabase e clicar em Deploy ("Verify JWT" continua desligado); 3) publicar o site; 4) clicar em "Reorganizar o Drive no padrão novo".
- Para ligar: guia passo a passo fora do repositório ("Cotacoes ZR3 - ligar o Google Drive.txt"). Em resumo: projeto no Google Cloud com a conta dona da pasta, Drive API ligada, tela de consentimento "Em produção", cliente OAuth "App para computador", refresh token pelo script auxiliar e, no Supabase (Edge Functions → Secrets), os segredos `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` e `DRIVE_RAIZ_ID`. Depois, publicar a função `drive` com "Verify JWT" desligado (a função confere o login sozinha). **Nunca** ponha esses valores no repositório.

## Custos
O plano grátis do Supabase (500 MB de banco e 1 GB de arquivos) deve bastar para as cotações por bastante tempo. Projetos grátis param depois de uma semana sem uso e voltam com um clique no painel. Se isso atrapalhar, o plano Pro custa US$ 25 por mês.

## Próximos passos
- Ler os preços do PDF do fornecedor automaticamente.
- Receber os orçamentos por um número de WhatsApp da empresa (API oficial da Meta).
- Levar o módulo para dentro do Cheki.
