// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import jsQR from 'jsqr';
import sharp from 'sharp';

const { listerAppareils } = vi.hoisted(() => ({ listerAppareils: vi.fn() }));
vi.mock('../sync/controleur', () => ({ listerAppareils }));

import InvitationCreee from './InvitationCreee';

const LIEN = `https://tri-courrier-v2.pages.dev/#/inscription/${'0a1b2c3d'.repeat(6)}`;
const ancien = { user_id: 'u1', libelle: 'Léa', autorise_le: 'd1', dernier_acces: '', admin: false, revoque: false, actuel: false };

function afficher(onInscrit = vi.fn()) {
  const invitation = { lien: LIEN, expire_le: new Date(Date.now() + 15 * 60_000).toISOString(), nom: 'Léa', avant: { u1: 'd1' } };
  const rien = () => {};
  render(
    <InvitationCreee invitation={invitation} busy={false} erreur={null} message={null} onCopier={rien}
      onPartager={rien} onRegenerer={rien} onInscrit={onInscrit} onFermer={rien} />,
  );
  return onInscrit;
}
const qr = () => document.querySelector('.invitation-qr svg');
const avancer = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  listerAppareils.mockReset().mockResolvedValue([ancien]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Invitation par QR code', () => {
  it('le QR code, réellement décodé, contient exactement le lien', async () => {
    afficher();
    const svg = qr()!.outerHTML.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
    const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(240);
    expect(jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data).toBe(LIEN);
  });

  it('compte à rebours, puis expiration : QR masqué, nouvelle invitation proposée', async () => {
    vi.useFakeTimers();
    afficher();
    expect(screen.getByRole('timer').textContent).toBe('Valable encore 15:00');
    await avancer(61_000);
    expect(screen.getByRole('timer').textContent).toBe('Valable encore 13:59');
    await avancer(14 * 60_000);
    expect(qr()).toBeNull();
    expect(screen.queryByText('COPIER LE LIEN')).toBeNull();
    expect(screen.getByText('GÉNÉRER UNE NOUVELLE INVITATION')).not.toBeNull();
  });

  it('inscription détectée : succès affiché, QR masqué ; les anciens téléphones ne comptent pas', async () => {
    vi.useFakeTimers();
    const onInscrit = afficher();
    await avancer(5000);
    expect(qr()).not.toBeNull();
    listerAppareils.mockResolvedValue([ancien, { ...ancien, user_id: 'u2', autorise_le: 'd2' }]);
    await avancer(5000);
    expect(screen.getByText('Appareil inscrit avec succès')).not.toBeNull();
    expect(qr()).toBeNull();
    expect(onInscrit).toHaveBeenCalledTimes(1);
  });
});
