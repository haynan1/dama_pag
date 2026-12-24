import { registerPlugin } from '@capacitor/core';
import { useEffect } from 'react';
import { isNative, TARGET } from './runtime.ts';

interface ScreenPlugin {
  keepAwake(options: { on: boolean }): Promise<void>;
}

const Screen = registerPlugin<ScreenPlugin>('Screen');

/**
 * Mantém a tela acesa enquanto `active`: quem só assiste não toca no aparelho, e ele apagaria no
 * meio da partida. No app, pela janela do Android (ScreenPlugin); no navegador, pela Wake Lock API
 * onde existir. Falhar aqui não atrapalha nada: a tela só segue a regra normal do aparelho.
 */
export function useKeepAwake(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    if (isNative && TARGET === 'app') {
      const set = (on: boolean) => void Screen.keepAwake({ on }).catch(() => {});
      set(true);
      return () => set(false);
    }
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    // O navegador solta a trava quando a aba some; ao voltar, pede de novo.
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (l) => {
          if (done) void l.release();
          else lock = l;
        },
        () => {
          // Negado (bateria baixa, política do navegador): segue sem a trava.
        },
      );
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, [active]);
}
