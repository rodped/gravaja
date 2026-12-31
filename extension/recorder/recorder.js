// Página que grava a reunião, num separador ao lado dela. Nada sai do computador.
// Cada página faz uma só gravação: para gravar outra vez volta-se ao cartão ou ao
// ícone da extensão, onde se confirma o consentimento dos participantes.

const WIDTH = 1920;
const HEIGHT = 1080;
const CHUNK_MS = 2000; // o que se pode perder se o browser falhar
const SLOW_START_MS = 20_000;
const ATTACH_MS = 300;
const SECONDS_TO_STOP = 15; // depois de a reunião terminar
const QUIET_MS = 5000; // sem som da reunião durante este tempo, acredita-se que terminou
const LOUD = 0.01; // amplitude a partir da qual se considera que há som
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
let view = "closed"; // closed | idle | silent | starting | recording | saving | saved | unsaved
let expired = false; // o consentimento era para outra reunião
let shared = null; // o ecrã ou separador escolhido
let mic = null;
let audio = null;
let mix = null; // onde se junta o som da reunião e o do microfone
let meter = null; // mede o som da reunião
let lastSound = -Infinity;
let recorder = null;
let current = null; // { id, title, type, length }
let writes = Promise.resolve();
let diskFailed = false;
let clock = null;
let ending = null; // { gone, stopAt }, depois de a reunião parecer ter terminado

function show(next) {
  view = next;
  for (const el of document.querySelectorAll("[data-view]"))
    el.hidden = !el.dataset.view.split(" ").includes(next);
}

const say = (problem) => {
  $("problem").textContent = problem;
};

// alert: { title, text }, para avisar na página da reunião, que é a que se está a ver.
const report = (state, alert) =>
  chrome.runtime
    .sendMessage({ type: "recorder-state", state, alert })
    .catch(() => {});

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
  // O Chrome recusa nomes com carateres invisíveis ou começados por ponto ou til.
  const safeTitle =
    [...title]
      .slice(0, 80)
      .join("")
      .replace(/[\\/:*?"<>|]/g, "-")
      .replace(/\p{C}/gu, "")
      .replace(/^[\s.~]+/, "") || "Reunião";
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

const DOWNLOAD_ERRORS = {
  USER_CANCELED: "a transferência foi cancelada",
  FILE_NO_SPACE: "não há espaço no disco",
  FILE_ACCESS_DENIED: "o browser não pode escrever na pasta de transferências",
};

// Só termina quando o ficheiro está mesmo na pasta de transferências.
async function download(url, name) {
  const id = await chrome.downloads.download({ url, filename: name });
  for (;;) {
    const [item] = await chrome.downloads.search({ id });
    if (item?.state === "complete") return;
    if (item?.state !== "in_progress")
      throw new Error(
        DOWNLOAD_ERRORS[item?.error] ??
          `o browser não terminou a transferência (${item?.error ?? "sem motivo"})`,
      );
    await sleep(500);
  }
}

// Passa a imagem partilhada pelo worker, que a torna própria para gravar.
async function prepareFrames(track) {
  const { readable } = new MediaStreamTrackProcessor({ track });
  const output = new MediaStreamTrackGenerator({ kind: "video" });
  const { writable } = output;
  const worker = new Worker("frames.js");
  const ready = new Promise((resolve) => {
    worker.onmessage = ({ data }) =>
      data === "ready" ? resolve() : watchMeeting();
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
  if (expired) return stopTracks(shared);
  show("starting");
  try {
    await record();
  } catch (error) {
    stopTracks(shared);
    show(expired ? "closed" : "idle");
    say(`Não foi possível começar a gravar: ${error.message}.`);
  }
}

// Só se diz que está a gravar quando os primeiros dados chegam ao disco.
async function started() {
  say("");
  show("recording");
  if (expired) return finish();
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
  if (shared.getAudioTracks().length) {
    meter = new AnalyserNode(audio, { fftSize: 32768 }); // cerca de 0,7 s de som
    const meetingSound = audio.createMediaStreamSource(shared);
    meetingSound.connect(mix);
    meetingSound.connect(meter);
  }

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
    mic.getAudioTracks()[0].addEventListener("ended", () => {
      loseMic("O microfone foi desligado");
      report("recording", {
        title: "A tua voz deixou de ser gravada",
        text: [
          "O microfone foi desligado. A gravação continua sem ele. Podes voltar a ligá-lo no gravador.",
        ],
      });
    });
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
  clearInterval(clock);
  stopEnding();
  document.title = "Gravador do Grava Já";
  [shared, mic].forEach(stopTracks);
  audio.close();
  await deliver();
}

// A cópia no browser só é apagada depois de o ficheiro estar no disco.
async function deliver() {
  show("saving");
  await writes;
  if (!current.length) {
    show("closed");
    say("Não chegou a ser gravado nada.");
    report("idle", {
      title: "A gravação parou",
      text: ["Não chegou a ser gravado nada."],
    });
    return;
  }

  const cut = diskFailed
    ? "A gravação parou antes do fim porque o disco não aceitou mais dados."
    : "";
  try {
    const blob = await readRecording(current);
    const url = URL.createObjectURL(blob);
    const name = fileName(current);
    await download(url, name);
    await recordings.remove(current.id);

    const megabytes = Math.max(1, Math.round(blob.size / 1e6));
    $("file").textContent =
      `${name} (${duration(current.length)}, ${megabytes} MB)`;
    $("playback").src = url;
    $("save-again").addEventListener("click", () => saveCopy(url, name));
    show("saved");
    if (cut) say(`${cut} Verifica o espaço livre.`);
    else say(expired ? "A gravação parou porque abriste outra reunião." : "");
    report(
      "saved",
      cut && {
        title: "A gravação parou antes do fim",
        text: [
          "O disco não aceitou mais dados. O que já estava gravado ficou na pasta de transferências.",
        ],
      },
    );
  } catch (error) {
    show("unsaved");
    say(`${cut} Não foi possível guardar o ficheiro: ${error.message}.`.trim());
    report("unsaved", {
      title: "A gravação não foi guardada",
      text: [
        `Motivo: ${error.message}. Ficou uma cópia no browser: tenta outra vez no gravador.`,
      ],
    });
  }
}

async function saveCopy(url, name) {
  say("");
  try {
    await download(url, name);
    return true;
  } catch (error) {
    say(`Não foi possível guardar o ficheiro: ${error.message}.`);
    return false;
  }
}

function meetingIsLoud() {
  if (!meter) return false;
  const samples = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(samples);
  return samples.some((sample) => Math.abs(sample) > LOUD);
}

// Chamada duas vezes por segundo. O botão de sair pode desaparecer sem a reunião ter
// terminado, por isso só começa a contar para parar quando também deixa de haver som.
function watchMeeting() {
  if (view !== "recording") return;
  const now = performance.now();
  if (meetingIsLoud()) lastSound = now;
  if (!ending) return;

  if (!ending.gone && now - lastSound < QUIET_MS) {
    ending.stopAt = null;
    $("ended").hidden = true;
    return;
  }
  if (!ending.stopAt) {
    ending.stopAt = now + SECONDS_TO_STOP * 1000;
    ending.wentQuiet = true;
    chrome.runtime.sendMessage({ type: "show-recorder" }).catch(() => {});
  }
  const left = Math.ceil((ending.stopAt - now) / 1000);
  $("left").textContent = Math.max(0, left);
  $("ended").hidden = false;
  if (left <= 0) finish();
}

function stopEnding() {
  ending = null;
  $("ended").hidden = true;
}

// same: se é a mesma reunião, ou null se a plataforma não o disser. Nesse caso só se
// continua se o som nunca parou, porque então ninguém chegou a sair.
function resume(same) {
  const continues =
    view === "recording" && !expired && (same ?? !ending?.wentQuiet);
  if (continues) stopEnding();
  else finish();
  return continues;
}

// O consentimento foi dado para outra reunião: esta página já não pode gravar.
function expire() {
  if (["saving", "saved", "unsaved"].includes(view)) return;
  expired = true;
  if (view !== "recording") report("expired");
  if (["idle", "silent"].includes(view)) {
    stopTracks(shared);
    show("closed");
    say("Este gravador era para outra reunião.");
  } else finish();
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
      button("Guardar", async ({ target }) => {
        target.disabled = true;
        const url = URL.createObjectURL(await readRecording(info));
        if (await saveCopy(url, fileName(info)))
          target.textContent = "Guardar outra vez";
        target.disabled = false;
      }),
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
$("continue").addEventListener("click", stopEnding);
$("try-again").addEventListener("click", deliver);
micBox.addEventListener("change", syncMic);

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message.type === "meeting-ended")
    ending = { ...ending, gone: message.gone || ending?.gone };
  if (message.type === "meeting-resumed") reply(resume(message.same));
  if (message.type === "meeting-changed") expire();
});

addEventListener("beforeunload", (event) => {
  if (["starting", "recording", "saving"].includes(view))
    event.preventDefault();
});
addEventListener("pagehide", () => {
  if (!expired && !["saved", "unsaved"].includes(view)) report("idle");
});

async function init() {
  session = await chrome.runtime
    .sendMessage({ type: "recorder-hello" })
    .catch(() => null);
  // Sem sessão, ou com ela já usada, ninguém confirmou o consentimento.
  if (session && !["saved", "unsaved", "expired"].includes(session.state)) {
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
