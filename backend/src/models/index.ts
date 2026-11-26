/**
 * Sequelize models. The schema itself is owned by db/migrations (applied by
 * src/db/migrate.ts); these models must mirror it and never sync() it.
 */
import { DataTypes, InferAttributes, InferCreationAttributes, CreationOptional, Model, Sequelize } from 'sequelize';
import { config } from '../config';

export const sequelize = new Sequelize(config.databaseUrl, {
  dialect: 'postgres',
  logging: false,
  pool: { max: 8 },
});

export class Machine extends Model<InferAttributes<Machine>, InferCreationAttributes<Machine>> {
  declare id: CreationOptional<number>;
  declare name: string;
  declare location: string | null;
  declare opcPrefix: string | null;
  declare enabled: CreationOptional<boolean>;
  declare lastResetAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
}

Machine.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    name: { type: DataTypes.TEXT, allowNull: false, unique: true },
    location: { type: DataTypes.TEXT },
    opcPrefix: { type: DataTypes.TEXT, field: 'opc_prefix' },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    lastResetAt: { type: DataTypes.DATE, field: 'last_reset_at' },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW, field: 'created_at' },
  },
  { sequelize, tableName: 'machines', timestamps: false },
);

/** Check the connection. Schema changes are the migration runner's job. */
export async function initDb(): Promise<void> {
  await sequelize.authenticate();
}

