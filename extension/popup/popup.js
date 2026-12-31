const start = document.getElementById("start");
const consent = document.getElementById("consent");
const recover = document.getElementById("recover");

// Gravar sem o consentimento de todos é crime em Portugal: sem confirmar, não se grava.
consent.addEventListener("change", () => {
  start.disabled = !consent.checked;
});

async function currentMeeting() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Só as páginas de reunião têm quem responda; nas outras o pedido falha.
  const info = await chrome.tabs
    .sendMessage(tab.id, { type: "meeting-info" })
    .catch(() => null);
  return info?.inCall
    ? { tabId: tab.id, title: info.title, call: info.call }
    : null;
}

async function setSuggest(platform, enabled) {
  const { muted = [] } = await chrome.storage.local.get("muted");
  const others = muted.filter((id) => id !== platform);
  await chrome.storage.local.set({
    muted: enabled ? others : [...others, platform],
  });
}

async function showPlatforms() {
  const { muted = [] } = await chrome.storage.local.get("muted");
  for (const { id, name } of PLATFORMS) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !muted.includes(id);
    box.addEventListener("change", () => setSuggest(id, box.checked));
    const label = document.createElement("label");
    label.append(box, name);
    document.getElementById("platforms").append(label);
  }
}

async function init() {
  await showPlatforms();
  const meeting = await currentMeeting();
  document.getElementById("status").textContent = meeting
    ? `Reunião neste separador: ${meeting.title}`
    : "Para reuniões na aplicação do Teams ou do Zoom, abre o gravador aqui.";
  if (meeting) start.textContent = "Gravar esta reunião";

  start.addEventListener("click", async () => {
    await chrome.runtime.sendMessage({
      type: "start-recording",
      tabId: null,
      ...meeting,
    });
    window.close();
  });

  recover.addEventListener("click", async () => {
    await chrome.tabs.create({
      url: chrome.runtime.getURL("recorder/recorder.html"),
    });
    window.close();
  });
  recover.hidden = !(await recordings.interrupted()).length;
}

init();
