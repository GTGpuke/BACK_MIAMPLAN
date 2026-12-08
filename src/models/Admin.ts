// Modèle Sequelize de la table `admin` : les comptes administrateurs de l'application.
import { DataTypes, literal, Model, type Optional } from 'sequelize';
import sequelize from '../services/db/database.service';

interface AdminAttributes {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  /* Le poste de la personne (« Comptabilité », « Direction »…), facultatif. Texte libre : les
     postes changent, une liste fermée vieillirait plus vite que l'équipe. */
  job_title: string | null;
}

type AdminCreationAttributes = Optional<AdminAttributes, 'id' | 'job_title'>;

class Admin extends Model<AdminAttributes, AdminCreationAttributes> implements AdminAttributes {
  declare id: string;
  declare email: string;
  declare password_hash: string;
  declare name: string;
  declare job_title: string | null;
}

Admin.init(
  {
    // Clé primaire UUID générée par la base, via gen_random_uuid() (PostgreSQL 13 ou plus).
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('gen_random_uuid()') },
    email: { type: DataTypes.STRING(255), allowNull: false, unique: true },
    password_hash: { type: DataTypes.STRING(255), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    job_title: { type: DataTypes.STRING(100), allowNull: true },
  },
  {
    sequelize,
    tableName: 'admin',
    timestamps: false,
  }
);

export default Admin;
