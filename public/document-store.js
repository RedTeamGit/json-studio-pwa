export function openDocumentStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('json-studio', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('documents');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Document storage is blocked'));
  });
}

export function restoreDocument(database) {
  return new Promise((resolve, reject) => {
    const request = database.transaction('documents').objectStore('documents').get('current');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function saveDocument(database, snapshot) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('documents', 'readwrite');
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore('documents').put(snapshot, 'current');
  });
}
