import type { PluginListenerHandle } from '@capacitor/core';
import { ROOM_CODE_PATTERN } from '@dama/protocol';
import { ArrowLeft, ArrowRight, CircleNotch, DeviceMobile, Keyboard, WifiHigh } from '@phosphor-icons/react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Button, Card, ui } from '../components/ui.tsx';
import { useMe } from '../lib/queries.ts';
import { joinRoom } from '../room/guest.ts';
import {
  DEFAULT_ROOM_PORT,
  type FoundRoom,
  JOIN_FAILURE_TEXT,
  type JoinFailure,
  LocalRoom,
  quiet,
  ROOMS_AVAILABLE,
} from '../room/native.ts';
import s from './NearbyRooms.module.css';
import p from './pages.module.css';

type Target = { kind: 'found'; room: FoundRoom } | { kind: 'manual' };

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const ADDRESS = new RegExp(`^(?<host>${OCTET}(?:\\.${OCTET}){3})(?::(?<port>\\d{2,5}))?$`);

/** "192.168.0.12" ou "192.168.0.12:5811" → host e porta; o resto é recusado aqui mesmo. */
export function parseRoomAddress(raw: string): { host: string; port: number } | null {
  const m = ADDRESS.exec(raw.trim());
  if (!m) return null;
  const port = m.groups?.['port'] ? Number(m.groups['port']) : DEFAULT_ROOM_PORT;
  return port >= 1024 && port <= 65535 ? { host: m.groups!['host']!, port } : null;
}

/**
 * Entrar numa sala aberta em outro celular da mesma Wi-Fi. As salas aparecem sozinhas (mDNS);
 * se a rede bloquear o anúncio, dá para digitar o endereço que a outra tela mostra.
 */
export function NearbyRooms() {
  const me = useMe();
  const [, navigate] = useLocation();
  const [rooms, setRooms] = useState<FoundRoom[]>([]);
  const [searching, setSearching] = useState(ROOMS_AVAILABLE);
  const [target, setTarget] = useState<Target | null>(null);
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const codeId = useId();
  const addressId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!ROOMS_AVAILABLE) return;
    let alive = true;
    let handles: PluginListenerHandle[] = [];
    quiet(
      (async () => {
        const added = await Promise.all([
          LocalRoom.addListener('roomFound', (room) =>
            setRooms((list) =>
              [...list.filter((r) => r.id !== room.id), room].sort((a, b) => a.name.localeCompare(b.name)),
            ),
          ),
          LocalRoom.addListener('roomLost', ({ id }) => setRooms((list) => list.filter((r) => r.id !== id))),
          LocalRoom.addListener('discoveryFailed', () => setSearching(false)),
        ]);
        if (!alive) {
          for (const h of added) quiet(h.remove(), 'soltar ouvinte');
          return;
        }
        handles = added;
        await LocalRoom.discover().catch(() => setSearching(false));
      })(),
      'procurar salas',
    );
    return () => {
      alive = false;
      for (const h of handles) quiet(h.remove(), 'soltar ouvinte');
      quiet(LocalRoom.stopDiscovery(), 'parar a busca');
    };
  }, []);

  // A sala escolhida sumiu da rede: volta para a lista em vez de tentar um endereço velho.
  useEffect(() => {
    if (target?.kind === 'found' && !rooms.some((r) => r.id === target.room.id) && !joining) setTarget(null);
  }, [rooms, target, joining]);

  const choose = (next: Target) => {
    setTarget(next);
    setError(null);
    requestAnimationFrame(() => codeRef.current?.focus());
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    const clean = code.trim().toUpperCase();
    if (!ROOM_CODE_PATTERN.test(clean)) {
      setError('O código tem 6 letras e números, como K7QX2M.');
      return;
    }
    const where =
      target.kind === 'found'
        ? { host: target.room.host, port: target.room.port }
        : parseRoomAddress(address);
    if (!where) {
      setError('Endereço inválido. Use o que aparece na tela do outro celular, como 192.168.0.12.');
      return;
    }
    setJoining(true);
    setError(null);
    try {
      const session = await joinRoom({ ...where, code: clean, name: me.data?.profile.name ?? 'Convidado' });
      navigate(`/sala-remota/${session.gameId}`);
    } catch (failure) {
      setError(JOIN_FAILURE_TEXT[failure as JoinFailure] ?? JOIN_FAILURE_TEXT.unreachable);
      setJoining(false);
    }
  };

  return (
    <div className={`${p.page} ${s.page}`}>
      <header>
        <Link href="/" className={s.back}>
          <ArrowLeft aria-hidden="true" /> Início
        </Link>
        <h1 className={p.title}>
          Entrar numa <em>sala</em>
        </h1>
        <p className={p.lede}>
          Os dois celulares na mesma Wi-Fi. No outro, toque em Nova partida → Sala → Criar sala neste celular.
        </p>
      </header>

      {!ROOMS_AVAILABLE ? (
        <Card>
          <div className={p.cardBody}>
            <p className="muted">Salas entre celulares funcionam no app Android instalado.</p>
          </div>
        </Card>
      ) : (
        <Card aria-labelledby="salas-perto">
          <div className={p.cardBody}>
            <h2 id="salas-perto" className={p.sectionTitle} style={{ marginBottom: 0 }}>
              <WifiHigh weight="fill" aria-hidden="true" /> Salas por perto
            </h2>

            <ul className={s.rooms} aria-live="polite">
              {rooms.map((room) => (
                <li key={room.id}>
                  <button
                    type="button"
                    className={s.room}
                    aria-pressed={target?.kind === 'found' && target.room.id === room.id}
                    onClick={() => choose({ kind: 'found', room })}
                  >
                    <DeviceMobile weight="duotone" aria-hidden="true" />
                    <span className={s.roomName}>{room.name || 'Dama'}</span>
                    <ArrowRight aria-hidden="true" />
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  className={`${s.room} ${s.manual}`}
                  aria-pressed={target?.kind === 'manual'}
                  onClick={() => choose({ kind: 'manual' })}
                >
                  <Keyboard weight="duotone" aria-hidden="true" />
                  <span className={s.roomName}>Digitar o endereço</span>
                  <ArrowRight aria-hidden="true" />
                </button>
              </li>
            </ul>

            {rooms.length === 0 && (
              <p className={s.searching} role="status">
                {searching ? (
                  <>
                    <CircleNotch className={s.spin} aria-hidden="true" /> Procurando salas nesta Wi-Fi…
                  </>
                ) : (
                  'A busca automática não está disponível nesta rede. Digite o endereço mostrado no outro celular.'
                )}
              </p>
            )}

            {target && (
              <form className={s.form} onSubmit={submit} noValidate>
                {target.kind === 'manual' && (
                  <div className={ui.field}>
                    <label htmlFor={addressId} className={ui.label}>
                      Endereço do outro celular
                    </label>
                    <input
                      id={addressId}
                      className={`${ui.input} mono`}
                      value={address}
                      onChange={(e) => setAddress(e.target.value.slice(0, 21))}
                      placeholder="192.168.0.12"
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                )}
                <div className={ui.field}>
                  <label htmlFor={codeId} className={ui.label}>
                    Código da sala
                    {target.kind === 'found' && <span className={s.for}> · {target.room.name}</span>}
                  </label>
                  <input
                    id={codeId}
                    ref={codeRef}
                    className={`${ui.input} mono ${s.code}`}
                    value={code}
                    onChange={(e) =>
                      setCode(
                        e.target.value
                          .toUpperCase()
                          .replace(/[^A-Z0-9]/g, '')
                          .slice(0, 6),
                      )
                    }
                    placeholder="K7QX2M"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                  />
                </div>
                {error && (
                  <p id={errorId} className={s.error} role="alert">
                    {error}
                  </p>
                )}
                <Button type="submit" variant="primary" size="large" loading={joining} block>
                  Entrar na sala
                </Button>
                <p className={ui.help}>
                  O código não trafega pela rede: o outro celular só confere que você o conhece.
                </p>
              </form>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
