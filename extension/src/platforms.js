// Plataformas suportadas e como saber se há uma chamada a decorrer.
// O sinal é sempre o botão de sair da chamada: só existe depois de entrar.
// Se uma plataforma mudar a interface, é aqui que se corrige.
//
// "call" é a parte do endereço que identifica a reunião. O Teams não a mostra.

const ZOOM_LEAVE_LABELS = ["Leave", "End", "Sair", "Encerrar", "Terminar"];

const PLATFORMS = [
  {
    id: "meet",
    name: "Google Meet",
    host: /^meet\.google\.com$/,
    call: /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\b/,
    // "call_end" é o nome do ícone, igual em todos os idiomas.
    inCall: (doc) =>
      [...doc.querySelectorAll("button i, button span")].some(
        (el) => el.textContent.trim() === "call_end",
      ) ||
      hasAny(doc, [
        'button[aria-label*="Leave call"]',
        'button[aria-label*="Sair da chamada"]',
      ]),
  },
  {
    id: "teams",
    name: "Microsoft Teams",
    host: /^teams\.(microsoft\.com|live\.com|cloud\.microsoft)$/,
    inCall: (doc) =>
      hasAny(doc, ["#hangup-button", 'button[data-tid="hangup-main-btn"]']),
  },
  {
    id: "zoom",
    name: "Zoom",
    host: /(^|\.)zoom\.us$/,
    call: /^\/wc\/(?:join\/)?(\d+)/,
    inCall: (doc) =>
      hasAny(doc, [
        ".footer__leave-btn",
        ...ZOOM_LEAVE_LABELS.map((label) => `button[aria-label="${label}"]`),
      ]),
  },
];

function hasAny(doc, selectors) {
  return doc.querySelector(selectors.join(", ")) !== null;
}

// Que reunião está nesta página, ou null se não se conseguir saber.
function callIn(platform) {
  return platform.call?.exec(location.pathname)?.[1] ?? null;
}

function platformFor(hostname) {
  return PLATFORMS.find((platform) => platform.host.test(hostname)) ?? null;
}

// O Zoom pode pôr a reunião numa iframe do mesmo domínio, por isso também se procura aí.
function isInCall(platform) {
  const docs = [document];
  for (const frame of document.querySelectorAll("iframe")) {
    try {
      if (frame.contentDocument) docs.push(frame.contentDocument);
    } catch {
      // iframe de outro domínio: não é a da reunião.
    }
  }
  return docs.some((doc) => platform.inCall(doc));
}
