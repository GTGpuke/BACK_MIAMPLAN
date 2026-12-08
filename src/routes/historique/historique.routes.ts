import type { FastifyInstance } from 'fastify';
import {
  ACTIONS,
  AUTEURS,
  ENTITES,
  getEntityHistory,
  PAR_PAGE_DEFAUT,
  PAR_PAGE_MAX,
  RECHERCHE_MAX,
} from '../../controllers/historique/historique.controller';
import { verifyToken } from '../../middlewares/auth.middleware';
import { errorSchema } from '../schemas';

/* Route de lecture de l'historique d'une fiche, réservée aux administrateurs : la trace nomme les
   auteurs et montre les valeurs avant et après.

   Une seule route, en lecture. La table est en AJOUT SEUL : il n'existe volontairement aucune
   route d'écriture, de modification ni de suppression. */

/* Une entrée telle que l'écran la lit. `changes` est laissé LIBRE (additionalProperties) : sa
   forme dépend des colonnes de l'entité, et figer ici la liste des champs obligerait à maintenir
   un schéma par entité, périmé à la première colonne ajoutée. */
const entreeSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    action: { type: 'string', enum: [...ACTIONS] },
    changes: {
      type: ['object', 'null'],
      additionalProperties: {
        type: 'object',
        properties: { avant: {}, apres: {} },
      },
      description:
        'Les champs modifiés, { champ: { avant, apres } }. Un champ secret est NOMMÉ avec ses deux valeurs à null : la fiche dit qu’il a changé, jamais ce qu’il vaut.',
    },
    author_type: { type: 'string', enum: [...AUTEURS] },
    author_label: {
      type: ['string', 'null'],
      description:
        'Nom de l’auteur, lu dans son compte à chaque lecture : « Compte supprimé » quand le compte n’existe plus, null pour le système.',
    },
    operation_id: {
      type: ['string', 'null'],
      description: 'Présent quand l’entrée fait partie d’un geste tenu en plusieurs requêtes.',
    },
    occurred_at: { type: 'string' },
  },
} as const;

export async function historiqueRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Params: { entity: string; id: string };
    Querystring: {
      limit?: number;
      cursor?: number;
      action?: string;
      author?: string;
      search?: string;
      order?: string;
    };
  }>(
    '/:entity/:id',
    {
      onRequest: verifyToken,
      schema: {
        tags: ['Historique'],
        summary:
          'Historique des actions subies par une fiche, de la plus récente à la plus ancienne',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['entity', 'id'],
          properties: {
            entity: { type: 'string', enum: [...ENTITES] },
            id: {
              type: 'string',
              description: 'Clé primaire de la fiche, quel qu’en soit le type',
            },
          },
        },
        querystring: {
          type: 'object',
          properties: {
            limit: {
              type: 'integer',
              minimum: 1,
              maximum: PAR_PAGE_MAX,
              default: PAR_PAGE_DEFAUT,
            },
            cursor: {
              type: 'integer',
              description:
                'Identifiant de la dernière entrée reçue : la suite reprend au-delà, DANS LE SENS DU TRI. Un décalage ferait sauter ou répéter des lignes dès qu’une action survient pendant la lecture.',
            },
            action: {
              type: 'string',
              enum: [...ACTIONS],
              description: 'Ne garde que ce type d’événement.',
            },
            author: {
              type: 'string',
              enum: [...AUTEURS],
              description: 'Ne garde que les actions de ce type d’auteur.',
            },
            search: {
              type: 'string',
              maxLength: RECHERCHE_MAX,
              description:
                'Cherche dans le nom de l’auteur ET dans le contenu du diff : un nom, une référence, une valeur.',
            },
            order: {
              type: 'string',
              enum: ['newest', 'oldest'],
              default: 'newest',
              description: 'Sens de lecture. « oldest » remonte le fil depuis le début.',
            },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              entries: { type: 'array', items: entreeSchema },
              has_more: {
                type: 'boolean',
                description: 'Vrai s’il reste des entrées à demander dans le sens du tri.',
              },
              total: {
                type: 'integer',
                description:
                  'Nombre d’entrées correspondant aux FILTRES, toutes pages confondues. Sans lui, l’écran ne pourrait pas dire « 7 sur 134 ».',
              },
            },
          },
          400: errorSchema,
        },
      },
    },
    getEntityHistory
  );
}
