import { useEffect, useState } from 'react';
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
  const [preview, setPreview] = useState<TwimlPreview | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch('/api/twiml-preview')
      .then((res) => res.json() as Promise<TwimlPreview>)
      .then((data) => {
        if (active) setPreview(data);
      })
      .catch(() => {
        // Ignore transient errors
      });
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const copyTwiml = () => {
    if (!preview?.twiml) return;
    void navigator.clipboard.writeText(preview.twiml);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-xl border border-white/[0.12] bg-[#0f131a] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div>
            <h2 className="font-mono text-sm font-semibold text-zinc-100">
              Twilio &lt;ConversationRelay&gt; Live Telephony Setup
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Connect any US Twilio Voice number in 3 steps — zero A2P 10DLC required for Voice.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] text-zinc-400 hover:text-zinc-100 transition-colors"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </header>

        <div className="p-4 space-y-4 max-h-[80vh] overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="rounded-lg border border-white/[0.07] bg-[#0a0d12] p-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Voice Webhook (POST)
              </div>
              <div className="mt-1 font-mono text-xs text-sky-300 break-all">
                {preview?.webhookUrl ?? 'Loading...'}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.07] bg-[#0a0d12] p-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                ConversationRelay WS
              </div>
              <div className="mt-1 font-mono text-xs text-emerald-300 break-all">
                {preview?.wsUrl ?? 'Loading...'}
              </div>
            </div>
          </div>

          <ol className="space-y-2 text-xs text-zinc-300 list-decimal list-inside">
            <li>
              Expose port <code className="font-mono text-sky-300">3001</code> via HTTPS tunnel:{' '}
              <code className="font-mono text-zinc-100 bg-white/[0.06] px-1.5 py-0.5 rounded">
                cloudflared tunnel --url http://localhost:3001
              </code>{' '}
              (or <code className="font-mono text-zinc-100 bg-white/[0.06] px-1.5 py-0.5 rounded">ngrok http 3001</code>).
            </li>
            <li>
              Set <code className="font-mono text-sky-300">PUBLIC_BASE_URL=https://your-tunnel-url</code> and optionally{' '}
              <code className="font-mono text-sky-300">TWILIO_AUTH_TOKEN</code> +{' '}
              <code className="font-mono text-sky-300">LLM_API_KEY</code> in <code className="font-mono">.env</code>.
            </li>
            <li>
              In Twilio Console → Phone Numbers → Voice Configuration, set <strong>A call comes in</strong> to{' '}
              <code className="font-mono text-emerald-300">POST https://your-tunnel-url/twilio/voice</code> and dial in!
            </li>
          </ol>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Live Generated TwiML XML
              </span>
              <button
                type="button"
                onClick={copyTwiml}
                className="rounded-md border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 font-mono text-[11px] text-zinc-300 hover:text-white transition-colors"
              >
                {copied ? 'Copied' : 'Copy XML'}
              </button>
            </div>
            <pre className="rounded-lg border border-white/[0.07] bg-[#07090d] p-3 font-mono text-[11px] text-zinc-300 overflow-x-auto leading-relaxed">
              {preview?.twiml ?? 'Loading TwiML...'}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
