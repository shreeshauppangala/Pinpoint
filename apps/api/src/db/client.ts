import { MongoClient, type Db } from 'mongodb';
import type { AppConfig } from '../config.js';

export interface DatabaseConnection {
  client: MongoClient;
  db: Db;
  close: () => Promise<void>;
}

export async function connectToDatabase(
  config: Pick<AppConfig, 'MONGODB_URI'>,
): Promise<DatabaseConnection> {
  const client = new MongoClient(config.MONGODB_URI, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 10000,
    ignoreUndefined: true,
  });
  await client.connect();
  const db = client.db();
  return {
    client,
    db,
    close: async () => {
      await client.close();
    },
  };
}
