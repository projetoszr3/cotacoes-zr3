// Copia para a função drive (index.ts) as funções de leitura de orçamento do site (js/app.js e js/drive.js):
// o servidor arruma os arquivos soltos no Drive com A MESMA regra do "+" do site.
//   node supabase/functions/drive/leitura-gerar.mjs        (grava o bloco no index.ts)
// O teste (supabase/testes/drive-teste.mjs) confere que o bloco do index.ts está igual ao que sairia daqui.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '../../..');
export const INDEX = path.join(AQUI, 'index.ts');
export const INICIO = '// ==== LEITURA: gerado por leitura-gerar.mjs a partir de js/app.js e js/drive.js. NÃO EDITE AQUI. ====';
export const FIM = '// ==== FIM DA LEITURA ====';

const NOMES = {
  'js/app.js': ['parseNum', 'semAcentoMin', 'PARADAS', 'tokens', 'parecido', 'OBRA_PARADAS', 'linhasDoTexto', 'RX_NUM_BR', 'RX_UNID',
    'linhasFornecedor', 'fatorUnid', 'qtdBate', 'descSolta', 'MM_POL', 'bitolas', 'pontosBitola', 'casarLinhas', 'nomeDoArquivo'],
  'js/drive.js': ['ehPdf', 'ehPdfOuImagem', 'jaNoPadraoArq', 'PALAVRAS_EMPRESA', 'NAO_E_EMPRESA', 'inicioInteiro', 'PALAVRAS_EMPRESA_J',
    'NAO_JUNTO', 'GENERICAS', 'nomeEmpresaDoTexto', 'colunaDoFornecedor', 'fornecedorDoArquivo', 'ehDestaCotacao', 'pontosDaCotacao', 'copiaN'],
};

/* uma declaração de nível de cima: "function X(" até a linha "}" na coluna 0; "const X =" numa linha só */
function pegar(linhas, nome, arq) {
  const k = linhas.findIndex(l => new RegExp('^(async\\s+)?function\\s+' + nome + '\\s*\\(|^const\\s+' + nome + '\\s*=').test(l));
  if (k < 0) throw new Error(`${arq}: não achei "${nome}"`);
  const l0 = linhas[k];
  if (/^const/.test(l0)) {
    if (!/;\s*(\/\/.*)?$/.test(l0)) throw new Error(`${arq}: "${nome}" tem de ficar numa linha só`);
    return l0;
  }
  const abre = (l0.match(/{/g) || []).length, fecha = (l0.match(/}/g) || []).length;
  if (abre && abre === fecha && /}\s*$/.test(l0)) return l0;
  for (let j = k + 1; j < linhas.length; j++) if (linhas[j] === '}') return linhas.slice(k, j + 1).join('\n');
  throw new Error(`${arq}: não achei o fim de "${nome}"`);
}

export function gerarLeitura() {
  const partes = [];
  for (const [arq, nomes] of Object.entries(NOMES)) {
    const linhas = fs.readFileSync(path.join(RAIZ, arq), 'utf8').replace(/\r\n/g, '\n').split('\n');
    for (const n of nomes) partes.push(pegar(linhas, n, arq));
  }
  const todos = Object.values(NOMES).flat();
  return [INICIO,
    '// deno-lint-ignore-file',
    '// @ts-ignore: código do site (JavaScript), sem tipos',
    'const LEITURA: any = (() => {',
    ...partes,
    `  return { ${todos.join(', ')} };`,
    '})();',
    FIM].join('\n');
}

export function blocoAtual(texto) {
  const t = texto.replace(/\r\n/g, '\n');
  const i = t.indexOf(INICIO), j = t.indexOf(FIM);
  return i < 0 || j < 0 ? null : t.slice(i, j + FIM.length);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let s = fs.readFileSync(INDEX, 'utf8');
  const crlf = s.includes('\r\n');
  s = s.replace(/\r\n/g, '\n');
  const velho = blocoAtual(s);
  if (!velho) throw new Error('index.ts sem as marcas do bloco de leitura');
  const novo = gerarLeitura();
  s = s.replace(velho, () => novo);   // função: o código tem "$1" que o replace leria como padrão
  if (crlf) s = s.replace(/\n/g, '\r\n');
  fs.writeFileSync(INDEX, s);
  console.log('bloco de leitura atualizado no index.ts');
}
