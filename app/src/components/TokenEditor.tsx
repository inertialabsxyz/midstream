// A dialog to give a shielded token a name, a symbol and decimals.
import { useEffect, useState } from 'react';
import { useTokens } from '../app-state';
import { checkToken, formatUnits, isColor } from '../midnight/tokens';
import { TokenDot } from './format';
import { Button, Field, Input, Modal, Mono, Notice } from './ui';

/**
 * `colorHex`: the token to edit, or '' to add a token by its color.
 * `sample`: a balance in the smallest unit, to show the effect of the decimals.
 */
export function TokenEditor({ colorHex, sample, onClose }: { colorHex: string | null; sample?: bigint; onClose: () => void }) {
  const { info, setToken, removeToken } = useTokens();
  const [color, setColor] = useState('');
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [decimals, setDecimals] = useState('0');

  useEffect(() => {
    if (colorHex === null) return;
    const t = colorHex ? info(colorHex) : undefined;
    setColor(colorHex);
    setName(t?.name ?? '');
    setSymbol(t?.symbol ?? '');
    setDecimals(String(t?.decimals ?? 0));
    // Only when the dialog opens for a token.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colorHex]);

  const adding = colorHex === '';
  const colorOk = isColor(color.trim());
  const dec = Number(decimals);
  const problem = (adding && !colorOk ? 'Paste the token color: 64 hexadecimal characters.' : null) ?? checkToken({ name, symbol, decimals: dec });
  const existing = colorHex ? info(colorHex) : undefined;

  const save = () => {
    if (problem) return;
    setToken({ colorHex: color.trim().toLowerCase(), name: name.trim(), symbol: symbol.trim(), decimals: dec });
    onClose();
  };

  return (
    <Modal open={colorHex !== null} title={adding ? 'Add a token' : existing ? 'Edit token' : 'Name this token'} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {adding ? (
          <Field label="Token color" hint="The 64-character color of the token. The token issuer gives it.">
            <Input className="font-mono text-sm" spellCheck={false} value={color} onChange={(e) => setColor(e.target.value)} />
          </Field>
        ) : (
          <p className="flex items-center gap-2 text-sm text-stone-600">
            <TokenDot colorHex={color} />
            <Mono className="text-xs">{color}</Mono>
          </p>
        )}
        <div className="grid grid-cols-[1fr_8rem] gap-3">
          <Field label="Name">
            <Input autoFocus placeholder="US Dollar test" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Symbol">
            <Input placeholder="USDx" value={symbol} onChange={(e) => setSymbol(e.target.value)} />
          </Field>
        </div>
        <Field
          label="Decimals"
          hint={
            sample !== undefined && Number.isInteger(dec) && dec >= 0 && dec <= 18
              ? `Your balance shows as ${formatUnits(sample, dec)} ${symbol || 'tokens'}.`
              : 'The number of decimal places of the token. Ask the token issuer.'
          }
        >
          <Input type="number" min={0} max={18} value={decimals} onChange={(e) => setDecimals(e.target.value)} />
        </Field>
        <Notice>The name is kept only in this browser. The other party of a vault sees their own name for the token.</Notice>
        {problem && (name || symbol || adding) && <p className="text-sm text-rose-700">{problem}</p>}
        <div className="flex justify-between gap-2">
          <div>
            {existing && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  removeToken(color);
                  onClose();
                }}
              >
                Remove name
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!!problem}>
              Save
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
