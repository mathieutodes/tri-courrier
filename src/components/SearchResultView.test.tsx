// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import SearchResultView from './SearchResultView';
import type { Person } from '../types/person';

// La suppression n'est plus proposée au facteur : on vérifie qu'elle n'est
// JAMAIS appelée depuis cet écran.
const { mockDeletePersonSynced, mockDefinirRfx } = vi.hoisted(() => ({
  mockDeletePersonSynced: vi.fn(async () => {}),
  mockDefinirRfx: vi.fn(async (_t: string, _id: string, _rfx: boolean) => ({}) as Person),
}));

vi.mock('../db/personStore', () => ({
  deletePersonSynced: mockDeletePersonSynced,
  definirRfxSynced: mockDefinirRfx,

  // Plan des boîtes : destinataires non chargés -> aucun plan affiché.
  usePersonsState: () => ({ tourneeId: null, persons: [], statut: 'chargement', erreur: null }),
}));

function person(overrides: Partial<Person>): Person {
  return {
    id: 'p1',
    tourneeId: 'T1',
    nom: 'DUPONT',
    prenom: 'Jean',
    adresse: '12 Rue Victor Hugo',
    numeroRue: 12,
    rueId: 'r1',
    colonne: null,
    panneau: null,
    logement: null,
    reexpedition: false,
    remarque: null,
    ...overrides,
  };
}

beforeEach(() => {
  mockDeletePersonSynced.mockClear();
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('SearchResultView', () => {
  it('cas 1 — colonne uniquement : COLONNE affichée, pas de PANNEAU', () => {
    render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
    expect(screen.getByText('COLONNE')).not.toBeNull();
    expect(screen.getByText('5')).not.toBeNull();
    expect(screen.queryByText('PANNEAU')).toBeNull();
    expect(screen.queryByText('LOGEMENT')).toBeNull();
  });

  it('cas 2 — panneau + colonne : les deux affichés, même structure de figure', () => {
    render(
      <SearchResultView person={person({ colonne: 5, panneau: 2 })} onNewSearch={() => {}} />,
    );
    expect(screen.getByText('PANNEAU')).not.toBeNull();
    expect(screen.getByText('COLONNE')).not.toBeNull();
    expect(screen.getByText('2')).not.toBeNull();
    expect(screen.getByText('5')).not.toBeNull();

    // Couleur de colonne utilisée comme accent.
    const card = document.querySelector('.result-card') as HTMLElement;
    expect(card.style.getPropertyValue('--card-accent')).not.toBe('');
  });

  it('11. cas 3 — panneau + logement : LOGEMENT affiché, jamais COLONNE, aucune couleur inventée', () => {
    render(
      <SearchResultView
        person={person({ colonne: null, panneau: 2, logement: '314' })}
        onNewSearch={() => {}}
      />,
    );
    expect(screen.getByText('PANNEAU')).not.toBeNull();
    expect(screen.getByText('LOGEMENT')).not.toBeNull();
    expect(screen.getByText('2')).not.toBeNull();
    expect(screen.getByText('314')).not.toBeNull();
    expect(screen.queryByText('COLONNE')).toBeNull();

    // Pas de colonne -> pas de couleur de colonne injectée (style neutre).
    const card = document.querySelector('.result-card') as HTMLElement;
    expect(card.style.getPropertyValue('--card-accent')).toBe('');
  });

  it('sans panneau ni colonne, un logement seul reste affiché (défensif, ne casse jamais l’écran)', () => {
    render(
      <SearchResultView
        person={person({ colonne: null, panneau: null, logement: '314' })}
        onNewSearch={() => {}}
      />,
    );
    expect(screen.getByText('LOGEMENT')).not.toBeNull();
    expect(screen.getByText('314')).not.toBeNull();
  });

  it.each([null, 'G'])('colonne + logement (panneau %s) : le logement reste affiché', (panneau) => {
    render(<SearchResultView person={person({ colonne: 5, panneau, logement: 'A12' })} onNewSearch={() => {}} />);
    expect([...document.querySelectorAll('.rfig')].map((x) => x.textContent)).toEqual([
      ...(panneau ? ['PANNEAUG'] : []),
      'COLONNE5',
      'LOGEMENTA12',
    ]);
  });

  it('aucun emplacement : indiqué clairement, fiche utilisable', () => {
    render(<SearchResultView person={person({ colonne: null, panneau: null, logement: null })} onNewSearch={() => {}} />);
    expect(screen.getByText('EMPLACEMENT NON RENSEIGNÉ')).not.toBeNull();
  });

  it('affiche le nom complet et la navigation "‹ Recherche" en haut', () => {
    render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
    expect(screen.getByText('DUPONT Jean')).not.toBeNull();
    // Le retour "‹ Recherche" en haut à gauche est conservé en V2.
    expect(screen.getByRole('button', { name: /^recherche$/i })).not.toBeNull();
  });

  it('le bouton "‹ Recherche" déclenche exactement `onNewSearch` (même action que l’ancien bouton)', () => {
    const onNewSearch = vi.fn();
    render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={onNewSearch} />);
    fireEvent.click(screen.getByRole('button', { name: /^recherche$/i }));
    expect(onNewSearch).toHaveBeenCalledTimes(1);
  });

  describe('bouton NOUVELLE RECHERCHE (V2)', () => {
    it('est affiché une seule fois, juste après APPORTER UNE PRÉCISION', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      const buttons = screen.getAllByRole('button', { name: /nouvelle recherche/i });
      expect(buttons).toHaveLength(1);
      const precision = screen.getByRole('button', { name: /apporter une précision/i });
      expect(precision.nextElementSibling).toBe(buttons[0]);
    });

    it('reprend exactement les mêmes classes (style, dimensions, largeur) que APPORTER UNE PRÉCISION', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      const nouvelle = screen.getByRole('button', { name: /nouvelle recherche/i });
      const precision = screen.getByRole('button', { name: /apporter une précision/i });
      expect(nouvelle.className).toBe(precision.className);
      expect(nouvelle.className).toContain('result-secondary');
      expect(nouvelle.getAttribute('type')).toBe('button');
    });

    it('déclenche exactement `onNewSearch`, une seule fois, sans navigation vers la fiche', () => {
      const onNewSearch = vi.fn();
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={onNewSearch} />);
      fireEvent.click(screen.getByRole('button', { name: /nouvelle recherche/i }));
      expect(onNewSearch).toHaveBeenCalledTimes(1);
      expect(window.location.hash).toBe('');
      expect(mockDeletePersonSynced).not.toHaveBeenCalled();
    });

    it('conserve le bouton retour "‹ Recherche" en haut à gauche', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      const back = screen.getByRole('button', { name: /^recherche$/i });
      expect(back.className).toContain('result-nav-back');
      expect(back.closest('.result-topbar')).not.toBeNull();
    });

    it('est présent quel que soit le type de fiche (colonne, panneau + logement, réexpédition, remarque)', () => {
      render(
        <SearchResultView
          person={person({ panneau: 2, logement: '314', reexpedition: true, remarque: 'Chien' })}
          onNewSearch={() => {}}
        />,
      );
      expect(screen.getByRole('button', { name: /nouvelle recherche/i })).not.toBeNull();
    });
  });

  it('reexpedition === true : affiche le bandeau d’avertissement', () => {
    render(
      <SearchResultView
        person={person({ colonne: 5, reexpedition: true })}
        onNewSearch={() => {}}
      />,
    );
    expect(screen.getByText('RÉEXPÉDITION')).not.toBeNull();
    expect(screen.getByText('Vérifiez vos ordres de réexpédition actifs')).not.toBeNull();
    // Le résultat panneau/colonne/logement reste parfaitement visible.
    expect(screen.getByText('COLONNE')).not.toBeNull();
    expect(screen.getByText('5')).not.toBeNull();
  });

  it('reexpedition === false : aucun bandeau affiché', () => {
    render(
      <SearchResultView
        person={person({ colonne: 5, reexpedition: false })}
        onNewSearch={() => {}}
      />,
    );
    expect(screen.queryByText('RÉEXPÉDITION')).toBeNull();
  });

  it('remarque absente : aucun bloc REMARQUE affiché', () => {
    render(
      <SearchResultView person={person({ colonne: 5, remarque: null })} onNewSearch={() => {}} />,
    );
    expect(screen.queryByText('REMARQUE')).toBeNull();
  });

  it('remarque vide (chaîne blanche) : aucun bloc REMARQUE affiché', () => {
    render(
      <SearchResultView person={person({ colonne: 5, remarque: '   ' })} onNewSearch={() => {}} />,
    );
    expect(screen.queryByText('REMARQUE')).toBeNull();
  });

  it('remarque présente : bloc REMARQUE affiché sous le panneau/colonne/logement', () => {
    render(
      <SearchResultView
        person={person({ colonne: 5, remarque: 'Boîte au nom de MARTIN' })}
        onNewSearch={() => {}}
      />,
    );
    expect(screen.getByText('REMARQUE')).not.toBeNull();
    expect(screen.getByText('Boîte au nom de MARTIN')).not.toBeNull();
    // Le résultat principal reste visible.
    expect(screen.getByText('COLONNE')).not.toBeNull();
    expect(screen.getByText('5')).not.toBeNull();
  });

  it('réexpédition + remarque : les deux sont affichés en même temps', () => {
    render(
      <SearchResultView
        person={person({ colonne: 5, reexpedition: true, remarque: 'BAL derrière la porte' })}
        onNewSearch={() => {}}
      />,
    );
    expect(screen.getByText('RÉEXPÉDITION')).not.toBeNull();
    expect(screen.getByText('REMARQUE')).not.toBeNull();
    expect(screen.getByText('BAL derrière la porte')).not.toBeNull();
  });

  it('le bouton APPORTER UNE PRÉCISION est toujours disponible, même sans remarque', () => {
    render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
    expect(
      screen.getByRole('button', { name: /apporter une précision/i }),
    ).not.toBeNull();
  });

  it('APPORTER UNE PRÉCISION cible le bon ID (navigation par ID stable, pas par nom)', () => {
    render(
      <SearchResultView person={person({ id: 'person-42', colonne: 5 })} onNewSearch={() => {}} />,
    );
    screen.getByRole('button', { name: /apporter une précision/i }).click();
    expect(window.location.hash).toBe('#/fiche/person-42');
  });

  describe('adresse complète sous le nom', () => {
    it("affiche person.adresse du bon destinataire, directement sous NOM Prénom", () => {
      render(
        <SearchResultView
          person={person({ adresse: '35 Rue Claude Kogan', colonne: 5 })}
          onNewSearch={() => {}}
        />,
      );
      expect(screen.getByText('35 Rue Claude Kogan')).not.toBeNull();
    });

    it('adresse longue : affichée intégralement, sans troncature', () => {
      const longue = '128 bis Avenue Maréchal Juin, Résidence Les Terrasses du Parc';
      render(
        <SearchResultView person={person({ adresse: longue, colonne: 5 })} onNewSearch={() => {}} />,
      );
      expect(screen.getByText(longue)).not.toBeNull();
    });

    it('ordre : NOM puis adresse, avant le bandeau réexpédition et la carte principale', () => {
      render(
        <SearchResultView
          person={person({ adresse: '35 Rue Claude Kogan', colonne: 5, reexpedition: true })}
          onNewSearch={() => {}}
        />,
      );
      const container = document.querySelector('.result') as HTMLElement;
      const text = container.textContent ?? '';
      const iName = text.indexOf('DUPONT Jean');
      const iAddress = text.indexOf('35 Rue Claude Kogan');
      const iReexpedition = text.indexOf('RÉEXPÉDITION');
      const iCard = text.indexOf('COLONNE');
      expect(iName).toBeGreaterThanOrEqual(0);
      expect(iName).toBeLessThan(iAddress);
      expect(iAddress).toBeLessThan(iReexpedition);
      expect(iAddress).toBeLessThan(iCard);
    });

    it('adresse + COLONNE : les deux informations coexistent, la carte reste visible', () => {
      render(
        <SearchResultView
          person={person({ adresse: '35 Rue Claude Kogan', colonne: 4 })}
          onNewSearch={() => {}}
        />,
      );
      expect(screen.getByText('35 Rue Claude Kogan')).not.toBeNull();
      expect(screen.getByText('COLONNE')).not.toBeNull();
      expect(screen.getByText('4')).not.toBeNull();
    });

    it('adresse + PANNEAU + LOGEMENT 8407 : les deux informations coexistent', () => {
      render(
        <SearchResultView
          person={person({
            adresse: '35 Rue Claude Kogan',
            colonne: null,
            panneau: 7,
            logement: '8407',
          })}
          onNewSearch={() => {}}
        />,
      );
      expect(screen.getByText('35 Rue Claude Kogan')).not.toBeNull();
      expect(screen.getByText('PANNEAU')).not.toBeNull();
      expect(screen.getByText('LOGEMENT')).not.toBeNull();
      expect(screen.getByText('8407')).not.toBeNull();
    });

    it('adresse + réexpédition + remarque : toutes les informations sont affichées ensemble', () => {
      render(
        <SearchResultView
          person={person({
            adresse: '35 Rue Claude Kogan',
            colonne: 5,
            reexpedition: true,
            remarque: 'Boîte derrière la porte',
          })}
          onNewSearch={() => {}}
        />,
      );
      expect(screen.getByText('35 Rue Claude Kogan')).not.toBeNull();
      expect(screen.getByText('RÉEXPÉDITION')).not.toBeNull();
      expect(screen.getByText('REMARQUE')).not.toBeNull();
      expect(screen.getByText('Boîte derrière la porte')).not.toBeNull();
    });

    it('deux destinataires homonymes : chacun affiche sa propre adresse', () => {
      const { unmount } = render(
        <SearchResultView
          person={person({ id: 'p1', adresse: '12 Rue Victor Hugo', colonne: 5 })}
          onNewSearch={() => {}}
        />,
      );
      expect(screen.getByText('12 Rue Victor Hugo')).not.toBeNull();
      unmount();

      render(
        <SearchResultView
          person={person({ id: 'p2', adresse: '4 Avenue de Paris', colonne: 2 })}
          onNewSearch={() => {}}
        />,
      );
      expect(screen.getByText('4 Avenue de Paris')).not.toBeNull();
      expect(screen.queryByText('12 Rue Victor Hugo')).toBeNull();
    });
  });

  describe('menu "•••" (popover Modifier la fiche)', () => {
    it('le bouton "•••" ouvre un popover (role="menu") avec "Modifier la fiche" en role="menuitem"', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      expect(screen.queryByText('Modifier la fiche')).toBeNull();
      const trigger = screen.getByRole('button', { name: 'Options' });
      expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');

      fireEvent.click(trigger);

      expect(screen.getByRole('menu')).not.toBeNull();
      expect(screen.getByRole('menuitem', { name: /Modifier la fiche/ })).not.toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      // Plus d'option "Annuler" : le popover ne contient que l'action Modifier.
      expect(screen.queryByText('Annuler')).toBeNull();
    });

    it('re-toucher "•••" ferme le popover', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      const trigger = screen.getByRole('button', { name: 'Options' });
      fireEvent.click(trigger);
      expect(screen.queryByRole('menu')).not.toBeNull();

      fireEvent.click(trigger);

      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('un clic en dehors du popover le ferme', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Options' }));
      const menu = screen.getByRole('menu');
      expect(menu).not.toBeNull();

      // La couche transparente plein écran détecte le clic extérieur.
      const scrim = menu.parentElement as HTMLElement;
      fireEvent.click(scrim);

      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('la touche Échap ferme le popover', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Options' }));
      expect(screen.queryByRole('menu')).not.toBeNull();

      fireEvent.keyDown(window, { key: 'Escape' });

      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('"Modifier la fiche" ouvre l’édition de CE destinataire, par ID stable (même mécanisme que APPORTER UNE PRÉCISION), et ferme le popover', () => {
      render(
        <SearchResultView person={person({ id: 'person-42', colonne: 5 })} onNewSearch={() => {}} />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Modifier la fiche/ }));
      expect(window.location.hash).toBe('#/fiche/person-42');
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('aucune suppression proposée au facteur (réservée à l’administrateur)', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Options' }));
      expect(screen.getAllByRole('menuitem')).toHaveLength(1);
      expect(screen.queryByText(/Supprimer/)).toBeNull();
      expect(mockDeletePersonSynced).not.toHaveBeenCalled();
    });
  });
});

describe('SearchResultView — panneau en texte libre et RFX', () => {
  it('panneaux alphabétiques, alphanumériques et personnalisés affichés intégralement', () => {
    for (const panneau of ['G', 'G1', 'D2', 'G214', 'Gauche', 'Côté cour bâtiment B']) {
      const { container, unmount } = render(<SearchResultView person={person({ panneau, colonne: 3, logement: 'A12' })} onNewSearch={() => {}} />);
      expect(screen.getByText(panneau)).not.toBeNull();
      expect(screen.getByText('PANNEAU')).not.toBeNull();
      expect(container.querySelector('.rfx-mention')).toBeNull();
      unmount();
    }
  });

  it('statut RFX activé : seule la mention RFX dans la carte jaune, emplacement masqué mais conservé', () => {
    const fiche = person({ rfx: true, logement: '12', panneau: 'G1', colonne: 7, reexpedition: true, remarque: 'Boîte cassée' });
    const { container } = render(<SearchResultView person={fiche} onNewSearch={() => {}} />);
    const carte = container.querySelector('.result-card') as HTMLElement;
    expect(carte.textContent).toBe('RFX');
    expect(carte.querySelector('.rfx-mention')?.textContent).toBe('RFX');
    for (const masque of ['PANNEAU', 'COLONNE', 'LOGEMENT', 'EMPLACEMENT NON RENSEIGNÉ', 'G1', '7', '12']) {
      expect(screen.queryByText(masque)).toBeNull();
    }
    // Le reste de la fiche est inchangé ; RFX et réexpédition simultanés.
    expect(screen.getByText('12 Rue Victor Hugo')).not.toBeNull();
    expect(screen.getByText('RÉEXPÉDITION')).not.toBeNull();
    expect(screen.getByText('Boîte cassée')).not.toBeNull();
    expect(screen.getByText('APPORTER UNE PRÉCISION')).not.toBeNull();
    // La fiche elle-même n'est jamais modifiée par l'affichage.
    expect(fiche).toMatchObject({ logement: '12', panneau: 'G1', colonne: 7 });
  });

  it('case RFX hors de la carte jaune : décocher réaffiche immédiatement panneau, colonne et logement', async () => {
    mockDefinirRfx.mockClear();
    const { container } = render(
      <SearchResultView person={person({ rfx: true, logement: '12', panneau: 'G2', colonne: 7 })} onNewSearch={() => {}} />,
    );
    const caseRfx = screen.getByRole('checkbox', { name: 'RFX' }) as HTMLInputElement;
    expect(caseRfx.checked).toBe(true);
    expect(container.querySelector('.result-card')?.contains(caseRfx)).toBe(false);
    fireEvent.click(caseRfx);
    expect(caseRfx.checked).toBe(false);
    expect(container.querySelector('.rfx-mention')).toBeNull();
    for (const v of ['G2', '7', '12']) expect(screen.getByText(v)).not.toBeNull();
    expect(mockDefinirRfx).toHaveBeenCalledWith('T1', 'p1', false);
    fireEvent.click(caseRfx);
    expect(container.querySelector('.result-card')?.textContent).toBe('RFX');
    expect(mockDefinirRfx).toHaveBeenLastCalledWith('T1', 'p1', true);
  });

  it('logement « RFX » sans statut (ancienne donnée non migrée) : aucune réinterprétation à l’affichage', () => {
    const { container } = render(<SearchResultView person={person({ logement: 'RFX' })} onNewSearch={() => {}} />);
    expect(container.querySelector('.rfx-mention')).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'RFX' }) as HTMLInputElement).checked).toBe(false);
  });

  it('valeur seulement proche de RFX : affichage normal du logement', () => {
    for (const logement of ['RFX2', 'R FX', 'RFX A', 'G214']) {
      const { container, unmount } = render(<SearchResultView person={person({ logement })} onNewSearch={() => {}} />);
      expect(container.querySelector('.rfx-mention')).toBeNull();
      expect(screen.getByText('LOGEMENT')).not.toBeNull();
      expect(screen.getByText(logement)).not.toBeNull();
      unmount();
    }
  });
});

