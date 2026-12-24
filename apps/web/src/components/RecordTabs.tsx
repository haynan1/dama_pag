import { Link } from 'wouter';
import s from './RecordTabs.module.css';

/** Os dois registros, lado a lado mas sem se misturar: as suas partidas e os duelos entre IAs. */
export function RecordTabs({ current }: { current: 'games' | 'duels' }) {
  const tabs = [
    { id: 'games', href: '/historico', label: 'Suas partidas' },
    { id: 'duels', href: '/duelos', label: 'IA contra IA' },
  ] as const;
  return (
    <nav className={s.tabs} aria-label="Registros">
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} className={s.tab} aria-current={t.id === current ? 'page' : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
