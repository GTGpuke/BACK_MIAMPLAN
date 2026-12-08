import { Op } from 'sequelize';
import { ADMIN_EMAIL_PRIS, adminEmailTaken } from '../../src/services/auth/admin-email.service';
import { memeAdresse } from '../../src/services/auth/identifiant-email.service';

jest.mock('../../src/models/index', () => ({
  Admin: {
    count: jest.fn(),
  },
}));

import { Admin } from '../../src/models/index';

/* L'adresse d'un administrateur se compare comme à la connexion : casse et espaces de bord
   ignorées (memeAdresse). La contrainte d'unicité de la base distingue les majuscules : une
   comparaison exacte laisserait coexister « camille@test.fr » et « Camille@test.fr », deux
   comptes entre lesquels la connexion ne saurait plus choisir. */
describe('admin-email.service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('cherche l’adresse comme la connexion, casse et espaces de bord ignorées', async () => {
    (Admin.count as jest.Mock).mockResolvedValue(1);

    await expect(adminEmailTaken('  Camille@Test.FR ')).resolves.toBe(true);
    expect(Admin.count).toHaveBeenCalledWith({
      where: { [Op.and]: [memeAdresse('email', 'camille@test.fr')] },
    });
  });

  it('rend faux quand aucun administrateur ne l’utilise', async () => {
    (Admin.count as jest.Mock).mockResolvedValue(0);

    await expect(adminEmailTaken('camille@test.fr')).resolves.toBe(false);
  });

  // À la modification, le compte modifié ne se fait pas concurrence à lui-même.
  it('exclut l’administrateur modifié lui-même', async () => {
    (Admin.count as jest.Mock).mockResolvedValue(0);

    await adminEmailTaken('camille@test.fr', 'uuid-de-l-admin');

    expect(Admin.count).toHaveBeenCalledWith({
      where: {
        [Op.and]: [memeAdresse('email', 'camille@test.fr'), { id: { [Op.ne]: 'uuid-de-l-admin' } }],
      },
    });
  });

  it('n’exclut personne à la création', async () => {
    (Admin.count as jest.Mock).mockResolvedValue(0);

    await adminEmailTaken('camille@test.fr');

    const conditions = (Admin.count as jest.Mock).mock.calls[0][0].where[Op.and] as unknown[];
    expect(conditions).toHaveLength(1);
  });

  it('laisse remonter une panne de la base : l’appelant répond 500', async () => {
    (Admin.count as jest.Mock).mockRejectedValue(new Error('base indisponible'));

    await expect(adminEmailTaken('camille@test.fr')).rejects.toThrow('base indisponible');
  });

  it('expose le refus affiché par les écrans', () => {
    expect(ADMIN_EMAIL_PRIS).toBe('Un administrateur avec cet email existe déjà.');
  });
});
