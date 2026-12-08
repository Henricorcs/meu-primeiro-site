// Aplica o tema salvo (claro/escuro) antes de desenhar a página, para não piscar.
// Fica num arquivo separado porque a política de segurança do site não aceita script dentro do HTML.
try {
  const tema = localStorage.getItem('minhas-financas:tema');
  if (tema === 'claro' || tema === 'escuro') document.documentElement.dataset.tema = tema;
} catch (e) { /* navegador sem localStorage: usa o tema do sistema */ }
