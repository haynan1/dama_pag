import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PieceColorPicker } from '../src/components/PieceColors.tsx';
import {
  choose,
  DEFAULT_PIECE_COLORS,
  PALETTES,
  parse,
  setPieceColors,
  usePieceColors,
} from '../src/lib/piece-colors.ts';

afterEach(() => {
  cleanup();
  setPieceColors(DEFAULT_PIECE_COLORS);
  localStorage.clear();
});

const checked = (el: HTMLElement) => (el as HTMLInputElement).checked;
const rootVar = (name: string) => document.documentElement.style.getPropertyValue(name);

describe('Cores das peças: regras', () => {
  it('troca a cor de um lado', () => {
    expect(choose(DEFAULT_PIECE_COLORS, 'black', 'azul')).toEqual({ white: 'marfim', black: 'azul' });
  });

  it('pegar a cor do outro lado troca as duas, nunca deixa iguais', () => {
    expect(choose({ white: 'amarelo', black: 'azul' }, 'black', 'amarelo')).toEqual({
      white: 'azul',
      black: 'amarelo',
    });
  });

  it('valor salvo inválido, adulterado ou repetido volta ao padrão', () => {
    for (const raw of [
      null,
      '',
      '{',
      '"azul"',
      'null',
      '{"white":"azul"}',
      '{"white":"rosa","black":"azul"}',
    ]) {
      expect(parse(raw)).toEqual(DEFAULT_PIECE_COLORS);
    }
    expect(parse('{"white":"azul","black":"azul"}')).toEqual(DEFAULT_PIECE_COLORS);
    expect(parse('{"white":"verde","black":"roxo"}')).toEqual({ white: 'verde', black: 'roxo' });
  });

  it('todas as cores têm nome e id únicos', () => {
    expect(new Set(PALETTES.map((p) => p.id)).size).toBe(PALETTES.length);
    expect(new Set(PALETTES.map((p) => p.name)).size).toBe(PALETTES.length);
  });
});

describe('Cores das peças: preferência do aparelho', () => {
  it('pinta o tabuleiro pelas variáveis CSS, persiste e avisa todas as telas', () => {
    const a = renderHook(() => usePieceColors());
    const b = renderHook(() => usePieceColors());
    act(() => a.result.current[1]('black', 'verde'));
    expect(b.result.current[0]).toEqual({ white: 'marfim', black: 'verde' });
    expect(rootVar('--piece-black-2')).toBe('#11804c');
    expect(rootVar('--piece-white-2')).toBe('#d9cfbd');
    expect(JSON.parse(localStorage.getItem('dama:piece-colors')!)).toEqual({
      white: 'marfim',
      black: 'verde',
    });
  });

  it('acompanha a mudança feita em outra aba', () => {
    const { result } = renderHook(() => usePieceColors());
    localStorage.setItem('dama:piece-colors', '{"white":"amarelo","black":"azul"}');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'dama:piece-colors' }));
    });
    expect(result.current[0]).toEqual({ white: 'amarelo', black: 'azul' });
    expect(rootVar('--piece-white-1')).toBe('#fff1a8');
  });
});

describe('Seletor de cores', () => {
  it('escolhe pelo rádio, mostra a troca e restaura o padrão', () => {
    render(<PieceColorPicker />);
    const black = screen.getByRole('group', { name: /Pretas/ });
    const white = screen.getByRole('group', { name: /Brancas/ });
    expect(checked(within(black).getByRole('radio', { name: 'Ébano' }))).toBe(true);
    // A cor das brancas aparece como troca no grupo das pretas.
    expect(checked(within(black).getByRole('radio', { name: 'Marfim, troca com as brancas' }))).toBe(false);

    fireEvent.click(within(black).getByRole('radio', { name: 'Azul' }));
    expect(checked(within(black).getByRole('radio', { name: 'Azul' }))).toBe(true);
    expect(within(white).getByRole('radio', { name: 'Azul, troca com as pretas' })).toBeTruthy();

    fireEvent.click(within(black).getByRole('radio', { name: 'Marfim, troca com as brancas' }));
    expect(checked(within(white).getByRole('radio', { name: 'Azul' }))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão' }));
    expect(checked(within(white).getByRole('radio', { name: /^Marfim/ }))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Restaurar padrão' })).toBeNull();
  });
});
