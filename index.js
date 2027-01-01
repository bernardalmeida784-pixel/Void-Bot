
import receitasExtras from './receitas-extra.json' with { type: 'json' };

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage
} from '@whiskeysockets/baileys';

import { sendSoundSticker } from 'wa-sound-sticker';
import { Sticker, StickerTypes } from 'wa-sticker-formatter';
import sharp from 'sharp';
import ffmpeg from 'fluent-ffmpeg';
import pino from 'pino';
import { iniciarPaginaQr } from './qr-web.js';
import { iniciarExtras, processarExtras, boasVindas } from './extras.js';

import {
  writeFile,
  readFile,
  unlink,
  rename,
  readdir,
  stat
} from 'fs/promises';

import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { lookup } from 'dns/promises';
import { isIP } from 'net';

// ═══════════════════════════════════
// CONFIGURAÇÕES
// ═══════════════════════════════════

const logger = pino({ level: 'silent' });

const NOME_GRUPO = 'Void Bot';
const FUSO = 'America/Sao_Paulo';
const ARQUIVO_ECONOMIA = './economia.json';

let economia = {};
let donoIds = new Set();
let intervaloHorario = null;
let verificandoHorario = false;
let ultimoHorarioExecutado = '';

const muted = new Map();
const antiLink = new Set();
const processadas = new Set();
const historicoComandos = new Map();
const avisosAntiLoop = new Map();

// ═══════════════════════════════════
// FUNÇÕES GERAIS
// ═══════════════════════════════════

function moldura(titulo, conteudo) {
  return (
    `╭━━━〔 ${titulo} 〕━━━╮\n┃\n` +
    conteudo.split('\n').map(l => `┃  ${l}`).join('\n') +
    `\n┃\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n       ✦ 𝐕𝐎𝐈𝐃 𝐁𝐎𝐓 ✦`
  );
}

function dinheiro(valor) {
  return Number(valor).toLocaleString('pt-BR');
}

function normalizar(jid = '') {
  return String(jid).split(':')[0].toLowerCase();
}

function normalizarNome(nome = '') {
  return String(nome)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function idsDoJid(jid) {
  if (!jid) return [];
  const base = normalizar(jid);
  return [base, base.split('@')[0]];
}

function ehDono(jid, fromMe) {
  return Boolean(fromMe) ||
    idsDoJid(jid).some(id => donoIds.has(id));
}

function obterTexto(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  ).trim();
}

function obterMencao(msg) {
  const contexto =
    msg.message?.extendedTextMessage?.contextInfo;

  return (
    contexto?.mentionedJid?.[0] ||
    contexto?.participant ||
    null
  );
}


async function executarMarcacaoIA(sock, chat, sender, texto, ehGrupo, msg) {
  const pedido = texto.match(/^\.ia\s+marca\s+(.+?)\s+(\d+)\s+vez(?:es)?\s*$/i);
  if (!pedido) return false;
  if (!ehGrupo) {
    await sock.sendMessage(chat, { text: 'Esse comando só funciona em grupos.' });
    return true;
  }

  const metadata = await obterGrupo(chat, sock);
  const criador = metadata?.participants?.find(p => p.admin === 'superadmin' || p.superadmin);
  const idsCriador = idsDoJid(criador?.id || criador?.jid);
  if (!criador || !idsDoJid(sender).some(id => idsCriador.includes(id))) {
    await sock.sendMessage(chat, { text: moldura('🚫 ACESSO NEGADO', 'Somente o criador do grupo pode usar esse recurso.') });
    return true;
  }

  const quantidade = Number(pedido[2]);
  if (!Number.isSafeInteger(quantidade) || quantidade < 1) {
    await sock.sendMessage(chat, { text: 'Use: .ia marca @pessoa 3 vezes' });
    return true;
  }
  if (quantidade > 5) {
    await sock.sendMessage(chat, { text: moldura('🛡️ LIMITE DE MARCAÇÕES', 'Por segurança, cada pedido pode enviar no máximo 5 mensagens separadas.') });
    return true;
  }

  // A menção nativa do WhatsApp é mais confiável que tentar adivinhar pelo nome digitado.
  const jidMencionado = obterMencao(msg);
  let alvo = null;

  if (jidMencionado) {
    const participante = metadata?.participants?.find(p => {
      const ids = [p.id, p.jid, p.lid].filter(Boolean).map(normalizar);
      return ids.includes(normalizar(jidMencionado));
    });
    alvo = participante?.id || participante?.jid || participante?.lid || null;

    if (!alvo) {
      await sock.sendMessage(chat, { text: 'Não consegui confirmar essa menção na lista do grupo. Selecione a pessoa na lista de contatos que aparece ao digitar @ e tente novamente.' });
      return true;
    }
  } else {
    const nome = normalizarNome(pedido[1]);
    if (!nome) {
      await sock.sendMessage(chat, { text: 'Use: .ia marca @pessoa 3 vezes' });
      return true;
    }

    const participantes = metadata?.participants || [];
    const nomesParticipantes = participantes.map(p => ({
      participante: p,
      nomes: [p.notify, p.name, p.verifiedName, p.id, p.jid]
        .filter(Boolean)
        .map(normalizarNome)
    }));

    const exatos = nomesParticipantes.filter(item => item.nomes.includes(nome));
    const candidatos = exatos.length
      ? exatos
      : nomesParticipantes.filter(item => item.nomes.some(n => n.includes(nome)));

    if (candidatos.length !== 1) {
      await sock.sendMessage(chat, { text: candidatos.length ? 'Encontrei mais de uma pessoa com esse nome. Selecione a pessoa pela lista do WhatsApp ao digitar @.' : 'Não encontrei essa pessoa no grupo. Digite @ e selecione o participante na lista do WhatsApp.' });
      return true;
    }

    const participante = candidatos[0].participante;
    alvo = participante.id || participante.jid || participante.lid || null;
  }

  if (!alvo) {
    await sock.sendMessage(chat, { text: 'Não consegui identificar essa pessoa no grupo. Tente selecioná-la pela lista do WhatsApp usando @.' });
    return true;
  }

  for (let i = 0; i < quantidade; i++) {
    await sock.sendMessage(chat, {
      text: `@${alvo.split('@')[0]}`,
      mentions: [alvo]
    });
    if (i < quantidade - 1) await new Promise(resolve => setTimeout(resolve, 2500));
  }
  return true;
}

function obterMensagemComMidia(msg) {
  const mensagem = msg.message || {};

  if (mensagem.imageMessage || mensagem.videoMessage) {
    return msg;
  }

  const contexto =
    mensagem.extendedTextMessage?.contextInfo;

  if (!contexto?.quotedMessage) return null;

  return {
    key: {
      remoteJid: msg.key.remoteJid,
      id: contexto.stanzaId,
      participant: contexto.participant,
      fromMe: false
    },
    message: contexto.quotedMessage
  };
}


function bloquearLoopDeComando(chat, sender, texto) {
  const agora = Date.now();
  const chave = chat + ':' + normalizar(sender);
  const assinatura = texto.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 180);
  const recentes = (historicoComandos.get(chave) || [])
    .filter(item => agora - item.tempo < 15000);
  const repeticoes = recentes.filter(item => item.assinatura === assinatura).length;
  if (repeticoes >= 2 || recentes.length >= 10) {
    historicoComandos.set(chave, recentes);
    return true;
  }
  recentes.push({ assinatura, tempo: agora });
  historicoComandos.set(chave, recentes);
  if (historicoComandos.size > 2500) {
    for (const [id, itens] of historicoComandos) {
      if (!itens.length || agora - itens[itens.length - 1].tempo > 60000) {
        historicoComandos.delete(id);
        avisosAntiLoop.delete(id);
      }
      if (historicoComandos.size <= 2000) break;
    }
  }
  return false;
}

async function limparCacheTemporario() {
  try {
    const agora = Date.now();
    const arquivos = await readdir(tmpdir());
    let removidos = 0;
    for (const nome of arquivos) {
      if (!nome.startsWith('void-')) continue;
      const caminho = join(tmpdir(), nome);
      try {
        const info = await stat(caminho);
        if (info.isFile() && agora - info.mtimeMs > 2 * 60 * 60 * 1000) {
          await unlink(caminho);
          removidos++;
        }
      } catch {}
    }
    console.log('🧹 Limpeza de cache temporário concluída. Arquivos removidos:', removidos);
  } catch (erro) {
    console.warn('Não foi possível limpar o cache temporário:', erro.message);
  }
}

function esperar(ms) {
  const minutos = Math.ceil(ms / 60000);

  return minutos >= 60
    ? `${Math.floor(minutos / 60)}h ${minutos % 60}min`
    : `${minutos}min`;
}

// ═══════════════════════════════════
// ECONOMIA
// ═══════════════════════════════════

async function carregarEconomia() {
  try {
    economia = JSON.parse(
      await readFile(ARQUIVO_ECONOMIA, 'utf8')
    );

    if (
      !economia ||
      typeof economia !== 'object' ||
      Array.isArray(economia)
    ) {
      economia = {};
    }
  } catch (erro) {
    if (erro.code !== 'ENOENT') {
      console.error('Erro ao carregar economia:', erro);
    }

    economia = {};
    await salvarEconomia();
  }
}

async function salvarEconomia() {
  const temporario = `${ARQUIVO_ECONOMIA}.tmp`;

  await writeFile(
    temporario,
    JSON.stringify(economia, null, 2)
  );

  await rename(temporario, ARQUIVO_ECONOMIA);
}

function conta(chat, usuario) {
  if (!economia[chat]) economia[chat] = {};

  if (!economia[chat][usuario]) {
    economia[chat][usuario] = {
      saldo: 0,
      daily: 0,
      trabalho: 0,
      roubo: 0
    };
  }

  return economia[chat][usuario];
}

async function economiaComando(
  sock, chat, sender, texto, comando, msg, dono
) {
  const jogador = conta(chat, sender);
  const agora = Date.now();
  const mencao = obterMencao(msg);
  const partes = texto.split(/\s+/);

  if (comando === '.addvc') {
    if (!dono) {
      await sock.sendMessage(chat, {
        text: moldura('🚫 ACESSO NEGADO', 'Comando exclusivo do dono.')
      });
      return;
    }

    const quantidade = Number(partes[1]);
    const alvo = mencao || sender;
    const destino = conta(chat, alvo);

    if (
      !Number.isSafeInteger(quantidade) ||
      quantidade <= 0 ||
      !Number.isSafeInteger(destino.saldo + quantidade)
    ) {
      await sock.sendMessage(chat, {
        text: moldura('⚠️ VOID BANK', 'Use: .addvc 10000 ou marque alguém com .addvc 10000')
      });
      return;
    }

    destino.saldo += quantidade;
    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '👑 VOID ADMIN',
        `Adicionado: ${dinheiro(quantidade)} VC\nSaldo: ${dinheiro(destino.saldo)} VC`
      ),
      mentions: [alvo]
    });
    return;
  }

  if (comando === '.saldo') {
    await sock.sendMessage(chat, {
      text: moldura(
        '💰 VOID BANK',
        `Jogador: @${sender.split('@')[0]}\nSaldo: ${dinheiro(jogador.saldo)} VC`
      ),
      mentions: [sender]
    });
    return;
  }

  if (comando === '.daily') {
    const restante = 86400000 - (agora - jogador.daily);

    if (restante > 0) {
      await sock.sendMessage(chat, {
        text: moldura('⏳ DAILY', `Volte em ${esperar(restante)}.`)
      });
      return;
    }

    const premio = Math.floor(Math.random() * 501) + 500;
    jogador.saldo += premio;
    jogador.daily = agora;
    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '🎁 RECOMPENSA DIÁRIA',
        `Você recebeu ${dinheiro(premio)} VC!\nSaldo: ${dinheiro(jogador.saldo)} VC`
      )
    });
    return;
  }

  if (comando === '.trabalhar') {
    const restante = 1800000 - (agora - jogador.trabalho);

    if (restante > 0) {
      await sock.sendMessage(chat, {
        text: moldura('💼 TRABALHO', `Volte em ${esperar(restante)}.`)
      });
      return;
    }

    const premio = Math.floor(Math.random() * 201) + 100;
    jogador.saldo += premio;
    jogador.trabalho = agora;
    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '💼 EXPEDIENTE FINALIZADO',
        `Pagamento: ${dinheiro(premio)} VC\nSaldo: ${dinheiro(jogador.saldo)} VC`
      )
    });
    return;
  }

  if (comando === '.pix') {
    const quantidade = Number(partes[2]);

    if (
      !mencao ||
      !Number.isSafeInteger(quantidade) ||
      quantidade <= 0 ||
      normalizar(mencao) === normalizar(sender)
    ) {
      await sock.sendMessage(chat, {
        text: moldura('💸 VOID PIX', 'Use: .pix @pessoa 100')
      });
      return;
    }

    const destino = conta(chat, mencao);

    if (jogador.saldo < quantidade) {
      await sock.sendMessage(chat, {
        text: moldura('❌ PIX RECUSADO', 'Saldo insuficiente.')
      });
      return;
    }

    jogador.saldo -= quantidade;
    destino.saldo += quantidade;
    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '💸 PIX CONCLUÍDO',
        `${dinheiro(quantidade)} VC enviados para @${mencao.split('@')[0]}.`
      ),
      mentions: [mencao]
    });
    return;
  }

  if (comando === '.rank') {
    const ranking = Object.entries(economia[chat] || {})
      .sort((a, b) => b[1].saldo - a[1].saldo)
      .slice(0, 10);

    const linhas = ranking.map(([id, dados], i) =>
      `${i + 1}º ┃ ${id.split('@')[0]} — ${dinheiro(dados.saldo)} VC`
    );

    await sock.sendMessage(chat, {
      text: moldura('🏆 RANKING VOID', linhas.join('\n') || 'Ainda não existem jogadores.')
    });
    return;
  }

  if (comando === '.loja') {
    await sock.sendMessage(chat, {
      text: moldura('🛒 VOID STORE', 'Loja em desenvolvimento. Itens em breve!')
    });
    return;
  }

  if (comando === '.apostar') {
    const quantidade = Number(partes[1]);

    if (
      !Number.isSafeInteger(quantidade) ||
      quantidade <= 0 ||
      jogador.saldo < quantidade
    ) {
      await sock.sendMessage(chat, {
        text: moldura('🎰 VOID CASINO', 'Use .apostar 100 com saldo suficiente.')
      });
      return;
    }

    const ganhou = Math.random() < 0.5;
    jogador.saldo += ganhou ? quantidade : -quantidade;
    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '🎰 VOID CASINO',
        `${ganhou ? '🎉 Você ganhou!' : '💀 Você perdeu!'}\nSaldo: ${dinheiro(jogador.saldo)} VC`
      )
    });
    return;
  }

  if (comando === '.roubar') {
    if (!mencao || normalizar(mencao) === normalizar(sender)) {
      await sock.sendMessage(chat, {
        text: moldura('🦹 ROUBO', 'Use: .roubar @pessoa')
      });
      return;
    }

    const restante = 3600000 - (agora - jogador.roubo);

    if (restante > 0) {
      await sock.sendMessage(chat, {
        text: moldura('⏳ ROUBO', `Tente novamente em ${esperar(restante)}.`)
      });
      return;
    }

    const alvo = conta(chat, mencao);
    jogador.roubo = agora;

    if (Math.random() < 0.5 && alvo.saldo > 0) {
      const valor = Math.min(
        alvo.saldo,
        Math.floor(Math.random() * 201) + 50
      );

      alvo.saldo -= valor;
      jogador.saldo += valor;

      await sock.sendMessage(chat, {
        text: moldura('🤑 ROUBO BEM-SUCEDIDO', `Você conseguiu ${dinheiro(valor)} VC!`)
      });
    } else {
      const multa = Math.min(
        jogador.saldo,
        Math.floor(Math.random() * 101) + 1
      );

      jogador.saldo -= multa;

      await sock.sendMessage(chat, {
        text: moldura('🚔 VOCÊ FOI PEGO', `Multa: ${dinheiro(multa)} VC.`)
      });
    }

    await salvarEconomia();
  }
}

// ═══════════════════════════════════
// FIGURINHAS
// ═══════════════════════════════════

async function criarSticker(sock, chat, msg) {
  try {
    const midia = obterMensagemComMidia(msg);
    const imagem = midia?.message?.imageMessage;

    if (!imagem) {
      await sock.sendMessage(chat, {
        text: moldura('🖼️ VOID STICKER', 'Envie uma foto com .sticker na legenda ou responda a uma foto com .s.')
      });
      return;
    }

    await sock.sendMessage(chat, {
      text: moldura('🖼️ VOID STICKER', 'Recebi sua imagem!\nGirando 90° e preparando sua figurinha... ⏳')
    });

    const buffer = await downloadMediaMessage(
      midia,
      'buffer',
      {},
      { logger, reuploadRequest: sock.updateMediaMessage }
    );

    // Mantém o conteúdo reto e adapta a imagem para uma tela horizontal 16:9.
    const imagemHorizontal = await sharp(buffer)
      .rotate()
      .resize(512, 288, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .png()
      .toBuffer();

    const sticker = new Sticker(imagemHorizontal, {
      pack: 'Void Bot',
      author: 'Void Bot',
      type: StickerTypes.FULL,
      quality: 75
    });

    await sock.sendMessage(chat, {
      sticker: await sticker.toBuffer()
    });

    await sock.sendMessage(chat, {
      text: moldura('🖤 PRONTO!', 'Sua figurinha horizontal foi criada com sucesso!')
    });
  } catch (erro) {
    console.error('Erro no sticker:', erro);

    await sock.sendMessage(chat, {
      text: moldura('❌ ERRO', 'Não consegui criar sua figurinha.')
    });
  }
}

// ═══════════════════════════════════
// FIGAUDIO
// ═══════════════════════════════════


function ipPrivado(ip) {
  if (isIP(ip) === 4) {
    const p = ip.split('.').map(Number);
    return p[0] === 0 || p[0] === 10 || p[0] === 127 ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 192 && p[1] === 0 && p[2] === 0) ||
      (p[0] === 198 && (p[1] === 18 || p[1] === 19)) ||
      p[0] >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') ||
    v6.startsWith('fd') || /^fe[89ab]/.test(v6) ||
    v6.startsWith('ff') || v6.startsWith('::ffff:');
}

async function validarUrlPublica(valor) {
  let url;
  try { url = new URL(valor); } catch { throw new Error('Link inválido.'); }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Use um link HTTPS público e direto para o vídeo.');
  }
  const host = url.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Esse endereço não é permitido.');
  }
  const literal = isIP(host);
  const enderecos = literal ? [{ address: host }] : await lookup(host, { all: true });
  if (!enderecos.length || enderecos.some(item => ipPrivado(item.address))) {
    throw new Error('O link aponta para um endereço privado ou não permitido.');
  }
  return url;
}

async function baixarVideoDoLink(link) {
  let url = await validarUrlPublica(link);
  let resposta;
  for (let tentativa = 0; tentativa < 4; tentativa++) {
    resposta = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
      headers: { 'User-Agent': 'VoidBot/2.0 media-fetcher' }
    });
    if ([301, 302, 303, 307, 308].includes(resposta.status)) {
      const destino = resposta.headers.get('location');
      if (!destino || tentativa === 3) throw new Error('O link redirecionou muitas vezes.');
      url = await validarUrlPublica(new URL(destino, url).toString());
      continue;
    }
    break;
  }
  if (!resposta?.ok) throw new Error('Não consegui acessar o vídeo (HTTP ' + (resposta?.status || 'erro') + ').');
  const tipo = (resposta.headers.get('content-type') || '').split(';')[0].toLowerCase();
  if (!(tipo.startsWith('video/') || tipo === 'application/octet-stream' || tipo === 'binary/octet-stream')) {
    throw new Error('O link precisa apontar diretamente para um arquivo de vídeo, não para uma página.');
  }
  const tamanho = Number(resposta.headers.get('content-length') || 0);
  const limite = 30 * 1024 * 1024;
  if (tamanho > limite) throw new Error('O vídeo ultrapassa o limite de 30 MB.');
  const partes = [];
  let total = 0;
  for await (const parte of resposta.body) {
    total += parte.length;
    if (total > limite) throw new Error('O vídeo ultrapassa o limite de 30 MB.');
    partes.push(Buffer.from(parte));
  }
  if (!total) throw new Error('O link retornou um arquivo vazio.');
  const extensao = tipo === 'video/webm' ? '.webm' : tipo === 'video/quicktime' ? '.mov' : '.mp4';
  return { buffer: Buffer.concat(partes), extensao };
}

async function criarFigAudio(sock, chat, msg, texto = '') {
  let arquivo = null;
  let arquivoRotacionado = null;
  try {
    const link = texto.trim().split(/\\s+/).slice(1).join(' ').trim();
    let buffer;
    let extensao = '.mp4';
    if (link) {
      const baixado = await baixarVideoDoLink(link);
      buffer = baixado.buffer;
      extensao = baixado.extensao;
    } else {
      const midia = obterMensagemComMidia(msg);
      const video = midia?.message?.videoMessage;
      if (!video) {
        await sock.sendMessage(chat, {
          text: moldura('🎬 VOID FIGAUDIO', 'Envie um vídeo com .figaudio na legenda, responda a um vídeo com .figaudio ou use .figaudio https://link-direto-do-video.mp4.')
        });
        return;
      }
      const tamanho = Number(video.fileLength || 0);
      if (tamanho > 30 * 1024 * 1024) {
        await sock.sendMessage(chat, { text: moldura('⚠️ VOID FIGAUDIO', 'O vídeo ultrapassa o limite de 30 MB.') });
        return;
      }
      buffer = await downloadMediaMessage(
        midia,
        'buffer',
        {},
        { logger, reuploadRequest: sock.updateMediaMessage }
      );
    }

    await sock.sendMessage(chat, {
      text: moldura('🎬 VOID FIGAUDIO', 'Vídeo recebido! Girando 90° e preparando a figurinha com áudio... ⏳')
    });

    arquivo = join(tmpdir(), `void-${randomUUID()}${extensao}`);
    arquivoRotacionado = join(tmpdir(), `void-rotacionado-${randomUUID()}.mp4`);
    await writeFile(arquivo, buffer);

    // Mantém o vídeo reto e encaixa o conteúdo em um quadro horizontal 16:9.
    // O áudio original é preservado para continuar dentro da figurinha.
    await new Promise((resolve, reject) => {
      ffmpeg(arquivo)
        .videoFilters('scale=512:288:force_original_aspect_ratio=decrease,pad=512:288:(ow-iw)/2:(oh-ih)/2:color=black@0')
        .outputOptions([
          '-map 0:v:0',
          '-map 0:a?',
          '-c:v libx264',
          '-preset veryfast',
          '-crf 23',
          '-pix_fmt yuv420p',
          '-c:a aac',
          '-b:a 128k',
          '-movflags +faststart'
        ])
        .on('end', resolve)
        .on('error', reject)
        .save(arquivoRotacionado);
    });

    await sendSoundSticker(sock, chat, {
      filePath: arquivoRotacionado,
      useVideoAudio: true,
      packName: 'Void Bot',
      author: 'Void Bot'
    });

    await sock.sendMessage(chat, {
      text: moldura('🖤 FIGURINHA CONCLUÍDA', 'Sua figurinha horizontal com áudio foi enviada em uma única mensagem!')
    });
  } catch (erro) {
    console.error('Erro no Figaudio:', erro);
    await sock.sendMessage(chat, {
      text: moldura('❌ ERRO NO FIGAUDIO', erro.message?.includes('link') || erro.message?.includes('HTTPS') || erro.message?.includes('vídeo') ? erro.message : 'Não consegui processar o vídeo. Verifique o link ou tente outro arquivo.')
    });
  } finally {
    if (arquivo) await unlink(arquivo).catch(() => {});
    if (arquivoRotacionado) await unlink(arquivoRotacionado).catch(() => {});
  }
}

// ═══════════════════════════════════
// HORÁRIO AUTOMÁTICO
// ═══════════════════════════════════

function horarioBrasil() {
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: FUSO,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date());

  const hora = partes.find(p => p.type === 'hour')?.value;
  const minuto = partes.find(p => p.type === 'minute')?.value;

  return `${hora}:${minuto}`;
}

async function localizarGrupoVoid(sock) {
  const grupos = await sock.groupFetchAllParticipating();

  console.log('📋 GRUPOS ENCONTRADOS PELO VOID BOT:');

  for (const [id, grupo] of Object.entries(grupos)) {
    console.log(`📌 ${grupo.subject} | ${id}`);
  }

  const encontrado = Object.entries(grupos).find(
    ([id, grupo]) =>
      normalizarNome(grupo.subject) === normalizarNome(NOME_GRUPO)
  );

  if (!encontrado) {
    console.log('❌ Grupo Void Bot não encontrado.');
    return null;
  }

  console.log('✅ Grupo Void Bot encontrado!');
  return encontrado[0];
}

function botEhAdmin(grupo, sock) {
  const meusIds = [
    ...idsDoJid(sock.user?.id),
    ...idsDoJid(sock.user?.lid)
  ];

  const participante = grupo?.participants?.find(p => {
    const ids = [
      ...idsDoJid(p.id),
      ...idsDoJid(p.lid)
    ];

    return ids.some(id => meusIds.includes(id));
  });

  return Boolean(participante?.admin || participante?.superadmin);
}

async function controlarHorario(sock) {
  if (verificandoHorario) return false;

  verificandoHorario = true;

  try {
    const horario = horarioBrasil();

    if (horario !== '23:00' && horario !== '08:00') {
      return false;
    }

    const grupoId = await localizarGrupoVoid(sock);
    if (!grupoId) return false;

    const grupo = await sock.groupMetadata(grupoId);

    if (!botEhAdmin(grupo, sock)) {
      console.log('⚠️ Void Bot precisa ser administrador.');
      return false;
    }

    const fechado = horario === '23:00';

    await sock.groupSettingUpdate(
      grupoId,
      fechado ? 'announcement' : 'not_announcement'
    );

    await sock.sendMessage(grupoId, {
      text: moldura(
        '⏰ HORÁRIO AUTOMÁTICO',
        fechado
          ? '🌙 O grupo foi fechado às 23:00.\nAté amanhã às 08:00!'
          : '☀️ O grupo foi aberto às 08:00.\nBom dia, pessoal!'
      )
    });

    console.log(`⏰ Grupo Void Bot ${fechado ? 'fechado' : 'aberto'}.`);
    return true;
  } catch (erro) {
    console.error('Erro no horário automático:', erro);
    return false;
  } finally {
    verificandoHorario = false;
  }
}

async function verificarHorarioProgramado(sock) {
  const horario = horarioBrasil();

  if (horario !== '23:00' && horario !== '08:00') return;

  const data = new Intl.DateTimeFormat('en-CA', {
    timeZone: FUSO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  const chave = `${data}-${horario}`;

  if (ultimoHorarioExecutado === chave) return;

  if (await controlarHorario(sock)) {
    ultimoHorarioExecutado = chave;
  }
}

// ═══════════════════════════════════
// ADMINISTRAÇÃO
// ═══════════════════════════════════

async function obterGrupo(chat, sock) {
  if (!chat.endsWith('@g.us')) return null;

  try {
    return await sock.groupMetadata(chat);
  } catch (erro) {
    console.error('Erro ao obter dados do grupo:', erro.message);
    return null;
  }
}

function participanteAdmin(metadata, jid) {
  if (!metadata || !jid) return false;

  const idsAlvo = idsDoJid(jid);

  const participante = metadata.participants?.find(p => {
    const ids = [
      ...idsDoJid(p.id),
      ...idsDoJid(p.lid)
    ];

    return ids.some(id => idsAlvo.includes(id));
  });

  return Boolean(participante?.admin || participante?.superadmin);
}

async function verificarAdmin(sock, chat, sender, fromMe) {
  if (fromMe || ehDono(sender, false)) return true;

  const metadata = await obterGrupo(chat, sock);
  return participanteAdmin(metadata, sender);
}

async function verificarBotAdmin(sock, chat) {
  const metadata = await obterGrupo(chat, sock);

  if (!metadata) return false;

  return (
    participanteAdmin(metadata, sock.user?.id) ||
    participanteAdmin(metadata, sock.user?.lid)
  );
}

// ═══════════════════════════════════
// PREVISÃO DO TEMPO
// ═══════════════════════════════════

function descricaoClima(codigo) {
  const descricoes = {
    0: 'Céu limpo',
    1: 'Predominantemente limpo',
    2: 'Parcialmente nublado',
    3: 'Nublado',
    45: 'Neblina',
    48: 'Neblina com gelo',
    51: 'Garoa leve',
    53: 'Garoa moderada',
    55: 'Garoa intensa',
    61: 'Chuva fraca',
    63: 'Chuva moderada',
    65: 'Chuva forte',
    71: 'Neve fraca',
    73: 'Neve moderada',
    75: 'Neve forte',
    80: 'Pancadas de chuva fracas',
    81: 'Pancadas de chuva moderadas',
    82: 'Pancadas de chuva fortes',
    95: 'Trovoadas',
    96: 'Trovoadas com granizo',
    99: 'Trovoadas fortes com granizo'
  };

  return descricoes[codigo] || 'Condição não identificada';
}

async function enviarPrevisaoTempo(sock, chat, texto) {
  const cidade = texto.replace(/^\.clima\s*/i, '').trim();

  if (!cidade) {
    await sock.sendMessage(chat, {
      text: moldura('🌦️ PREVISÃO DO TEMPO', 'Informe a cidade.\nExemplo: .clima Belo Horizonte')
    });
    return;
  }

  try {
    const busca = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cidade)}&count=1&language=pt&format=json`
    );

    if (!busca.ok) throw new Error('Falha ao buscar cidade.');
    const dadosCidade = await busca.json();
    const local = dadosCidade.results?.[0];

    if (!local) {
      await sock.sendMessage(chat, {
        text: moldura('🌦️ CIDADE NÃO ENCONTRADA', 'Confira o nome e tente novamente.\nExemplo: .clima São Paulo')
      });
      return;
    }

    const consulta = new URL('https://api.open-meteo.com/v1/forecast');
    consulta.search = new URLSearchParams({
      latitude: String(local.latitude),
      longitude: String(local.longitude),
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      forecast_days: '3',
      timezone: 'auto'
    }).toString();

    const resposta = await fetch(consulta);
    if (!resposta.ok) throw new Error('Falha ao consultar previsão.');
    const clima = await resposta.json();
    const atual = clima.current;
    const dias = clima.daily;

    const linhas = [
      `📍 ${local.name}${local.admin1 ? ', ' + local.admin1 : ''}`,
      `🌡️ Agora: ${Math.round(atual.temperature_2m)}°C (sensação de ${Math.round(atual.apparent_temperature)}°C)`,
      `☁️ ${descricaoClima(atual.weather_code)}`,
      `💧 Umidade: ${atual.relative_humidity_2m}%`,
      `💨 Vento: ${Math.round(atual.wind_speed_10m)} km/h`,
      '',
      '📅 PRÓXIMOS DIAS'
    ];

    for (let i = 0; i < dias.time.length; i++) {
      const data = new Date(dias.time[i] + 'T12:00:00');
      const dia = new Intl.DateTimeFormat('pt-BR', {
        weekday: 'short',
        day: '2-digit',
        month: '2-digit',
        timeZone: 'UTC'
      }).format(data);

      linhas.push(
        `${dia}: ${Math.round(dias.temperature_2m_min[i])}°–${Math.round(dias.temperature_2m_max[i])}°C, chuva até ${dias.precipitation_probability_max[i] ?? 0}% — ${descricaoClima(dias.weather_code[i])}`
      );
    }

    linhas.push('', 'Fonte: Open-Meteo');

    await sock.sendMessage(chat, {
      text: moldura('🌦️ PREVISÃO DO TEMPO', linhas.join('\n'))
    });
  } catch (erro) {
    console.error('Erro na previsão do tempo:', erro);
    await sock.sendMessage(chat, {
      text: moldura('⚠️ CLIMA INDISPONÍVEL', 'Não consegui consultar a previsão agora. Tente novamente em instantes.')
    });
  }
}

// ═══════════════════════════════════
// COTAÇÃO DO DÓLAR
// ═══════════════════════════════════

async function enviarCotacaoDolar(sock, chat) {
  try {
    const resposta = await fetch('https://api.frankfurter.app/latest?from=USD&to=BRL');
    if (!resposta.ok) throw new Error('Falha ao consultar cotação.');
    const dados = await resposta.json();
    const cotacao = dados.rates?.BRL;

    if (!cotacao) throw new Error('Cotação não encontrada.');

    const valor = Number(cotacao).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    });
    const data = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(new Date(dados.date + 'T12:00:00'));

    await sock.sendMessage(chat, {
      text: moldura('💵 COTAÇÃO DO DÓLAR', [
        `🇺🇸 1 dólar americano = ${valor}`,
        `📅 Data da cotação: ${data}`,
        '',
        'Cotação de referência (não é preço de compra/venda de bancos ou casas de câmbio).',
        'Fonte: Frankfurter'
      ].join('\\n'))
    });
  } catch (erro) {
    console.error('Erro na cotação do dólar:', erro);
    await sock.sendMessage(chat, {
      text: moldura('⚠️ COTAÇÃO INDISPONÍVEL', 'Não consegui consultar o dólar agora. Tente novamente em instantes.')
    });
  }
}

// ═══════════════════════════════════
// COTAÇÃO DO EURO
// ═══════════════════════════════════

async function enviarCotacaoEuro(sock, chat) {
  try {
    const resposta = await fetch('https://api.frankfurter.dev/v2/rate/eur/brl');
    if (!resposta.ok) throw new Error('Falha ao consultar cotação.');
    const dados = await resposta.json();
    const cotacao = dados.rate;

    if (!cotacao) throw new Error('Cotação não encontrada.');

    const valor = Number(cotacao).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    });
    const data = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(new Date(dados.date + 'T12:00:00'));

    await sock.sendMessage(chat, {
      text: moldura('💶 COTAÇÃO DO EURO', [
        `🇪🇺 1 euro = ${valor}`,
        `📅 Data da cotação: ${data}`,
        '',
        'Cotação de referência (não é preço de compra/venda de bancos ou casas de câmbio).',
        'Fonte: Frankfurter'
      ].join('\\n'))
    });
  } catch (erro) {
    console.error('Erro na cotação do euro:', erro);
    await sock.sendMessage(chat, {
      text: moldura('⚠️ COTAÇÃO INDISPONÍVEL', 'Não consegui consultar o euro agora. Tente novamente em instantes.')
    });
  }
}


 // ═══════════════════════════════════
 // NEWSLETTER / MANCHETES DO DIA
 // ═══════════════════════════════════

function decodificarHtml(texto = '') {
  return texto
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .trim();
}

async function enviarNewsletter(sock, chat) {
  try {
    const url = 'https://news.google.com/rss?hl=pt-BR&gl=BR&ceid=BR:pt-419';
    const resposta = await fetch(url, {
      headers: { 'User-Agent': 'VoidBot/1.0' },
      signal: AbortSignal.timeout(12000)
    });
    if (!resposta.ok) throw new Error('Feed de notícias indisponível.');

    const xml = await resposta.text();
    const itens = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)]
      .slice(0, 6)
      .map(([, item]) => {
        const pegar = tag => {
          const encontrado = item.match(new RegExp('<' + tag + '>([\\s\\S]*?)<\\/' + tag + '>'));
          return encontrado ? decodificarHtml(encontrado[1]) : '';
        };
        return {
          titulo: pegar('title'),
          link: pegar('link')
        };
      })
      .filter(item => item.titulo && item.link);

    if (!itens.length) throw new Error('Nenhuma manchete encontrada.');

    const linhas = [
      '🗞️ PRINCIPAIS MANCHETES DO BRASIL',
      '📅 ' + new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        dateStyle: 'full'
      }).format(new Date()),
      ''
    ];

    itens.forEach((item, i) => {
      linhas.push(`${i + 1}. ${item.titulo}`, item.link, '');
    });

    linhas.push('Fonte: Google Notícias.');

    await sock.sendMessage(chat, {
      text: moldura('🗞️ VOID NEWS', linhas.join('\n'))
    });
  } catch (erro) {
    console.error('Erro na newsletter:', erro);
    await sock.sendMessage(chat, {
      text: moldura('⚠️ VOID NEWS', 'Não consegui carregar as manchetes agora. Tente novamente em alguns instantes.')
    });
  }
}


// ═══════════════════════════════════
// NFL — PROGRAMAÇÃO E RESULTADOS
// ═══════════════════════════════════

function dataHoraNFL(valor) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(valor));
}

async function enviarNFL(sock, chat) {
  try {
    // Endpoint alternativo da ESPN (.web), que pode evitar bloqueios 403
    // O scoreboard sem filtro de datas retorna a semana atual da NFL.
    const url = 'https://site.web.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?limit=100';
    const resposta = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://www.espn.com/'
      },
      signal: AbortSignal.timeout(15000)
    });
    if (!resposta.ok) throw new Error(`ESPN respondeu HTTP ${resposta.status}`);
    const dados = await resposta.json();
    const jogos = (dados.events || []).map(evento => {
      const partida = evento.competitions?.[0];
      const times = partida?.competitors || [];
      const visitante = times.find(t => t.homeAway === 'away');
      const mandante = times.find(t => t.homeAway === 'home');
      if (!visitante || !mandante) return null;
      const encerrado = Boolean(partida.status?.type?.completed);
      const aoVivo = partida.status?.type?.state === 'in';
      const placar = t => t?.score ?? '0';
      const estado = encerrado ? 'FINAL' : aoVivo ? '🔴 AO VIVO' : dataHoraNFL(evento.date);
      return {
        data: new Date(evento.date).getTime(),
        encerrado,
        aoVivo,
        linha: `${estado} | ${visitante.team?.abbreviation || visitante.team?.displayName} ${encerrado || aoVivo ? placar(visitante) : ''} x ${encerrado || aoVivo ? placar(mandante) : ''} ${mandante.team?.abbreviation || mandante.team?.displayName}`
      };
    }).filter(Boolean).sort((a,b) => a.data-b.data);
    const resultados = jogos.filter(j => j.encerrado).slice(-8).reverse();
    const aoVivo = jogos.filter(j => j.aoVivo);
    const proximos = jogos.filter(j => !j.encerrado && !j.aoVivo).slice(0,12);
    const linhas = [];
    if (aoVivo.length) linhas.push('🔴 JOGOS AO VIVO', ...aoVivo.map(j => j.linha), '');
    if (proximos.length) linhas.push('📅 PRÓXIMOS JOGOS', ...proximos.map(j => j.linha), '');
    if (resultados.length) linhas.push('🏁 ÚLTIMOS RESULTADOS', ...resultados.map(j => j.linha));
    if (!linhas.length) linhas.push('A programação ainda não foi disponibilizada pela fonte.');
    linhas.push('', 'Horários de Brasília • Fonte: ESPN');
    await sock.sendMessage(chat, { text: moldura('🏈 NFL — JOGOS E RESULTADOS', linhas.join('\\n')) });
  } catch (erro) {
    console.error('Erro ao consultar NFL:', erro);
    await sock.sendMessage(chat, { text: moldura('⚠️ NFL', 'Não consegui carregar os jogos agora. Tente novamente em alguns instantes.') });
  }
}

// ═══════════════════════════════════
// RECEITAS
// ═══════════════════════════════════

const receitas = {
  arroz: {
    nome: '🍚 ARROZ BRANCO',
    categoria: 'comida',
    ingredientes: ['1 xícara de arroz', '2 xícaras de água quente', '2 dentes de alho picados', '1 colher (sopa) de óleo', 'Sal a gosto'],
    preparo: ['Aqueça o óleo e refogue o alho rapidamente.', 'Acrescente o arroz e mexa por 1 minuto.', 'Adicione a água quente e o sal.', 'Cozinhe em fogo baixo, com a panela parcialmente tampada, até a água secar.', 'Desligue, tampe por 5 minutos e solte os grãos com um garfo.']
  },
  brigadeiro: {
    nome: '🍫 BRIGADEIRO',
    categoria: 'sobremesa',
    ingredientes: ['1 lata ou caixa de leite condensado', '3 colheres (sopa) de chocolate em pó', '1 colher (sopa) de manteiga', 'Chocolate granulado para enrolar (opcional)'],
    preparo: ['Coloque o leite condensado, o chocolate e a manteiga em uma panela.', 'Misture em fogo baixo sem parar.', 'Quando desgrudar do fundo da panela, desligue.', 'Espere esfriar. Sirva de colher ou, com as mãos untadas, faça bolinhas e passe no granulado.']
  },
  brownie: {
    nome: '🍫 BROWNIE DE CHOCOLATE',
    categoria: 'sobremesa',
    ingredientes: ['200 g de chocolate meio amargo', '150 g de manteiga', '1 xícara de açúcar', '3 ovos', '¾ de xícara de farinha de trigo', '2 colheres (sopa) de chocolate em pó', '1 pitada de sal', '½ xícara de nozes ou gotas de chocolate (opcional)'],
    preparo: ['Peça ajuda de um adulto para pré-aquecer o forno a 180 °C e manusear a forma quente.', 'Derreta o chocolate com a manteiga e misture até ficar liso.', 'Em outra tigela, misture os ovos e o açúcar, sem precisar bater muito.', 'Junte o chocolate derretido.', 'Acrescente farinha, chocolate em pó e sal; misture só até incorporar. Adicione as nozes, se quiser.', 'Despeje em forma pequena untada e forrada com papel manteiga.', 'Asse por cerca de 20 a 25 minutos. O centro deve ficar úmido, mas não com massa crua.', 'Espere esfriar antes de cortar em quadrados.']
  },
  panqueca: {
    nome: '🥞 PANQUECA SIMPLES',
    categoria: 'comida',
    ingredientes: ['1 xícara de leite', '1 xícara de farinha de trigo', '1 ovo', '1 colher (sopa) de óleo', '1 pitada de sal'],
    preparo: ['Bata ou misture todos os ingredientes até a massa ficar lisa.', 'Aqueça uma frigideira antiaderente levemente untada.', 'Coloque uma pequena porção de massa e espalhe.', 'Quando as bordas firmarem, vire com uma espátula e doure o outro lado.', 'Repita e recheie como preferir.']
  },
  bolo_cenoura: {
    nome: '🥕 BOLO DE CENOURA',
    categoria: 'sobremesa',
    ingredientes: ['2 cenouras médias picadas', '3 ovos', '½ xícara de óleo', '2 xícaras de açúcar', '2 xícaras de farinha de trigo', '1 colher (sopa) de fermento em pó'],
    preparo: ['Peça ajuda de um adulto para usar o liquidificador e o forno.', 'Bata cenoura, ovos e óleo até ficar homogêneo.', 'Misture o açúcar e a farinha em uma tigela.', 'Adicione a mistura do liquidificador e mexa.', 'Incorpore o fermento delicadamente.', 'Coloque em forma untada e asse a 180 °C por cerca de 35 a 40 minutos, até o palito sair limpo.']
  }
};

Object.assign(receitas, receitasExtras);

async function enviarReceitas(sock, chat, comando, texto) {
  const argumento = texto.trim().split(/\s+/).slice(1).join(' ').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, '').trim();

  if (['.comidas', '.sobremesas', '.receitas', '.lanches', '.saladas', '.bebidas'].includes(comando)) {
    const categorias = { '.comidas': 'comida', '.sobremesas': 'sobremesa', '.lanches': 'lanche', '.saladas': 'salada', '.bebidas': 'bebida' };
    const categoria = categorias[comando] || null;
    const lista = Object.entries(receitas).filter(([, r]) => !categoria || r.categoria === categoria);
    const linhas = lista.map(([chave, r]) => `• ${r.nome} — .receita ${chave}`);
    await sock.sendMessage(chat, { text: moldura(categoria === 'comida' ? '🍽️ RECEITAS DE COMIDAS' : categoria === 'sobremesa' ? '🍰 RECEITAS DE SOBREMESAS' : '📖 CADERNO DE RECEITAS', linhas.join('\n') + '\n\nUse .receita nome para ver os ingredientes e o preparo.\\nExemplo: .receita brownie') });
    return;
  }

  const chave = argumento.replace(/\s+/g, '_');
  const receita = receitas[chave] || Object.values(receitas).find(r => normalizarNome(r.nome).includes(normalizarNome(argumento)));
  if (!receita) {
    await sock.sendMessage(chat, { text: moldura('🔎 RECEITA NÃO ENCONTRADA', 'Use .receitas para ver todas as opções.\\nExemplo: .receita brownie') });
    return;
  }

  const conteudo = [
    '🧺 INGREDIENTES',
    ...receita.ingredientes.map((item, i) => `${i + 1}. ${item}`),
    '',
    '👩‍🍳 MODO DE PREPARO',
    ...receita.preparo.map((etapa, i) => `${i + 1}. ${etapa}`)
  ];
  await sock.sendMessage(chat, { text: moldura(receita.nome, conteudo.join('\n')) });
}

// ═══════════════════════════════════
// MENU
// ═══════════════════════════════════

function menuVoid() {
  return moldura(
    '🖤 MENU VOID BOT',
`✦ GERAIS
.ping — Verificar funcionamento
.reiniciar — Reiniciar o bot (dono)
.menu — Mostrar comandos
.clima [cidade] — Previsão do tempo
.dolar / .euro — Cotações
.noticias — Manchetes
.nfl — Jogos e resultados da NFL
.receitas — Catálogo de receitas
.receita [nome] — Ver receita
.regras / .admins — Informações do grupo

✦ VOID ADMIN
.ban @pessoa — Remover membro
.mute / .desmute @pessoa — Silenciar/retirar silêncio
.antilink on/off — Bloquear links
.antispam on/off — Proteção contra spam
.advertir @pessoa — Advertência
.advertencias @pessoa — Consultar advertências
.marcar [mensagem] — Marcar todos (admin)\n.totag [mensagem] — Enviar mensagem marcando todos (admin)
.boasvindas on/off — Mensagem de entrada
.gp f/a — Fechar/abrir grupo manualmente

✦ VOID FUN
.dado — Rolar dado
.ppt pedra/papel/tesoura — Jogo
.quiz / .responder [resposta] — Quiz
.piada — Contar piada
.ship @pessoa — Compatibilidade
.level / .perfil — Seu nível
.rankxp — Ranking de XP

✦ VOID AI
.ia [pergunta] — Conversar com IA
.resumir [texto] — Resumir
.explicar [assunto] — Explicar
.corrigir [texto] — Corrigir texto
.codigo [dúvida] — Ajuda com programação
.imagem [descrição] — Criar imagem
.traduzir [idioma] [texto] — Traduzir

✦ VOID STICKERS
.sticker / .s — Criar figurinha
.toimg — Converter figurinha em imagem
.figaudio — Figurinha com áudio

✦ VOID ECONOMY
.saldo / .daily / .trabalhar
.pix @pessoa 100 — Transferir VC
.rank / .loja / .apostar / .roubar
.addvc 1000 — Adicionar VC (dono)

✦ XP
Mensagens no grupo concedem XP com limite por minuto.

✦ CONFIGURAÇÃO
A Void AI usa a API Groq; modelo principal: GPT-OSS 20B. A cota depende da conta configurada na Railway.
O grupo continua aberto 24 horas.`
  );
}

// ═══════════════════════════════════
// PROCESSAR MENSAGENS
// ═══════════════════════════════════

async function processarMensagem(sock, msg) {
  try {
    if (!msg.message) return;

    const chat = msg.key.remoteJid;
    if (!chat || chat === 'status@broadcast') return;

    const sender = msg.key.participant || chat;
    const fromMe = Boolean(msg.key.fromMe);
    const idMensagem = msg.key.id;

    if (!idMensagem || processadas.has(idMensagem)) return;

    processadas.add(idMensagem);

    if (processadas.size > 3000) {
      const antigas = [...processadas].slice(0, 1000);
      antigas.forEach(id => processadas.delete(id));
    }

    const texto = obterTexto(msg);
    const comando = texto.split(/\s+/)[0]?.toLowerCase();
    const ehGrupo = chat.endsWith('@g.us');
    const dono = ehDono(sender, fromMe);

    // MUTE
    const chaveMute = `${chat}:${normalizar(sender)}`;

    if (ehGrupo && muted.has(chaveMute) && !dono) {
      try {
        await sock.sendMessage(chat, { delete: msg.key });
      } catch {}
      return;
    }

    if (!texto) return;

    if (comando?.startsWith('.') && bloquearLoopDeComando(chat, sender, texto)) {
      const chaveAviso = chat + ':' + normalizar(sender);
      const ultimoAviso = avisosAntiLoop.get(chaveAviso) || 0;
      if (Date.now() - ultimoAviso > 10000) {
        avisosAntiLoop.set(chaveAviso, Date.now());
        await sock.sendMessage(chat, { text: moldura('🛡️ ANTI-LOOP', 'Detectei comandos repetidos em sequência. Aguarde alguns segundos antes de tentar novamente.') });
      }
      return;
    }

    if (comando === '.ia' && await executarMarcacaoIA(sock, chat, sender, texto, ehGrupo, msg)) return;

    const extrasHandled = await processarExtras(sock, msg, { chat, sender, texto, comando, ehGrupo });
    if (extrasHandled) return;

    // ANTI-LINK
    if (
      ehGrupo &&
      antiLink.has(chat) &&
      /(https?:\/\/|www\.|chat\.whatsapp\.com\/)/i.test(texto) &&
      !dono
    ) {
      const metadata = await obterGrupo(chat, sock);

      if (!participanteAdmin(metadata, sender)) {
        try {
          await sock.sendMessage(chat, { delete: msg.key });
          await sock.sendMessage(chat, {
            text: moldura('🚫 ANTI-LINK', 'Links não são permitidos neste grupo!')
          });
        } catch (erro) {
          console.error('Erro no anti-link:', erro);
        }
        return;
      }
    }

    // REINICIAR BOT (EXCLUSIVO DO DONO)
    if (comando === '.reiniciar') {
      if (!dono) {
        await sock.sendMessage(chat, {
          text: moldura('🚫 ACESSO NEGADO', 'Somente o dono do Void Bot pode reiniciá-lo.')
        });
        return;
      }

      await sock.sendMessage(chat, {
        text: moldura('🔄 REINICIANDO', 'O Void Bot vai reiniciar pela Railway. Aguarde alguns segundos...')
      });

      setTimeout(() => {
        console.log('🔄 Reinicialização solicitada pelo dono.');
        process.exit(1);
      }, 1200);
      return;
    }

    // PING
    if (comando === '.ping') {
      await sock.sendMessage(chat, {
        text: moldura('🏓 PONG!', 'Void Bot está online!\nConexão funcionando normalmente. 🖤')
      });
      return;
    }

    // MENU
    if (comando === '.menu') {
      await sock.sendMessage(chat, { text: menuVoid() });
      return;
    }

    // PREVISÃO DO TEMPO
    if (comando === '.clima') {
      await enviarPrevisaoTempo(sock, chat, texto);
      return;
    }

    // COTAÇÃO DO DÓLAR
    if (comando === '.dolar') {
      await enviarCotacaoDolar(sock, chat);
      return;
    }

    // COTAÇÃO DO EURO
    if (comando === '.euro') {
      await enviarCotacaoEuro(sock, chat);
      return;
    }

    // NEWSLETTER / MANCHETES DO DIA
    if (comando === '.noticias') {
      await enviarNewsletter(sock, chat);
      return;
    }

    // NFL: PROGRAMAÇÃO E RESULTADOS
    if (comando === '.nfl') {
      await enviarNFL(sock, chat);
      return;
    }

    // RECEITAS
    if (['.receitas', '.comidas', '.sobremesas', '.lanches', '.saladas', '.bebidas', '.receita'].includes(comando)) {
      await enviarReceitas(sock, chat, comando, texto);
      return;
    }

    // REGRAS
    if (comando === '.regras') {
      await sock.sendMessage(chat, {
        text: moldura(
          '📜 REGRAS DO GRUPO',
`1. Respeite todos os membros.
2. Não envie spam.
3. Não provoque brigas.
4. Não envie links sem autorização.
5. Respeite os administradores.
6. Divirta-se! 🖤`
        )
      });
      return;
    }

    // ADMINS
    if (comando === '.admins' && ehGrupo) {
      const metadata = await obterGrupo(chat, sock);

      if (!metadata) {
        await sock.sendMessage(chat, {
          text: 'Não consegui consultar os administradores.'
        });
        return;
      }

      const admins = metadata.participants.filter(
        p => p.admin || p.superadmin
      );

      await sock.sendMessage(chat, {
        text: moldura(
          '👑 ADMINISTRAÇÃO',
          admins.map(p => `@${(p.id || '').split('@')[0]}`).join('\n') ||
          'Nenhum administrador encontrado.'
        ),
        mentions: admins.map(p => p.id).filter(Boolean)
      });
      return;
    }

    // ECONOMIA
    const comandosEconomia = [
      '.addvc', '.saldo', '.daily', '.trabalhar',
      '.pix', '.rank', '.loja', '.apostar', '.roubar'
    ];

    if (comandosEconomia.includes(comando)) {
      await economiaComando(
        sock, chat, sender, texto, comando, msg, dono
      );
      return;
    }

    // FIGURINHAS
    if (comando === '.sticker' || comando === '.s') {
      await criarSticker(sock, chat, msg);
      return;
    }

    if (comando === '.figaudio') {
      await criarFigAudio(sock, chat, msg, texto);
      return;
    }

    // MODERAÇÃO
    const comandosModeracao = [
      '.ban', '.mute', '.desmute', '.antilink', '.gp'
    ];

    if (!comandosModeracao.includes(comando)) return;

    if (!ehGrupo) {
      await sock.sendMessage(chat, {
        text: 'Esse comando só funciona em grupos.'
      });
      return;
    }

    const autorizado = await verificarAdmin(
      sock, chat, sender, fromMe
    );

    if (!autorizado) {
      await sock.sendMessage(chat, {
        text: moldura('🚫 ACESSO NEGADO', 'Somente administradores podem usar esse comando.')
      });
      return;
    }

    const botAdmin = await verificarBotAdmin(sock, chat);

    if (!botAdmin) {
      await sock.sendMessage(chat, {
        text: moldura('⚠️ VOID BOT', 'Preciso ser administrador do grupo para executar essa ação.')
      });
      return;
    }

    const alvo = obterMencao(msg);

    // BAN
    if (comando === '.ban') {
      if (!alvo) {
        await sock.sendMessage(chat, {
          text: 'Marque a pessoa que deseja remover. Exemplo: .ban @pessoa'
        });
        return;
      }

      if (
        idsDoJid(alvo).some(id =>
          [...idsDoJid(sock.user?.id), ...idsDoJid(sock.user?.lid)].includes(id)
        )
      ) {
        await sock.sendMessage(chat, {
          text: 'Não posso remover a mim mesmo!'
        });
        return;
      }

      await sock.groupParticipantsUpdate(chat, [alvo], 'remove');

      await sock.sendMessage(chat, {
        text: moldura('🔨 MEMBRO REMOVIDO', `O membro @${alvo.split('@')[0]} foi removido do grupo.`),
        mentions: [alvo]
      });
      return;
    }

    // MUTE
    if (comando === '.mute') {
      if (!alvo) {
        await sock.sendMessage(chat, {
          text: 'Marque a pessoa que deseja silenciar.'
        });
        return;
      }

      muted.set(`${chat}:${normalizar(alvo)}`, true);

      await sock.sendMessage(chat, {
        text: moldura('🔇 MEMBRO SILENCIADO', `@${alvo.split('@')[0]} foi silenciado.\nAs mensagens serão apagadas enquanto o bot estiver ligado.`),
        mentions: [alvo]
      });
      return;
    }

    // DESMUTE
    if (comando === '.desmute') {
      if (!alvo) {
        await sock.sendMessage(chat, {
          text: 'Marque a pessoa que deseja retirar o silêncio.'
        });
        return;
      }

      muted.delete(`${chat}:${normalizar(alvo)}`);

      await sock.sendMessage(chat, {
        text: moldura('🔊 SILÊNCIO REMOVIDO', `@${alvo.split('@')[0]} pode voltar a conversar!`),
        mentions: [alvo]
      });
      return;
    }

    // ANTI-LINK
    if (comando === '.antilink') {
      const opcao = texto.split(/\s+/)[1]?.toLowerCase();

      if (opcao === 'on') {
        antiLink.add(chat);
        await sock.sendMessage(chat, {
          text: moldura('🔗 ANTI-LINK', 'Sistema ativado com sucesso!')
        });
      } else if (opcao === 'off') {
        antiLink.delete(chat);
        await sock.sendMessage(chat, {
          text: moldura('🔗 ANTI-LINK', 'Sistema desativado.')
        });
      } else {
        await sock.sendMessage(chat, {
          text: 'Use .antilink on ou .antilink off'
        });
      }
      return;
    }

    // ABRIR E FECHAR GRUPO
    if (comando === '.gp') {
      const opcao = texto.split(/\s+/)[1]?.toLowerCase();

      if (opcao === 'f') {
        await sock.groupSettingUpdate(chat, 'announcement');
        await sock.sendMessage(chat, {
          text: moldura('🔒 GRUPO FECHADO', 'Somente administradores podem enviar mensagens.')
        });
      } else if (opcao === 'a') {
        await sock.groupSettingUpdate(chat, 'not_announcement');
        await sock.sendMessage(chat, {
          text: moldura('🔓 GRUPO ABERTO', 'Todos os membros podem enviar mensagens!')
        });
      } else {
        await sock.sendMessage(chat, {
          text: 'Use .gp f para fechar ou .gp a para abrir.'
        });
      }
      return;
    }

  } catch (erro) {
    console.error('Erro ao processar mensagem:', erro);

    try {
      await sock.sendMessage(msg.key.remoteJid, {
        text: '⚠️ Ocorreu um erro ao executar esse comando.'
      });
    } catch {}
  }
}

// ═══════════════════════════════════
// INICIALIZAÇÃO
// ═══════════════════════════════════

let iniciando = false;
let solicitandoCodigoPareamento = false;

async function iniciarBot() {
  if (iniciando) return;
  iniciando = true;

  try {
    await limparCacheTemporario();
    await carregarEconomia();
    await iniciarExtras();

    const { state, saveCreds } =
      await useMultiFileAuthState('./sessao');

    const sock = makeWASocket({
      auth: state,
      logger,
      browser: ['Void Bot', 'Chrome', '2.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 25000,
      retryRequestDelayMs: 250,
      maxMsgRetryCount: 3
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('group-participants.update', update => {
      boasVindas(sock, update).catch(erro => console.error('Erro nas boas-vindas:', erro));
    });

    sock.ev.on('connection.update', async update => {
      const { connection, lastDisconnect, qr } = update;

      if (qr && !state.creds.registered && !solicitandoCodigoPareamento) {
        const telefone = (process.env.PHONE_NUMBER || '').replace(/\D/g, '');

        if (!telefone) {
          console.log('⚠️ Configure PHONE_NUMBER nas variáveis da Railway com DDI + DDD, somente números.');
          console.log('Use seu próprio número, com código do país e DDD.');
        } else {
          solicitandoCodigoPareamento = true;
          try {
            const codigo = await sock.requestPairingCode(telefone);
            console.log('🔐 CÓDIGO DE PAREAMENTO DO WHATSAPP:', codigo);
            console.log('No celular: Aparelhos conectados > Conectar com número de telefone.');
          } catch (erro) {
            solicitandoCodigoPareamento = false;
            console.error('❌ Não foi possível gerar o código de pareamento:', erro);
          }
        }
      }

      if (connection === 'open') {

        console.log('🖤 VOID BOT CONECTADO!');

        const meusIds = [
          ...idsDoJid(sock.user?.id),
          ...idsDoJid(sock.user?.lid)
        ];

        meusIds.forEach(id => {
          if (id) donoIds.add(id);
        });

        console.log('💰 Sistema de economia carregado.');

        console.log('🕒 Grupo permanece aberto 24 horas; fechamento automático desativado.');
      }

      if (connection === 'close') {
        const codigo =
          lastDisconnect?.error?.output?.statusCode;

        console.log('Conexão encerrada. Código:', codigo);

        if (intervaloHorario) {
          clearInterval(intervaloHorario);
          intervaloHorario = null;
        }

        iniciando = false;

        if (codigo !== DisconnectReason.loggedOut) {
          console.log('Tentando reconectar...');

          setTimeout(() => {
            iniciarBot().catch(console.error);
          }, 5000);
        } else {
          console.log('Sessão desconectada. Será necessário conectar novamente.');
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;

      for (const msg of messages) {
        await processarMensagem(sock, msg);
      }
    });

  } catch (erro) {
    iniciando = false;
    console.error('Erro ao iniciar Void Bot:', erro);
    setTimeout(() => iniciarBot().catch(console.error), 5000);
  }
}

iniciarPaginaQr();
iniciarBot().catch(console.error);
