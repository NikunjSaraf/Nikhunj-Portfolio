import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Catches a render crash anywhere below it.
 *
 * Without one, React 18 unmounts the entire root when a component throws —
 * the visitor gets a black page with no explanation and no way forward. That
 * happened once here (a stale dev-server module served a component whose
 * props had changed) and the symptom was indistinguishable from the site
 * being down.
 *
 * A portfolio that renders nothing is worse than one that renders badly, so
 * the fallback is deliberately self-sufficient: it needs no state, no data
 * and no network, and it still offers the two links that matter.
 */
interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Kept on the console rather than sent anywhere: there is no error
    // reporting service here, and inventing one would mean shipping a
    // third-party script to every visitor for my convenience.
    console.error('Render failed:', error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="crash">
        <div className="crash-inner">
          <span className="crash-mark">◈</span>
          <h1 className="crash-title">Something broke on this page.</h1>
          <p className="crash-copy">
            That is my fault, not yours. Reloading usually fixes it — if it does not, the links
            below still work.
          </p>

          <div className="crash-actions">
            <button className="crash-btn crash-btn-primary" onClick={() => location.reload()}>
              Reload
            </button>
            <a
              className="crash-btn"
              href="https://linkedin.com/in/nikunj1205"
              target="_blank"
              rel="noreferrer noopener"
            >
              LinkedIn ↗
            </a>
            <a
              className="crash-btn"
              href="https://github.com/NikunjSaraf"
              target="_blank"
              rel="noreferrer noopener"
            >
              GitHub ↗
            </a>
          </div>

          {import.meta.env.DEV && <pre className="crash-detail">{error.message}</pre>}
        </div>
      </div>
    );
  }
}
