import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { demarrerPlanificateur } from './planificateur';

/** Déclencheurs automatiques (sans dépendre d'une tâche de fond). */

function cible() {
  const t = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  t.visibilityState = 'visible';
  return t;
}

let fenetre: ReturnType<typeof cible>;
let doc: ReturnType<typeof cible>;
let moteur: {
  synchroniser: ReturnType<typeof vi.fn<() => Promise<void>>>;
  signalerModificationLocale: ReturnType<typeof vi.fn<() => void>>;
};
let modifier: () => void;
let arreter: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  fenetre = cible();
  doc = cible();
  moteur = {
    synchroniser: vi.fn<() => Promise<void>>(async () => {}),
    signalerModificationLocale: vi.fn<() => void>(),
  };
  arreter = demarrerPlanificateur(moteur, {
    fenetre,
    document: doc,
    abonnerModifications: (e) => {
      modifier = e;
      return () => {};
    },
    intervalleMs: 60_000,
    delaiApresModificationMs: 1_500,
  });
});

afterEach(() => {
  arreter();
  vi.useRealTimers();
});

describe('Planificateur de synchronisation', () => {
  it('démarrage', () => {
    expect(moteur.synchroniser).toHaveBeenCalledTimes(1);
  });

  it('retour au premier plan, retour du réseau', () => {
    doc.dispatchEvent(new Event('visibilitychange'));
    fenetre.dispatchEvent(new Event('online'));
    fenetre.dispatchEvent(new Event('pageshow'));
    expect(moteur.synchroniser).toHaveBeenCalledTimes(4);
  });

  it('modification locale : rafale regroupée en une seule synchronisation', () => {
    modifier();
    modifier();
    modifier();
    expect(moteur.signalerModificationLocale).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1_499);
    expect(moteur.synchroniser).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(moteur.synchroniser).toHaveBeenCalledTimes(2);
  });

  it('intervalle régulier uniquement quand l’application est visible', () => {
    vi.advanceTimersByTime(60_000);
    expect(moteur.synchroniser).toHaveBeenCalledTimes(2);
    doc.visibilityState = 'hidden';
    vi.advanceTimersByTime(180_000);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(moteur.synchroniser).toHaveBeenCalledTimes(2);
  });

  it('arrêt : plus aucun déclenchement', () => {
    arreter();
    fenetre.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(600_000);
    expect(moteur.synchroniser).toHaveBeenCalledTimes(1);
  });
});
