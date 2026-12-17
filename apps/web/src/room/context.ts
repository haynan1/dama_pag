import { createContext, useContext } from 'react';

/**
 * Onde a partida em tela está sendo vista:
 * - `none`: neste aparelho, a partida é dele (servidor da rede ou embutido);
 * - `app`: visitando uma sala de outro celular pelo app — a partida vai para o seu histórico no fim;
 * - `browser`: visitando pelo navegador (página servida pela própria sala) — sem histórico, sem
 *   prêmios, sem revisão depois: não há servidor seu deste lado.
 */
export type RoomGuest = 'none' | 'app' | 'browser';

export const RoomGuestContext = createContext<RoomGuest>('none');

export function useRoomGuest(): RoomGuest {
  return useContext(RoomGuestContext);
}
