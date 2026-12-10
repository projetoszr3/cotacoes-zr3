# Cotações ZR3

Mapa de cotação digital da ZR3 Empreendimentos. Substitui o mapa impresso do UAU, que sai em duas folhas, e a pilha de orçamentos em papel.

- Lança os itens (ou cola do Excel ou do UAU) e o preço de cada fornecedor.
- Compara tudo numa tela: o menor preço de cada item fica em verde, com a variação frente à última compra.
- Escolhe de quem comprar, item por item, e mostra o total e a economia.
- Aprovação digital de Compras e da Diretoria, com nome e hora.
- Guarda o nº do pedido e o PDF do orçamento de cada fornecedor. Dá para arrastar o arquivo do WhatsApp Web.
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
- `supabase/schema.sql`: tabela, permissões, função de gravação e pasta de anexos
- `supabase/fornecedor.sql` + `fornecedor.html`: link secreto por fornecedor (vale 15 dias e só enquanto a cotação está "Em cotação"); o fornecedor, sem login, preenche preço, marca, frete, pagamento, prazo e validade, que caem direto na coluna dele. Ele só enxerga a própria coluna.
- `supabase/historico.sql`: histórico de compras do UAU (importado pelo botão "Histórico do UAU", a partir do relatório "Feedback de compras" em .xlsx) e o resumo por IC usado no mapa: última compra, melhor 12 meses, melhor 3 anos
- **PDFs**: "Criar pelo PDF do mapa do UAU" (em Nova cotação) monta a cotação com nº, data, obra, comprador e todos os itens do "Mapa de Cotação" impresso pelo UAU. Em cada PDF anexado ao fornecedor, "Ler preços" lê quantidade, preço e total de cada linha (PDF com texto direto; PDF escaneado ou foto pela leitura da imagem no próprio navegador, sem mandar o arquivo para fora), liga cada linha ao item da cotação pelo nome e pela quantidade e mostra tudo para conferir antes de gravar.
- `supabase/orcamento.sql`: orçamento de cada obra (aba Insumos do .xlsm, importado pelo botão "Orçamentos das obras", sem mão de obra) e a ligação IC → código M.xx. Vira a coluna "ZR3 · Orçamento" do mapa, como a coluna da ZR3 no mapa do UAU.
- `supabase/config.sql`: guarda o link da pasta "Drive de compras" (botão 📁 no alto da lista; o ✎ troca o link). Fica no banco, e não no código, porque este repositório é público.

## Instalação (uma vez, uns 20 minutos)

### 1. Criar o projeto no Supabase
1. Entre em https://supabase.com com o e-mail da ZR3 e crie uma organização "ZR3".
2. **New project** → nome `cotacoes-zr3`, região **South America (São Paulo)**, guarde a senha do banco num lugar seguro.

### 2. Criar o banco
1. No projeto, abra **SQL Editor** → **New query**.
2. Cole o conteúdo inteiro de `supabase/schema.sql` e clique em **Run**. Deve aparecer "Success".
   Depois faça o mesmo com `supabase/historico.sql` (histórico de compras do UAU) `supabase/fornecedor.sql` (link para o fornecedor preencher) `supabase/orcamento.sql` (orçamento das obras) e `supabase/config.sql` (link do Drive de compras).

### 3. Fechar o cadastro e criar os usuários
1. **Authentication → Sign In / Providers → Email**: deixe o Email ligado e **desligue "Allow new users to sign up"**. Assim só entra quem for cadastrado.
2. **Authentication → Users → Add user → Create new user**: e-mail e senha de cada pessoa (compras, diretoria…), com **Auto Confirm User** marcado.
3. No primeiro acesso, o sistema pede o nome de cada pessoa. Esse nome aparece nas aprovações.

### 4. Ligar a página ao banco
1. **Project Settings → API** (ou o botão **Connect**): copie a **Project URL** e a chave **anon / publishable**.
2. Cole as duas em `js/config.js` e faça commit.
   - A chave anon é pública por natureza. Quem protege os dados é o login com as permissões do `schema.sql`.
   - **Nunca** coloque aqui a chave `service_role` / `secret`.

### 5. Publicar
- **GitHub Pages** (Settings → Pages → Deploy from branch → `main` / root). No plano grátis do GitHub, isso só funciona com o repositório **público**. O código não tem dado nenhum da empresa: preços, fornecedores e PDFs ficam no Supabase, atrás do login.
- Depois, em **Supabase → Authentication → URL Configuration**, coloque o endereço do site em **Site URL**.
- Para testar antes de publicar, abra o `index.html` direto no navegador.

## Custos
O plano grátis do Supabase (500 MB de banco e 1 GB de arquivos) deve bastar para as cotações por bastante tempo. Projetos grátis param depois de uma semana sem uso e voltam com um clique no painel. Se isso atrapalhar, o plano Pro custa US$ 25 por mês.

## Próximos passos
- Restringir o botão "Aprovar" da Diretoria a pessoas específicas.
- Ler os preços do PDF do fornecedor automaticamente.
- Receber os orçamentos por um número de WhatsApp da empresa (API oficial da Meta).
- Levar o módulo para dentro do Cheki.
