
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage
} from '@whiskeysockets/baileys';

import { sendSoundSticker } from 'wa-sound-sticker';
import { Sticker, StickerTypes } from 'wa-sticker-formatter';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

import {
  writeFile,
  readFile,
  unlink,
  rename
} from 'fs/promises';

import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';

// ╔════════════════════════════════════╗
// ║           🖤 VOID BOT              ║
// ║          DARK EDITION              ║
// ╚════════════════════════════════════╝

const logger = pino({ level: 'silent' });
const ARQUIVO_ECONOMIA = './economia.json';

const NOME_GRUPO_VOID = 'Void Bot';
const FUSO_HORARIO = 'America/Sao_Paulo';

let economia = {};
let donoIds = new Set();
let horarioIntervalo = null;
let verificandoHorario = false;

const muted = new Map();
const antiLink = new Set();
const processadas = new Set();

// ═══════════════════════════════════
// 🎨 DESIGN DAS MENSAGENS
// ═══════════════════════════════════

function moldura(titulo, conteudo) {
  return (
    `╭━━━〔 ${titulo} 〕━━━╮\n` +
    `┃\n` +
    conteudo.split('\n').map(l => `┃  ${l}`).join('\n') +
    `\n┃\n` +
    `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
    `       ✦ 𝐕𝐎𝐈𝐃 𝐁𝐎𝐓 ✦`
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
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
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
  return (
    msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] ||
    null
  );
}

// ═══════════════════════════════════
// ⏰ HORÁRIO AUTOMÁTICO DO GRUPO
// ═══════════════════════════════════

function horarioBrasilia() {
  const partes = new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO_HORARIO,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date());

  const hora = Number(partes.find(p => p.type === 'hour')?.value);
  const minuto = Number(partes.find(p => p.type === 'minute')?.value);

  return hora * 60 + minuto;
}

async function verificarHorarioVoid(sock) {
  if (verificandoHorario) return;

  verificandoHorario = true;

  try {
    const grupos = await sock.groupFetchAllParticipating();

    const grupoVoid = Object.entries(grupos).find(([jid, grupo]) =>
      jid.endsWith('@g.us') &&
      normalizarNome(grupo.subject) === normalizarNome(NOME_GRUPO_VOID)
    );

    if (!grupoVoid) {
      console.log('⏰ Grupo Ｖｏｉｄ Ｂｏｔ não encontrado.');
      return;
    }

    const [jid, metadata] = grupoVoid;
    const minutos = horarioBrasilia();

    // Fecha das 23:00 até 07:59.
    const deveFechar = minutos >= 1380 || minutos < 480;

    // Não altera se já estiver no estado correto.
    if (typeof metadata.announce === 'boolean' &&
        metadata.announce === deveFechar) {
      return;
    }

    await sock.groupSettingUpdate(
      jid,
      deveFechar ? 'announcement' : 'not_announcement'
    );

    if (deveFechar) {
      console.log('🔒 Grupo Void Bot fechado automaticamente.');
    } else {
      console.log('🔓 Grupo Void Bot aberto automaticamente.');
    }

  } catch (erro) {
    console.error('Erro no horário automático:', erro);
  } finally {
    verificandoHorario = false;
  }
}

function iniciarHorarioVoid(sock) {
  if (horarioIntervalo) {
    clearInterval(horarioIntervalo);
  }

  console.log('⏰ Sistema de horário automático iniciado!');

  verificarHorarioVoid(sock);

  horarioIntervalo = setInterval(() => {
    verificarHorarioVoid(sock);
  }, 60000);
}

function pararHorarioVoid() {
  if (horarioIntervalo) {
    clearInterval(horarioIntervalo);
    horarioIntervalo = null;
  }
}

// ═══════════════════════════════════
// 📥 LOCALIZAR MÍDIA DA MENSAGEM
// ═══════════════════════════════════

function obterMensagemComMidia(msg) {
  const mensagem = msg.message || {};

  if (
    mensagem.imageMessage ||
    mensagem.videoMessage
  ) {
    return msg;
  }

  const contexto =
    mensagem.extendedTextMessage?.contextInfo ||
    mensagem.imageMessage?.contextInfo ||
    mensagem.videoMessage?.contextInfo;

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

// ═══════════════════════════════════
// 💰 ECONOMIA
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
      throw new Error('economia.json inválido');
    }

  } catch (erro) {
    if (erro.code !== 'ENOENT') {
      console.error('Erro ao carregar economia:', erro);
      throw erro;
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

function esperar(ms) {
  const minutos = Math.ceil(ms / 60000);

  return minutos >= 60
    ? `${Math.floor(minutos / 60)}h ${minutos % 60}min`
    : `${minutos}min`;
}

// ═══════════════════════════════════
// 💎 COMANDOS DE ECONOMIA
// ═══════════════════════════════════

async function economiaComando(
  sock,
  chat,
  sender,
  texto,
  comando,
  msg,
  dono
) {
  const jogador = conta(chat, sender);
  const agora = Date.now();
  const mencao = obterMencao(msg);
  const partes = texto.split(/\s+/);

  // 👑 ADDVC - SOMENTE O DONO
  if (comando === '.addvc') {
    if (!dono) {
      await sock.sendMessage(chat, {
        text: moldura(
          '🚫 ACESSO NEGADO',
          'Este comando é exclusivo do dono do Void Bot.'
        )
      });
      return;
    }

    const quantidade = Number(partes[1]);

    if (
      !Number.isSafeInteger(quantidade) ||
      quantidade <= 0 ||
      !Number.isSafeInteger(jogador.saldo + quantidade)
    ) {
      await sock.sendMessage(chat, {
        text: moldura(
          '⚠️ VOID BANK',
          'Utilize: .addvc 10000'
        )
      });
      return;
    }

    jogador.saldo += quantidade;
    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '👑 VOID ADMIN',
        `✦ Crédito realizado!\n\n` +
        `💰 Adicionado: ${dinheiro(quantidade)} VC\n` +
        `🏦 Seu saldo: ${dinheiro(jogador.saldo)} VC`
      )
    });
    return;
  }

  // SALDO
  if (comando === '.saldo') {
    await sock.sendMessage(chat, {
      text: moldura(
        '💰 VOID BANK',
        `👤 Jogador: @${sender.split('@')[0]}\n` +
        `💎 Saldo: ${dinheiro(jogador.saldo)} VC`
      ),
      mentions: [sender]
    });
    return;
  }

  // DAILY
  if (comando === '.daily') {
    const restante = 86400000 - (agora - jogador.daily);

    if (restante > 0) {
      await sock.sendMessage(chat, {
        text: moldura(
          '⏳ DAILY',
          `Você já recebeu sua recompensa!\nVolte em ${esperar(restante)}.`
        )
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
        `✦ Você recebeu ${dinheiro(premio)} VC!\n` +
        `💰 Saldo: ${dinheiro(jogador.saldo)} VC`
      )
    });
    return;
  }

  // TRABALHAR
  if (comando === '.trabalhar') {
    const restante = 1800000 - (agora - jogador.trabalho);

    if (restante > 0) {
      await sock.sendMessage(chat, {
        text: moldura(
          '💼 TRABALHO',
          `Você precisa descansar!\nVolte em ${esperar(restante)}.`
        )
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
        `✦ Pagamento: ${dinheiro(premio)} VC\n` +
        `💰 Saldo: ${dinheiro(jogador.saldo)} VC`
      )
    });
    return;
  }

  // PIX
  if (comando === '.pix') {
    const quantidade = Number(partes[2]);

    if (
      !mencao ||
      !Number.isSafeInteger(quantidade) ||
      quantidade <= 0
    ) {
      await sock.sendMessage(chat, {
        text: moldura(
          '💸 VOID PIX',
          'Utilize: .pix @pessoa 100'
        )
      });
      return;
    }

    if (normalizar(mencao) === normalizar(sender)) {
      await sock.sendMessage(chat, {
        text: moldura(
          '⚠️ VOID PIX',
          'Você não pode transferir para si mesmo.'
        )
      });
      return;
    }

    const destino = conta(chat, mencao);

    if (
      jogador.saldo < quantidade ||
      !Number.isSafeInteger(destino.saldo + quantidade)
    ) {
      await sock.sendMessage(chat, {
        text: moldura(
          '❌ TRANSAÇÃO RECUSADA',
          'Saldo insuficiente ou valor inválido.'
        )
      });
      return;
    }

    jogador.saldo -= quantidade;
    destino.saldo += quantidade;

    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '💸 TRANSFERÊNCIA CONCLUÍDA',
        `✦ Valor: ${dinheiro(quantidade)} VC\n` +
        `✦ Destinatário: @${mencao.split('@')[0]}`
      ),
      mentions: [mencao]
    });
    return;
  }

  // RANKING
  if (comando === '.rank') {
    const ranking = Object.entries(economia[chat] || {})
      .sort((a, b) => b[1].saldo - a[1].saldo)
      .slice(0, 10);

    const linhas = ranking.map(([id, dados], i) =>
      `${i + 1}º ┃ ${id.split('@')[0]} — ${dinheiro(dados.saldo)} VC`
    );

    await sock.sendMessage(chat, {
      text: moldura(
        '🏆 RANKING VOID',
        linhas.join('\n') || 'Ainda não existem jogadores.'
      )
    });
    return;
  }

  // LOJA
  if (comando === '.loja') {
    await sock.sendMessage(chat, {
      text: moldura(
        '🛒 VOID STORE',
        '✦ Loja em desenvolvimento.\n' +
        '✦ Em breve: itens e benefícios!'
      )
    });
    return;
  }

  // APOSTAR
  if (comando === '.apostar') {
    const quantidade = Number(partes[1]);

    if (
      !Number.isSafeInteger(quantidade) ||
      quantidade <= 0 ||
      jogador.saldo < quantidade
    ) {
      await sock.sendMessage(chat, {
        text: moldura(
          '🎰 VOID CASINO',
          'Utilize .apostar 100 com saldo suficiente.'
        )
      });
      return;
    }

    const ganhou = Math.random() < 0.5;

    if (ganhou) jogador.saldo += quantidade;
    else jogador.saldo -= quantidade;

    await salvarEconomia();

    await sock.sendMessage(chat, {
      text: moldura(
        '🎰 VOID CASINO',
        ganhou
          ? `🎉 Você ganhou ${dinheiro(quantidade)} VC!\n💰 Saldo: ${dinheiro(jogador.saldo)} VC`
          : `💀 Você perdeu ${dinheiro(quantidade)} VC.\n💰 Saldo: ${dinheiro(jogador.saldo)} VC`
      )
    });
    return;
  }

  // ROUBAR
  if (comando === '.roubar') {
    if (!mencao || normalizar(mencao) === normalizar(sender)) {
      await sock.sendMessage(chat, {
        text: moldura(
          '🦹 ROUBO',
          'Utilize: .roubar @pessoa'
        )
      });
      return;
    }

    const restante = 3600000 - (agora - jogador.roubo);

    if (restante > 0) {
      await sock.sendMessage(chat, {
        text: moldura(
          '⏳ ROUBO',
          `Tente novamente em ${esperar(restante)}.`
        )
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
        text: moldura(
          '🤑 ROUBO BEM-SUCEDIDO',
          `Você conseguiu ${dinheiro(valor)} VC!`
        )
      });

    } else {
      const multa = Math.min(
        jogador.saldo,
        Math.floor(Math.random() * 101) + 1
      );

      jogador.saldo -= multa;

      await sock.sendMessage(chat, {
        text: moldura(
          '🚔 VOCÊ FOI PEGO',
          `Multa: ${dinheiro(multa)} VC.`
        )
      });
    }

    await salvarEconomia();
  }
}

// ═══════════════════════════════════
// 🖼️ CRIAR FIGURINHA NORMAL
// ═══════════════════════════════════

async function criarSticker(sock, chat, msg) {
  let arquivo = null;

  try {
    const mensagemMidia = obterMensagemComMidia(msg);

    if (!mensagemMidia) {
      await sock.sendMessage(chat, {
        text: moldura(
          '🖼️ VOID STICKER',
          'Envie uma foto com .sticker na legenda ou responda a uma foto com .sticker.'
        )
      });
      return;
    }

    const tipo = mensagemMidia.message || {};
    const imagem = tipo.imageMessage;

    if (!imagem) {
      await sock.sendMessage(chat, {
        text: moldura(
          '⚠️ VOID STICKER',
          'Por enquanto, o comando aceita fotos. Vídeos devem usar outro processo.'
        )
      });
      return;
    }

    await sock.sendMessage(chat, {
      text: moldura(
        '🖼️ VOID STICKER',
        '✦ Recebi sua imagem!\n' +
        '✦ Preparando a figurinha...\n' +
        '✦ Aguarde um instante!'
      )
    });

    const buffer = await downloadMediaMessage(
      mensagemMidia,
      'buffer',
      {},
      {
        logger,
        reuploadRequest: sock.updateMediaMessage
      }
    );

    const sticker = new Sticker(buffer, {
      pack: 'Void Bot',
      author: 'Void Bot',
      type: StickerTypes.FULL,
      quality: 75
    });

    const stickerBuffer = await sticker.toBuffer();

    await sock.sendMessage(chat, {
      sticker: stickerBuffer
    });

    await sock.sendMessage(chat, {
      text: moldura(
        '🖤 FIGURINHA PRONTA',
        '✦ Sua figurinha foi criada com sucesso!\n' +
        '✦ Obrigado por usar o Void Bot.'
      )
    });

  } catch (erro) {
    console.error('Erro ao criar sticker:', erro);

    await sock.sendMessage(chat, {
      text: moldura(
        '❌ ERRO NO STICKER',
        'Não consegui criar a figurinha. Tente outra foto.'
      )
    });

  } finally {
    if (arquivo) await unlink(arquivo).catch(() => {});
  }
}

// ═══════════════════════════════════
// 🚀 CONECTAR BOT
// ═══════════════════════════════════

async function iniciarBot() {
  await carregarEconomia();

  const { state, saveCreds } =
    await useMultiFileAuthState('./sessao');

  const sock = makeWASocket({
    auth: state,
    logger,
    browser: ['Void Bot', 'Chrome', '2.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({
    connection,
    lastDisconnect,
    qr
  }) => {
    if (qr) {
      console.log('📲 Escaneie o QR Code:');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      donoIds = new Set([
        ...idsDoJid(sock.user?.id),
        ...idsDoJid(sock.user?.lid)
      ]);

      console.log('🖤 VOID BOT CONECTADO!');

      iniciarHorarioVoid(sock);
    }

    if (connection === 'close') {
      pararHorarioVoid();

      const codigo =
        lastDisconnect?.error?.output?.statusCode;

      if (codigo !== DisconnectReason.loggedOut) {
        console.log('Reconectando Void Bot...');
        iniciarBot().catch(console.error);
      } else {
        console.log('Sessão encerrada. Conecte novamente.');
      }
    }
  });

  // ═══════════════════════════════════
  // 📩 RECEBER MENSAGENS
  // ═══════════════════════════════════

  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (const msg of messages) {
      try {
        if (!msg.message) continue;

        const chat = msg.key.remoteJid;

        if (!chat || chat === 'status@broadcast') continue;

        const texto = obterTexto(msg);
        if (!texto) continue;

        const chave = `${chat}:${msg.key.id}`;

        if (processadas.has(chave)) continue;

        processadas.add(chave);

        if (processadas.size > 2000) {
          processadas.clear();
        }

        const sender = msg.key.fromMe
          ? sock.user?.id
          : (msg.key.participant || chat);

        const grupo = chat.endsWith('@g.us');
        const dono = ehDono(sender, msg.key.fromMe);

        const partes = texto.split(/\s+/);
        const comando = partes[0].toLowerCase();

        // 🏓 PING
        if (comando === '.ping') {
          await sock.sendMessage(chat, {
            text: moldura(
              '🏓 VOID PONG',
              '🟢 Sistema operacional!\n✦ Void Bot está online.'
            )
          });
          continue;
        }

        // 📖 MENU
        if (comando === '.menu') {
          await sock.sendMessage(chat, {
            text: `╭━━━━━━〔 🖤 𝐕𝐎𝐈𝐃 𝐁𝐎𝐓 〕━━━━━━╮
┃
┃  ⚡ 𝐒𝐈𝐒𝐓𝐄𝐌𝐀
┃  ├─ .ping
┃  └─ .menu
┃
┃  🎵 𝐅𝐈𝐆𝐀𝐔𝐃𝐈𝐎
┃  └─ .figaudio
┃
┃  🖼️ 𝐅𝐈𝐆𝐔𝐑𝐈𝐍𝐇𝐀𝐒
┃  ├─ .sticker
┃  └─ .s
┃
┃  🛡️ 𝐌𝐎𝐃𝐄𝐑𝐀ÇÃ𝐎
┃  ├─ .ban @pessoa
┃  ├─ .mute @pessoa
┃  ├─ .desmute @pessoa
┃  └─ .antilink on/off
┃
┃  🔒 𝐆𝐑𝐔𝐏𝐎
┃  ├─ .gp a
┃  ├─ .gp f
┃  ├─ .regras
┃  └─ .admins
┃
┃  ⏰ 𝐇𝐎𝐑Á𝐑𝐈𝐎 𝐀𝐔𝐓𝐎𝐌Á𝐓𝐈𝐂𝐎
┃  └─ 23:00 fecha / 08:00 abre
┃
┃  💰 𝐕𝐎𝐈𝐃 𝐂𝐎𝐈𝐍𝐒
┃  ├─ .saldo
┃  ├─ .daily
┃  ├─ .trabalhar
┃  ├─ .pix @pessoa valor
┃  ├─ .rank
┃  ├─ .loja
┃  ├─ .apostar valor
┃  └─ .roubar @pessoa
┃
┃  👑 𝐃𝐎𝐍𝐎
┃  └─ .addvc quantidade
┃
╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯
       ✦ 𝐏𝐎𝐖𝐄𝐑𝐄𝐃 𝐁𝐘 𝐕𝐎𝐈𝐃 ✦`
          });
          continue;
        }

        // 📜 REGRAS
        if (comando === '.regras') {
          await sock.sendMessage(chat, {
            text: moldura(
              '📜 REGRAS OFICIAIS',
              '01 ┃ Respeite os membros.\n' +
              '02 ┃ Proibido spam.\n' +
              '03 ┃ Sem links não autorizados.\n' +
              '04 ┃ Respeite a administração.\n' +
              '05 ┃ Divirta-se!'
            )
          });
          continue;
        }

        // 👑 INFORMAÇÕES DO GRUPO
        let participantes = [];

        if (grupo) {
          const metadata = await sock.groupMetadata(chat);
          participantes = metadata.participants || [];
        }

        const admins = participantes
          .filter(p => p.admin)
          .flatMap(p => [p.id, p.lid].filter(Boolean))
          .map(normalizar);

        const senderAdmin = dono ||
          idsDoJid(sender).some(id => admins.includes(id));

        // 👑 ADMINS
        if (comando === '.admins') {
          const lista = participantes.filter(p => p.admin);

          await sock.sendMessage(chat, {
            text: moldura(
              '👑 ADMINISTRAÇÃO',
              lista.map((p, i) =>
                `${i + 1}. @${(p.id || p.lid).split('@')[0]}`
              ).join('\n') || 'Nenhum administrador encontrado.'
            ),
            mentions: lista.map(p => p.id || p.lid)
          });
          continue;
        }

        // 💰 ECONOMIA
        if ([
          '.addvc',
          '.saldo',
          '.daily',
          '.trabalhar',
          '.pix',
          '.rank',
          '.loja',
          '.apostar',
          '.roubar'
        ].includes(comando)) {
          await economiaComando(
            sock,
            chat,
            sender,
            texto,
            comando,
            msg,
            dono
          );
          continue;
        }

        // 🖼️ FIGURINHA NORMAL
        if (comando === '.sticker' || comando === '.s') {
          await criarSticker(sock, chat, msg);
          continue;
        }

        // 🎵 FIGAUDIO
        if (comando === '.figaudio') {
          const video = msg.message.videoMessage;

          if (!video) {
            await sock.sendMessage(chat, {
              text: moldura(
                '🎬 VOID FIGAUDIO',
                'Envie um vídeo com áudio e escreva .figaudio na legenda.'
              )
            });
            continue;
          }

          let arquivo = null;

          try {
            await sock.sendMessage(chat, {
              text: moldura(
                '🎬 FIGAUDIO',
                '✦ Recebi seu vídeo!\n' +
                '✦ Analisando o áudio...\n' +
                '✦ Preparando sua figurinha...\n\n' +
                '⏳ Aguarde um instante!'
              )
            });

            const buffer = await downloadMediaMessage(
              msg,
              'buffer',
              {},
              {
                logger,
                reuploadRequest: sock.updateMediaMessage
              }
            );

            arquivo = join(
              tmpdir(),
              `void-${randomUUID()}.mp4`
            );

            await writeFile(arquivo, buffer);

            await sendSoundSticker(sock, chat, {
              filePath: arquivo,
              useVideoAudio: true,
              packName: 'Void Bot',
              author: 'Void Bot'
            });

            await sock.sendMessage(chat, {
              text: moldura(
                '🖤 FIGURINHA CONCLUÍDA',
                '✦ Sua figurinha com áudio está pronta!\n' +
                '✦ Obrigado por usar o Void Bot.'
              )
            });

          } catch (erro) {
            console.error('Erro no Figaudio:', erro);

            await sock.sendMessage(chat, {
              text: moldura(
                '❌ ERRO NO FIGAUDIO',
                'Não consegui processar seu vídeo.\nTente novamente.'
              )
            });

          } finally {
            if (arquivo) {
              await unlink(arquivo).catch(() => {});
            }
          }

          continue;
        }

        // 🛡️ MODERAÇÃO
        if ([
          '.ban',
          '.mute',
          '.desmute',
          '.antilink',
          '.gp'
        ].includes(comando) && !senderAdmin) {
          await sock.sendMessage(chat, {
            text: moldura(
              '🚫 ACESSO NEGADO',
              'Somente administradores podem usar esse comando.'
            )
          });
          continue;
        }

        // 🔨 BAN
        if (comando === '.ban') {
          const alvo = obterMencao(msg);

          if (!grupo || !alvo) {
            await sock.sendMessage(chat, {
              text: moldura(
                '🔨 BAN',
                'Utilize: .ban @pessoa'
              )
            });
            continue;
          }

          await sock.groupParticipantsUpdate(
            chat,
            [alvo],
            'remove'
          );

          await sock.sendMessage(chat, {
            text: moldura(
              '🔨 BANIMENTO',
              'O participante foi removido do grupo.'
            )
          });
          continue;
        }

        // 🔇 MUTE
        if (comando === '.mute') {
          const alvo = obterMencao(msg);

          if (!grupo || !alvo) {
            await sock.sendMessage(chat, {
              text: moldura(
                '🔇 MUTE',
                'Utilize: .mute @pessoa'
              )
            });
            continue;
          }

          if (!muted.has(chat)) {
            muted.set(chat, new Set());
          }

          muted.get(chat).add(normalizar(alvo));

          await sock.sendMessage(chat, {
            text: moldura(
              '🔇 SILENCIAMENTO',
              'Participante silenciado pelo Void Bot.'
            )
          });
          continue;
        }

        // 🔊 DESMUTE
        if (comando === '.desmute') {
          const alvo = obterMencao(msg);

          if (!grupo || !alvo) {
            await sock.sendMessage(chat, {
              text: moldura(
                '🔊 DESMUTE',
                'Utilize: .desmute @pessoa'
              )
            });
            continue;
          }

          muted.get(chat)?.delete(normalizar(alvo));

          await sock.sendMessage(chat, {
            text: moldura(
              '🔊 LIBERADO',
              'O participante pode voltar a conversar.'
            )
          });
          continue;
        }

        // 🛡️ ANTILINK
        if (comando === '.antilink') {
          const opcao = partes[1]?.toLowerCase();

          if (!grupo || !['on', 'off'].includes(opcao)) {
            await sock.sendMessage(chat, {
              text: moldura(
                '🛡️ ANTILINK',
                'Utilize: .antilink on ou .antilink off'
              )
            });
            continue;
          }

          if (opcao === 'on') {
            antiLink.add(chat);
          } else {
            antiLink.delete(chat);
          }

          await sock.sendMessage(chat, {
            text: moldura(
              '🛡️ SEGURANÇA',
              `Antilink ${opcao === 'on' ? 'ATIVADO' : 'DESATIVADO'}!`
            )
          });
          continue;
        }

        // 🔒 ABRIR E FECHAR GRUPO
        if (comando === '.gp') {
          const opcao = partes[1]?.toLowerCase();

          if (!grupo || !['a', 'f'].includes(opcao)) {
            await sock.sendMessage(chat, {
              text: moldura(
                '🔒 CONTROLE DO GRUPO',
                'Utilize: .gp a ou .gp f'
              )
            });
            continue;
          }

          await sock.groupSettingUpdate(
            chat,
            opcao === 'a'
              ? 'not_announcement'
              : 'announcement'
          );

          await sock.sendMessage(chat, {
            text: moldura(
              '🔒 CONTROLE DO GRUPO',
              opcao === 'a'
                ? '🔓 Grupo aberto para todos!'
                : '🔒 Grupo fechado para participantes!'
            )
          });
          continue;
        }

        // 🔇 FILTROS DE MENSAGENS
        if (!grupo) continue;

        if (
          muted.get(chat)?.has(normalizar(sender)) &&
          !senderAdmin
        ) {
          await sock.sendMessage(chat, {
            delete: msg.key
          });
          continue;
        }

        const temLink =
          /(https?:\/\/|www\.|chat\.whatsapp\.com\/)/i.test(texto);

        if (
          antiLink.has(chat) &&
          temLink &&
          !senderAdmin
        ) {
          await sock.sendMessage(chat, {
            delete: msg.key
          });

          await sock.sendMessage(chat, {
            text: moldura(
              '🚫 LINK BLOQUEADO',
              'Links não são permitidos neste grupo.'
            )
          });
        }

      } catch (erro) {
        console.error('Erro ao processar mensagem:', erro);
      }
    }
  });
}

iniciarBot().catch(console.error);
