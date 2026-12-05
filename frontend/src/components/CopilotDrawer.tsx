import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Bot, Mic, MicOff, Send, ShieldCheck, Volume2, X } from 'lucide-react';
import { queryCopilotAsync } from '../store';
import { Btn, inp } from '../ui';

interface CopilotMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  facts?: string[];
  action?: { label: string; to: string };
}

interface SpeechRecLike {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const QUICK_PROMPTS = [
  'Why is a mission delayed?',
  'Check community budget',
  'Compare A* routes',
  'Review complaints',
];

export function CopilotDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [listening, setListening] = useState(false);
  const [messages, setMessages] = useState<CopilotMessage[]>([
    {
      id: 1,
      role: 'assistant',
      text: 'Hello! I am the read-only SkyRights Copilot. I explain recorded assessments, budgets, GeoFence conflicts, and complaints without inventing statuses or modifying policy.',
      facts: ['All suggestions require explicit human confirmation.'],
    },
  ]);

  if (!open) return null;

  const speechSupported =
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

  const ask = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setQuery('');
    const answer = await queryCopilotAsync(clean);
    setMessages((prev) => [
      ...prev,
      { id: Date.now(), role: 'user', text: clean },
      {
        id: Date.now() + 1,
        role: 'assistant',
        text: answer.summary,
        facts: answer.facts,
        action: answer.suggestedRoute,
      },
    ]);
  };

  const speak = (text: string) => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.02;
      window.speechSynthesis.speak(u);
    }
  };

  const startVoice = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecLike;
      webkitSpeechRecognition?: new () => SpeechRecLike;
    };
    const Rec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Rec) return;
    const rec = new Rec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript ?? '';
      if (transcript) ask(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/20 backdrop-blur-xs">
      <aside
        aria-label="SkyRights AI Voice and Text Copilot"
        className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white/95 shadow-2xl backdrop-blur-md sr-enter"
      >
        <header className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-50 text-sky-700 ring-1 ring-sky-200">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-tech text-sm font-bold uppercase tracking-wider text-slate-900">
                AI Voice Copilot
              </h2>
              <p className="flex items-center gap-1 text-[11px] text-slate-500">
                <ShieldCheck className="h-3 w-3 text-emerald-600" />
                Grounded read-only · Deterministic fallback
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI Copilot"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex flex-wrap gap-1.5 border-b border-slate-100 bg-slate-50/70 px-5 py-3">
          {QUICK_PROMPTS.map((qp) => (
            <button
              key={qp}
              type="button"
              onClick={() => ask(qp)}
              className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700"
            >
              {qp}
            </button>
          ))}
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`rounded-2xl p-3.5 text-sm ${
                m.role === 'user'
                  ? 'ml-8 bg-slate-900 text-white'
                  : 'mr-4 border border-slate-200/80 bg-slate-50/80 text-slate-800'
              }`}
            >
              <p className="leading-relaxed">{m.text}</p>
              {m.facts && m.facts.length > 0 && (
                <ul className="mt-2 space-y-1 border-t border-slate-200/70 pt-2 text-xs text-slate-600">
                  {m.facts.map((f, i) => (
                    <li key={i} className="font-mono-data">
                      • {f}
                    </li>
                  ))}
                </ul>
              )}
              {m.role === 'assistant' && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => speak(m.text)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    Read aloud
                  </button>
                  {m.action && (
                    <Btn
                      compact
                      variant="outline"
                      onClick={() => {
                        navigate(m.action!.to);
                        onClose();
                      }}
                    >
                      {m.action.label}
                      <ArrowRight className="h-3 w-3" />
                    </Btn>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        <form
          className="border-t border-slate-100 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            ask(query);
          }}
        >
          <div className="flex items-center gap-2">
            <input
              className={inp}
              placeholder="Ask about delays, budgets, routes..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {speechSupported && (
              <Btn
                type="button"
                variant={listening ? 'danger' : 'outline'}
                onClick={startVoice}
                aria-label="Voice query"
                title="Voice input"
              >
                {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </Btn>
            )}
            <Btn type="submit" aria-label="Send query">
              <Send className="h-4 w-4" />
            </Btn>
          </div>
          <p className="mt-2 text-[11px] text-slate-400">
            Copilot cannot approve missions, override GeoFences, or issue flight commands.
          </p>
        </form>
      </aside>
    </div>
  );
}
