// Shared by the installed app and the classic service worker. Persist only
// an opaque account scope and ordering information, never a balance or a key.
(() => {
  let memory;
  let queue = Promise.resolve();

  function accept(previous, next, source) {
    if (source === "logout") return true;
    if (source === "legacy") return !previous;
    if (!next || !/^[a-f0-9]{32}$/.test(next.scope) || typeof next.revision !== "string" ||
        !/^(0|[1-9]\d{0,18})$/.test(next.revision) || !Number.isSafeInteger(next.count) || next.count < 0) return false;
    if (!previous) return true;
    if (previous.scope !== next.scope) return source === "layout";
    return BigInt(next.revision) >= BigInt(previous.revision);
  }

  async function reserve(next, source) {
    const record = source === "logout" ? { signedOut: true } : { scope: next.scope, revision: next.revision };
    try {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("qlv-badge", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("ordering");
        request.onerror = request.onblocked = () => reject(new Error("Storage unavailable"));
        request.onsuccess = () => resolve(request.result);
      });
      try {
        const accepted = await new Promise((resolve, reject) => {
          const tx = db.transaction("ordering", "readwrite");
          const store = tx.objectStore("ordering");
          const request = store.get("current");
          let ok = false;
          request.onsuccess = () => {
            memory = request.result ?? memory;
            ok = accept(memory, next, source);
            if (ok && source !== "legacy") store.put(record, "current");
          };
          tx.oncomplete = () => resolve(ok);
          tx.onabort = () => reject(new Error("Storage unavailable"));
        });
        if (!accepted) return false;
      } finally { db.close(); }
    } catch {
      if (!accept(memory, next, source)) return false;
    }
    if (source !== "legacy") memory = record;
    return true;
  }

  globalThis.qlvBadgeOrder = (next, source, apply) => {
    const run = async () => {
      if (!await reserve(next, source)) return false;
      await apply();
      return true;
    };
    // The OS call must finish before a newer writer can overwrite the icon.
    if (globalThis.navigator?.locks) return globalThis.navigator.locks.request("qlv-badge", run);
    const task = queue.then(run);
    queue = task.catch(() => {});
    return task;
  };
})();
