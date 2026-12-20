import { formatTime, intentLabel, statusLabel, statusTone } from '../format';
import type { CaseSummary } from '../types';
import { Pill } from './Pill';

export function QueueList({
  cases,
  selectedId,
  onSelect,
  emptyTitle,
  emptyBody
}: {
  cases: CaseSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  emptyTitle: string;
  emptyBody: string;
}) {
  if (cases.length === 0) {
    return (
      <div className="empty-queue">
        <strong>{emptyTitle}</strong>
        <p>{emptyBody}</p>
      </div>
    );
  }
  return (
    <ul className="queue-list">
      {cases.map((item, index) => {
        const selected = selectedId === item.id;
        return (
          <li key={item.id}>
            <button
              type="button"
              className={`queue-item ${selected ? 'is-selected' : ''}`}
              onClick={() => onSelect(item.id)}
              aria-current={selected ? 'true' : undefined}
            >
              <span className="queue-top">
                <span className="queue-index mono">{String(index + 1).padStart(2, '0')}</span>
                <Pill tone={statusTone(item.status, item.approval_state)}>
                  {statusLabel(item.status, item.approval_state)}
                </Pill>
              </span>
              <span className="queue-sender">
                <strong>{item.from_name}</strong>
                <span className="queue-time mono">{formatTime(item.received_at)}</span>
              </span>
              <span className="queue-subject">{item.subject}</span>
              <span className="queue-preview">{item.summary || item.body_preview}</span>
              <span className="queue-meta">
                <span>{item.desk}</span>
                {intentLabel(item.intent) !== item.desk ? <span>{intentLabel(item.intent)}</span> : null}
                {item.model_mode === 'blocked' ? <span>No model call</span> : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
