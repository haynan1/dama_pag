import { useEffect } from 'react';
import { leaveRoom } from './guest.ts';

let pendingLeave: ReturnType<typeof setTimeout> | null = null;

/**
 * Sai da sala ao deixar a tela da partida — mas só depois de um tique: o StrictMode desmonta e
 * remonta de propósito em desenvolvimento, e a visita não pode cair nesse ensaio.
 */
export function useLeaveOnUnmount(): void {
  useEffect(() => {
    if (pendingLeave) clearTimeout(pendingLeave);
    pendingLeave = null;
    return () => {
      pendingLeave = setTimeout(() => {
        pendingLeave = null;
        leaveRoom();
      }, 0);
    };
  }, []);
}
