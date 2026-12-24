import {
  BookOpenText,
  ChartLineUp,
  ClockCounterClockwise,
  Crown,
  MagnifyingGlass,
  Path,
} from '@phosphor-icons/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Link, useLocation } from 'wouter';
import { useFullscreenState } from '../lib/fullscreen.ts';
import { useMe } from '../lib/queries.ts';
import { deviceCampaignUrl } from '../platform/runtime.ts';
import s from './Shell.module.css';

const NAV = [
  {
    href: '/campanha',
    label: 'Campanha',
    icon: Path,
    match: (p: string) => p.startsWith('/campanha'),
  },
  {
    href: '/',
    label: 'Jogar',
    icon: Crown,
    match: (p: string) =>
      p === '/' || p.startsWith('/partida') || p.startsWith('/duelo/') || p.startsWith('/sala'),
  },
  { href: '/estudos', label: 'Estudos', icon: BookOpenText, match: (p: string) => p.startsWith('/estudos') },
  {
    href: '/analise',
    label: 'Análise',
    icon: MagnifyingGlass,
    match: (p: string) => p.startsWith('/analise'),
    // Barra inferior do celular comporta 5 destinos; a análise livre fica no trilho do desktop.
    desktopOnly: true,
  },
  {
    href: '/historico',
    label: 'Histórico',
    icon: ClockCounterClockwise,
    match: (p: string) => p.startsWith('/historico') || p === '/duelos',
  },
  {
    href: '/progresso',
    label: 'Progresso',
    icon: ChartLineUp,
    match: (p: string) => p.startsWith('/progresso'),
  },
] as const;

/**
 * Página do servidor da rede local aberta dentro do app Android: o item "Campanha" volta para a
 * campanha do aparelho em vez de abrir uma segunda aqui. Em todo o resto, rota interna.
 */
const deviceCampaign = deviceCampaignUrl();

export function Shell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const me = useMe();
  const due = me.data?.studiesDue ?? 0;
  const profile = me.data?.profile;
  const mainRef = useRef<HTMLElement>(null);
  const immersive = ['/partida', '/duelo/', '/campanha/fase'].some((path) => location.startsWith(path));
  const fullscreen = useFullscreenState();

  // Foco no conteúdo principal ao trocar de página (leitores de tela).
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: dispara a cada troca de rota.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [location]);

  return (
    <div
      className={`${s.shell} ${immersive ? s.immersive : ''}`}
      data-fullscreen={immersive && fullscreen ? '' : undefined}
    >
      <a className="skip-link" href="#conteudo">
        Pular para o conteúdo
      </a>
      <nav className={s.rail} aria-label="Principal">
        <Link href="/" className={s.brand} aria-label="Dama — início">
          <span className={s.mark} aria-hidden="true" />
          <span className="display">Dama</span>
        </Link>
        <ul className={s.items}>
          {NAV.map((item) => {
            const active = item.match(location);
            const Icon = item.icon;
            return (
              <li key={item.href} className={'desktopOnly' in item ? s.desktopOnly : undefined}>
                {deviceCampaign && item.href === '/campanha' ? (
                  <a href={deviceCampaign} className={s.item}>
                    <Icon weight="regular" aria-hidden="true" />
                    <span>{item.label}</span>
                  </a>
                ) : (
                  <Link href={item.href} className={s.item} aria-current={active ? 'page' : undefined}>
                    <Icon weight={active ? 'fill' : 'regular'} aria-hidden="true" />
                    <span>{item.label}</span>
                    {item.href === '/estudos' && due > 0 && (
                      <span className={s.count}>
                        {due > 99 ? '99+' : due}
                        <span className="visually-hidden"> estudos para revisar</span>
                      </span>
                    )}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
        {profile && (
          <Link href="/progresso" className={s.me}>
            <span className={s.avatar} aria-hidden="true">
              {profile.name.slice(0, 1).toUpperCase()}
            </span>
            <span className={s.meText}>
              <strong>{profile.name}</strong>
              <span>
                Nível {profile.level.level} · <span className="mono">{profile.rating}</span>
              </span>
            </span>
          </Link>
        )}
      </nav>
      <main id="conteudo" ref={mainRef} tabIndex={-1} className={s.main}>
        {children}
      </main>
    </div>
  );
}
