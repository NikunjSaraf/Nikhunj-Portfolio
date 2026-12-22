import type { ChatResponse } from '@portfolio/contracts';
import { answer } from './mockChat';

/**
 * The chat transport.
 *
 * Two implementations behind one interface. Which one runs is decided by
 * whether `VITE_API_BASE_URL` is set, so the UI never knows the difference and
 * swapping in the real backend requires no component changes.
 */

export interface StreamHandlers {
  onSources?: (r: Pick<ChatResponse, 'tier' | 'citations'>) => void;
  onToken: (text: string) => void;
  onDone: (r: ChatResponse) => void;
  onError: (message: string) => void;
}

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '';
export const IS_MOCK = API_BASE_URL === '';

/** Rough per-token pacing for the mock, so streaming looks like streaming. */
const TOKEN_MS = 16;

function streamMock(message: string, handlers: StreamHandlers, signal: AbortSignal): void {
  // Retrieval latency, so the "searching" state is visible rather than a flash.
  const thinking = window.setTimeout(async () => {
    if (signal.aborted) return;
    const result = await answer(message);
    handlers.onSources?.({ tier: result.tier, citations: result.citations });

    // Stream by word, keeping the whitespace, as a real tokeniser would.
    const parts = result.answer.match(/\S+\s*/g) ?? [result.answer];
    let i = 0;
    const tick = window.setInterval(() => {
      if (signal.aborted) {
        window.clearInterval(tick);
        return;
      }
      if (i >= parts.length) {
        window.clearInterval(tick);
        handlers.onDone(result);
        return;
      }
      handlers.onToken(parts[i]!);
      i += 1;
    }, TOKEN_MS);

    signal.addEventListener('abort', () => window.clearInterval(tick), { once: true });
  }, 420);

  signal.addEventListener('abort', () => window.clearTimeout(thinking), { once: true });
}

async function streamReal(
  message: string,
  sessionId: string,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  const started = performance.now();
  try {
    const res = await fetch(`${API_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ message, sessionId }),
      signal,
    });

    if (!res.ok || !res.body) {
      handlers.onError(
        res.status === 429
          ? 'Too many questions just now — give it a moment and try again.'
          : 'The assistant is unavailable right now.',
      );
      return;
    }

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let text = '';
    let tier: ChatResponse['tier'] = 'llm';
    let citations: ChatResponse['citations'] = [];

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;

      // SSE frames are separated by a blank line.
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const event = /^event:\s*(.+)$/m.exec(frame)?.[1]?.trim();
        const dataLine = /^data:\s*([\s\S]+)$/m.exec(frame)?.[1];
        if (!event || !dataLine) continue;
        const data = JSON.parse(dataLine);

        if (event === 'sources') {
          tier = data.tier;
          citations = data.citations ?? [];
          handlers.onSources?.({ tier, citations });
        } else if (event === 'token') {
          text += data.text;
          handlers.onToken(data.text);
        } else if (event === 'done') {
          handlers.onDone({
            tier: data.tier ?? tier,
            answer: data.answer ?? text,
            citations: data.citations ?? citations,
            latencyMs: data.latencyMs ?? Math.round(performance.now() - started),
            model: data.model,
          });
          return;
        } else if (event === 'error') {
          handlers.onError(data.message ?? 'Something went wrong.');
          return;
        }
      }
    }

    // The stream ended without a terminal event. Whatever arrived is still
    // worth showing — a visitor should never be left with a blank bubble.
    handlers.onDone({
      tier,
      answer: text,
      citations,
      latencyMs: Math.round(performance.now() - started),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    handlers.onError('Could not reach the assistant.');
  }
}

export function sendMessage(
  message: string,
  sessionId: string,
  handlers: StreamHandlers,
): () => void {
  const controller = new AbortController();
  if (IS_MOCK) {
    streamMock(message, handlers, controller.signal);
  } else {
    void streamReal(message, sessionId, handlers, controller.signal);
  }
  return () => controller.abort();
}

export function newSessionId(): string {
  return crypto.randomUUID();
}
