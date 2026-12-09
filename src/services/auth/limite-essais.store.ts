import type { TokenType } from '../../middlewares/auth.middleware';
import { normaliserIdentifiant } from './identifiant-email.service';

/* LIMITES D'ESSAIS, par fenêtre glissante de 15 minutes. Une seule mécanique pour toutes les
 * limites de l'application : au-delà du maximum, l'essai est refusé (429) jusqu'à ce que les plus
 * anciens sortent de la fenêtre.
 *
 *   • L'essai est RÉSERVÉ d'un seul geste, SANS AUCUNE ATTENTE : `reserver` vérifie le blocage et,
 *     s'il n'y en a pas, compte aussitôt l'essai. Un essai réussi l'efface ensuite (`effacer`).
 *     C'est ce qui rend la limite étanche aux requêtes SIMULTANÉES : vérifier d'abord puis compter
 *     l'échec après la lecture en base et bcrypt (≈ 300 ms) laisserait passer toute une rafale,
 *     chaque requête lisant le compteur avant que la première ne l'incrémente. Effet assumé : une
 *     panne (500) après la réservation compte aussi comme un essai.
 *   • Compté PAR COMPTE, jamais par IP : derrière un répartiteur de charge, le serveur ne lit pas
 *     la vraie IP, tous les clients y partagent la même. Une limite par IP bloquerait tout le
 *     monde d'un coup.
 *   • Une adresse INCONNUE se compte comme une connue : la réponse ne dit jamais si un compte
 *     existe.
 *
 * Mémoire du processus : les compteurs repartent de zéro au redémarrage.
 * ⚠ Ce stockage suppose une instance unique du backend : réparti sur plusieurs instances, il
 * devrait migrer vers un support partagé (Redis).
 */

const FENETRE_MS = 15 * 60_000;

// Période de balayage des entrées devenues vides (évite toute croissance illimitée).
const BALAYAGE_MS = 10 * 60_000;

export interface Reservation {
  bloque: boolean;
  // Dans combien de secondes une place se libère ; 0 quand l'essai est admis.
  retryAfterSeconds: number;
}

export interface LimiteEssais {
  /* Réserve un essai : s'il reste de la place, il est compté aussitôt et `bloque` vaut false ;
     sinon rien n'est compté de plus. */
  reserver(cle: string): Reservation;
  // Un essai réussi efface les essais de la clé.
  effacer(cle: string): void;
  // Vide entièrement le compteur : réservé aux tests.
  vider(): void;
}

// Tous les compteurs créés, pour le balayage.
const compteurs: Array<Map<string, number[]>> = [];

export function creerLimiteEssais(maximum: number): LimiteEssais {
  // Horodatages des essais récents, par clé.
  const essais = new Map<string, number[]>();
  compteurs.push(essais);

  return {
    reserver(cle) {
      const maintenant = Date.now();
      const dans = (essais.get(cle) ?? []).filter((instant) => maintenant - instant < FENETRE_MS);
      if (dans.length >= maximum) {
        essais.set(cle, dans);
        // Il faut attendre que sorte de la fenêtre l'essai qui ramène le compte sous la limite.
        const liberateur = dans[dans.length - maximum];
        return {
          bloque: true,
          retryAfterSeconds: Math.ceil((FENETRE_MS - (maintenant - liberateur)) / 1000),
        };
      }
      essais.set(cle, [...dans, maintenant]);
      return { bloque: false, retryAfterSeconds: 0 };
    },
    effacer(cle) {
      essais.delete(cle);
    },
    vider() {
      essais.clear();
    },
  };
}

/* La clé d'un compte : son type et son adresse, comparée comme à la connexion (sans espaces de
   bord ni casse). La même adresse sur deux types de compte a deux compteurs. */
export function cleCompte(typeDeCompte: TokenType, email: string): string {
  return `${typeDeCompte}:${normaliserIdentifiant(email)}`;
}

// ─── Les limites de l'application ─────────────────────────────────────────────

/* Connexion : 5 échecs en 15 minutes pour une même adresse. Une connexion réussie, ou un mot de
   passe réinitialisé, efface les échecs de l'adresse. */
export const MAX_ECHECS_CONNEXION = 5;
export const essaisConnexion = creerLimiteEssais(MAX_ECHECS_CONNEXION);
// Le refus, le même pour toute adresse, connue ou non.
export const TROP_DE_TENTATIVES =
  'Trop de tentatives de connexion. Réessaie dans quelques minutes.';

/* Mot de passe de gestion : 5 essais en 15 minutes par administrateur connecté (la clé est
   l'identifiant de son jeton). Sans limite, il pourrait être essayé sans fin, alors qu'il protège
   la gestion des comptes administrateurs. */
export const MAX_ESSAIS_GESTION = 5;
export const essaisGestion = creerLimiteEssais(MAX_ESSAIS_GESTION);
export const TROP_D_ESSAIS_GESTION =
  'Trop de tentatives sur le mot de passe de gestion. Réessaie dans quelques minutes.';

/* Mot de passe actuel, saisi pour changer d'adresse de connexion ou de mot de passe depuis son
   profil : 5 essais en 15 minutes par compte. Sans limite, qui tient une session ouverte pourrait
   l'essayer en boucle. Des essais faits depuis une session bloquent aussi son titulaire :
   « Mot de passe oublié » efface les essais du compte qu'il réinitialise. */
export const MAX_ESSAIS_MOT_DE_PASSE_ACTUEL = 5;
export const essaisMotDePasseActuel = creerLimiteEssais(MAX_ESSAIS_MOT_DE_PASSE_ACTUEL);
export const TROP_D_ESSAIS_MOT_DE_PASSE_ACTUEL =
  'Trop de tentatives sur le mot de passe actuel. Réessaie dans quelques minutes, ou utilise « Mot de passe oublié ».';

// Balayage périodique des entrées vidées par l'expiration. unref() : n'empêche pas l'arrêt du processus.
const balayage = setInterval(() => {
  const maintenant = Date.now();
  for (const essais of compteurs) {
    for (const [cle, horodatages] of essais) {
      if (!horodatages.some((instant) => maintenant - instant < FENETRE_MS)) essais.delete(cle);
    }
  }
}, BALAYAGE_MS);
balayage.unref();
