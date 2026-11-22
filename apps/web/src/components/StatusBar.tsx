import { IS_MOCK } from '@/lib/chatClient';
import { allCards } from '@/lib/catalog';

/**
 * The bottom chrome.
 *
 * Trimmed to the two facts a visitor benefits from: that the assistant is
 * running, and that contact details were never given to it. The content
 * version was for me, not for them — it is still recorded on every chunk and
 * every ingest run, where it belongs.
 */
export function StatusBar() {
  return (
    <div className="statusbar">
      <div className="statusbar-left mono">
        <span className="statusbar-item">
          <span className="statusbar-dot statusbar-dot-live" />
          {IS_MOCK ? 'assistant · preview' : 'assistant online'}
        </span>
        <span className="statusbar-sep statusbar-hide-sm" />
        <span className="statusbar-item statusbar-hide-sm">
          {allCards.length} things it can tell you about
        </span>
        <span className="statusbar-sep statusbar-hide-sm" />
        <span className="statusbar-item statusbar-hide-sm">contact details excluded</span>
      </div>
    </div>
  );
}
