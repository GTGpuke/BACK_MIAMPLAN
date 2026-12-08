/* Variables d'environnement minimales de la suite de tests : elles empêchent env.service
   d'échouer à l'import (appels required()) quand aucun fichier .env n'est présent, comme en CI.
   Valeurs fictives : la base de données et les services externes sont toujours doublés. */
process.env.NODE_ENV = 'test';
process.env.DB_NAME ||= 'test_db';
process.env.DB_USER ||= 'test_user';
process.env.CORS_ORIGIN ||= 'http://localhost:5173';
process.env.APP_KEY ||= 'test-app-key';
process.env.JWT_SECRET ||= 'test-jwt-secret';

/* ⚠ UNE VARIABLE QUI CHANGE LE CHEMIN PRIS PAR LE CODE S'IMPOSE, elle ne se pose pas par défaut :
   « ||= » laisserait passer la valeur du .env du poste, et la suite ne mesurerait plus la même
   chose selon la machine (un poste configuré exerce une branche que la CI ne prend pas).
   dotenv ne remplace jamais une variable déjà présente, même vide. Les durées de session sont
   dans ce cas : celles d'un .env de poste changeraient ce que mesurent les tests. */
process.env.JWT_EXPIRES_IN = '8h';
process.env.JWT_REMEMBER_EXPIRES_IN = '30d';
