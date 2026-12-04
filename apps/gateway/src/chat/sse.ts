/**
 * Server-sent events: writing frames, and reading them back off a stream.
 *
 * Kept separate from the relay because the parsing is the part most likely to
 * be subtly wrong, and separating it means it can be tested without a server.
 */

export interface SseFrame {
  event: string;
  data: unknown;
}

/** One frame. The blank line is the delimiter — without it nothing is sent. */
export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * A comment. Clients ignore any line starting with ':', which makes it the
 * standard way to keep an idle connection from being reaped.
 */
export const SSE_HEARTBEAT = ': keep-alive\n\n';

function parseFrame(raw: string): SseFrame | null {
  const event = /^event:\s*(.+)$/m.exec(raw)?.[1]?.trim();
  const data = /^data:\s*([\s\S]+)$/m.exec(raw)?.[1];
  if (!event || data === undefined) return null;

  try {
    return { event, data: JSON.parse(data) };
  } catch {
    // A frame we cannot parse is dropped rather than thrown on. One corrupt
    // frame should not end an answer that is otherwise arriving fine.
    return null;
  }
}

/**
 * Yields frames from an SSE response body.
 *
 * THE IMPORTANT PART: a network chunk is not a frame. One frame can arrive
 * split across two chunks — cut in the middle of its JSON — and two frames
 * can arrive in one. So the buffer is split on the blank-line delimiter and
 * the TAIL IS KEPT, because it may be an incomplete frame whose rest has not
 * arrived yet.
 *
 * Parsing per chunk instead works perfectly until a message is long enough to
 * straddle a chunk boundary, at which point answers start losing words with
 * no error anywhere. The fake AI service's SPLIT_FRAMES marker exists to make
 * that happen on demand.
 */
export async function* readSseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += value;
      const parts = buffer.split('\n\n');
      buffer = parts.pop() ?? ''; // incomplete tail, keep for the next chunk

      for (const part of parts) {
        const frame = parseFrame(part);
        if (frame) yield frame;
      }
    }

    // The stream ended. Anything left in the buffer is a frame that never got
    // its delimiter — emit it if it parses, drop it if it does not.
    const last = parseFrame(buffer);
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}
