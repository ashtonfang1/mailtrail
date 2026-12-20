import { BookIcon, DeskIcon, InboxIcon, LogoMark, RouteIcon } from './components/Icons';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { useHashRoute, type ViewKey } from './hooks/useHashRoute';
import { useTheme } from './hooks/useTheme';
import { DeskView } from './views/DeskView';
import { LiveView } from './views/LiveView';
import { MethodView } from './views/MethodView';
import { PlaybooksView } from './views/PlaybooksView';

interface NavItem {
  key: ViewKey;
  label: string;
  shortLabel: string;
  href: string;
  hint: string;
  Icon: typeof DeskIcon;
}

const NAV: NavItem[] = [
  { key: 'desk', label: 'Desk', shortLabel: 'Desk', href: '#/desk', hint: 'Sandbox queue', Icon: DeskIcon },
  {
    key: 'live',
    label: 'Live inbox',
    shortLabel: 'Live',
    href: '#/live',
    hint: 'Real email, held for approval',
    Icon: InboxIcon
  },
  {
    key: 'playbooks',
    label: 'Playbooks',
    shortLabel: 'Rules',
    href: '#/playbooks',
    hint: 'Rules, shield, tools',
    Icon: BookIcon
  },
  {
    key: 'method',
    label: 'Method',
    shortLabel: 'Method',
    href: '#/method',
    hint: 'Architecture and evaluation',
    Icon: RouteIcon
  }
];

export function App() {
  const { route, navigate } = useHashRoute();
  const { theme, chooseTheme } = useTheme();

  const skipToContent = () => {
    const main = document.getElementById('main-content');
    if (main) main.focus();
  };

  return (
    <div className="app-shell">
      <button type="button" className="skip-link" onClick={skipToContent}>
        Skip to content
      </button>

      <aside className="sidebar" aria-label="Mailtrail workspace">
        <a className="brand" href="#/desk" aria-label="Mailtrail desk">
          <span className="brand-mark">
            <LogoMark size={26} />
          </span>
          <span className="brand-copy">
            <span className="brand-name">Mailtrail</span>
            <span className="brand-tag mono">Accountable agent desk</span>
          </span>
        </a>

        <div className="workspace-chip">
          <span className="workspace-label mono">Workspace</span>
          <strong>Northstar Coffee</strong>
          <span className="workspace-sub">Demo workspace</span>
        </div>

        <nav className="side-nav" aria-label="Primary navigation">
          {NAV.map((item) => {
            const active = route.view === item.key;
            return (
              <a
                key={item.key}
                href={item.href}
                className={`nav-link ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={(event) => {
                  if (route.view === item.key && !route.caseId) event.preventDefault();
                  navigate(item.href);
                }}
              >
                <item.Icon size={18} />
                <span className="nav-copy">
                  <span className="nav-label">{item.label}</span>
                  <span className="nav-hint">{item.hint}</span>
                </span>
              </a>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="theme-block">
            <span className="theme-heading mono">Theme</span>
            <ThemeSwitcher theme={theme} onChoose={chooseTheme} />
          </div>
          <p className="sidebar-note">Live replies wait for a person. Money tools never move money.</p>
        </div>
      </aside>

      <header className="mobile-top">
        <a className="brand" href="#/desk" aria-label="Mailtrail desk">
          <span className="brand-mark">
            <LogoMark size={22} />
          </span>
          <span className="brand-name">Mailtrail</span>
        </a>
        <ThemeSwitcher theme={theme} onChoose={chooseTheme} compact />
      </header>

      <main id="main-content" className="main" tabIndex={-1}>
        {route.view === 'desk' ? <DeskView route={route} /> : null}
        {route.view === 'live' ? <LiveView route={route} /> : null}
        {route.view === 'playbooks' ? <PlaybooksView /> : null}
        {route.view === 'method' ? <MethodView /> : null}
        <footer className="page-foot">
          <span>Mailtrail · The accountable agent desk for your shared inbox.</span>
          <span>
            Northstar Coffee is a fictional demo workspace. Live inbox mail is real and needs human approval before any
            reply.
          </span>
        </footer>
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        {NAV.map((item) => {
          const active = route.view === item.key;
          return (
            <a
              key={item.key}
              href={item.href}
              className={`bottom-link ${active ? 'is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={(event) => {
                if (route.view === item.key && !route.caseId) event.preventDefault();
                navigate(item.href);
              }}
            >
              <item.Icon size={20} />
              <span>{item.shortLabel}</span>
            </a>
          );
        })}
      </nav>
    </div>
  );
}
