// Remembers the clip you loaded (in this browser's IndexedDB) so it follows you from
// study to study and survives a reload, along with where you were in it.

const DB = 'drawings';
const STORE = 'clips';
const KEY = 'current';
const TIME_KEY = 'drawings:clipTime';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  }).finally(() => db.close());
}

/** @param {File} file */
export async function saveClip(file) {
  try {
    await tx('readwrite', (s) => s.put({ blob: file, name: file.name, type: file.type }, KEY));
  } catch (e) {
    console.warn('Could not remember the clip:', e);
  }
}

/** @returns {Promise<File|null>} */
export async function loadClip() {
  try {
    const rec = await tx('readonly', (s) => s.get(KEY));
    return rec ? new File([rec.blob], rec.name, { type: rec.type }) : null;
  } catch {
    return null;
  }
}

export async function forgetClip() {
  sessionStorage.removeItem(TIME_KEY);
  try {
    await tx('readwrite', (s) => s.delete(KEY));
  } catch {
    // nothing stored
  }
}

export function saveClipTime(name, time) {
  sessionStorage.setItem(TIME_KEY, JSON.stringify({ name, time }));
}

export function loadClipTime(name) {
  try {
    const t = JSON.parse(sessionStorage.getItem(TIME_KEY));
    return t?.name === name ? t.time : 0;
  } catch {
    return 0;
  }
}
