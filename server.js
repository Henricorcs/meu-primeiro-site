'use strict';

/* =========================================================
   Minhas Finanças — servidor
   Serve o site, cuida das contas (cadastro, login e sessão)
   e guarda os lançamentos de cada conta num banco SQLite.
   Não usa pacotes de fora: só módulos do próprio Node (22.13+).
   ========================================================= */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');

const scrypt = promisify(crypto.scrypt);

const PORTA = Number(process.env.PORT) || 3000;
const PASTA_DADOS = process.env.DATA_DIR || path.join(__dirname, 'data');
const PASTA_PUBLICA = path.join(__dirname, 'public');
// Atrás do proxy do Easypanel (Traefik) o IP real e o https vêm nos cabeçalhos X-Forwarded-*
const CONFIAR_PROXY = process.env.TRUST_PROXY === '1';
// '1' força o cookie só em https, '0' desliga; vazio = descobre pelo proxy
const COOKIE_SEGURO = process.env.COOKIE_SECURE || '';

const MINUTO = 60 * 1000;
const HORA = 60 * MINUTO;
const DURACAO_SESSAO = 30 * 24 * HORA;
const NOME_COOKIE = 'sessao';
const LIMITE_CORPO = 5 * 1024 * 1024;  // 5 MB: cabe um backup grande
const MAX_LANCAMENTOS = 50000;         // por conta

// Senhas fáceis demais, recusadas no cadastro
const SENHAS_FRACAS = new Set([
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000', '12341234',
  'password', 'password1', 'senha123', 'senha1234', 'qwertyui', 'abcdefgh', 'abc12345', 'iloveyou',
]);


/* ---------------- Banco de dados ---------------- */

fs.mkdirSync(PASTA_DADOS, { recursive: true });
const db = new DatabaseSync(path.join(PASTA_DADOS, 'financas.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS usuarios (
    id         INTEGER PRIMARY KEY,
    nome       TEXT    NOT NULL,
    email      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    senha_hash TEXT    NOT NULL,
    criado_em  INTEGER NOT NULL
  );

  -- Guardamos só o hash do token: quem copiar o banco não consegue usar as sessões
  CREATE TABLE IF NOT EXISTS sessoes (
    token_hash TEXT    PRIMARY KEY,
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    expira_em  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessoes_por_usuario ON sessoes(usuario_id);

  -- Valores em centavos, como no site
  CREATE TABLE IF NOT EXISTS lancamentos (
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    id         TEXT    NOT NULL,
    tipo       TEXT    NOT NULL CHECK (tipo IN ('despesa', 'receita')),
    descricao  TEXT    NOT NULL,
    categoria  TEXT    NOT NULL,
    valor      INTEGER NOT NULL CHECK (valor > 0),
    data       TEXT    NOT NULL,
    criado     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (usuario_id, id)
  );
`);

const sql = {
  usuarioPorEmail: db.prepare('SELECT id, nome, email, senha_hash FROM usuarios WHERE email = ?'),
  criarUsuario: db.prepare('INSERT INTO usuarios (nome, email, senha_hash, criado_em) VALUES (?, ?, ?, ?)'),

  criarSessao: db.prepare('INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, ?, ?)'),
  sessao: db.prepare(`
    SELECT u.id, u.nome, u.email, s.expira_em
    FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
    WHERE s.token_hash = ?`),
  renovarSessao: db.prepare('UPDATE sessoes SET expira_em = ? WHERE token_hash = ?'),
  apagarSessao: db.prepare('DELETE FROM sessoes WHERE token_hash = ?'),
  apagarSessoesVencidas: db.prepare('DELETE FROM sessoes WHERE expira_em < ?'),

  listar: db.prepare(`
    SELECT id, tipo, descricao, categoria, valor, data, criado
    FROM lancamentos WHERE usuario_id = ? ORDER BY data, criado`),
  contar: db.prepare('SELECT COUNT(*) AS n FROM lancamentos WHERE usuario_id = ?'),
  existe: db.prepare('SELECT 1 AS sim FROM lancamentos WHERE usuario_id = ? AND id = ?'),
  gravar: db.prepare(`
    INSERT INTO lancamentos (usuario_id, id, tipo, descricao, categoria, valor, data, criado)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (usuario_id, id) DO UPDATE SET
      tipo = excluded.tipo, descricao = excluded.descricao, categoria = excluded.categoria,
      valor = excluded.valor, data = excluded.data`),
  inserirSeNovo: db.prepare(`
    INSERT OR IGNORE INTO lancamentos (usuario_id, id, tipo, descricao, categoria, valor, data, criado)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  apagar: db.prepare('DELETE FROM lancamentos WHERE usuario_id = ? AND id = ?'),
  apagarTodos: db.prepare('DELETE FROM lancamentos WHERE usuario_id = ?'),
};

function transacao(fazer) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const resultado = fazer();
    db.exec('COMMIT');
    return resultado;
  } catch (erro) {
    db.exec('ROLLBACK');
    throw erro;
  }
}


/* ---------------- Erros e respostas ---------------- */

class ErroHttp extends Error {
  constructor(status, mensagem, extras = {}) {
    super(mensagem);
    this.status = status;
    this.campo = extras.campo;
    this.espera = extras.espera;
  }
}

function enviarJson(res, status, dados) {
  const corpo = JSON.stringify(dados);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(corpo),
    'Cache-Control': 'no-store',
  });
  res.end(corpo);
}

function enviarTexto(res, status, texto) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(texto);
}

function redirecionar(res, destino) {
  res.writeHead(302, { Location: destino, 'Cache-Control': 'no-store' });
  res.end();
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function cabecalhosDeSeguranca(req, res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (ehHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
}


/* ---------------- Arquivos do site ---------------- */

// Lidos uma vez ao iniciar. Só estes arquivos são servidos (nada de caminho livre).
function arquivo(nome, tipo) {
  const conteudo = fs.readFileSync(path.join(PASTA_PUBLICA, nome));
  const etag = `"${crypto.createHash('sha1').update(conteudo).digest('base64url')}"`;
  return { conteudo, tipo, etag };
}

const PAGINA_APP = arquivo('index.html', 'text/html; charset=utf-8');
const PAGINA_ENTRAR = arquivo('entrar.html', 'text/html; charset=utf-8');
const ESTATICOS = {
  '/style.css': arquivo('style.css', 'text/css; charset=utf-8'),
  '/script.js': arquivo('script.js', 'text/javascript; charset=utf-8'),
  '/entrar.js': arquivo('entrar.js', 'text/javascript; charset=utf-8'),
  '/tema.js': arquivo('tema.js', 'text/javascript; charset=utf-8'),
  '/favicon.svg': arquivo('favicon.svg', 'image/svg+xml'),
};

function enviarArquivo(req, res, arq, { pagina = false } = {}) {
  const cabecalhos = { 'Content-Type': arq.tipo };
  if (pagina) {
    cabecalhos['Cache-Control'] = 'no-store';   // depende de quem está logado
  } else {
    cabecalhos['Cache-Control'] = 'no-cache';   // o navegador confere a versão a cada visita
    cabecalhos.ETag = arq.etag;
    if (req.headers['if-none-match'] === arq.etag) {
      res.writeHead(304, cabecalhos);
      return res.end();
    }
  }
  cabecalhos['Content-Length'] = arq.conteudo.length;
  res.writeHead(200, cabecalhos);
  res.end(req.method === 'HEAD' ? undefined : arq.conteudo);
}


/* ---------------- Pedido: IP, https, cookie, corpo ---------------- */

function ipDe(req) {
  if (CONFIAR_PROXY) {
    // O proxy acrescenta o IP de quem chegou nele no fim da lista; os anteriores podem ser forjados
    const lista = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (lista.length) return lista[lista.length - 1];
  }
  return req.socket.remoteAddress || 'desconhecido';
}

function ehHttps(req) {
  if (COOKIE_SEGURO === '1') return true;
  if (COOKIE_SEGURO === '0') return false;
  if (req.socket.encrypted) return true;
  return CONFIAR_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function lerCookie(req, nome) {
  for (const parte of String(req.headers.cookie || '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) return parte.slice(i + 1).trim();
  }
  return null;
}

/** Bloqueia pedidos que alteram dados vindos de outro site (CSRF). */
function origemConfiavel(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origem = req.headers.origin;
  if (!origem) return true;
  try {
    return new URL(origem).host === req.headers.host;
  } catch {
    return false;
  }
}

function lerJson(req) {
  return new Promise((resolve, reject) => {
    const tipo = String(req.headers['content-type'] || '').toLowerCase();
    if (!tipo.startsWith('application/json')) {
      reject(new ErroHttp(415, 'Envie os dados em JSON.'));
      return;
    }
    const partes = [];
    let tamanho = 0;
    let estourou = false;
    req.on('data', (pedaco) => {
      if (estourou) return;
      tamanho += pedaco.length;
      if (tamanho > LIMITE_CORPO) {
        estourou = true;
        reject(new ErroHttp(413, 'Os dados enviados são grandes demais.'));
        return;
      }
      partes.push(pedaco);
    });
    req.on('end', () => {
      if (estourou) return;
      try {
        resolve(JSON.parse(Buffer.concat(partes).toString('utf8')));
      } catch {
        reject(new ErroHttp(400, 'Os dados enviados não estão em JSON válido.'));
      }
    });
    req.on('error', reject);
  });
}


/* ---------------- Limite de tentativas (contra quem tenta adivinhar senhas) ---------------- */

const contagens = new Map();   // chave -> { n, ate }

function verificarLimite(chave, maximo) {
  const c = contagens.get(chave);
  if (c && c.ate > Date.now() && c.n >= maximo) {
    const espera = Math.ceil((c.ate - Date.now()) / 1000);
    throw new ErroHttp(429, `Muitas tentativas. Tente de novo em ${Math.ceil(espera / 60)} min.`, { espera });
  }
}

function contar(chave, janela) {
  const agora = Date.now();
  let c = contagens.get(chave);
  if (!c || c.ate <= agora) {
    c = { n: 0, ate: agora + janela };
    contagens.set(chave, c);
  }
  c.n += 1;
}

// Faxina: tira contagens vencidas e sessões expiradas
const faxina = setInterval(() => {
  const agora = Date.now();
  for (const [chave, c] of contagens) if (c.ate <= agora) contagens.delete(chave);
  sql.apagarSessoesVencidas.run(agora);
}, 10 * MINUTO);
faxina.unref();
sql.apagarSessoesVencidas.run(Date.now());


/* ---------------- Senhas e sessões ---------------- */

const OPCOES_SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

async function gerarHash(senha) {
  const sal = crypto.randomBytes(16);
  const chave = await scrypt(senha.normalize('NFKC'), sal, 64, OPCOES_SCRYPT);
  const { N, r, p } = OPCOES_SCRYPT;
  return `scrypt$${N}$${r}$${p}$${sal.toString('base64')}$${chave.toString('base64')}`;
}

async function conferirSenha(senha, guardado) {
  const [algoritmo, N, r, p, sal, chave] = String(guardado).split('$');
  if (algoritmo !== 'scrypt' || !sal || !chave) return false;
  const esperado = Buffer.from(chave, 'base64');
  const calculado = await scrypt(senha.normalize('NFKC'), Buffer.from(sal, 'base64'), esperado.length, {
    N: Number(N), r: Number(r), p: Number(p), maxmem: OPCOES_SCRYPT.maxmem,
  });
  return crypto.timingSafeEqual(calculado, esperado);
}

// Usado quando o e-mail não existe, para a resposta demorar o mesmo tanto
let hashFalso;
async function obterHashFalso() {
  hashFalso ??= await gerarHash(crypto.randomBytes(16).toString('hex'));
  return hashFalso;
}

const hashDoToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

function gravarCookie(req, res, valor, segundos) {
  const partes = [`${NOME_COOKIE}=${valor}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${segundos}`];
  if (ehHttps(req)) partes.push('Secure');
  res.setHeader('Set-Cookie', partes.join('; '));
}

function abrirSessao(req, res, usuarioId) {
  const token = crypto.randomBytes(32).toString('base64url');
  sql.criarSessao.run(hashDoToken(token), usuarioId, Date.now() + DURACAO_SESSAO);
  gravarCookie(req, res, token, DURACAO_SESSAO / 1000);
}

/** Quem está logado neste pedido (ou null). Renova a sessão de quem continua usando o site. */
function usuarioDaSessao(req, res) {
  const token = lerCookie(req, NOME_COOKIE);
  if (!token || token.length > 100) return null;
  const hash = hashDoToken(token);
  const s = sql.sessao.get(hash);
  if (!s) return null;
  const agora = Date.now();
  if (s.expira_em <= agora) {
    sql.apagarSessao.run(hash);
    return null;
  }
  if (s.expira_em - agora < DURACAO_SESSAO / 2) {
    sql.renovarSessao.run(agora + DURACAO_SESSAO, hash);
    gravarCookie(req, res, token, DURACAO_SESSAO / 1000);
  }
  return { id: s.id, nome: s.nome, email: s.email, tokenHash: hash };
}


/* ---------------- Validação ---------------- */

const RE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RE_DATA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function texto(valor, maximo) {
  return typeof valor === 'string' ? valor.trim().slice(0, maximo) : '';
}

function normalizarEmail(valor) {
  const email = texto(valor, 255).toLowerCase();
  return email.length <= 254 && RE_EMAIL.test(email) ? email : null;
}

/** Confere um lançamento recebido e devolve limpo, ou null. */
function validarLancamento(l, idDaUrl) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
  const id = idDaUrl ?? l.id;
  if (typeof id !== 'string' || !RE_ID.test(id)) return null;
  if (l.tipo !== 'despesa' && l.tipo !== 'receita') return null;
  const valor = Number(l.valor);
  if (!Number.isSafeInteger(valor) || valor <= 0 || valor > 1e13) return null;
  if (typeof l.data !== 'string' || !RE_DATA.test(l.data)) return null;
  const criado = Number(l.criado);
  return {
    id,
    tipo: l.tipo,
    descricao: texto(l.descricao, 80) || 'Sem descrição',
    categoria: texto(l.categoria, 40) || 'Outros',
    valor,
    data: l.data,
    criado: Number.isSafeInteger(criado) && criado > 0 ? criado : 0,
  };
}

/** Lista de lançamentos de um backup: valida, tira repetidos e respeita o limite. */
function validarLista(corpo) {
  const lista = corpo && Array.isArray(corpo.lancamentos) ? corpo.lancamentos : null;
  if (!lista) throw new ErroHttp(400, 'Envie a lista de lançamentos.');
  const porId = new Map();
  for (const item of lista) {
    const l = validarLancamento(item);
    if (l) porId.set(l.id, l);
  }
  if (porId.size > MAX_LANCAMENTOS) throw new ErroHttp(413, `Uma conta pode ter até ${MAX_LANCAMENTOS} lançamentos.`);
  return [...porId.values()];
}

const valoresDe = (usuarioId, l) => [usuarioId, l.id, l.tipo, l.descricao, l.categoria, l.valor, l.data, l.criado];


/* ---------------- Rotas: contas ---------------- */

async function cadastrar(req, res) {
  const chaveIp = `cadastro:${ipDe(req)}`;
  verificarLimite(chaveIp, 10);

  const corpo = await lerJson(req);
  const nome = texto(corpo?.nome, 60);
  const email = normalizarEmail(corpo?.email);
  const senha = typeof corpo?.senha === 'string' ? corpo.senha : '';

  if (!nome) throw new ErroHttp(400, 'Digite seu nome.', { campo: 'nome' });
  if (!email) throw new ErroHttp(400, 'Digite um e-mail válido, por exemplo voce@gmail.com.', { campo: 'email' });
  if (senha.length < 8) throw new ErroHttp(400, 'A senha precisa ter pelo menos 8 caracteres.', { campo: 'senha' });
  if (senha.length > 200) throw new ErroHttp(400, 'A senha pode ter no máximo 200 caracteres.', { campo: 'senha' });
  if (SENHAS_FRACAS.has(senha.toLowerCase()) || senha.toLowerCase() === email) {
    throw new ErroHttp(400, 'Essa senha é fácil de adivinhar. Escolha outra.', { campo: 'senha' });
  }
  if (sql.usuarioPorEmail.get(email)) {
    throw new ErroHttp(409, 'Já existe uma conta com esse e-mail. Use a aba "Entrar".', { campo: 'email' });
  }

  const hash = await gerarHash(senha);
  let id;
  try {
    id = Number(sql.criarUsuario.run(nome, email, hash, Date.now()).lastInsertRowid);
  } catch (erro) {
    if (/UNIQUE/i.test(String(erro.message))) {
      throw new ErroHttp(409, 'Já existe uma conta com esse e-mail. Use a aba "Entrar".', { campo: 'email' });
    }
    throw erro;
  }
  contar(chaveIp, HORA);
  abrirSessao(req, res, id);
  enviarJson(res, 201, { nome, email });
}

async function entrar(req, res) {
  const chaveIp = `login-ip:${ipDe(req)}`;
  verificarLimite(chaveIp, 30);
  contar(chaveIp, 15 * MINUTO);

  const corpo = await lerJson(req);
  const email = normalizarEmail(corpo?.email);
  const senha = typeof corpo?.senha === 'string' ? corpo.senha.slice(0, 200) : '';
  if (!email || !senha) throw new ErroHttp(400, 'Digite seu e-mail e sua senha.');

  const chaveEmail = `login-email:${email}`;
  verificarLimite(chaveEmail, 10);

  const usuario = sql.usuarioPorEmail.get(email);
  const confere = await conferirSenha(senha, usuario ? usuario.senha_hash : await obterHashFalso());
  if (!usuario || !confere) {
    contar(chaveEmail, 15 * MINUTO);
    throw new ErroHttp(401, 'E-mail ou senha incorretos.', { campo: 'senha' });
  }
  contagens.delete(chaveEmail);
  abrirSessao(req, res, usuario.id);
  enviarJson(res, 200, { nome: usuario.nome, email: usuario.email });
}

function sair(req, res) {
  const token = lerCookie(req, NOME_COOKIE);
  if (token) sql.apagarSessao.run(hashDoToken(token));
  gravarCookie(req, res, '', 0);
  enviarJson(res, 200, { ok: true });
}


/* ---------------- Rotas: lançamentos ---------------- */

function listar(usuario) {
  return sql.listar.all(usuario.id).map((l) => ({ ...l }));
}

async function gravarUm(req, res, usuario, id) {
  const l = validarLancamento(await lerJson(req), id);
  if (!l) throw new ErroHttp(400, 'Lançamento inválido.');
  if (!sql.existe.get(usuario.id, id) && sql.contar.get(usuario.id).n >= MAX_LANCAMENTOS) {
    throw new ErroHttp(413, `Uma conta pode ter até ${MAX_LANCAMENTOS} lançamentos.`);
  }
  sql.gravar.run(...valoresDe(usuario.id, l));
  enviarJson(res, 200, { lancamento: l });
}

/** Restaurar backup: troca todos os lançamentos da conta pelos enviados. */
async function substituirTodos(req, res, usuario) {
  const lista = validarLista(await lerJson(req));
  transacao(() => {
    sql.apagarTodos.run(usuario.id);
    for (const l of lista) sql.gravar.run(...valoresDe(usuario.id, l));
  });
  enviarJson(res, 200, { lancamentos: listar(usuario) });
}

/** Trazer os dados que estavam só no navegador: junta, sem apagar nada. */
async function importar(req, res, usuario) {
  const lista = validarLista(await lerJson(req));
  const importados = transacao(() => {
    let novos = 0;
    for (const l of lista) novos += Number(sql.inserirSeNovo.run(...valoresDe(usuario.id, l)).changes);
    if (sql.contar.get(usuario.id).n > MAX_LANCAMENTOS) {
      throw new ErroHttp(413, `Uma conta pode ter até ${MAX_LANCAMENTOS} lançamentos.`);
    }
    return novos;
  });
  enviarJson(res, 200, { importados, lancamentos: listar(usuario) });
}


/* ---------------- Roteamento ---------------- */

async function rotaApi(req, res, caminho, metodo) {
  if (metodo !== 'GET' && metodo !== 'HEAD' && !origemConfiavel(req)) {
    throw new ErroHttp(403, 'Pedido de outro site bloqueado.');
  }

  if (caminho === '/api/cadastro' && metodo === 'POST') return cadastrar(req, res);
  if (caminho === '/api/entrar' && metodo === 'POST') return entrar(req, res);
  if (caminho === '/api/sair' && metodo === 'POST') return sair(req, res);

  const usuario = usuarioDaSessao(req, res);
  if (!usuario) throw new ErroHttp(401, 'Sua sessão terminou. Entre de novo.');

  if (caminho === '/api/eu' && metodo === 'GET') {
    return enviarJson(res, 200, { nome: usuario.nome, email: usuario.email });
  }
  if (caminho === '/api/lancamentos') {
    if (metodo === 'GET') return enviarJson(res, 200, { lancamentos: listar(usuario) });
    if (metodo === 'PUT') return substituirTodos(req, res, usuario);
  }
  if (caminho === '/api/lancamentos/importar' && metodo === 'POST') return importar(req, res, usuario);

  const item = caminho.match(/^\/api\/lancamentos\/([A-Za-z0-9_-]{1,64})$/);
  if (item) {
    if (metodo === 'PUT') return gravarUm(req, res, usuario, item[1]);
    if (metodo === 'DELETE') {
      sql.apagar.run(usuario.id, item[1]);
      return enviarJson(res, 200, { ok: true });
    }
  }
  throw new ErroHttp(404, 'Endereço não encontrado.');
}

async function rotear(req, res) {
  const caminho = new URL(req.url, 'http://local').pathname;
  const metodo = req.method;

  if (caminho.startsWith('/api/')) return rotaApi(req, res, caminho, metodo);

  if (caminho === '/saude') {
    db.prepare('SELECT 1').get();
    return enviarJson(res, 200, { ok: true });
  }

  if (metodo !== 'GET' && metodo !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return enviarTexto(res, 405, 'Método não permitido.');
  }

  if (caminho === '/' || caminho === '/index.html') {
    if (!usuarioDaSessao(req, res)) return redirecionar(res, '/entrar');
    return enviarArquivo(req, res, PAGINA_APP, { pagina: true });
  }
  if (caminho === '/entrar' || caminho === '/entrar.html') {
    if (usuarioDaSessao(req, res)) return redirecionar(res, '/');
    return enviarArquivo(req, res, PAGINA_ENTRAR, { pagina: true });
  }

  const estatico = ESTATICOS[caminho];
  if (estatico) return enviarArquivo(req, res, estatico);

  return enviarTexto(res, 404, 'Página não encontrada.');
}

const servidor = http.createServer(async (req, res) => {
  cabecalhosDeSeguranca(req, res);
  try {
    await rotear(req, res);
  } catch (erro) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (erro instanceof ErroHttp) {
      if (erro.status === 413) res.setHeader('Connection', 'close');
      if (erro.espera) res.setHeader('Retry-After', String(erro.espera));
      enviarJson(res, erro.status, { erro: erro.message, campo: erro.campo });
      return;
    }
    console.error(new Date().toISOString(), req.method, req.url, erro);
    enviarJson(res, 500, { erro: 'Erro no servidor. Tente de novo em instantes.' });
  }
});

servidor.listen(PORTA, () => {
  console.log(`Minhas Finanças no ar na porta ${PORTA} (dados em ${PASTA_DADOS})`);
});

function encerrar() {
  servidor.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', encerrar);
process.on('SIGINT', encerrar);
