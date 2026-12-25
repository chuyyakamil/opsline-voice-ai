import { useEffect, useRef, useState } from 'react';
import { XIcon } from './Icons.tsx';

interface TwilioSetupModalProps {
  open: boolean;
  onClose: () => void;
}

interface TwimlPreview {
  webhookUrl: string;
  wsUrl: string;
  twilioAuthEnforced: boolean;
  twiml: string;
}

export function TwilioSetupModal({ open, onClose }: TwilioSetupModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [preview, setPreview] = useState<TwimlPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open) {
      dialog?.close();
      return;
    }
    dialog?.showModal();
    setFailed(false);
    fetch('/api/twiml-preview')
      .then((res) => res.json() as Promise<TwimlPreview>)
      .then(setPreview)
      .catch(() => setFailed(true));
  }, [open]);

  const copyTwiml = async () => {
    if (!preview) return;
    await navigator.clipboard.writeText(preview.twiml);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const placeholder = failed ? 'Could not load. Close and reopen to retry.' : 'Loading';

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      aria-labelledby="setup-title"
      className="m-auto max-h-[90dvh] w-[min(640px,calc(100vw-24px))] overflow-y-auto rounded-lg border border-line-strong bg-panel p-0 text-ink backdrop:bg-black/70"
    >
      <div className="p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 id="setup-title" className="text-base font-semibold">
            Connect a Twilio number
          </h2>
          <button type="button" className="btn w-11 px-0! lg:w-9" aria-label="Close" onClick={onClose}>
            <XIcon className="size-4" />
          </button>
        </div>

        <ol className="mt-4 list-decimal space-y-3 pl-5 text-sm leading-6 marker:text-ink-2">
          <li>
            Expose port 3001 over HTTPS:
            <code className="mt-1 block rounded-md bg-ground px-3 py-2 font-mono text-xs break-all">
              cloudflared tunnel --url http://localhost:3001
            </code>
          </li>
          <li>
            Set <code className="font-mono text-xs">PUBLIC_BASE_URL</code> to the tunnel URL and{' '}
            <code className="font-mono text-xs">TWILIO_AUTH_TOKEN</code> to your auth token in{' '}
            <code className="font-mono text-xs">.env</code>, then restart.
          </li>
          <li>In the Twilio console, set "A call comes in" on your number to the webhook below, method POST.</li>
          <li>
            Open{' '}
            <a className="underline" href="/?session=default">
              the phone call console
            </a>{' '}
            to watch calls to that number. Other tabs each get a private simulator session.
          </li>
        </ol>

        <dl className="mt-5 space-y-3 text-xs">
          <div>
            <dt className="text-ink-2">Voice webhook</dt>
            <dd className="mt-0.5 font-mono break-all">{preview?.webhookUrl ?? placeholder}</dd>
          </div>
          <div>
            <dt className="text-ink-2">ConversationRelay WebSocket</dt>
            <dd className="mt-0.5 font-mono break-all">{preview?.wsUrl ?? placeholder}</dd>
          </div>
          <div>
            <dt className="text-ink-2">Twilio signature check</dt>
            <dd className="mt-0.5">
              {preview ? (preview.twilioAuthEnforced ? 'On' : 'Off, TWILIO_AUTH_TOKEN is not set') : placeholder}
            </dd>
          </div>
        </dl>

        <div className="mt-5 flex items-center justify-between">
          <h3 className="text-xs text-ink-2">TwiML returned by the webhook</h3>
          <button type="button" className="btn" disabled={!preview} onClick={() => void copyTwiml()}>
            {copied ? 'Copied' : 'Copy TwiML'}
          </button>
        </div>
        <pre className="mt-2 overflow-x-auto rounded-md bg-ground p-3 font-mono text-xs leading-5">
          {preview?.twiml ?? placeholder}
        </pre>
      </div>
    </dialog>
  );
}
