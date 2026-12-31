// Guarda a gravação no disco, aos pedaços, enquanto ela decorre. Assim não ocupa
// memória e pode ser recuperada se o browser fechar a meio.

const recordings = (() => {
  let opening = null;
  const open = () =>
    (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("grava-ja", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("recordings", { keyPath: "id" });
        request.result
          .createObjectStore("chunks", { autoIncrement: true })
          .createIndex("recording", "recording");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));

  async function run(mode, action) {
    const db = await open();
    const transaction = db.transaction(["recordings", "chunks"], mode);
    const request = action(
      transaction.objectStore("recordings"),
      transaction.objectStore("chunks"),
    );
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  const lockName = (id) => `recording-${id}`;

  return {
    // Marca a gravação como estando em curso até a página que a faz ser fechada.
    // Se o browser falhar, a marca desaparece mas os pedaços ficam.
    hold: (id) =>
      new Promise((resolve, reject) => {
        navigator.locks
          .request(lockName(id), () => {
            resolve();
            return new Promise(() => {});
          })
          .catch(reject);
      }),

    // info: { id, title, type, length }. O id é o instante em que começou e length
    // são os milissegundos gravados até este pedaço.
    append: (info, blob) =>
      run("readwrite", (list, chunks) => {
        list.put(info);
        chunks.add({ recording: info.id, blob });
      }),

    async read({ id, type }) {
      const chunks = await run("readonly", (_list, store) =>
        store.index("recording").getAll(id),
      );
      return new Blob(
        chunks.map(({ blob }) => blob),
        { type },
      );
    },

    remove: (id) =>
      run("readwrite", (list, chunks) => {
        list.delete(id);
        chunks.index("recording").openKeyCursor(id).onsuccess = (event) => {
          const cursor = event.target.result;
          if (!cursor) return;
          chunks.delete(cursor.primaryKey);
          cursor.continue();
        };
      }),

    // A lista é lida antes das marcas: ao contrário, uma gravação que começasse
    // entre as duas leituras parecia interrompida.
    async interrupted() {
      const all = await run("readonly", (list) => list.getAll());
      const { held } = await navigator.locks.query();
      const active = new Set(held.map(({ name }) => name));
      return all.filter(({ id }) => !active.has(lockName(id)));
    },
  };
})();
