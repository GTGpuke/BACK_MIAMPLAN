/* La règle de robustesse des mots de passe, la même partout où un mot de passe est CHOISI :
   changement depuis le profil, réinitialisation, premier mot de passe d'un compte. Mêmes critères
   que la jauge du front (composant PasswordStrength), pour que l'écran et le serveur disent la
   même chose. */

export const MOT_DE_PASSE_FAIBLE = 'Le mot de passe ne respecte pas tous les critères de sécurité.';

// 8 caractères au moins, dont une majuscule, une minuscule, un chiffre et un caractère spécial.
export function motDePasseRobuste(motDePasse: string): boolean {
  return (
    motDePasse.length >= 8 &&
    /[A-Z]/.test(motDePasse) &&
    /[a-z]/.test(motDePasse) &&
    /\d/.test(motDePasse) &&
    /[^A-Za-z0-9]/.test(motDePasse)
  );
}
