import React from 'react';

// Catches render crashes so a broken frame can never blank the game
// silently. Resets whenever the key changes (App keys it by mount).
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[AshenRealm] Render error caught by boundary:', error, info?.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <main
          style={{
            position: 'fixed',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            padding: 24,
            textAlign: 'center',
            background: '#05060a',
            color: '#e8ecf6',
          }}
        >
          <p style={{ fontFamily: 'monospace', color: '#7d92c4', fontSize: '0.85rem', margin: 0 }}>
            exit code 1
          </p>
          <h1 style={{ fontFamily: "'Cinzel', serif", fontSize: '1.7rem', margin: 0 }}>
            THE REALM FALTERED
          </h1>
          <p style={{ color: '#9aa3b8', lineHeight: 1.7, maxWidth: 460, margin: 0 }}>
            A section of the game crashed and was isolated. Reload to try again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              marginTop: 8,
              padding: '10px 22px',
              background: 'transparent',
              border: '1px solid rgba(120, 140, 190, 0.4)',
              borderRadius: 4,
              color: '#a8c0ff',
              cursor: 'pointer',
            }}
          >
            RELOAD
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
