// Worker que prepara as imagens para gravar. Resolve dois problemas:
// - Um MP4 fica corrompido se a imagem mudar de tamanho a meio, o que acontece ao
//   redimensionar a janela da reunião. Por isso desenha-se num quadro fixo.
// - Se nada mexer no ecrã não chegam imagens, e sem elas o gravador não entrega
//   dados para guardar no disco. Por isso repete-se a última a cada segundo.
// É um worker porque o browser abranda muito os temporizadores das páginas escondidas.

// Mensagens que recebe:
// - { source }: de onde vêm e para onde vão as imagens. Responde "ready" à primeira.
// - { live }: se as envia ou só fica com a última.
// Envia "tick" duas vezes por segundo, para a página ter um relógio que não abranda.

const REPEAT_MS = 1000;
let setLive = null;

onmessage = ({ data }) => {
  if ("source" in data) prepare(data.source);
  if ("live" in data) setLive(data.live);
};

async function prepare({ readable, writable, width, height }) {
  const canvas = new OffscreenCanvas(width, height);
  const pen = canvas.getContext("2d", { alpha: false });
  const reader = readable.getReader();
  const writer = writable.getWriter();
  let live = false;
  let timestamp = 0; // da última imagem, em microssegundos
  let updatedAt = null;

  async function send(next) {
    timestamp = Math.max(next, timestamp + 1);
    updatedAt = performance.now();
    if (live) await writer.write(new VideoFrame(canvas, { timestamp }));
  }
  const idle = () => performance.now() - updatedAt;
  const sendAgain = () => send(timestamp + idle() * 1000).catch(() => {});

  setLive = (next) => {
    live = next;
    if (live) sendAgain();
  };

  function draw(frame) {
    const scale = Math.min(
      width / frame.displayWidth,
      height / frame.displayHeight,
    );
    const w = frame.displayWidth * scale;
    const h = frame.displayHeight * scale;
    pen.fillRect(0, 0, width, height);
    pen.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
  }

  const repeat = setInterval(() => {
    postMessage("tick");
    if (live && idle() >= REPEAT_MS) sendAgain();
  }, REPEAT_MS / 2);

  try {
    for (;;) {
      const { done, value: frame } = await reader.read();
      if (done) break;
      draw(frame);
      const next = frame.timestamp;
      frame.close();
      if (updatedAt === null) postMessage("ready");
      await send(next);
    }
  } catch {
    // A gravação terminou.
  }
  clearInterval(repeat);
  postMessage("ready"); // a partilha pode ter acabado antes da primeira imagem
  close();
}
