import { initializeMongoDatabase, disconnectMongo } from "./mongo.mjs";

async function setupIndexes() {
  await initializeMongoDatabase();
  await disconnectMongo();
  console.log("MongoDB collections and indexes are ready.");
}

setupIndexes().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
