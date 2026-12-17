import type { PluginListenerHandle } from '@capacitor/core';
import type { ServerMessage } from '@dama/protocol';
import { useSyncExternalStore } from 'react';
import { api } from '../lib/api.ts';
import { socket } from '../lib/socket.ts';
import type { RemoteConnection } from '../local/client.ts';
import { LocalRoom, quiet, ROOMS_AVAILABLE } from './native.ts';
import { type Welcome, WIRE_VERSION } from './wire.ts';

/**
 * A sala que ESTE celular hospeda: abre a porta na Wi-Fi (plugin nativo) e liga cada visitante
 * autenticado ao servidor embutido, que arbitra a partida como faria com qualquer jogador.
 *
 * Uma sala por vez, viva enquanto a partida não termina — mesmo fora da tela da partida — e por
 * mais um respiro depois do fim, para o convidado receber o resultado e guardar a partida.
 */

export type HostState =
  | { readonly status: 'idle' }
  | { readonly status: 'opening'; readonly gameId: string }
  | {
      readonly status: 'open';
      readonly gameId: string;
      readonly port: number;
      readonly addresses: readonly string[];
    }
  | { readonly status: 'error'; readonly gameId: string; readonly message: string };

const GRACE_AFTER_FINISH_MS = 90_000;
const IDLE: HostState = { status: 'idle' };

let state: HostState = IDLE;
const listeners = new Set<() => void>();
const peers = new Map<string, RemoteConnection>();
let handles: PluginListenerHandle[] = [];
let generation = 0;
let offGame: (() => void) | null = null;
let graceTimer: ReturnType<typeof setTimeout> | null = null;

function set(next: HostState): void {
  state = next;
  for (const l of listeners) l();
}

function forward(peer: string, message: ServerMessage | Welcome): void {
  quiet(LocalRoom.sendToPeer({ peer, data: JSON.stringify(message) }), 'enviar ao convidado');
}

/** Garante a sala aberta para esta partida (idempotente). */
export function ensureHosting(gameId: string): void {
  if (!ROOMS_AVAILABLE) return;
  if (state.status !== 'idle' && state.status !== 'error' && state.gameId === gameId) return;
  quiet(open(gameId), 'abrir a sala');
}

/**
 * O servidor embutido só existe no build do app. A condição é resolvida no build: nos outros
 * (navegador, página de visita da sala), o servidor, o SQLite e os workers nem entram no pacote.
 */
function embedded(): Promise<typeof import('../local/client.ts')> {
  if (import.meta.env.VITE_TARGET !== 'app') return Promise.reject(new Error('Sala só no app Android'));
  return import('../local/client.ts');
}

async function open(gameId: string): Promise<void> {
  await stopHosting();
  const mine = ++generation;
  set({ status: 'opening', gameId });
  try {
    const [{ code, hostName }, { openRemote }] = await Promise.all([api.hosting(gameId), embedded()]);
    if (mine !== generation) return;
    handles = await Promise.all([
      LocalRoom.addListener('peer', ({ peer, device, name }) => {
        if (mine !== generation) return;
        peers.get(peer)?.close();
        const welcome: Welcome = { type: 'welcome', v: WIRE_VERSION, gameId, hostName };
        forward(peer, welcome);
        const conn = openRemote(
          { gameId, device, name },
          {
            onMessage: (message) => forward(peer, message),
            onRefused: (errorCode, message) => {
              peers.delete(peer);
              forward(peer, { type: 'error', code: errorCode, message });
              // Dá tempo da explicação sair antes de fechar.
              setTimeout(() => quiet(LocalRoom.closePeer({ peer }), 'fechar convidado'), 300);
            },
          },
        );
        peers.set(peer, conn);
      }),
      LocalRoom.addListener('peerMessage', ({ peer, data }) => {
        const conn = peers.get(peer);
        if (!conn) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch (err) {
          if (err instanceof SyntaxError) return;
          throw err;
        }
        conn.send(parsed);
      }),
      LocalRoom.addListener('peerClosed', ({ peer }) => {
        peers.get(peer)?.close();
        peers.delete(peer);
      }),
    ]);
    const { port, addresses } = await LocalRoom.host({ code, hostName });
    if (mine !== generation) return;
    set({ status: 'open', gameId, port, addresses });
    watchForFinish(gameId, mine);
  } catch (err) {
    if (mine !== generation) return;
    await releaseNative();
    set({
      status: 'error',
      gameId,
      message:
        err instanceof Error && err.message ? err.message : 'Não foi possível abrir a sala neste aparelho.',
    });
  }
}

/** Fim da partida (ou sala cancelada): fecha depois de um respiro. */
function watchForFinish(gameId: string, mine: number): void {
  offGame?.();
  const unsubscribe = socket.subscribe(gameId);
  const off = socket.on((msg) => {
    if (msg.type !== 'state' || msg.game.id !== gameId || msg.game.status !== 'finished') return;
    if (graceTimer || mine !== generation) return;
    graceTimer = setTimeout(() => {
      if (mine === generation) quiet(stopHosting(), 'fechar a sala');
    }, GRACE_AFTER_FINISH_MS);
  });
  offGame = () => {
    off();
    unsubscribe();
  };
}

async function releaseNative(): Promise<void> {
  for (const conn of peers.values()) conn.close();
  peers.clear();
  const old = handles;
  handles = [];
  await Promise.all(old.map((h) => h.remove()));
  await LocalRoom.stopHosting().catch(() => undefined);
}

export async function stopHosting(): Promise<void> {
  generation++;
  offGame?.();
  offGame = null;
  if (graceTimer) clearTimeout(graceTimer);
  graceTimer = null;
  if (state.status === 'idle') return;
  set(IDLE);
  await releaseNative();
}

export function useHostState(): HostState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => IDLE,
  );
}
