/**
 * What Fox's pages keep in the browser (open queries, layout, chosen
 * connections) when Fox moves to another port.
 *
 * Browsers keep that per address, and the port is part of the address. When
 * the usual port is taken Fox starts on the next one, where the person would
 * find an empty editor. So the saved values are copied to the new address
 * before the first window opens, and back again later.
 *
 * Nothing is asked of whatever program now has the old port: the pages used
 * here are answered by this app, never by the network.
 */
import { type Session, WebContentsView } from 'electron';

/** An address of Fox on this machine. Values are never copied from or to any other. */
export function isFoxOrigin(origin: unknown): origin is string {
  return typeof origin === 'string' && /^http:\/\/localhost:\d{1,5}$/.test(origin);
}

export async function movePageStorage(ses: Session, from: string, to: string): Promise<void> {
  if (from === to || !isFoxOrigin(from) || !isFoxOrigin(to)) return;
  ses.protocol.handle('http', () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }));
  // A page without a window: closing the only window quits the app on Windows and Linux.
  const { webContents: page } = new WebContentsView({
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await page.loadURL(`${from}/`);
    const saved: unknown = await page.executeJavaScript('JSON.stringify(Object.entries(localStorage))');
    // Nothing there: whatever the new address has is all there is.
    if (typeof saved !== 'string' || saved === '[]') return;
    await page.loadURL(`${to}/`);
    // The old address was the last one used, so its values replace what an earlier move left here.
    await page.executeJavaScript(
      `localStorage.clear(); for (const [key, value] of ${saved}) localStorage.setItem(key, value); undefined`
    );
    ses.flushStorageData();
  } finally {
    page.close();
    ses.protocol.unhandle('http');
  }
}
