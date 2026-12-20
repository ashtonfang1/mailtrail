import { useCallback, useEffect, useState } from 'react';

export type ViewKey = 'desk' | 'live' | 'playbooks' | 'method';

export interface Route {
  view: ViewKey;
  caseId: string | null;
}

const VIEWS: ViewKey[] = ['desk', 'live', 'playbooks', 'method'];

function parseHash(hash: string): Route {
  const clean = String(hash ?? '').replace(/^#\/?/, '');
  const [first, second] = clean.split('/').filter(Boolean);
  const view = VIEWS.includes(first as ViewKey) ? (first as ViewKey) : 'desk';
  const caseId = second && /^[a-z0-9][a-z0-9-]{1,120}$/i.test(second) ? second : null;
  return { view, caseId };
}

export function useHashRoute() {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    if (!window.location.hash) window.history.replaceState(null, '', '#/desk');
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const navigate = useCallback((to: string) => {
    const next = to.startsWith('#') ? to : `#/${to.replace(/^\/+/, '')}`;
    if (window.location.hash === next) return;
    window.location.hash = next;
  }, []);

  return { route, navigate };
}
