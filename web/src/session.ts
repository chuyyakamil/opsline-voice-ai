const STORAGE_KEY = 'opsline.session';

function randomId(): string {
  // crypto.randomUUID is missing on plain http origins
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function loadSessionId(): string {
  // ?session=default opens the console that Twilio phone calls report to
  const fromUrl = new URLSearchParams(window.location.search).get('session');
  if (fromUrl) return fromUrl;
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored) return stored;
    const id = randomId();
    sessionStorage.setItem(STORAGE_KEY, id);
    return id;
  } catch {
    return randomId();
  }
}

const sessionId = loadSessionId();

export function withSession(path: string): string {
  return `${path}?session=${encodeURIComponent(sessionId)}`;
}
