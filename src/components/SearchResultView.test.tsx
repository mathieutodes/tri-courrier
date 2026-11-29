// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SearchResultView from './SearchResultView';
import type { Person } from '../types/person';

// Le menu "•••" réutilise `deletePersonSynced` (le même mécanisme que la
// Base de données) — simulé ici comme dans les tests de DatabasePage, pour
// vérifier le COMPORTEMENT (bon ID, une seule fois, retour à la recherche)
// sans dépendre d'IndexedDB réel dans cet environnement de test.
const { mockDeletePersonSynced } = vi.hoisted(() => ({
  mockDeletePersonSynced: vi.fn(async () => {}),
}));

vi.mock('../db/personStore', () => ({
  deletePersonSynced: mockDeletePersonSynced,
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
    expect(window.location.hash).toBe('#/database/edit/person-42');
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

  describe('menu "•••" (popover Modifier / Supprimer la fiche)', () => {
    it('le bouton "•••" ouvre un popover (role="menu") avec "Modifier la fiche" et "Supprimer la fiche" en role="menuitem"', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      expect(screen.queryByText('Modifier la fiche')).toBeNull();
      const trigger = screen.getByRole('button', { name: 'Options' });
      expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');

      fireEvent.click(trigger);

      expect(screen.getByRole('menu')).not.toBeNull();
      expect(screen.getByRole('menuitem', { name: /Modifier la fiche/ })).not.toBeNull();
      expect(screen.getByRole('menuitem', { name: /Supprimer la fiche/ })).not.toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      // Plus d'option "Annuler" : le popover ne contient que les deux actions.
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
      expect(window.location.hash).toBe('#/database/edit/person-42');
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('"Supprimer la fiche" ferme le popover et affiche une confirmation nommant le destinataire, sans suppression immédiate', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Supprimer la fiche/ }));
      expect(screen.queryByRole('menu')).toBeNull();
      expect(screen.getByText('Supprimer DUPONT Jean ?')).not.toBeNull();
      expect(mockDeletePersonSynced).not.toHaveBeenCalled();
    });

    it('ANNULER dans la confirmation ne supprime rien', () => {
      render(<SearchResultView person={person({ colonne: 5 })} onNewSearch={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Supprimer la fiche/ }));
      fireEvent.click(screen.getByRole('button', { name: 'ANNULER' }));
      expect(screen.queryByText('Supprimer DUPONT Jean ?')).toBeNull();
      expect(mockDeletePersonSynced).not.toHaveBeenCalled();
    });

    it('confirmer la suppression appelle `deletePersonSynced` avec le bon ID puis revient à la recherche', async () => {
      const onNewSearch = vi.fn();
      render(
        <SearchResultView
          person={person({ id: 'person-99', colonne: 5 })}
          onNewSearch={onNewSearch}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Supprimer la fiche/ }));
      fireEvent.click(screen.getByRole('button', { name: 'SUPPRIMER' }));

      await waitFor(() => {
        expect(mockDeletePersonSynced).toHaveBeenCalledTimes(1);
      });
      // v3 : suppression dans la tournée de la fiche.
      expect(mockDeletePersonSynced).toHaveBeenCalledWith('T1', 'person-99');
      expect(onNewSearch).toHaveBeenCalledTimes(1);
    });
  });
});
