'use strict';

/* =========================================================
   Minhas Finanças
   Os lançamentos ficam salvos na conta de quem está logado,
   no servidor (veja server.js). O tema fica no navegador.
   Os valores são guardados em CENTAVOS (números inteiros)
   para não ter erro de arredondamento: R$ 12,50 = 1250.
   ========================================================= */

// Onde a primeira versão do site (antes do login) guardava os lançamentos
const CHAVE_ANTIGA = 'minhas-financas:lancamentos:v1';
const CHAVE_IMPORTACAO_RECUSADA = 'minhas-financas:importacao-recusada:';
const CHAVE_TEMA = 'minhas-financas:tema';

const CATEGORIAS = {
  despesa: ['Moradia', 'Alimentação', 'Transporte', 'Contas e assinaturas', 'Lazer', 'Saúde', 'Educação', 'Compras', 'Outros'],
  receita: ['Salário', 'Renda extra', 'Investimentos', 'Presentes', 'Outros'],
};

// Cada categoria de despesa tem uma cor fixa (1 a 8). O que não está aqui aparece como "Outros".
const COR_CATEGORIA = {
  'Moradia': 1,
  'Alimentação': 2,
  'Transporte': 3,
  'Contas e assinaturas': 4,
  'Lazer': 5,
  'Saúde': 6,
  'Educação': 7,
  'Compras': 8,
};

// Nomes usados na primeira versão do site, convertidos ao carregar
const CATEGORIAS_ANTIGAS = { 'Contas da casa': 'Contas e assinaturas', 'Assinaturas': 'Contas e assinaturas' };

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const moedaCompacta = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 });
const porcento = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0 });

const $ = (seletor) => document.querySelector(seletor);

const janela = $('#janela');
const form = $('#form-lancamento');
const campoDescricao = $('#descricao');
const campoValor = $('#valor');
const campoData = $('#data');
const campoCategoria = $('#categoria');
const tooltip = $('#tooltip');

const estado = {
  usuario: null,           // { nome, email } de quem está logado
  lancamentos: [],         // vêm do servidor ao abrir a página
  mes: mesDe(hojeISO()),   // mês na tela, formato 'AAAA-MM'
  filtro: 'todos',         // 'todos' | 'despesa' | 'receita'
  busca: '',
  editandoId: null,
};


/* ---------------- Datas ---------------- */

function isoDe(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function hojeISO() {
  return isoDe(new Date());
}

function mesDe(dataISO) {
  return dataISO.slice(0, 7);
}

function partesMes(mes) {
  return mes.split('-').map(Number);
}

function somarMeses(mes, n) {
  const [ano, m] = partesMes(mes);
  const d = new Date(ano, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function diferencaMeses(de, ate) {
  const [a1, m1] = partesMes(de);
  const [a2, m2] = partesMes(ate);
  return (a2 * 12 + m2) - (a1 * 12 + m1);
}

function dataDoMes(mes) {
  const [ano, m] = partesMes(mes);
  return new Date(ano, m - 1, 1);
}

const maiuscula = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1);

/** "Dezembro de 2026" */
function nomeMes(mes) {
  return maiuscula(dataDoMes(mes).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }));
}

/** "dezembro" */
function nomeMesSo(mes) {
  return dataDoMes(mes).toLocaleDateString('pt-BR', { month: 'long' });
}

/** "dez/26" */
function nomeMesCurto(mes) {
  const curto = dataDoMes(mes).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  return `${curto}/${mes.slice(2, 4)}`;
}

/** "Hoje, 7 de dezembro" / "Domingo, 20 de dezembro" */
function rotuloDia(dataISO) {
  const [a, m, d] = dataISO.split('-').map(Number);
  const data = new Date(a, m - 1, d);
  const diaMes = data.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  const ontem = new Date();
  ontem.setDate(ontem.getDate() - 1);
  if (dataISO === hojeISO()) return `Hoje, ${diaMes}`;
  if (dataISO === isoDe(ontem)) return `Ontem, ${diaMes}`;
  return `${maiuscula(data.toLocaleDateString('pt-BR', { weekday: 'long' }))}, ${diaMes}`;
}

/** Data sugerida no formulário: hoje, ou o dia 1º do mês que está na tela. */
function dataPadrao() {
  const hoje = hojeISO();
  return mesDe(hoje) === estado.mes ? hoje : `${estado.mes}-01`;
}


/* ---------------- Valores e textos ---------------- */

const formatarValor = (centavos) => moeda.format(centavos / 100);

/** "+ R$ 10,00" ou "− R$ 10,00" */
function formatarAssinado(centavos) {
  if (centavos > 0) return `+ ${formatarValor(centavos)}`;
  if (centavos < 0) return `− ${formatarValor(-centavos)}`;
  return formatarValor(0);
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/** Remove acentos e maiúsculas, para a busca achar "onibus" em "Ônibus". */
const normalizarTexto = (texto) => texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * Lê o que a pessoa digitou e devolve em centavos.
 * Aceita "1.234,56", "1234,56", "1234.56", "R$ 50" e "1.500".
 */
function lerValor(texto) {
  let s = String(texto).trim().replace(/R\$|\s/g, '');
  if (!s) return null;
  if (s.includes(',')) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');            // "1.500" = mil e quinhentos
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const centavos = Math.round(Number(s) * 100);
  return centavos > 0 ? centavos : null;
}


/* ---------------- Salvar e carregar ---------------- */

function novoId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** Confere um lançamento (vindo do navegador ou de um backup) e devolve limpo, ou null. */
function normalizar(l) {
  if (!l || typeof l !== 'object') return null;
  if (l.tipo !== 'despesa' && l.tipo !== 'receita') return null;
  const valor = Number(l.valor);
  if (!Number.isInteger(valor) || valor <= 0) return null;
  if (typeof l.data !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(l.data)) return null;
  let categoria = String(l.categoria ?? '').trim().slice(0, 40) || 'Outros';
  if (l.tipo === 'despesa' && CATEGORIAS_ANTIGAS[categoria]) categoria = CATEGORIAS_ANTIGAS[categoria];
  return {
    id: typeof l.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(l.id) ? l.id : novoId(),
    tipo: l.tipo,
    descricao: String(l.descricao ?? '').trim().slice(0, 80) || 'Sem descrição',
    categoria,
    valor,
    data: l.data,
    criado: Number(l.criado) || 0,
  };
}

/** Conversa com o servidor. Se a sessão acabou, volta para a tela de login. */
async function api(metodo, caminho, corpo) {
  const opcoes = { method: metodo, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
  if (corpo !== undefined) {
    opcoes.headers['Content-Type'] = 'application/json';
    opcoes.body = JSON.stringify(corpo);
  }
  let resposta;
  try {
    resposta = await fetch(caminho, opcoes);
  } catch {
    throw new Error('Sem conexão com o servidor. Confira sua internet.');
  }
  if (resposta.status === 401) {
    window.location.href = '/entrar';
    throw new Error('Sua sessão terminou. Entre de novo.');
  }
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) throw new Error(dados.erro || 'Algo deu errado. Tente de novo.');
  return dados;
}

function usarLista(lista) {
  estado.lancamentos = Array.isArray(lista) ? lista.map(normalizar).filter(Boolean) : [];
}

/** Busca no servidor a lista atual de lançamentos e redesenha a tela. */
async function sincronizar() {
  const { lancamentos } = await api('GET', '/api/lancamentos');
  usarLista(lancamentos);
  render();
}

/** Grava uma mudança no servidor. Se falhar, avisa e volta a tela para o que está salvo de verdade. */
async function persistir(fazer) {
  try {
    await fazer();
    return true;
  } catch (erro) {
    aviso(`Não foi possível salvar: ${erro.message}`);
    try { await sincronizar(); } catch { /* sem conexão: a tela fica como está */ }
    return false;
  }
}

const gravarNoServidor = (l) => persistir(() => api('PUT', `/api/lancamentos/${encodeURIComponent(l.id)}`, l));
const apagarNoServidor = (id) => persistir(() => api('DELETE', `/api/lancamentos/${encodeURIComponent(id)}`));

/** Lançamentos que ficaram no navegador, da versão do site sem login: oferece levar para a conta. */
async function trazerDadosDoNavegador() {
  let validos = [];
  try {
    const dados = JSON.parse(localStorage.getItem(CHAVE_ANTIGA) || '[]');
    if (Array.isArray(dados)) validos = dados.map(normalizar).filter(Boolean);
  } catch {
    return;
  }
  if (validos.length === 0) return;

  const chaveRecusa = CHAVE_IMPORTACAO_RECUSADA + estado.usuario.email;
  try { if (localStorage.getItem(chaveRecusa)) return; } catch { return; }

  const pergunta = `Encontramos ${plural(validos.length, 'lançamento salvo', 'lançamentos salvos')} neste navegador, de antes do login.\n\n`
    + 'Quer levar para a sua conta? Assim eles ficam protegidos por senha e aparecem em qualquer aparelho.';
  if (!window.confirm(pergunta)) {
    try { localStorage.setItem(chaveRecusa, '1'); } catch { /* sem problema */ }
    return;
  }
  try {
    const { importados, lancamentos } = await api('POST', '/api/lancamentos/importar', { lancamentos: validos });
    localStorage.removeItem(CHAVE_ANTIGA);
    usarLista(lancamentos);
    render();
    aviso(`${plural(importados, 'lançamento levado', 'lançamentos levados')} para a sua conta`);
  } catch (erro) {
    aviso(`Não foi possível levar os lançamentos: ${erro.message}`);
  }
}

function renderConta() {
  const { nome, email } = estado.usuario;
  $('#rodape-conta').replaceChildren('Conectado como ', el('strong', {}, nome), ` (${email}). Seus lançamentos ficam salvos na sua conta.`);
  $('#btn-sair').title = `Sair da conta (${email})`;
}

async function sair() {
  try { await api('POST', '/api/sair'); } catch { /* sai mesmo assim */ }
  window.location.href = '/entrar';
}


/* ---------------- Cálculos ---------------- */

function lancamentosDoMes(mes) {
  return estado.lancamentos.filter((l) => mesDe(l.data) === mes);
}

function totaisDoMes(mes) {
  let receitas = 0;
  let despesas = 0;
  for (const l of lancamentosDoMes(mes)) {
    if (l.tipo === 'receita') receitas += l.valor;
    else despesas += l.valor;
  }
  return { receitas, despesas, saldo: receitas - despesas };
}

/** Arredonda para cima num número "bonito" (1, 2, 5, 10, 20, 50...) para a escala do gráfico. */
function arredondarEscala(v) {
  if (v <= 0) return 0;
  const potencia = 10 ** Math.floor(Math.log10(v));
  const f = v / potencia;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * potencia;
}

/** Classe de cor do pontinho da categoria. */
function classeCor(l) {
  if (l.tipo === 'receita') return 'serie-receita';
  return `serie-${COR_CATEGORIA[l.categoria] || 0}`;
}


/* ---------------- Ajudantes de tela ---------------- */

/** Cria um elemento: el('p', { class: 'x' }, 'texto', outroElemento) */
function el(tag, atributos = {}, ...filhos) {
  const n = document.createElement(tag);
  for (const [chave, valor] of Object.entries(atributos)) {
    if (valor == null || valor === false) continue;
    if (chave === 'class') n.className = valor;
    else if (chave === 'style') for (const [p, v] of Object.entries(valor)) n.style.setProperty(p, v);
    else if (chave.startsWith('on')) n.addEventListener(chave.slice(2), valor);
    else n.setAttribute(chave, valor === true ? '' : valor);
  }
  n.append(...filhos.filter((f) => f != null && f !== false));
  return n;
}

const ICONES = {
  editar: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.12 2.12 0 0 0-3-3L5 17v3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  excluir: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 7h14M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lua: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  sol: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
};

function botaoIcone(icone, rotulo, aoClicar, classeExtra = '') {
  const b = el('button', { type: 'button', class: `btn-acao ${classeExtra}`.trim(), 'aria-label': rotulo, title: rotulo, onclick: aoClicar });
  b.innerHTML = ICONES[icone];
  return b;
}

/** Escreve uma linha de status com ícone (▲ ▼) e cor. */
function definirStatus(alvo, classeBase, tom, icone, texto) {
  alvo.className = `${classeBase} ${tom}`;
  alvo.replaceChildren(icone ? el('span', { class: 'icone', 'aria-hidden': 'true' }, icone) : '', texto);
}

let temporizadorAviso;
function aviso(texto, acao) {
  const caixa = $('#aviso');
  caixa.replaceChildren(el('span', {}, texto));
  if (acao) {
    caixa.append(el('button', { type: 'button', class: 'aviso-acao', onclick: () => { acao.fazer(); esconderAviso(); } }, acao.rotulo));
  }
  caixa.classList.add('visivel');
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(esconderAviso, acao ? 7000 : 3500);
}

function esconderAviso() {
  $('#aviso').classList.remove('visivel');
}

/* Dica (tooltip) que aparece ao passar o mouse nos gráficos */
function ligarTooltip(alvo, conteudo) {
  alvo.addEventListener('mouseenter', (e) => mostrarTooltip(conteudo(), e.clientX, e.clientY));
  alvo.addEventListener('mousemove', (e) => posicionarTooltip(e.clientX, e.clientY));
  alvo.addEventListener('mouseleave', esconderTooltip);
  alvo.addEventListener('focus', () => {
    const r = alvo.getBoundingClientRect();
    mostrarTooltip(conteudo(), r.left + r.width / 2, r.top + r.height / 2);
  });
  alvo.addEventListener('blur', esconderTooltip);
}

function mostrarTooltip({ titulo, linhas }, x, y) {
  tooltip.replaceChildren(
    el('strong', {}, titulo),
    ...linhas.map(([rotulo, valor]) => el('div', { class: 'tooltip-linha' }, el('span', {}, rotulo), el('b', {}, valor))),
  );
  tooltip.hidden = false;
  posicionarTooltip(x, y);
}

function posicionarTooltip(x, y) {
  if (tooltip.hidden) return;
  const { width, height } = tooltip.getBoundingClientRect();
  let left = x + 14;
  let top = y + 14;
  if (left + width > window.innerWidth - 8) left = x - width - 14;
  if (top + height > window.innerHeight - 8) top = y - height - 14;
  tooltip.style.left = `${Math.max(8, left)}px`;
  tooltip.style.top = `${Math.max(8, top)}px`;
}

function esconderTooltip() {
  tooltip.hidden = true;
}


/* ---------------- Tema claro / escuro ---------------- */

function temaAtual() {
  return document.documentElement.dataset.tema
    || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro');
}

function renderBotaoTema() {
  const escuro = temaAtual() === 'escuro';
  const botao = $('#btn-tema');
  const rotulo = escuro ? 'Usar tema claro' : 'Usar tema escuro';
  botao.innerHTML = escuro ? ICONES.sol : ICONES.lua;
  botao.setAttribute('aria-label', rotulo);
  botao.title = rotulo;
}

function trocarTema() {
  const novo = temaAtual() === 'escuro' ? 'claro' : 'escuro';
  document.documentElement.dataset.tema = novo;
  try { localStorage.setItem(CHAVE_TEMA, novo); } catch { /* sem problema */ }
  renderBotaoTema();
}


/* ---------------- Desenhar a tela ---------------- */

function render() {
  esconderTooltip();
  renderMes();
  renderDestaque();
  renderExtrato();
  renderMeses();
  renderNumeros();
}

function renderMes() {
  $('#mes-titulo').textContent = nomeMes(estado.mes);
  $('#mes-hoje').hidden = estado.mes === mesDe(hojeISO());
  document.title = `${nomeMes(estado.mes)} · Minhas Finanças`;
}

/* Resultado do mês, receitas e despesas */
function renderDestaque() {
  const atual = totaisDoMes(estado.mes);
  const mesAnterior = somarMeses(estado.mes, -1);
  const anterior = totaisDoMes(mesAnterior);

  $('#resultado-rotulo').textContent = `Resultado de ${nomeMesSo(estado.mes)}`;
  $('#saldo-valor').textContent = formatarAssinado(atual.saldo);

  const status = $('#saldo-status');
  if (!atual.receitas && !atual.despesas) {
    definirStatus(status, 'status', 'neutro', '', 'Nenhum lançamento neste mês');
  } else if (!atual.receitas) {
    definirStatus(status, 'status', 'ruim', '▼', 'Nenhuma receita registrada neste mês');
  } else if (atual.saldo > 0) {
    definirStatus(status, 'status', 'bom', '▲', `Sobrou ${porcento.format(atual.saldo / atual.receitas)} do que entrou`);
  } else if (atual.saldo < 0) {
    definirStatus(status, 'status', 'ruim', '▼', `Gastou ${formatarValor(-atual.saldo)} a mais do que recebeu`);
  } else {
    definirStatus(status, 'status', 'neutro', '=', 'Gastou exatamente o que recebeu');
  }

  $('#receitas-valor').textContent = formatarValor(atual.receitas);
  $('#despesas-valor').textContent = formatarValor(atual.despesas);
  renderComparacao($('#receitas-delta'), atual.receitas, anterior.receitas, true, mesAnterior);
  renderComparacao($('#despesas-delta'), atual.despesas, anterior.despesas, false, mesAnterior);

  renderDistribuicao(atual);
}

/** "▲ 12% a mais que novembro". Verde quando a mudança é boa (receita subiu ou despesa caiu). */
function renderComparacao(alvo, atual, anterior, subirEhBom, mesAnterior) {
  const nome = nomeMesSo(mesAnterior);
  if (anterior === 0) {
    definirStatus(alvo, 'delta', 'neutro', '', `Sem registro em ${nome}`);
    return;
  }
  const variacao = (atual - anterior) / anterior;
  if (Math.abs(variacao) < 0.005) {
    definirStatus(alvo, 'delta', 'neutro', '=', `Igual a ${nome}`);
    return;
  }
  const subiu = variacao > 0;
  const texto = `${porcento.format(Math.abs(variacao))} ${subiu ? 'a mais' : 'a menos'} que ${nome}`;
  definirStatus(alvo, 'delta', subiu === subirEhBom ? 'bom' : 'ruim', subiu ? '▲' : '▼', texto);
}

/* Barra "para onde foi o dinheiro": a renda do mês dividida pelas categorias de despesa */
function renderDistribuicao({ receitas, despesas }) {
  const caixa = $('#distribuicao');
  const barra = $('#seg-barra');
  const legenda = $('#seg-legenda');
  const nota = $('#distribuicao-nota');
  caixa.classList.remove('estourou');

  // Soma as despesas por cor (categoria). Categorias sem cor própria entram juntas em "Outros".
  const grupos = new Map();
  for (const l of lancamentosDoMes(estado.mes)) {
    if (l.tipo !== 'despesa') continue;
    const cor = COR_CATEGORIA[l.categoria] || 0;
    if (!grupos.has(cor)) grupos.set(cor, { cor, nome: cor ? l.categoria : 'Outros', valor: 0, partes: new Map() });
    const g = grupos.get(cor);
    g.valor += l.valor;
    g.partes.set(l.categoria, (g.partes.get(l.categoria) || 0) + l.valor);
  }
  // Ordem fixa das cores (não muda de mês para mês); "Outros" no fim
  const ordenados = [...grupos.values()].sort((a, b) => (a.cor || 99) - (b.cor || 99));
  const inteiro = Math.max(receitas, despesas);

  if (inteiro === 0) {
    barra.replaceChildren(el('div', { class: 'seg seg-resto' }));
    barra.setAttribute('aria-label', 'Nenhum lançamento neste mês');
    legenda.replaceChildren();
    nota.textContent = 'Registre receitas e despesas para ver como o dinheiro foi usado.';
    return;
  }

  const baseRotulo = inteiro === receitas ? 'Parte da renda' : 'Parte das despesas';
  const blocos = ordenados.map((g) => {
    const parte = porcento.format(g.valor / inteiro);
    const bloco = el('div', { class: `seg serie-${g.cor}`, style: { 'flex-grow': String(g.valor) } },
      el('span', { class: 'seg-rotulo' }, parte));
    const linhas = [['Gasto', formatarValor(g.valor)], [baseRotulo, parte]];
    if (g.cor === 0 && g.partes.size > 1) {
      for (const [nome, valor] of g.partes) linhas.push([nome, formatarValor(valor)]);
    }
    ligarTooltip(bloco, () => ({ titulo: g.nome, linhas }));
    return bloco;
  });

  const sobra = receitas - despesas;
  if (sobra > 0) {
    const parte = porcento.format(sobra / receitas);
    const resto = el('div', { class: 'seg seg-resto', style: { 'flex-grow': String(sobra) } },
      el('span', { class: 'seg-rotulo rotulo-longo' }, `Sobrou ${parte}`),
      el('span', { class: 'seg-rotulo rotulo-curto' }, parte));
    ligarTooltip(resto, () => ({ titulo: 'Sobrou', linhas: [['Valor', formatarValor(sobra)], ['Parte da renda', parte]] }));
    blocos.push(resto);
  }
  barra.replaceChildren(...blocos);

  if (despesas > receitas && receitas > 0) {
    caixa.classList.add('estourou');
    barra.append(el('div', { class: 'seg-marcador', style: { left: `${(receitas / despesas) * 100}%` } },
      el('span', {}, 'Total recebido')));
  }

  // Texto de apoio ao lado do título
  if (receitas === 0) nota.textContent = 'Sem receitas neste mês: a barra mostra só as despesas.';
  else if (despesas > receitas) nota.textContent = `As despesas passaram ${formatarValor(despesas - receitas)} do que entrou.`;
  else if (despesas === 0) nota.textContent = `Total recebido: ${formatarValor(receitas)}. Nenhuma despesa ainda.`;
  else nota.textContent = `Total recebido: ${formatarValor(receitas)}`;

  // Descrição para leitores de tela
  const resumo = ordenados.map((g) => `${g.nome} ${porcento.format(g.valor / inteiro)}`);
  if (sobra > 0) resumo.push(`sobrou ${porcento.format(sobra / receitas)}`);
  barra.setAttribute('aria-label', `Para onde foi o dinheiro: ${resumo.join(', ')}`);

  // Legenda na mesma ordem da barra
  const itens = ordenados.map((g) => el('li', {},
    el('span', { class: `amostra serie-${g.cor}` }),
    el('span', { class: 'leg-nome', title: g.nome }, g.nome),
    el('span', { class: 'leg-valor' }, formatarValor(g.valor))));
  if (sobra > 0) {
    itens.push(el('li', {},
      el('span', { class: 'amostra seg-resto' }),
      el('span', { class: 'leg-nome' }, 'Sobrou'),
      el('span', { class: 'leg-valor' }, formatarValor(sobra))));
  }
  legenda.replaceChildren(...itens);
}

/* Extrato: lançamentos agrupados por dia */
function renderExtrato() {
  const doMes = lancamentosDoMes(estado.mes);
  const termo = normalizarTexto(estado.busca);
  const visiveis = doMes
    .filter((l) => estado.filtro === 'todos' || l.tipo === estado.filtro)
    .filter((l) => !termo || normalizarTexto(`${l.descricao} ${l.categoria}`).includes(termo))
    .sort((a, b) => b.data.localeCompare(a.data) || b.criado - a.criado);

  document.querySelectorAll('[data-filtro]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.filtro === estado.filtro));
  });
  $('#btn-csv').disabled = doMes.length === 0;

  const tabela = $('#tabela');
  const vazio = $('#extrato-vazio');

  if (visiveis.length === 0) {
    tabela.replaceChildren();
    tabela.hidden = true;
    vazio.hidden = false;
    let titulo;
    let texto;
    let mostrarBotao = true;
    if (doMes.length === 0) {
      titulo = `Nenhum lançamento em ${nomeMesSo(estado.mes)}`;
      texto = 'Comece registrando seu salário ou o primeiro gasto do mês.';
    } else if (termo) {
      titulo = 'Nada encontrado';
      texto = `Nenhum lançamento deste mês corresponde a "${estado.busca.trim()}".`;
      mostrarBotao = false;
    } else {
      titulo = estado.filtro === 'despesa' ? 'Nenhuma despesa neste mês' : 'Nenhuma receita neste mês';
      texto = 'Os lançamentos deste tipo aparecem aqui assim que forem registrados.';
    }
    $('#vazio-titulo').textContent = titulo;
    $('#vazio-texto').textContent = texto;
    $('#vazio-acao').hidden = !mostrarBotao;
    return;
  }

  tabela.hidden = false;
  vazio.hidden = true;

  // Agrupa por dia (já está em ordem do mais recente para o mais antigo)
  const dias = [];
  for (const l of visiveis) {
    const ultimo = dias[dias.length - 1];
    if (ultimo && ultimo.data === l.data) ultimo.itens.push(l);
    else dias.push({ data: l.data, itens: [l] });
  }

  const cabecalho = el('thead', {},
    el('tr', {},
      el('th', { scope: 'col' }, 'Descrição'),
      el('th', { scope: 'col', class: 'col-cat' }, 'Categoria'),
      el('th', { scope: 'col', class: 'num' }, 'Valor'),
      el('th', { scope: 'col', class: 'col-acoes' }, el('span', { class: 'sr-only' }, 'Ações'))));

  const corpos = dias.map(({ data, itens }) => {
    const totalDia = itens.reduce((s, l) => s + (l.tipo === 'receita' ? l.valor : -l.valor), 0);
    return el('tbody', {},
      el('tr', { class: 'dia-cab' },
        el('th', { scope: 'rowgroup' }, rotuloDia(data)),
        el('td', { class: 'col-cat' }),
        el('td', { class: 'num' }, formatarAssinado(totalDia)),
        el('td', { class: 'col-acoes' })),
      ...itens.map(criarLinha));
  });

  const total = visiveis.reduce((s, l) => s + (l.tipo === 'receita' ? l.valor : -l.valor), 0);
  const rotulo = {
    todos: `Resultado de ${plural(visiveis.length, 'lançamento', 'lançamentos')}`,
    despesa: `Total de ${plural(visiveis.length, 'despesa', 'despesas')}`,
    receita: `Total de ${plural(visiveis.length, 'receita', 'receitas')}`,
  }[estado.filtro];

  const rodape = el('tfoot', {},
    el('tr', {},
      el('td', { class: 'rodape-rotulo' }, rotulo),
      el('td', { class: 'col-cat' }),
      el('td', { class: `num ${total > 0 ? 'valor entrada' : 'valor'}` }, formatarAssinado(total)),
      el('td', { class: 'col-acoes' })));

  tabela.replaceChildren(cabecalho, ...corpos, rodape);
}

function criarLinha(l) {
  const receita = l.tipo === 'receita';
  const ponto = el('span', { class: `cat-ponto ${classeCor(l)}` });
  const linha = el('tr', { class: 'item' },
    el('td', {},
      el('span', { class: 'desc' }, l.descricao),
      el('span', { class: 'desc-cat cat' }, ponto.cloneNode(), l.categoria)),
    el('td', { class: 'col-cat' }, el('span', { class: 'cat' }, ponto, l.categoria)),
    el('td', { class: `num valor ${receita ? 'entrada' : ''}` }, formatarAssinado(receita ? l.valor : -l.valor)),
    el('td', { class: 'col-acoes' },
      el('div', { class: 'acoes' },
        botaoIcone('editar', `Editar "${l.descricao}"`, () => abrirJanela(l)),
        botaoIcone('excluir', `Excluir "${l.descricao}"`, () => excluir(l.id), 'perigo'))),
  );
  // Clicar na linha também abre a edição
  linha.addEventListener('click', (e) => {
    if (!e.target.closest('button')) abrirJanela(l);
  });
  return linha;
}

/* Gráfico de colunas: resultado (receitas − despesas) de cada mês */
function renderMeses() {
  const caixa = $('#grafico-meses');
  const mesAtual = mesDe(hojeISO());

  // Mostra os últimos 6 meses até hoje; se o mês aberto estiver fora disso, termina nele.
  const distancia = diferencaMeses(estado.mes, mesAtual);
  const ultimo = distancia >= 0 && distancia <= 5 ? mesAtual : estado.mes;
  const dados = [];
  for (let i = 5; i >= 0; i--) {
    const mes = somarMeses(ultimo, -i);
    dados.push({ mes, ...totaisDoMes(mes) });
  }

  if (!dados.some((d) => d.receitas || d.despesas)) {
    caixa.replaceChildren(el('p', { class: 'painel-sub', style: { 'margin-top': '14px' } },
      'O resultado de cada mês aparece aqui conforme você registra lançamentos.'));
    return;
  }

  // Escala (em reais)
  const maiorPositivo = Math.max(0, ...dados.map((d) => d.saldo)) / 100;
  const maiorNegativo = Math.max(0, ...dados.map((d) => -d.saldo)) / 100;
  let topo = arredondarEscala(maiorPositivo);
  const fundo = -arredondarEscala(maiorNegativo);
  if (topo === 0 && fundo === 0) topo = 100;
  const faixa = topo - fundo;
  const ALTURA = 170;                                    // igual ao CSS .colunas-plot
  const posicao = (v) => ((v - fundo) / faixa) * 100;   // % a partir de baixo
  const zero = posicao(0);

  let marcas = fundo === 0 ? [topo, topo / 2, 0] : topo === 0 ? [0, fundo / 2, fundo] : [topo, 0, fundo];
  marcas = marcas.filter((v) => v === 0 || (Math.abs(posicao(v) - zero) / 100) * ALTURA >= 16);

  const plot = el('div', { class: 'colunas-plot' });
  for (const v of marcas) {
    plot.append(el('div', { class: v === 0 ? 'grade grade-zero' : 'grade', style: { bottom: `${posicao(v)}%` } },
      el('span', { class: 'grade-rotulo' }, v === 0 ? 'R$ 0' : moedaCompacta.format(v).replace('-', '−'))));
  }

  const lista = el('div', { class: 'colunas-lista' });
  for (const d of dados) {
    const reais = d.saldo / 100;
    const altura = (Math.abs(reais) / faixa) * 100;
    const negativo = reais < 0;
    const base = negativo ? zero - altura : zero;
    const ativo = d.mes === estado.mes;

    const coluna = el('button', {
      type: 'button',
      class: ativo ? 'coluna ativa' : 'coluna',
      'aria-label': `${nomeMes(d.mes)}: resultado ${formatarAssinado(d.saldo)}`,
      'aria-current': ativo ? 'date' : null,
      onclick: () => irParaMes(d.mes),
    },
      el('span', { class: `coluna-barra ${negativo ? 'neg' : 'pos'}`, style: { bottom: `${base}%`, height: `${altura}%` } }),
      // só o mês aberto ganha o valor escrito; os outros aparecem ao passar o mouse
      ativo && el('span', {
        class: `coluna-valor ${negativo ? 'neg' : 'pos'}`,
        style: { bottom: `${negativo ? base : base + altura}%` },
      }, formatarAssinado(Math.round(d.saldo / 100) * 100).replace(/,00$/, '')),
      el('span', { class: 'coluna-mes' }, nomeMesCurto(d.mes)),
    );
    ligarTooltip(coluna, () => ({
      titulo: nomeMes(d.mes),
      linhas: [
        ['Receitas', formatarValor(d.receitas)],
        ['Despesas', formatarValor(d.despesas)],
        ['Resultado', formatarAssinado(d.saldo)],
      ],
    }));
    lista.append(coluna);
  }
  plot.append(lista);

  caixa.replaceChildren(el('div', { class: 'colunas' }, plot));
}

/* Números do mês: maior despesa, média por dia etc. */
function renderNumeros() {
  const doMes = lancamentosDoMes(estado.mes);
  const despesas = doMes.filter((l) => l.tipo === 'despesa');
  const totalDespesas = despesas.reduce((s, l) => s + l.valor, 0);
  const maior = despesas.reduce((m, l) => (!m || l.valor > m.valor ? l : m), null);

  const porCategoria = new Map();
  for (const l of despesas) porCategoria.set(l.categoria, (porCategoria.get(l.categoria) || 0) + l.valor);
  const [topoNome, topoValor] = [...porCategoria].sort((a, b) => b[1] - a[1])[0] || [];

  // Dias usados na média: até hoje no mês atual, o mês inteiro nos meses passados
  const mesHoje = mesDe(hojeISO());
  const [ano, m] = partesMes(estado.mes);
  const diasNoMes = new Date(ano, m, 0).getDate();
  const dias = estado.mes === mesHoje ? new Date().getDate() : estado.mes < mesHoje ? diasNoMes : 0;

  const linha = (rotulo, valor, detalhe) => el('div', { class: 'numero' },
    el('dt', {}, rotulo),
    el('dd', {}, el('strong', {}, valor), detalhe ? el('span', { title: detalhe }, detalhe) : null));

  const nDespesas = despesas.length;
  const nReceitas = doMes.length - nDespesas;

  $('#numeros').replaceChildren(
    linha('Maior despesa', maior ? formatarValor(maior.valor) : '—', maior ? maior.descricao : null),
    linha('Gasto médio por dia', dias && totalDespesas ? formatarValor(Math.round(totalDespesas / dias)) : '—',
      dias && totalDespesas ? `em ${plural(dias, 'dia', 'dias')}` : null),
    linha('Categoria com mais gastos', topoNome || '—',
      topoNome ? `${porcento.format(topoValor / totalDespesas)} das despesas` : null),
    linha('Lançamentos', String(doMes.length),
      doMes.length ? `${plural(nDespesas, 'despesa', 'despesas')}, ${plural(nReceitas, 'receita', 'receitas')}` : null),
  );
}


/* ---------------- Janela de lançamento ---------------- */

function preencherCategorias(tipo, selecionada) {
  const opcoes = [...CATEGORIAS[tipo]];
  if (selecionada && !opcoes.includes(selecionada)) opcoes.push(selecionada);
  campoCategoria.replaceChildren(...opcoes.map((c) => el('option', { value: c }, c)));
  campoCategoria.value = opcoes.includes(selecionada) ? selecionada : opcoes[0];
}

function mostrarErro(campo, mensagem) {
  campo.setAttribute('aria-invalid', 'true');
  $('#form-erro').textContent = mensagem;
  campo.focus();
}

function limparErros() {
  $('#form-erro').textContent = '';
  form.querySelectorAll('[aria-invalid]').forEach((c) => c.removeAttribute('aria-invalid'));
}

/** Abre a janela vazia (novo) ou preenchida (editar). */
function abrirJanela(lancamento) {
  esconderTooltip();
  limparErros();
  $('#janela-aviso').textContent = '';
  const editando = Boolean(lancamento);
  estado.editandoId = editando ? lancamento.id : null;

  if (editando) {
    form.elements.tipo.value = lancamento.tipo;
    preencherCategorias(lancamento.tipo, lancamento.categoria);
    campoDescricao.value = lancamento.descricao;
    campoValor.value = (lancamento.valor / 100).toFixed(2).replace('.', ',');
    campoData.value = lancamento.data;
  } else {
    form.reset();
    preencherCategorias('despesa');
    campoData.value = dataPadrao();
  }

  $('#janela-titulo').textContent = editando ? 'Editar lançamento' : 'Novo lançamento';
  $('#btn-salvar').textContent = editando ? 'Salvar alterações' : 'Salvar lançamento';
  $('#btn-excluir').hidden = !editando;
  $('#btn-salvar-outro').hidden = editando;

  if (!janela.open) janela.showModal();
  campoValor.focus();
  if (editando) campoValor.select();
}

function salvarLancamento(continuar) {
  limparErros();
  $('#janela-aviso').textContent = '';

  const tipo = form.elements.tipo.value;
  const descricao = campoDescricao.value.trim();
  const valor = lerValor(campoValor.value);
  const data = campoData.value;
  const categoria = campoCategoria.value;

  if (valor === null) return mostrarErro(campoValor, 'Digite um valor maior que zero, por exemplo 49,90.');
  if (!descricao) return mostrarErro(campoDescricao, 'Escreva uma descrição, por exemplo "Supermercado".');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return mostrarErro(campoData, 'Escolha a data do lançamento.');

  const editando = estado.editandoId;
  let alterado = editando ? estado.lancamentos.find((x) => x.id === editando) : null;
  if (alterado) {
    Object.assign(alterado, { tipo, descricao, categoria, valor, data });
  } else {
    alterado = { id: novoId(), tipo, descricao, categoria, valor, data, criado: Date.now() };
    estado.lancamentos.push(alterado);
  }
  gravarNoServidor(alterado);

  // Se a data é de outro mês, abre aquele mês para a pessoa ver o que salvou
  const mesDoLancamento = mesDe(data);
  const mudouDeMes = mesDoLancamento !== estado.mes;
  estado.mes = mesDoLancamento;
  render();

  let mensagem = editando ? 'Alterações salvas' : `${tipo === 'receita' ? 'Receita' : 'Despesa'} "${descricao}" salva`;
  if (mudouDeMes) mensagem += ` em ${nomeMes(mesDoLancamento)}`;

  if (continuar) {
    campoDescricao.value = '';
    campoValor.value = '';
    $('#janela-aviso').textContent = mensagem;
    campoValor.focus();
  } else {
    janela.close();
    aviso(mensagem);
  }
}

function excluir(id) {
  const i = estado.lancamentos.findIndex((l) => l.id === id);
  if (i < 0) return;
  const [removido] = estado.lancamentos.splice(i, 1);
  render();
  apagarNoServidor(removido.id);
  aviso(`"${removido.descricao}" excluído`, {
    rotulo: 'Desfazer',
    fazer: () => {
      estado.lancamentos.push(removido);
      render();
      gravarNoServidor(removido);
    },
  });
}

function irParaMes(mes) {
  estado.mes = mes;
  render();
}


/* ---------------- Exportar e backup ---------------- */

function baixarArquivo(nome, conteudo, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const link = el('a', { href: url, download: nome });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Planilha do mês (abre no Excel). */
function exportarCSV() {
  const linhas = lancamentosDoMes(estado.mes).sort((a, b) => a.data.localeCompare(b.data));
  if (linhas.length === 0) return;
  const celula = (s) => {
    let t = String(s);
    if (/^[=+\-@]/.test(t)) t = `'${t}`;   // evita que o Excel trate como fórmula
    return `"${t.replace(/"/g, '""')}"`;
  };
  const csv = ['Data;Tipo;Descrição;Categoria;Valor'];
  for (const l of linhas) {
    const [a, m, d] = l.data.split('-');
    const valor = (l.tipo === 'despesa' ? '-' : '') + (l.valor / 100).toFixed(2).replace('.', ',');
    csv.push([`${d}/${m}/${a}`, l.tipo === 'receita' ? 'Receita' : 'Despesa', celula(l.descricao), celula(l.categoria), valor].join(';'));
  }
  baixarArquivo(`financas-${estado.mes}.csv`, '﻿' + csv.join('\r\n'), 'text/csv;charset=utf-8');
}

function exportarBackup() {
  if (estado.lancamentos.length === 0) {
    aviso('Ainda não há lançamentos para guardar.');
    return;
  }
  const dados = { app: 'minhas-financas', versao: 1, exportadoEm: new Date().toISOString(), lancamentos: estado.lancamentos };
  baixarArquivo(`backup-financas-${hojeISO()}.json`, JSON.stringify(dados, null, 2), 'application/json');
  aviso('Backup baixado. Guarde o arquivo em um lugar seguro.');
}

async function importarBackup(evento) {
  const arquivo = evento.target.files[0];
  evento.target.value = '';
  if (!arquivo) return;
  let validos;
  try {
    const json = JSON.parse(await arquivo.text());
    const lista = Array.isArray(json) ? json : json.lancamentos;
    validos = Array.isArray(lista) ? lista.map(normalizar).filter(Boolean) : [];
  } catch {
    validos = [];
  }
  if (validos.length === 0) {
    aviso('Esse arquivo não é um backup deste site.');
    return;
  }
  const atuais = estado.lancamentos.length;
  const pergunta = atuais > 0
    ? `Restaurar ${plural(validos.length, 'lançamento', 'lançamentos')} do backup?\n\nOs ${plural(atuais, 'lançamento', 'lançamentos')} que estão agora no site serão substituídos.`
    : `Restaurar ${plural(validos.length, 'lançamento', 'lançamentos')} do backup?`;
  if (!window.confirm(pergunta)) return;

  try {
    const { lancamentos } = await api('PUT', '/api/lancamentos', { lancamentos: validos });
    usarLista(lancamentos);
    render();
    aviso(`${plural(estado.lancamentos.length, 'lançamento restaurado', 'lançamentos restaurados')}`);
  } catch (erro) {
    aviso(`Não foi possível restaurar: ${erro.message}`);
  }
}


/* ---------------- Ligar os botões ---------------- */

$('#mes-anterior').addEventListener('click', () => irParaMes(somarMeses(estado.mes, -1)));
$('#mes-proximo').addEventListener('click', () => irParaMes(somarMeses(estado.mes, 1)));
$('#mes-hoje').addEventListener('click', () => irParaMes(mesDe(hojeISO())));
$('#btn-tema').addEventListener('click', trocarTema);
$('#btn-sair').addEventListener('click', sair);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderBotaoTema);

$('#btn-novo').addEventListener('click', () => abrirJanela());
$('#vazio-acao').addEventListener('click', () => abrirJanela());

form.addEventListener('submit', (e) => {
  e.preventDefault();
  salvarLancamento(false);
});
$('#btn-salvar-outro').addEventListener('click', () => salvarLancamento(true));
$('#btn-fechar').addEventListener('click', () => janela.close());
$('#btn-excluir').addEventListener('click', () => {
  const id = estado.editandoId;
  janela.close();
  excluir(id);
});
form.addEventListener('change', (e) => {
  if (e.target.name === 'tipo') preencherCategorias(e.target.value, campoCategoria.value);
});
[campoDescricao, campoValor, campoData].forEach((campo) => {
  campo.addEventListener('input', () => campo.removeAttribute('aria-invalid'));
});
janela.addEventListener('close', () => { estado.editandoId = null; });

// Fecha a janela ao clicar fora dela (no fundo escurecido)
let cliqueComecouNoFundo = false;
janela.addEventListener('mousedown', (e) => { cliqueComecouNoFundo = e.target === janela; });
janela.addEventListener('click', (e) => {
  if (e.target === janela && cliqueComecouNoFundo) janela.close();
});

document.querySelectorAll('[data-filtro]').forEach((botao) => {
  botao.addEventListener('click', () => {
    estado.filtro = botao.dataset.filtro;
    renderExtrato();
  });
});
$('#busca').addEventListener('input', (e) => {
  estado.busca = e.target.value;
  renderExtrato();
});

$('#btn-csv').addEventListener('click', exportarCSV);
$('#btn-backup').addEventListener('click', exportarBackup);
$('#input-backup').addEventListener('change', importarBackup);
$('#rotulo-restaurar').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    $('#input-backup').click();
  }
});

// Atalho: tecla N abre um novo lançamento
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') esconderTooltip();
  const digitando = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey && !janela.open && !digitando) {
    e.preventDefault();
    abrirJanela();
  }
});
window.addEventListener('scroll', esconderTooltip, { passive: true });

// Ao voltar para a aba, busca de novo: pode ter mudado em outra aba ou em outro aparelho
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && estado.usuario && !janela.open) {
    sincronizar().catch(() => { /* sem conexão: tenta na próxima vez */ });
  }
});


/* ---------------- Começar ---------------- */

async function iniciar() {
  preencherCategorias('despesa');
  renderBotaoTema();
  try {
    estado.usuario = await api('GET', '/api/eu');
    renderConta();
    await sincronizar();
  } catch (erro) {
    render();
    aviso(erro.message);
  } finally {
    $('.pagina').removeAttribute('aria-busy');
  }
  if (estado.usuario) await trazerDadosDoNavegador();
}

iniciar();
