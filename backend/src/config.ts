import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://predict:predict@localhost:5432/predict_twin',
  opcEndpoint: process.env.OPCUA_ENDPOINT ?? 'opc.tcp://localhost:4840/UA/PredictTwin',
  /** OPC UA browse prefix of the one machine wired up in phase 1. */
  opcMachine: process.env.OPCUA_MACHINE ?? 'M1',
  /** DB name of that machine (machines.name). */
  machineName: process.env.MACHINE_NAME ?? 'M1',
  ingestFlushMs: Number(process.env.INGEST_FLUSH_MS ?? 1500),
};
