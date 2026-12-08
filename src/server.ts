import './models/index';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { connectDatabase } from './services/db/database.service';
import { env } from './services/env.service';
import logger from './services/logger.service';

// Point d'entrée du serveur : connexion à la base, construction de l'application, écoute, et
// arrêt propre sur signal ou sur erreur non gérée.

let server: FastifyInstance | undefined;

/* Laisse les requêtes en cours se terminer avant de quitter. Le motif est un signal (SIGTERM,
   SIGINT) ou une erreur non gérée. */
function exitGracefully(motif: string, code: number): void {
  logger.warn('Arrêt en cours : les requêtes ouvertes se terminent.', { motif });
  if (server) {
    server.close(() => process.exit(code));
  } else {
    process.exit(code);
  }
}

process.on('uncaughtException', (err) => {
  logger.error('Exception non capturée.', { error: err });
  exitGracefully('uncaughtException', 1);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Promesse rejetée non gérée.', { reason });
  exitGracefully('unhandledRejection', 1);
});

process.on('SIGTERM', () => exitGracefully('SIGTERM', 0));
process.on('SIGINT', () => exitGracefully('SIGINT', 0));

async function start(): Promise<void> {
  try {
    await connectDatabase();

    server = await buildApp();

    await server.listen({ port: env.PORT, host: env.HOST });

    logger.info('Serveur démarré.', { host: env.HOST, port: env.PORT });
  } catch (err) {
    logger.error('Échec du démarrage du serveur.', { error: err });
    process.exit(1);
  }
}

start();
