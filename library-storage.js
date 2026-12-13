const DATABASE = 'shuye.book-library';
const STORE = 'library';
const CURRENT = 'current';

function withRecord(db, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    const request = store.get(CURRENT);
    let result, error;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(error ?? tx.error ?? new Error('本地书库事务已中止'));
    request.onsuccess = () => {
      try {
        result = action(request.result, store);
      } catch (cause) {
        error = cause;
        tx.abort();
      }
    };
  });
}

export async function openLibraryStorage() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.onversionchange = () => db.close();

  return {
    read() {
      return withRecord(db, 'readonly', record => record);
    },
    initialize(readLegacy) {
      return withRecord(db, 'readwrite', (record, store) => {
        if (record) return record;
        const legacy = readLegacy();
        if (legacy === null) return;
        const migrated = { revision: 1, data: legacy };
        store.put(migrated, CURRENT);
        return migrated;
      });
    },
    save(data, revision) {
      return withRecord(db, 'readwrite', (current, store) => {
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
