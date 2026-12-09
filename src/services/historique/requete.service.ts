import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  type ContexteHistorique,
  nouveauContexteRequete,
  poursuivreDansContexte,
} from './contexte-auteur.service';
import { terminerGeste } from './historique.service';

/* LE CONTEXTE D'HISTORIQUE D'UNE REQUÊTE, de son ouverture à sa fin.
 *
 * Ouvert à l'entrée, AVANT l'authentification qui le renseignera : sans lui, les hooks Sequelize
 * écriraient « systeme » sur des actions faites par un utilisateur identifié. La chaîne se
 * poursuit DANS le contexte (`poursuivreDansContexte`).
 *
 * Terminé à la fin : les modifications retenues pendant la requête s'écrivent alors,
 * une ligne par fiche (historique.service). Une requête se termine par une réponse, par un
 * abandon du client ou par un dépassement de délai : les trois la terminent, pour que rien ne
 * reste en attente. La réponse est déjà partie quand l'écriture a lieu : elle ne la retarde pas.
 */
export function brancherHistoriqueDesRequetes(app: FastifyInstance): void {
  const contextes = new WeakMap<FastifyRequest, ContexteHistorique>();

  app.addHook('onRequest', (request, _reply, done) => {
    // L'en-tête est posé par le front sur toutes les requêtes d'un même geste.
    const contexte = nouveauContexteRequete(request.headers['x-operation-id']);
    contextes.set(request, contexte);
    poursuivreDansContexte(contexte, done);
  });

  const terminer = async (request: FastifyRequest): Promise<void> => {
    const contexte = contextes.get(request);
    if (contexte) await terminerGeste(contexte);
  };
  app.addHook('onResponse', terminer);
  app.addHook('onRequestAbort', terminer);
  app.addHook('onTimeout', terminer);
}
