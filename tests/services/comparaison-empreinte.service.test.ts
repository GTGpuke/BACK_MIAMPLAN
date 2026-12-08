// Comparaison à temps constant : bcrypt n'est pas doublé, sauf pour montrer qu'une comparaison
// réussie sans empreinte reste un refus.
import bcrypt from 'bcrypt';
import {
  comparerEmpreinte,
  EMPREINTE_FACTICE,
} from '../../src/services/auth/comparaison-empreinte.service';
import { BCRYPT_ROUNDS } from '../../src/services/auth/token.service';

describe('comparaison-empreinte.service', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /* Le garde-fou de la parade : une empreinte factice moins coûteuse que les vraies répondrait
     plus vite, et le temps trahirait de nouveau les adresses sans compte. */
  it("garde l'empreinte factice au coût des vraies empreintes", () => {
    expect(bcrypt.getRounds(EMPREINTE_FACTICE)).toBe(BCRYPT_ROUNDS);
  });

  it("rend le verdict de bcrypt quand l'empreinte existe", async () => {
    const empreinte = await bcrypt.hash('MotDePasse1!', 4);

    await expect(comparerEmpreinte('MotDePasse1!', empreinte)).resolves.toBe(true);
    await expect(comparerEmpreinte('PasLeBon1!', empreinte)).resolves.toBe(false);
  });

  it("compare à l'empreinte factice sans empreinte, et refuse toujours", async () => {
    // Même une comparaison réussie ne vaut rien : il n'y a aucun compte derrière.
    const compare = jest.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);

    await expect(comparerEmpreinte('MotDePasse1!', undefined)).resolves.toBe(false);
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith('MotDePasse1!', EMPREINTE_FACTICE);
  });

  // La vraie comparaison, sans doublure : aucun secret ne correspond à l'empreinte factice.
  it("refuse n'importe quel secret devant l'empreinte factice réelle", async () => {
    await expect(comparerEmpreinte('', undefined)).resolves.toBe(false);
    await expect(comparerEmpreinte('MotDePasse1!', undefined)).resolves.toBe(false);
  });
});
