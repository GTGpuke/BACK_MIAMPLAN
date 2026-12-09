/* DOUBLURE DU PAQUET « cookie », INDISPENSABLE tant que Jest tourne comme il est configuré.
   Jest la prend seul pour toute la suite : un dossier __mocks__ placé dans « roots » double un
   paquet de node_modules sans aucun appel à jest.mock.

   POURQUOI. app.inject() passe par light-my-request (6.8.1 ici), qui charge « cookie » par
   require(). Depuis sa version 2, ce paquet est publié en ESM seulement. Node sait le charger
   par require(), Jest non : il lui faut l'option --experimental-vm-modules de Node.

   MESURÉ. Sans ce fichier, chaque test qui appelle app.inject() échoue avec « Must use import to
   load ES Module: node_modules/cookie/dist/index.js » : toute l'intégration, les invariants et
   le test du contexte de requête. Sans ce fichier mais avec
   NODE_OPTIONS=--experimental-vm-modules, les mêmes tests passent.

   CE QU'ELLE FAIT. light-my-request ne se sert de « cookie » que pour l'option `cookies` de
   inject(), qu'aucun test n'emploie. Les fonctions lèvent donc une erreur qui dit pourquoi,
   plutôt que d'imiter le vrai paquet : un test qui en aurait besoin doit l'apprendre tout de
   suite, pas recevoir un en-tête écrit par une copie approximative.

   À RETIRER dès que la suite charge le vrai paquet, par l'un de ces deux moyens :
     • lancer Jest avec NODE_OPTIONS=--experimental-vm-modules (scripts « test » du
       package.json et étape de la CI) ;
     • ramener « cookie » à une version CommonJS (1.x) par un « overrides » du package.json. */

function indisponible(fonction: string): never {
  throw new Error(
    `cookie.${fonction} n'est pas disponible dans la suite de tests : le paquet « cookie » est ` +
      "publié en ESM seulement, et Jest ne le charge pas par require(). L'option « cookies » de " +
      'app.inject() ne peut donc pas être utilisée (voir tests/__mocks__/cookie.ts).'
  );
}

export function parseCookie(): never {
  return indisponible('parseCookie');
}

export function stringifyCookie(): never {
  return indisponible('stringifyCookie');
}

export function stringifySetCookie(): never {
  return indisponible('stringifySetCookie');
}

export function parseSetCookie(): never {
  return indisponible('parseSetCookie');
}
