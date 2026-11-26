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

export class SensorReading extends Model<InferAttributes<SensorReading>, InferCreationAttributes<SensorReading>> {
  declare id: CreationOptional<string>; // BIGSERIAL comes back as a string
  declare machineId: number;
  declare ts: Date;
  declare temperature: number | null;
  declare vibration: number | null;
  declare current: number | null;
  declare rpm: number | null;
  declare quality: number;
  declare simMode: string | null;
  declare simWear: number | null;
}

SensorReading.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    machineId: { type: DataTypes.INTEGER, allowNull: false, field: 'machine_id' },
    ts: { type: DataTypes.DATE, allowNull: false },
    temperature: { type: DataTypes.REAL },
    vibration: { type: DataTypes.REAL },
    current: { type: DataTypes.REAL },
    rpm: { type: DataTypes.REAL },
    quality: { type: DataTypes.SMALLINT, allowNull: false, defaultValue: 0 },
    simMode: { type: DataTypes.TEXT, field: 'sim_mode' },
    simWear: { type: DataTypes.REAL, field: 'sim_wear' },
  },
  { sequelize, tableName: 'sensor_readings', timestamps: false },
);

Machine.hasMany(SensorReading, { foreignKey: 'machineId', onDelete: 'CASCADE' });
SensorReading.belongsTo(Machine, { foreignKey: 'machineId' });

/** Check the connection. Schema changes are the migration runner's job. */
export async function initDb(): Promise<void> {
  await sequelize.authenticate();
}

export async function enabledMachines(): Promise<Machine[]> {
  return Machine.findAll({ where: { enabled: true }, order: [['id', 'ASC']] });
}
