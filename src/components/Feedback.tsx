export function LoadingPanel({ title, body, compact = false }: { title: string; body: string; compact?: boolean }) {
  return (
    <div className={`state-panel ${compact ? 'is-compact' : ''}`} role="status" aria-live="polite">
      <span className="loading-mark" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <strong>{title}</strong>
      <p>{body}</p>
      {compact ? null : (
        <div className="skeleton" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
      )}
    </div>
  );
}

export function ErrorPanel({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  return (
    <div className="state-panel is-error" role="alert">
      <strong>{title}</strong>
      <p>{message}</p>
      {onRetry ? (
        <button type="button" className="btn btn-secondary" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}
