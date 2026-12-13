const DATABASE = 'shuye.book-library';
const STORE = 'library';
const CURRENT = 'current';
const TIMEOUT = 10000;

function withRecord(db, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    const request = store.get(CURRENT);
    let result, error;
    const timer = setTimeout(() => {
      error = Object.assign(new Error('本地保存超时，请保持页面在前台并重试。'), { code: 'storage_timeout' });
      try { tx.abort(); } catch {}
      reject(error);
    }, TIMEOUT);
    tx.oncomplete = () => { clearTimeout(timer); resolve(result); };
    tx.onabort = () => {
      clearTimeout(timer);
      reject(error ?? tx.error ?? new Error('本地书库事务已中止，请重试。'));
    };
    request.onsuccess = () => {
      try {
        result = action(request.result, store);
        if (mode === 'readwrite' && typeof tx.commit === 'function') tx.commit();
      } catch (cause) {
        error = cause;
        tx.abort();
      }
    };
  });
}

async function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(Object.assign(new Error('本地书库连接超时，请关闭其他书库标签页后重试。'), { code: 'storage_timeout' }));
    }, TIMEOUT);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) { request.result.close(); return; }
      resolve(request.result);
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
  });
}

async function useRecord(mode, action) {
  const db = await openDatabase();
  db.onversionchange = () => db.close();
  try {
    return await withRecord(db, mode, action);
  } finally {
    db.close();
  }
}

export async function openLibraryStorage() {
  return {
    read() {
      return useRecord('readonly', record => record);
    },
    initialize(readLegacy) {
      return useRecord('readwrite', (record, store) => {
        if (record) return record;
        const legacy = readLegacy();
        if (legacy === null) return;
        const migrated = { revision: 1, data: legacy };
        store.put(migrated, CURRENT);
        return migrated;
      });
    },
    save(data, revision) {
      return useRecord('readwrite', (current, store) => {
        if ((current?.revision ?? 0) !== revision) {
          throw Object.assign(new Error('另一个标签页已修改书库，请重试。'), { code: 'library_changed' });
        }
        const updated = { revision: revision + 1, data };
        store.put(updated, CURRENT);
        return updated;
      });
    }
  };
}
