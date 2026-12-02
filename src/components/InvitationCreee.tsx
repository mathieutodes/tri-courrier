import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { AppareilServeur } from '../sync/contrats';
import { listerAppareils } from '../sync/controleur';

export interface Invitation {
  lien: string;
  expire_le: string;
  /** Repère saisi (nom du téléphone ou du collègue), éventuellement vide. */
  nom: string;
  /** Téléphones inscrits juste AVANT la création (identifiant → date d'inscription). */
  avant: Record<string, string>;
}

const INTERVALLE_DETECTION = 4000;

/** Un téléphone s'est-il inscrit (ou réinscrit) sous ce nom depuis la création ? */
function estInscrit(i: Invitation, appareils: AppareilServeur[]): boolean {
  return appareils.some(
    (a) => !a.revoque && !a.actuel && i.avant[a.user_id] !== a.autorise_le && (i.nom === '' || a.libelle === i.nom),
  );
}

interface Props {
  invitation: Invitation;
  busy: boolean;
  erreur: string | null;
  /** Résultat de la copie du lien, affiché dans la fenêtre. */
  message: string | null;
  onCopier: () => void;
  /** Absent : partage natif indisponible sur cet appareil. */
  onPartager?: () => void;
  onRegenerer: () => void;
  onInscrit: () => void;
  /** `inscrit` : l'invitation a servi, son lien n'est plus utile. */
  onFermer: (inscrit: boolean) => void;
}

/**
 * Invitation : QR code du lien d'inscription, généré SUR CE TÉLÉPHONE (aucun
 * service externe), compte à rebours et détection de l'inscription.
 */
export default function InvitationCreee({
  invitation,
  busy,
  erreur,
  message,
  onCopier,
  onPartager,
  onRegenerer,
  onInscrit,
  onFermer,
}: Props) {
  const [maintenant, setMaintenant] = useState(() => Date.now());
  const [inscrit, setInscrit] = useState(false);
  const restant = Math.max(0, Math.ceil((Date.parse(invitation.expire_le) - maintenant) / 1000));
  const expiree = restant === 0;

  useEffect(() => {
    if (inscrit || expiree) return;
    const t = setInterval(() => setMaintenant(Date.now()), 1000);
    return () => clearInterval(t);
  }, [inscrit, expiree]);

  const surInscrit = useRef(onInscrit);
  useEffect(() => {
    surInscrit.current = onInscrit;
  });

  // Relit la liste des téléphones ; une dernière fois à l'expiration (une
  // inscription de dernière seconde est ainsi reconnue).
  useEffect(() => {
    if (inscrit) return;
    let annule = false;
    const verifier = () =>
      listerAppareils()
        .then((a) => {
          if (annule || !estInscrit(invitation, a)) return;
          annule = true;
          setInscrit(true);
          surInscrit.current();
        })
        .catch(() => {
          // réseau momentanément absent : nouvel essai au prochain passage
        });
    if (expiree) void verifier();
    const t = expiree ? undefined : setInterval(() => void verifier(), INTERVALLE_DETECTION);
    return () => {
      annule = true;
      clearInterval(t);
    };
  }, [invitation, inscrit, expiree]);

  return (
    <div className="modal-backdrop">
      <div className="modal invitation" role="dialog" aria-label="Invitation créée">
        <p className="modal-text">Invitation créée</p>
        {invitation.nom && <p className="invitation-nom">{invitation.nom}</p>}

        {inscrit ? (
          <p className="invitation-succes" role="status">
            Appareil inscrit avec succès
          </p>
        ) : expiree ? (
          <p className="hint" role="status">
            Cette invitation a expiré.
          </p>
        ) : (
          <>
            <div className="invitation-qr">
              <QRCodeSVG
                value={invitation.lien}
                size={240}
                level="M"
                marginSize={4}
                bgColor="#ffffff"
                fgColor="#000000"
                title="QR code d’inscription"
              />
            </div>
            <p className="hint">Scannez avec l’appareil photo du téléphone à inscrire</p>
            <p className="invitation-delai" role="timer">
              Valable encore {Math.floor(restant / 60)}:{String(restant % 60).padStart(2, '0')}
            </p>
          </>
        )}

        {erreur && (
          <p className="field-error" role="alert">
            {erreur}
          </p>
        )}
        {message && !inscrit && !expiree && (
          <p className="hint" role="status">
            {message}
          </p>
        )}

        <div className="sync-actions">
          {!inscrit && !expiree && (
            <>
              <button type="button" className="btn btn-primary btn-block" onClick={onCopier}>
                COPIER LE LIEN
              </button>
              {onPartager && (
                <button type="button" className="btn btn-secondary btn-block" onClick={onPartager}>
                  PARTAGER LE LIEN
                </button>
              )}
            </>
          )}
          {!inscrit && expiree && (
            <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={onRegenerer}>
              GÉNÉRER UNE NOUVELLE INVITATION
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-block" onClick={() => onFermer(inscrit)}>
            FERMER
          </button>
        </div>
      </div>
    </div>
  );
}
