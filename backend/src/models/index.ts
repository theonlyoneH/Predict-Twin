import { DataTypes, InferAttributes, InferCreationAttributes, CreationOptional, Model, Sequelize } from 'sequelize';
import { config } from '../config';

export const sequelize = new Sequelize(config.databaseUrl, {
  dialect: 'postgres',
  logging: false,
  pool: { max: 5 },
});

export class Machine extends Model<InferAttributes<Machine>, InferCreationAttributes<Machine>> {
  declare id: CreationOptional<number>;
  declare name: string;
  declare location: string | null;
  declare createdAt: CreationOptional<Date>;
}

Machine.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    name: { type: DataTypes.TEXT, allowNull: false, unique: true },
    location: { type: DataTypes.TEXT },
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
  {
    sequelize,
    tableName: 'sensor_readings',
    timestamps: false,
    indexes: [{ name: 'sensor_readings_machine_ts_idx', fields: ['machine_id', { name: 'ts', order: 'DESC' }] }],
  },
);

export class HealthScore extends Model<InferAttributes<HealthScore>, InferCreationAttributes<HealthScore>> {
  declare id: CreationOptional<string>;
  declare machineId: number;
  declare ts: Date;
  declare anomalyScore: number | null;
  declare healthPct: number | null;
  declare failureRisk: number | null;
  declare modelVersion: string | null;
}

HealthScore.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    machineId: { type: DataTypes.INTEGER, allowNull: false, field: 'machine_id' },
    ts: { type: DataTypes.DATE, allowNull: false },
    anomalyScore: { type: DataTypes.REAL, field: 'anomaly_score' },
    healthPct: { type: DataTypes.REAL, field: 'health_pct' },
    failureRisk: { type: DataTypes.REAL, field: 'failure_risk' },
    modelVersion: { type: DataTypes.TEXT, field: 'model_version' },
  },
  {
    sequelize,
    tableName: 'health_scores',
    timestamps: false,
    indexes: [{ name: 'health_scores_machine_ts_idx', fields: ['machine_id', { name: 'ts', order: 'DESC' }] }],
  },
);

Machine.hasMany(SensorReading, { foreignKey: 'machineId', onDelete: 'CASCADE' });
SensorReading.belongsTo(Machine, { foreignKey: 'machineId' });
Machine.hasMany(HealthScore, { foreignKey: 'machineId', onDelete: 'CASCADE' });
HealthScore.belongsTo(Machine, { foreignKey: 'machineId' });

/** Create tables if db/schema.sql has not already done so, and make sure the machine row exists. */
export async function initDb(machineName: string): Promise<Machine> {
  await sequelize.authenticate();
  await sequelize.sync();
  const [machine] = await Machine.findOrCreate({
    where: { name: machineName },
    defaults: { name: machineName, location: 'Simulated line - Bay 1' },
  });
  return machine;
}
