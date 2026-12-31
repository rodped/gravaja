// Liga cada reunião ao separador do gravador que foi aberto para ela.

const RECORDER_URL = chrome.runtime.getURL("recorder/recorder.html");

// Sessões: { [recorderTabId]: { meetingTabId | null, title, state } }
// state: "idle" | "recording" | "saved"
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

async function startRecording(meetingTabId, title) {
  const sessions = await readSessions();
  const current = findByMeeting(sessions, meetingTabId);
  if (isRecording(current)) return focusTab(current.recorderTabId);
  if (current?.state === "idle")
    return focusTab(current.recorderTabId, { url: RECORDER_URL });

  const tab = await openRecorder(meetingTabId);
  sessions[tab.id] = { meetingTabId, title, state: "idle" };
  await writeSessions(sessions);
  // É este separador que grava: o browser não o pode descartar para poupar memória.
  await chrome.tabs.update(tab.id, { autoDiscardable: false });
}

// Traz o gravador para a frente se ainda estiver a gravar.
async function meetingEnded(meetingTabId) {
  const session = findByMeeting(await readSessions(), meetingTabId);
  if (!isRecording(session)) return;
  await focusTab(session.recorderTabId);
  await tell(session.recorderTabId, { type: "meeting-ended" });
}

const handlers = {
  async "meeting-joined"({ platform }, tabId) {
    const session = findByMeeting(await readSessions(), tabId);
    if (isRecording(session)) {
      await tell(session.recorderTabId, { type: "meeting-resumed" });
      return { suggest: false };
    }
    return { suggest: !(await readMuted()).includes(platform) };
  },
  "meeting-left": (_message, tabId) => meetingEnded(tabId),
  // O popup indica o separador da reunião, ou null se ela não estiver no browser.
  "start-recording": (message, tabId) =>
    startRecording("tabId" in message ? message.tabId : tabId, message.title),
  async "mute-platform"({ platform }) {
    await chrome.storage.local.set({
      muted: [...new Set([...(await readMuted()), platform])],
    });
  },
  "recorder-hello": async (_message, tabId) => (await readSessions())[tabId],
  async "recorder-state"({ state }, tabId) {
    const sessions = await readSessions();
    const session = sessions[tabId];
    if (!session) return;
    session.state = state;
    await writeSessions(sessions);
    if (session.meetingTabId !== null)
      await tell(session.meetingTabId, { type: "recorder-state", state });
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
    if (!sessions[tabId]) return meetingEnded(tabId);
    delete sessions[tabId];
    await writeSessions(sessions);
  }).catch(() => {}); // já registado na fila
});
