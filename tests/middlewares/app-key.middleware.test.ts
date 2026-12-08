import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifyAppKey } from '../../src/middlewares/app-key.middleware';

jest.mock('../../src/services/env.service', () => ({
  env: { APP_KEY: 'cle-applicative-valide' },
}));

function fausseReponse() {
  return {
    send: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

function fausseRequete(cle: unknown): FastifyRequest {
  return {
    headers: { 'x-app-key': cle },
  } as unknown as FastifyRequest;
}

describe('verifyAppKey', () => {
  it('laisse passer la requête quand la clé est la bonne', async () => {
    const reply = fausseReponse();

    /* Le hook laisse passer en rendant la main sans répondre. Ce cas seul ne distingue pas un
       hook vide : ce sont les refus ci-dessous qui prouvent qu'il vérifie la clé. */
    await expect(
      verifyAppKey(fausseRequete('cle-applicative-valide'), reply)
    ).resolves.toBeUndefined();

    expect(reply.status).not.toHaveBeenCalled();
    expect(reply.send).not.toHaveBeenCalled();
  });

  it.each([
    ['absente', undefined],
    ['vide', ''],
    ['fausse', 'mauvaise-cle'],
    ['écrite avec une autre casse', 'CLE-APPLICATIVE-VALIDE'],
    ['suivie d’une espace', 'cle-applicative-valide '],
    // Un en-tête répété arrive en tableau : ce n'est pas la clé, même s'il la contient.
    ['répétée', ['cle-applicative-valide', 'cle-applicative-valide']],
  ])('répond 403 quand la clé est %s', async (_cas, cle) => {
    const reply = fausseReponse();

    await verifyAppKey(fausseRequete(cle), reply);

    expect(reply.status).toHaveBeenCalledWith(403);
    expect(reply.send).toHaveBeenCalledWith({ error: 'Clé applicative manquante ou invalide.' });
  });
});
