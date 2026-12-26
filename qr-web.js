import { createServer } from 'http';
import { randomBytes } from 'crypto';
import QRCode from 'qrcode';

// Chave aleatória: só quem vê os logs consegue abrir o QR.
const chave = randomBytes(12).toString('hex');
let qrAtual = null;

export function atualizarQr(qr) {
  qrAtual = qr;
}

export function linkDoQr() {
  const dominio = process.env.RAILWAY_PUBLIC_DOMAIN;
  const base = dominio
    ? `https://${dominio}`
    : `http://localhost:${process.env.PORT || 8080}`;
  return `${base}/?k=${chave}`;
}

export function iniciarPaginaQr() {
  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (url.searchParams.get('k') !== chave) {
      res.writeHead(404).end();
      return;
    }

    try {
      const conteudo = qrAtual
        ? `<img src="${await QRCode.toDataURL(qrAtual, { width: 260, margin: 2 })}" alt="QR Code">
           <p>WhatsApp &gt; Aparelhos conectados &gt; Conectar aparelho</p>`
        : '<p>Nenhum QR Code agora. O bot já está conectado ou está iniciando.</p>';

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(`<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5">
<title>Void Bot</title>
<body style="font-family:sans-serif;text-align:center;background:#fff;color:#000">
<h3>Void Bot</h3>${conteudo}`);
    } catch (erro) {
      console.error('Erro ao gerar a página do QR:', erro);
      res.writeHead(500).end();
    }
  });

  servidor.on('error', erro => console.error('Página do QR indisponível:', erro));
  servidor.listen(process.env.PORT || 8080, '0.0.0.0');
}
