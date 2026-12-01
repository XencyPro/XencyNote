// XencyNote — Browser Storage Layer
// Primary:  IndexedDB  (supports large workspaces with images)
// Fallback: localStorage (compact workspaces, private-mode browsers)
// Auto-backup: keeps the last successful save as a "recovery" snapshot

const DATABASE_NAME    = 'xencynote-local';
const DATABASE_VERSION = 1;
const STORE_NAME       = 'workspace';
const WORKSPACE_ID     = 'default';
const FALLBACK_KEY     = 'xencynote.workspace.v1';
const RECOVERY_KEY     = 'xencynote.workspace.recovery';
const MAX_LS_SIZE      = 4 * 1024 * 1024; // 4 MB guard for localStorage

let _dbPromise = null;

function openDatabase() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror  = () => {
      _dbPromise = null; // allow retry on next call
      reject(request.error || new Error('Could not open browser storage'));
    };
    request.onblocked = () => {
      _dbPromise = null;
      reject(new Error('IndexedDB is blocked by another tab'));
    };
  });
  return _dbPromise;
}

export async function loadWorkspace() {
  // 1. Try IndexedDB first
  try {
    const db = await openDatabase();
    const record = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(WORKSPACE_ID);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror   = () => reject(req.error || new Error('Could not read storage'));
    });
    if (record?.data) return record.data;
  } catch { /* fall through */ }

  // 2. Try localStorage fallback
  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* fall through */ }

  // 3. Try recovery snapshot
  try {
    const raw = localStorage.getItem(RECOVERY_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* */ }

  return null;
}

export async function saveWorkspace(data) {
  const json = JSON.stringify(data);

  // 1. Save to IndexedDB (primary — no size limit)
  let savedToIDB = false;
  try {
    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ id: WORKSPACE_ID, data, savedAt: new Date().toISOString() });
      tx.oncomplete = resolve;
      tx.onerror    = () => reject(tx.error || new Error('IndexedDB write failed'));
      tx.onabort    = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
    savedToIDB = true;
  } catch (idbError) {
    // IDB failed — fall through to localStorage
    if (!json) throw idbError;
  }

  // 2. Mirror to localStorage if small enough (fast recovery in private mode)
  if (json.length <= MAX_LS_SIZE) {
    try {
      localStorage.setItem(FALLBACK_KEY, json);
    } catch { /* storage quota exceeded — ignore for mirror */ }
  }

  // 3. If IDB also failed, localStorage is the only save — throw if that too fails
  if (!savedToIDB) {
    try {
      localStorage.setItem(FALLBACK_KEY, json);
    } catch (lsError) {
      throw new Error('Could not save workspace: browser storage is full or unavailable.');
    }
  }

  // 4. Write a recovery snapshot (kept separately so a corrupt main save can be recovered)
  try {
    // Only write recovery if the data is small (avoid bloating localStorage)
    if (json.length <= 1.5 * 1024 * 1024) {
      localStorage.setItem(RECOVERY_KEY, json);
    }
  } catch { /* non-critical */ }
}

export async function getStorageEstimate() {
  if (!navigator?.storage?.estimate) return null;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return { usage, quota, percent: quota ? Math.round((usage / quota) * 100) : null };
  } catch { return null; }
}

