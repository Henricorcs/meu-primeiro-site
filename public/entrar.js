'use strict';

/* Tela de acesso: entrar ou criar conta. */

const $ = (seletor) => document.querySelector(seletor);

const form = $('#form-acesso');
const campoNome = $('#nome');
const campoEmail = $('#email');
const campoSenha = $('#senha');
const caixaErro = $('#acesso-erro');
const botao = $('#btn-acesso');
const campos = { nome: campoNome, email: campoEmail, senha: campoSenha };

let modo = window.location.hash === '#criar' ? 'criar' : 'entrar';
let enviando = false;

function aplicarModo(novo, focar) {
  modo = novo;
  const criando = modo === 'criar';
  document.querySelectorAll('[data-modo]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.modo === modo));
  });
  $('#campo-nome').hidden = !criando;
  $('#dica-senha').hidden = !criando;
  campoSenha.autocomplete = criando ? 'new-password' : 'current-password';
  $('#acesso-titulo').textContent = criando ? 'Criar sua conta' : 'Entrar na sua conta';
  $('#acesso-sub').textContent = criando
    ? 'Leva menos de um minuto. Seus lançamentos ficam guardados na sua conta.'
    : 'Use o e-mail e a senha da sua conta.';
  botao.textContent = criando ? 'Criar conta' : 'Entrar';
  document.title = `${criando ? 'Criar conta' : 'Entrar'} · Minhas Finanças`;
  history.replaceState(null, '', criando ? '#criar' : window.location.pathname);
  limparErro();
  if (focar) (criando ? campoNome : campoEmail).focus();
}

function limparErro() {
  caixaErro.textContent = '';
  Object.values(campos).forEach((c) => c.removeAttribute('aria-invalid'));
}

function mostrarErro(mensagem, campo) {
  caixaErro.textContent = mensagem;
  if (campo) {
    campo.setAttribute('aria-invalid', 'true');
    campo.focus();
    if (campo === campoSenha) campo.select();
  }
}

async function enviar() {
  limparErro();
  const criando = modo === 'criar';
  const dados = { email: campoEmail.value.trim(), senha: campoSenha.value };
  if (criando) dados.nome = campoNome.value.trim();

  if (criando && !dados.nome) return mostrarErro('Digite seu nome.', campoNome);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dados.email)) {
    return mostrarErro('Digite um e-mail válido, por exemplo voce@gmail.com.', campoEmail);
  }
  if (!dados.senha) return mostrarErro('Digite sua senha.', campoSenha);
  if (criando && dados.senha.length < 8) return mostrarErro('A senha precisa ter pelo menos 8 caracteres.', campoSenha);

  enviando = true;
  botao.disabled = true;
  const textoBotao = botao.textContent;
  botao.textContent = criando ? 'Criando conta…' : 'Entrando…';
  try {
    const resposta = await fetch(criando ? '/api/cadastro' : '/api/entrar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(dados),
    });
    const corpo = await resposta.json().catch(() => ({}));
    if (!resposta.ok) {
      mostrarErro(corpo.erro || 'Algo deu errado. Tente de novo.', campos[corpo.campo]);
      return;
    }
    window.location.replace('/');
  } catch {
    mostrarErro('Sem conexão com o servidor. Confira sua internet e tente de novo.');
  } finally {
    enviando = false;
    botao.disabled = false;
    botao.textContent = textoBotao;
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!enviando) enviar();
});

document.querySelectorAll('[data-modo]').forEach((b) => {
  b.addEventListener('click', () => aplicarModo(b.dataset.modo, true));
});

Object.values(campos).forEach((c) => c.addEventListener('input', () => c.removeAttribute('aria-invalid')));

$('#btn-mostrar').addEventListener('click', (e) => {
  const mostrar = campoSenha.type === 'password';
  campoSenha.type = mostrar ? 'text' : 'password';
  e.currentTarget.textContent = mostrar ? 'Esconder' : 'Mostrar';
  e.currentTarget.setAttribute('aria-pressed', String(mostrar));
  campoSenha.focus();
});

aplicarModo(modo, false);
campoEmail.focus();
if (modo === 'criar') campoNome.focus();
