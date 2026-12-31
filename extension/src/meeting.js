// Corre nas páginas de reunião: deteta quando se entra e sai de uma chamada.

(() => {
  const platform = platformFor(location.hostname);
  if (!platform) return;

  const CHECK_EVERY = 2000;
  const HITS_TO_JOIN = 2; // evita sugerir durante transições da página
  const MISSES_TO_LEAVE = 3; // evita dar a reunião por terminada num redesenho
  const SUGGESTION = "Queres gravar esta reunião?";

  const card = createCard();
  let inCall = false;
  let streak = 0;
  let lastCall = null;

  const send = async (message) => {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      // A extensão foi atualizada ou removida: esta cópia do script já não serve.
      if (!chrome.runtime?.id) clearInterval(interval);
      return null;
    }
  };

  const startRecording = () =>
    send({
      type: "start-recording",
      title: document.title,
      call: callIn(platform),
    });

  // stopped: a gravação que estava a decorrer parou, por poder já ser outra reunião.
  function suggest(stopped) {
    card.show({
      title: SUGGESTION,
      text: [
        ...(stopped
          ? [
              "A gravação anterior parou e vai ser guardada, porque esta pode ser outra reunião.",
            ]
          : []),
        "Diz a todos que queres gravar e para quê, e espera que concordem. Em Portugal, gravar sem consentimento é crime.",
      ],
      confirm: "Todos os participantes concordaram em ser gravados.",
      actions: [
        { label: "Gravar", kind: "primary", onClick: startRecording },
        { label: "Agora não" },
        {
          label: `Não voltar a sugerir no ${platform.name}`,
          kind: "link",
          onClick: () => send({ type: "mute-platform", platform: platform.id }),
        },
      ],
      hideAfter: 180_000, // dá tempo para pedir o consentimento a todos
    });
  }

  async function check() {
    // O consentimento vale para uma só reunião: avisa logo que se abre outra.
    const call = callIn(platform);
    if (call && call !== lastCall) {
      lastCall = call;
      send({ type: "meeting-opened", call });
    }

    if (isInCall(platform) === inCall) {
      streak = 0;
      return;
    }
    streak += 1;
    if (streak < (inCall ? MISSES_TO_LEAVE : HITS_TO_JOIN)) return;

    streak = 0;
    inCall = !inCall;
    if (inCall) {
      const reply = await send({
        type: "meeting-joined",
        platform: platform.id,
        call,
      });
      if (reply?.suggest) suggest(reply.stopped);
    } else {
      card.hide();
      send({ type: "meeting-left", gone: false });
    }
  }

  // Quando se sai mudando de página, a verificação periódica já não chega a correr.
  addEventListener("pagehide", () => {
    send({ type: "meeting-left", gone: true });
    inCall = false;
  });

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === "meeting-info")
      reply({ inCall, title: document.title, call: callIn(platform) });
    if (message.type !== "recorder-state") return;

    if (message.alert) {
      card.show({
        ...message.alert,
        actions: [
          {
            label: "Ver o gravador",
            kind: "primary",
            onClick: () => send({ type: "show-recorder" }),
          },
          { label: "Fechar" },
        ],
      });
      return;
    }
    // Não tapa o pedido para gravar a reunião em que se acabou de entrar.
    if (card.isShowing(SUGGESTION)) return;

    if (message.state === "recording") {
      card.show({ title: "A gravar esta reunião", hideAfter: 5000 });
      // Saiu-se enquanto o gravador arrancava.
      if (!inCall) send({ type: "meeting-left", gone: false });
    } else if (message.state === "saved")
      card.show({
        title: "Gravação guardada",
        text: ["Está na pasta de transferências do browser."],
        hideAfter: 8000,
      });
    else card.hide();
  });

  const interval = setInterval(check, CHECK_EVERY);
})();
