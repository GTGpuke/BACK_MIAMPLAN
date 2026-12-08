import type { FastifyReply, FastifyRequest } from 'fastify';
import { Op, Sequelize, type WhereOptions } from 'sequelize';
import type { ActionHistorique, AuteurHistorique, EntiteSuivie } from '../../models/EntityHistory';
import { EntityHistory } from '../../models/index';
import { ERREUR_INTERNE } from '../../routes/schemas';
import { motifContenant } from '../../services/db/recherche.service';
import {
  auteursCorrespondants,
  nomDeLAuteur,
  nomsDesAuteurs,
} from '../../services/historique/auteurs.service';
import logger from '../../services/logger.service';

/* LECTURE de l'historique d'une fiche : filtres, recherche, tri, pagination.
 *
 * ⚠ TOUT EST FILTRÉ CÔTÉ SERVEUR, et c'est le point de conception. Filtrer dans le navigateur ne
 * porterait que sur la page déjà chargée : « aucun résultat » s'afficherait alors que la réponse
 * se trouve dans la suivante. Sur une fiche qui accumule des centaines d'entrées, c'est un
 * mensonge, pas une approximation.
 *
 * ⚠ AUCUNE ÉCRITURE ICI, ET NULLE PART AILLEURS QUE DANS LES HOOKS. La table est en ajout seul :
 * une trace qu'on peut retoucher ne prouve rien.
 */

// Les valeurs admises, partagées avec le schéma de la route.
export const ENTITES: readonly EntiteSuivie[] = ['article'];
export const ACTIONS: readonly ActionHistorique[] = ['created', 'updated', 'deleted'];
export const AUTEURS: readonly AuteurHistorique[] = ['admin', 'systeme'];

/* Plafond de page. Une fiche très active porte des centaines d'entrées, et l'écran n'en montre
   qu'un écran à la fois : tout renvoyer ferait une réponse lourde que personne ne lit. */
export const PAR_PAGE_DEFAUT = 25;
export const PAR_PAGE_MAX = 200;

/* Longueur maximale d'un terme de recherche. Au-delà, ce n'est plus une recherche : c'est une
   charge inutile sur un ILIKE non indexé. */
export const RECHERCHE_MAX = 120;

function estEntiteSuivie(valeur: string): valeur is EntiteSuivie {
  return (ENTITES as readonly string[]).includes(valeur);
}

interface Filtres {
  action?: string;
  author?: string;
  search?: string;
}

/* La clause de recherche. Elle porte sur DEUX choses : le nom de l'auteur, et le contenu du diff
   converti en texte. Chercher une référence doit ramener les lignes qui la portent, chercher un
   nom d'administrateur, ce que cette personne a fait. Le nom n'étant pas recopié dans
   l'historique, les comptes dont le nom correspond sont cherchés d'abord, puis leurs lignes par
   identifiant.
   ⚠ La valeur passe par Sequelize, JAMAIS par une chaîne SQL construite à la main : `changes`
   contient des données saisies par des tiers, et un `literal` interpolé serait une injection. */
async function clauseRecherche(terme: string): Promise<WhereOptions> {
  const motif = motifContenant(terme);
  const auteurs = await auteursCorrespondants(terme);
  return {
    [Op.or]: [
      ...auteurs.map(({ author_type, ids }) => ({ author_type, author_id: { [Op.in]: ids } })),
      Sequelize.where(Sequelize.cast(Sequelize.col('changes'), 'text'), { [Op.iLike]: motif }),
    ],
  };
}

async function construireFiltres(filtres: Filtres): Promise<WhereOptions[]> {
  const clauses: WhereOptions[] = [];
  // Une valeur hors liste est IGNORÉE plutôt que refusée : le schéma de la route la rejette déjà
  // en amont, et un filtre inconnu ne doit jamais vider silencieusement la liste.
  if (filtres.action && (ACTIONS as readonly string[]).includes(filtres.action)) {
    clauses.push({ action: filtres.action });
  }
  if (filtres.author && (AUTEURS as readonly string[]).includes(filtres.author)) {
    clauses.push({ author_type: filtres.author });
  }
  const terme = filtres.search?.trim().slice(0, RECHERCHE_MAX);
  if (terme) clauses.push(await clauseRecherche(terme));
  return clauses;
}

export async function getEntityHistory(
  request: FastifyRequest<{
    Params: { entity: string; id: string };
    Querystring: {
      limit?: number;
      cursor?: number;
      action?: string;
      author?: string;
      search?: string;
      order?: string;
    };
  }>,
  reply: FastifyReply
): Promise<void> {
  const { entity: entite, id } = request.params;
  if (!estEntiteSuivie(entite)) {
    return reply.status(400).send({ error: "Cette entité n'a pas d'historique." });
  }

  const limite = Math.min(request.query.limit ?? PAR_PAGE_DEFAUT, PAR_PAGE_MAX);
  const plusAncienDAbord = request.query.order === 'oldest';
  /* Pagination par CURSEUR et non par décalage : la table ne fait que grossir par la tête, et un
     OFFSET ferait réapparaître ou sauter des lignes entre deux pages dès qu'une action survient
     pendant la lecture. Le curseur suit le sens du tri. */
  const curseur = request.query.cursor;

  try {
    const filtres = await construireFiltres(request.query);
    const commun: WhereOptions = {
      [Op.and]: [{ entity_type: entite }, { entity_id: id }, ...filtres],
    };

    /* Le TOTAL est compté SANS le curseur mais AVEC les filtres : l'écran annonce « 7 événements
       sur 134 », ce qui n'aurait aucun sens si le compte ne portait que sur la page. */
    const total = await EntityHistory.count({ where: commun });

    const entrees = await EntityHistory.findAll({
      where:
        curseur === undefined
          ? commun
          : {
              [Op.and]: [
                commun,
                { id: plusAncienDAbord ? { [Op.gt]: curseur } : { [Op.lt]: curseur } },
              ],
            },
      order: [['id', plusAncienDAbord ? 'ASC' : 'DESC']],
      // Une de plus que demandé : sa présence dit qu'il reste une page, sans second COUNT.
      limit: limite + 1,
      raw: true,
    });

    const page = entrees.slice(0, limite);
    // Le nom de chaque auteur vient de son compte, lu ici : l'historique n'en garde que l'identifiant.
    const noms = await nomsDesAuteurs(page);
    reply.send({
      entries: page.map((entree) => ({
        id: Number(entree.id),
        action: entree.action,
        changes: entree.changes,
        author_type: entree.author_type,
        author_label: nomDeLAuteur(noms, entree),
        operation_id: entree.operation_id,
        occurred_at: new Date(entree.occurred_at).toISOString(),
      })),
      has_more: entrees.length > limite,
      total,
    });
  } catch (e) {
    logger.error("Lecture de l'historique impossible.", {
      entite,
      erreur: e instanceof Error ? e.message : String(e),
    });
    reply.status(500).send({ error: ERREUR_INTERNE });
  }
}
