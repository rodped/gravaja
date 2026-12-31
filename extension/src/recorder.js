// Corre na página do gravador do Jupitrr, mas só atua em separadores abertos
// pela extensão. Lê o estado do gravador pelos botões que a página mostra.

(async () => {
  const session = await chrome.runtime
    .sendMessage({ type: "recorder-hello" })
    .catch(() => null);
  if (!session) return;

  const card = createCard("top");
  let state = null; // idle | ready | recording | done | saved

  const controls = () => [
    ...document.querySelectorAll('button, a, [type="button"]'),
  ];
  const control = (label) =>
    controls().find((el) => el.textContent.trim() === label);

  function readState() {
    const labels = new Set(controls().map((el) => el.textContent.trim()));
    if (labels.has("Record again")) return state === "saved" ? "saved" : "done";
    if (labels.has("Stop")) return "recording";
    if (labels.has("Record")) return "ready";
    if (labels.has("Enable screen")) return "idle";
    return null; // a página está a mudar de um estado para outro
  }

  const report = () =>
    chrome.runtime
      .sendMessage({ type: "recorder-state", state })
      .catch(() => {});

  function showGuide() {
    const pick =
      session.meetingTabId === null
        ? "Se a reunião estiver numa aplicação, escolhe o ecrã inteiro. Se estiver no browser, escolhe o separador dela."
        : `Na lista de separadores, escolhe "${session.title}".`;
    card.show({
      title: "Preparar a gravação",
      steps: [
        'Carrega em "Enable screen".',
        pick,
        "Confirma que a partilha do áudio está ligada. Sem ela não se ouvem os outros participantes.",
      ],
      text: [
        "A gravação começa logo a seguir.",
        "O teu microfone é gravado mesmo que estejas em mudo na reunião. Para o evitar, desliga-o antes de começares, no ícone por baixo do gravador.",
      ],
      actions: [{ label: "Percebi" }],
    });
    control("Enable screen")?.scrollIntoView({ block: "center" });
  }

  const showDone = () =>
    card.show({
      title: "Gravação pronta",
      text: [
        'Carrega em "Download" para a guardares. Se fechares este separador antes disso, perdes a gravação.',
      ],
    });

  // "Enable screen" só mostra a pré-visualização. Quem chegou aqui já pediu para
  // gravar, por isso arranca-se já; se a página não reagir, avisa-se.
  function autoStart() {
    control("Record")?.click();
    setTimeout(() => {
      if (state !== "ready") return;
      card.show({
        title: "Ainda não está a gravar",
        text: ['Carrega em "Record" para começar.'],
      });
      report();
    }, 1500);
  }

  function setState(next) {
    state = next;
    if (state === "ready") return autoStart();

    if (state === "idle") showGuide();
    if (state === "recording") {
      card.show({
        title: "A gravar",
        text: ["Não feches este separador até ao fim da reunião."],
        hideAfter: 8000,
      });
    }
    if (state === "done") showDone();
    if (state === "saved") {
      card.show({
        title: "Gravação guardada",
        text: ["Está na pasta de transferências do browser."],
        hideAfter: 8000,
      });
    }
    report();
  }

  function update() {
    const next = readState();
    if (next && next !== state) setState(next);
  }

  // MutationObserver em vez de um temporizador: o browser abranda os temporizadores
  // dos separadores em segundo plano, e é aí que este está durante a reunião.
  new MutationObserver(update).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  update();

  setTimeout(() => {
    if (state) return;
    card.show({
      title: "Não reconheço esta página",
      text: [
        "O gravador do Jupitrr pode ter mudado. Podes usá-lo na mesma, mas a extensão não consegue acompanhar a gravação.",
      ],
      actions: [{ label: "Percebi" }],
    });
  }, 15_000);

  document.addEventListener(
    "click",
    (event) => {
      const label = event.target.closest?.("a, button")?.textContent.trim();
      if (state === "done" && label === "Download") setState("saved");
    },
    true,
  );

  addEventListener("beforeunload", (event) => {
    if (state === "recording" || state === "done") event.preventDefault();
  });
  addEventListener("pagehide", () => {
    state = "idle";
    report();
    state = null; // se a página voltar pelo botão "retroceder", o estado é lido de novo
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== "meeting-ended" || state !== "recording") return;
    card.show({
      title: "A reunião terminou",
      text: [
        'Carrega em "Stop" e depois em "Download" para guardares a gravação.',
      ],
      actions: [{ label: "Percebi" }],
    });
  });
})();
