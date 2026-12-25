import { useState } from 'react';
import { clock } from '../format.ts';
import type { SimulatedCall } from '../useSimulatedCall.ts';
import { PhoneIcon, PhoneOffIcon, VolumeIcon, VolumeMuteIcon } from './Icons.tsx';

interface CallSimulatorPanelProps {
  call: SimulatedCall;
  reply: string;
  gatePending: boolean;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

export function CallSimulatorPanel({ call, reply, gatePending }: CallSimulatorPanelProps) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState('');
  const connected = call.state === 'connected';

  const steps = [
    {
      title: 'Ask what is failing',
      detail: '"What\'s on fire right now?"',
      run: () => call.say("What's on fire right now?"),
    },
    {
      title: 'Interrupt a reply',
      detail: 'Asks for checkout logs, then cuts in about the database',
      run: () => call.sayThenInterrupt('Inspect logs on checkout API', 'Wait, check the database latency first'),
    },
    {
      title: 'Request a rollback',
      detail: '"Roll back checkout API now", then press 1 or 0 above',
      run: () => call.say('Roll back checkout API now'),
    },
  ];

  const extras = [
    { label: 'Deploy diff', text: 'Check the deploy diff for v2.18.4' },
    { label: 'Post status', text: 'Post a status update for checkout API' },
    { label: 'Page on-call', text: 'Page secondary payments on-call' },
  ];

  return (
    <section className="panel min-h-0 p-4 lg:flex-1 lg:overflow-y-auto" aria-labelledby="sim-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="sim-title" className="text-sm font-semibold">
          Call simulator
        </h2>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn w-11 px-0! lg:w-9"
            aria-pressed={call.speech}
            aria-label="Read replies aloud"
            title="Read replies aloud"
            onClick={() => call.setSpeech(!call.speech)}
          >
            {call.speech ? <VolumeIcon className="size-4" /> : <VolumeMuteIcon className="size-4" />}
          </button>
          {connected ? (
            <button type="button" className="btn" onClick={call.hangUp}>
              <PhoneOffIcon className="size-4" />
              Hang up
            </button>
          ) : (
            <button type="button" className="btn" disabled={call.state === 'connecting'} onClick={call.connect}>
              <PhoneIcon className="size-4" />
              Start call
            </button>
          )}
        </div>
      </div>

      <p className="mt-2 line-clamp-2 h-10 text-[13px] leading-5 text-ink-2">
        {call.failed
          ? 'Could not reach the voice server. Check that it is running, then start the call again.'
          : connected
            ? reply ||
              'Connected. Run a step or type a request.'
            : 'No phone needed. Uses the same WebSocket messages as a Twilio call.'}
      </p>

      <ol className="mt-3 space-y-2">
        {steps.map((item, index) => {
          const next = index === step && !gatePending;
          return (
            <li key={item.title}>
              <button
                type="button"
                className={`btn w-full justify-start! py-2 text-left ${next ? 'btn-primary' : ''}`}
                onClick={() => {
                  item.run();
                  setStep(index + 1);
                }}
              >
                <span className="w-4 shrink-0 font-mono tabular-nums">{index + 1}</span>
                <span className="min-w-0">
                  <span className="block">{item.title}</span>
                  <span className={`block text-xs font-normal ${next ? 'text-ground/75' : 'text-ink-2'}`}>
                    {item.detail}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="mt-2 grid grid-cols-3 gap-2">
        {extras.map((item) => (
          <button key={item.label} type="button" className="btn px-1! text-xs!" onClick={() => call.say(item.text)}>
            {item.label}
          </button>
        ))}
      </div>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) return;
          call.say(draft.trim());
          setDraft('');
        }}
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Caller request"
          placeholder="Say something else"
          className="h-11 min-w-0 flex-1 rounded-md border border-line-strong bg-ground px-3 text-base placeholder:text-ink-2 lg:h-9 lg:text-[13px]"
        />
        <button type="submit" className="btn">
          Send
        </button>
        <button type="button" className="btn" disabled={!call.speaking} onClick={() => call.interrupt()}>
          Interrupt
        </button>
      </form>

      <details className="disclosure mt-3 border-t border-line pt-1">
        <summary>Phone keypad</summary>
        <div className="grid grid-cols-3 gap-2 pb-2">
          {KEYS.map((digit) => (
            <button
              key={digit}
              type="button"
              className="btn font-mono"
              disabled={!connected}
              onClick={() => call.press(digit)}
            >
              {digit}
            </button>
          ))}
        </div>
      </details>

      <details className="disclosure border-t border-line pt-1">
        <summary>
          <span className="flex-1">Protocol frames</span>
          <span className="font-mono text-xs tabular-nums">{call.frames.length}</span>
        </summary>
        {call.frames.length === 0 ? (
          <p className="pb-2 text-xs text-ink-2">Frames appear once the call starts.</p>
        ) : (
          <ul className="max-h-56 space-y-2 overflow-y-auto pb-2">
            {call.frames.map((item) => (
              <li key={item.id} className="font-mono text-xs leading-5 break-all">
                <span className="text-ink-2 tabular-nums">
                  {clock(item.at)} {item.dir}
                </span>{' '}
                {JSON.stringify(item.frame)}
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
