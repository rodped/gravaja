// Corre nas páginas de reunião: deteta quando se entra e sai de uma chamada.

(() => {
  const platform = platformFor(location.hostname);
  if (!platform) return;

  const CHECK_EVERY = 2000;
  const HITS_TO_JOIN = 2; // evita sugerir durante transições da página
  const MISSES_TO_LEAVE = 3; // evita dar a reunião por terminada num redesenho

  const card = createCard("bottom");
  let inCall = false;
  let streak = 0;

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
    send({ type: "start-recording", title: document.title });

  function suggest() {
    card.show({
      title: "Queres gravar esta reunião?",
      text: [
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
      });
      if (reply?.suggest) suggest();
    } else {
      card.hide();
      send({ type: "meeting-left" });
    }
  }

  // Quando se sai mudando de página, a verificação periódica já não chega a correr.
  addEventListener("pagehide", () => {
    if (inCall) send({ type: "meeting-left" });
    inCall = false;
  });

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === "meeting-info")
      reply({ inCall, title: document.title });
    if (message.type !== "recorder-state") return;

    if (message.state === "ready") {
      card.show({
        title: "Ainda não está a gravar",
        text: [
          'O ecrã já está partilhado, mas falta carregar em "Record" no gravador.',
        ],
        actions: [
          {
            label: "Ir para o gravador",
            kind: "primary",
            onClick: startRecording,
          },
        ],
      });
    } else if (message.state === "recording") {
      card.show({ title: "A gravar esta reunião", hideAfter: 5000 });
    } else {
      card.hide();
    }
  });

  const interval = setInterval(check, CHECK_EVERY);
})();
