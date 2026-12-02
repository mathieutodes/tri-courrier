import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import { reprendreOperationBoites } from './services/controle';
import { demarrerSynchronisation } from './sync/controleur';

function afficher(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// Sans configuration Supabase : immédiat, l'application reste 100 % locale.
// Sinon : l'état d'accès (verrouillage éventuel des tournées partagées) est
// connu AVANT le premier affichage.
void demarrerSynchronisation()
  .catch(() => {
    // Synchronisation indisponible : l'application fonctionne en local.
  })
  .finally(() => {
    afficher();
    void reprendreOperationBoites();
  });
