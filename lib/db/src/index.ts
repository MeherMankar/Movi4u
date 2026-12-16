import { MongoClient, type Db } from "mongodb";

let mongoClient: MongoClient | null = null;
let mongoDbPromise: Promise<Db> | null = null;

export async function connectMongo(): Promise<{ client: MongoClient; db: Db }> {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI must be set.");
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoDbPromise) {
    mongoDbPromise = mongoClient.connect().then(() => {
      return mongoClient!.db(process.env.MONGO_DB_NAME || "movi4u");
    }).catch((error: unknown) => {
      mongoDbPromise = null;
      mongoClient = null;
      throw error;
    });
  }
  return { client: mongoClient, db: await mongoDbPromise };
}

export async function disconnectMongo(): Promise<void> {
  if (mongoClient) await mongoClient.close();
  mongoClient = null;
  mongoDbPromise = null;
}

export * from "./schema";
