import { AI_LEVELS, VARIANT_IDS, VARIANTS } from '@dama/engine';
import type { MetaView } from '@dama/protocol';
import type { SocketLike } from '../../lib/transport.ts';

/**
 * Página de quem visita a sala pelo navegador (build `--mode room`, servida pelo celular que
 * hospeda). Deste lado não existe servidor Dama: a partida chega pelo WebSocket da sala
 * (room/guest.ts, `BrowserLink`). Só os dados fixos do jogo (`/api/meta`) são respondidos aqui,
 * calculados do próprio motor; qualquer outra rota é 404 — nada vaza para fora da sala.
 */
export type { SocketLike };

const META: MetaView = {
  version: '1.0.0',
  lanUrls: [],
  variants: VARIANT_IDS.map((id) => ({
    id,
    name: VARIANTS[id].name,
    short: VARIANTS[id].short,
    size: VARIANTS[id].size,
  })),
  aiLevels: AI_LEVELS.map((l) => ({ level: l.level, name: l.name, rating: l.rating })),
};

export function serverFetch(path: string, _init: RequestInit): Promise<Response> {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (path === '/api/meta') return Promise.resolve(json(200, META));
  return Promise.resolve(json(404, { error: 'not-found', message: 'Indisponível na página da sala' }));
}

/** Nada é guardado deste lado além do nome e do id do navegador (localStorage). */
export function onStorageReady(listener: (persistent: boolean) => void): void {
  listener(false);
}

export function openSocket(): SocketLike {
  throw new Error('Na página da sala, a partida chega pela conexão da sala');
}
