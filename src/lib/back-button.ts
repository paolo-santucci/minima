/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Android Back (bible §2). Listening takes over the system's behaviour, so the application
 * listens only while it has a layer to close; with none, Back leaves the app as usual.
 */
export type ListenForBack = (handler: () => void) => Promise<{ unregister(): Promise<void> }>;

/** Listens until the returned function is called, also when that happens before the listener exists. */
export function followBackButton(listen: ListenForBack, handler: () => void, onError: (error: unknown) => void): () => void {
  let stopped = false;
  const listener = listen(() => { if (!stopped) handler(); });
  listener.catch(onError);
  return () => {
    if (stopped) return;
    stopped = true;
    listener.then(l => l.unregister(), () => {}).catch(onError);
  };
}
