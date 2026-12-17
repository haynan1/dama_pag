import type { Side } from '@dama/protocol';
import { useCallback, useSyncExternalStore } from 'react';

/**
 * Cor das peças de cada lado, escolhida pelo jogador. Existe por legibilidade: a pedra preta some
 * sobre a casa escura em telas fracas ou sob o sol, e quem enxerga pouco contraste precisa trocar.
 *
 * Cada lado é pintado por variáveis CSS em `:root` (`--piece-white-*`, `--piece-black-*`), então
 * todo tabuleiro, miniatura e indicador de vez muda junto, sem rerender. Os padrões repetem
 * `tokens.css`, que vale antes deste módulo carregar: nada pisca na abertura.
 */
export interface PiecePalette {
  readonly id: PaletteId;
  readonly name: string;
  /** Brilho (topo-esquerda) e corpo do gradiente radial. */
  readonly light: string;
  readonly body: string;
  /** Aro gravado no miolo da peça. */
  readonly ring: string;
  /** Sombra interna do miolo: mais funda nas cores escuras. */
  readonly inset: string;
  readonly crown: string;
  readonly crownGlow: string;
}

export type PaletteId = 'marfim' | 'ebano' | 'vermelho' | 'laranja' | 'amarelo' | 'verde' | 'azul' | 'roxo';

// Peças claras: coroa escura com brilho por cima. Peças escuras: coroa de latão com sombra.
const ON_LIGHT = { inset: 'rgb(0 0 0 / 0.1)', crownGlow: 'drop-shadow(0 1px 0 rgb(255 255 255 / 0.4))' };
const ON_DARK = { inset: 'rgb(0 0 0 / 0.5)', crownGlow: 'drop-shadow(0 1px 1px rgb(0 0 0 / 0.6))' };

export const PALETTES: readonly PiecePalette[] = [
  {
    id: 'marfim',
    name: 'Marfim',
    light: '#fbf6ec',
    body: '#d9cfbd',
    ring: 'rgb(120 96 60 / 0.35)',
    crown: '#b8872f',
    ...ON_LIGHT,
  },
  {
    id: 'ebano',
    name: 'Ébano',
    light: '#3a3739',
    body: '#121113',
    ring: 'rgb(255 255 255 / 0.09)',
    crown: '#d6a955',
    ...ON_DARK,
  },
  {
    id: 'vermelho',
    name: 'Vermelho',
    light: '#f2867a',
    body: '#a8231c',
    ring: 'rgb(255 255 255 / 0.16)',
    crown: '#f6d58f',
    ...ON_DARK,
  },
  {
    id: 'laranja',
    name: 'Laranja',
    light: '#ffc08a',
    body: '#e0661a',
    ring: 'rgb(90 36 0 / 0.3)',
    crown: '#7a3208',
    ...ON_LIGHT,
  },
  {
    id: 'amarelo',
    name: 'Amarelo',
    light: '#fff1a8',
    body: '#e9b514',
    ring: 'rgb(110 74 0 / 0.32)',
    crown: '#8a5a06',
    ...ON_LIGHT,
  },
  {
    id: 'verde',
    name: 'Verde',
    light: '#7fe0a8',
    body: '#11804c',
    ring: 'rgb(255 255 255 / 0.16)',
    crown: '#f6d58f',
    ...ON_DARK,
  },
  {
    id: 'azul',
    name: 'Azul',
    light: '#8cc0ff',
    body: '#1d4fb8',
    ring: 'rgb(255 255 255 / 0.16)',
    crown: '#f6d58f',
    ...ON_DARK,
  },
  {
    id: 'roxo',
    name: 'Roxo',
    light: '#caa6ff',
    body: '#5a2db4',
    ring: 'rgb(255 255 255 / 0.16)',
    crown: '#f6d58f',
    ...ON_DARK,
  },
];

const BY_ID = new Map(PALETTES.map((p) => [p.id, p]));

export type PieceColors = Readonly<Record<Side, PaletteId>>;

export const DEFAULT_PIECE_COLORS: PieceColors = { white: 'marfim', black: 'ebano' };

export function palette(id: PaletteId): PiecePalette {
  return BY_ID.get(id)!;
}

/**
 * Escolhe a cor de um lado. Os dois lados nunca ficam iguais: pegar a cor do adversário troca as
 * duas de lugar, em vez de recusar o toque.
 */
export function choose(current: PieceColors, side: Side, id: PaletteId): PieceColors {
  const other: Side = side === 'white' ? 'black' : 'white';
  if (current[side] === id) return current;
  if (current[other] === id) return { [side]: id, [other]: current[side] } as PieceColors;
  return { ...current, [side]: id };
}

/** Lê o valor salvo sem confiar nele: qualquer coisa inválida volta ao padrão. */
export function parse(raw: string | null): PieceColors {
  if (!raw) return DEFAULT_PIECE_COLORS;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return DEFAULT_PIECE_COLORS;
    const { white, black } = value as Record<string, unknown>;
    if (!BY_ID.has(white as PaletteId) || !BY_ID.has(black as PaletteId) || white === black) {
      return DEFAULT_PIECE_COLORS;
    }
    return { white: white as PaletteId, black: black as PaletteId };
  } catch {
    return DEFAULT_PIECE_COLORS;
  }
}

/** Variáveis CSS que pintam um lado. */
export function cssVars(side: Side, p: PiecePalette): Record<string, string> {
  const k = `--piece-${side}`;
  return {
    [`${k}-1`]: p.light,
    [`${k}-2`]: p.body,
    [`${k}-ring`]: p.ring,
    [`${k}-inset`]: p.inset,
    [`${k}-crown`]: p.crown,
    [`${k}-crown-glow`]: p.crownGlow,
  };
}

// --- Estado do aparelho ---------------------------------------------------------------------------

const KEY = 'dama:piece-colors';
const listeners = new Set<() => void>();

function load(): PieceColors {
  try {
    return parse(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_PIECE_COLORS;
  }
}

function paint(colors: PieceColors): void {
  if (typeof document === 'undefined') return;
  const style = document.documentElement.style;
  for (const side of ['white', 'black'] as const) {
    for (const [name, value] of Object.entries(cssVars(side, palette(colors[side])))) {
      style.setProperty(name, value);
    }
  }
}

let current = load();
paint(current);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Outra aba ou janela do mesmo aparelho trocou as cores.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    current = load();
    paint(current);
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function setPieceColors(next: PieceColors): void {
  if (next.white === current.white && next.black === current.black) return;
  current = next;
  paint(current);
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Sem armazenamento: vale só nesta sessão.
  }
  for (const l of listeners) l();
}

/** Cores atuais das peças e a função que escolhe a de um lado. */
export function usePieceColors(): readonly [PieceColors, (side: Side, id: PaletteId) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => current,
    () => DEFAULT_PIECE_COLORS,
  );
  const pick = useCallback((side: Side, id: PaletteId) => setPieceColors(choose(current, side, id)), []);
  return [value, pick] as const;
}
