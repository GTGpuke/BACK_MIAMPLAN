import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import { verifyAppKey } from './middlewares/app-key.middleware';
import { adminRoutes } from './routes/admin/admin.routes';
import { articleRoutes } from './routes/article/article.routes';
import { authRoutes } from './routes/auth/auth.routes';
import { foodRoutes } from './routes/food/food.routes';
import { historiqueRoutes } from './routes/historique/historique.routes';
import { ERREUR_INTERNE, REQUETE_INVALIDE } from './routes/schemas';
import sequelize from './services/db/database.service';
import { env } from './services/env.service';
import { brancherHistorique } from './services/historique/hooks.service';
import { brancherHistoriqueDesRequetes } from './services/historique/requete.service';
import { NOM_APPLICATION } from './services/identite.service';
import logger from './services/logger.service';

/* L'APPLICATION SE CONSTRUIT ICI, ET NE DÉMARRE PAS ICI. buildApp() assemble l'instance Fastify
   sans ouvrir de port ni de connexion : server.ts s'en charge. C'est ce qui permet aux tests
   d'intégration de monter l'application réelle et de l'interroger par app.inject(). */
export async function buildApp(opts: FastifyServerOptions = {}): Promise<FastifyInstance> {
  /* Historique : les hooks sont posés sur les modèles au montage de l'application. Le
     branchement est idempotent (hooks.service) : construire plusieurs applications dans un même
     processus, comme le font les tests, ne double aucune trace. */
  brancherHistorique();

  const app = Fastify({
    logger: false,
    ajv: { customOptions: { strict: false } },
    ...opts,
  });

  // Toutes les erreurs sortent au format { error: string }, erreurs de validation comprises.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    // Le GABARIT de la route (« /api/articles/:id »), jamais l'adresse réelle : c'est lui qu'on journalise.
    const route = request.routeOptions?.url ?? 'inconnue';
    if (error.validation) {
      /* JOURNALISÉ : un refus de validation ne laisserait sinon AUCUNE trace, nulle part, et un
         utilisateur bloqué par un champ mal formé resterait inexplicable. On écrit le MOTIF, qui
         nomme le champ fautif, et le GABARIT de route, jamais l'adresse réelle ni le corps : ni
         valeur saisie, ni identifiant, ni mot de passe ne doivent se retrouver dans un journal.
         La RÉPONSE, elle, est une phrase française : le motif d'Ajv est technique et en anglais,
         et le front affiche ce qu'il reçoit. */
      logger.warn('Requête refusée par la validation de schéma.', {
        method: request.method,
        route,
        motif: error.message,
      });
      return reply.status(400).send({ error: REQUETE_INVALIDE });
    }
    /* Une erreur du serveur (500 et au-delà) ne dit JAMAIS sa cause au client : son message peut
       porter une valeur de la base ou un détail interne. Elle est journalisée, et la réponse est
       la même que celle des contrôleurs. Un refus (4xx : corps illisible, type de contenu non
       géré) garde son message, qui dit à l'appelant quoi corriger. */
    const statut = error.statusCode ?? 500;
    if (statut >= 500) {
      logger.error('Erreur non prévue.', {
        method: request.method,
        route,
        error,
      });
      return reply.status(statut).send({ error: ERREUR_INTERNE });
    }
    reply.status(statut).send({ error: error.message });
  });

  // Une adresse inconnue répond au même format que le reste de l'API.
  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({ error: 'Route introuvable.' });
  });

  await app.register(cors, {
    origin: env.CORS_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: `${NOM_APPLICATION} : API`,
        description: 'API interne',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        },
      },
    },
  });

  // La documentation n'est pas servie en production : elle exposerait l'architecture de l'API.
  if (!env.isProd) {
    await app.register(swaggerUi, {
      routePrefix: '/docs',
      uiConfig: { docExpansion: 'list' },
    });
  }

  // Contrôle de santé : c'est lui que le déploiement interroge après une mise en ligne.
  // Il vérifie que la base répond avant de dire ok.
  app.get(
    '/health',
    {
      schema: {
        tags: ['System'],
        summary: 'Contrôle de santé',
        response: {
          200: { type: 'object', properties: { status: { type: 'string' } } },
          503: {
            type: 'object',
            properties: { status: { type: 'string' }, error: { type: 'string' } },
          },
        },
      },
    },
    async (_req, reply) => {
      try {
        await sequelize.authenticate();
        reply.send({ status: 'ok' });
      } catch {
        reply.status(503).send({ status: 'error', error: 'Base de données inaccessible.' });
      }
    }
  );

  // Toutes les routes de l'API vivent dans une même portée, pour y appliquer la clé applicative
  // sans toucher à /health ni à /docs.
  await app.register(async (apiApp) => {
    apiApp.addHook('onRequest', verifyAppKey);

    /* Contexte d'historique : ouvert pour toute la durée de la requête, AVANT l'authentification
       qui le renseignera, et terminé à sa fin, où ses modifications s'écrivent, une ligne par
       fiche (requete.service). */
    brancherHistoriqueDesRequetes(apiApp);

    apiApp.register(authRoutes, { prefix: '/api/auth' });
    apiApp.register(adminRoutes, { prefix: '/api/admins' });
    apiApp.register(articleRoutes, { prefix: '/api/articles' });
    apiApp.register(foodRoutes, { prefix: '/api/foods' });
    apiApp.register(historiqueRoutes, { prefix: '/api/history' });
  });

  return app;
}

/*
 * ╔═══════════════════════════════════════════════════════╗
 * ║                                                       ║
 * ║   PIERRE WAS HERE                                     ║
 * ║                                                       ║
 * ║              (╯°□°)╯︵ ┻━┻                            ║
 * ║                                                       ║
 * ╚═══════════════════════════════════════════════════════╝
 */
