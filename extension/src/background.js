// Liga cada reunião ao separador do gravador que foi aberto para ela.

const RECORDER_URL = chrome.runtime.getURL("recorder/recorder.html");

// Sessões: { [recorderTabId]: { meetingTabId | null, title, call | null, state } }
// call: que reunião é, se a página o disser
// state: "idle" | "recording" | "saved" | "unsaved" | "expired" (abriu-se outra reunião)
// Ficam em storage.session porque o browser desliga este script quando está parado.
const readSessions = async () =>
  (await chrome.storage.session.get("sessions")).sessions ?? {};
const readMuted = async () =>
  (await chrome.storage.local.get("muted")).muted ?? [];

async function writeSessions(sessions) {
  await chrome.storage.session.set({ sessions });
  const recording = Object.values(sessions).some(isRecording);
  await chrome.action.setBadgeBackgroundColor({ color: "#d2342b" });
  await chrome.action.setBadgeText({ text: recording ? "REC" : "" });
}

// O mesmo separador pode ter várias gravações (reuniões seguidas); interessa a última.
const findByMeeting = (sessions, meetingTabId) =>
  Object.entries(sessions)
    .filter(([, session]) => session.meetingTabId === meetingTabId)
    .map(([id, session]) => ({ recorderTabId: Number(id), ...session }))
    .at(-1);

const isRecording = (session) => session?.state === "recording";

const tell = (tabId, message) =>
  chrome.tabs.sendMessage(tabId, message).catch(() => {});

async function focusTab(tabId, changes = {}) {
  const tab = await chrome.tabs.update(tabId, { active: true, ...changes });
  await chrome.windows.update(tab.windowId, { focused: true });
}

async function openRecorder(meetingTabId) {
  if (meetingTabId !== null) {
    try {
      const { windowId, index } = await chrome.tabs.get(meetingTabId);
      return await chrome.tabs.create({
        url: RECORDER_URL,
        windowId,
        index: index + 1,
        openerTabId: meetingTabId,
      });
    } catch {
      // Uma reunião instalada como aplicação está numa janela que não aceita separadores.
    }
  }
  return chrome.tabs.create({ url: RECORDER_URL });
}

async function startRecording(meetingTabId, { title, call = null }) {
  const sessions = await readSessions();
  const current = findByMeeting(sessions, meetingTabId);
  if (isRecording(current)) return focusTab(current.recorderTabId);
  const session = { meetingTabId, title, call, state: "idle" };
  if (["idle", "expired"].includes(current?.state)) {
    sessions[current.recorderTabId] = session;
    await writeSessions(sessions);
    return focusTab(current.recorderTabId, { url: RECORDER_URL });
  }

  const tab = await openRecorder(meetingTabId);
  sessions[tab.id] = session;
  await writeSessions(sessions);
  // É este separador que grava: o browser não o pode descartar para poupar memória.
  await chrome.tabs.update(tab.id, { autoDiscardable: false });
}

// gone: a página da reunião fechou, e não apenas o botão de sair que desapareceu.
async function meetingEnded(meetingTabId, gone) {
  const session = findByMeeting(await readSessions(), meetingTabId);
  if (isRecording(session))
    await tell(session.recorderTabId, { type: "meeting-ended", gone });
}

// Sem página de reunião onde mostrar o aviso, faz piscar a janela do gravador.
async function callAttention(recorderTabId) {
  const { windowId } = await chrome.tabs.update(recorderTabId, {
    active: true,
  });
  await chrome.windows.update(windowId, { drawAttention: true });
}

const handlers = {
  // Quem confirmou o consentimento fê-lo para outra reunião.
  async "meeting-opened"({ call }, tabId) {
    const session = findByMeeting(await readSessions(), tabId);
    if (session?.call && session.call !== call)
      await tell(session.recorderTabId, { type: "meeting-changed" });
  },
  async "meeting-joined"({ platform, call }, tabId) {
    const session = findByMeeting(await readSessions(), tabId);
    const wasRecording = isRecording(session);
    if (wasRecording) {
      const known = call && session.call;
      const continues = await tell(session.recorderTabId, {
        type: "meeting-resumed",
        same: known ? call === session.call : null,
      });
      if (continues) return { suggest: false };
    }
    return {
      suggest: !(await readMuted()).includes(platform),
      stopped: wasRecording,
    };
  },
  "meeting-left": ({ gone }, tabId) => meetingEnded(tabId, gone),
  // O popup indica o separador da reunião, ou null se ela não estiver no browser.
  "start-recording": (message, tabId) =>
    startRecording("tabId" in message ? message.tabId : tabId, message),
  // Pedido pelo próprio gravador ou pela página da reunião.
  async "show-recorder"(_message, tabId) {
    const sessions = await readSessions();
    const recorderTabId = sessions[tabId]
      ? tabId
      : findByMeeting(sessions, tabId)?.recorderTabId;
    if (recorderTabId) await focusTab(recorderTabId);
  },
  async "mute-platform"({ platform }) {
    await chrome.storage.local.set({
      muted: [...new Set([...(await readMuted()), platform])],
    });
  },
  "recorder-hello": async (_message, tabId) => (await readSessions())[tabId],
  // alert: { title, text }, se houver um problema de que é preciso avisar.
  async "recorder-state"({ state, alert }, tabId) {
    const sessions = await readSessions();
    const session = sessions[tabId];
    if (!session) return;
    session.state = state;
    await writeSessions(sessions);
    if (session.meetingTabId !== null)
      await tell(session.meetingTabId, {
        type: "recorder-state",
        state,
        alert,
      });
    else if (alert) await callAttention(tabId);
  },
};

// Um pedido de cada vez, para dois separadores não reescreverem as sessões um do outro.
let queue = Promise.resolve();
function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch((error) => console.error("Grava Já:", error));
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const handler = handlers[message.type];
  if (!handler) return;
  enqueue(() => handler(message, sender.tab?.id)).then(
    (result) => reply(result ?? null),
    () => reply(null),
  );
  return true; // a resposta é assíncrona
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(async () => {
    const sessions = await readSessions();
    if (!sessions[tabId]) return meetingEnded(tabId, true);
    delete sessions[tabId];
    await writeSessions(sessions);
  }).catch(() => {}); // já registado na fila
});
