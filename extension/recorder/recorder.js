// Página que grava a reunião, num separador ao lado dela. Nada sai do computador.
// Cada página faz uma só gravação: para gravar outra vez volta-se ao cartão ou ao
// ícone da extensão, onde se confirma o consentimento dos participantes.

const WIDTH = 1920;
const HEIGHT = 1080;
const CHUNK_MS = 2000; // o que se pode perder se o browser falhar
const SLOW_START_MS = 20_000;
const ATTACH_MS = 300;
const SECONDS_TO_STOP = 15; // depois de a reunião terminar
const TYPES = [
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/webm;codecs=vp9,opus", // Chrome anterior ao 126 ou sem codificador H.264
  "video/webm",
];

// A primeira utilização do codificador de vídeo demora uns segundos, em que as imagens
// se perdem. Esta consulta prepara-o já, enquanto se escolhe o que gravar.
VideoEncoder.isConfigSupported({
  codec: "avc1.640028",
  width: WIDTH,
  height: HEIGHT,
  hardwareAcceleration: "prefer-hardware",
}).catch(() => {});

const $ = (id) => document.getElementById(id);
const micBox = $("mic");

let session = null;
let view = "closed"; // closed | idle | silent | starting | recording | saving | saved
let shared = null; // o ecrã ou separador escolhido
let mic = null;
let audio = null;
let mix = null; // onde se junta o som da reunião e o do microfone
let recorder = null;
let current = null; // { id, title, type, length }
let writes = Promise.resolve();
let diskFailed = false;
let clock = null;
let countdown = null;

function show(next) {
  view = next;
  for (const el of document.querySelectorAll("[data-view]"))
    el.hidden = !el.dataset.view.split(" ").includes(next);
}

const say = (problem) => {
  $("problem").textContent = problem;
};

const report = (state) =>
  chrome.runtime.sendMessage({ type: "recorder-state", state }).catch(() => {});

const stopTracks = (stream) =>
  stream?.getTracks().forEach((track) => track.stop());

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const twoDigits = (number) => String(number).padStart(2, "0");

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return `${hours ? `${hours}:${twoDigits(minutes)}` : minutes}:${twoDigits(seconds % 60)}`;
}

function fileName({ id, title, type }) {
  const date = new Date(id);
  const day = `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
  const time = `${twoDigits(date.getHours())}h${twoDigits(date.getMinutes())}`;
  const safeTitle = title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 80);
  return `${safeTitle} ${day} ${time}.${type.includes("mp4") ? "mp4" : "webm"}`;
}

// O Chrome deixa a zero a duração no cabeçalho do MP4, e sem ela há leitores, como o
// do Windows, que não a mostram. Preenche-se no fim, no campo próprio ("mvhd").
async function readRecording(info) {
  const blob = await recordings.read(info);
  const header = await blob.slice(0, 1024).arrayBuffer();
  const start = new TextDecoder("latin1").decode(header).indexOf("mvhd") + 4;
  if (!info.type.includes("mp4") || start < 4) return blob;
  const view = new DataView(header);
  const isLong = view.getUint8(start) === 1; // datas e duração em 64 bits
  const scaleAt = start + (isLong ? 20 : 12);
  const units = Math.round((info.length / 1000) * view.getUint32(scaleAt));
  if (isLong) view.setBigUint64(scaleAt + 4, BigInt(units));
  else view.setUint32(scaleAt + 4, units);
  return new Blob([header, blob.slice(1024)], { type: info.type });
}

function download(url, name) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}

// Passa a imagem partilhada pelo worker, que a torna própria para gravar.
async function prepareFrames(track) {
  const { readable } = new MediaStreamTrackProcessor({ track });
  const output = new MediaStreamTrackGenerator({ kind: "video" });
  const { writable } = output;
  const worker = new Worker("frames.js");
  const ready = new Promise((resolve) => {
    worker.onmessage = resolve;
  });
  worker.postMessage(
    { source: { readable, writable, width: WIDTH, height: HEIGHT } },
    [readable, writable],
  );
  await ready;
  return { frames: output, worker };
}

// Espera que o motor de som esteja mesmo a correr.
async function soundRunning() {
  await audio.resume();
  while (audio.currentTime === 0) await sleep(10);
}

async function choose() {
  say("");
  stopTracks(shared);
  // O browser passaria logo para o separador escolhido, mas ainda pode ser preciso
  // responder aqui ao pedido de acesso ao microfone.
  const controller = new CaptureController();
  controller.setFocusBehavior("no-focus-change");
  try {
    shared = await navigator.mediaDevices.getDisplayMedia({
      controller,
      video: {
        displaySurface: session.meetingTabId === null ? "monitor" : "browser",
        width: { max: WIDTH },
        height: { max: HEIGHT },
        frameRate: { max: 30 },
      },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      systemAudio: "include",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "exclude",
    });
  } catch {
    show("idle");
    say(
      "Não foi escolhido nada, ou o sistema não deixa o browser gravar o ecrã. Tenta outra vez.",
    );
    return;
  }
  if (shared.getAudioTracks().length) await start();
  else show("silent");
}

async function start() {
  show("starting");
  try {
    await record();
  } catch (error) {
    stopTracks(shared);
    show("idle");
    say(`Não foi possível começar a gravar: ${error.message}.`);
    return;
  }
}

// Só se diz que está a gravar quando os primeiros dados chegam ao disco.
async function started() {
  say("");
  show("recording");
  report("recording");
  const tick = () => {
    const elapsed = duration(Date.now() - current.id);
    $("elapsed").textContent = elapsed;
    document.title = `● ${elapsed} A gravar`;
  };
  tick();
  clock = setInterval(tick, 1000);

  // Só agora se pede o microfone, para não perder o início enquanto se responde.
  const wanted = micBox.checked;
  await syncMic();
  if (micBox.checked === wanted) await returnToMeeting();
}

async function record() {
  setTimeout(() => {
    if (view === "starting")
      say(
        "O gravador está a demorar mais do que é normal. Se não começar, recarrega esta página e tenta outra vez.",
      );
  }, SLOW_START_MS);

  audio = new AudioContext();
  const sound = audio.createMediaStreamDestination();
  mix = audio.createGain();
  // Sem nada ligado, a mistura não produz som e o MP4 fica à espera dele.
  const silence = audio.createConstantSource();
  silence.offset.value = 0;
  silence.connect(mix);
  silence.start();
  if (shared.getAudioTracks().length)
    audio.createMediaStreamSource(shared).connect(mix);

  const [picture] = shared.getVideoTracks();
  picture.addEventListener("ended", finish); // "Parar partilha", ou separador fechado

  current = {
    id: Date.now(),
    title: session.title || "Reunião",
    type: TYPES.find((type) => MediaRecorder.isTypeSupported(type)),
  };

  const [{ frames, worker }] = await Promise.all([
    prepareFrames(picture),
    soundRunning(),
  ]);
  const [soundTrack] = sound.stream.getAudioTracks();
  const stream = new MediaStream([frames, soundTrack]);
  // Solta ou retém o som e a imagem ao mesmo tempo.
  const flow = (live) => {
    if (live) mix.connect(sound);
    else mix.disconnect();
    worker.postMessage({ live });
  };
  const options = {
    mimeType: current.type,
    videoBitsPerSecond: 2_500_000,
    audioBitsPerSecond: 128_000,
    videoKeyFrameIntervalDuration: CHUNK_MS, // o MP4 só entrega dados nestes pontos
  };
  flow(true);
  await rehearse(stream, options);
  flow(false);
  if (!shared.active) throw new Error("a partilha foi interrompida");

  current.id = Date.now();
  await recordings.hold(current.id);
  recorder = new MediaRecorder(stream, options);
  recorder.addEventListener("dataavailable", ({ data }) => {
    const length = Date.now() - current.id;
    writes = writes
      .then(async () => {
        // Depois de uma falha não se escreve mais: o ficheiro ficaria com um buraco.
        if (!data.size || diskFailed) return;
        current.length = length;
        await recordings.append(current, data);
        if (view === "starting") started();
      })
      .catch(() => {
        diskFailed = true;
        finish();
      });
  });
  recorder.addEventListener("stop", save);
  // O Chrome conta o tempo da imagem e o do som a partir do primeiro que recebe de cada
  // um. Para ficarem acertados, dá-se tempo ao gravador de se ligar aos dois antes de
  // os soltar juntos.
  recorder.start(CHUNK_MS / 4);
  await sleep(ATTACH_MS);
  flow(true);
}

// Põe os codificadores a trabalhar com uma gravação que se deita fora, porque a frio
// demoram a arrancar e perdem o que recebem entretanto.
function rehearse(stream, options) {
  const rehearsal = new MediaRecorder(stream, options);
  return new Promise((resolve) => {
    rehearsal.addEventListener("dataavailable", ({ data }) => {
      if (data.size && rehearsal.state === "recording") rehearsal.stop();
    });
    rehearsal.addEventListener("stop", resolve);
    rehearsal.start(100);
  });
}

// Liga ou desliga o microfone conforme a caixa, uma mudança de cada vez.
let micWork = Promise.resolve();
function syncMic() {
  micWork = micWork.then(async () => {
    if (view !== "recording" || micBox.checked === Boolean(mic)) return;
    if (!micBox.checked) {
      stopTracks(mic);
      mic = null;
      return;
    }
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      loseMic("O browser não tem acesso ao microfone");
      return;
    }
    if (view !== "recording") return stopTracks(mic);
    say("");
    audio.createMediaStreamSource(mic).connect(mix);
    mic
      .getAudioTracks()[0]
      .addEventListener("ended", () => loseMic("O microfone foi desligado"));
  });
  return micWork;
}

function loseMic(reason) {
  mic = null;
  micBox.checked = false;
  say(`${reason}: a gravação continua, mas sem a tua voz.`);
}

async function returnToMeeting() {
  if (view !== "recording" || session.meetingTabId === null) return;
  try {
    const { windowId } = await chrome.tabs.update(session.meetingTabId, {
      active: true,
    });
    await chrome.windows.update(windowId, { focused: true });
  } catch {
    // O separador da reunião já não existe.
  }
}

function finish() {
  if (recorder?.state === "recording") recorder.stop();
}

async function save() {
  show("saving");
  clearInterval(clock);
  cancelCountdown();
  document.title = "Gravador do Grava Já";
  [shared, mic].forEach(stopTracks);
  audio.close();

  try {
    await writes;
    const blob = await readRecording(current);
    if (!blob.size) throw new Error("não chegou a ser gravado nada");
    const url = URL.createObjectURL(blob);
    const name = fileName(current);
    download(url, name);
    await recordings.remove(current.id);

    const megabytes = Math.max(1, Math.round(blob.size / 1e6));
    $("file").textContent = `${name} (${duration(current.length)}, ${megabytes} MB)`;
    $("playback").src = url;
    $("save-again").addEventListener("click", () => download(url, name));
    show("saved");
    report("saved");
    if (diskFailed)
      say(
        "A gravação parou antes do fim porque o disco não aceitou mais dados. Verifica o espaço livre.",
      );
  } catch (error) {
    show("closed");
    report("idle");
    say(
      `Não foi possível guardar a gravação: ${error.message}. Recarrega esta página para tentares recuperá-la.`,
    );
  }
}

function startCountdown() {
  cancelCountdown();
  let left = SECONDS_TO_STOP;
  $("left").textContent = left;
  $("ended").hidden = false;
  countdown = setInterval(() => {
    left -= 1;
    $("left").textContent = left;
    if (left === 0) finish();
  }, 1000);
}

function cancelCountdown() {
  clearInterval(countdown);
  $("ended").hidden = true;
}

async function showInterrupted() {
  const list = $("interrupted").querySelector("ul");
  for (const info of await recordings.interrupted()) {
    const item = document.createElement("li");
    const text = document.createElement("p");
    text.textContent = `${info.title}, ${new Date(info.id).toLocaleString("pt-PT", { dateStyle: "long", timeStyle: "short" })}`;
    const button = (label, onClick) => {
      const el = document.createElement("button");
      el.type = "button";
      el.textContent = label;
      el.addEventListener("click", onClick);
      return el;
    };
    item.append(
      text,
      button("Guardar", async () =>
        download(
          URL.createObjectURL(await readRecording(info)),
          fileName(info),
        ),
      ),
      button("Apagar", async () => {
        if (!confirm("Apagar esta gravação? Não é possível recuperá-la."))
          return;
        await recordings.remove(info.id);
        item.remove();
        $("interrupted").hidden = !list.children.length;
      }),
    );
    list.append(item);
  }
  $("interrupted").hidden = !list.children.length;
}

$("start").addEventListener("click", choose);
$("retry").addEventListener("click", choose);
$("accept-silent").addEventListener("click", start);
$("stop").addEventListener("click", finish);
$("continue").addEventListener("click", cancelCountdown);
micBox.addEventListener("change", syncMic);

chrome.runtime.onMessage.addListener((message) => {
  if (view !== "recording") return;
  if (message.type === "meeting-ended") startCountdown();
  if (message.type === "meeting-resumed") cancelCountdown();
});

addEventListener("beforeunload", (event) => {
  if (["starting", "recording", "saving"].includes(view))
    event.preventDefault();
});
addEventListener("pagehide", () => {
  if (view !== "saved") report("idle");
});

async function init() {
  session = await chrome.runtime
    .sendMessage({ type: "recorder-hello" })
    .catch(() => null);
  // Sem sessão, ou com ela já usada, ninguém confirmou o consentimento.
  if (session && session.state !== "saved") {
    $("pick").textContent =
      session.meetingTabId === null
        ? "Se a reunião estiver numa aplicação, escolhe o ecrã inteiro. Se estiver no browser, escolhe o separador dela."
        : `Na lista de separadores, escolhe "${session.title}".`;
    show("idle");
    report("idle");
  } else show("closed");
  await showInterrupted();
}

init();
