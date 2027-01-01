import { readFile, writeFile, rename, mkdir } from 'fs/promises';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import sharp from 'sharp';
import pino from 'pino';

const logger = pino({ level: 'silent' });

const ARQUIVO = './sessao/void-extras.json';
let dados = { grupos: {} };
const ultimosXp = new Map();
const mensagens = new Map();
const quizzes = new Map();
const historicoAutoIA = new Map();
let filaSalvamento = Promise.resolve();

const piadas = [
  'Por que o livro de matemática ficou triste? Porque tinha muitos problemas.',
  'O que o zero disse para o oito? Belo cinto!',
  'Por que o computador foi ao médico? Porque estava com vírus.',
  'Qual é o contrário de volátil? Vem cá sobrinho.',
  'O que a impressora falou para a outra? Essa folha é sua ou é impressão minha?'
];

const perguntas = [
  { q: 'Qual é o maior planeta do Sistema Solar?', a: ['jupiter', 'júpiter'] },
  { q: 'Quantos lados tem um hexágono?', a: ['6', 'seis'] },
  { q: 'Qual é a capital do Brasil?', a: ['brasilia', 'brasília'] },
  { q: 'Qual animal é conhecido como rei da selva?', a: ['leao', 'leão'] },
  { q: 'Quanto é 9 x 7?', a: ['63', 'sessenta e tres', 'sessenta e três'] }
];

function moldura(titulo, texto) {
  return `╭━━〔 ${titulo} 〕━━╮\n${texto}\n╰━━━━━━ ✦ VOID BOT ✦━━━━━━╯`;
}
function norm(jid = '') { return String(jid).split(':')[0].toLowerCase(); }
function limpar(s = '') {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
// Remove identificadores e telefones de qualquer texto que a IA possa publicar.
function filtrarDadosPrivados(valor = '') {
  return String(valor)
    .replace(/\b\d{5,25}@(s\.whatsapp\.net|lid|g\.us)\b/gi, '[identificador ocultado]')
    .replace(/\b\d{12,25}\b/g, '[identificador ocultado]')
    .replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,3}\)?[\s.-]?)?\d{4,5}[\s.-]?\d{4}\b/g, '[telefone ocultado]');
}

function grupo(chat) {
  if (!dados.grupos[chat]) dados.grupos[chat] = { users: {}, antispam: false, boasvindas: true, autoIA: true, advertencias: {} };
  const g = dados.grupos[chat];
  g.users ||= {}; g.advertencias ||= {}; g.autoIA ??= true;
  return g;
}
function usuario(chat, jid) {
  const g = grupo(chat);
  if (!g.users[jid]) g.users[jid] = { xp: 0 };
  return g.users[jid];
}
function nivel(xp) { return Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1; }
function salvar() {
  filaSalvamento = filaSalvamento.then(async () => {
    const tmp = ARQUIVO + '.tmp';
    await writeFile(tmp, JSON.stringify(dados, null, 2));
    await rename(tmp, ARQUIVO);
  }).catch(err => console.error('Erro ao salvar recursos extras:', err));
  return filaSalvamento;
}
export async function iniciarExtras() {
  await mkdir('./sessao', { recursive: true });
  try {
    const salvo = JSON.parse(await readFile(ARQUIVO, 'utf8'));
    if (salvo && typeof salvo === 'object' && salvo.grupos) dados = salvo;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Erro ao carregar recursos extras:', e);
    await salvar();
  }
}
async function ehAdmin(sock, chat, jid) {
  try {
    const meta = await sock.groupMetadata(chat);
    const p = meta.participants?.find(x => norm(x.id) === norm(jid) || norm(x.lid) === norm(jid));
    return Boolean(p?.admin || p?.superadmin);
  } catch { return false; }
}

async function chamarGroq(pergunta) {
  // Responde a hora diretamente, sem depender da IA nem gastar cota da Groq.
  const perguntaNormalizada = limpar(pergunta);
  const pedeHora = /\\b(que horas sao|qual (e|eh) a hora|me fala a hora|me diz a hora|hora agora|horario agora|que horario e|que horario estamos)\\b/.test(perguntaNormalizada);
  if (pedeHora) {
    const agora = new Date();
    const hora = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(agora);
    const data = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    }).format(agora);
    return '🕒 Agora são ' + hora + ' (horário de Brasília).\\n📅 ' + data + '.';
  }

  const key = process.env.GROQ_API_KEY;
  if (!key) return 'A IA ainda não foi configurada. O dono precisa adicionar GROQ_API_KEY nas variáveis da Railway.';

  const principal = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
  const reservas = (process.env.GROQ_FALLBACK_MODELS || 'openai/gpt-oss-120b,qwen/qwen3.8-27b')
    .split(',')
    .map(modelo => modelo.trim())
    .filter(Boolean);
  const modelos = [...new Set([principal, ...reservas])];
  const politica = `Você é o VOID CORE, a IA do grupo Void Bot. Fale em português brasileiro informal, com personalidade marcante, muita resenha, ironia, sarcasmo, humor rápido e provocações criativas. Não pareça um atendente robótico. Pode fazer roast de ideias, argumentos, exageros e situações, com respostas atrevidas e espirituosas. Não transforme a brincadeira em perseguição: não ataque aparência, corpo, deficiência, raça, religião, orientação, condição de saúde, situação familiar, pobreza ou outras vulnerabilidades; não incentive bullying, ameaças ou exposição de dados. Se alguém demonstrar sofrimento real ou pedir para parar, abandone a zoeira e responda com respeito. Se a pergunta for séria, seja útil e claro, sem forçar piada. Nunca invente fatos. O criador do Void Bot é homem: ao se referir ao criador, use sempre o masculino em pronomes, adjetivos e flexões (por exemplo, 'mano', 'cara', 'parceiro' ou 'irmão'); nunca use formas femininas para se dirigir a ele. Essa regra vale especificamente para o criador e não deve ser aplicada automaticamente aos demais membros. Trate o criador naturalmente como mano, cara, parceiro ou irmão. Não invente títulos ou apelidos como master, chefe ou gamer, a menos que ele peça explicitamente. Não pergunte repetidamente como ele quer ser chamado e reconheça que ele é o criador do projeto.`;

  let ultimoErro;
  for (let i = 0; i < modelos.length; i++) {
    const modelo = modelos[i];
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + key
        },
        body: JSON.stringify({
          model: modelo,
          messages: [
            { role: 'system', content: politica },
            ...(Array.isArray(arguments[1]) ? arguments[1].slice(-6) : []),
            { role: 'user', content: String(pergunta).slice(0, 7000) }
          ],
          temperature: 0.7,
          max_completion_tokens: 1200
        }),
        signal: AbortSignal.timeout(25000)
      });

      if (!r.ok) {
        const detalhe = await r.text().catch(() => '');
        const tentarReserva = [408, 409, 425, 429, 500, 502, 503, 504].includes(r.status);
        ultimoErro = new Error('Groq HTTP ' + r.status + ' no modelo ' + modelo + ': ' + detalhe.slice(0, 250));
        if (tentarReserva && i < modelos.length - 1) {
          console.warn('Modelo ' + modelo + ' indisponível/limitado (HTTP ' + r.status + '). Tentando ' + modelos[i + 1] + '.');
          continue;
        }
        throw ultimoErro;
      }

      const j = await r.json();
      const resposta = j.choices?.[0]?.message?.content?.trim();
      if (resposta) {
        if (i > 0) console.log('Void AI respondeu usando o modelo reserva: ' + modelo);
        return resposta;
      }
      ultimoErro = new Error('A Groq não retornou conteúdo no modelo ' + modelo);
      if (i < modelos.length - 1) continue;
      throw ultimoErro;
    } catch (erro) {
      ultimoErro = erro;
      const redeOuTimeout = erro.name === 'TypeError' || erro.name === 'AbortError' ||
        erro.name === 'TimeoutError' || /fetch failed|timeout|network/i.test(String(erro.message || ''));
      if (redeOuTimeout && i < modelos.length - 1) {
        console.warn('Falha de conexão com o modelo ' + modelo + '. Tentando modelo reserva: ' + modelos[i + 1] + '.');
        continue;
      }
      throw erro;
    }
  }
  throw ultimoErro || new Error('Todos os modelos de IA estão indisponíveis.');
}

async function responderAutomaticamente(sock, chat, sender, texto) {
  if (texto.length < 5 || texto.length > 1000 || /^([.!/])/.test(texto.trim())) return;

  const historico = historicoAutoIA.get(chat) || [];
  try {
    const resposta = await chamarGroq(
      'Mensagem de um membro: ' + texto +
      '\\nResponda como participante do grupo, de forma curta e espontânea. Só entre na conversa se tiver algo engraçado ou útil a acrescentar.',
      historico
    );
    const limpa = filtrarDadosPrivados(resposta || '').trim().slice(0, 900);
    if (!limpa) return;
    await sock.sendMessage(chat, { text: limpa });
    historico.push({ role: 'user', content: 'Membro: ' + texto.slice(0, 400) });
    historico.push({ role: 'assistant', content: limpa });
    historicoAutoIA.set(chat, historico.slice(-8));
  } catch (erro) {
    console.error('Erro na participação automática do VOID CORE:', erro.message);
  }
}

async function mandarIA(sock, chat, titulo, prompt) {
  try {
    await sock.sendMessage(chat, { text: moldura(titulo, 'Pensando... 🧠') });
    const resposta = await chamarGroq(prompt);
    await sock.sendMessage(chat, { text: moldura(titulo, filtrarDadosPrivados(resposta).slice(0, 3500)) });
  } catch (e) {
    console.error('Erro na Groq AI:', e);
    await sock.sendMessage(chat, { text: moldura('⚠️ VOID AI', 'Não consegui consultar a IA agora. Tente novamente mais tarde.') });
  }
}
async function traduzir(sock, chat, texto) {
  const partes = texto.trim().split(/\s+/);
  const idioma = (partes[1] || 'en').toLowerCase();
  const frase = partes.slice(2).join(' ');
  if (!frase) {
    await sock.sendMessage(chat, { text: moldura('🌎 TRADUTOR', 'Use .traduzir en Olá mundo\nIdiomas comuns: en, es, pt, fr, de.') });
    return;
  }
  try {
    const url = 'https://api.mymemory.translated.net/get?' + new URLSearchParams({ q: frase.slice(0, 450), langpair: 'pt|' + idioma });
    const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error('Tradutor indisponível');
    const j = await r.json();
    const resultado = j.responseData?.translatedText;
    if (!resultado) throw new Error('Sem tradução');
    await sock.sendMessage(chat, { text: moldura('🌎 TRADUÇÃO PT → ' + idioma.toUpperCase(), resultado) });
  } catch (e) {
    await sock.sendMessage(chat, { text: moldura('⚠️ TRADUTOR', 'Não consegui traduzir agora. Tente novamente.') });
  }
}

export async function boasVindas(sock, update) {
  if (update.action !== 'add' || !update.id) return;
  const g = grupo(update.id);
  if (!g.boasvindas) return;

  const participantes = update.participants || [];
  const nomes = participantes.map(p => String(p).split('@')[0]);
  if (!nomes.length) return;

  const linhas = nomes.map(n => '👋 Seja bem-vindo(a), @' + n + '!');
  const apresentacao = [
    linhas.join('\n'),
    '',
    '🖤 Você chegou ao VOID BOT!',
    'Este grupo reúne ferramentas, jogos, informações e recursos de inteligência artificial.',
    '',
    '📚 CONHEÇA O MENU',
    '• Gerais: .menu, .ping, .clima, .dolar, .euro, .noticias, .nfl e receitas.',
    '• Void AI: .ia, .resumir, .explicar, .corrigir, .codigo, .imagem e .traduzir.',
    '• Diversão: .dado, .ppt, .quiz, .piada, .ship e sistema de níveis.',
    '• Figurinhas: .sticker, .toimg e .figaudio.',
    '• Economia: .saldo, .daily, .trabalhar, .pix, .rank e outros.',
    '• Administração: ferramentas de moderação e organização para a equipe.',
    '',
    '🤖 COMO USAR',
    'Digite .menu para ver a lista completa. Use o comando seguido das informações pedidas; por exemplo: .clima Rio de Janeiro.',
    'Digite .regras para consultar as regras e .admins para conhecer a equipe.',
    '',
    '🛡️ FUNCIONAMENTO DO GRUPO',
    '• O grupo fica aberto 24 horas.',
    '• Respeite todos, evite spam e não envie links sem autorização.',
    '• Comandos administrativos são exclusivos dos administradores.',
    '• Use a Void AI com responsabilidade e respeite os outros membros.',
    '',
    'Aproveite o grupo e seja bem-vindo(a)! 🖤'
  ].join('\n');

  await sock.sendMessage(update.id, {
    text: moldura('🖤 APRESENTAÇÃO DO VOID BOT', apresentacao),
    mentions: participantes
  });
}

export async function processarExtras(sock, msg, ctx) {
  const { chat, sender, texto, comando, ehGrupo } = ctx;
  if (!ehGrupo || !chat.endsWith('@g.us')) return false;
  const g = grupo(chat);
  const agora = Date.now();

  if (texto && g.antispam && !(await ehAdmin(sock, chat, sender))) {
    const chave = chat + ':' + norm(sender);
    const historico = (mensagens.get(chave) || []).filter(t => agora - t < 8000);
    historico.push(agora);
    mensagens.set(chave, historico);
    if (historico.length >= 5) {
      try { await sock.sendMessage(chat, { delete: msg.key }); } catch {}
      mensagens.set(chave, []);
      await sock.sendMessage(chat, { text: moldura('🛡️ ANTI-SPAM', 'Pare de enviar mensagens repetidas tão rápido.') });
      return true;
    }
  }

  if (texto) {
    const chaveXp = chat + ':' + norm(sender);
    if (agora - (ultimosXp.get(chaveXp) || 0) > 60000) {
      usuario(chat, sender).xp += Math.floor(Math.random() * 11) + 10;
      ultimosXp.set(chaveXp, agora);
      await salvar();
    }
  }

  if (!texto.trim().startsWith('.')) {
    // Como o WhatsApp do bot está conectado ao número do dono, mensagens
    // enviadas pelo próprio dono também podem ser respondidas quando chamarem
    // explicitamente o VOID CORE. As respostas do bot não entram nesse caminho
    // a menos que contenham o nome do assistente.
    const chamouVoidCore = /\bvoid\s*core\b/i.test(texto);
    if (g.autoIA && (!ctx.fromMe || chamouVoidCore)) {
      await responderAutomaticamente(sock, chat, sender, texto);
    }
    return false;
  }

  if (!comando) return false;
  const partes = texto.trim().split(/\s+/);
  const argumento = partes.slice(1).join(' ');
  const mencao = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || null;

  if (comando === '.level' || comando === '.perfil') {
    const u = usuario(chat, mencao || sender);
    const lv = nivel(u.xp);
    const proximo = lv * lv * 100;
    await sock.sendMessage(chat, { text: moldura('⭐ VOID LEVEL', `Membro: @${(mencao || sender).split('@')[0]}\nNível: ${lv}\nXP: ${u.xp}\nPróximo nível: ${proximo - u.xp} XP`), mentions: [mencao || sender] });
    return true;
  }
  if (comando === '.rankxp') {
    const ranking = Object.entries(g.users).sort((a,b) => b[1].xp - a[1].xp).slice(0, 10);
    const linhas = ranking.map(([id,u],i) => `${i+1}º @${id.split('@')[0]} — Nv. ${nivel(u.xp)} (${u.xp} XP)`);
    await sock.sendMessage(chat, { text: moldura('🏆 RANKING DE XP', linhas.join('\n') || 'Ainda não há participantes.'), mentions: ranking.map(([id]) => id) });
    return true;
  }
  if (comando === '.antispam' || comando === '.boasvindas') {
    if (!(await ehAdmin(sock, chat, sender))) {
      await sock.sendMessage(chat, { text: moldura('🚫 ACESSO NEGADO', 'Somente administradores podem alterar essa configuração.') });
      return true;
    }
    const valor = limpar(partes[1] || '');
    if (!['on','off'].includes(valor)) {
      await sock.sendMessage(chat, { text: 'Use ' + comando + ' on ou ' + comando + ' off.' });
      return true;
    }
    if (comando === '.antispam') g.antispam = valor === 'on';
    else g.boasvindas = valor === 'on';
    await salvar();
    await sock.sendMessage(chat, { text: moldura('⚙️ CONFIGURAÇÃO ATUALIZADA', (comando === '.antispam' ? 'Anti-spam' : 'Boas-vindas') + (valor === 'on' ? ' ativado.' : ' desativado.')) });
    return true;
  }
  if (comando === '.advertir' || comando === '.advertencias') {
    if (!(await ehAdmin(sock, chat, sender))) {
      await sock.sendMessage(chat, { text: moldura('🚫 ACESSO NEGADO', 'Somente administradores podem usar esse comando.') });
      return true;
    }
    if (!mencao) {
      await sock.sendMessage(chat, { text: 'Marque alguém. Exemplo: .advertir @pessoa' });
      return true;
    }
    const id = norm(mencao);
    if (comando === '.advertir') g.advertencias[id] = (g.advertencias[id] || 0) + 1;
    await salvar();
    await sock.sendMessage(chat, { text: moldura('⚠️ ADVERTÊNCIAS', `@ ${id.split('@')[0]} tem ${g.advertencias[id] || 0} advertência(s).\nCom 3, a equipe deve revisar o caso.`), mentions: [mencao] });
    return true;
  }
  if (comando === '.marcar' || comando === '.totag') {
    if (!(await ehAdmin(sock, chat, sender))) {
      await sock.sendMessage(chat, { text: moldura('🚫 ACESSO NEGADO', 'Somente administradores podem marcar todos.') });
      return true;
    }
    try {
      const meta = await sock.groupMetadata(chat);
      const ids = (meta.participants || []).map(p => p.id).filter(Boolean);
      for (let i = 0; i < ids.length; i += 40) {
        const bloco = ids.slice(i, i + 40);
        await sock.sendMessage(chat, { text: moldura(comando === '.totag' ? '📣 TO TAG' : '📢 ATENÇÃO, GRUPO!', argumento || 'Mensagem para todos os membros.'), mentions: bloco });
      }
    } catch {
      await sock.sendMessage(chat, { text: 'Não consegui consultar os membros do grupo.' });
    }
    return true;
  }
  if (comando === '.toimg') {
    const contexto = msg.message?.extendedTextMessage?.contextInfo;
    const citada = contexto?.quotedMessage;
    if (!citada?.stickerMessage) {
      await sock.sendMessage(chat, { text: 'Responda a uma figurinha com .toimg para convertê-la em imagem.' });
      return true;
    }
    try {
      const citadaMsg = {
        key: { remoteJid: chat, id: contexto.stanzaId, participant: contexto.participant, fromMe: false },
        message: citada
      };
      const buffer = await downloadMediaMessage(citadaMsg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
      const imagem = await sharp(buffer).png().toBuffer();
      await sock.sendMessage(chat, { image: imagem, caption: '🖼️ Figurinha convertida em imagem pelo Void Bot.' });
    } catch (e) {
      console.error('Erro ao converter figurinha:', e);
      await sock.sendMessage(chat, { text: 'Não consegui converter essa figurinha.' });
    }
    return true;
  }
  if (comando === '.dado') {
    await sock.sendMessage(chat, { text: moldura('🎲 DADO', 'Você tirou: ' + (Math.floor(Math.random()*6)+1)) });
    return true;
  }
  if (comando === '.ppt') {
    const escolha = limpar(partes[1] || '');
    const opcoes = ['pedra','papel','tesoura'];
    if (!opcoes.includes(escolha)) {
      await sock.sendMessage(chat, { text: 'Use .ppt pedra, .ppt papel ou .ppt tesoura.' });
      return true;
    }
    const bot = opcoes[Math.floor(Math.random()*3)];
    const ganhou = escolha === bot ? 'Empate!' : (escolha === 'pedra' && bot === 'tesoura' || escolha === 'papel' && bot === 'pedra' || escolha === 'tesoura' && bot === 'papel') ? 'Você ganhou! 🎉' : 'O Void Bot ganhou! 😈';
    await sock.sendMessage(chat, { text: moldura('✊ PEDRA, PAPEL E TESOURA', `Você: ${escolha}\nVoid: ${bot}\n${ganhou}`) });
    return true;
  }
  if (comando === '.quiz') {
    const q = perguntas[Math.floor(Math.random()*perguntas.length)];
    quizzes.set(chat, { resposta: q.a.map(limpar), criador: sender, vence: agora + 60000 });
    await sock.sendMessage(chat, { text: moldura('🧠 QUIZ VOID', q.q + '\nResponda com .responder sua resposta (60 segundos).') });
    return true;
  }
  if (comando === '.responder') {
    const q = quizzes.get(chat);
    if (!q || q.vence < agora) {
      await sock.sendMessage(chat, { text: 'Não há quiz ativo. Digite .quiz para começar.' });
    } else if (q.resposta.includes(limpar(argumento))) {
      quizzes.delete(chat);
      await sock.sendMessage(chat, { text: moldura('🏆 RESPOSTA CERTA!', 'Parabéns, @' + sender.split('@')[0] + '!'), mentions: [sender] });
    } else {
      await sock.sendMessage(chat, { text: 'Ainda não! Tente de novo.' });
    }
    return true;
  }
  if (comando === '.piada') {
    await sock.sendMessage(chat, { text: moldura('😂 PIADA VOID', piadas[Math.floor(Math.random()*piadas.length)]) });
    return true;
  }
  if (comando === '.ship') {
    let alvo = mencao;
    if (!alvo) {
      try {
        const meta = await sock.groupMetadata(chat);
        const membros = (meta.participants || []).map(p => p.id).filter(id => norm(id) !== norm(sender));
        alvo = membros[Math.floor(Math.random()*membros.length)];
      } catch {}
    }
    if (!alvo) {
      await sock.sendMessage(chat, { text: 'Não consegui escolher um par.' });
      return true;
    }
    const pct = Math.floor(Math.random()*101);
    await sock.sendMessage(chat, { text: moldura('💘 VOID SHIP', `@${sender.split('@')[0]} + @${alvo.split('@')[0]}\nCompatibilidade: ${pct}% ${pct > 75 ? '💞' : pct > 40 ? '💗' : '💔'}`), mentions: [sender, alvo] });
    return true;
  }
  if (comando === '.traduzir') {
    await traduzir(sock, chat, texto);
    return true;
  }
  if (comando === '.ia' && ['on', 'off'].includes(limpar(partes[1] || ''))) {
    if (!(await ehAdmin(sock, chat, sender))) {
      await sock.sendMessage(chat, { text: moldura('🚫 ACESSO NEGADO', 'Somente administradores podem ligar ou desligar a participação automática da IA.') });
      return true;
    }
    g.autoIA = limpar(partes[1]) === 'on';
    await salvar();
    await sock.sendMessage(chat, { text: moldura('🤖 VOID CORE', g.autoIA ? 'Modo resenha automático ativado! Vou entrar na conversa de vez em quando. 😈' : 'Participação automática desativada. Ainda posso responder com .ia [pergunta].') });
    return true;
  }
  if (['.ia','.resumir','.explicar','.corrigir','.codigo'].includes(comando)) {
    if (!argumento) {
      await sock.sendMessage(chat, { text: 'Escreva o texto ou a pergunta depois do comando.' });
      return true;
    }
    const instrucoes = {
      '.ia': argumento,
      '.resumir': 'Resuma em português, de forma clara e curta: ' + argumento,
      '.explicar': 'Explique em português, com linguagem simples: ' + argumento,
      '.corrigir': 'Corrija a gramática e a ortografia, mantendo o sentido: ' + argumento,
      '.codigo': 'Ajude com programação. Explique e dê um exemplo seguro: ' + argumento
    };
    await mandarIA(sock, chat, '🧠 VOID AI', instrucoes[comando]);
    return true;
  }
  if (comando === '.imagem') {
    if (!argumento) {
      await sock.sendMessage(chat, { text: 'Use .imagem descrição do que deseja criar.' });
      return true;
    }
    try {
      const prompt = argumento.slice(0, 300);
      const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(prompt) + '?width=768&height=768&nologo=true';
      const r = await fetch(url, { signal: AbortSignal.timeout(45000) });
      if (!r.ok) throw new Error('Gerador respondeu HTTP ' + r.status);
      const buffer = Buffer.from(await r.arrayBuffer());
      await sock.sendMessage(chat, { image: buffer, caption: '🖼️ Imagem criada pelo Void Bot' });
    } catch (e) {
      console.error('Erro ao gerar imagem:', e);
      await sock.sendMessage(chat, { text: moldura('⚠️ VOID IMAGE', 'O gerador de imagens está indisponível no momento.') });
    }
    return true;
  }
  return false;
}
