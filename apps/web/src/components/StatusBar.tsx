import { IS_MOCK } from '@/lib/chatClient';
import { resume } from '@/lib/resume';
import { allCards } from '@/lib/catalog';

/**
 * The bottom chrome: system state on the left, the way in on the right.
 *
 * Everything shown here is true and derived from the content — chunk counts
 * from the real catalog, the content version from the real file. Fabricated
 * telemetry would be the exact failure this whole project is built to avoid.
 */
export function StatusBar({ onAsk }: { onAsk: () => void }) {
  return (
    <div className="statusbar">
      <div className="statusbar-left mono">
        <span className="statusbar-item">
          <span className="statusbar-dot statusbar-dot-live" />
          {IS_MOCK ? 'preview' : 'online'}
        </span>
        <span className="statusbar-sep" />
        <span className="statusbar-item">{allCards.length} indexed</span>
        <span className="statusbar-sep" />
        <span className="statusbar-item">content v{resume.version}</span>
        <span className="statusbar-sep statusbar-hide-sm" />
        <span className="statusbar-item statusbar-hide-sm">contact excluded</span>
      </div>

      <button className="statusbar-ask" onClick={onAsk}>
        <span className="statusbar-ask-mark">◈</span>
        <span className="statusbar-ask-text">Ask anything</span>
        <kbd className="mono">⌘K</kbd>
      </button>
    </div>
  );
}
