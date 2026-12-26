

import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason
} from '@whiskeysockets/baileys'

import pino from 'pino'
import qrcode from 'qrcode-terminal'

async function iniciarFigaudio() {
    const { state, saveCreds } =
        await useMultiFileAuthState('./sessao')

    const sock = makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['Figaudio V2', 'Chrome', '1.0.0']
    })

    sock.ev.on('creds.update', saveCreds)

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return

        for (const msg of messages) {
            if (!msg.message || msg.key.fromMe) continue

            const texto =
                msg.message.conversation ||
                msg.message.extendedTextMessage?.text ||
                ''

            if (texto.trim().toLowerCase() === '.ping') {
                await sock.sendMessage(msg.key.remoteJid, {
                    text: '🏓 Pong! Figaudio V2 está online!'
                }, { quoted: msg })
            }
        }
    })

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update

        if (update.qr) {
            qrcode.generate(update.qr, { small: true })
        }

        if (connection === 'open') {
           console.log('🖤 Void Bot conectado!')
        }

        if (connection === 'close') {
            const status = lastDisconnect?.error?.output?.statusCode

            if (status !== DisconnectReason.loggedOut) {
                console.log('Reconectando...')
                iniciarFigaudio()
            } else {
                console.log('Sessão encerrada. Faça login novamente.')
            }
        }
    })
}

iniciarFigaudio()
