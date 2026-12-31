// Teste de ponta a ponta, sem dependências: node test/e2e.mjs
// Usa um Chrome isolado (perfil temporário, sem janela). As reuniões são páginas
// simuladas nos domínios reais; o gravador é o verdadeiro site do Jupitrr.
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
const RECORDER = "https://jupitrr.com/tools/screen-recorder";
const CHROME = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((file) => file && existsSync(file));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, timeout = 15_000) {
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

async function launch() {
  const dir = mkdtempSync(path.join(tmpdir(), "grava-ja-"));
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
    const page = {
      targetId,
      run,
      call,
      // Responde a todos os pedidos de um endereço com uma página simulada.
      async mock(url, html) {
        listeners.push((message) => {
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
        });
        await call("Fetch.enable", {
          patterns: [{ urlPattern: `${new URL(url).origin}/*` }],
        });
        await call("Page.navigate", { url });
        await until(`abrir ${url}`, () =>
          run(
            `document.readyState === 'complete' && location.href.startsWith(${JSON.stringify(url)})`,
          ),
        );
      },
      card: () =>
        run(
          `document.querySelector('grava-ja-card')?.shadowRoot.textContent ?? ''`,
        ),
      waitCard: (text, timeout) =>
        until(
          `cartão "${text}"`,
          async () => (await page.card()).includes(text) || (await page.card()),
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
            t.url.startsWith(RECORDER) &&
            !known.has(t.targetId),
        );
        return Boolean(found);
      });
      known.add(found.targetId);
      return attach(found.targetId);
    },
    async close() {
      send("Browser.close").catch(() => {});
      await Promise.race([exited, sleep(5000).then(() => chrome.kill())]);
      await sleep(300);
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 300,
      });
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
  browser.activeIsRecorder = () =>
    until("gravador à frente", () =>
      browser.worker.run(`(async () => {
        const [tab] = await chrome.tabs.query({ active: true });
        return Boolean((await chrome.storage.session.get('sessions')).sessions[tab.id]);
      })()`),
    );
  await send("Browser.grantPermissions", {
    origin: new URL(RECORDER).origin,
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

async function startRealRecording(browser, shots) {
  const meeting = await browser.open();
  await meeting.mock("https://meet.google.com/abc-defg-hij", lobby);
  await sleep(4500);
  if (await meeting.card())
    throw new Error("sugeriu gravar antes de entrar na reunião");

  await meeting.run(JOIN.meet);
  await meeting.waitCard("Queres gravar esta reunião?");
  if (shots) await meeting.shot("1-sugestao");
  await meeting.consent("Gravar");
  if (shots) await meeting.shot("1-sugestao-confirmada");
  await meeting.clickCard("Gravar");

  const recorder = await browser.newRecorder();
  await recorder.waitCard(
    'Na lista de separadores, escolhe "Reuniao de teste"',
    20_000,
  );
  await browser.activeIsRecorder();
  await sleep(1000);
  if (shots) await recorder.shot("2-preparar");

  await recorder.click("Enable screen");
  await recorder.waitCard("Não feches este separador");
  await meeting.waitCard("A gravar esta reunião");
  await browser.badge("REC");
  if (shots) await recorder.shot("3-a-gravar");
  await sleep(2500);
  return { meeting, recorder };
}

const scenarios = {
  async "gravar, sair da reunião e guardar"(browser) {
    const downloads = path.join(browser.dir, "downloads");
    mkdirSync(downloads);
    await browser.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloads,
    });

    const { meeting, recorder } = await startRealRecording(browser, true);
    await meeting.call("Page.bringToFront");
    await meeting.run(`document.getElementById('leave').remove()`);
    await recorder.waitCard("A reunião terminou");
    await browser.activeIsRecorder();

    await recorder.click("Stop");
    await recorder.waitCard("Gravação pronta");
    await browser.badge("!");
    await recorder.shot("4-pronta");

    await recorder.click("Download");
    await recorder.waitCard("Gravação guardada");
    await browser.badge("");
    await until("ficheiro MP4 guardado", async () => {
      const file = readdirSync(downloads).find((name) => name.endsWith(".mp4"));
      return (
        Boolean(file) &&
        readFileSync(path.join(downloads, file)).subarray(4, 8).toString() ===
          "ftyp"
      );
    });
  },

  async "fechar o separador da reunião a meio"(browser) {
    const { meeting, recorder } = await startRealRecording(browser, false);
    await browser.send("Target.closeTarget", { targetId: meeting.targetId });
    await recorder.waitCard("Gravação pronta");
    await browser.badge("!");
    await browser.activeIsRecorder();
  },

  async "Teams: sugerir e deixar de sugerir"(browser) {
    const teams = await browser.open();
    await teams.mock("https://teams.microsoft.com/v2/", lobby);
    await teams.run(JOIN.teams);
    await teams.waitCard("Queres gravar esta reunião?");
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
    await popup.shot("5-popup");
    await popup.consent("Abrir o gravador");
    await popup.click("Abrir o gravador");
    const recorder = await browser.newRecorder();
    await recorder.waitCard("Se a reunião estiver numa aplicação", 20_000);
  },

  async "Zoom: avisar quando o gravador não arranca"(browser) {
    const zoom = await browser.open();
    await zoom.mock("https://app.zoom.us/wc/123456789/join", lobby);
    await zoom.run(JOIN.zoom);
    await zoom.waitCard("Queres gravar esta reunião?");
    await zoom.consent("Gravar");
    await zoom.clickCard("Gravar");

    // O botão "Record" desta página simulada não faz nada.
    const recorder = await browser.newRecorder();
    await recorder.mock(
      RECORDER,
      `<body><button onclick="this.textContent = 'Record'">Enable screen</button>`,
    );
    await recorder.waitCard("Preparar a gravação");
    await recorder.click("Enable screen");
    await recorder.waitCard("Ainda não está a gravar");
    await zoom.waitCard("Ainda não está a gravar");
  },

  async "página do Jupitrr aberta à mão ou alterada"(browser) {
    const manual = await browser.open();
    await manual.mock(RECORDER, "<body><button>Enable screen</button>");
    await sleep(2000);
    if (await manual.card())
      throw new Error("interferiu numa página que o utilizador abriu");

    const popup = await browser.open(
      `chrome-extension://${browser.extensionId}/popup/popup.html`,
    );
    await until("popup pronto", () =>
      popup.run(`document.getElementById('status').textContent !== ''`),
    );
    await popup.consent("Abrir o gravador");
    await popup.click("Abrir o gravador");
    let recorder = await browser.newRecorder();
    if (recorder.targetId === manual.targetId)
      recorder = await browser.newRecorder();
    await recorder.mock(RECORDER, "<body><p>Página nova");
    await recorder.waitCard("Não reconheço esta página", 35_000);
  },
};

if (!CHROME)
  throw new Error(
    "Chrome não encontrado. Indica o caminho na variável CHROME.",
  );

const results = await Promise.all(
  Object.entries(scenarios)
    .filter(([name]) => name.includes(process.argv[2] ?? ''))
    .map(async ([name, scenario]) => {
    const started = Date.now();
    let browser;
    let error;
    try {
      browser = await launch();
      await Promise.race([
        scenario(browser),
        sleep(75_000).then(() => {
          throw new Error("excedeu 75 s");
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
  }),
);
process.exit(results.every(Boolean) ? 0 : 1);
