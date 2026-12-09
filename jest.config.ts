import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js'],
  // Les tests sont compilés avec LEUR configuration TypeScript (tests/tsconfig.json), celle que
  // la CI vérifie, et non le tsconfig principal qui ne décrit que « src ».
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tests/tsconfig.json' }],
  },
  // Pose les variables d'environnement de test avant le chargement des modules (env.service).
  setupFiles: ['<rootDir>/tests/setup.env.ts'],
  // AUCUNE exclusion : tout le code de production est mesuré, point d'entrée du serveur et
  // câblage des modèles compris.
  collectCoverageFrom: ['src/**/*.ts'],
  coverageDirectory: 'coverage',
  // PLANCHER de couverture, vérifié par la CI (npm run test:coverage). Il n'exige pas la
  // perfection, il interdit la DÉRIVE : sans lui, un ajout non testé fait baisser la couverture
  // sans que rien ne le dise. À relever au fil du temps, jamais à baisser.
  // ⚠ Le seuil est GLOBAL : une exécution ciblée d'un seul fichier avec --coverage sortira en
  // échec de seuil même si ses tests passent (elle ne mesure qu'une fraction du code). Pour
  // mesurer un fichier, ajouter --collectCoverageFrom et lire le pourcentage.
  // Posé juste sous la mesure : 99,66 % d'instructions, 98,86 % de branches, 100 % de fonctions,
  // 99,81 % de lignes. Ce qui reste non couvert est justifié en tête des fichiers de tests concernés.
  coverageThreshold: {
    global: {
      statements: 99.5,
      branches: 98.5,
      functions: 100,
      lines: 99.7,
    },
  },
  // Délai par test. Le défaut de 5 s suffit à un test unitaire, pas aux tests d'INTÉGRATION :
  // ils montent l'application réelle et jouent de vrais hachages de mot de passe (bcrypt,
  // volontairement coûteux), pendant que les autres fichiers se partagent la machine.
  testTimeout: 20000,
  clearMocks: true,
};

export default config;
