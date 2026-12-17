import type { Side } from '@dama/protocol';
import { ArrowsLeftRight, Check } from '@phosphor-icons/react';
import { type CSSProperties, useId } from 'react';
import { Sheet } from '../campaign/ui/Sheet.tsx';
import {
  DEFAULT_PIECE_COLORS,
  PALETTES,
  palette,
  setPieceColors,
  usePieceColors,
} from '../lib/piece-colors.ts';
import { Piece } from './Board.tsx';
import s from './PieceColors.module.css';
import { Button } from './ui.tsx';

const SIDES: readonly { side: Side; label: string }[] = [
  { side: 'white', label: 'Brancas' },
  { side: 'black', label: 'Pretas' },
];

/**
 * Escolha da cor das peças de cada lado. A prévia fica sobre as casas escuras do próprio tabuleiro,
 * onde a legibilidade realmente se decide. Rádios nativos: setas trocam a cor, leitor de tela
 * anuncia o grupo e a escolha.
 */
export function PieceColorPicker() {
  const [colors, pick] = usePieceColors();
  const name = useId();
  const isDefault =
    colors.white === DEFAULT_PIECE_COLORS.white && colors.black === DEFAULT_PIECE_COLORS.black;

  return (
    <div className={s.picker}>
      <div className={s.stage} aria-hidden="true">
        {[1, 2, -1, -2].map((value) => (
          <div key={value} className={s.stageSquare}>
            <Piece value={value} />
          </div>
        ))}
      </div>

      {SIDES.map(({ side, label }) => {
        const other = SIDES.find((o) => o.side !== side)!;
        const current = palette(colors[side]);
        return (
          <fieldset key={side} className={s.group}>
            <legend className={s.legend}>
              {label}
              <span className={s.current}>{current.name}</span>
            </legend>
            <div className={s.swatches}>
              {PALETTES.map((p) => {
                const checked = colors[side] === p.id;
                const taken = colors[other.side] === p.id;
                return (
                  <label
                    key={p.id}
                    className={s.swatch}
                    title={taken ? `${p.name} — troca com as ${other.label.toLowerCase()}` : p.name}
                    style={{ '--sw1': p.light, '--sw2': p.body } as CSSProperties}
                  >
                    <input
                      type="radio"
                      className={s.radio}
                      name={`${name}-${side}`}
                      value={p.id}
                      checked={checked}
                      onChange={() => pick(side, p.id)}
                      aria-label={taken ? `${p.name}, troca com as ${other.label.toLowerCase()}` : p.name}
                    />
                    <span className={s.dot} data-tone={isLight(p.light) ? 'light' : 'dark'}>
                      {checked && <Check weight="bold" aria-hidden="true" />}
                      {!checked && taken && <ArrowsLeftRight weight="bold" aria-hidden="true" />}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        );
      })}

      <p className={s.note}>
        As duas cores nunca ficam iguais: escolher a cor do outro lado troca as duas.
        {!isDefault && (
          <Button variant="ghost" size="small" onClick={() => setPieceColors(DEFAULT_PIECE_COLORS)}>
            Restaurar padrão
          </Button>
        )}
      </p>
    </div>
  );
}

/** Ícone por cima da amostra: escuro nas cores claras, claro nas escuras. */
function isLight(hex: string): boolean {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150;
}

export function PieceColorsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const title = useId();
  return (
    <Sheet open={open} onClose={onClose} labelledBy={title}>
      <p className="eyebrow">Tabuleiro</p>
      <h2 id={title} className={s.title}>
        Cores das peças
      </h2>
      <PieceColorPicker />
    </Sheet>
  );
}
