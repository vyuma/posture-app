export function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function transactionDone(tx: IDBTransaction, abortMessage = '保存が中断されました'): Promise<void> {
  const completion = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error(abortMessage));
  });
  // A failed request may already have sent the caller down its error path before abort fires.
  void completion.catch(() => {});
  return completion;
}
