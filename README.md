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
| PDFs de orçamento | pasta privada `anexos` no Supabase Storage |
| Login | Supabase Auth (e-mail e senha, só para usuários criados pelo setor de Projetos) |

Arquivos:

- `index.html`: a página
- `css/estilo.css`: o visual
- `js/app.js`: a lógica
- `js/config.js`: endereço e chave pública do Supabase (**preencher**)
- `supabase/schema.sql`: tabela, função de mesclar o documento e pasta de anexos
- `supabase/equipe.sql`: quem é quem (papéis), quem lê, cria e apaga cotação, e as funções que gravam (`cotacao_patch`) e mudam a etapa (`cotacao_etapa`), conferindo o papel de quem grava
- `supabase/fornecedor.sql` + `fornecedor.html`: link secreto por fornecedor (vale 15 dias e só enquanto a cotação está "Em cotação"); o fornecedor, sem login, preenche preço, marca, frete, pagamento, prazo e validade, que caem direto na coluna dele. Ele só enxerga a própria coluna.
- `supabase/historico.sql`: histórico de compras do UAU (importado pelo botão "Histórico do UAU", a partir do relatório "Feedback de compras" em .xlsx) e o resumo por IC usado no mapa: última compra, melhor 12 meses, melhor 3 anos
- **PDFs**: "Criar pelo PDF do mapa do UAU" (em Nova cotação) monta a cotação com nº, data, obra, comprador e todos os itens do "Mapa de Cotação" impresso pelo UAU. O "+" no cabeçalho da coluna de cada fornecedor (ou soltar o arquivo em cima dele) anexa o PDF ou a foto do orçamento e já lê quantidade, preço e total de cada linha (PDF com texto direto; PDF escaneado ou foto pela leitura da imagem no próprio navegador, sem mandar o arquivo para fora), liga cada linha ao item da cotação pelo nome e pela quantidade e mostra tudo para conferir antes de gravar. O 📎 ao lado do "+" mostra os arquivos já recebidos daquele fornecedor (abrir, "Ler preços" de novo, tirar).
- `supabase/orcamento.sql`: orçamento de cada obra (aba Insumos do .xlsm, importado pelo botão "Orçamentos das obras", sem mão de obra) e a ligação IC → código M.xx. Vira a coluna "ZR3 · Orçamento" do mapa, como a coluna da ZR3 no mapa do UAU.
- `supabase/config.sql`: guarda o link da pasta "Drive de compras" (botão 📁 no alto da lista; o ✎ troca o link). Fica no banco, e não no código, porque este repositório é público.

## Instalação (uma vez, uns 20 minutos)

### 1. Criar o projeto no Supabase
1. Entre em https://supabase.com com o e-mail da ZR3 e crie uma organização "ZR3".
2. **New project** → nome `cotacoes-zr3`, região **South America (São Paulo)**, guarde a senha do banco num lugar seguro.

### 2. Criar o banco
1. No projeto, abra **SQL Editor** → **New query**.
2. Cole o conteúdo inteiro de `supabase/schema.sql` e clique em **Run**. Deve aparecer "Success".
   Depois faça o mesmo, nesta ordem, com `supabase/historico.sql` (histórico de compras do UAU), `supabase/fornecedor.sql` (link para o fornecedor preencher), `supabase/orcamento.sql` (orçamento das obras), `supabase/config.sql` (link do Drive de compras) e `supabase/equipe.sql` (papéis e etapas).
   Sem o `equipe.sql`, o site fica só para olhar.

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
Cada login precisa de uma linha na tabela `public.equipe`. Ela só muda pelo **SQL Editor** (o site só lê a linha da própria pessoa; ninguém se dá papel pelo site).

| Papel | O que faz |
|---|---|
| `compras` | monta a cotação, faz a ordem de compra (OC) no UAU e lança o nº e o PDF, faz o pedido e anota a previsão de entrega |
| `diretoria` | a única que aprova a cotação (etapa 2) e a OC (etapa 5); pode devolver com o motivo |
| `gerente_obras` | vê tudo e confirma a chegada do material em qualquer obra; não aprova nem monta |
| `obra` | confirma a chegada do material, item por item. Com `obra_id`, só vê e só confirma as cotações daquela obra; sem `obra_id`, todas as obras. Não vê o mapa de preços |

Sem linha na tabela: o site mostra "Seu acesso ainda não foi liberado" e fica só para olhar.

`obra_id` é o mesmo id da obra em **Orçamentos das obras** (tabela `public.orcamentos`). Para ver os ids:
```sql
select obra_id, nome from public.orcamentos order by nome;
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
Se aparecer "0 rows", o e-mail não bate com nenhum login criado. Na tela e no histórico aparece **nome + cargo** (há pessoas com o mesmo primeiro nome). Para tirar o acesso: `delete from public.equipe where usuario = 'maria';`.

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

A cotação fica **Concluída** quando tudo chegou; se chegou só uma parte, fica **Entrega parcial**.
As travas também valem no banco: a etapa só muda pela função `cotacao_etapa`, que confere o papel; depois de aprovada, preço, item e escolha não mudam mais (só reabrindo); a obra só grava a chegada do material.
Cotações antigas continuam valendo: "Em cotação" = etapa 1, "Aguardando aprovação" = etapa 2 (agora só falta a diretoria), "Aprovada" = etapa 3 e "Pedido feito" = etapa 7 (falta a obra confirmar).

## Custos
O plano grátis do Supabase (500 MB de banco e 1 GB de arquivos) deve bastar para as cotações por bastante tempo. Projetos grátis param depois de uma semana sem uso e voltam com um clique no painel. Se isso atrapalhar, o plano Pro custa US$ 25 por mês.

## Próximos passos
- Ler os preços do PDF do fornecedor automaticamente.
- Receber os orçamentos por um número de WhatsApp da empresa (API oficial da Meta).
- Levar o módulo para dentro do Cheki.
