// Teste de ponta a ponta, sem dependências: node test/e2e.mjs
// Usa um Chrome isolado (perfil temporário, sem janela). As reuniões são páginas
// simuladas nos domínios reais; a gravação é real, com um microfone simulado.
// Com um argumento corre só os cenários cujo nome o contém.
// CHROME=<caminho> escolhe outro executável; SHOTS=<pasta> guarda imagens.

import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSION = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../extension",
);
const CHROME = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((file) => file && existsSync(file));

// Com vários browsers acabados de instalar a arrancar ao mesmo tempo, a primeira
// resposta da extensão pode demorar mais de 15 s.
const FIRST_REPLY = 40_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, timeout = 30_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await check().catch((error) => error.message);
    if (last === true) return;
    await sleep(200);
  }
  throw new Error(
    `não aconteceu em ${timeout / 1000} s: ${what} (último valor: ${JSON.stringify(last)})`,
  );
}

// Um perfil novo que guarda as transferências numa pasta própria. Não se usa a opção
// do protocolo de testes porque ignora o nome que a extensão dá ao ficheiro.
function newProfile() {
  const dir = mkdtempSync(path.join(tmpdir(), "grava-ja-"));
  const folder = path.join(dir, "downloads");
  mkdirSync(folder);
  mkdirSync(path.join(dir, "profile", "Default"), { recursive: true });
  writeFileSync(
    path.join(dir, "profile", "Default", "Preferences"),
    JSON.stringify({ download: { default_directory: folder } }),
  );
  return dir;
}

async function launch(dir = newProfile()) {
  const args = [
    `--user-data-dir=${path.join(dir, "profile")}`,
    "--headless=new",
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--window-size=1400,900",
    "--use-fake-device-for-media-stream",
    // O Chrome só aceita ASCII nesta opção.
    "--auto-select-tab-capture-source-by-title=Reuniao de teste",
    "about:blank",
  ];
  const chrome = spawn(CHROME, args, {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  chrome.stdio[3].on("error", () => {}); // o Chrome já fechou
  const pending = new Map();
  const listeners = [];
  let lastId = 0;
  let buffer = "";

  chrome.stdio[4].setEncoding("utf8").on("data", (data) => {
    const messages = (buffer + data).split("\0");
    buffer = messages.pop();
    for (const message of messages.map((text) => JSON.parse(text))) {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (!waiting) listeners.forEach((listener) => listener(message));
      else if (message.error) waiting.reject(new Error(message.error.message));
      else waiting.resolve(message.result);
    }
  });

  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      pending.set(++lastId, { resolve, reject });
      chrome.stdio[3].write(
        `${JSON.stringify({ id: lastId, method, params, sessionId })}\0`,
      );
    });

  async function attach(targetId) {
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const call = (method, params) => send(method, params, sessionId);
    const run = async (expression) => {
      const { result, exceptionDetails } = await call("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (exceptionDetails)
        throw new Error(
          exceptionDetails.exception?.description ?? exceptionDetails.text,
        );
      return result.value;
    };
    let answer = null; // quem responde aos pedidos da página simulada
    const page = {
      targetId,
      run,
      call,
      // Responde a todos os pedidos de um endereço com uma página simulada.
      async mock(url, html) {
        if (answer) listeners.splice(listeners.indexOf(answer), 1);
        answer = (message) => {
          if (
            message.sessionId !== sessionId ||
            message.method !== "Fetch.requestPaused"
          )
            return;
          call("Fetch.fulfillRequest", {
            requestId: message.params.requestId,
            responseCode: 200,
            responseHeaders: [
              { name: "Content-Type", value: "text/html; charset=utf-8" },
            ],
            body: Buffer.from(html).toString("base64"),
          }).catch(() => {});
        };
        listeners.push(answer);
        await call("Fetch.enable", {
          patterns: [{ urlPattern: `${new URL(url).origin}/*` }],
        });
        await call("Page.navigate", { url });
        await until(`abrir ${url}`, () =>
          run(
            `document.readyState === 'complete' && location.href.startsWith(${JSON.stringify(url)})`,
          ),
        );
        // Há cartões que se fecham ao fim de 5 s, e com a máquina ocupada o browser pode
        // demorar mais do que isso a responder ao teste. Por isso é a página que os regista.
        await run(`window.cards = [];
          new MutationObserver((changes) => {
            for (const { addedNodes } of changes)
              for (const node of addedNodes)
                if (node.localName === 'grava-ja-card') cards.push(node.shadowRoot.textContent);
          }).observe(document.documentElement, { childList: true }); 0`);
      },
      card: () =>
        run(
          `document.querySelector('grava-ja-card')?.shadowRoot.textContent ?? ''`,
        ),
      waitCard: (text, timeout) =>
        until(
          `cartão "${text}"`,
          async () => {
            const cards = await run("cards.join(' / ')");
            return cards.includes(text) || cards;
          },
          timeout,
        ),
      text: () => run(`document.body.innerText`),
      waitText: (text, timeout) =>
        until(
          `texto "${text}"`,
          async () => (await page.text()).includes(text) || (await page.text()),
          timeout,
        ),
      clickCard: (label) =>
        run(
          `[...document.querySelector('grava-ja-card').shadowRoot.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`,
        ),
      // Confirma o consentimento, depois de garantir que sem ele o botão não funciona.
      async consent(label) {
        const find = (what) => `(() => {
          const root = document.querySelector('grava-ja-card')?.shadowRoot ?? document;
          const box = root.querySelector('input');
          const button = [...root.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)});
          return ${what};
        })()`;
        if (!(await run(find("!box.checked && button.disabled"))))
          throw new Error(`"${label}" ativo sem consentimento`);
        await run(find("box.click()"));
        if (await run(find("button.disabled")))
          throw new Error(`"${label}" bloqueado depois do consentimento`);
        // Voltar atrás na confirmação volta a bloquear.
        await run(find("box.click()"));
        if (!(await run(find("button.disabled"))))
          throw new Error(`"${label}" ativo depois de retirar o consentimento`);
        await run(find("box.click()"));
      },
      click: (label) =>
        run(
          `[...document.querySelectorAll('button, a, [type="button"]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
        ),
      async shot(name) {
        if (!process.env.SHOTS) return;
        mkdirSync(process.env.SHOTS, { recursive: true });
        const { data } = await call("Page.captureScreenshot", {
          format: "png",
        });
        writeFileSync(
          path.join(process.env.SHOTS, `${name}.png`),
          Buffer.from(data, "base64"),
        );
      },
    };
    return page;
  }

  const targets = async () => (await send("Target.getTargets")).targetInfos;
  const open = async (url = "about:blank") =>
    attach((await send("Target.createTarget", { url })).targetId);
  const known = new Set();

  const browser = {
    dir,
    send,
    open,
    // Espera por um separador do gravador que ainda não tenha sido visto.
    async newRecorder() {
      let found;
      await until("abrir o gravador", async () => {
        found = (await targets()).find(
          (t) =>
            t.type === "page" &&
            t.url.endsWith("/recorder/recorder.html") &&
            !known.has(t.targetId),
        );
        return Boolean(found);
      });
      known.add(found.targetId);
      return attach(found.targetId);
    },
    // Termina o Chrome de repente, sem lhe dar tempo de guardar nada.
    async crash() {
      chrome.kill();
      await exited;
      await sleep(500);
    },
    async close() {
      send("Browser.close").catch(() => {});
      await Promise.race([exited, sleep(5000).then(() => chrome.kill())]);
      await sleep(300);
      try {
        rmSync(dir, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 300,
        });
      } catch (error) {
        // O Chrome ainda pode ter ficheiros abertos; isso não é uma falha do teste.
        console.log(`       por apagar: ${dir} (${error.code})`);
      }
    },
  };

  const { id } = await send("Extensions.loadUnpacked", { path: EXTENSION });
  let worker;
  await until("arrancar a extensão", async () => {
    worker = (await targets()).find(
      (t) => t.type === "service_worker" && t.url.includes(id),
    );
    return Boolean(worker);
  });
  browser.extensionId = id;
  browser.worker = await attach(worker.targetId);
  browser.badge = (text) =>
    until(
      `etiqueta "${text}" no ícone`,
      async () =>
        (await browser.worker.run("chrome.action.getBadgeText({})")) === text,
    );
  browser.active = (page) =>
    until("separador à frente", () =>
      page.run(`document.visibilityState === 'visible'`),
    );
  await send("Browser.grantPermissions", {
    origin: `chrome-extension://${id}`,
    permissions: ["audioCapture"],
  });
  return browser;
}

const lobby =
  '<!doctype html><title>Reuniao de teste</title><body style="background:#202124;color:#fff"><h1 id="clock"></h1><script>setInterval(() => (clock.textContent = Date.now()), 100)</script>';
const JOIN = {
  meet: `document.body.insertAdjacentHTML('beforeend', '<button id="leave"><i>call_end</i></button>')`,
  teams: `document.body.insertAdjacentHTML('beforeend', '<button id="hangup-button">x</button>')`,
  zoom: `(() => { const f = document.createElement('iframe'); f.id = 'leave'; document.body.append(f); f.contentDocument.body.innerHTML = '<button aria-label="Leave">x</button>'; })()`,
};
const LEAVE = `document.getElementById('leave').remove()`;

// Um tom de 1000 Hz faz de voz dos outros participantes.
const TALK = `(async () => {
  // volume: 0.3 a falar, 0 em silêncio
  const audio = new AudioContext();
  const tone = audio.createOscillator();
  const volume = window.volume = audio.createGain();
  tone.frequency.value = 1000;
  volume.gain.value = 0.3;
  tone.connect(volume).connect(audio.destination);
  tone.start();
  await audio.resume();
})()`;

// Analisa a gravação que ficou na página: som, tamanho e cor da imagem perto do fim.
const INSPECT = `(async () => {
  const video = document.getElementById('playback');
  const data = await (await fetch(video.src)).arrayBuffer();
  const audio = await new AudioContext().decodeAudioData(data);
  const samples = audio.getChannelData(0);
  const size = Math.round(audio.sampleRate / 10);
  const factor = 2 * Math.cos((2 * Math.PI * 1000) / audio.sampleRate);
  let tone = 0;
  let loudest = 0;
  for (let start = 0; start + size <= samples.length; start += size) {
    let a = 0, b = 0;
    for (let i = start; i < start + size; i++) {
      [a, b] = [samples[i] + factor * a - b, a];
      loudest = Math.max(loudest, Math.abs(samples[i]));
    }
    tone = Math.max(tone, (2 * Math.sqrt(Math.max(0, a * a + b * b - factor * a * b))) / size);
  }
  const once = (name) => new Promise((resolve) => video.addEventListener(name, resolve, { once: true }));
  if (video.readyState < 2) await once('loadeddata');
  const seconds = video.duration;
  const sought = once('seeked');
  video.currentTime = seconds - 0.5;
  await sought;
  const canvas = new OffscreenCanvas(1, 1);
  const pen = canvas.getContext('2d');
  pen.drawImage(video, video.videoWidth / 2, video.videoHeight / 2, 1, 1, 0, 0, 1, 1);
  const [red, green, blue] = pen.getImageData(0, 0, 1, 1).data;
  return { seconds, tone, loudest, size: video.videoWidth + 'x' + video.videoHeight, green: green > 150 && red < 80 && blue < 80 };
})()`;

function downloaded(browser) {
  const folder = path.join(browser.dir, "downloads");
  return () =>
    until("ficheiro MP4 guardado", async () => {
      const [name = "", ...others] = readdirSync(folder);
      if (
        others.length ||
        !/^Reuniao de teste \d{4}-\d\d-\d\d \d\dh\d\d\.mp4$/.test(name)
      )
        return [name, ...others].join();
      const file = readFileSync(path.join(folder, name));
      const length = file.readBigUInt64BE(file.indexOf("mvhd") + 28);
      return (
        (file.subarray(4, 8).toString() === "ftyp" && length > 3000n) ||
        `duração no cabeçalho: ${length} ms`
      );
    });
}

function expect(what, condition, value) {
  if (!condition) throw new Error(`${what}: ${JSON.stringify(value)}`);
}

async function startRecording(
  browser,
  { talk = false, shots = false } = {},
  [url, join] = ["https://meet.google.com/abc-defg-hij", JOIN.meet],
) {
  const meeting = await browser.open();
  await meeting.mock(url, lobby);
  await sleep(4500);
  if (await meeting.card())
    throw new Error("sugeriu gravar antes de entrar na reunião");
  if (talk) await meeting.run(TALK);

  await meeting.run(join);
  await meeting.waitCard("Queres gravar esta reunião?", FIRST_REPLY);
  if (shots) await meeting.shot("1-sugestao");
  await meeting.consent("Gravar");
  await meeting.clickCard("Gravar");

  const recorder = await browser.newRecorder();
  await recorder.waitText(
    'Na lista de separadores, escolhe "Reuniao de teste"',
  );
  await browser.active(recorder);
  if (shots) await recorder.shot("2-preparar");

  await recorder.click("Escolher e gravar");
  await recorder.waitText("Podes voltar à reunião", 30_000);
  await meeting.waitCard("A gravar esta reunião");
  await browser.badge("REC");
  await browser.active(meeting);
  return { meeting, recorder };
}

const scenarios = {
  async "gravar, sair da reunião e guardar"(browser) {
    const saved = downloaded(browser);
    const { meeting, recorder } = await startRecording(browser, {
      talk: true,
      shots: true,
    });

    // Mudar o tamanho da janela a meio não pode estragar o vídeo.
    const { windowId } = await browser.send("Browser.getWindowForTarget", {
      targetId: meeting.targetId,
    });
    await browser.send("Browser.setWindowBounds", {
      windowId,
      bounds: { width: 1000, height: 700 },
    });
    await meeting.run(`document.body.style.background = '#00c800'`);
    await recorder.shot("3-a-gravar");

    // Se o botão de sair desaparecer mas houver som, a reunião não terminou.
    await meeting.run(LEAVE);
    await sleep(12_000);
    const during = await recorder.text();
    expect("com som não para", !during.includes("A reunião terminou"), during);
    await browser.active(meeting);
    await meeting.run(`volume.gain.value = 0`);
    await recorder.waitText("A reunião terminou");
    await browser.active(recorder);
    await recorder.shot("4-terminou");
    await recorder.waitText("Gravação guardada", 25_000);
    await browser.badge("");
    await saved();
    await recorder.shot("5-guardada");
    const result = await recorder.run(INSPECT);
    expect("tamanho da imagem", result.size === "1920x1080", result);
    expect("imagem perto do fim", result.green, result);
    expect("som da reunião", result.tone > 0.05, result);

    // A mesma página não grava outra vez: seria sem confirmar o consentimento.
    await recorder.call("Page.reload");
    await recorder.waitText("Para gravar, entra numa reunião");
    const text = await recorder.text();
    expect("página usada", !text.includes("Escolher e gravar"), text);
    expect("cópia apagada", !text.includes("Gravações interrompidas"), text);
  },

  async "outra reunião no mesmo separador"(browser) {
    const saved = downloaded(browser);
    const { meeting, recorder } = await startRecording(browser);
    // Basta abrir outra, ainda sem entrar, para a gravação da primeira parar.
    await meeting.mock(
      "https://meet.google.com/xyz-outr-abc",
      lobby.replace("Reuniao de teste", "Outra reuniao"),
    );
    await recorder.waitText("Gravação guardada", 14_000);
    await recorder.waitText("porque abriste outra reunião");
    await saved();
    await meeting.run(JOIN.meet);
    await meeting.waitCard("Queres gravar esta reunião?");

    // O consentimento da segunda também não serve para uma terceira.
    await meeting.consent("Gravar");
    await meeting.clickCard("Gravar");
    const second = await browser.newRecorder();
    await second.waitText('escolhe "Outra reuniao"');
    await meeting.mock("https://meet.google.com/ter-ceir-abc", lobby);
    await second.waitText("Este gravador era para outra reunião");
    await second.call("Page.reload"); // recarregar também não pode contornar isto
    await second.waitText("Para gravar, entra numa reunião");
    const text = await second.text();
    expect("sem consentimento", !text.includes("Escolher e gravar"), text);

    // Com um novo consentimento, o mesmo gravador volta a servir.
    await meeting.run(JOIN.meet);
    await meeting.waitCard("Queres gravar esta reunião?");
    await meeting.consent("Gravar");
    await meeting.clickCard("Gravar");
    await second.waitText('escolhe "Reuniao de teste"');
  },

  async "Teams: voltar a entrar sem se saber se é a mesma"(browser) {
    const saved = downloaded(browser);
    const { meeting, recorder } = await startRecording(
      browser,
      { talk: true },
      ["https://teams.microsoft.com/v2/", JOIN.teams],
    );
    // O botão desaparece e volta, sempre com som: ninguém saiu, continua a gravar.
    await meeting.run(`document.getElementById('hangup-button').remove()`);
    await sleep(8000);
    await meeting.run(JOIN.teams);
    await sleep(6000);
    expect("continua", (await recorder.run("view")) === "recording");

    // Saiu mesmo e entrou noutra: para, guarda e volta a pedir o consentimento.
    await meeting.run(
      `volume.gain.value = 0; document.getElementById('hangup-button').remove()`,
    );
    await recorder.waitText("A reunião terminou");
    await meeting.run(JOIN.teams);
    await meeting.waitCard("A gravação anterior parou e vai ser guardada");
    await recorder.waitText("Gravação guardada");
    await saved();
    const card = await meeting.card();
    expect("pedido à vista", card.includes("Todos os participantes"), card);
  },

  async "falhas a meio: microfone, disco e transferência"(browser) {
    await browser.send("Browser.setDownloadBehavior", { behavior: "deny" });
    const { meeting, recorder } = await startRecording(browser);
    await until("microfone ligado", () => recorder.run("Boolean(mic)"));
    await recorder.run(
      `mic.getAudioTracks()[0].dispatchEvent(new Event('ended')); 0`,
    );
    await meeting.waitCard("A tua voz deixou de ser gravada");
    await meeting.shot("11-sem-voz");
    await browser.badge("REC");
    await sleep(3000);

    await recorder.run(
      `window.append = recordings.append; recordings.append = () => Promise.reject(new Error('disco cheio')); 0`,
    );
    await meeting.waitCard("A gravação não foi guardada");
    await recorder.waitText("o disco não aceitou mais dados");
    await browser.badge("");
    await meeting.clickCard("Ver o gravador");
    await browser.active(recorder);
    await recorder.shot("12-por-guardar");
    const chunks = () =>
      recorder.run(`recordings.read(current).then((blob) => blob.size)`);
    expect("a cópia fica", (await chunks()) > 0);

    const saved = downloaded(browser);
    await browser.send("Browser.setDownloadBehavior", { behavior: "default" });
    await recorder.click("Tentar guardar outra vez");
    await recorder.waitText("Gravação guardada");
    await meeting.waitCard("A gravação parou antes do fim");
    await saved();
    expect("a cópia é apagada", (await chunks()) === 0);
  },

  async "voltar a entrar e fechar o separador da reunião"(browser) {
    const saved = downloaded(browser);
    const { meeting, recorder } = await startRecording(browser);
    await meeting.run(LEAVE);
    await recorder.waitText("A reunião terminou");
    await meeting.run(JOIN.meet);
    await until(
      "continuar a gravar ao voltar a entrar",
      async () => !(await recorder.text()).includes("A reunião terminou"),
    );
    await browser.send("Target.closeTarget", { targetId: meeting.targetId });
    await recorder.waitText("Gravação guardada");
    await browser.active(recorder);
    await saved();
    // A reunião estava em silêncio: o som só pode ser o do microfone simulado.
    const result = await recorder.run(INSPECT);
    expect("som do microfone", result.loudest > 0.02, result);
  },

  async "o browser falha a meio da gravação"(browser) {
    await startRecording(browser);
    await sleep(8000);
    await browser.crash();

    const again = await launch(browser.dir);
    try {
      const saved = downloaded(again);
      const popup = await again.open(
        `chrome-extension://${again.extensionId}/popup/popup.html`,
      );
      await popup.waitText("Recuperar gravação interrompida");
      await popup.shot("6-popup-recuperar");
      await popup.click("Recuperar gravação interrompida");
      const recorder = await again.newRecorder();
      await recorder.waitText("Gravações interrompidas");
      await recorder.shot("7-recuperar");
      const text = await recorder.text();
      expect("sem consentimento", !text.includes("Escolher e gravar"), text);
      await recorder.click("Guardar");
      await saved();

      const seconds = await recorder.run(`(async () => {
        const [info] = await recordings.interrupted();
        const video = document.createElement('video');
        video.src = URL.createObjectURL(await recordings.read(info));
        await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(video.error); });
        return video.duration;
      })()`);
      expect("segundos recuperados", seconds > 4, seconds);

      await recorder.run(`window.confirm = () => true`);
      await recorder.click("Apagar");
      await until("cópia apagada", async () =>
        recorder.run(
          `recordings.interrupted().then((all) => all.length === 0)`,
        ),
      );
    } finally {
      await again.close();
    }
  },

  async "Teams: sugerir e deixar de sugerir"(browser) {
    const teams = await browser.open();
    await teams.mock("https://teams.microsoft.com/v2/", lobby);
    await teams.run(JOIN.teams);
    await teams.waitCard("Queres gravar esta reunião?", FIRST_REPLY);
    await teams.clickCard("Não voltar a sugerir no Microsoft Teams");

    await teams.call("Page.reload");
    await sleep(1500);
    await teams.run(JOIN.teams);
    await sleep(6500);
    if (await teams.card())
      throw new Error("voltou a sugerir depois de silenciado");

    const popup = await browser.open(
      `chrome-extension://${browser.extensionId}/popup/popup.html`,
    );
    await until("opções do popup", async () => {
      const boxes = await popup.run(
        `[...document.querySelectorAll('#platforms input')].map((box) => box.checked).join()`,
      );
      return boxes === "true,false,true" || boxes;
    });
    await popup.shot("8-popup");
    await popup.consent("Abrir o gravador");
    await popup.click("Abrir o gravador");
    const recorder = await browser.newRecorder();
    await recorder.waitText("Se a reunião estiver numa aplicação");
  },

  async "Zoom: cancelar, partilhar sem som e recusar o microfone"(browser) {
    const zoom = await browser.open();
    await zoom.mock("https://app.zoom.us/wc/123456789/join", lobby);
    await zoom.run(JOIN.zoom);
    await zoom.waitCard("Queres gravar esta reunião?", FIRST_REPLY);
    await zoom.consent("Gravar");
    await zoom.clickCard("Gravar");

    const recorder = await browser.newRecorder();
    await recorder.waitText("Preparar a gravação");
    await recorder.run(`(() => {
      const media = navigator.mediaDevices;
      const real = media.getDisplayMedia.bind(media);
      let attempts = 0;
      media.getDisplayMedia = async (options) => {
        attempts += 1;
        if (attempts === 1) throw new DOMException('', 'NotAllowedError');
        return real({ ...options, audio: false });
      };
      media.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError'); };
    })()`);
    await recorder.click("Escolher e gravar");
    await recorder.waitText("Não foi escolhido nada");
    await recorder.click("Escolher e gravar");
    await recorder.waitText("Falta o som da reunião");
    await recorder.shot("9-sem-som");
    await recorder.click("Gravar sem esse som");
    await recorder.waitText("a gravação continua, mas sem a tua voz", 30_000);
    await browser.badge("REC");
    await browser.active(recorder);
    await recorder.shot("10-sem-microfone");
    await sleep(3000);
    await recorder.click("Parar e guardar");
    await recorder.waitText("Gravação guardada");
    await zoom.waitCard("Gravação guardada");
    const result = await recorder.run(INSPECT);
    expect("devia estar em silêncio", result.loudest < 0.001, result);
  },
};

if (!CHROME)
  throw new Error(
    "Chrome não encontrado. Indica o caminho na variável CHROME.",
  );

// Quatro browsers de cada vez: com mais, a máquina fica lenta e as gravações falham.
const waiting = Object.entries(scenarios).filter(([name]) =>
  name.includes(process.argv[2] ?? ""),
);
const results = [];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (waiting.length) results.push(await check(...waiting.shift()));
  }),
);

async function check(name, scenario) {
  const started = Date.now();
  let browser;
  let error;
  try {
    browser = await launch();
    await Promise.race([
      scenario(browser),
      sleep(120_000).then(() => {
        throw new Error("excedeu 120 s");
      }),
    ]);
  } catch (caught) {
    error = caught;
  }
  await browser?.close();
  console.log(
    `${error ? "FALHOU" : "ok    "} ${name} (${((Date.now() - started) / 1000).toFixed(0)} s)${error ? `\n       ${error.message}` : ""}`,
  );
  return !error;
}
process.exit(results.every(Boolean) ? 0 : 1);
